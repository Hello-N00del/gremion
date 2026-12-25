import { describe, expect, it } from 'vitest'
import { ImportRun, type ConflictChoice, type ImportState } from './import-run'
import { selectionFromDrop, selectionFromFiles } from './import-selection'
import { PART_BYTES } from './upload-limit'

const MIB = 1024 * 1024

/** A test file has no date unless a case gives it one: a File made here would otherwise be dated now. */
function file(name: string, bytes = 3, path?: string, lastModified = 0): File {
  const f = new File(['x'], name, { lastModified })
  Object.defineProperty(f, 'size', { value: bytes })
  if (path) Object.defineProperty(f, 'webkitRelativePath', { value: path })
  return f
}

interface Call {
  method: string
  url: string
  body: unknown
}

const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/')
const dec = (path: string) => path.split('/').map(decodeURIComponent).join('/')

/** A files API with folders and file sizes, answering as the routes do. */
function server(initial: Record<string, number> = {}, folders: string[] = []) {
  const files = new Map(Object.entries(initial))
  const dirs = new Set(['', ...folders])
  for (const path of files.keys()) {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
  }
  const calls: Call[] = []
  /** Answers given instead of the normal one, first match wins and is used once. */
  const scripted: Array<{ match: (c: Call) => boolean; answer: () => Response }> = []
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

  const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
    const call = { method: init?.method ?? 'GET', url, body: init?.body }
    calls.push(call)
    const at = scripted.findIndex((s) => s.match(call))
    if (at !== -1) return scripted.splice(at, 1)[0].answer()
    const parsed = new URL(url, 'http://localhost')
    if (parsed.pathname === '/api/files/upload-chunk') {
      const q = parsed.searchParams
      const path = q.get('finalPath')!
      if (Number(q.get('chunkIndex')) === Number(q.get('totalChunks')) - 1) {
        if (files.has(path) && q.get('overwrite') !== 'true') return json(409, {})
        files.set(path, Number(q.get('totalSize')))
      }
      return json(200, { success: true })
    }
    const path = dec(parsed.pathname.slice('/api/files/'.length))
    if (call.method === 'GET') {
      if (!dirs.has(path)) return json(404, {})
      const prefix = path ? `${path}/` : ''
      const direct = (p: string) => p !== '' && p.startsWith(prefix) && !p.slice(prefix.length).includes('/')
      return json(200, {
        success: true,
        files: [
          ...[...dirs].filter(direct).map((p) => ({ path: enc(p), name: p.slice(prefix.length), is_dir: true, size: 0 })),
          ...[...files].filter(([p]) => direct(p)).map(([p, size]) => ({ path: enc(p), name: p.slice(prefix.length), is_dir: false, size })),
        ],
      })
    }
    if (parsed.searchParams.get('mkdir') === 'true') {
      if (dirs.has(path)) return json(502, {})
      dirs.add(path)
      return json(200, { success: true })
    }
    if (files.has(path) && parsed.searchParams.get('overwrite') === 'false') return json(409, {})
    files.set(path, (call.body as Blob).size)
    return json(200, { success: true })
  }
  const writes = () => calls.filter((c) => c.method !== 'GET')
  return { files, dirs, calls, writes, scripted, fetcher: fetcher as typeof fetch, json }
}

async function run(
  api: ReturnType<typeof server>,
  files: File[],
  { choice, root = '' }: { choice?: ConflictChoice; root?: string } = {},
) {
  const states: ImportState[] = []
  const importRun = new ImportRun({ root, fetcher: api.fetcher, retryDelays: [0, 0], onChange: (s) => {
    states.push(s)
    if (s.phase === 'asking' && choice) queueMicrotask(() => importRun.answer(choice))
  } })
  await importRun.start(selectionFromFiles(files))
  return { importRun, states, end: states.at(-1)! }
}

/** File sizes are what a File says they are; a slice of a test file is shorter, so the parts are checked by their range. */
const partsOf = (calls: Call[]) => calls.filter((c) => c.url.includes('upload-chunk')).map((c) => new URL(c.url, 'http://localhost').searchParams)

