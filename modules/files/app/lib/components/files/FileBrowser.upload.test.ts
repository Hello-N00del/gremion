import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'

// The i18n store reads the browser at module load; resolve keys against the real German catalogue.
vi.mock('$lib/i18n', async () => {
  const { readable } = await import('svelte/store')
  const de = (await import('$lib/i18n/messages/de.json')).default as Record<string, string>
  const t = (key: string, params: Record<string, string | number> = {}) =>
    (de[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''))
  return { t: readable(t), lang: readable('de') }
})
const nav = vi.hoisted(() => ({ guard: null as null | ((n: unknown) => void) }))
vi.mock('$app/navigation', () => ({
  goto: vi.fn(),
  beforeNavigate: (guard: (n: unknown) => void) => (nav.guard = guard),
}))

import FileBrowser from './FileBrowser.svelte'
import de from '$lib/i18n/messages/de.json'
import { __resetImport } from '$lib/files/import-run'
import { PART_BYTES } from '$lib/files/upload-limit'

const MIB = 1024 * 1024

beforeEach(() => {
  nav.guard = null
})
afterEach(() => {
  cleanup()
  __resetImport()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** No date (0) unless a test gives one: only a real date is part of the address. */
function fileOfSize(name: string, bytes: number, path?: string, lastModified = 0): File {
  const f = new File(['x'], name, { type: 'application/pdf', lastModified })
  Object.defineProperty(f, 'size', { value: bytes })
  if (path) Object.defineProperty(f, 'webkitRelativePath', { value: path })
  f.slice = () => new Blob(['p'])
  return f
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const stored = () => json(200, { success: true })

/** A fetch stub: a GET lists `existing` (in every folder), every other call goes to `onWrite`. */
function stubFetch(onWrite: (url: string, init: RequestInit) => Response | Promise<Response> = stored, existing: Array<[string, number]> = []) {
  const calls: Array<{ url: string; method: string }> = []
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({ url, method })
    if (method === 'GET') {
      return json(200, { success: true, files: existing.map(([name, size]) => ({ path: name, name, is_dir: false, size, etag: '', last_modified: '' })) })
    }
    return onWrite(url, init!)
  })
  vi.stubGlobal('fetch', fn)
  return { calls, writes: () => calls.filter((c) => c.method !== 'GET') }
}

async function pick(container: HTMLElement, files: File[], folder = false) {
  const input = container.querySelectorAll<HTMLInputElement>('input[type="file"]')[folder ? 1 : 0]
  await fireEvent.change(input, { target: { files } })
  return input
}

const show = (props: { rootPath?: string; readonly?: boolean } = {}) =>
  render(FileBrowser, { props: { rootPath: '', readonly: false, ...props } })

const finished = (uploaded: number, skipped = 0, failed = 0) =>
  screen.findByText(de['files.importDone'].replace('{uploaded}', String(uploaded)).replace('{skipped}', String(skipped)).replace('{failed}', String(failed)))

describe('FileBrowser upload', () => {
  it('sends a file up to one part as one PUT to /api/files/, a larger one in parts, however large', async () => {
    const { writes } = stubFetch()
    const { container } = show({ rootPath: 'docs' })
    await pick(container, [fileOfSize('scan.pdf', 1 * MIB), fileOfSize('video.mp4', 150 * MIB)])
    await finished(2)
    const urls = writes().map((c) => c.url)
    expect(urls.filter((u) => u === '/api/files/docs/scan.pdf?overwrite=false')).toHaveLength(1)
    expect(urls.filter((u) => u.startsWith('/api/files/upload-chunk?'))).toHaveLength((150 * MIB) / PART_BYTES)
  })

  it('asks about two files of the same name, lists both, and replaces with one while it keeps the other', async () => {
    const { writes } = stubFetch(stored, [['a.pdf', 9]])
    const { container } = show()
    await pick(container, [fileOfSize('a.pdf', 1 * MIB), fileOfSize('a.pdf', 2 * MIB)])
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getAllByText('a.pdf')).toHaveLength(2)
    await fireEvent.click(within(dialog).getByRole('button', { name: de['files.importReplace'] }))
    await finished(2)
    expect(writes().map((c) => c.url).sort()).toEqual(['/api/files/a%20(2).pdf?overwrite=false', '/api/files/a.pdf'])
  })

  it('encodes each path segment: a # or ? in the name stays in the path, never becomes a fragment or a query', async () => {
    const { writes } = stubFetch()
    const { container } = show({ rootPath: 'docs/Sitzung 1' })
    await pick(container, [fileOfSize('Protokoll #3.pdf', 1 * MIB), fileOfSize('a?b.pdf', 1 * MIB)])
    await finished(2)
    expect(writes().map((c) => c.url).sort()).toEqual([
      '/api/files/docs/Sitzung%201/Protokoll%20%233.pdf?overwrite=false',
      '/api/files/docs/Sitzung%201/a%3Fb.pdf?overwrite=false',
    ])
  })

  it('offers a folder too, and makes its subfolders', async () => {
    const { writes } = stubFetch()
    const { container } = show({ rootPath: 'docs' })
    const input = container.querySelectorAll<HTMLInputElement>('input[type="file"]')[1]
    expect(input.hasAttribute('webkitdirectory')).toBe(true)
    const opened = vi.spyOn(input, 'click')
    await fireEvent.click(screen.getByRole('button', { name: de['files.uploadFolder'] }))
    expect(opened).toHaveBeenCalledTimes(1)
    await pick(container, [fileOfSize('a.pdf', 1, 'Archiv/2024/a.pdf')], true)
    await finished(1)
    expect(writes().map((c) => c.url)).toEqual([
      '/api/files/docs/Archiv?mkdir=true',
      '/api/files/docs/Archiv/2024?mkdir=true',
      '/api/files/docs/Archiv/2024/a.pdf?overwrite=false',
    ])
  })

  it('takes files and folders dropped onto the list', async () => {
    const { writes } = stubFetch()
    const { container } = show({ rootPath: 'docs' })
    const dropped = fileOfSize('dropped.pdf', 1, undefined, Date.UTC(2024, 2, 1, 12))
    const data = { types: ['Files'], items: [], files: [dropped] }
    const area = container.querySelector('.fb-wrap')!
    await fireEvent.dragOver(area, { dataTransfer: data })
    expect(screen.getByText(de['files.dropHere'])).toBeTruthy()
    await fireEvent.drop(area, { dataTransfer: data })
    await finished(1)
    expect(writes().map((c) => c.url)).toEqual([`/api/files/docs/dropped.pdf?overwrite=false&mtime=${Date.UTC(2024, 2, 1, 12) / 1000}`])
  })

  /** A dropped folder with one file, whose entries are handed out only when `release` is called. */
  function slowFolder(name: string, file: File) {
    let release: () => void = () => {}
    const left = [[{ isFile: true, isDirectory: false, name: file.name, file: (ok: (f: File) => void) => ok(file) }], []]
    const readEntries = (ok: (entries: unknown[]) => void) => {
      if (left.length === 2) release = () => ok(left.shift()!)
      else ok(left.shift() ?? [])
    }
    const entry = { isFile: false, isDirectory: true, name, createReader: () => ({ readEntries }) }
    const data = { types: ['Files'], files: [], items: [{ kind: 'file', webkitGetAsEntry: () => entry }] }
    return { data, release: () => release() }
  }

  it('a dropped folder goes where it was dropped, also when another folder is opened while it is being read', async () => {
    const { writes } = stubFetch()
    const { container, rerender } = show({ rootPath: 'A' })
    const { data, release } = slowFolder('Protokolle', fileOfSize('1.pdf', 1))
    await fireEvent.drop(container.querySelector('.fb-wrap')!, { dataTransfer: data })
    await rerender({ rootPath: 'B', readonly: false })
    release()
    await finished(1)
    expect(writes().map((c) => c.url)).toEqual(['/api/files/A/Protokolle?mkdir=true', '/api/files/A/Protokolle/1.pdf?overwrite=false'])
    const title = screen.getByRole('heading', { name: new RegExp(de['files.importTitle']) })
    expect(title.textContent).toBe(`${de['files.importTitle']} ${de['nav.item.documents']} / A`)
  })

  it('is busy from the drop on: says so, offers no second import, asks before the files area is left', async () => {
    const { writes } = stubFetch()
    const { container } = show({ rootPath: 'A' })
    const { data, release } = slowFolder('Protokolle', fileOfSize('1.pdf', 1))
    await fireEvent.drop(container.querySelector('.fb-wrap')!, { dataTransfer: data })

    expect(screen.getByText(de['files.importChecking'])).toBeTruthy()
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="file"]')]
    expect(inputs.map((input) => input.disabled)).toEqual([true, true])
    expect(screen.getByRole<HTMLButtonElement>('button', { name: de['files.upload'] }).disabled).toBe(true)
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const away = { to: { url: new URL('http://localhost/calendar') }, type: 'link', cancel: vi.fn() }
    nav.guard!(away)
    expect(ask).toHaveBeenCalledWith(de['files.importLeave'])
    expect(away.cancel).toHaveBeenCalled()

    release()
    await finished(1)
    expect(writes().map((c) => c.url)).toEqual(['/api/files/A/Protokolle?mkdir=true', '/api/files/A/Protokolle/1.pdf?overwrite=false'])
  })

  it('files picked while a dropped folder is being read do not take its place', async () => {
    const { writes } = stubFetch()
    const { container } = show({ rootPath: 'A' })
    const { data, release } = slowFolder('Protokolle', fileOfSize('1.pdf', 1))
    await fireEvent.drop(container.querySelector('.fb-wrap')!, { dataTransfer: data })
    await pick(container, [fileOfSize('x.pdf', 1)])
    release()
    await finished(1)
    expect(writes().map((c) => c.url)).toEqual(['/api/files/A/Protokolle?mkdir=true', '/api/files/A/Protokolle/1.pdf?overwrite=false'])
  })

  it('can be cancelled while a dropped folder is being read: nothing of it is sent, and the next import starts', async () => {
    const { writes } = stubFetch()
    const { container } = show({ rootPath: 'A' })
    const { data, release } = slowFolder('Protokolle', fileOfSize('1.pdf', 1))
    await fireEvent.drop(container.querySelector('.fb-wrap')!, { dataTransfer: data })
    await fireEvent.click(screen.getByRole('button', { name: de['files.importCancel'] }))
    expect(await screen.findByText(de['files.importCancelled'].replace('{uploaded}', '0').replace('{skipped}', '0'))).toBeTruthy()

    await pick(container, [fileOfSize('x.pdf', 1)])
    release()
    await finished(1)
    expect(writes().map((c) => c.url)).toEqual(['/api/files/A/x.pdf?overwrite=false'])
  })

  it('a read-only folder has no button, no input and takes no drop', async () => {
    const { calls, writes } = stubFetch()
    const { container } = show({ rootPath: 'docs', readonly: true })
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(screen.queryByRole('button', { name: de['files.upload'] })).toBeNull()
    expect(screen.queryByRole('button', { name: de['files.uploadFolder'] })).toBeNull()
    expect(container.querySelector('input[type="file"]')).toBeNull()
    const data = { types: ['Files'], items: [], files: [fileOfSize('a.pdf', 1)] }
    await fireEvent.dragOver(container.querySelector('.fb-wrap')!, { dataTransfer: data })
    expect(screen.queryByText(de['files.dropHere'])).toBeNull()
    await fireEvent.drop(container.querySelector('.fb-wrap')!, { dataTransfer: data })
    // a drop is read and sent after the event: time for it to have started
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.queryByText(de['files.importTitle'], { exact: false })).toBeNull()
    expect(writes()).toEqual([])
  })

  it('a folder the listing says nothing can be created in has no button and takes no drop', async () => {
    const fetched = vi.fn(async () => json(200, { success: true, files: [], can_create: false }))
    vi.stubGlobal('fetch', fetched)
    const { container } = show({ rootPath: 'docs' })
    await screen.findByText(de['files.empty'])
    expect(screen.queryByRole('button', { name: de['files.upload'] })).toBeNull()
    expect(screen.queryByRole('button', { name: de['files.uploadFolder'] })).toBeNull()
    expect(screen.queryByRole('button', { name: de['files.newFolder'] })).toBeNull()
    expect(screen.queryByText(de['files.existingHint'])).toBeNull()
    expect(container.querySelector('input[type="file"]')).toBeNull()
    const data = { types: ['Files'], items: [], files: [fileOfSize('a.pdf', 1)] }
    await fireEvent.dragOver(container.querySelector('.fb-wrap')!, { dataTransfer: data })
    expect(screen.queryByText(de['files.dropHere'])).toBeNull()
    await fireEvent.drop(container.querySelector('.fb-wrap')!, { dataTransfer: data })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('says beforehand what happens with files that are already there', async () => {
    stubFetch()
    show()
    const hint = screen.getByText(de['files.existingHint'])
    expect(screen.getByRole('button', { name: de['files.upload'] }).getAttribute('aria-describedby')).toBe(hint.id)
  })

  it('reads the folder once at the end, not after each file', async () => {
    const { calls } = stubFetch()
    const { container } = show({ rootPath: 'docs' })
    await waitFor(() => expect(calls).toHaveLength(1))
    await pick(container, Array.from({ length: 20 }, (_, i) => fileOfSize(`f${i}.pdf`, 1)))
    await finished(20)
    // the first view, the look before the import, the view after it
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET')).toHaveLength(3))
  })

  it('shows one line for the whole and one per running file, and offers no second import meanwhile', async () => {
    let finish: (v: Response) => void = () => {}
    stubFetch(() => new Promise<Response>((resolve) => (finish = resolve)))
    const { container } = show()
    const input = await pick(container, [fileOfSize('scan.pdf', 2 * MIB)])
    const running = await screen.findByRole('list', { name: de['files.importRunningList'] })
    expect(within(running).getByRole('progressbar', { name: 'scan.pdf' })).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: de['files.importProgressLabel'] })).toBeTruthy()
    expect(input.disabled).toBe(true)
    finish(stored())
    await finished(1)
    expect(screen.queryByRole('list', { name: de['files.importRunningList'] })).toBeNull()
    expect(input.disabled).toBe(false)
  })

  it('asks once about files of another size and follows the answer', async () => {
    const { writes } = stubFetch(stored, [['a.pdf', 9], ['b.pdf', 9]])
    const { container } = show()
    await pick(container, [fileOfSize('a.pdf', 1), fileOfSize('b.pdf', 1)])
    const dialog = await screen.findByRole('dialog', { name: de['files.importConflictTitle'] })
    expect(writes()).toEqual([])
    await fireEvent.click(within(dialog).getByRole('button', { name: de['files.importReplace'] }))
    await finished(2)
    expect(writes().map((c) => c.url).sort()).toEqual(['/api/files/a.pdf', '/api/files/b.pdf'])
  })

  it('lists what failed with the reason, and one button tries these again', async () => {
    let refuse = true
    const { writes } = stubFetch((url) => (url.includes('b.pdf') && refuse ? json(403, {}) : stored()))
    const { container } = show()
    await pick(container, [fileOfSize('a.pdf', 1), fileOfSize('b.pdf', 1)])
    await finished(1, 0, 1)
    const failed = screen.getByRole('list', { name: de['files.importFailedTitle'].replace('{count}', '1') })
    expect(failed.textContent).toContain('b.pdf')
    expect(failed.textContent).toContain(de['files.importWhyDenied'])
    refuse = false
    await fireEvent.click(screen.getByRole('button', { name: de['files.importRetry'] }))
    await finished(1)
    expect(writes().filter((c) => c.url.includes('b.pdf'))).toHaveLength(2)
  })

  it('reads the list at the end of an import that follows a try again', async () => {
    let refuse = true
    const { calls } = stubFetch((url) => (url.includes('b.pdf') && refuse ? json(403, {}) : stored()))
    const reads = () => calls.filter((c) => c.method === 'GET').length
    const { container } = show()
    await pick(container, [fileOfSize('a.pdf', 1), fileOfSize('b.pdf', 1)])
    await finished(1, 0, 1)
    refuse = false
    await fireEvent.click(screen.getByRole('button', { name: de['files.importRetry'] }))
    await finished(1)
    // the first view, then for each import the look before it and the view after it
    await waitFor(() => expect(reads()).toBe(5))
    await pick(container, [fileOfSize('c.pdf', 1), fileOfSize('d.pdf', 1)])
    await finished(2)
    await waitFor(() => expect(reads()).toBe(7))
  })

  it('when the sign-in ends, what is missing stays on screen, with a way to sign in that keeps this page', async () => {
    const { goto } = await import('$app/navigation')
    vi.mocked(goto).mockClear()
    let over = false
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (init?.method) over = true
      return over ? json(401, { message: 'x' }) : json(200, { success: true, files: [] })
    }))
    const { container } = show({ rootPath: 'docs' })
    await pick(container, [fileOfSize('a.pdf', 1), fileOfSize('b.pdf', 1)])
    await finished(0, 0, 2)
    // long enough for a reload of the list to have gone to the sign-in page
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(goto).not.toHaveBeenCalled()
    expect(calls.filter((c) => c.startsWith('GET'))).toHaveLength(2)
    expect(screen.getByRole('list', { name: de['files.importFailedTitle'].replace('{count}', '2') })).toBeTruthy()
    const signIn = screen.getByRole('link', { name: de['files.importSignIn'] })
    expect(signIn.getAttribute('href')).toBe('/auth/login?callbackUrl=%2Ffiles')
    expect(signIn.getAttribute('target')).toBe('_blank')
    expect(screen.getByRole('button', { name: de['files.importRetry'] })).toBeTruthy()
  })

  it('can be cancelled', async () => {
    stubFetch((_url, init) => new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))))
    const { container } = show()
    await pick(container, [fileOfSize('a.pdf', 1)])
    await fireEvent.click(await screen.findByRole('button', { name: de['files.importCancel'] }))
    expect(await screen.findByText(de['files.importCancelled'].replace('{uploaded}', '0').replace('{skipped}', '0'))).toBeTruthy()
  })

  it('asks before the files area is left while files are still going, not on the way to another folder', async () => {
    stubFetch(() => new Promise<Response>(() => {}))
    const { container } = show()
    await pick(container, [fileOfSize('a.pdf', 1)])
    await screen.findByRole('list', { name: de['files.importRunningList'] })
    const to = (path: string, type = 'link', willUnload = false) =>
      ({ to: { url: new URL(`http://localhost${path}`) }, type, willUnload, cancel: vi.fn() })
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)

    const folder = to('/files/Archiv')
    nav.guard!(folder)
    expect(folder.cancel).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()

    const away = to('/calendar')
    nav.guard!(away)
    expect(ask).toHaveBeenCalledWith(de['files.importLeave'])
    expect(away.cancel).toHaveBeenCalled()

    // a link out of the app asks too: the page would be gone
    const outside = to('/elsewhere', 'link', true)
    nav.guard!(outside)
    expect(ask).toHaveBeenCalledTimes(2)

    // closing the tab: the browser asks itself once the navigation is cancelled
    const closing = to('/files', 'leave', true)
    nav.guard!(closing)
    expect(closing.cancel).toHaveBeenCalled()
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it("a file's name is a download link, which the leaving question never meets", async () => {
    stubFetch(stored, [['a.pdf', 1]])
    const { container } = show()
    await waitFor(() => expect(container.querySelector('a.fb-name')).toBeTruthy())
    expect(container.querySelector('a.fb-name')!.hasAttribute('download')).toBe(true)
  })
})

describe('FileBrowser upload refused by the storage limit', () => {
  it('says that the storage is full on a 507', async () => {
    stubFetch(() => json(507, {}))
    const { container } = show()
    await pick(container, [fileOfSize('a.pdf', 1)])
    expect(await screen.findAllByText(de['files.storageFull'], { exact: false })).not.toHaveLength(0)
  })

  it("shows the storage check's own sentence on its 503", async () => {
    // the pauses before a second try run on fake time
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 })
    try {
      stubFetch(() => json(503, { message: 'x', code: 'storage_unchecked' }))
      const { container } = show()
      await pick(container, [fileOfSize('a.pdf', 1)])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(screen.getAllByText(de['files.storageUnchecked'], { exact: false })).not.toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
