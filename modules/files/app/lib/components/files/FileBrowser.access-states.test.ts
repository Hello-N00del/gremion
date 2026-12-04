import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'

// The states of the file browser a member can land in, and the names a screen reader hears.
vi.mock('$lib/i18n', async () => {
  const { readable } = await import('svelte/store')
  const de = (await import('$lib/i18n/messages/de.json')).default as Record<string, string>
  return { t: readable((key: string) => de[key] ?? key), lang: readable('de') }
})
const goto = vi.hoisted(() => vi.fn())
vi.mock('$app/navigation', () => ({ goto }))

import FileBrowser from './FileBrowser.svelte'
import de from '$lib/i18n/messages/de.json'
import en from '$lib/i18n/messages/en.json'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  goto.mockReset()
})

const UNIT = '0192f0c4-1111-7000-8000-000000000001'
const NEW_KEYS = [
  'files.noFolderAccessTitle', 'files.noFolderAccessBody', 'files.notFoundTitle', 'files.backToFiles', 'files.rename',
  'files.newName', 'files.nameEmpty', 'files.nameSeparator', 'files.nameDots', 'files.nameCharacters', 'files.nameTaken',
  'files.renameFailed', 'files.deleteFailed', 'files.newFolderLabel', 'files.listLabel', 'files.col.actions',
] as const

const dir = (path: string, name: string, size: number | null = 0) => ({ path, name, is_dir: true, etag: 'e', size, last_modified: '2026-11-03T10:00:00Z' })
const file = (path: string, name: string, size: number | null = 12) => ({ path, name, is_dir: false, etag: 'e', size, last_modified: '2026-11-03T10:00:00Z' })

type Reply = { status: number; body: unknown; json?: boolean }
const ok = (files: unknown[]): Reply => ({ status: 200, body: { success: true, files } })

/** GET answers `listing` (a function, so a later GET can answer differently); every other call is recorded and answered by `write`. */
function stubFetch(listing: () => Reply, write: () => Reply = () => ({ status: 200, body: { success: true } })) {
  const calls: Array<{ url: string; method: string; body?: string }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: init?.body as string | undefined })
      const r = method === 'GET' ? listing() : write()
      return {
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify(r.body),
      }
    }),
  )
  return calls
}
const writes = <T extends { method: string }>(calls: T[]): T[] => calls.filter((c) => c.method !== 'GET')

describe('the new catalogue keys', () => {
  it('exist in German and English, and the German ones address the person as du', () => {
    for (const key of NEW_KEYS) {
      expect((de as Record<string, string>)[key], `de ${key}`).toBeTruthy()
      expect((en as Record<string, string>)[key], `en ${key}`).toBeTruthy()
    }
    const german = NEW_KEYS.map((k) => (de as Record<string, string>)[k]).join(' ')
    expect(german).not.toMatch(/\b(Sie|Ihnen|Ihr|Ihre|Ihren)\b/)
  })
})

describe('a unit folder the member cannot open', () => {
  it('is a plain German state: no raw HTTP status, no retry, and no upload or new-folder action', async () => {
    stubFetch(() => ({ status: 403, body: { success: false, error: 'no_folder_access', reason: 'no_folder_access' } }))
    const { container } = render(FileBrowser, { props: { rootPath: UNIT, readonly: false } })
    expect(await screen.findByText(de['files.noFolderAccessTitle'])).toBeTruthy()
    expect(container.textContent).not.toMatch(/HTTP/)
    expect(screen.queryByRole('button', { name: de['files.retry'] })).toBeNull()
    expect(screen.queryByText(de['files.upload'])).toBeNull()
    expect(screen.queryByRole('button', { name: de['files.newFolder'] })).toBeNull()
  })

  it('a refused folder with the plain 403 of Nextcloud reads the same', async () => {
    stubFetch(() => ({ status: 403, body: { message: 'Kein Zugriff auf diesen Ordner oder diese Datei.' } }))
    const { container } = render(FileBrowser, { props: { rootPath: 'Fremd', readonly: false } })
    expect(await screen.findByText(de['files.noFolderAccessTitle'])).toBeTruthy()
    expect(container.textContent).not.toMatch(/HTTP/)
  })
})

