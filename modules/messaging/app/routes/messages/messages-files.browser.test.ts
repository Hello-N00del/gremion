/**
 * Files in the /messages timeline, in real Chromium (Vitest browser mode, the harness of
 * messages-poll-card.browser.test.ts): pictures and a video are shown from the addresses of the app under the
 * content security policy of its pages, the list does not move when they load, nothing scrolls sideways, the
 * large view fits a low window, and everything can be done with the keyboard.
 *
 * The file addresses are answered at the network, with the headers of the route (files/file-response.ts).
 */
import '$lib/../app.css'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { cdp, page as vpage, userEvent } from 'vitest/browser'
import { readable } from 'svelte/store'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
import type { MatrixMessage } from '$lib/stores/matrix'
import type { MessageFile } from '$lib/server/messages/files/file-events'
import { fileResponse } from '$lib/server/messages/files/file-response'
import appConfig from '$lib/../../svelte.config.js?raw'

vi.mock('$app/stores', () => ({
  page: readable({ data: { session: { user: { id: 'user-1', roles: ['member'] } }, brand: null } }),
}))
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/messages'), data: { brand: null } },
}))
vi.mock('$app/navigation', () => ({
  invalidate: () => Promise.resolve(),
  invalidateAll: () => Promise.resolve(),
  goto: () => Promise.resolve(),
  replaceState: () => {},
  pushState: () => {},
  beforeNavigate: () => {},
  afterNavigate: () => {},
  onNavigate: () => {},
}))

class FakeEventSource {
  static instances: FakeEventSource[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  constructor() { FakeEventSource.instances.push(this) }
  addEventListener() {}
  close() {}
}

import Page from './+page.svelte'

const ROOM = { roomId: '!vorstand:matrix.test', name: 'Vorstand', unreadCount: 0, lastMessageTs: 0, archived: false }
const BASE = Date.UTC(2026, 0, 15, 8, 0)
const LONG_NAME = `${'Protokollentwurfsanlagensammlungsuebersicht'.repeat(4)}.jpg`

// ── The file addresses, answered at the network ──
interface Served {
  bytes: Uint8Array<ArrayBuffer>
  type: string
  name: string
}
const served = new Map<string, Served>()
/** The paths the browser asked the network for. */
let asked: string[] = []
/** Answers wait for this. */
let gate: Promise<void> = Promise.resolve()

interface Paused {
  requestId: string
  request: { url: string; headers: Record<string, string> }
}
function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
async function answer({ requestId, request }: Paused) {
  const path = new URL(request.url).pathname
  asked.push(path)
  await gate
  const file = served.get(path)
  const response = file
    ? fileResponse(
        new Request(request.url, { headers: request.headers }),
        { body: new Blob([file.bytes]).stream(), size: file.bytes.length, contentType: file.type },
        file.name,
      )
    : new Response('{"success":false,"error":"file_gone"}', { status: 404 })
  const body = base64(new Uint8Array(await response.arrayBuffer()))
  const responseHeaders = [...response.headers].map(([name, value]) => ({ name, value }))
  // A request the page gave up meanwhile cannot be answered any more.
  await cdp().send('Fetch.fulfillRequest', { requestId, responseCode: response.status, responseHeaders, body }).catch(() => {})
}
const paused = (event: unknown) => void answer(event as Paused)

// ── The content security policy of the app's pages, for what a picture or a player may load ──
function directive(name: string): string | null {
  const list = new RegExp(`'${name}': \\[([^\\]]*)\\]`).exec(appConfig)?.[1]
  return list === undefined
    ? null
    : [...list.matchAll(/'([^']+)'/g)].map(([, source]) => (source!.endsWith(':') ? source : `'${source}'`)).join(' ')
}
const violations: string[] = []
const onViolation = (event: SecurityPolicyViolationEvent) => violations.push(`${event.effectiveDirective} ${event.blockedURI}`)

beforeAll(async () => {
  cdp().on('Fetch.requestPaused', paused)
  await cdp().send('Fetch.enable', { patterns: [{ urlPattern: '*/api/messages/rooms/*/files/*' }] })
  document.addEventListener('securitypolicyviolation', onViolation)
  // A policy of the page cannot be taken back: the whole file runs under it.
  const meta = document.createElement('meta')
  meta.httpEquiv = 'Content-Security-Policy'
  meta.content = `img-src ${directive('img-src')}; media-src ${directive('media-src') ?? directive('default-src')}`
  document.head.appendChild(meta)
})
afterAll(async () => {
  document.removeEventListener('securitypolicyviolation', onViolation)
  cdp().off('Fetch.requestPaused', paused)
  await cdp().send('Fetch.disable')
})

// ── Files and messages ──
/** A real JPEG of this many pixels, encoded at once: `toBlob` and `convertToBlob` encode when the browser is
 *  idle, and where it has no idle time they start only after about a second each. */
function jpeg(width: number, height: number): Uint8Array<ArrayBuffer> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const paint = canvas.getContext('2d')!
  paint.fillStyle = '#4a7a5c'
  paint.fillRect(0, 0, width, height)
  paint.fillStyle = '#e8d9a0'
  paint.fillRect(width / 8, height / 8, (width * 3) / 4, (height * 3) / 4)
  const data = atob(canvas.toDataURL('image/jpeg').split(',')[1])
  return Uint8Array.from(data, (c) => c.charCodeAt(0))
}
/** A short real WebM recording. */
async function webm(): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = document.createElement('canvas')
  canvas.width = 160
  canvas.height = 90
  const paint = canvas.getContext('2d')!
  const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: 'video/webm' })
  const chunks: Blob[] = []
  recorder.ondataavailable = (e) => chunks.push(e.data)
  const stopped = new Promise((resolve) => (recorder.onstop = resolve))
  recorder.start()
  for (let i = 0; i < 10; i++) {
    paint.fillStyle = i % 2 ? '#4a7a5c' : '#e8d9a0'
    paint.fillRect(0, 0, 160, 90)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  recorder.stop()
  await stopped
  return new Uint8Array(await new Blob(chunks).arrayBuffer())
}

