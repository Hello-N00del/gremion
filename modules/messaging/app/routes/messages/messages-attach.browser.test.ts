/**
 * Sending files from /messages, in real Chromium (Vitest browser mode, the harness of
 * messages-poll-create.browser.test.ts): a photo is drawn again with the real decoder and canvas, its preview is
 * shown under the content security policy of the app's pages, the dialog with twenty files scrolls on a phone
 * held either way, a double click on a menu entry leaves its dialog open, and everything works with the
 * keyboard alone. The two routes are stand-ins.
 */
import '$lib/../app.css'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { cdp, page as vpage, userEvent } from 'vitest/browser'
import { readable } from 'svelte/store'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
import { FakeXhr, fakeFiles, refused } from '$lib/components/messaging/fixtures/upload-fakes'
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
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  addEventListener() {}
  close() {}
}

import Page from './+page.svelte'

const ROOM = { roomId: '!vorstand:matrix.test', name: 'Vorstand', unreadCount: 0, lastMessageTs: 0, archived: false }
const LONG_NAME = `${'Protokollentwurfsanlagensammlungsuebersicht'.repeat(3)}.jpg`

// ── The policy of the app's pages for pictures ──
function directive(name: string): string {
  const list = new RegExp(`'${name}': \\[([^\\]]*)\\]`).exec(appConfig)![1]!
  return [...list.matchAll(/'([^']+)'/g)].map(([, source]) => (source!.endsWith(':') ? source : `'${source}'`)).join(' ')
}
const violations: string[] = []
const onViolation = (event: SecurityPolicyViolationEvent) => violations.push(`${event.effectiveDirective} ${event.blockedURI}`)

beforeAll(() => {
  document.addEventListener('securitypolicyviolation', onViolation)
  // A policy of the page cannot be taken back: the whole file runs under it.
  const meta = document.createElement('meta')
  meta.httpEquiv = 'Content-Security-Policy'
  meta.content = `img-src ${directive('img-src')}`
  document.head.appendChild(meta)
})
afterAll(() => document.removeEventListener('securitypolicyviolation', onViolation))

// ── Pictures ──
const RED = '#c81e1e'
/** A real JPEG, red in its upper left quarter and green else. */
async function jpeg(width: number, height: number): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = new OffscreenCanvas(width, height)
  const paint = canvas.getContext('2d')!
  paint.fillStyle = '#2f7d4a'
  paint.fillRect(0, 0, width, height)
  paint.fillStyle = RED
  paint.fillRect(0, 0, width / 2, height / 2)
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer())
}

const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff]
const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)]
const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0))
const entry = (tag: number, type: number, count: number, value: number[]) => [...u16(tag), ...u16(type), ...u32(count), ...value]
/** 51 degrees, 49.19 minutes: the latitude the camera data below holds. */
const LATITUDE = [...u32(51), ...u32(1), ...u32(4919), ...u32(100), ...u32(0), ...u32(1)]

/** The JPEG with camera data after its start: turned a quarter to the right, and a place. */
function withCameraData(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const tiff = [
    ...text('II'), ...u16(42), ...u32(8),
    // The first directory, at 8: orientation 6 and the pointer to the place.
    ...u16(2), ...entry(0x0112, 3, 1, [...u16(6), ...u16(0)]), ...entry(0x8825, 4, 1, u32(38)), ...u32(0),
    // The place, at 38: north, and the latitude at 68.
    ...u16(2), ...entry(1, 2, 2, [...text('N'), 0, 0, 0]), ...entry(2, 5, 3, u32(68)), ...u32(0),
    ...LATITUDE,
  ]
  const data = [...text('Exif'), 0, 0, ...tiff]
  const segment = [0xff, 0xe1, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data]
  return new Uint8Array([...bytes.subarray(0, 2), ...segment, ...bytes.subarray(2)])
}

const holds = (bytes: Uint8Array, part: number[]) =>
  bytes.some((_, at) => part.every((byte, i) => bytes[at + i] === byte))

// ── The page ──
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) await nextFrame()
}
const rect = (el: Element) => el.getBoundingClientRect()

let server = fakeFiles()
/** Every click on a hidden file input, and whether the browser still counted it as the person's own. */
let pickers: { input: HTMLInputElement; inGesture: boolean }[] = []

// What the app shell puts around the page: the top bar above it and the padding of the main area.
const TOPBAR = 52
const MAIN_PADDING = 16

