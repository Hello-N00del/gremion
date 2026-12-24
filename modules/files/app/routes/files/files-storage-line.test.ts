// The line under the heading of the files page that tells an administrator how full the file storage is.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/svelte'

// The i18n store reads the browser at module load; resolve keys against the real German catalogue.
vi.mock('$lib/i18n', async () => {
  const { readable } = await import('svelte/store')
  const de = (await import('$lib/i18n/messages/de.json')).default as Record<string, string>
  return {
    t: readable((key: string, params: Record<string, string> = {}) => (de[key] ?? key).replace(/\{(\w+)\}/g, (_, n) => params[n])),
    lang: readable('de'),
  }
})
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))

import Page from './+page.svelte'

const GIB = 1024 ** 3

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function show(storage: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => '{"success":true,"files":[]}' })))
  const data = { user: { roles: ['council-admin'] }, workspaces: [], initialWorkspace: '', storage }
  return render(Page, { props: { data: data as never } })
}
const line = (container: HTMLElement) => container.querySelector('.storage-line')?.textContent?.replace(/\s+/g, ' ').trim()

describe('files page: the storage figure', () => {
  it('says how much of the limit is used', async () => {
    const { container } = show(Promise.resolve({ usedBytes: 12.34 * GIB, limitBytes: 200 * GIB, personalFoldersMissing: false }))
    await waitFor(() => expect(line(container)).toBe('Speicherplatz für Dateien: 12,3 GB von 200 GB belegt'))
  })

  it('adds that the personal folders are missing from the figure', async () => {
    const { container } = show(Promise.resolve({ usedBytes: 0, limitBytes: 200 * GIB, personalFoldersMissing: true }))
    await waitFor(() => expect(line(container)).toBe('Speicherplatz für Dateien: 0,0 GB von 200 GB belegt Persönliche Ordner ließen sich nicht vollständig messen.'))
  })

  it('adds that group folders are missing from the figure', async () => {
    const { container } = show(Promise.resolve({ usedBytes: 0, limitBytes: 200 * GIB, personalFoldersMissing: false, groupFoldersMissing: true }))
    await waitFor(() => expect(line(container)).toBe('Speicherplatz für Dateien: 0,0 GB von 200 GB belegt Nicht alle Gruppenordner ließen sich messen.'))
  })

  it('says so when there is no figure', async () => {
    const { container } = show(Promise.resolve({ usedBytes: null, limitBytes: 200 * GIB, personalFoldersMissing: true }))
    await waitFor(() => expect(line(container)).toBe('Der belegte Speicherplatz für Dateien lässt sich gerade nicht ermitteln.'))
  })

  it('shows nothing to a member', async () => {
    const { container } = show(null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(line(container)).toBeUndefined()
  })
})
