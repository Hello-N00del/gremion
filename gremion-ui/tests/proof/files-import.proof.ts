// TEMPORARY, never merged: the import of existing files against a real Nextcloud, the image this repository
// ships (.github/workflows/proof-files-import.yml).
//
// ImportRun, the route handlers of /api/files and /api/files/upload-chunk, their Nextcloud client and the
// storage limit are the app's own code, and every request to Nextcloud carries the person's own access token,
// issued by a stand-in identity provider. Replaced are the browser and SvelteKit (files-import-harness.ts),
// the tenant context, the two reads of the governance database and the account list (files-import.setup.ts).
// Accounts, groups and unit folders are set up with the app's own Nextcloud client.
//
// Not part of this proof: the file service mode (FILES_BACKEND=service), and whatever a reverse proxy in front
// of the app or of Nextcloud would add (request limits, time limits).
//
// Every case prints what it measured (MEASURED lines, repeated in the summary of the job).
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { DOMParser } from '@xmldom/xmldom'
import { describe, expect, it } from 'vitest'
import { partBytesFor } from '$lib/files/upload-limit'
import type { PickedFile } from '$lib/files/import-selection'
import { createNextcloudClient } from '$lib/server/files/nextcloud-client'
import { currentTenantKey, unitMountPoint } from '$lib/server/files/namespace'
import { __resetStorageLimitCache, storageOverview } from '$lib/server/files/storage-limit'
import {
  MiB, accessToken, address, appFetch, filesPath, ls, lsDav, lsUpload, mkdir, nc, newPerson, outcome, putPart, putWhole,
  randomFile, realFetch, runImport, said, setting, sha256, sha256At, stored, world,
  type Part, type Person, type Unit
} from './files-import-harness'

/** The large file: about 1.15 GB. */
const BIG_BYTES = Number(process.env.PROOF_BIG_BYTES ?? 1100 * MiB)
const UI = fileURLToPath(new URL('../../', import.meta.url))

/** A measurement: in the log and in the summary of the job. */
function note(text: string): void {
  console.log(`MEASURED ${text}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${text}\n`)
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const mib = (bytes: number) => `${(bytes / MiB).toFixed(1)} MiB`

// ── what the app sends to Nextcloud ─────────────────────────────────────────

interface Call {
  method: string
  url: string
  status: number
  ms: number
}

const sent: Call[] = []
globalThis.fetch = async (input, init) => {
  const call = { method: init?.method ?? 'GET', url: input instanceof Request ? input.url : String(input), status: 0, ms: 0 }
  const started = performance.now()
  try {
    const res = await realFetch(input, init)
    call.status = res.status
    return res
  } finally {
    call.ms = performance.now() - started
    sent.push(call)
  }
}

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000 }).trim()
const occ = (...args: string[]) => docker('exec', '-u', 'www-data', setting('PROOF_NC_CONTAINER'), 'php', 'occ', ...args)
const inNextcloud = (script: string) => docker('exec', setting('PROOF_NC_CONTAINER'), 'sh', '-c', script)

/** What a command answers, or what it failed with: for a figure that is only printed. */
function seen(read: () => string): string {
  try {
    return read()
  } catch (err) {
    return notRead(err)
  }
}

const notRead = (err: unknown) => `not read (${String(err).split('\n')[0].slice(0, 160)})`

/** The same for a look that has to be judged: the case reads and prints every figure before it asserts one. */
async function looked<T>(read: () => T | Promise<T>): Promise<T | string> {
  try {
    return await read()
  } catch (err) {
    return notRead(err)
  }
}

// ── the people and the unit folder ──────────────────────────────────────────

interface Setup {
  /** A member of the unit who may write. */
  writer: Person
  /** A member of the unit who may read only. */
  reader: Person
  unit: Unit
  /** The name of the unit's folder on Nextcloud. */
  mount: string
  /** Files made on the runner. */
  dir: string
}

async function signIn(who: Person): Promise<void> {
  const res = await nc(who, `${filesPath(who, '')}/`, { method: 'PROPFIND', headers: { Depth: '0' } })
  if (res.status !== 207) {
    throw new Error(`Nextcloud answered ${res.status} to the token of a new person: ${(await res.text()).slice(0, 300)}`)
  }
}

async function build(): Promise<Setup> {
  const writer = newPerson('writer')
  const reader = newPerson('reader')
  await signIn(writer)
  await signIn(reader)

  const unitId = randomUUID()
  const key = currentTenantKey()
  const name = 'Proof unit'
  const writers = `ou-${key}-${unitId}`
  const readers = `${writers}-read`
  const admin = createNextcloudClient()
  for (const [group, who] of [[writers, writer], [readers, reader]] as const) {
    await admin.createGroup(group)
    await admin.addUserToGroup(who.id, group)
    const members = await admin.listGroupMembers(group)
    if (!members.includes(who.id)) throw new Error(`the group of ${who.username} lists ${members.length} members and not this one`)
  }
  const folder = await admin.createGroupFolder(unitMountPoint(key, name, unitId))
  await admin.assignGroupFolderPermissions(folder.id, writers, 31)
  await admin.assignGroupFolderPermissions(folder.id, readers, 1)
  const unit = { id: unitId, name, externalId: `${folder.id}:${writers}` }
  world.units.push(unit)
  for (const who of [writer, reader]) {
    const top = await ls(who, '')
    if (!top.has(folder.mountPoint)) throw new Error(`${who.username} sees ${[...top.keys()].join(', ') || 'nothing'} and not the unit folder`)
  }
  return { writer, reader, unit, mount: folder.mountPoint, dir: mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'proof-files-')) }
}