describe('a folder that is not there', () => {
  it('says so, links back to /files and offers no upload or new-folder action', async () => {
    stubFetch(() => ({ status: 404, body: { message: 'Nicht gefunden.' } }))
    const { container } = render(FileBrowser, { props: { rootPath: 'Weg/Hier', readonly: false } })
    expect(await screen.findByText(de['files.notFoundTitle'])).toBeTruthy()
    expect(container.textContent).not.toMatch(/HTTP/)
    expect(screen.queryByRole('button', { name: de['files.retry'] })).toBeNull()
    expect(screen.queryByText(de['files.upload'])).toBeNull()
    expect(screen.queryByRole('button', { name: de['files.newFolder'] })).toBeNull()
    await fireEvent.click(screen.getByRole('button', { name: de['files.backToFiles'] }))
    expect(goto).toHaveBeenCalledWith('/files')
  })

  it('a 404 at the top level (/files itself) is a load failure with a retry, not "folder is gone" with a button back to the same page', async () => {
    stubFetch(() => ({ status: 404, body: { message: 'Nicht gefunden.' } }))
    const { container } = render(FileBrowser, { props: { rootPath: '', readonly: false } })
    expect(await screen.findByRole('button', { name: de['files.retry'] })).toBeTruthy()
    expect(container.textContent).not.toContain(de['files.notFoundTitle'])
    expect(container.textContent).not.toMatch(/HTTP/)
  })

  it('a failure that is neither keeps the retry and the toolbar (nothing says the folder is gone)', async () => {
    stubFetch(() => ({ status: 502, body: { success: false, error: 'nextcloud_unavailable', reason: 'nextcloud_unavailable' } }))
    render(FileBrowser, { props: { rootPath: 'Ordner', readonly: false } })
    expect(await screen.findByRole('button', { name: de['files.retry'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: de['files.newFolder'] })).toBeTruthy()
  })
})

describe('sizes', () => {
  it('a folder with no reported size shows a dash, never 0 B; a reported size is shown, 0 B only for an empty file', async () => {
    stubFetch(() => ok([dir('Ordner/Unbekannt', 'Unbekannt', null), dir('Ordner/Voll', 'Voll', 20480), file('Ordner/leer.txt', 'leer.txt', 0)]))
    const { container } = render(FileBrowser, { props: { rootPath: 'Ordner', readonly: false } })
    await waitFor(() => expect(container.querySelectorAll('.fb-row').length).toBe(3))
    const size = (name: string) => [...container.querySelectorAll('.fb-row')].find((r) => r.textContent?.includes(name))?.querySelector('.fb-size')?.textContent?.trim()
    expect(size('Unbekannt')).toBe('—')
    expect(size('Voll')).toBe('20.0 KB')
    expect(size('leer.txt')).toBe('0 B')
  })
})

describe('the listing is a table, and every action names its item', () => {
  async function mount(readonly = false) {
    stubFetch(() => ok([dir('Ordner/Protokolle', 'Protokolle'), file('Ordner/a.txt', 'a.txt')]))
    const view = render(FileBrowser, { props: { rootPath: 'Ordner', readonly } })
    await waitFor(() => expect(view.container.querySelectorAll('.fb-row').length).toBe(2))
    return view
  }

  it('is a table with named columns and one row per item', async () => {
    await mount()
    const table = screen.getByRole('table', { name: de['files.listLabel'] })
    expect(within(table).getAllByRole('columnheader').map((c) => c.textContent?.trim()).filter(Boolean)).toEqual([
      de['files.col.name'], de['files.col.modified'], de['files.col.size'], de['files.col.actions'],
    ])
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    expect(within(table).getAllByRole('cell').length).toBeGreaterThanOrEqual(2 * 4)
  })

  it('each delete button is named "Löschen: <item>"', async () => {
    await mount()
    expect(screen.getByRole('button', { name: `${de['files.delete']}: Protokolle` })).toBeTruthy()
    expect(screen.getByRole('button', { name: `${de['files.delete']}: a.txt` })).toBeTruthy()
    expect(screen.queryByRole('button', { name: de['files.delete'] })).toBeNull()
  })

  it('each rename button is named "Umbenennen: <item>"', async () => {
    await mount()
    expect(screen.getByRole('button', { name: `${de['files.rename']}: Protokolle` })).toBeTruthy()
    expect(screen.getByRole('button', { name: `${de['files.rename']}: a.txt` })).toBeTruthy()
  })

  it('the new-folder input has a real label', async () => {
    await mount()
    await fireEvent.click(screen.getByRole('button', { name: de['files.newFolder'] }))
    const input = screen.getByLabelText(de['files.newFolderLabel'])
    expect(input.tagName).toBe('INPUT')
  })

  it('a read-only member sees no rename and no delete', async () => {
    await mount(true)
    expect(screen.queryByRole('button', { name: new RegExp(`^${de['files.rename']}`) })).toBeNull()
    expect(screen.queryByRole('button', { name: new RegExp(`^${de['files.delete']}`) })).toBeNull()
  })
})

describe('the top level of a unit folder', () => {
  it('has no rename and no delete at the /files root (it follows the unit)', async () => {
    stubFetch(() => ok([dir(UNIT, 'Vorstand'), dir('Persönlich', 'Persönlich')]))
    const { container } = render(FileBrowser, { props: { rootPath: '', readonly: false } })
    await waitFor(() => expect(container.querySelectorAll('.fb-row').length).toBe(2))
    expect(screen.queryByRole('button', { name: `${de['files.delete']}: Vorstand` })).toBeNull()
    expect(screen.queryByRole('button', { name: `${de['files.rename']}: Vorstand` })).toBeNull()
    expect(screen.getByRole('button', { name: `${de['files.delete']}: Persönlich` })).toBeTruthy()
    expect(screen.getByRole('button', { name: `${de['files.rename']}: Persönlich` })).toBeTruthy()
  })
})

describe('rename', () => {
  async function open(name = 'a.txt', write?: () => Reply, files: unknown[] = [file('Ordner/a.txt', 'a.txt'), file('Ordner/b.txt', 'b.txt')]) {
    const calls = stubFetch(() => ok(files), write)
    const view = render(FileBrowser, { props: { rootPath: 'Ordner', readonly: false } })
    await waitFor(() => expect(view.container.querySelectorAll('.fb-row').length).toBe(files.length))
    await fireEvent.click(screen.getByRole('button', { name: `${de['files.rename']}: ${name}` }))
    const input = screen.getByLabelText(de['files.newName']) as HTMLInputElement
    return { calls, input, view }
  }
  const confirm = () => screen.getByRole('button', { name: de['files.rename'] })

  it('opens a dialog with the current name, renames in the same folder and reloads the listing', async () => {
    const { calls, input } = await open()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(input.value).toBe('a.txt')
    await fireEvent.input(input, { target: { value: 'neu.txt' } })
    await fireEvent.click(confirm())
    await waitFor(() => expect(writes(calls)).toHaveLength(1))
    expect(writes(calls)[0]).toMatchObject({ url: '/api/files/Ordner/a.txt', method: 'PATCH' })
    expect(JSON.parse(writes(calls)[0].body ?? '{}')).toEqual({ action: 'rename', destination: 'Ordner/neu.txt' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2)
  })

  it('a folder is renamed the same way (its address is its path)', async () => {
    const { calls, input } = await open('Protokolle', undefined, [dir('Ordner/Protokolle', 'Protokolle'), file('Ordner/b.txt', 'b.txt')])
    await fireEvent.input(input, { target: { value: 'Niederschriften' } })
    await fireEvent.click(confirm())
    await waitFor(() => expect(writes(calls)).toHaveLength(1))
    expect(writes(calls)[0].url).toBe('/api/files/Ordner/Protokolle')
    expect(JSON.parse(writes(calls)[0].body ?? '{}').destination).toBe('Ordner/Niederschriften')
  })

  it('sends each segment of the destination encoded once: a # or a space in the new name stays part of the name', async () => {
    const { calls, input } = await open()
    await fireEvent.input(input, { target: { value: 'Protokoll #3 für Mai.txt' } })
    await fireEvent.click(confirm())
    await waitFor(() => expect(writes(calls)).toHaveLength(1))
    const destination = JSON.parse(writes(calls)[0].body ?? '{}').destination as string
    expect(destination).toBe('Ordner/Protokoll%20%233%20f%C3%BCr%20Mai.txt')
    expect(decodeURIComponent(destination)).toBe('Ordner/Protokoll #3 für Mai.txt')
  })

  it.each([
    ['x/y', 'files.nameSeparator'],
    ['x\\y', 'files.nameSeparator'],
    ['..', 'files.nameDots'],
    ['   ', 'files.nameEmpty'],
  ] as const)('%j is refused in the dialog with its reason and nothing is sent', async (name, key) => {
    const { calls, input } = await open()
    await fireEvent.input(input, { target: { value: name } })
    await fireEvent.click(confirm())
    expect((await screen.findByRole('alert')).textContent).toContain(de[key])
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(writes(calls)).toHaveLength(0)
  })

  it('a name that is taken in this folder is refused with a clear message and nothing is sent', async () => {
    const { calls, input } = await open()
    await fireEvent.input(input, { target: { value: 'b.txt' } })
    await fireEvent.click(confirm())
    expect((await screen.findByRole('alert')).textContent).toContain(de['files.nameTaken'])
    expect(writes(calls)).toHaveLength(0)
  })

  it('a clash the server finds (409) is shown in the dialog with the same message', async () => {
    const { input } = await open('a.txt', () => ({ status: 409, body: { message: 'Dort gibt es schon einen Ordner oder eine Datei mit diesem Namen.' } }))
    await fireEvent.input(input, { target: { value: 'c.txt' } })
    await fireEvent.click(confirm())
    expect((await screen.findByRole('alert')).textContent).toContain(de['files.nameTaken'])
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('any other failure is said in the dialog, which stays open', async () => {
    const { input } = await open('a.txt', () => ({ status: 502, body: { message: 'x' } }))
    await fireEvent.input(input, { target: { value: 'c.txt' } })
    await fireEvent.click(confirm())
    expect((await screen.findByRole('alert')).textContent).toContain(de['files.renameFailed'])
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('an unchanged name just closes the dialog, nothing is sent', async () => {
    const { calls } = await open()
    await fireEvent.click(confirm())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writes(calls)).toHaveLength(0)
  })
})

describe('delete', () => {
  it('a delete that fails is said, not dropped; the item stays in the list', async () => {
    const calls = stubFetch(() => ok([file('Ordner/a.txt', 'a.txt')]), () => ({ status: 403, body: { message: 'nein' } }))
    const { container } = render(FileBrowser, { props: { rootPath: 'Ordner', readonly: false } })
    await waitFor(() => expect(container.querySelectorAll('.fb-row').length).toBe(1))
    await fireEvent.click(screen.getByRole('button', { name: `${de['files.delete']}: a.txt` }))
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: de['files.delete'] }))
    await waitFor(() => expect(writes(calls)).toHaveLength(1))
    expect((await screen.findByRole('alert')).textContent).toContain(de['files.deleteFailed'])
    expect(container.querySelectorAll('.fb-row')).toHaveLength(1)
  })
})