async function mount(width: number, height: number) {
  await vpage.viewport(width, height)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  const real = window.fetch.bind(window)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init && (url.endsWith('/files') || url.endsWith('/media'))) return server.fetch(url, init)
      if (init?.method === 'POST' && url.endsWith('/polls')) return refused(503, 'chat_unavailable')
      if (url === '/api/messages/rooms') return { ok: true, json: async () => ({ success: true, data: [ROOM] }) }
      if (url.startsWith('/api/')) return { ok: true, json: async () => ({ success: true, data: { messages: [] } }) }
      return real(url, init)
    }),
  )
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.cssText = `box-sizing: border-box; display: flex; flex-direction: column; margin-top: ${TOPBAR}px; height: ${height - TOPBAR}px; padding: ${MAIN_PADDING}px;`
  document.body.appendChild(host)
  render(Page, { target: host })
  let row: HTMLElement | null = null
  for (let i = 0; i < 80 && !row; i++) {
    await nextFrame()
    row = host.querySelector<HTMLElement>('.chat-input')
    const open = [...host.querySelectorAll<HTMLElement>('.room-list button')].find((b) => b.textContent?.includes(ROOM.name))
    if (!row && open && width < 768) open.click()
  }
  if (!row) throw new Error('the message row never rendered')
  await settle()
  const paperclip = row.querySelector<HTMLButtonElement>('button[aria-label="Anhang hinzufügen"]')!
  return { host, row, paperclip }
}

const menu = () => document.querySelector<HTMLElement>('[role="menu"]')
const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === name)!
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const inDialog = () => !!dialog()?.contains(document.activeElement)
const button = (name: string) =>
  [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name)!

/** Tabs forward until this has the focus. */
async function tabTo(element: Element) {
  for (let i = 0; i < 90; i++) {
    await userEvent.tab()
    if (document.activeElement === element) return
  }
  throw new Error('not reached with the Tab key')
}

/** What the file picker of the device would hand over. */
async function hand(files: File[]) {
  const data = new DataTransfer()
  for (const file of files) data.items.add(file)
  const { input } = pickers.at(-1)!
  input.files = data.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await settle(12)
}

async function choose(paperclip: HTMLElement, files: File[], name = 'Foto oder Video') {
  await userEvent.click(paperclip)
  await settle()
  await userEvent.click(menuItem(name))
  await settle()
  await hand(files)
}

async function answerUploads() {
  for (let i = 0; i < 200 && FakeXhr.open().length === 0; i++) await nextFrame()
  while (FakeXhr.open().length) {
    FakeXhr.open()[0]!.ok()
    for (let i = 0; i < 100 && FakeXhr.open().length === 0 && server.posts.length === 0; i++) await nextFrame()
  }
  await settle(12)
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  server = fakeFiles()
  FakeXhr.all = []
  pickers = []
  violations.length = 0
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    if (this.type === 'file') pickers.push({ input: this, inGesture: navigator.userActivation.isActive })
  })
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  roomStore.set({})
  selectedRoomId.set(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  syncStatus.set('connecting')
  document.documentElement.lang = ''
})

describe('a photo with a place, turned by its camera data', () => {
  test('is shown in the dialog under the picture policy, and goes out upright, small and without camera data', async () => {
    const chosen = withCameraData(await jpeg(3600, 2400))
    // The fixture really holds what must be gone afterwards.
    expect([holds(chosen, text('Exif')), holds(chosen, LATITUDE)]).toEqual([true, true])
    const { paperclip } = await mount(375, 667)

    await choose(paperclip, [new File([chosen], 'urlaub.jpg', { type: 'image/jpeg' })])

    const preview = dialog()!.querySelector('img')!
    await preview.decode()
    expect(preview.src.startsWith('blob:')).toBe(true)
    expect(preview.naturalWidth).toBeGreaterThan(0)
    expect(rect(preview).width).toBeGreaterThan(0)
    expect(violations).toEqual([])

    await userEvent.click(button('Senden'))
    await answerUploads()

    const form = FakeXhr.all[0]!.form
    const sent = form.get('file') as File
    const bytes = new Uint8Array(await sent.arrayBuffer())
    expect([sent.name, sent.type]).toEqual(['urlaub.jpg', 'image/jpeg'])
    expect([holds(bytes, text('Exif')), holds(bytes, LATITUDE)]).toEqual([false, false])
    // 3600 x 2400 turned a quarter is 2400 x 3600, and its longer side becomes 2560.
    const picture = await createImageBitmap(sent)
    expect([picture.width, picture.height]).toEqual([1707, 2560])
    expect([form.get('width'), form.get('height')]).toEqual(['1707', '2560'])
    const canvas = new OffscreenCanvas(picture.width, picture.height)
    const paint = canvas.getContext('2d')!
    paint.drawImage(picture, 0, 0)
    // What was at the upper left is at the upper right now.
    const [red, green] = paint.getImageData(picture.width - 100, 100, 1, 1).data
    expect([red! > 150, green! < 90]).toEqual([true, true])
  })

  test('a PNG goes out as WebP', async () => {
    const canvas = new OffscreenCanvas(400, 300)
    canvas.getContext('2d')!.fillRect(0, 0, 100, 100)
    const png = await canvas.convertToBlob({ type: 'image/png' })
    const { paperclip } = await mount(1280, 800)

    await choose(paperclip, [new File([png], 'plan.png', { type: 'image/png' })])
    await userEvent.click(button('Senden'))
    await answerUploads()

    const sent = FakeXhr.all[0]!.form.get('file') as File
    expect([sent.name, sent.type]).toEqual(['plan.webp', 'image/webp'])
  })
})

