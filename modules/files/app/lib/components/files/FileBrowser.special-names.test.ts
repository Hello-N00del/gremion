import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'

// The i18n store reads the browser at module load; resolve keys against the real German catalogue.
vi.mock('$lib/i18n', async () => {
  const { readable } = await import('svelte/store')
  const de = (await import('$lib/i18n/messages/de.json')).default as Record<string, string>
  return { t: readable((key: string) => de[key] ?? key), lang: readable('de') }
})
const goto = vi.hoisted(() => vi.fn())
vi.mock('$app/navigation', () => ({ goto }))

import FileBrowser from './FileBrowser.svelte'
import de from '$lib/i18n/messages/de.json'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  goto.mockReset()
})

// The folder shown, as the route hands it over (decoded), and the same path as it belongs in a URL.
const ROOT = 'Anträge #2/Wer? [Entwurf] Ü'
const DIR = 'Antr%C3%A4ge%20%232/Wer%3F%20%5BEntwurf%5D%20%C3%9C'

// Listing entries as the API sends them: `path` already percent-encoded, `name` not.
const SUBFOLDER = { name: 'Alt #1? [x]', path: `${DIR}/Alt%20%231%3F%20%5Bx%5D`, is_dir: true }
const DOCUMENT = { name: 'Beschluss #3? [neu] ü.odt', path: `${DIR}/Beschluss%20%233%3F%20%5Bneu%5D%20%C3%BC.odt`, is_dir: false }
const IMAGE = { name: 'Foto #4?.png', path: `${DIR}/Foto%20%234%3F.png`, is_dir: false }
const ARCHIVE = { name: 'Anlagen #5?.zip', path: `${DIR}/Anlagen%20%235%3F.zip`, is_dir: false }
const FILES = [SUBFOLDER, DOCUMENT, IMAGE, ARCHIVE].map((f) => ({ ...f, etag: 'e', size: 1, last_modified: '2026-11-01T10:00:00Z' }))

type Call = { url: string; method: string; body?: string }

/** GET answers the listing above; every other call succeeds. All calls are recorded. */
function stubFetch() {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: init?.body as string | undefined })
      if (method !== 'GET') return { ok: true, status: 200 }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({ success: true, files: FILES }),
      }
    }),
  )
  return calls
}

async function mount() {
  const calls = stubFetch()
  const r = render(FileBrowser, { props: { rootPath: ROOT, readonly: false } })
  await waitFor(() => expect(r.container.querySelectorAll('.fb-row').length).toBe(FILES.length))
  return { ...r, calls }
}

const button = (name: string) => screen.getByRole('button', { name })
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET')

function hrefsOf(container: HTMLElement, fileName: string) {
  const row = [...container.querySelectorAll('.fb-row')].find((r) => r.textContent?.includes(fileName)) as HTMLElement
  return [...row.querySelectorAll('a')].map((a) => a.getAttribute('href'))
}

describe('FileBrowser in a folder with # ? [ ] umlauts and spaces: a decoded path is encoded once', () => {
  it('asks for the listing with every segment encoded', async () => {
    const { calls } = await mount()
    expect(calls).toEqual([{ url: `/api/files/${DIR}`, method: 'GET', body: undefined }])
  })

  it('navigates a breadcrumb to the encoded address', async () => {
    await mount()
    await fireEvent.click(button('Anträge #2'))
    expect(goto).toHaveBeenLastCalledWith('/files/Antr%C3%A4ge%20%232')
    await fireEvent.click(button('Wer? [Entwurf] Ü'))
    expect(goto).toHaveBeenLastCalledWith(`/files/${DIR}`)
    await fireEvent.click(button(de['nav.item.documents']))
    expect(goto).toHaveBeenLastCalledWith('/files')
  })

  it('brings the person back to the encoded address after signing in again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401 })))
    render(FileBrowser, { props: { rootPath: ROOT, readonly: false } })
    await waitFor(() => expect(goto).toHaveBeenCalled())
    expect(goto).toHaveBeenCalledExactlyOnceWith('/auth/login?callbackUrl=' + encodeURIComponent(`/files/${DIR}`))
  })
})

describe('FileBrowser in such a folder: an address from the listing is not encoded a second time', () => {
  it('opens a subfolder', async () => {
    await mount()
    await fireEvent.click(button(SUBFOLDER.name))
    expect(goto).toHaveBeenCalledExactlyOnceWith(`/files/${SUBFOLDER.path}`)
  })

  it('links the download, the inline view and the editor', async () => {
    const { container } = await mount()
    expect(hrefsOf(container, ARCHIVE.name)).toEqual([`/api/files/${ARCHIVE.path}`])
    expect(hrefsOf(container, IMAGE.name)).toEqual([`/api/files/${IMAGE.path}`, `/api/files/${IMAGE.path}?inline=1`])
    expect(hrefsOf(container, DOCUMENT.name)).toEqual([`/api/files/${DOCUMENT.path}`, `/files/edit/${DOCUMENT.path}?tab=1`])
  })

  it('deletes', async () => {
    const { calls } = await mount()
    await fireEvent.click(button(`${de['files.delete']}: ${DOCUMENT.name}`))
    await fireEvent.click(button(de['files.delete']))
    await waitFor(() => expect(writes(calls)).toEqual([{ url: `/api/files/${DOCUMENT.path}`, method: 'DELETE', body: undefined }]))
  })

  it('renames, then asks for the listing again with the same encoded URL', async () => {
    const { calls } = await mount()
    await fireEvent.click(button(`${de['files.rename']}: ${DOCUMENT.name}`))
    await fireEvent.input(screen.getByLabelText(de['files.newName']), { target: { value: 'Neu #6? [ä].odt' } })
    await fireEvent.click(button(de['files.rename']))
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2))
    const [patch, ...rest] = writes(calls)
    expect(rest).toEqual([])
    expect(patch.method).toBe('PATCH')
    expect(patch.url).toBe(`/api/files/${DOCUMENT.path}`)
    expect(JSON.parse(patch.body!)).toEqual({ action: 'rename', destination: `${DIR}/Neu%20%236%3F%20%5B%C3%A4%5D.odt` })
    expect(calls.at(-1)!.url).toBe(`/api/files/${DIR}`)
  })
})

describe('FileBrowser: a % in a name is sent encoded once', () => {
  it('new folder', async () => {
    const { calls } = await mount()
    await fireEvent.click(button(de['files.newFolder']))
    await fireEvent.input(screen.getByPlaceholderText(de['files.folderName']), { target: { value: '100%' } })
    await fireEvent.click(button(de['files.create']))
    await waitFor(() => expect(writes(calls)).toEqual([{ url: `/api/files/${DIR}/100%25?mkdir=true`, method: 'PUT', body: undefined }]))
  })

  it('rename', async () => {
    const { calls } = await mount()
    await fireEvent.click(button(`${de['files.rename']}: ${DOCUMENT.name}`))
    await fireEvent.input(screen.getByLabelText(de['files.newName']), { target: { value: 'a%20b 100%.odt' } })
    await fireEvent.click(button(de['files.rename']))
    await waitFor(() => expect(writes(calls)).toHaveLength(1))
    expect(JSON.parse(writes(calls)[0].body!)).toEqual({ action: 'rename', destination: `${DIR}/a%2520b%20100%25.odt` })
  })

  it('upload', async () => {
    const { calls, container } = await mount()
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    await fireEvent.change(input, { target: { files: [new File(['x'], '100%.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(writes(calls).map((c) => [c.method, c.url])).toEqual([['PUT', `/api/files/${DIR}/100%25.pdf`]]))
  })
})
