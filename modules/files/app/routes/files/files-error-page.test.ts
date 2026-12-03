import { describe, expect, test, vi } from 'vitest'
import { render } from '@testing-library/svelte'

// /files/<path that is not there> answers 404 with a sentence of its own and a way back to /files; every other
// error under /files stays the app's own error page.
const h = vi.hoisted(() => ({
  state: { status: 404, error: null as unknown, url: new URL('http://localhost/files/x'), data: {} as Record<string, unknown> },
}))
vi.mock('$app/state', () => ({ page: h.state }))
vi.mock('$app/paths', () => ({ base: '', assets: '', resolve: (p: string) => p }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return { page: readable(h.state) }
})
vi.mock('$lib/stores/theme', async () => {
  const { writable } = await import('svelte/store')
  return { themeMode: writable('light'), initTheme: () => {} }
})
vi.mock('$env/dynamic/public', () => ({ env: {} }))
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as never
}

import FilesError from './+error.svelte'
import { FOLDER_GONE } from '$lib/files/folder-gone'

describe('the error page under /files', () => {
  test('a folder that is not there: its own sentence, a link back to /files, no upload or new-folder action', () => {
    h.state.status = 404
    h.state.error = { message: FOLDER_GONE }
    const { container } = render(FilesError)
    expect(container.textContent).toContain('Diesen Ordner gibt es nicht (mehr).')
    const back = container.querySelector('a[href="/files"]')
    expect(back).not.toBeNull()
    expect(container.textContent).not.toContain('Hochladen')
    expect(container.textContent).not.toContain('Neuer Ordner')
  })

  test('any other 404 is the app error page, unchanged', () => {
    h.state.status = 404
    h.state.error = { message: 'Not Found' }
    const { container } = render(FilesError)
    expect(container.textContent).toContain('Diese Seite wurde nicht gefunden.')
    expect(container.textContent).not.toContain('Diesen Ordner gibt es nicht')
  })

  test('a 500 is the app error page, unchanged', () => {
    h.state.status = 500
    h.state.error = { message: 'Internal Error' }
    const { container } = render(FilesError)
    expect(container.textContent).not.toContain('Diesen Ordner gibt es nicht')
    expect(container.textContent).toContain('500')
  })
})
