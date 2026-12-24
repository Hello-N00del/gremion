// The storage limit of one customer's files, and the figure it is checked against.
//
// ONE Nextcloud serves every customer of an install, and a group folder quota is per folder, so the limit of a
// customer cannot be set there. The app adds it up itself and refuses an upload that would pass it:
//
//   the customer's group folders (the mount point carries its key, or its ledger records the folder)
// + the personal storage of the accounts of its realm
//
// The figure is measured at most every five minutes and before an upload is refused. What is being written is added
// to it until the write ends; a failed write gives its bytes back, a successful one stays added until a measurement
// that began after it ended is complete. A group folder figure that was never measured refuses uploads (503), so the
// limit is never silently off. A group folder Nextcloud has no figure for (a negative size: not scanned yet) counts as 0:
// uploads go on, it is logged and the overview says that the figure is incomplete. Personal storage comes from one
// call over all accounts of the instance; when that fails, uploads go on with the last personal figure (or none),
// and the overview says that it is missing.
import { error } from '@sveltejs/kit'
import { m } from '$lib/i18n/paraglide/messages.js'
import { MAX_UPLOAD_BYTES, STORAGE_UNCHECKED } from '$lib/files/upload-limit'
import { mountKeyOf } from '$lib/files/mount-label'
import { getTenant } from '$lib/server/tenant/context'
import { listOrgUnits } from '$lib/server/governance/org-units-db'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { createNextcloudClient } from './nextcloud-client'
import { listUnitFolders } from './unit-folders'
import { currentTenantKey } from './namespace'
import { errorLogDescriptor } from './upstream-failure'

/** The files one customer may keep: 200 GB, counted in 1024 steps as the upload limit is. */
export const STORAGE_LIMIT_BYTES = 200 * 1024 ** 3

const FRESH_MS = 5 * 60_000
/** The youngest figure that is measured again before a refusal, and the pause after a failed measurement. */
const RECHECK_MS = 30_000
/** How long one request waits for a measurement; the measurement itself runs on. */
const WAIT_MS = 15_000
const DETAILS_MS = 10_000
const ACCOUNTS_PAGE = 500

interface Figure {
  /** bytes in the group folders; null until they were measured once */
  folders: number | null
  foldersAt: number
  /** true while the folder figure is not a full one */
  foldersMissing: boolean
  personal: number
  /** true while the personal figure is not a full one */
  personalMissing: boolean
  /** bytes of the writes that still run */
  writing: number
  /** bytes of the successful writes that no measurement has seen yet */
  written: number
  startedAt: number
  running: Promise<unknown> | null
}

const figures = new Map<string, Figure>()

function figureOfCurrentTenant(): Figure {
  const id = getTenant().id
  let figure = figures.get(id)
  if (!figure) {
    figure = { folders: null, foldersAt: 0, foldersMissing: true, personal: 0, personalMissing: true, writing: 0, written: 0, startedAt: 0, running: null }
    figures.set(id, figure)
  }
  return figure
}

/** Test seam: forget every measurement. */
export function __resetStorageLimitCache(): void {
  figures.clear()
}

const usedBytes = (figure: Figure): number => (figure.folders ?? 0) + figure.personal + figure.writing + figure.written

function logFailure(part: string, err: unknown): void {
  // the name and the status only: the text of a Keycloak or account-list error can carry a response body with names in it
  const status = (err as { status?: unknown } | null)?.status
  console.error('[files:storage] measuring failed:', {
    part,
    error: err instanceof Error ? err.name : typeof err,
    ...(typeof status === 'number' ? { status } : {}),
  })
}

async function groupFolderBytes(): Promise<{ bytes: number; complete: boolean }> {
  const key = currentTenantKey()
  const [folders, units] = await Promise.all([createNextcloudClient().listGroupFolders(), listOrgUnits()])
  // a folder from before the namespace carries no key: the ledger of its unit says whose it is
  const recorded = new Set((await listUnitFolders(units)).map((f) => f.mountPoint))
  let bytes = 0
  let counted = 0
  let withoutFigure = 0
  for (const folder of folders) {
    if (mountKeyOf(folder.mountPoint) !== key && !recorded.has(folder.mountPoint)) continue
    if (folder.size === undefined) throw Object.assign(new Error('a group folder reports no size'), { name: 'FolderSizeMissing' })
    counted++
    if (folder.size < 0) withoutFigure++
    else bytes += folder.size
  }
  if (withoutFigure > 0) console.warn('[files:storage] not every group folder has a size figure:', { folders: counted, withoutFigure })
  return { bytes, complete: withoutFigure === 0 }
}

async function personalFolderBytes(): Promise<{ bytes: number; complete: boolean }> {
  const kc = getKeycloakAdminClientForCurrentTenant()
  const ids = new Set<string>()
  for (let first = 0; ; first += ACCOUNTS_PAGE) {
    const page = await kc.listUsers({ first, max: ACCOUNTS_PAGE })
    for (const user of page) ids.add(user.id)
    if (page.length < ACCOUNTS_PAGE) break
  }
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), DETAILS_MS)
  let usage: Map<string, number | null>
  try {
    usage = await createNextcloudClient().userUsage({ signal: abort.signal })
  } finally {
    clearTimeout(timer)
  }
  let bytes = 0
  let withoutNextcloudAccount = 0
  let withoutFigure = 0
  for (const id of ids) {
    const used = usage.get(id)
    if (used === undefined) withoutNextcloudAccount++
    else if (used === null) withoutFigure++
    else bytes += used
  }
  if (withoutNextcloudAccount + withoutFigure > 0) {
    console.warn('[files:storage] not every account has a personal folder figure:', { accounts: ids.size, withoutNextcloudAccount, withoutFigure })
  }
  return { bytes, complete: withoutFigure === 0 }
}