describe('ImportRun', () => {
  it('sends a file up to one part as one PUT that may not replace anything, a larger one in parts, in order', async () => {
    const api = server()
    const big = file('video.mp4', 2 * PART_BYTES + 5)
    const slices: Array<[number, number]> = []
    big.slice = (from?: number, to?: number) => {
      slices.push([from!, to!])
      return new Blob(['p'])
    }
    const { end } = await run(api, [file('a b.txt', 3), big])

    expect(api.writes().filter((c) => c.method === 'PUT').map((c) => c.url)).toEqual(['/api/files/a%20b.txt?overwrite=false'])
    const parts = partsOf(api.calls)
    expect(parts.map((p) => p.get('chunkIndex'))).toEqual(['0', '1', '2'])
    expect(new Set(parts.map((p) => p.get('uploadId'))).size).toBe(1)
    expect(parts.map((p) => [p.get('totalChunks'), p.get('totalSize'), p.get('finalPath'), p.get('overwrite')])).toEqual(
      Array(3).fill(['3', String(big.size), 'video.mp4', null]),
    )
    expect(slices).toEqual([[0, PART_BYTES], [PART_BYTES, 2 * PART_BYTES], [2 * PART_BYTES, big.size]])
    expect(end).toMatchObject({ phase: 'done', uploaded: 2, skipped: 0, failed: [] })
  })

  it('a file of 200 GiB still goes in at most 10000 parts, each below the request limit', async () => {
    const api = server()
    const huge = file('archive.tar', 200 * 1024 * MIB)
    huge.slice = () => new Blob(['p'])
    api.scripted.push({ match: (c) => c.url.includes('upload-chunk'), answer: () => api.json(507, {}) })
    await run(api, [huge])
    const [first] = partsOf(api.calls)
    expect(Number(first.get('totalChunks'))).toBeLessThanOrEqual(10000)
    expect(huge.size / Number(first.get('totalChunks'))).toBeLessThan(100 * MIB)
  })

  it('makes subfolders parents first, once each, and lists each existing folder once', async () => {
    const api = server({}, ['Archiv'])
    const picked = ['Archiv/2024/b.txt', 'Archiv/2024/c.txt', 'Archiv/a.txt'].map((p) => file(p.split('/').pop()!, 3, p))
    const { end } = await run(api, picked)

    expect(api.writes().filter((c) => c.url.includes('mkdir')).map((c) => c.url)).toEqual(['/api/files/Archiv/2024?mkdir=true'])
    expect(api.calls.filter((c) => c.method === 'GET').map((c) => c.url)).toEqual(['/api/files/?list=1', '/api/files/Archiv?list=1'])
    expect([...api.files.keys()].sort()).toEqual(['Archiv/2024/b.txt', 'Archiv/2024/c.txt', 'Archiv/a.txt'])
    expect(end.uploaded).toBe(3)
  })

  it('goes into an existing folder by the address the listing gives it (a unit folder has its id there)', async () => {
    const api = server()
    api.scripted.push({
      match: (c) => c.url === '/api/files/?list=1',
      answer: () => api.json(200, { success: true, files: [{ path: 'unit-7', name: 'Finanzen', is_dir: true, size: 0 }] }),
    })
    api.dirs.add('unit-7')
    await run(api, [file('plan.txt', 3, 'Finanzen/plan.txt')])
    expect(api.writes().map((c) => c.url)).toEqual(['/api/files/unit-7/plan.txt?overwrite=false'])
  })

  it('skips a file that is there with the same size and counts it, without asking', async () => {
    const api = server({ 'a.txt': 3 })
    const { states, end } = await run(api, [file('a.txt', 3), file('b.txt', 3)])
    expect(states.some((s) => s.phase === 'asking')).toBe(false)
    expect(api.writes().map((c) => c.url)).toEqual(['/api/files/b.txt?overwrite=false'])
    expect(end).toMatchObject({ uploaded: 1, skipped: 1 })
  })

  it('writes nothing before the question about different sizes is answered, and asks once', async () => {
    const api = server({ 'a.txt': 9, 'b.txt': 9 })
    const states: ImportState[] = []
    const importRun = new ImportRun({ root: '', fetcher: api.fetcher, onChange: (s) => states.push(s) })
    const done = importRun.start(selectionFromFiles([file('a.txt'), file('b.txt'), file('new.txt')]))
    await expect.poll(() => states.at(-1)?.phase).toBe('asking')
    expect(states.at(-1)!.conflicts).toEqual({ count: 2, names: ['a.txt', 'b.txt'] })
    expect(api.writes()).toEqual([])
    importRun.answer('skip')
    await done
    expect(api.writes().map((c) => c.url)).toEqual(['/api/files/new.txt?overwrite=false'])
    expect(states.filter((s, i) => s.phase === 'asking' && states[i - 1]?.phase !== 'asking')).toHaveLength(1)
    expect(states.at(-1)).toMatchObject({ uploaded: 1, skipped: 2 })
  })

  it('replace: writes over the file, only the ones that differ', async () => {
    const api = server({ 'a.txt': 9 })
    await run(api, [file('a.txt'), file('new.txt')], { choice: 'replace' })
    expect(api.writes().map((c) => c.url).sort()).toEqual(['/api/files/a.txt', '/api/files/new.txt?overwrite=false'])
  })

  it('keep both: takes the next free name, and finds that copy again on a second run', async () => {
    const api = server({ 'a.txt': 9, 'a (2).txt': 9 })
    await run(api, [file('a.txt')], { choice: 'keep' })
    expect(api.writes().map((c) => c.url)).toEqual(['/api/files/a%20(3).txt?overwrite=false'])

    api.files.set('a (3).txt', 3)
    const second = await run(api, [file('a.txt')], { choice: 'keep' })
    expect(second.end).toMatchObject({ uploaded: 0, skipped: 1 })
    expect(api.writes()).toHaveLength(1)
  })

  it('lists a refused name at the end and sends the rest', async () => {
    const api = server()
    const { end } = await run(api, [file('..'), file('ok.txt')])
    expect(end.failed).toEqual([{ name: '..', reason: 'name' }])
    expect([...api.files.keys()]).toEqual(['ok.txt'])
  })

  it('a folder that cannot be read gets no file sent into it', async () => {
    const api = server({}, ['Archiv'])
    api.scripted.push({ match: (c) => c.url === '/api/files/Archiv?list=1', answer: () => api.json(403, {}) })
    const { end } = await run(api, [file('a.txt', 3, 'Archiv/a.txt'), file('b.txt')])
    expect(end.failed).toEqual([{ name: 'Archiv/a.txt', reason: 'denied' }])
    expect(api.writes().map((c) => c.url)).toEqual(['/api/files/b.txt?overwrite=false'])
  })

  it('a file where a folder should be: its files are listed, nothing is written', async () => {
    const api = server({ Archiv: 3 })
    const { end } = await run(api, [file('a.txt', 3, 'Archiv/a.txt')])
    expect(end.failed).toEqual([{ name: 'Archiv/a.txt', reason: 'blocked' }])
    expect(api.writes()).toEqual([])
  })

  it('lists an empty folder that could not be made, also when another folder starts with its name', async () => {
    const api = server()
    api.scripted.push({ match: (c) => c.url === '/api/files/a?mkdir=true', answer: () => api.json(403, {}) })
    const states: ImportState[] = []
    const importRun = new ImportRun({ root: '', fetcher: api.fetcher, onChange: (s) => states.push(s) })
    await importRun.start({ files: [{ dirs: ['ab'], file: file('x.txt') }], folders: [['a']], unreadable: [] })
    expect(states.at(-1)!.failed).toEqual([{ name: 'a/', reason: 'denied' }])
  })

  it('waits and goes on when the proxy says too many requests', async () => {
    const api = server()
    api.scripted.push({ match: (c) => c.method === 'PUT', answer: () => api.json(429, {}, { 'retry-after': '0' }) })
    const { end } = await run(api, [file('a.txt')])
    expect(api.writes()).toHaveLength(2)
    expect(end).toMatchObject({ uploaded: 1, failed: [] })
  })

  it('sends one part again that failed on the way, not the whole file', async () => {
    const api = server()
    const big = file('video.mp4', PART_BYTES + 5)
    big.slice = () => new Blob(['p'])
    api.scripted.push({ match: (c) => c.url.includes('chunkIndex=1'), answer: () => api.json(502, {}) })
    const { end } = await run(api, [big])
    expect(partsOf(api.calls).map((p) => p.get('chunkIndex'))).toEqual(['0', '1', '1'])
    expect(end.uploaded).toBe(1)
  })

  it('counts a file as uploaded when the answer was lost but the file arrived', async () => {
    const api = server()
    api.scripted.push({
      match: (c) => c.method === 'PUT',
      answer: () => {
        api.files.set('a.txt', 3)
        return api.json(409, {})
      },
    })
    const { end } = await run(api, [file('a.txt')])
    expect(end).toMatchObject({ uploaded: 1, failed: [] })
  })

  it('after a 507 sends what is smaller than the refused file, and not what is as large or larger', async () => {
    const api = server()
    api.scripted.push({ match: (c) => c.url.includes('/big?'), answer: () => api.json(507, {}) })
    // one file at a time, so that the order is the order of the selection
    const names: Array<[string, number]> = [['big', 500], ['w1', 1], ['w2', 1], ['small', 4], ['same', 500], ['larger', 900], ['tiny', 2]]
    const { end } = await run(api, names.map(([name, size]) => file(name, size)))
    expect(end.stopped).toBeNull()
    expect(end.failed.map((f) => `${f.name}:${f.reason}`).sort((a, b) => a.localeCompare(b))).toEqual(['big:full', 'larger:full', 'same:full'])
    expect(end.uploaded).toBe(4)
    expect(api.writes().some((c) => c.url.includes('/larger?'))).toBe(false)
  })

  it.each([
    [401, 'session'],
  ])('a %i stops the whole import; what was not sent is listed with the reason', async (status, reason) => {
    const api = server()
    api.scripted.push({ match: (c) => c.method === 'PUT', answer: () => api.json(status, {}) })
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    const { end } = await run(api, names.map((n) => file(n)))
    expect(api.writes().length).toBeLessThanOrEqual(3)
    expect(end).toMatchObject({ phase: 'done', stopped: reason })
    expect(end.failed.length + end.uploaded).toBe(names.length)
    expect(end.failed.map((f) => f.reason)).toContain(reason)
  })

  it('many names the server does not take do not stop the rest, while the folder can still be listed', async () => {
    const api = server()
    const bad = Array.from({ length: 15 }, (_, i) => file(`x${i}.part`))
    for (let i = 0; i < 45; i++) api.scripted.push({ match: (c) => c.url.includes('.part'), answer: () => api.json(502, {}) })
    const { end } = await run(api, [...bad, ...Array.from({ length: 6 }, (_, i) => file(`ok${i}.txt`))])
    expect(end.stopped).toBeNull()
    expect(end.uploaded).toBe(6)
    expect(end.failed).toHaveLength(15)
  })

  it('stops when the file storage is gone, and says so once for all that is left', async () => {
    const api = server()
    const gone = async (url: string, init?: RequestInit) =>
      api.calls.length === 0 ? api.fetcher(url, init) : (api.calls.push({ method: init?.method ?? 'GET', url, body: null }), api.json(502, {}))
    const states: ImportState[] = []
    const importRun = new ImportRun({ root: '', fetcher: gone as typeof fetch, retryDelays: [0, 0], onChange: (s) => states.push(s) })
    await importRun.start(selectionFromFiles(Array.from({ length: 200 }, (_, i) => file(`f${i}`))))
    expect(states.at(-1)).toMatchObject({ stopped: 'unreachable' })
    expect(states.at(-1)!.failed).toHaveLength(200)
    expect(api.writes().length).toBeLessThan(60)
  })

  it('a file that is gone from the device is listed as not readable at once, not as a storage that does not answer', async () => {
    const api = server()
    const gone = (name: string, bytes: number) => {
      // what a browser answers for a file that was removed or changed after it was picked
      const part = new Blob(['p'])
      part.arrayBuffer = () => Promise.reject(new DOMException('', 'NotReadableError'))
      part.slice = () => part
      const f = file(name, bytes)
      f.slice = () => part
      return f
    }
    const small = gone('small.pdf', 3)
    const large = gone('large.mp4', PART_BYTES + 5)
    const sent: string[] = []
    const fetcher = async (url: string, init?: RequestInit) => {
      if (init?.method && !url.includes('/ok.txt')) {
        sent.push(url)
        throw new TypeError('Failed to fetch')
      }
      return api.fetcher(url, init)
    }
    const states: ImportState[] = []
    const importRun = new ImportRun({ root: '', fetcher: fetcher as typeof fetch, retryDelays: [0, 0], onChange: (s) => states.push(s) })
    await importRun.start(selectionFromFiles([small, large, file('ok.txt')]))
    expect(sent).toHaveLength(2)
    expect(states.at(-1)!.failed.map((f) => `${f.name}:${f.reason}`).sort((a, b) => a.localeCompare(b))).toEqual(['large.mp4:unreadable', 'small.pdf:unreadable'])
    expect(states.at(-1)).toMatchObject({ phase: 'done', stopped: null, uploaded: 1 })
  })

  it('a removed file has the size 0 in some browsers: it is listed as not readable, and nothing more of it is sent', async () => {
    const api = server()
    let there = true
    const removable = (name: string, bytes: number) => {
      const f = new File(['x'], name)
      Object.defineProperty(f, 'size', { get: () => (there ? bytes : 0) })
      f.slice = () => new Blob(there ? ['p'] : [])
      f.arrayBuffer = () => (there ? Promise.resolve(new ArrayBuffer(1)) : Promise.reject(new DOMException('', 'NotFoundError')))
      return f
    }
    const fetcher = async (url: string, init?: RequestInit) => {
      if (init?.body instanceof File && !there) throw new TypeError('Failed to fetch')
      const res = await api.fetcher(url, init)
      // both go away once the first part of the large one is through
      if (url.includes('chunkIndex=0')) there = false
      return res
    }
    const states: ImportState[] = []
    const importRun = new ImportRun({ root: '', fetcher: fetcher as typeof fetch, retryDelays: [0, 0], onChange: (s) => states.push(s) })
    await importRun.start({
      files: [removable('large.mp4', 2 * PART_BYTES), removable('large2.mp4', 2 * PART_BYTES)].map((f) => ({ dirs: [], file: f })),
      folders: [],
      unreadable: [],
    })
    expect(partsOf(api.calls).map((p) => `${p.get('finalPath')}:${p.get('chunkIndex')}`)).toEqual(['large.mp4:0'])
    expect(states.at(-1)!.failed).toEqual([{ name: 'large.mp4', reason: 'unreadable' }, { name: 'large2.mp4', reason: 'unreadable' }])
    expect([...api.files.keys()]).toEqual([])
  })

  it('lists what the browser could not read in a dropped folder, also after another try', async () => {
    const api = server()
    const states: ImportState[] = []
    const importRun = new ImportRun({ root: '', fetcher: api.fetcher as typeof fetch, retryDelays: [0, 0], onChange: (s) => states.push(s) })
    await importRun.start(Promise.resolve({ files: [{ dirs: [], file: file('open.txt') }], folders: [], unreadable: ['locked'] }))
    expect(states.at(-1)).toMatchObject({ total: 2, uploaded: 1, failed: [{ name: 'locked', reason: 'unreadable' }] })
    await importRun.retry()
    expect(states.at(-1)!.failed).toEqual([{ name: 'locked', reason: 'unreadable' }])
  })

  it('tries the failed ones again, with the answer given before', async () => {
    const api = server({ 'b.txt': 9 })
    api.scripted.push({ match: (c) => c.method === 'PUT' && c.url.includes('a.txt'), answer: () => api.json(500, {}) })
    const { importRun, end } = await run(api, [file('a.txt'), file('b.txt')], { choice: 'skip' })
    expect(end.failed).toEqual([{ name: 'a.txt', reason: 'server' }])

    const states: ImportState[] = []
    await importRun.retry((s) => states.push(s))
    expect(states.some((s) => s.phase === 'asking')).toBe(false)
    expect(states.at(-1)).toMatchObject({ total: 1, uploaded: 1, failed: [] })
  })

  it('a file whose connection broke and that is now there in another size is not somebody else’s, and no earlier skip covers it', async () => {
    const api = server({ 'old.pdf': 9 })
    let breaks = true
    const fetcher = async (url: string, init?: RequestInit) => {
      if (breaks && url.startsWith('/api/files/b.pdf')) {
        breaks = false
        api.files.set('b.pdf', 2)
        throw new TypeError('fetch failed')
      }
      return api.fetcher(url, init)
    }
    const states: ImportState[] = []
    const onChange = (s: ImportState) => states.push(s)
    const importRun = new ImportRun({ root: '', fetcher: fetcher as typeof fetch, retryDelays: [0, 0], onChange })
    const first = importRun.start(selectionFromFiles([file('old.pdf'), file('b.pdf', 5)]))
    await expect.poll(() => states.at(-1)?.phase).toBe('asking')
    importRun.answer('skip')
    await first
    expect(states.at(-1)).toMatchObject({ uploaded: 0, skipped: 1, failed: [{ name: 'b.pdf', reason: 'partial' }] })

    states.length = 0
    const second = importRun.retry(onChange)
    await expect.poll(() => states.at(-1)?.phase).toBe('asking')
    expect(states.at(-1)!.conflicts).toEqual({ count: 1, names: ['b.pdf'] })
    importRun.answer('replace')
    await second
    expect(states.at(-1)).toMatchObject({ uploaded: 1, skipped: 0, failed: [] })
    expect(api.files.get('b.pdf')).toBe(5)
    expect(api.files.get('old.pdf')).toBe(9)
  })

  it('a try again asks about a differing file that was not in the question, and writes nothing over it unasked', async () => {
    const api = server({ 'old.pdf': 9 })
    api.scripted.push({
      match: (c) => c.method === 'PUT' && c.url.includes('b.pdf'),
      answer: () => {
        // a colleague saved a file of this name meanwhile
        api.files.set('b.pdf', 7)
        return api.json(409, {})
      },
    })
    const states: ImportState[] = []
    const onChange = (s: ImportState) => states.push(s)
    const importRun = new ImportRun({ root: '', fetcher: api.fetcher, retryDelays: [0, 0], onChange })
    const first = importRun.start(selectionFromFiles([file('old.pdf'), file('b.pdf', 5)]))
    await expect.poll(() => states.at(-1)?.phase).toBe('asking')
    importRun.answer('replace')
    await first
    expect(states.at(-1)!.failed).toEqual([{ name: 'b.pdf', reason: 'taken' }])

    states.length = 0
    const before = api.writes().length
    const second = importRun.retry(onChange)
    await expect.poll(() => states.at(-1)?.phase).toBe('asking')
    expect(states.at(-1)!.conflicts).toEqual({ count: 1, names: ['b.pdf'] })
    expect(api.writes()).toHaveLength(before)
    importRun.answer('skip')
    await second
    expect(api.files.get('b.pdf')).toBe(7)
    expect(states.at(-1)).toMatchObject({ uploaded: 0, skipped: 1, failed: [] })
  })

  it('a try again keeps the answer for a file that was in the question, unless that file has changed since', async () => {
    const api = server({ 'a.txt': 9 })
    const fail = () => api.scripted.push({ match: (c) => c.method === 'PUT', answer: () => api.json(500, {}) })
    fail()
    const { importRun } = await run(api, [file('a.txt')], { choice: 'replace' })

    // somebody else saved the file meanwhile: the answer was about another one
    api.files.set('a.txt', 11)
    const states: ImportState[] = []
    const again = importRun.retry((s) => states.push(s))
    await expect.poll(() => states.at(-1)?.phase).toBe('asking')
    fail()
    importRun.answer('replace')
    await again

    // unchanged since it was asked about: no second question
    states.length = 0
    await importRun.retry((s) => states.push(s))
    expect(states.some((s) => s.phase === 'asking')).toBe(false)
    expect(api.files.get('a.txt')).toBe(3)
  })

  it('replace: the parts of a large file say that they may replace it', async () => {
    const api = server({ 'video.mp4': 9 })
    const big = file('video.mp4', PART_BYTES + 5)
    big.slice = () => new Blob(['p'])
    const { end } = await run(api, [big], { choice: 'replace' })
    expect(partsOf(api.calls).map((p) => p.get('overwrite'))).toEqual(['true', 'true'])
    expect(end).toMatchObject({ uploaded: 1, failed: [] })
    expect(api.files.get('video.mp4')).toBe(big.size)
  })

  it('keep both: does not take a name that another file of the same selection is getting', async () => {
    const api = server({ 'a.txt': 9 })
    const { end } = await run(api, [file('a.txt', 3), file('a (2).txt', 5)], { choice: 'keep' })
    expect(end).toMatchObject({ uploaded: 2, failed: [] })
    expect(Object.fromEntries(api.files)).toEqual({ 'a.txt': 9, 'a (2).txt': 5, 'a (3).txt': 3 })
  })

  it('takes a name written in two Unicode forms for the same name', async () => {
    // the server has the umlaut as two code points, the picked file as one
    const api = server({ 'Pru\u0308fung.pdf': 3 })
    const { end } = await run(api, [file('Pr\u00fcfung.pdf', 3)])
    expect(end).toMatchObject({ uploaded: 0, skipped: 1 })
    expect(api.writes()).toEqual([])
  })

  it('asks about a file whose size the listing does not give', async () => {
    const api = server()
    api.scripted.push({
      match: (c) => c.url === '/api/files/?list=1',
      answer: () => api.json(200, { success: true, files: [{ path: 'a.txt', name: 'a.txt', is_dir: false, size: null }] }),
    })
    const { states } = await run(api, [file('a.txt')], { choice: 'skip' })
    expect(states.some((s) => s.phase === 'asking')).toBe(true)
    expect(api.writes()).toEqual([])
  })

  it('sends one file in parts at a time, while small files still go beside it', async () => {
    const api = server()
    const large = (name: string) => {
      const f = file(name, PART_BYTES + 5)
      f.slice = () => new Blob(['p'])
      return f
    }
    const { end } = await run(api, [large('a.bin'), large('b.bin'), large('c.bin'), file('small.txt')])
    const paths = partsOf(api.calls).map((p) => `${p.get('finalPath')}:${p.get('chunkIndex')}`)
    expect(paths).toEqual(['a.bin:0', 'a.bin:1', 'b.bin:0', 'b.bin:1', 'c.bin:0', 'c.bin:1'])
    // the small one did not wait for the large ones
    expect(api.calls.findIndex((c) => c.url.includes('small.txt'))).toBeLessThan(api.calls.findIndex((c) => c.url.includes('c.bin')))
    expect(end).toMatchObject({ uploaded: 4, failed: [] })
  })

  it('a try again of a large file goes into the same upload folder, so that parts do not pile up', async () => {
    const api = server()
    const big = file('video.mp4', PART_BYTES + 5)
    big.slice = () => new Blob(['p'])
    api.scripted.push({ match: (c) => c.url.includes('chunkIndex=1'), answer: () => api.json(500, {}) })
    const { importRun, end } = await run(api, [big])
    expect(end.failed).toEqual([{ name: 'video.mp4', reason: 'server' }])
    await importRun.retry()
    const ids = partsOf(api.calls).map((p) => p.get('uploadId'))
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(1)
  })

  it('a plain 503 is not said to be the storage check’s', async () => {
    const api = server()
    for (let i = 0; i < 3; i++) api.scripted.push({ match: (c) => c.method === 'PUT', answer: () => api.json(503, { message: 'away' }) })
    const { end } = await run(api, [file('a.txt')])
    expect(end.failed).toEqual([{ name: 'a.txt', reason: 'unreachable' }])
    expect(end.stopped).toBeNull()
  })

  it('sends nothing new into a folder nothing can be created in, and still counts what is there', async () => {
    const api = server({}, ['Archiv'])
    api.scripted.push({
      match: (c) => c.url === '/api/files/Archiv?list=1',
      answer: () => api.json(200, { success: true, can_create: false, files: [{ path: 'Archiv/a.txt', name: 'a.txt', is_dir: false, size: 3 }] }),
    })
    const { end } = await run(api, [file('a.txt', 3, 'Archiv/a.txt'), file('new.txt', 3, 'Archiv/new.txt'), file('top.txt')])
    expect(end.failed).toEqual([{ name: 'Archiv/new.txt', reason: 'denied' }])
    expect(end).toMatchObject({ uploaded: 1, skipped: 1 })
    expect(api.writes().map((c) => c.url)).toEqual(['/api/files/top.txt?overwrite=false'])
  })

  it('cancel stops: no further file is sent', async () => {
    const api = server()
    const states: ImportState[] = []
    const importRun = new ImportRun({ root: '', fetcher: api.fetcher, onChange: (s) => {
      states.push(s)
      if (s.uploaded === 1) importRun.cancel()
    } })
    await importRun.start(selectionFromFiles(Array.from({ length: 50 }, (_, i) => file(`f${i}`))))
    expect(states.at(-1)!.phase).toBe('cancelled')
    expect(api.writes().length).toBeLessThan(10)
  })
})

