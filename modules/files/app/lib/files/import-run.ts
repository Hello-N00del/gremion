// One import of picked or dropped files into a folder: see what is there, ask once about files that differ, make
// the folders, then send a few files at a time. It talks to /api/files only, so Nextcloud decides what the person
// may do, and it keeps File handles, never file contents.
import { get, writable } from 'svelte/store'
import { folderNameProblem } from './folder-name'
import type { PickedFile, Selection } from './import-selection'
import { PART_BYTES, partBytesFor, STORAGE_UNCHECKED } from './upload-limit'

export type ConflictChoice = 'replace' | 'keep' | 'skip'

export type FailureReason =
  | 'name' // a name that is not accepted
  | 'unreadable' // the browser could not read it
  | 'folder' // its folder could not be made or read
  | 'blocked' // a file is where a folder should be, or a folder where the file should be
  | 'taken' // a file with the name appeared meanwhile
  | 'partial' // the connection broke, and a file of another size has the name now
  | 'denied'
  | 'full'
  | 'unchecked'
  | 'session'
  | 'unreachable'
  | 'server'

interface Failure {
  name: string
  reason: FailureReason
}

export interface RunningFile {
  id: number
  name: string
  size: number
  sent: number
}

export interface ImportState {
  /** Counts the imports of this page, a retry included. */
  run: number
  /** The target folder as the person reads it. */
  into: string
  phase: 'checking' | 'asking' | 'uploading' | 'done' | 'cancelled'
  total: number
  uploaded: number
  skipped: number
  bytesTotal: number
  bytesSent: number
  running: RunningFile[]
  failed: Failure[]
  /** Set while the one question about files of another size is open. */
  conflicts: { count: number; names: string[] } | null
  /** Why the import ended early; null when every file got its turn. */
  stopped: FailureReason | null
}

/** The number of the last import; every start takes the next one, so that a page can tell two imports apart. */
let runs = 0

/** Files sent at the same time. */
const AT_A_TIME = 3
/** After this many files in a row that did not get through, the target folder is asked whether it still answers. */
const CHECK_AFTER = 10
/** Refusals that hold for every file that is left. A full storage is not one: a smaller file may still fit. */
const FOR_ALL: ReadonlySet<FailureReason> = new Set(['session', 'unchecked'])

interface Entry {
  isDir: boolean
  size: number | null
  /** As the listing gives it: percent-encoded, a unit's folder under its unit id. */
  address: string
}

interface Folder {
  address: string
  entries: Map<string, Entry>
  exists: boolean
  /** False where the listing says nothing can be created: no new file is sent there. */
  writable: boolean
  failed: FailureReason | null
}

interface Job {
  item: PickedFile
  folder: Folder
  address: string
  overwrite: boolean
  /** Its one request did not get through at least once. */
  broke: boolean
}

class Refused extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason)
  }
}

const pathOf = (item: PickedFile) => [...item.dirs, item.file.name].join('/')
const nfc = (name: string) => name.normalize('NFC')
const childAddress = (folder: string, name: string) => (folder ? `${folder}/` : '') + encodeURIComponent(name)
const newFolder = (address: string, over: Partial<Folder> = {}): Folder => ({
  address,
  entries: new Map(),
  exists: false,
  writable: true,
  failed: null,
  ...over,
})