/** One measurement. Each half is kept as soon as it is there, so one that hangs does not hold back the other. */
function measure(figure: Figure): Promise<unknown> {
  const startedAt = Date.now()
  // only a write that had ended by now is in what this measurement reads
  const writtenBefore = figure.written
  figure.startedAt = startedAt
  const folders = groupFolderBytes().then(
    ({ bytes, complete }) => {
      figure.folders = bytes
      figure.foldersMissing = !complete
      figure.foldersAt = startedAt
    },
    // no account is named here, and this half is the one that refuses uploads: say why
    (err: unknown) => console.error('[files:storage] measuring failed:', { part: 'group folders', ...errorLogDescriptor(err) }),
  )
  const personal = personalFolderBytes().then(
    ({ bytes, complete }) => {
      figure.personal = bytes
      figure.personalMissing = !complete
    },
    (err: unknown) => {
      figure.personalMissing = true
      logFailure('personal folders', err)
    },
  )
  // a finished write may be in either half, so it stays counted until both have ended; for that time the figure can
  // hold it twice
  return Promise.all([folders, personal]).then(() => {
    if (figure.foldersAt === startedAt) figure.written -= writtenBefore
  })
}

/** Returns once the figure is at most `maxAgeMs` old, or the measurement under way has ended or been waited for long enough. */
async function refresh(figure: Figure, maxAgeMs: number): Promise<void> {
  const now = Date.now()
  if (figure.folders !== null && now - figure.foldersAt < maxAgeMs) return
  if (!figure.running) {
    // one that just failed is not repeated for every request while an earlier figure serves
    if (figure.folders !== null && now - figure.startedAt < RECHECK_MS) return
    figure.running = measure(figure).finally(() => {
      figure.running = null
    })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([figure.running, new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS)))])
  clearTimeout(timer)
}

/** Ends the reservation of one write; `stored` says whether it succeeded. Only the first call counts. */
export type Settle = (stored: boolean) => void

/**
 * Refuses (507) when `bytes` more would pass the limit of the current customer, and 503 when its use was never
 * measured. With `reserve` the bytes are counted from here on; the caller says how the write ended with the
 * function it is given back. `heldAtMost` caps what is counted while the write runs, for a size that only the
 * request names: the whole of it counts once the write succeeded.
 */
export async function assertRoomFor(
  bytes: number,
  { reserve, heldAtMost = bytes }: { reserve: boolean; heldAtMost?: number },
): Promise<Settle> {
  const figure = figureOfCurrentTenant()
  await refresh(figure, FRESH_MS)
  if (figure.folders === null) throw error(503, { message: m['files.storageUnchecked'](), code: STORAGE_UNCHECKED })
  if (usedBytes(figure) + bytes > STORAGE_LIMIT_BYTES) {
    // freed space must be seen: no refusal on an old figure, nor on one whose measurement is only half done
    await refresh(figure, figure.running ? 0 : RECHECK_MS)
    if (usedBytes(figure) + bytes > STORAGE_LIMIT_BYTES) throw error(507, m['files.storageFull']())
  }
  const counted = reserve ? bytes : 0
  const held = Math.min(counted, heldAtMost)
  figure.writing += held
  let ended = false
  return (stored) => {
    if (ended) return
    ended = true
    figure.writing -= held
    if (stored) figure.written += counted
  }
}

/**
 * The bytes a request brings: its Content-Length, or the largest upload the app takes when it names none. A request
 * without a body brings none, whatever it declares: SvelteKit hands over no body for one without a Content-Type.
 */
export function incomingBytes(request: Request): number {
  if (request.body === null) return 0
  const declared = request.headers.get('Content-Length')?.trim() ?? ''
  return /^\d+$/.test(declared) ? Number(declared) : MAX_UPLOAD_BYTES
}

/** The figure as an administrator is shown it. Never rejects: `usedBytes` is null when there is none. */
export async function storageOverview(): Promise<{
  usedBytes: number | null
  limitBytes: number
  personalFoldersMissing: boolean
  groupFoldersMissing: boolean
}> {
  try {
    const figure = figureOfCurrentTenant()
    await refresh(figure, FRESH_MS)
    return {
      usedBytes: figure.folders === null ? null : usedBytes(figure),
      limitBytes: STORAGE_LIMIT_BYTES,
      personalFoldersMissing: figure.personalMissing,
      groupFoldersMissing: figure.foldersMissing,
    }
  } catch (err) {
    logFailure('overview', err)
    return { usedBytes: null, limitBytes: STORAGE_LIMIT_BYTES, personalFoldersMissing: true, groupFoldersMissing: true }
  }
}