// The browser keeps a picture it has by its address for as long as the document lives: every test has its own.
let run = 0
const eventId = (n: number) => `$m${run}-${n}:matrix.test`
const path = (n: number, index: number) =>
  `/api/messages/rooms/${encodeURIComponent(ROOM.roomId)}/messages/${encodeURIComponent(eventId(n))}/files/${index}`

function message(n: number, files: MessageFile[], text = ''): MatrixMessage {
  return {
    eventId: eventId(n),
    sender: '@zwei:matrix.test',
    senderDisplayName: 'Testperson Zwei',
    type: 'm.image',
    body: text,
    ts: BASE + n * 60_000,
    files,
  }
}
/** A photo of message n, served at its place; without `said` the message does not tell its size. */
async function photo(n: number, index: number, width: number, height: number, said = true, name = `foto${n}-${index}.jpg`): Promise<MessageFile> {
  served.set(path(n, index), { bytes: jpeg(width, height), type: 'image/jpeg', name })
  return { name, type: 'image/jpeg', view: 'image', size: 1_400_000, ...(said ? { width, height } : {}) }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i++) await nextFrame()
}
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (done()) return
    await nextFrame()
  }
  throw new Error(`still waiting for ${what}`)
}
const loaded = (img: HTMLImageElement) => until(() => img.complete && img.naturalWidth > 0, img.src)

const realFetch = window.fetch.bind(window)
/** Renders the page at a viewport size, opens the room and delivers the messages. */
async function mount(width: number, events: MatrixMessage[], height = 800) {
  await vpage.viewport(width, height)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/files/')) return realFetch(url, init)
      if (url === '/api/messages/rooms') return { ok: true, json: async () => ({ success: true, data: [ROOM] }) }
      return { ok: true, json: async () => ({ success: true, data: { messages: [] } }) }
    }),
  )
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.height = `${Math.min(height, 600)}px`
  host.style.display = 'flex'
  host.style.flexDirection = 'column'
  document.body.appendChild(host)
  render(Page, { target: host })
  let body: HTMLElement | null = null
  for (let i = 0; i < 80 && !(body && FakeEventSource.instances.at(-1)?.onmessage); i++) {
    await nextFrame()
    body = host.querySelector<HTMLElement>('.chat-body')
    // a wide viewport selects the first room by itself; the phone shows the list first
    const open = [...host.querySelectorAll<HTMLElement>('.room-list button')].find((b) => b.textContent?.includes(ROOM.name))
    if (!body && open && width < 768) open.click()
  }
  if (!body) throw new Error('the conversation never rendered')
  FakeEventSource.instances.at(-1)!.onopen?.()
  FakeEventSource.instances.at(-1)!.onmessage!({
    data: JSON.stringify({ nextBatch: 's1', rooms: [{ roomId: ROOM.roomId, events, unreadCount: 0 }] }),
  } as MessageEvent)
  await settle()
  return body
}