/** "a.pdf" -> "a (2).pdf" */
function numberedName(name: string, n: number): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`
}

/** Whether the browser can still read it. Chromium gives a removed file the size 0 and reads an empty slice of it without
 *  an error, so what says it is empty is read as a whole. */
function readable(body: Blob): Promise<boolean> {
  const probe = body.size > 0 ? body.slice(0, 1) : body
  return probe.arrayBuffer().then(() => true, () => false)
}

async function reasonOf(res: Response): Promise<FailureReason> {
  switch (res.status) {
    case 400:
      return 'name'
    case 401:
      return 'session'
    case 403:
      return 'denied'
    case 409:
      return 'taken'
    case 507:
      return 'full'
    case 503: {
      const body = (await res.json().catch(() => null)) as { code?: unknown } | null
      return body?.code === STORAGE_UNCHECKED ? 'unchecked' : 'unreachable'
    }
    case 429:
    case 502:
    case 504:
      return 'unreachable'
    default:
      return 'server'
  }
}

export interface ImportRunOptions {
  /** The target folder, decoded; '' is the top level. */
  root: string
  into?: string
  onChange: (state: ImportState) => void
  fetcher?: typeof fetch
  /** The pauses before a request that did not get through is sent again. */
  retryDelays?: number[]
}

export class ImportRun {
  private state!: ImportState
  private abort = new AbortController()
  /** What was answered for a file that was in the question, and the size the file of that name had then. */
  private answers = new Map<PickedFile, { choice: ConflictChoice; size: number | null }>()
  private answered: ((choice: ConflictChoice | null) => void) | null = null
  /** The upload folder of a file sent in parts, by where it goes and how large it is. */
  private uploadIds = new Map<string, string>()
  private pending = new Set<PickedFile>()
  private failedFiles: PickedFile[] = []
  /** The file of this import that has a name (NFC, from the target folder down): no other one is written under it. It
   *  holds for a try again too, where that file may not be in the selection any more. */
  private claimed = new Map<string, PickedFile>()
  private failedFolders: string[][] = []
  private unreadable: string[] = []
  private inARow = 0
  private nextId = 0
  /** The smallest size the storage had no room for. */
  private fullFrom = Infinity

  constructor(private readonly options: ImportRunOptions) {}

  answer(choice: ConflictChoice): void {
    this.answered?.(choice)
  }

  cancel(): void {
    this.abort.abort()
    this.answered?.(null)
  }

  /** The files and folders that did not get through, once more. An answer about differing files stands for the files
   *  that were in the question; any other file that differs now is asked about. */
  retry(onChange = this.options.onChange): Promise<void> {
    const files = this.failedFiles
    const folders = this.failedFolders
    const unreadable = this.unreadable
    this.options.onChange = onChange
    return this.start({ files, folders, unreadable })
  }

  /** A dropped folder takes the browser a while to read: the import runs, and can be cancelled, from the drop on. */
  async start(picked: Selection | Promise<Selection>): Promise<void> {
    this.abort = new AbortController()
    this.pending = new Set()
    this.failedFiles = []
    this.failedFolders = []
    this.unreadable = []
    this.inARow = 0
    this.fullFrom = Infinity
    this.state = {
      run: ++runs,
      into: this.options.into ?? this.options.root,
      phase: 'checking',
      total: 0,
      uploaded: 0,
      skipped: 0,
      bytesTotal: 0,
      bytesSent: 0,
      running: [],
      failed: [],
      conflicts: null,
      stopped: null,
    }
    this.emit()
    try {
      const selection = await this.unlessCancelled(picked)
      this.pending = new Set(selection.files)
      this.unreadable = selection.unreadable
      this.state.total = selection.files.length + selection.unreadable.length
      this.state.failed = selection.unreadable.map((name) => ({ name, reason: 'unreadable' }))
      this.emit()
      await this.work(selection)
    } catch (err) {
      if (!this.abort.signal.aborted) {
        console.error('[FileBrowser] import failed', err)
        this.state.stopped ??= err instanceof Refused ? err.reason : 'server'
      }
    }
    // what an early end left over is listed with that reason, so that "try again" takes it
    const stopped = this.state.stopped
    if (stopped && !this.abort.signal.aborted) for (const item of this.pending) this.fail(item, stopped)
    this.state.running = []
    this.state.conflicts = null
    this.state.phase = this.abort.signal.aborted ? 'cancelled' : 'done'
    this.emit()
  }

  private emit(): void {
    this.options.onChange({ ...this.state, running: this.state.running.map((r) => ({ ...r })) })
  }

  private get over(): boolean {
    return this.abort.signal.aborted || this.state.stopped !== null
  }

  private fail(item: PickedFile, reason: FailureReason): void {
    this.pending.delete(item)
    this.failedFiles.push(item)
    this.state.failed.push({ name: pathOf(item), reason })
  }

  private failFolder(path: string[], reason: FailureReason): void {
    this.failedFolders.push(path)
    // a trailing slash says it is a folder
    this.state.failed.push({ name: [...path, ''].join('/'), reason })
  }

  private skip(item: PickedFile): void {
    this.pending.delete(item)
    this.state.skipped++
  }

  private taken(item: PickedFile, name: string): boolean {
    const by = this.claimed.get([...item.dirs, name].map(nfc).join('/'))
    return by !== undefined && by !== item
  }

  private claim(item: PickedFile, name: string): void {
    this.claimed.set([...item.dirs, name].map(nfc).join('/'), item)
  }

  private unlessCancelled<T>(value: T | Promise<T>): Promise<T> {
    const { signal } = this.abort
    const cancelled = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    return Promise.race([value, cancelled])
  }

  private wait(ms: number): Promise<void> {
    const signal = this.abort.signal
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal.addEventListener('abort', done)
    })
  }

  /** A request that waits when the proxy says too many, and tries again when it did not get through. */
  private async request(url: string, init: RequestInit = {}, onBroken?: () => void): Promise<Response> {
    const delays = this.options.retryDelays ?? [1000, 5000]
    let busy = 0
    let broken = 0
    for (;;) {
      this.abort.signal.throwIfAborted()
      let res: Response
      try {
        res = await (this.options.fetcher ?? fetch)(url, { ...init, signal: this.abort.signal })
      } catch (err) {
        this.abort.signal.throwIfAborted()
        // a file that is gone or was changed since it was picked breaks the request too: trying again does not help
        const gone = init.body instanceof Blob && !(await readable(init.body))
        this.abort.signal.throwIfAborted()
        if (gone) throw new Refused('unreadable')
        onBroken?.()
        if (broken >= delays.length) throw new Refused('unreachable')
        console.warn('[FileBrowser] a request did not get through', err)
        await this.wait(delays[broken++])
        continue
      }
      if (res.status === 429 && busy < 20) {
        busy++
        const seconds = Number(res.headers.get('retry-after') ?? '5')
        await this.wait(Math.min(Number.isFinite(seconds) ? seconds : 5, 60) * 1000)
        continue
      }
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        onBroken?.()
        if (broken < delays.length) {
          await this.wait(delays[broken++])
          continue
        }
      }
      return res
    }
  }

  /** What is in a folder by name, and whether anything can be created there; null when there is no such folder. */
  private async list(address: string): Promise<{ entries: Map<string, Entry>; writable: boolean } | null> {
    // ?list=1: the listing straight away, without the API first asking whether the path is a file
    const res = await this.request(`/api/files/${address}?list=1`)
    if (res.status === 404) return null
    if (!res.ok) throw new Refused(await reasonOf(res))
    const body = (await res.json().catch(() => null)) as {
      success?: boolean
      can_create?: boolean
      files?: Array<{ path: string; name: string; is_dir: boolean; size: number | null }>
    } | null
    if (!body?.success || !body.files) throw new Refused('server')
    const entries = new Map(body.files.map((f) => [nfc(f.name), { isDir: f.is_dir, size: f.size, address: f.path }]))
    return { entries, writable: body.can_create !== false }
  }

  private async openFolder(address: string): Promise<Folder> {
    try {
      const listing = await this.list(address)
      return listing ? newFolder(address, { ...listing, exists: true }) : newFolder(address, { failed: 'folder' })
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      if (FOR_ALL.has(err.reason)) this.state.stopped = err.reason
      return newFolder(address, { failed: err.reason })
    }
  }

  private async work(selection: Selection): Promise<void> {
    const refused = (names: string[]) => names.some((n) => folderNameProblem(n) !== null)
    const files = selection.files.filter((item) => {
      if (!refused([...item.dirs, item.file.name])) return true
      this.fail(item, 'name')
      return false
    })

    // every folder that is needed, parents first
    const paths = new Map<string, string[]>()
    const need = (dirs: string[]) => {
      for (let i = 1; i <= dirs.length; i++) paths.set(dirs.slice(0, i).join('/'), dirs.slice(0, i))
    }
    for (const item of files) need(item.dirs)
    for (const dirs of selection.folders) {
      if (refused(dirs)) this.failFolder(dirs, 'name')
      else need(dirs)
    }
    const ordered = [...paths.values()].sort((a, b) => a.length - b.length)

    const folders = new Map<string, Folder>()
    const at = (dirs: string[]) => folders.get(dirs.join('/'))!
    const root = this.options.root.split('/').filter(Boolean).map(encodeURIComponent).join('/')
    folders.set('', await this.openFolder(root))
    for (const dirs of ordered) {
      if (this.over) return
      const parent = at(dirs.slice(0, -1))
      const name = dirs[dirs.length - 1]
      const entry = parent.entries.get(nfc(name))
      let folder: Folder
      if (parent.failed) folder = newFolder('', { failed: parent.failed })
      else if (entry && !entry.isDir) folder = newFolder('', { failed: 'blocked' })
      else if (entry) folder = await this.openFolder(entry.address)
      else folder = newFolder(childAddress(parent.address, name))
      folders.set(dirs.join('/'), folder)
    }
    if (this.over) return

    const jobs: Job[] = []
    const differing: Array<{ item: PickedFile; folder: Folder; existing: Entry }> = []
    /** Files whose name another file of the selection has. */
    const seconds: Array<{ item: PickedFile; folder: Folder }> = []
    const add = (item: PickedFile, folder: Folder, address: string, overwrite = false) =>
      jobs.push({ item, folder, address, overwrite, broke: false })
    /** Under the next free numbered name. */
    const keepBoth = (item: PickedFile, folder: Folder) => {
      for (let n = 2; ; n++) {
        const name = numberedName(item.file.name, n)
        if (this.taken(item, name)) continue
        const copy = folder.entries.get(nfc(name))
        // a numbered copy of the same size is this file from an earlier run
        const earlier = copy !== undefined && !copy.isDir && copy.size === item.file.size
        if (copy && !earlier) continue
        this.claim(item, name)
        if (earlier) this.skip(item)
        else if (!folder.writable) this.fail(item, 'denied')
        else add(item, folder, childAddress(folder.address, name))
        return
      }
    }
    // A file that is there with its size comes first: no other file of its name may then write over it.
    const open = files.filter((item) => {
      const existing = at(item.dirs).entries.get(nfc(item.file.name))
      if (!existing || existing.isDir || existing.size !== item.file.size || this.taken(item, item.file.name)) return true
      this.claim(item, item.file.name)
      this.skip(item)
      return false
    })
    for (const item of open) {
      const folder = at(item.dirs)
      if (folder.failed) {
        this.fail(item, folder.failed)
        continue
      }
      const existing = folder.entries.get(nfc(item.file.name))
      if (existing?.isDir) this.fail(item, 'blocked')
      else if (this.taken(item, item.file.name)) seconds.push({ item, folder })
      else if (existing) differing.push({ item, folder, existing })
      else if (!folder.writable) this.fail(item, 'denied')
      else {
        this.claim(item, item.file.name)
        add(item, folder, childAddress(folder.address, item.file.name))
      }
    }

    const unasked = differing.filter(({ item, existing }) => this.answers.get(item)?.size !== existing.size)
    if (unasked.length > 0) {
      this.state.phase = 'asking'
      this.state.conflicts = { count: unasked.length, names: unasked.slice(0, 5).map((d) => pathOf(d.item)) }
      this.emit()
      const choice = await new Promise<ConflictChoice | null>((resolve) => (this.answered = resolve))
      this.answered = null
      this.state.conflicts = null
      if (!choice) return
      for (const { item, existing } of unasked) this.answers.set(item, { choice, size: existing.size })
    }
    for (const { item, folder, existing } of differing) {
      const { choice } = this.answers.get(item)!
      if (choice === 'skip') this.skip(item)
      // one file replaces the one that is there; a second one of the name is kept beside it
      else if (choice === 'replace' && !this.taken(item, item.file.name)) {
        this.claim(item, item.file.name)
        add(item, folder, existing.address, true)
      } else keepBoth(item, folder)
    }
    for (const { item, folder } of seconds) keepBoth(item, folder)

    this.state.phase = 'uploading'
    this.state.bytesTotal = jobs.reduce((sum, job) => sum + job.item.file.size, 0)
    this.emit()

    for (const dirs of ordered) {
      if (this.over) return
      const folder = at(dirs)
      if (folder.exists || folder.failed) continue
      folder.failed = at(dirs.slice(0, -1)).failed ?? (await this.makeFolder(folder))
    }
    for (const dirs of selection.folders) {
      const folder = folders.get(dirs.join('/'))
      // an empty folder that could not be made has no file to carry the reason
      if (folder?.failed && !files.some((f) => dirs.every((name, i) => f.dirs[i] === name))) this.failFolder(dirs, folder.failed)
    }

    // One file in parts at a time, so that Nextcloud assembles one at a time and the storage count stays close to what
    // is stored. The others of the few at a time take the files that go as one request.
    const inParts = jobs.filter((job) => job.item.file.size > PART_BYTES)
    const whole = jobs.filter((job) => job.item.file.size <= PART_BYTES)
    const drain = async (queue: Job[]) => {
      while (queue.length > 0 && !this.over) {
        const job = queue.shift()!
        if (job.folder.failed) this.fail(job.item, job.folder.failed)
        // as large as one there was no room for, or larger: not sent at all
        else if (job.item.file.size >= this.fullFrom) this.fail(job.item, 'full')
        else await this.send(job, root)
      }
    }
    const others = Array.from({ length: AT_A_TIME - 1 }, () => drain(whole))
    await Promise.all([drain(inParts).then(() => drain(whole)), ...others])
  }

  /** Null when the folder is there now. */
  private async makeFolder(folder: Folder): Promise<FailureReason | null> {
    try {
      const res = await this.request(`/api/files/${folder.address}?mkdir=true`, { method: 'PUT' })
      if (res.ok) return null
      const reason = await reasonOf(res)
      if (FOR_ALL.has(reason)) this.state.stopped = reason
      // somebody else may have made it meanwhile
      else if (await this.list(folder.address)) return null
      return reason === 'denied' || FOR_ALL.has(reason) ? reason : 'folder'
    } catch (err) {
      if (err instanceof Refused) return err.reason
      throw err
    }
  }

  private async send(job: Job, root: string): Promise<void> {
    const { file } = job.item
    const row: RunningFile = { id: ++this.nextId, name: pathOf(job.item), size: file.size, sent: 0 }
    this.state.running.push(row)
    this.emit()
    let reason: FailureReason | null = null
    try {
      const res = file.size <= PART_BYTES ? await this.putWhole(job) : await this.putParts(job, row)
      if (!res.ok) reason = await reasonOf(res)
    } catch (err) {
      if (this.abort.signal.aborted) return
      if (!(err instanceof Refused)) console.error('[FileBrowser] upload failed', err)
      reason = err instanceof Refused ? err.reason : 'server'
    }
    // the file may be there although the answer was lost, or a second try found the first one done
    if (reason === 'taken' || reason === 'unreachable' || reason === 'server') {
      const found = await this.arrived(job)
      if (found === 'same') reason = null
      // what has the name may be what a broken try of this very file left behind: not somebody else's file
      else if (found === 'other' && job.broke && !job.overwrite) reason = 'partial'
      if (this.abort.signal.aborted) return
    }
    this.state.running = this.state.running.filter((r) => r !== row)
    this.state.bytesSent += row.size - row.sent
    if (reason === null) {
      this.pending.delete(job.item)
      this.state.uploaded++
      this.inARow = 0
    } else {
      this.fail(job.item, reason)
      if (reason === 'full') this.fullFrom = Math.min(this.fullFrom, file.size)
      if (FOR_ALL.has(reason)) this.state.stopped = reason
      else if (reason === 'unreachable' && ++this.inARow >= CHECK_AFTER) {
        // many files in a row: the storage is away, or these names are not taken. The folder's listing tells which
        this.inARow = 0
        const answers = await this.list(root).then(Boolean, () => false)
        if (!answers && !this.abort.signal.aborted) this.state.stopped = 'unreachable'
      }
    }
    this.emit()
  }

  /** What has the job's name now: a file of its size, something else, or nothing that could be seen. */
  private async arrived(job: Job): Promise<'same' | 'other' | 'none'> {
    try {
      const entries = (await this.list(job.folder.address))?.entries
      const segment = job.address.slice(job.address.lastIndexOf('/') + 1)
      const entry = entries?.get(nfc(decodeURIComponent(segment)))
      if (!entry) return 'none'
      return entry.size === job.item.file.size ? 'same' : 'other'
    } catch {
      return 'none'
    }
  }

  private putWhole(job: Job): Promise<Response> {
    const { item, address, overwrite } = job
    // ?overwrite=false: the listing was taken earlier, so the server is told to keep whatever has the name now
    const query = String(new URLSearchParams(overwrite ? {} : { overwrite: 'false', ...dated(item.file) }))
    return this.request(
      `/api/files/${address}${query ? `?${query}` : ''}`,
      { method: 'PUT', headers: { 'Content-Type': item.file.type || 'application/octet-stream' }, body: item.file },
      () => (job.broke = true),
    )
  }

  /** The parts of one file strictly in order; a part that did not get through is sent again by itself. */
  private async putParts({ item, address, overwrite }: Job, row: RunningFile): Promise<Response> {
    const { file } = item
    const { size } = row
    const bytes = partBytesFor(size)
    const parts = Math.ceil(size / bytes)
    // a file sent again goes into the same upload folder: its parts are written over, not added to the server's disk
    const sentTo = `${address} ${size}`
    const uploadId = this.uploadIds.get(sentTo) ?? crypto.randomUUID()
    this.uploadIds.set(sentTo, uploadId)
    const finalPath = address.split('/').map(decodeURIComponent).join('/')
    for (let index = 0; ; index++) {
      // removed or changed on the device meanwhile: its parts would not make one file
      if (file.size !== size) throw new Refused('unreadable')
      const query = new URLSearchParams({
        uploadId,
        finalPath,
        chunkIndex: String(index),
        totalChunks: String(parts),
        totalSize: String(size),
        ...(overwrite ? { overwrite: 'true' } : dated(file)),
      })
      const end = Math.min(size, (index + 1) * bytes)
      const res = await this.request(`/api/files/upload-chunk?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file.slice(index * bytes, end),
      })
      if (!res.ok || index === parts - 1) return res
      const sent = end - row.sent
      row.sent = end
      this.state.bytesSent += sent
      this.emit()
    }
  }
}

