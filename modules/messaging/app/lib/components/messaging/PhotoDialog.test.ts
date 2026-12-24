// The large view of the pictures and videos of a message, opened from a tile: one file at a time, previous and
// next with buttons and arrow keys, download, close, and the focus back on the tile.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import type { MessageFile } from '../../server/messages/files/file-events'
import MessageFiles from './MessageFiles.svelte'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))

const ROOM = '!vorstand:matrix.test'
const EVENT = '$foto:matrix.test'
const address = (index: number) => `/api/messages/rooms/${encodeURIComponent(ROOM)}/messages/${encodeURIComponent(EVENT)}/files/${index}`

const GONE = 'Diese Datei ist nicht mehr verfügbar.'
const NO_VIDEO = 'Dieses Video kann hier nicht abgespielt werden.'

const photo = (n: number): MessageFile => ({ name: `foto${n}.jpg`, type: 'image/jpeg', view: 'image', width: 3000, height: 2000 })
const video: MessageFile = { name: 'film.mp4', type: 'video/mp4', view: 'video' }
const paper: MessageFile = { name: 'satzung.pdf', type: 'application/pdf', view: 'download' }
// the download line stands between the pictures, so the place in the message differs from the place in the view
const FILES = [photo(1), paper, photo(2), video]

async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await tick()
  }
}
function answer(status: number) {
  const fetchMock = vi.fn(async () => ({ ok: status < 300, status, body: { cancel: async () => {} } }) as unknown as Response)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const shown = () => [...dialog()!.querySelectorAll('img, video, audio')].map((el) => el.getAttribute('src'))
const title = () => dialog()!.querySelector('h2')!.textContent!.trim()
const position = () => dialog()!.querySelector('[aria-live]')?.textContent?.trim()
const control = (name: string) =>
  [...dialog()!.querySelectorAll<HTMLElement>('button, a')].find((el) => el.getAttribute('aria-label') === name)!
const disabled = (name: string) => control(name).getAttribute('aria-disabled') === 'true'

async function open(files: MessageFile[] = FILES, tile = 0) {
  const utils = render(MessageFiles, { props: { roomId: ROOM, eventId: EVENT, files, text: '' } })
  const opener = utils.container.querySelectorAll<HTMLButtonElement>('.tile button, button.photo')[tile]!
  await fireEvent.click(opener)
  await settle()
  return { ...utils, opener }
}
async function press(key: string, extra: Record<string, unknown> = {}) {
  await fireEvent.keyDown(document.activeElement ?? document.body, { key, ...extra })
  await settle()
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  answer(206)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.style.overflow = ''
  document.documentElement.lang = ''
})