/** Tabs forward until the focus is on an element of this kind. */
async function tabTo(matches: (el: Element) => boolean) {
  for (let i = 0; i < 60; i++) {
    await userEvent.tab()
    if (document.activeElement && matches(document.activeElement)) return
  }
  throw new Error('not reached with the Tab key')
}
const labelled = (label: string) => (el: Element) => el.getAttribute('aria-label') === label
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const shownPosition = () => dialog()?.querySelector('[aria-live]')?.textContent?.trim()

function expectNoSidewaysScroll(body: HTMLElement, width: number) {
  expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth)
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
  const edge = body.getBoundingClientRect()
  const outside = [...body.querySelectorAll<HTMLElement>('.files, .files *')].filter((el) => {
    const box = el.getBoundingClientRect()
    return box.width > 0 && (box.right > edge.right + 0.5 || box.left < edge.left - 0.5)
  })
  expect(outside.map((el) => el.getAttribute('class') ?? el.tagName)).toEqual([])
}

beforeEach(() => {
  run++
  document.documentElement.lang = 'de'
  asked = []
  violations.length = 0
  gate = Promise.resolve()
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
  FakeEventSource.instances = []
  served.clear()
  roomStore.set({})
  selectedRoomId.set(null)
  vi.unstubAllGlobals()
  syncStatus.set('connecting')
  document.documentElement.lang = ''
})

const SIZES = [
  [1600, 1200], [1200, 1600], [1920, 1080], [1080, 1920], [800, 800], [2000, 500], [500, 2000], [320, 200], [90, 90], [1500, 1000],
] as const