let made: Promise<Setup> | undefined
/** Built by the first case that needs it; where it fails, every case fails with that sentence. */
const setup = () => (made ??= build())

/** A new folder in the unit's folder: its address in the app and its path on Nextcloud. */
async function unitFolder(s: Setup, name: string): Promise<{ app: string; dav: string }> {
  const app = `${s.unit.id}/${name}`
  await mkdir(s.writer, app)
  return { app, dav: `${s.mount}/${name}` }
}

const picked = (file: File, dirs: string[] = []): PickedFile => ({ dirs, file })
const names = async (who: Person, path: string) => [...(await ls(who, path)).keys()].toSorted()
const partCount = (size: number) => Math.ceil(size / partBytesFor(size))

/** One part of this file, as the page cuts it. */
function partOf(file: Blob, path: string, uploadId: string, index: number, over: Partial<Part> = {}): Part {
  const bytes = partBytesFor(file.size)
  return {
    uploadId, path, index, total: partCount(file.size), totalSize: file.size,
    bytes: file.slice(index * bytes, Math.min(file.size, (index + 1) * bytes)), ...over
  }
}

/** All parts of a file in order under a new upload id; the statuses, up to the first refusal. */
async function sendInParts(who: Person, path: string, file: Blob, over: Partial<Part> = {}): Promise<number[]> {
  const uploadId = randomUUID()
  const statuses: number[] = []
  for (let index = 0; index < partCount(file.size); index++) {
    const res = await putPart(who, partOf(file, path, uploadId, index, over))
    statuses.push(res.status)
    if (!res.ok) break
  }
  return statuses
}

const ok = (status: number) => status >= 200 && status < 300

// ── sign-in ─────────────────────────────────────────────────────────────────