describe.each([
  [375, 667],
  [568, 256],
])('twenty photos at %i x %i px', (width, height) => {
  async function twenty() {
    const bytes = await jpeg(64, 48)
    const files = Array.from({ length: 20 }, (_, i) => new File([bytes], i === 1 ? LONG_NAME : `foto-${i + 1}.jpg`, { type: 'image/jpeg' }))
    const page = await mount(width, height)
    await choose(page.paperclip, files)
    return page
  }
  /** The dialog lies inside the window and nothing scrolls sideways. */
  function fits() {
    const box = rect(dialog()!)
    const inside = box.top >= 0 && box.left >= 0 && box.right <= width && box.bottom <= height
    const sideways = dialog()!.scrollWidth > dialog()!.clientWidth || document.documentElement.scrollWidth > width
    return inside && !sideways
  }
  /** Scrolled to, the button is at least 44 px each way and a click at its middle meets it. */
  function reachable(one: HTMLElement) {
    one.scrollIntoView({ block: 'nearest' })
    const at = rect(one)
    const met = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)?.closest('button') === one
    return met && at.height >= 44 && at.width >= 44
  }

  test('fit, scroll inside the dialog, and every button can be reached', async () => {
    await twenty()

    expect(dialog()!.querySelectorAll('li')).toHaveLength(20)
    expect(fits()).toBe(true)
    expect(dialog()!.scrollHeight).toBeGreaterThan(dialog()!.clientHeight)
    expect([reachable(button('Senden')), reachable(button('Abbrechen'))]).toEqual([true, true])
    const removes = [...dialog()!.querySelectorAll<HTMLElement>('[data-remove]')]
    expect(removes.map(reachable)).toEqual(Array.from({ length: 20 }, () => true))
    await userEvent.click(button('Abbrechen'))
    await settle()
    // the question and both answers are shown at once, without scrolling by hand
    for (const name of ['Verwerfen', 'Weiter bearbeiten']) {
      const box = rect(button(name))
      expect(box.top, name).toBeGreaterThanOrEqual(rect(dialog()!).top)
      expect(box.bottom, name).toBeLessThanOrEqual(rect(dialog()!).bottom)
    }
    expect([reachable(button('Verwerfen')), reachable(button('Weiter bearbeiten')), fits()]).toEqual([true, true, true])
  })

  test('show the sentence of a refused send without being scrolled by hand', async () => {
    server.replies = [refused(403, 'forbidden')]
    await twenty()
    dialog()!.scrollTop = 0

    button('Senden').click()
    await answerUploads()

    const line = dialog()!.querySelector('[role="alert"]')!
    expect(line.textContent).toContain('nicht erlaubt')
    const box = rect(line)
    expect(box.top).toBeGreaterThanOrEqual(rect(dialog()!).top)
    expect(box.bottom).toBeLessThanOrEqual(rect(dialog()!).bottom)
  })
})