describe.each([375, 1024])('files in the conversation at %i px', (width) => {
  test('shows a picture from its address under the policy of the page', async () => {
    const body = await mount(width, [message(1, [await photo(1, 0, 640, 480)])])
    const img = body.querySelector<HTMLImageElement>('.msg img')!
    await loaded(img)
    // Another host is refused, so the policy is in force.
    const foreign = new Image()
    foreign.src = 'http://pictures.invalid/foto.jpg'
    await until(() => violations.length > 0, 'the refusal')

    expect([img.naturalWidth, img.naturalHeight]).toEqual([640, 480])
    expect(new URL(img.src).pathname).toBe(path(1, 0))
    expect(img.getBoundingClientRect().height).toBeGreaterThan(100)
    expect(violations).toEqual(['img-src http://pictures.invalid/foto.jpg'])
  })

  test('asks for a video only when it is played, and plays it under the policy of the page', async () => {
    served.set(path(1, 0), { bytes: await webm(), type: 'video/webm', name: 'film.webm' })
    const body = await mount(width, [message(1, [{ name: 'film.webm', type: 'video/webm', view: 'video', size: 5000 }])])
    const player = body.querySelector('video')!
    await settle()
    const before = [...asked]

    player.muted = true
    await player.play()
    await until(() => player.videoWidth > 0, 'the first frame')

    expect(before).toEqual([])
    expect(asked).toContain(path(1, 0))
    expect(player.videoWidth).toBe(160)
    expect(violations).toEqual([])
  })

  test('does not move a list of twenty photos when they load', async () => {
    const events: MatrixMessage[] = []
    for (let n = 1; n <= 20; n++) {
      const [w, h] = SIZES[n % SIZES.length]!
      // every third message does not say how large its photo is
      events.push(message(n, [await photo(n, 0, w, h, n % 3 !== 0)], n % 4 === 0 ? 'Vom Sommerfest' : ''))
    }
    let release!: () => void
    gate = new Promise<void>((r) => (release = r))
    const body = await mount(width, events)
    const places = () =>
      [...body.querySelectorAll<HTMLElement>('.msg')].map((row) => {
        const box = row.getBoundingClientRect()
        return [Math.round(box.top - body.getBoundingClientRect().top + body.scrollTop), Math.round(box.height)]
      })
    const images = [...body.querySelectorAll<HTMLImageElement>('.msg img')]
    expect(images.filter((img) => img.naturalWidth > 0)).toEqual([])
    const before = places()
    // the space is held with the proportions the message gives, 4 to 3 without them, while nothing has loaded
    const wrong = [...body.querySelectorAll<HTMLElement>('.photo')].filter((el, i) => {
      const { width: w, height: h } = events[i]!.files![0]!
      const box = el.getBoundingClientRect()
      return Math.abs(box.width / box.height / (w && h ? w / h : 4 / 3) - 1) > 0.02
    })
    expect(wrong.map((el) => `${el.clientWidth}x${el.clientHeight}`)).toEqual([])

    release()
    for (const img of images) {
      img.scrollIntoView({ block: 'center' })
      await loaded(img)
    }
    await settle()

    expect(images).toHaveLength(20)
    expect(places()).toEqual(before)
    const heights = [...body.querySelectorAll<HTMLElement>('.photo')].map((el) => el.getBoundingClientRect().height)
    expect(Math.max(...heights)).toBeLessThanOrEqual(360)
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44)
    expectNoSidewaysScroll(body, width)
  })

  test('does not scroll sideways with very long names, tiles, lines, players and a file that is gone', async () => {
    const tiles: MessageFile[] = []
    for (let i = 0; i < 20; i++) tiles.push(await photo(1, i, 400, 300, true, LONG_NAME))
    const events = [
      message(1, tiles, `${'Sehrlangeswortohneleerzeichen'.repeat(8)}\nZweite Zeile`),
      message(2, [{ name: LONG_NAME.replace('.jpg', '.pdf'), type: 'application/pdf', view: 'download', size: 20_000_000 }]),
      message(3, [
        { name: LONG_NAME, type: 'video/mp4', view: 'video' },
        { name: LONG_NAME, type: 'image/jpeg', view: 'image' },
      ]),
      message(4, [{ name: LONG_NAME, type: 'audio/mpeg', view: 'audio', size: 300_000 }]),
      message(5, [{ name: LONG_NAME, type: 'video/mp4', view: 'video', size: 4_200_000 }]),
      // its address answers 404
      message(6, [{ name: LONG_NAME, type: 'image/jpeg', view: 'image', width: 90, height: 90 }]),
    ]
    const body = await mount(width, events)
    body.scrollTop = body.scrollHeight
    await until(() => body.textContent!.includes('Diese Datei ist nicht mehr verfügbar.'), 'the sentence for the gone file')
    await settle()

    expect(body.querySelectorAll('.tile')).toHaveLength(6)
    expectNoSidewaysScroll(body, width)
    const line = body.querySelector<HTMLElement>('a.line')!
    expect(line.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    const tile = body.querySelector<HTMLElement>('.tile')!.getBoundingClientRect()
    expect(Math.abs(tile.width - tile.height)).toBeLessThan(1)
    expect(violations).toEqual([])
  })

  test('opens, moves, closes and downloads with the keyboard alone', async () => {
    const files = [await photo(1, 0, 640, 480), await photo(1, 1, 480, 640), await photo(1, 2, 640, 640)]
    served.set(path(1, 3), { bytes: new Uint8Array([37, 80, 68, 70]), type: 'application/pdf', name: 'satzung.pdf' })
    files.push({ name: 'satzung.pdf', type: 'application/pdf', view: 'download', size: 4 })
    const body = await mount(width, [message(1, files)])
    const downloads: string[] = []
    const record = (event: Event) => {
      const link = (event.target as Element).closest('a')
      // the click made after the check is the one that would download
      if (!link || event.defaultPrevented) return
      downloads.push(new URL(link.href).pathname)
      event.preventDefault()
    }
    document.addEventListener('click', record)

    const firstTile = () => body.querySelector('.tile button')
    await tabTo((el) => el === firstTile())
    await userEvent.keyboard('{Enter}')
    await settle()
    expect(shownPosition()).toBe('1 von 3')
    await userEvent.keyboard('{ArrowRight}')
    await userEvent.keyboard('{ArrowRight}')
    expect(shownPosition()).toBe('3 von 3')
    await tabTo(labelled('Zurück'))
    await userEvent.keyboard('{Enter}')
    expect(shownPosition()).toBe('2 von 3')
    await tabTo(labelled('Schließen'))
    await userEvent.keyboard('{Enter}')
    await settle()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(firstTile())

    await userEvent.keyboard(' ')
    await settle()
    await userEvent.keyboard('{Escape}')
    await settle()
    expect(dialog()).toBeNull()

    await tabTo((el) => el.matches('a.line'))
    await userEvent.keyboard('{Enter}')
    await until(() => downloads.length > 0, 'the download')
    document.removeEventListener('click', record)
    expect(downloads).toEqual([path(1, 3)])
    expect(asked).toContain(path(1, 3))
  })

  test('keeps the keyboard in the large view after a click on the picture', async () => {
    const body = await mount(width, [message(1, [await photo(1, 0, 640, 480), await photo(1, 1, 480, 640)])])
    await userEvent.click(body.querySelector('.tile button')!)
    await settle()
    const picture = dialog()!.querySelector('img')!
    await loaded(picture)

    await userEvent.click(picture)
    await userEvent.tab({ shift: true })

    expect(dialog()!.contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Escape}')
    await settle()
    expect(dialog()).toBeNull()
  })

  test('keeps the keyboard in the large view after moving from the download to a file that is gone', async () => {
    // the second address answers 404
    const files = [await photo(1, 0, 640, 480), { name: 'weg.jpg', type: 'image/jpeg', view: 'image' as const }]
    const body = await mount(width, [message(1, files)])
    await until(() => body.textContent!.includes('Diese Datei ist nicht mehr verfügbar.'), 'the sentence for the gone file')
    await tabTo((el) => el === body.querySelector('.tile button'))
    await userEvent.keyboard('{Enter}')
    await settle()
    await tabTo(labelled('Herunterladen'))
    await userEvent.keyboard('{ArrowRight}')
    await settle()
    expect(shownPosition()).toBe('2 von 2')
    // the dialog itself has the focus now: no ring is drawn around the whole view
    expect(document.activeElement).toBe(dialog())
    expect(getComputedStyle(dialog()!).outlineStyle).toBe('none')

    await userEvent.tab({ shift: true })

    expect(dialog()!.contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Escape}')
    await settle()
    expect(dialog()).toBeNull()
  })

  test('keeps the keyboard in the large view when the shown file turns out to be gone', async () => {
    const body = await mount(width, [message(1, [await photo(1, 0, 640, 480), await photo(1, 1, 480, 640)])])
    await tabTo((el) => el === body.querySelector('.tile button'))
    await userEvent.keyboard('{Enter}')
    await settle()
    await loaded(dialog()!.querySelector('img')!)
    served.delete(path(1, 0))
    await tabTo(labelled('Herunterladen'))
    await userEvent.keyboard('{Enter}')
    await until(() => dialog()!.querySelector('.notice')?.textContent?.trim() === 'Diese Datei ist nicht mehr verfügbar.', 'the sentence')
    await settle()

    await userEvent.tab()

    expect(dialog()!.contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Escape}')
    await settle()
    expect(dialog()).toBeNull()
    // the tile it was opened from is replaced by now, so the file of that tile has the focus
    expect(document.activeElement).toBe(body.querySelector('.files [data-box="0"] [data-file]'))
  })

  test('keeps the keyboard in the large view after a click on the sentence for a gone file', async () => {
    // the only other address answers 404
    const files = [await photo(1, 0, 640, 480), { name: 'weg.jpg', type: 'image/jpeg', view: 'image' as const }]
    const body = await mount(width, [message(1, files)])
    await userEvent.click(body.querySelector('.tile button')!)
    await settle()
    await userEvent.keyboard('{ArrowRight}')
    await settle()
    await userEvent.click(dialog()!.querySelector('.notice p')!)

    await userEvent.tab()

    expect(dialog()!.contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Escape}')
    await settle()
    expect(dialog()).toBeNull()
  })

  test('keeps the room of a picture that is gone or cannot be read, with the sentence inside it', async () => {
    const shapes = [[90, 90], [2000, 500], [2000, 100]] as const
    const events: MatrixMessage[] = []
    for (const [w, h] of shapes) {
      // one address answers 404, the other with bytes that are no picture
      for (const unreadable of [false, true]) {
        const n = events.length + 1
        const name = `bild${n}.jpg`
        if (unreadable) served.set(path(n, 0), { bytes: new Uint8Array([1, 2, 3, 4]), type: 'image/jpeg', name })
        events.push(message(n, [{ name, type: 'image/jpeg', view: 'image', width: w, height: h }]))
      }
    }
    let release!: () => void
    gate = new Promise<void>((r) => (release = r))
    const body = await mount(width, events)
    const rows = [...body.querySelectorAll<HTMLElement>('.msg')]
    const heights = () => rows.map((row) => Math.round(row.getBoundingClientRect().height))
    const before = heights()

    release()
    for (const row of rows) {
      row.scrollIntoView({ block: 'center' })
      await until(() => /nicht mehr verfügbar|konnte nicht geladen/.test(row.textContent!), 'the sentence')
    }
    await settle()

    expect(rows.map((row) => row.querySelectorAll('.retry').length)).toEqual([0, 1, 0, 1, 0, 1])
    expect.soft(heights()).toEqual(before)
    const outside = rows.flatMap((row, i) => {
      const held = row.querySelector('.photo')!.getBoundingClientRect()
      const note = row.querySelector<HTMLElement>('.notice')!
      return [note, ...note.children].filter((el) => {
        const box = el.getBoundingClientRect()
        return box.top < held.top - 1 || box.bottom > held.bottom + 1 || el.scrollHeight > el.clientHeight + 1
      }).map((el) => `${i}: ${el.tagName}`)
    })
    expect.soft(outside).toEqual([])
    // beside each other, the button stays with its sentence however wide the space is
    const apart = rows.flatMap((row) => {
      // the words themselves, not the paragraph, which can be wider than they are
      const words = document.createRange()
      words.selectNodeContents(row.querySelector('.notice p')!)
      const said = words.getBoundingClientRect()
      const button = row.querySelector('.retry')?.getBoundingClientRect()
      return button && button.top < said.bottom ? [Math.round(button.left - said.right)] : []
    })
    expect.soft(apart.length).toBeGreaterThan(0)
    expect.soft(Math.max(...apart)).toBeLessThanOrEqual(44)
    expectNoSidewaysScroll(body, width)
  })
})