describe('the date a file has on the device', () => {
  const SAVED = 1_262_304_000_999 // 2010-01-01T00:00:00.999Z

  it('goes with one PUT and with every part, in whole seconds', async () => {
    const api = server()
    const big = file('video.mp4', 2 * PART_BYTES + 5, undefined, SAVED)
    big.slice = () => new Blob(['p'])
    await run(api, [file('a.txt', 3, undefined, SAVED), big])

    expect(api.writes().filter((c) => c.method === 'PUT').map((c) => c.url)).toEqual(['/api/files/a.txt?overwrite=false&mtime=1262304000'])
    expect(partsOf(api.calls).map((p) => p.get('mtime'))).toEqual(Array(3).fill('1262304000'))
  })

  it('does not go with a file that replaces another, in one request or in parts: its earlier versions are told apart by their dates', async () => {
    const api = server({ 'a.txt': 9, 'video.mp4': 9 })
    const big = file('video.mp4', PART_BYTES + 1, undefined, SAVED)
    big.slice = () => new Blob(['p'])
    await run(api, [file('a.txt', 3, undefined, SAVED), big], { choice: 'replace' })
    expect(api.writes().filter((c) => c.method === 'PUT').map((c) => c.url)).toEqual(['/api/files/a.txt'])
    expect(partsOf(api.calls).map((p) => [p.get('overwrite'), p.has('mtime')])).toEqual([['true', false], ['true', false]])
  })

  it('goes with a file that is kept beside another of its name', async () => {
    const api = server({ 'a.txt': 9 })
    await run(api, [file('a.txt', 3, undefined, SAVED)], { choice: 'keep' })
    expect(api.writes().map((c) => c.url)).toEqual(['/api/files/a%20(2).txt?overwrite=false&mtime=1262304000'])
  })

  it.each([0, 999, -86_400_000, Number.NaN, undefined])('is not sent where the browser gives %s', async (lastModified) => {
    const api = server()
    const small = file('a.txt')
    const big = file('video.mp4', PART_BYTES + 1)
    for (const f of [small, big]) Object.defineProperty(f, 'lastModified', { value: lastModified })
    big.slice = () => new Blob(['p'])
    await run(api, [small, big])

    expect(api.writes().filter((c) => c.method === 'PUT').map((c) => c.url)).toEqual(['/api/files/a.txt?overwrite=false'])
    expect(partsOf(api.calls).map((p) => p.has('mtime'))).toEqual([false, false])
  })
})