describe.each([
  [375, 667],
  [1280, 800],
])('with the keyboard alone at %i x %i px', (width, height) => {
  test('opens the picker inside the key press, sends, and returns to the paperclip', async () => {
    const file = new File([await jpeg(64, 48)], 'foto.jpg', { type: 'image/jpeg' })
    const { paperclip, row } = await mount(width, height)
    await tabTo(paperclip)

    await userEvent.keyboard('{Enter}')
    await settle()
    expect(document.activeElement).toBe(menuItem('Foto oder Video'))
    await userEvent.keyboard('{Enter}')
    await settle(12)
    expect(pickers.map((p) => p.inGesture)).toEqual([true])
    expect([menu(), document.activeElement]).toEqual([null, paperclip])

    await hand([file])
    expect(document.activeElement).toBe(dialog()!.querySelector('textarea'))
    await userEvent.keyboard('Vom Fest')
    await tabTo(button('Senden'))
    await userEvent.keyboard('{Enter}')
    await answerUploads()

    expect(JSON.parse(server.posts[0]!.body)).toMatchObject({ text: 'Vom Fest' })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(paperclip)
    expect(row.querySelector('input')!.value).toBe('')
    expect([document.body.style.overflow, document.body.style.pointerEvents]).toEqual(['', ''])
  })

  test('picks a file, is asked before discarding, stays and discards', async () => {
    const { paperclip } = await mount(width, height)
    await tabTo(paperclip)
    await userEvent.keyboard('{Enter}')
    await settle()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    await settle(12)
    await hand([new File(['%PDF-1.7'], 'antrag.pdf', { type: 'application/pdf' })])
    expect(dialog()!.textContent).toContain('Sie können den Aufnahmeort enthalten.')

    await userEvent.keyboard('{Escape}')
    await settle()
    expect(document.activeElement).toBe(button('Weiter bearbeiten'))
    await userEvent.keyboard('{Enter}')
    await settle()
    expect(inDialog()).toBe(true)

    await userEvent.keyboard('{Escape}')
    await settle()
    await tabTo(button('Verwerfen'))
    await userEvent.keyboard('{Enter}')
    await settle(20)

    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(paperclip)
  })
})

/** A click of the mouse at a point of the test frame, as click number `count` of a row. */
async function mouseClick(x: number, y: number, count: number) {
  const frame = window.frameElement as HTMLElement
  const outer = frame.getBoundingClientRect()
  const scale = outer.width / frame.offsetWidth
  for (const type of ['mousePressed', 'mouseReleased'] as const) {
    await cdp().send('Input.dispatchMouseEvent', { type, x: outer.left + x * scale, y: outer.top + y * scale, button: 'left', clickCount: count })
  }
}

// The question takes the place of the buttons, so a second click in the same place comes before it was read. A
// browser counts it as the second of a row, or, when it comes later, as a click of its own.
describe.each([
  [375, 667],
  [1280, 800],
])('twice on Abbrechen at %i x %i px', (width, height) => {
  test.each([2, 1])('discards nothing when the second click has the count %i', async (count) => {
    const { paperclip } = await mount(width, height)
    await choose(paperclip, [new File([await jpeg(64, 48)], 'foto.jpg', { type: 'image/jpeg' })])
    const at = rect(button('Abbrechen'))
    const [x, y] = [at.left + at.width / 2, at.top + at.height / 2]

    await mouseClick(x, y, 1)
    await settle()
    expect(dialog()!.textContent).toContain('verwerfen?')
    await mouseClick(x, y, count)
    await settle(20)

    expect(dialog()?.querySelectorAll('li')).toHaveLength(1)
  })
})

// The second click of a double click comes when the menu has gone and the dialog is there.
test('a double click on the menu entry leaves the dialog of a poll open', async () => {
  const { paperclip } = await mount(1280, 800)
  await userEvent.click(paperclip)
  await settle()
  const at = rect(menuItem('Umfrage'))
  const [x, y] = [at.left + at.width / 2, at.top + at.height / 2]
  await mouseClick(x, y, 1)
  await settle(20)
  const backdrop = document.querySelector('button[aria-label="Dialog schließen"]')!
  const clicks: [boolean, number][] = []
  document.addEventListener('click', (e) => clicks.push([e.target === backdrop, e.detail]), { capture: true, once: true })

  await mouseClick(x, y, 2)
  await settle(20)

  expect(clicks).toEqual([[true, 2]])
  expect(dialog()).not.toBeNull()
})

test('the sentence of a poll that could not be created is shown on a low screen', async () => {
  const { paperclip } = await mount(568, 256)
  await userEvent.click(paperclip)
  await settle()
  await userEvent.click(menuItem('Umfrage'))
  await settle(20)
  await userEvent.fill(dialog()!.querySelector('input')!, 'Wann?')
  await userEvent.fill(dialog()!.querySelector('textarea')!, 'Montag\nDienstag')

  dialog()!.querySelector('form')!.requestSubmit()
  await settle(12)

  const box = rect(dialog()!.querySelector('[role="alert"]')!)
  expect(box.top).toBeGreaterThanOrEqual(rect(dialog()!).top)
  expect(box.bottom).toBeLessThanOrEqual(rect(dialog()!).bottom)
})