// The focus goes back to the picture as its view closes, and is still there when the person has scrolled on.
describe('a picture deleted elsewhere after its view was closed', () => {
  test('leaves the place that is read where it is, and its row keeps the focus', async () => {
    const texts = Array.from({ length: 40 }, (_, i) => message(i + 1, [], `Beitrag ${i + 1}`))
    const body = await mount(375, [...texts, message(41, [await photo(41, 0, 800, 600)])])
    const row = body.querySelector<HTMLElement>(`[data-event="${eventId(41)}"]`)!
    await userEvent.click(row.querySelector('button.photo')!)
    await until(() => dialog() !== null, 'the large view')
    await userEvent.keyboard('{Escape}')
    await until(() => dialog() === null && row.contains(document.activeElement), 'the focus back at the picture')
    body.scrollTop = 200
    await settle()

    FakeEventSource.instances.at(-1)!.onmessage!({
      data: JSON.stringify({ nextBatch: 's2', rooms: [{ roomId: ROOM.roomId, events: [], unreadCount: 0, redactions: [eventId(41)] }] }),
    } as MessageEvent)
    await settle()

    expect(body.scrollTop).toBe(200)
    expect(document.activeElement).toBe(row)
  })
})

describe.each([[375, 667], [568, 256]] as const)('the large view at %i x %i', (width, height) => {
  test('keeps the picture, the name and every button inside the window', async () => {
    const files = [await photo(1, 0, 1600, 1200, true, LONG_NAME), await photo(1, 1, 1200, 1600, true, LONG_NAME)]
    const body = await mount(width, [message(1, files)], height)
    body.querySelector<HTMLButtonElement>('.tile button')!.click()
    await settle()
    const view = dialog()!
    const img = view.querySelector<HTMLImageElement>('img')!
    await loaded(img)

    const box = view.getBoundingClientRect()
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(width)
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.bottom).toBeLessThanOrEqual(height)
    expect(view.scrollHeight).toBeLessThanOrEqual(view.clientHeight)
    expect(view.scrollWidth).toBeLessThanOrEqual(view.clientWidth)
    const picture = img.getBoundingClientRect()
    expect(picture.height).toBeGreaterThanOrEqual(80)
    expect(picture.bottom).toBeLessThanOrEqual(box.bottom)
    const controls = [...view.querySelectorAll<HTMLElement>('button, a')]
    expect(controls).toHaveLength(4)
    for (const control of controls) {
      const rect = control.getBoundingClientRect()
      expect(rect.height).toBeGreaterThanOrEqual(44)
      expect(rect.width).toBeGreaterThanOrEqual(44)
      expect(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button, a')).toBe(control)
    }
    // the buttons stay where they are from one file to the next
    const next = view.querySelector<HTMLElement>('[aria-label="Weiter"]')!
    const place = next.getBoundingClientRect()
    next.click()
    await settle()
    expect([next.getBoundingClientRect().x, next.getBoundingClientRect().y]).toEqual([place.x, place.y])
  })
})