describe('the large view', () => {
  it('shows the file of the tile with its name and place, and loads no other', async () => {
    await open(FILES, 1)

    expect(shown()).toEqual([address(2)])
    expect(title()).toBe('foto2.jpg')
    expect(position()).toBe('2 von 3')
    expect(dialog()!.querySelector('img')!.getAttribute('alt')).toBe('foto2.jpg')
  })

  it('goes back and forth with the buttons and stops at both ends', async () => {
    await open()
    expect([disabled('Zurück'), disabled('Weiter')]).toEqual([true, false])
    await fireEvent.click(control('Zurück'))
    expect(position()).toBe('1 von 3')

    await fireEvent.click(control('Weiter'))
    await fireEvent.click(control('Weiter'))
    await settle()

    expect(shown()).toEqual([address(3)])
    expect(dialog()!.querySelector('video')!.hasAttribute('controls')).toBe(true)
    expect([disabled('Zurück'), disabled('Weiter')]).toEqual([false, true])
    await fireEvent.click(control('Weiter'))
    expect(position()).toBe('3 von 3')
  })

  it('goes back and forth with the arrow keys', async () => {
    await open()

    await press('ArrowRight')
    expect(shown()).toEqual([address(2)])
    await press('ArrowLeft')
    expect(shown()).toEqual([address(0)])
    await press('ArrowLeft')
    expect(position()).toBe('1 von 3')
  })

  it('leaves the arrow keys to a player that has the focus, and to the browser with a modifier', async () => {
    await open(FILES, 2)
    expect(position()).toBe('3 von 3')

    await fireEvent.keyDown(dialog()!.querySelector('video')!, { key: 'ArrowLeft' })
    await press('ArrowLeft', { altKey: true })

    expect(position()).toBe('3 von 3')
  })

  it('links the shown file to download it', async () => {
    await open(FILES, 1)

    const link = control('Herunterladen')
    expect(link.getAttribute('href')).toBe(address(2))
    expect(link.hasAttribute('download')).toBe(true)
  })

  it('closes with its button and gives the focus back to the tile', async () => {
    const { opener } = await open(FILES, 1)
    await fireEvent.click(control('Weiter'))

    await fireEvent.click(control('Schließen'))
    await settle()

    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('closes with Escape and gives the focus back to the tile', async () => {
    const { opener } = await open(FILES, 0)

    await press('Escape')

    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(opener)
    await press('ArrowRight')
    expect(dialog()).toBeNull()
  })

  it('has no previous, next or place for one picture', async () => {
    await open([photo(1)])

    expect(control('Weiter')).toBeUndefined()
    expect(control('Zurück')).toBeUndefined()
    expect(position()).toBeUndefined()
    expect(control('Herunterladen')).toBeDefined()
  })

  it('says that the shown file is gone, and offers no download of it', async () => {
    answer(404)
    await open()

    await fireEvent.error(dialog()!.querySelector('img')!)
    await settle()

    expect(dialog()!.textContent).toContain(GONE)
    expect(dialog()!.querySelector('img')).toBeNull()
    expect(control('Herunterladen')).toBeUndefined()
    await press('ArrowRight')
    expect(shown()).toEqual([address(2)])
  })

  it('says that a video cannot be played and offers its download', async () => {
    await open(FILES, 2)

    await fireEvent.error(dialog()!.querySelector('video')!)
    await settle()

    expect(dialog()!.textContent).toContain(NO_VIDEO)
    expect([...dialog()!.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toContain(address(3))
  })

  it('keeps the focus inside when the arrow keys move on from the download', async () => {
    await open()
    control('Herunterladen').focus()

    await press('ArrowRight')

    expect(dialog()!.contains(document.activeElement)).toBe(true)
    await press('Escape')
    expect(dialog()).toBeNull()
  })

  it('keeps the focus inside when the file it moves to is gone', async () => {
    answer(404)
    await open()
    await press('ArrowRight')
    await fireEvent.error(dialog()!.querySelector('img')!)
    await settle()
    await press('ArrowLeft')
    control('Herunterladen').focus()

    await press('ArrowRight')

    expect(control('Herunterladen')).toBeUndefined()
    expect(dialog()!.contains(document.activeElement)).toBe(true)
  })

  it('does not download another file than the one that was asked for', async () => {
    let release!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { release = r })))
    await open()
    const downloads: string[] = []
    const record = (event: Event) => {
      const link = (event.target as Element).closest('a')
      if (!link) return
      if (!event.defaultPrevented) downloads.push(link.getAttribute('href')!)
      event.preventDefault()
    }
    document.addEventListener('click', record)

    await fireEvent.click(control('Herunterladen'))
    await press('ArrowRight')
    release({ ok: true, status: 206, body: null } as Response)
    await settle()
    document.removeEventListener('click', record)

    expect(downloads).toEqual([])
  })

  it('loads the shown picture again with "try again" and keeps the focus inside', async () => {
    answer(503)
    await open()
    await fireEvent.error(dialog()!.querySelector('img')!)
    await settle()
    const retry = [...dialog()!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Erneut versuchen')!
    retry.focus()

    await fireEvent.click(retry)
    await settle()

    expect(shown()).toEqual([address(0)])
    expect(dialog()!.contains(document.activeElement)).toBe(true)
  })

  it('gives the focus to the file in the message when its tile has gone meanwhile', async () => {
    const { container } = await open()
    answer(404)
    await fireEvent.click(control('Herunterladen'))
    await settle()

    await press('Escape')

    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('.files [data-box="0"] [data-file]'))
  })

  it('goes with its message, and the page scrolls again', async () => {
    const { unmount } = await open()
    expect(document.body.style.overflow).toBe('hidden')

    unmount()
    await settle()

    expect(dialog()).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })
})
