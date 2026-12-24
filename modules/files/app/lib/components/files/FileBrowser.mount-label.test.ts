import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/svelte'

// The i18n store reads the browser at module load; resolve keys against the real German catalogue.
vi.mock('$lib/i18n', async () => {
  const { readable } = await import('svelte/store')
  const de = (await import('$lib/i18n/messages/de.json')).default as Record<string, string>
  return { t: readable((key: string) => de[key] ?? key), lang: readable('de') }
})
const goto = vi.hoisted(() => vi.fn())
vi.mock('$app/navigation', () => ({ goto }))

import FileBrowser from './FileBrowser.svelte'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  goto.mockReset()
})

// A unit's folder is addressed by the unit id and named by the unit: the mount point on Nextcloud, with the
// customer's key in it, is never in a name, a link or an address of this page.
const UNIT = '0192f0c4-1111-7000-8000-000000000001'
const KEY_FRAGMENT = '1efb7da1c9'

function stubListing(files: unknown[]) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify({ success: true, files })
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const dir = (path: string, name: string) => ({ path, name, is_dir: true, etag: 'e', size: 0, last_modified: '2026-11-03T10:00:00Z' })
const file = (path: string, name: string) => ({ path, name, is_dir: false, etag: 'e', size: 12, last_modified: '2026-11-03T10:00:00Z' })

describe('FileBrowser addresses a unit folder by the unit id and shows the unit name', () => {
  it('at the root a unit folder is listed by the unit name and links to the clean address', async () => {
    stubListing([dir(UNIT, 'Vorstand'), dir('Persönlich', 'Persönlich')])
    const { container } = render(FileBrowser, { props: { rootPath: '', readonly: false } })
    await waitFor(() => expect(container.querySelectorAll('.fb-row').length).toBe(2))
    const rows = [...container.querySelectorAll('.fb-row')]
    expect(rows[0].textContent).toContain('Vorstand')
    expect(rows[0].textContent).not.toContain(KEY_FRAGMENT)
    ;(rows[0].querySelector('.fb-name-folder') as HTMLElement).click()
    expect(goto).toHaveBeenCalledWith(`/files/${UNIT}`)
    expect(container.innerHTML).not.toContain(KEY_FRAGMENT)
  })

  it('the breadcrumb of a folder below a unit folder shows the unit name and navigates by the clean address', async () => {
    stubListing([dir(`${UNIT}/Protokolle`, 'Protokolle')])
    const { container } = render(FileBrowser, { props: { rootPath: UNIT, readonly: false, rootLabels: { [UNIT]: 'Vorstand' } } })
    await waitFor(() => expect(container.querySelectorAll('.fb-row').length).toBe(1))
    const crumbs = [...container.querySelectorAll('.fb-crumb')]
    expect(crumbs).toHaveLength(2)
    expect(crumbs[1].textContent?.trim()).toBe('Vorstand')
    ;(crumbs[1] as HTMLElement).click()
    expect(goto).toHaveBeenCalledWith(`/files/${UNIT}`)
  })

  it('the listing is asked for by the clean address, and so are downloads, the viewer and the editor tab', async () => {
    const fetchMock = stubListing([file(`${UNIT}/Bild.png`, 'Bild.png'), file(`${UNIT}/Sitzung.odt`, 'Sitzung.odt')])
    const { container } = render(FileBrowser, { props: { rootPath: UNIT, readonly: false, rootLabels: { [UNIT]: 'Vorstand' } } })
    await waitFor(() => expect(container.querySelectorAll('.fb-row').length).toBe(2))
    expect(fetchMock).toHaveBeenCalledWith(`/api/files/${UNIT}?list=1`)
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(hrefs).toContain(`/api/files/${UNIT}/Bild.png`)
    expect(hrefs).toContain(`/api/files/${UNIT}/Bild.png?inline=1`)
    expect(hrefs).toContain(`/files/edit/${UNIT}/Sitzung.odt?tab=1`)
    expect(hrefs.every((h) => !h?.includes(KEY_FRAGMENT))).toBe(true)
  })

  it('a session that ran out sends the member back to the clean address after login', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, headers: new Headers(), text: async () => '' })))
    render(FileBrowser, { props: { rootPath: `${UNIT}/Protokolle`, readonly: false } })
    await waitFor(() => expect(goto).toHaveBeenCalled())
    expect(goto).toHaveBeenCalledWith('/auth/login?callbackUrl=' + encodeURIComponent(`/files/${UNIT}/Protokolle`))
  })

  it('the top level of a unit folder offers no rename and no delete: the folder follows the unit', async () => {
    stubListing([dir(UNIT, 'Vorstand'), dir('Persönlich', 'Persönlich')])
    const { container } = render(FileBrowser, { props: { rootPath: '', readonly: false } })
    await waitFor(() => expect(container.querySelectorAll('.fb-row').length).toBe(2))
    const rows = [...container.querySelectorAll('.fb-row')]
    expect(rows[0].querySelector('.fb-delete')).toBeNull()
    expect(rows[1].querySelector('.fb-delete')).not.toBeNull()
    const unitButton = rows[0].querySelector('.fb-name-folder') as HTMLElement
    unitButton.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await Promise.resolve()
    expect(container.querySelector('.fb-rename')).toBeNull()
  })

  it('a name without any address of a unit (the member\'s own folders) is shown as it is', async () => {
    stubListing([dir('Vorstand', 'Vorstand')])
    const { container } = render(FileBrowser, { props: { rootPath: '', readonly: false } })
    await waitFor(() => expect(container.querySelectorAll('.fb-row').length).toBe(1))
    expect(container.querySelector('.fb-row')?.textContent).toContain('Vorstand')
  })
})