/**
 * The date the file has on the device, as an upload names it: whole seconds. A browser that has none gives 0.
 * Only for a new file: the server tells the versions of a file apart by their dates, so a replacing file is dated by its arrival.
 */
function dated(file: File): { mtime?: string } {
  const seconds = Math.floor(file.lastModified / 1000)
  return seconds > 0 ? { mtime: String(seconds) } : {}
}

/** The import of this page. It lives beside the component, so that opening another folder does not end it. */
export const importState = writable<ImportState | null>(null)
let current: ImportRun | null = null

export function importRunning(): boolean {
  const state = get(importState)
  return state !== null && state.phase !== 'done' && state.phase !== 'cancelled'
}

export function startImport(root: string, into: string, selection: Selection | Promise<Selection>): void {
  if (importRunning()) return
  current = new ImportRun({ root, into, onChange: (state) => importState.set(state) })
  void current.start(selection)
}

export const answerConflict = (choice: ConflictChoice): void => current?.answer(choice)
export const cancelImport = (): void => current?.cancel()

export function retryImport(): void {
  if (!importRunning()) void current?.retry()
}

export function closeImport(): void {
  if (importRunning()) return
  current = null
  importState.set(null)
}

/** Test seam: end and forget the import. */
export function __resetImport(): void {
  current?.cancel()
  current = null
  importState.set(null)
}