describe('selectionFromDrop', () => {
  const fileEntry = (name: string) => ({ isFile: true, isDirectory: false, name, file: (ok: (f: File) => void) => ok(file(name)) })
  const dirEntry = (name: string, ...batches: unknown[][]) => ({
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      const left = [...batches, []]
      return { readEntries: (ok: (e: unknown[]) => void) => ok(left.shift() ?? []) }
    },
  })
  const drop = (...entries: unknown[]) =>
    ({ items: entries.map((e) => ({ kind: 'file', webkitGetAsEntry: () => e })), files: [] }) as unknown as DataTransfer

  it('reads folders to the bottom, every batch of a long folder, and keeps empty folders', async () => {
    const selection = await selectionFromDrop(
      drop(dirEntry('Top', [fileEntry('1'), fileEntry('2')], [fileEntry('3'), dirEntry('Empty')]), fileEntry('loose')),
    )
    expect(selection.files.map((f) => [...f.dirs, f.file.name].join('/'))).toEqual(['Top/1', 'Top/2', 'Top/3', 'loose'])
    expect(selection.folders).toEqual([['Top'], ['Top', 'Empty']])
  })

  it('names what the browser could not read and goes on', async () => {
    const broken = { isFile: true, isDirectory: false, name: 'locked', file: (_: unknown, fail: (e: Error) => void) => fail(new Error('no')) }
    const selection = await selectionFromDrop(drop(broken, fileEntry('ok')))
    expect(selection.unreadable).toEqual(['locked'])
    expect(selection.files.map((f) => f.file.name)).toEqual(['ok'])
  })
})