describe('a large group of pictures at 320 px', () => {
  // The fourth tile also carries the number of the further ones, which opens the view.
  test('keeps its size when the fourth tile cannot be shown', async () => {
    const files: MessageFile[] = []
    for (let i = 0; i < 6; i++) files.push(await photo(1, i, 400, 300))
    served.set(path(1, 3), { bytes: new Uint8Array([1, 2, 3, 4]), type: 'image/jpeg', name: 'foto1-3.jpg' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let release!: () => void
    gate = new Promise<void>((r) => (release = r))
    const body = await mount(320, [message(1, files)])
    const tiles = () => [...body.querySelectorAll<HTMLElement>('.tile')].map((el) => el.getBoundingClientRect())
    const before = tiles().map((box) => Math.round(box.height))

    release()
    await until(() => body.textContent!.includes('Die Datei konnte nicht geladen werden.'), 'the sentence of the fourth tile')
    await settle()

    expect(tiles().map((box) => Math.round(box.height))).toEqual(before)
    const fourth = body.querySelectorAll<HTMLElement>('.tile')[3]!
    const edge = fourth.getBoundingClientRect()
    const outside = [...fourth.querySelectorAll<HTMLElement>('*')].filter((el) => {
      const box = el.getBoundingClientRect()
      return box.height > 0 && (box.bottom > edge.bottom + 0.5 || box.top < edge.top - 0.5)
    })
    expect(outside.map((el) => el.className || el.tagName)).toEqual([])
    // the picture is tried again in the large view, which the number opens
    fourth.querySelector<HTMLButtonElement>('button')!.click()
    await until(() => dialog()?.textContent?.includes('Erneut versuchen') === true, '"try again" in the large view')
    expect(shownPosition()).toBe('4 von 6')
  })
})

describe.each([320, 375, 1024])('a video that cannot be played at %i px', (width) => {
  // A portrait video has a narrow box; the longest name a message can give a file wraps to many lines in it.
  test.each([
    ['upright', 1080, 1920],
    ['very upright', 1080, 2640],
    ['lying', 1920, 1080],
  ])('keeps the sentence and the download inside its box (%s)', async (_, w, h) => {
    const name = `${'W'.repeat(196)}.mp4`
    served.set(path(1, 0), { bytes: new Uint8Array([1, 2, 3, 4]), type: 'video/mp4', name })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const body = await mount(width, [message(1, [{ name, type: 'video/mp4', view: 'video', width: w, height: h, size: 4_200_000 }])])
    const box = body.querySelector<HTMLElement>('.video')!
    const height = box.getBoundingClientRect().height

    void body.querySelector('video')!.play().catch(() => {})
    await until(() => body.querySelector('.video a.line') !== null, 'the download line')
    await settle()

    const edge = box.getBoundingClientRect()
    const outside = [...box.querySelectorAll<HTMLElement>('.notice, .notice *')].filter((el) => {
      const r = el.getBoundingClientRect()
      return r.height > 0 && (r.bottom > edge.bottom + 0.5 || r.top < edge.top - 0.5)
    })
    expect(outside.map((el) => `${el.getAttribute('class') ?? el.tagName} by ${Math.round(el.getBoundingClientRect().bottom - edge.bottom)}`)).toEqual([])
    expect(edge.height).toBe(height)
    const line = box.querySelector<HTMLElement>('a.line')!
    expect(line.textContent).toContain(name)
    expect(line.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
  })
})

