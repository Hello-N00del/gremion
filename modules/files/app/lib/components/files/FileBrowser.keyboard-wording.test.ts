// What a member who works by keyboard and screen reader meets in the file browser: the upload is a real
// button, the root crumb carries the area's name, and the delete question says what goes with a folder.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'

// The i18n store reads the browser at module load; resolve keys against the real German catalogue.
vi.mock('$lib/i18n', async () => {
  const { readable } = await import('svelte/store')
  const de = (await import('$lib/i18n/messages/de.json')).default as Record<string, string>
  return { t: readable((key: string) => de[key] ?? key), lang: readable('de') }
})
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))

import FileBrowser from './FileBrowser.svelte'
import FileWorkspaceSidebar from './FileWorkspaceSidebar.svelte'
import de from '$lib/i18n/messages/de.json'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function stubListing(files: Array<{ path: string; name: string; is_dir: boolean }>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () =>
        JSON.stringify({
          success: true,
          files: files.map((f) => ({ ...f, etag: '', size: 1, last_modified: '2026-12-01T10:00:00Z' })),
        }),
    })),
  )
}

describe('upload by keyboard', () => {
  it('"Hochladen" is a button a keyboard reaches, and pressing it opens the file picker', async () => {
    stubListing([])
    const { container } = render(FileBrowser, { props: { rootPath: 'docs', readonly: false } })
    const button = screen.getByRole('button', { name: de['files.upload'] })
    expect(button.tagName).toBe('BUTTON')
    expect(button.tabIndex).toBeGreaterThanOrEqual(0)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    // the native input stays out of the tab order and the accessibility tree: the button is its one control
    expect(input.tabIndex).toBe(-1)
    expect(input.getAttribute('aria-hidden')).toBe('true')
    const opened = vi.spyOn(input, 'click')
    await fireEvent.click(button)
    expect(opened).toHaveBeenCalledTimes(1)
  })
})

describe('naming', () => {
  it('the root crumb carries the same name as the area ("Dokumente"), not a third word', async () => {
    stubListing([])
    render(FileBrowser, { props: { rootPath: 'docs', readonly: false } })
    const crumbs = document.querySelector('.fb-breadcrumb')!
    expect(crumbs.textContent).toContain(de['nav.item.documents'])
    expect(crumbs.textContent).not.toContain('Dateien')
  })

  it('the sidebar root is a named button and says which area is open', () => {
    const { container } = render(FileWorkspaceSidebar, { props: { workspaces: [], active: '', onSelect: () => {} } })
    const root = screen.getByRole('button', { name: de['files.allFiles'] })
    expect(root.getAttribute('aria-current')).toBe('true')
    expect(container.querySelectorAll('button').length).toBe(1)
  })
})

describe('delete question', () => {
  async function askToDelete(entry: { path: string; name: string; is_dir: boolean }) {
    stubListing([entry])
    render(FileBrowser, { props: { rootPath: 'docs', readonly: false } })
    await waitFor(() => screen.getByRole('button', { name: `${de['files.delete']}: ${entry.name}` }))
    await fireEvent.click(screen.getByRole('button', { name: `${de['files.delete']}: ${entry.name}` }))
    return document.body.textContent ?? ''
  }

  it('for a folder it names the folder and says its contents go too', async () => {
    const text = await askToDelete({ path: 'docs/Entwurf', name: 'Entwurf', is_dir: true })
    expect(text).toContain(de['files.deleteBodyFolder'])
    expect(text).toContain('Entwurf')
    expect(text).toContain(de['files.deleteFolderContents'])
  })

  it('for a file it asks about the file and has no word about contents', async () => {
    const text = await askToDelete({ path: 'docs/a.pdf', name: 'a.pdf', is_dir: false })
    expect(text).toContain(de['files.deleteBodyFile'])
    expect(text).not.toContain(de['files.deleteFolderContents'])
  })
})