// A drop can hold loose files from different places, so two of them may want the same name in the same folder.
describe('two files of one selection with the same folder and name', () => {
  const written = (api: ReturnType<typeof server>) => api.writes().map((c) => c.url).sort()

  it('keeps both of two new files, the second under a numbered name, and finds both on a second run', async () => {
    const api = server()
    const picked = [file('a.pdf', 3), file('a.pdf', 3)]
    const { end } = await run(api, picked)
    expect(written(api)).toEqual(['/api/files/a%20(2).pdf?overwrite=false', '/api/files/a.pdf?overwrite=false'])
    expect(end).toMatchObject({ uploaded: 2, skipped: 0, failed: [] })

    const again = await run(api, picked)
    expect(again.end).toMatchObject({ uploaded: 0, skipped: 2, failed: [] })
    expect(api.writes()).toHaveLength(2)
  })

  it('replace: one of them replaces the file that is there, the other is kept beside it', async () => {
    const api = server({ 'a.pdf': 9 })
    const { states, end } = await run(api, [file('a.pdf', 3), file('a.pdf', 4)], { choice: 'replace' })
    expect(states.find((s) => s.phase === 'asking')!.conflicts).toEqual({ count: 2, names: ['a.pdf', 'a.pdf'] })
    expect(Object.fromEntries(api.files)).toEqual({ 'a.pdf': 3, 'a (2).pdf': 4 })
    expect(end).toMatchObject({ uploaded: 2, failed: [] })
  })

  it('does not write over the file that one of them is already there as, whichever was picked first', async () => {
    const api = server({ 'a.pdf': 3 })
    const { states, end } = await run(api, [file('a.pdf', 4), file('a.pdf', 3)], { choice: 'replace' })
    expect(states.some((s) => s.phase === 'asking')).toBe(false)
    expect(Object.fromEntries(api.files)).toEqual({ 'a.pdf': 3, 'a (2).pdf': 4 })
    expect(end).toMatchObject({ uploaded: 1, skipped: 1, failed: [] })
  })

  it('keep both: a numbered copy from an earlier run stands for one of them only', async () => {
    const api = server({ 'a.pdf': 9, 'a (2).pdf': 3 })
    const { end } = await run(api, [file('a.pdf', 3), file('a.pdf', 3)], { choice: 'keep' })
    expect(written(api)).toEqual(['/api/files/a%20(3).pdf?overwrite=false'])
    expect(end).toMatchObject({ uploaded: 1, skipped: 1, failed: [] })
  })

  it('a second one in a folder where nothing can be created is refused, not sent and not counted as there', async () => {
    const api = server()
    api.scripted.push({
      match: (c) => c.url === '/api/files/?list=1',
      answer: () => api.json(200, { success: true, can_create: false, files: [{ path: 'a.pdf', name: 'a.pdf', is_dir: false, size: 3 }] }),
    })
    const { end } = await run(api, [file('a.pdf', 3), file('a.pdf', 3)])
    expect(api.writes()).toEqual([])
    expect(end).toMatchObject({ uploaded: 0, skipped: 1, failed: [{ name: 'a.pdf', reason: 'denied' }] })
  })

  it('counts two Unicode forms as one name, and two spellings in upper and lower case as two', async () => {
    const composed = 'Pr\u00fcfung.pdf'
    const decomposed = 'Pru\u0308fung.pdf'
    const api = server()
    await run(api, [file(composed), file(decomposed), file('b.pdf'), file('B.pdf')])
    expect(written(api)).toEqual(
      [composed, decomposed.replace('.pdf', ' (2).pdf'), 'b.pdf', 'B.pdf']
        .map((name) => `/api/files/${encodeURIComponent(name)}?overwrite=false`)
        .sort(),
    )
  })

  it('the same name in two folders stays as it is', async () => {
    const api = server()
    await run(api, [file('a.pdf', 3, 'x/a.pdf'), file('a.pdf', 3, 'y/a.pdf')])
    expect([...api.files.keys()].sort()).toEqual(['x/a.pdf', 'y/a.pdf'])
  })

  it.each([3, 4])('a try again sends the second one (%i bytes) under a numbered name, without a question', async (bytes) => {
    const api = server()
    api.scripted.push({ match: (c) => c.url.includes('a%20(2)'), answer: () => api.json(500, {}) })
    const { importRun, end } = await run(api, [file('a.pdf', 3), file('a.pdf', bytes)])
    expect(end).toMatchObject({ uploaded: 1, failed: [{ name: 'a.pdf', reason: 'server' }] })

    const states: ImportState[] = []
    await importRun.retry((s) => states.push(s))
    expect(states.some((s) => s.phase === 'asking')).toBe(false)
    expect(states.at(-1)).toMatchObject({ uploaded: 1, skipped: 0, failed: [] })
    expect(Object.fromEntries(api.files)).toEqual({ 'a.pdf': 3, 'a (2).pdf': bytes })
  })
})