describe('files import', () => {
  it('0: Nextcloud takes the access token of a person, and no token signed by another key', async () => {
    const s = await setup()
    const listing = await appFetch(s.writer)('/api/files/?list=1')
    expect(listing.status, `the app's listing of the top level: ${await listing.clone().text()}`).toBe(200)

    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const forged = await nc({ token: accessToken(s.writer.id, s.writer.username, Buffer.from(other)) }, `${filesPath(s.writer, '')}/`, {
      method: 'PROPFIND', headers: { Depth: '0' }
    })
    note(`sign-in: the person's token lists the files; a token signed by another key is answered ${forged.status}`)
    expect(forged.status, 'a token signed by a key the identity provider does not hold').toBe(401)
  })

  // ── case 1 ────────────────────────────────────────────────────────────────

  it.each([['1a', 'unit'], ['1b', 'personal']])('%s: a small file and a file of 35 MiB arrive byte for byte in a %s folder', async (_case, kind) => {
    const s = await setup()
    let app = 'Persönlich 1'
    let dav = app
    if (kind === 'unit') ({ app, dav } = await unitFolder(s, 'case1'))
    else await mkdir(s.writer, app)
    const small = await randomFile(s.dir, 'klein.bin', 200 * 1024)
    const large = await randomFile(s.dir, 'groß.bin', 35 * MiB)

    const run = await runImport(s.writer, app, [picked(small.file), picked(large.file)])

    expect(outcome(run), 'the import').toMatchObject({ uploaded: 2, failed: [], stopped: null })
    const parts = run.answers.filter((a) => a.path === '/api/files/upload-chunk')
    expect(parts.length, `requests of the large file: ${said(parts)}`).toBe(4)
    const there = await ls(s.writer, dav)
    expect(Object.fromEntries([...there].map(([name, entry]) => [name, entry.size])), 'what the folder holds').toEqual({
      'klein.bin': small.file.size, 'groß.bin': large.file.size
    })
    expect(await stored(s.writer, `${dav}/klein.bin`), 'the bytes of klein.bin').toEqual({ sha: small.sha, size: small.file.size })
    expect(await stored(s.writer, `${dav}/groß.bin`), 'the bytes of groß.bin').toEqual({ sha: large.sha, size: large.file.size })
  })

  // ── case 2 ────────────────────────────────────────────────────────────────

  it('2: a file over 1 GB arrives in parts, is never seen half, and is not held in memory', async () => {
    const s = await setup()
    const { app, dav } = await unitFolder(s, 'case2')
    const big = await randomFile(s.dir, 'big.bin', BIG_BYTES)

    const before = process.memoryUsage.rss()
    let peak = before
    const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 100)
    let done = false
    let looks = 0
    const half: number[] = []
    const unread: string[] = []
    const watcher = (async () => {
      while (!done) {
        try {
          const entry = (await ls(s.writer, dav)).get('big.bin')
          looks++
          if (entry && entry.size !== big.file.size) half.push(entry.size)
        } catch (err) {
          unread.push(String(err).slice(0, 160))
        }
        await pause(1000)
      }
    })()

    const started = performance.now()
    const from = sent.length
    const run = await runImport(s.writer, app, [picked(big.file)]).finally(() => {
      done = true
      clearInterval(sampler)
    })
    const total = performance.now() - started
    await watcher

    const parts = run.answers.filter((a) => a.path === '/api/files/upload-chunk')
    const times = parts.map((a) => a.ms).toSorted((a, b) => a - b)
    const assemblies = sent.slice(from).filter((c) => c.method === 'MOVE' && c.url.endsWith('/.file'))
    note(`large file: ${big.file.size} bytes in ${parts.length} parts, ${seconds(total)} in all (${mib(big.file.size / (total / 1000))}/s)`)
    note(`large file, one request per part: median ${seconds(times[Math.floor(times.length / 2)] ?? 0)}, longest ${seconds(times.at(-1) ?? 0)}; the last (part and assembly) ${seconds(parts.at(-1)?.ms ?? 0)}`)
    note(`large file, assembly on Nextcloud: ${assemblies.map((c) => `${seconds(c.ms)} (${c.status})`).join(', ') || 'none ran'}; the app sets no time limit of its own on this request, Node's fetch waits 300 s for the answer's headers`)
    note(`large file, memory of the node process (page code and route handlers): ${mib(before)} before, peak ${mib(peak)}, growth ${mib(peak - before)}`)
    note(`large file, limits in the Nextcloud container: ${seen(() => inNextcloud('printenv | grep -E "^(PHP_|APACHE_BODY_LIMIT)" | sort | tr "\\n" " "; grep -rhE "^[[:space:]]*Timeout " /etc/apache2 | tr "\\n" " "'))}`)
    note(`large file: the folder was listed ${looks} times during the upload${unread.length ? `, ${unread.length} listings failed: ${unread[0]}` : ''}`)

    expect(big.file.size, 'the size of the large file').toBeGreaterThan(1_000_000_000)
    expect(outcome(run), 'the import').toMatchObject({ uploaded: 1, failed: [], stopped: null })
    expect(half, 'sizes under which the unfinished file was listed').toEqual([])
    expect(looks, `the folder was never listed during the upload: ${unread[0] ?? ''}`).toBeGreaterThan(0)
    expect(await stored(s.writer, `${dav}/big.bin`), 'the bytes of the large file').toEqual({ sha: big.sha, size: big.file.size })
    expect(peak - before, 'growth of the node process against half the size of the file').toBeLessThan(big.file.size / 2)
    rmSync(big.path)
  }, 900_000)

  // ── case 3 ────────────────────────────────────────────────────────────────

  /** A file of this many MiB for one folder, sent part by part; after every part the folder is looked into. */
  async function byHand(s: Setup, folderName: string, size: number) {
    const { app, dav } = await unitFolder(s, folderName)
    const f = await randomFile(s.dir, 'teile.bin', size)
    const steps: string[] = []
    const half: string[] = []
    const send = async (uploadId: string, index: number, over: Partial<Part> = {}) => {
      const res = await putPart(s.writer, partOf(f.file, `${app}/teile.bin`, uploadId, index, over))
      const entry = (await ls(s.writer, dav)).get('teile.bin')
      const step = `part ${index}${over.totalSize === undefined ? '' : ` naming ${over.totalSize} bytes`} -> ${res.status}`
      steps.push(step)
      if (entry && entry.size !== f.file.size) half.push(`after ${step}: listed with ${entry.size} bytes`)
      return res.status
    }
    const there = async () => (await ls(s.writer, dav)).has('teile.bin')
    /** What is there now, and what one whole file looks like. */
    const now = async () => ({
      listedHalf: half, names: await names(s.writer, dav), bytes: (await ls(s.writer, dav)).has('teile.bin') ? await stored(s.writer, `${dav}/teile.bin`) : null
    })
    const whole = { listedHalf: [], names: ['teile.bin'], bytes: { sha: f.sha, size: f.file.size } }
    return { f, steps, send, there, now, whole }
  }

  it('3a: with one part lost no file appears, and the file sent again from the start arrives whole', async () => {
    const s = await setup()
    const t = await byHand(s, 'case3-lost', 25 * MiB)
    const id = randomUUID()
    expect(ok(await t.send(id, 0)), t.steps.join('; ')).toBe(true)
    const refused = await t.send(id, 2)
    expect(ok(refused), `the last part with part 1 never sent: ${t.steps.join('; ')}`).toBe(false)
    expect(await t.there(), `a file is listed with a part missing: ${t.steps.join('; ')}`).toBe(false)
    // as the page's "try again" does: the same upload id, from the first part
    for (const index of [0, 1, 2]) await t.send(id, index)
    note(`lost part: ${t.steps.join('; ')}`)
    expect(await t.now(), t.steps.join('; ')).toEqual(t.whole)
  })

  it('3b: a part sent twice leaves one right file', async () => {
    const s = await setup()
    const t = await byHand(s, 'case3-twice', 25 * MiB)
    const id = randomUUID()
    const statuses = [await t.send(id, 0), await t.send(id, 1), await t.send(id, 1), await t.send(id, 2)]
    note(`part sent twice: ${t.steps.join('; ')}`)
    expect(statuses.every(ok), t.steps.join('; ')).toBe(true)
    expect(await t.now(), t.steps.join('; ')).toEqual(t.whole)
  })

  it('3c: parts out of order make the right file, and a part before the first makes none', async () => {
    const s = await setup()
    const t = await byHand(s, 'case3-order', 35 * MiB)
    const id = randomUUID()
    await t.send(id, 1)
    expect(await t.there(), `a file is listed after one middle part: ${t.steps.join('; ')}`).toBe(false)
    const statuses = [await t.send(id, 0), await t.send(id, 2), await t.send(id, 1), await t.send(id, 3)]
    note(`parts out of order: ${t.steps.join('; ')}`)
    expect(statuses.every(ok), t.steps.join('; ')).toBe(true)
    expect(await t.now(), t.steps.join('; ')).toEqual(t.whole)
  })

  it('3d: a last part that names another total size is refused and no file appears', async () => {
    const s = await setup()
    const t = await byHand(s, 'case3-total', 25 * MiB)
    const id = randomUUID()
    await t.send(id, 0)
    await t.send(id, 1)
    for (const totalSize of [t.f.file.size + 1, t.f.file.size - 1]) {
      const status = await t.send(id, 2, { totalSize })
      expect(ok(status), t.steps.join('; ')).toBe(false)
      expect(await t.there(), `a file is listed: ${t.steps.join('; ')}`).toBe(false)
    }
    for (const index of [0, 1, 2]) await t.send(id, index)
    note(`other total size: ${t.steps.join('; ')}`)
    expect(await t.now(), t.steps.join('; ')).toEqual(t.whole)
  })

  // ── case 4 ────────────────────────────────────────────────────────────────

  /** The hashes of the versions Nextcloud lists for this file. */
  async function versionsOf(who: Person, path: string, file: string): Promise<string[]> {
    const entry = (await ls(who, path)).get(file)
    if (!entry) throw new Error(`no ${file} in ${path}`)
    const versions = (await lsDav(who, `/remote.php/dav/versions/${who.id}/versions/${entry.fileId}/`)) ?? []
    const out: string[] = []
    for (const version of versions) out.push((await sha256At(who, new URL(version.href, 'http://localhost').pathname)).sha)
    return out
  }

  const versionsOn = () => Boolean((JSON.parse(occ('app:list', '--output=json')) as { enabled?: Record<string, string> }).enabled?.files_versions)

  /** A file, then another of the same name without overwrite and with it, in one request each or in parts. */
  async function sameName(how: string) {
    const s = await setup()
    const { app, dav } = await unitFolder(s, how === 'parts' ? 'case4-parts' : 'case4-one')
    const size = how === 'parts' ? 25 * MiB : 200 * 1024
    const a = await randomFile(s.dir, 'name.bin', size)
    const b = await randomFile(s.dir, 'name.bin', size + 1024)
    const path = `${app}/name.bin`
    const send = async (file: File, onlyNew: boolean) =>
      how === 'parts'
        ? (await sendInParts(s.writer, path, file, { overwrite: !onlyNew })).at(-1)!
        : (await putWhole(s.writer, path, file, onlyNew)).status
    const now = async () => (await stored(s.writer, `${dav}/name.bin`)).sha

    const first = await send(a.file, true)
    // a version is kept by the time of the file, in whole seconds
    await pause(2000)
    const refused = await send(b.file, true)
    const afterRefused = await now()
    const replaced = await send(b.file, false)
    const on = versionsOn()
    const kept = on ? await versionsOf(s.writer, dav, 'name.bin') : []
    note(`same name, ${how}: without overwrite ${refused}, with overwrite ${replaced}; versions ${on ? `on, ${kept.length} listed` : 'off'}`)
    return { a, b, first, refused, afterRefused, replaced, after: await now(), files: await names(s.writer, dav), oldKept: !on || kept.includes(a.sha) }
  }

  it.each([['4a', 'one request'], ['4b', 'parts']])('%s: in %s the same name is refused without overwrite and replaced with it', async (_case, how) => {
    const r = await sameName(how)
    expect(ok(r.first), `the first upload was answered ${r.first}`).toBe(true)
    expect(r.refused, 'the same name without overwrite').toBe(409)
    expect(r.afterRefused, 'the file after the refusal is the old one').toBe(r.a.sha)
    expect(ok(r.replaced), `the same name with overwrite was answered ${r.replaced}`).toBe(true)
    expect(r.after, 'the file after the overwrite is the new one').toBe(r.b.sha)
    expect(r.files, 'no second file').toEqual(['name.bin'])
    expect(r.oldKept, 'with versions on, the versions hold the old file').toBe(true)
  })

  // ── case 5 ────────────────────────────────────────────────────────────────

  const DIRS = [
    ['Gremien & Ausschüsse'],
    ['Gremien & Ausschüsse', 'Sitzung #1'],
    ['Gremien & Ausschüsse', 'Sitzung #1', 'Anlagen 100%'],
    ['Protokolle.2024'],
    ['Protokolle.2024', 'März und April'],
    ['Protokolle.2024', 'März und April', 'Entwürfe älter']
  ]
  const EMPTY = ['Protokolle.2024', 'leer und offen']
  const FILE_NAMES = [
    (n: number) => `Übersicht ${n}.txt`,
    (n: number) => `mit Leerzeichen ${n}.pdf`,
    (n: number) => `Nr #${n}.txt`,
    (n: number) => `${n} % Anteil.csv`,
    (n: number) => `Müller & Groß ${n}.docx`,
    (n: number) => `ohne-Endung-${n}`,
    (n: number) => `Archiv.${n}.tar.gz`,
    (n: number) => `100%${n === 0 ? '' : ` von ${n}`}.md`,
    (n: number) => `Kosten (Entwurf ${n}); Stand=final.ods`,
    (n: number) => `Öffentlich+intern ${n}.png`
  ]

  /** Every folder and file below a path, as "a/b" for a folder and "a/b (123 bytes)" for a file. */
  async function walk(who: Person, path: string, below = ''): Promise<string[]> {
    const out: string[] = []
    for (const [name, entry] of await ls(who, below ? `${path}/${below}` : path)) {
      const at = below ? `${below}/${name}` : name
      if (entry.dir) out.push(at, ...(await walk(who, path, at)))
      else out.push(`${at} (${entry.size} bytes)`)
    }
    return out.toSorted()
  }

  it('5: a tree of 60 files arrives with its names, and the same import again skips all of it', async () => {
    const s = await setup()
    const { app, dav } = await unitFolder(s, 'case5')
    const made = DIRS.flatMap((dirs, d) =>
      FILE_NAMES.map((name, n) => {
        const bytes = randomBytes(100 + d * 1000 + n)
        return { dirs, bytes, file: new File([bytes], name(n)) }
      })
    )
    expect(made.length).toBe(60)
    const selection = made.map(({ file, dirs }) => picked(file, dirs))
    const folders = [...DIRS, EMPTY]
    const expected = [
      ...folders.map((dirs) => dirs.join('/')),
      ...made.map((m) => `${[...m.dirs, m.file.name].join('/')} (${m.file.size} bytes)`)
    ].toSorted()

    const first = await runImport(s.writer, app, selection, { folders })
    expect(outcome(first), 'the first import').toMatchObject({ uploaded: 60, skipped: 0, failed: [], stopped: null })
    expect(await walk(s.writer, dav), 'the folders and files on Nextcloud').toEqual(expected)
    const wrong: string[] = []
    for (const m of made) {
      const path = [dav, ...m.dirs, m.file.name].join('/')
      if ((await stored(s.writer, path)).sha !== sha256(m.bytes)) wrong.push(path)
    }
    expect(wrong, 'files whose bytes differ').toEqual([])

    const second = await runImport(s.writer, app, selection, { folders })
    note(`tree: first run ${first.state.uploaded} uploaded, second run ${second.state.skipped} skipped and ${second.state.uploaded} uploaded`)
    expect(outcome(second), 'the second import').toMatchObject({ uploaded: 0, skipped: 60, failed: [], stopped: null })
    expect(second.answers.filter((a) => a.method !== 'GET'), `the second import writes nothing: ${said(second.answers.filter((a) => a.method !== 'GET').slice(0, 5))}`).toHaveLength(0)
    expect(await walk(s.writer, dav), 'nothing changed').toEqual(expected)
  })

  it('5b: every file of the tree downloads through the app and every folder opens, whatever the name looks like', async () => {
    const s = await setup()
    const { app } = await unitFolder(s, 'case5b')
    const made = [...DIRS, ['Sitzung 12.03.2024']].flatMap((dirs, d) =>
      FILE_NAMES.map((name, n) => {
        const bytes = randomBytes(100 + d * 1000 + n)
        return { dirs, bytes, file: new File([bytes], name(n)) }
      })
    )
    made.push({ dirs: [], bytes: Buffer.from('no ending'), file: new File(['no ending'], 'README') })
    const run = await runImport(s.writer, app, made.map(({ file, dirs }) => picked(file, dirs)), { folders: [...DIRS, ['Sitzung 12.03.2024']] })
    expect(outcome(run), 'the import').toMatchObject({ uploaded: made.length, failed: [], stopped: null })
    const wrong: string[] = []
    for (const m of made) {
      const path = [app, ...m.dirs, m.file.name].join('/')
      const answer = await appFetch(s.reader)(`/api/files/${address(path)}`)
      const bytes = Buffer.from(await answer.arrayBuffer())
      if (answer.status !== 200 || !bytes.equals(m.bytes)) wrong.push(`${path}: ${answer.status}, ${bytes.length} bytes, ${bytes.subarray(0, 60).toString()}`)
    }
    expect(wrong, 'files that did not come back byte for byte').toEqual([])
    for (const dirs of [...DIRS, ['Sitzung 12.03.2024']]) {
      const path = [app, ...dirs].join('/')
      const answer = await appFetch(s.reader)(`/api/files/${address(path)}`)
      const body = (await answer.json()) as { files?: { name: string }[] }
      const inside = new Set((body.files ?? []).map((entry) => entry.name))
      expect(made.filter((m) => m.dirs.join('/') === dirs.join('/')).every((m) => inside.has(m.file.name)), `the folder ${path} answered ${answer.status} with ${[...inside].join(', ')}`).toBe(true)
    }
    const missing = await appFetch(s.reader)(`/api/files/${address(`${app}/nothing here`)}`)
    expect(missing.status, 'a path that does not exist').toBe(404)
    note(`any name: ${made.length} files came back and ${DIRS.length + 1} folders opened through the app`)
  })

  // ── case 6 ────────────────────────────────────────────────────────────────

  async function readOnly(name: string) {
    const s = await setup()
    const { app, dav } = await unitFolder(s, name)
    const there = randomBytes(2048)
    const seeded = await putWhole(s.writer, `${app}/da.txt`, new Blob([there]), true)
    expect(seeded.status, 'the writer puts the file that is there before').toBe(200)
    /** The names in the folder and the bytes of the file, and what they were before. */
    const now = async () => ({ names: await names(s.writer, dav), sha: (await stored(s.writer, `${dav}/da.txt`)).sha })
    const before = { names: ['da.txt'], sha: sha256(there) }
    return { s, app, now, before }
  }

  it('6a: a person who may only read is refused in one request, and nothing is written', async () => {
    const { s, app, now, before } = await readOnly('case6-one')
    const fresh = await putWhole(s.reader, `${app}/neu.txt`, new Blob(['neu']), true)
    const over = await putWhole(s.reader, `${app}/da.txt`, new Blob(['anders']), false)
    const folder = await appFetch(s.reader)(`/api/files/${address(`${app}/Neuer Ordner`)}?mkdir=true`, { method: 'PUT' })
    note(`read only, one request: new file ${fresh.status}, existing file ${over.status}, new folder ${folder.status}`)
    expect([fresh.status, over.status, folder.status], 'new file, existing file, new folder').toEqual([403, 403, 403])
    expect(await now(), 'the folder after the refusals').toEqual(before)
  })

  it('6b: a person who may only read is refused in parts, and the page sends nothing for them', async () => {
    const { s, app, now, before } = await readOnly('case6-parts')
    const f = await randomFile(s.dir, 'neu.bin', 25 * MiB)
    const statuses = await sendInParts(s.reader, `${app}/neu.bin`, f.file)
    note(`read only, in parts: ${statuses.join(', ')}`)
    expect(statuses.at(-1), `the answers to the parts: ${statuses.join(', ')}`).toBe(403)
    expect(await now(), 'the folder after the parts').toEqual(before)

    const run = await runImport(s.reader, app, [picked(f.file)])
    expect(run.state.failed, 'what the import says').toEqual([{ name: 'neu.bin', reason: 'denied' }])
    expect(run.answers.filter((a) => a.method !== 'GET'), 'requests that write').toHaveLength(0)
    expect(await now(), 'the folder after the refusals').toEqual(before)
  })

  it('6c: a person who may only read is refused when only the last part is sent', async () => {
    const { s, app, now, before } = await readOnly('case6-last')
    const f = await randomFile(s.dir, 'neu.bin', 25 * MiB)
    const lastOf = async (path: string, over: Partial<Part> = {}) =>
      (await putPart(s.reader, partOf(f.file, path, randomUUID(), 2, over))).status
    const fresh = await lastOf(`${app}/neu.bin`)
    const replace = await lastOf(`${app}/da.txt`, { overwrite: true })
    const only = await putPart(s.reader, {
      uploadId: randomUUID(), path: `${app}/neu.txt`, index: 0, total: 1, totalSize: 3, bytes: new Blob(['neu'])
    })
    note(`read only, only the last part: new file ${fresh}, existing file with overwrite ${replace}; an upload of one part ${only.status}`)
    expect([ok(fresh), ok(replace)], `the answers were ${fresh} and ${replace}`).toEqual([false, false])
    expect(only.status, 'an upload that is one part, its own last one').toBe(403)
    expect(await now(), 'the folder after the refusals').toEqual(before)
  })

  // ── case 7 ────────────────────────────────────────────────────────────────

  /** Runs files-import-cut.proof.ts in a process of its own; it ends that process while its third part is on the way. */
  function cutProcess(cut: unknown): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [join(UI, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'vitest.proof-files-import.config.ts'],
        { cwd: UI, env: { ...process.env, PROOF_CUT: JSON.stringify(cut), GITHUB_STEP_SUMMARY: '' }, timeout: 200_000 }
      )
      let output = ''
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (piece) => (output = (output + piece).slice(-3000)))
      child.on('close', (code) => resolve({ code, output }))
    })
  }

  it('7: an import whose process ends after two parts is finished by starting it again', async () => {
    const s = await setup()
    const { app, dav } = await unitFolder(s, 'case7')
    const f = await randomFile(s.dir, 'abgebrochen.bin', 45 * MiB)
    const marker = join(s.dir, 'cut.json')
    const child = await cutProcess({ world, who: s.writer, path: f.path, name: 'abgebrochen.bin', root: app, marker })
    expect(existsSync(marker), `the process did not get to its third part: ${child.output}`).toBe(true)
    const cut = JSON.parse(readFileSync(marker, 'utf8')) as { parts: number; uploadId: string }
    expect(child.code, `the process was to be ended: ${child.output}`).not.toBe(0)
    expect(cut.parts, 'parts answered before the end').toBe(2)
    // the part that was on the way may still be arriving
    await pause(5000)
    const left = (await lsUpload(s.writer, cut.uploadId)) ?? []
    note(`cut off: the upload folder holds ${left.map((e) => `${e.name} (${e.size} bytes)`).join(', ') || 'nothing'}`)
    expect(await names(s.writer, dav), 'the folder after the process ended').toEqual([])

    const again = await runImport(s.writer, app, [picked(f.file)])
    note(`cut off, started again: ${again.state.uploaded} uploaded, ${again.state.skipped} skipped, ${again.state.failed.length} failed`)
    expect(outcome(again), 'the second import').toMatchObject({ uploaded: 1, skipped: 0, failed: [], stopped: null })
    expect(await names(s.writer, dav), 'no duplicate').toEqual(['abgebrochen.bin'])
    expect(await stored(s.writer, `${dav}/abgebrochen.bin`), 'the bytes').toEqual({ sha: f.sha, size: f.file.size })
  })

  // ── case 8 ────────────────────────────────────────────────────────────────

  it('8: what a cancelled upload leaves behind, and where it is counted', async () => {
    const s = await setup()
    const leaver = newPerson('leaver')
    await signIn(leaver)
    await mkdir(leaver, 'Abbruch')
    const f = await randomFile(s.dir, 'abbruch.bin', 35 * MiB)
    const admin = createNextcloudClient()
    const figures = async () => {
      __resetStorageLimitCache()
      return {
        account: await looked(async () => (await admin.userUsage()).get(leaver.id) ?? Number.NaN),
        limit: await looked(async () => (await storageOverview()).usedBytes ?? Number.NaN),
        occ: seen(() => JSON.stringify((JSON.parse(occ('user:info', leaver.id, '--output=json')) as { storage?: unknown }).storage))
      }
    }
    const before = await figures()

    let answered = 0
    const run = await runImport(leaver, 'Abbruch', [picked(f.file)], {
      fetcher: (imported) => async (input, init) => {
        const res = await appFetch(leaver)(input, init)
        if ((input as string).startsWith('/api/files/upload-chunk') && res.ok && ++answered === 2) imported.cancel()
        return res
      }
    })
    expect(run.state.phase, 'the import').toBe('cancelled')
    expect(answered, 'parts answered before the cancel').toBe(2)
    expect(await names(leaver, 'Abbruch'), 'no file').toEqual([])

    // Nextcloud does not list the uploads home of a person: the folder is named by the upload id the page sent
    const ids = [...new Set(run.answers.filter((a) => a.path === '/api/files/upload-chunk').map((a) => a.query.get('uploadId')))]
    expect(ids, 'the upload ids the page sent').toHaveLength(1)
    const where = `/remote.php/dav/uploads/${leaver.id}/${ids[0]}/`
    const inFolder = await looked(() => lsUpload(leaver, String(ids[0])))
    const onDisk = await looked(() => {
      const data = occ('config:system:get', 'datadirectory')
      return inNextcloud(`find '${data}/${leaver.id}' -type f -path '*uploads*' -printf '%s %P\\n'`).split('\n').filter(Boolean)
    })
    const after = await figures()

    const total = (sizes: number[]) => sizes.reduce((sum, size) => sum + size, 0)
    note(`cancelled upload, seen over DAV in ${where}: ${
      Array.isArray(inFolder)
        ? `${total(inFolder.map((e) => e.size))} bytes: ${inFolder.map((e) => `${e.name} (${e.size})`).join(', ') || 'an empty folder'}`
        : (inFolder ?? 'there is no such folder')
    }`)
    note(`cancelled upload, on disk below the account's data: ${
      Array.isArray(onDisk) ? `${total(onDisk.map((line) => Number(line.split(' ')[0])))} bytes in ${onDisk.length} files; ${onDisk.join(' | ')}` : onDisk
    }`)
    note(`cancelled upload, size the app's storage limit reads for the account: ${before.account} before, ${after.account} after`)
    note(`cancelled upload, the customer's figure of the storage limit: ${before.limit} before, ${after.limit} after`)
    note(`cancelled upload, occ user:info storage: ${before.occ} before, ${after.occ} after`)
    note(`cancelled upload, background jobs: mode ${seen(() => occ('config:app:get', 'core', 'backgroundjobs_mode'))}; upload jobs ${seen(() => occ('background-job:list', '--limit=200').split('\n').filter((l) => /upload/i.test(l)).join(' | ') || 'none listed')}`)

    // a look that is wrong or empty is no measurement: the two answered parts have to be in it, at their sizes.
    // Whatever else is listed is printed above and not judged, but for ".file", which would count the parts twice.
    const partBytes = partBytesFor(f.file.size)
    const entries = Array.isArray(inFolder) ? inFolder.map((e) => `${e.name} (${e.size})`) : [inFolder ?? 'there is no such folder']
    expect(entries, 'the upload folder holds the two answered parts').toEqual(
      expect.arrayContaining([`00001 (${partBytes})`, `00002 (${partBytes})`])
    )
    expect(entries.filter((e) => e.startsWith('.file ')), 'the entry that stands for all parts is not counted').toEqual([])
    expect(Array.isArray(onDisk), `the files on disk were not read: ${String(onDisk)}`).toBe(true)
    for (const [what, value] of Object.entries({ accountBefore: before.account, accountAfter: after.account, limitBefore: before.limit, limitAfter: after.limit })) {
      expect(Number.isFinite(value), `${what} was not read: ${value}`).toBe(true)
    }
  })

  // ── numbers ───────────────────────────────────────────────────────────────

  it('9: 200 files of 100 KB through ImportRun, three at a time: the time and the refusals', async () => {
    const s = await setup()
    const { app, dav } = await unitFolder(s, 'numbers')
    const files = Array.from({ length: 200 }, (_, i) => picked(new File([randomBytes(100 * 1024)], `Datei ${String(i + 1).padStart(3, '0')}.bin`)))
    const from = sent.length
    const started = performance.now()
    const run = await runImport(s.writer, app, files)
    const took = performance.now() - started
    const toNextcloud = sent.slice(from)
    const bad = (status: number) => status === 429 || status >= 500
    const byApp = run.answers.filter((a) => bad(a.status))
    const byNextcloud = toNextcloud.filter((c) => bad(c.status) || c.status === 0)
    note(`200 files of 100 KB: ${seconds(took)}; answers of the app 429 or 5xx: ${byApp.length} of ${run.answers.length}; of Nextcloud: ${byNextcloud.length} of ${toNextcloud.length} requests`)

    expect(outcome(run), 'the import').toMatchObject({ uploaded: 200, failed: [], stopped: null })
    expect((await ls(s.writer, dav)).size, 'files in the folder').toBe(200)
  })

  // ── case 10 ───────────────────────────────────────────────────────────────

  // two dates a file can have on a device, years before the run, with a fraction of a second
  const FIRST = Date.UTC(2009, 4, 17, 12, 30, 45, 999)
  const SECOND = Date.UTC(2014, 1, 3, 4, 5, 6, 1)
  const whole = (ms: number) => Math.floor(ms / 1000)
  const day = (at: number) => new Date(at * 1000).toISOString()

  /** The modification date Nextcloud lists for a file (PROPFIND getlastmodified), in whole seconds. */
  async function modified(who: Person, path: string): Promise<number> {
    const res = await nc(who, filesPath(who, path), {
      method: 'PROPFIND',
      headers: { Depth: '0', 'Content-Type': 'application/xml' },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getlastmodified/></d:prop></d:propfind>'
    })
    if (res.status !== 207) throw new Error(`Nextcloud answered ${res.status} to PROPFIND ${path}`)
    const doc = new DOMParser().parseFromString(await res.text(), 'text/xml')
    const text = doc.getElementsByTagNameNS('DAV:', 'getlastmodified')[0]?.textContent ?? ''
    const ms = Date.parse(text)
    if (Number.isNaN(ms)) throw new Error(`no modification date is listed for ${path}: ${JSON.stringify(text)}`)
    return ms / 1000
  }

  /** A file of these bytes with this date, as a browser hands a picked one over. */
  const dated = (file: File, lastModified: number) => new File([file], file.name, { lastModified })

  it.each([['10a', 'one request', 200 * 1024], ['10b', 'parts', 25 * MiB]])(
    '%s: a file sent in %s has the date it had on the device when it is new, and the date of its arrival when it replaces another',
    async (_case, how, size) => {
      const s = await setup()
      const { app, dav } = await unitFolder(s, how === 'parts' ? 'case10-parts' : 'case10-one')
      const path = `${dav}/datiert.bin`
      /** The dates the page named in its requests that write. */
      const namedIn = (run: { answers: { method: string; query: URLSearchParams }[] }) =>
        run.answers.filter((a) => a.method !== 'GET').map((a) => a.query.get('mtime'))
      const requests = (file: File) => (how === 'parts' ? partCount(file.size) : 1)

      const one = await randomFile(s.dir, 'datiert.bin', size)
      const first = await runImport(s.writer, app, [picked(dated(one.file, FIRST))])
      expect(outcome(first), 'the import').toMatchObject({ uploaded: 1, failed: [], stopped: null })
      const asNew = await modified(s.writer, path)

      const two = await randomFile(s.dir, 'datiert.bin', size + 1024)
      const from = Math.floor(Date.now() / 1000) - 120
      const second = await runImport(s.writer, app, [picked(dated(two.file, SECOND))], { choice: 'replace' })
      expect(outcome(second), 'the import that replaces it').toMatchObject({ uploaded: 1, failed: [], stopped: null })
      const overwritten = await modified(s.writer, path)
      const on = versionsOn()
      const kept = on ? await versionsOf(s.writer, dav, 'datiert.bin') : []
      note(`date, ${how}: listed as ${day(asNew)} when new and ${day(overwritten)} when overwritten; versions ${on ? `on, ${kept.length} listed` : 'off'}`)

      expect(namedIn(first), 'what the page named for the new file').toEqual(Array(requests(one.file)).fill(String(whole(FIRST))))
      expect(namedIn(second), 'what the page named for the other file').toEqual(Array(requests(two.file)).fill(null))
      expect(asNew, 'the date of the new file').toBe(whole(FIRST))
      expect(overwritten, 'the date of the overwritten file').toBeGreaterThanOrEqual(from)
      expect(overwritten, 'the date of the overwritten file').toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 120)
      expect(await stored(s.writer, path), 'the bytes after the overwrite').toEqual({ sha: two.sha, size: two.file.size })
      expect(!on || kept.includes(one.sha), 'with versions on, the versions hold the file that was replaced').toBe(true)
    }
  )

  it('10c: a date that is none does not fail an upload, which is then dated by its arrival', async () => {
    const s = await setup()
    const { app, dav } = await unitFolder(s, 'case10-none')
    // one second after 1970, which the page names and the app leaves out; and a year ahead of the clock
    const early = new File([randomBytes(1000)], 'früh.bin', { lastModified: 1000 })
    const late = dated((await randomFile(s.dir, 'spät.bin', 25 * MiB)).file, Date.now() + 365 * 86_400_000)
    // what Nextcloud itself answers to such a date: only printed
    const direct = await looked(async () => (await nc(s.writer, filesPath(s.writer, `${dav}/direkt.bin`), {
      method: 'PUT', headers: { 'X-OC-Mtime': '1' }, body: 'x'
    })).status)

    const from = Math.floor(Date.now() / 1000) - 120
    const run = await runImport(s.writer, app, [picked(early), picked(late)])
    const dates = { early: await modified(s.writer, `${dav}/früh.bin`), late: await modified(s.writer, `${dav}/spät.bin`) }
    const to = Math.floor(Date.now() / 1000) + 120
    note(`date that is none: listed as ${day(dates.early)} and ${day(dates.late)}; Nextcloud itself answers ${direct} to a PUT that names second 1`)

    expect(outcome(run), 'the import').toMatchObject({ uploaded: 2, failed: [], stopped: null })
    for (const [which, at] of Object.entries(dates)) {
      expect(at, `the date of the ${which} file is that of the upload`).toBeGreaterThanOrEqual(from)
      expect(at, `the date of the ${which} file is that of the upload`).toBeLessThanOrEqual(to)
    }
  })

  it('10d: a file replaced by another of the same date: the new bytes, and the versions hold the replaced ones', async () => {
    const s = await setup()
    const { app, dav } = await unitFolder(s, 'case10-same')
    const path = `${dav}/gleich.bin`
    const one = await randomFile(s.dir, 'gleich.bin', 200 * 1024)
    const two = await randomFile(s.dir, 'gleich.bin', 201 * 1024)
    const first = await runImport(s.writer, app, [picked(dated(one.file, FIRST))])
    await pause(2000)
    const second = await runImport(s.writer, app, [picked(dated(two.file, FIRST))], { choice: 'replace' })
    const on = versionsOn()
    const kept = on ? await looked(() => versionsOf(s.writer, dav, 'gleich.bin')) : []
    note(`same date replaced: versions ${
      on
        ? Array.isArray(kept) ? `on, ${kept.length} listed, the replaced bytes ${kept.includes(one.sha) ? 'among them' : 'NOT among them'}` : `on, ${kept}`
        : 'off'
    }`)

    expect(outcome(first), 'the import').toMatchObject({ uploaded: 1, failed: [], stopped: null })
    expect(outcome(second), 'the import that replaces it').toMatchObject({ uploaded: 1, failed: [], stopped: null })
    expect(await modified(s.writer, path), 'the date of the file').toBeGreaterThan(whole(FIRST))
    expect(!on || (Array.isArray(kept) && kept.includes(one.sha)), 'with versions on, the versions hold the file that was replaced').toBe(true)
    expect(await stored(s.writer, path), 'the bytes').toEqual({ sha: two.sha, size: two.file.size })
  })
})
