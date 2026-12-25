// The dialog that shows the chosen files and sends them: what it lists, what it says for each outcome, what can
// be changed when, and how it is closed. The uploads and the send are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte'
import { tick } from 'svelte'
import AttachDialog from './AttachDialog.svelte'
import { MAX_FILE_BYTES } from './attachment-rules'
import { prepareMedia } from './shrink-photo'
import { FakeXhr, fakeFiles, refused } from './fixtures/upload-fakes'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('./shrink-photo', () => ({ prepareMedia: vi.fn() }))

const ROOM = '!vorstand:matrix.test'
const UNCHANGED = 'Videos, GIFs und Dateien werden unverändert gesendet. Sie können den Aufnahmeort enthalten.'
const UNKNOWN = 'Es ist nicht sicher, ob die Nachricht gesendet wurde.'

const prepare = vi.mocked(prepareMedia)
let server = fakeFiles()
let revoked: string[] = []
const scrolled: Element[] = []

async function flush() {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0))
    await tick()
  }
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  FakeXhr.all = []
  server = fakeFiles()
  revoked = []
  scrolled.length = 0
  let urls = 0
  Object.assign(URL, { createObjectURL: () => `blob:${++urls}`, revokeObjectURL: (url: string) => revoked.push(url) })
  HTMLElement.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this)
  }
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  vi.stubGlobal('fetch', vi.fn(server.fetch))
  prepare.mockReset()
  prepare.mockImplementation(async (file) => ({ file, width: 800, height: 600 }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (URL as { createObjectURL?: unknown }).createObjectURL
  delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  document.documentElement.lang = ''
})

const file = (name: string, type = 'image/jpeg', size = 1_400_000) => {
  const out = new File(['abc'], name, { type })
  Object.defineProperty(out, 'size', { value: size })
  return out
}
const photos = (count: number) => Array.from({ length: count }, (_, i) => file(`p${i + 1}.jpg`))

async function open(files: File[] = photos(1), { kind = 'media' as 'media' | 'file', text = '' } = {}) {
  const onClose = vi.fn()
  const view = render(AttachDialog, { props: { roomId: ROOM, kind, files, text, onClose } })
  await flush()
  return { ...view, onClose }
}

const dialog = () => screen.getByRole('dialog')
const rows = () => within(dialog()).queryAllByRole('listitem')
const names = () => rows().map((row) => row.querySelector('.name')!.textContent)
const button = (name: RegExp | string) => within(dialog()).queryByRole('button', { name })
const send = () => button(/^(Senden|Send)$/)!
const cancel = () => button(/^(Abbrechen|Cancel)$/)!
const tryAgain = () => button(/^(Erneut versuchen|Try again)$/)
const close = () => button(/^(Schließen|Close)$/)
const textField = () => within(dialog()).getByRole('textbox') as HTMLTextAreaElement
const backdrop = () => screen.getByRole('button', { name: /^(Dialog schließen|Close dialog)$/ })
const question = () => screen.queryByText(/^(Die Auswahl verwerfen\?|Discard what you chose\?)$/)
const off = (element: Element) => element.getAttribute('aria-disabled') === 'true'
const press = async (element: Element) => {
  await fireEvent.click(element)
  await flush()
}
const escape = async () => {
  await fireEvent.keyDown(dialog(), { key: 'Escape' })
  await flush()
}
/** Answers every upload until none is left. */
async function finishUploads() {
  await flush()
  while (FakeXhr.open().length) {
    FakeXhr.open()[0]!.ok()
    await flush()
  }
}
async function pressSend() {
  await press(send())
  await finishUploads()
}
const sentBody = () => JSON.parse(server.posts.at(-1)!.body) as { receipts: string[]; text: string; asFile: boolean }

describe('the chosen files', () => {
  it('lists one photo with its picture, name and size, the text of the message row and two buttons', async () => {
    await open([file('Sommerfest.jpg')], { text: 'Vom Fest' })

    expect(screen.getByRole('dialog', { name: 'Fotos und Videos senden' })).toBeInTheDocument()
    expect(names()).toEqual(['Sommerfest.jpg'])
    expect(rows()[0]!.textContent).toContain('1,4 MB')
    expect(rows()[0]!.querySelector('img')!.getAttribute('src')).toBe('blob:1')
    expect([textField().value, textField().getAttribute('maxlength')]).toEqual(['Vom Fest', '2000'])
    expect([off(send()), off(cancel())]).toEqual([false, false])
    expect(FakeXhr.all).toHaveLength(0)
  })

  it('speaks English on an English page', async () => {
    document.documentElement.lang = 'en'
    await open([file('clip.mp4', 'video/mp4')])

    expect(screen.getByRole('dialog', { name: 'Send photos and videos' })).toBeInTheDocument()
    expect(dialog().textContent).toContain('Videos, GIFs and files are sent unchanged. They can contain the place where they were taken.')
    expect(rows()[0]!.textContent).toContain('1.4 MB')
    expect(send().textContent?.trim()).toBe('Send')
  })

  it('shows an icon for a video and no picture', async () => {
    await open([file('clip.mp4', 'video/mp4')])

    expect(rows()[0]!.querySelector('img')).toBeNull()
    expect(rows()[0]!.querySelector('svg')).not.toBeNull()
  })

  it('shows an icon for a picture chosen as a file', async () => {
    await open([file('scan.jpg')], { kind: 'file' })

    expect(screen.getByRole('dialog', { name: 'Datei senden' })).toBeInTheDocument()
    expect(rows()[0]!.querySelector('img')).toBeNull()
    expect(button('Weitere hinzufügen')).toBeNull()
  })

  it('shows an icon where the browser cannot show the picture', async () => {
    await open([file('IMG_1.HEIC', 'image/heic')])

    await fireEvent.error(rows()[0]!.querySelector('img')!)

    expect(rows()[0]!.querySelector('img')).toBeNull()
    expect(rows()[0]!.querySelector('svg')).not.toBeNull()
  })

  it('lists twenty photos, without a way to add more', async () => {
    await open(photos(20))

    expect(rows()).toHaveLength(20)
    expect(button('Weitere hinzufügen')).toBeNull()
    expect(dialog().textContent).not.toContain('Die ersten 20')
  })

  it('takes the first 20 of 21 and says so', async () => {
    await open(photos(21))

    expect(names()).toEqual(photos(20).map((f) => f.name))
    expect(within(dialog()).getByRole('status').textContent).toBe('Höchstens 20 auf einmal. Die ersten 20 wurden übernommen.')
  })

  it('removes one, releases its picture and keeps the focus in the dialog', async () => {
    await open(photos(3))
    const remove = button('p2.jpg entfernen')!
    remove.focus()

    await press(remove)

    expect(names()).toEqual(['p1.jpg', 'p3.jpg'])
    expect(revoked).toEqual(['blob:2'])
    expect(document.activeElement).toBe(button('p3.jpg entfernen'))
  })

  it('adds more through a picker of its own, which takes the same file twice', async () => {
    await open(photos(1))
    const picker = dialog().querySelector<HTMLInputElement>('input[type="file"]')!
    const clicked = vi.spyOn(picker, 'click').mockImplementation(() => {})

    await press(button('Weitere hinzufügen')!)
    expect(clicked).toHaveBeenCalledTimes(1)
    expect([picker.multiple, picker.accept.includes('image/jpeg'), picker.accept.includes('heic')]).toEqual([true, true, false])

    Object.defineProperty(picker, 'files', { value: [file('p9.jpg')], configurable: true })
    await fireEvent.change(picker)
    await fireEvent.change(picker)
    await flush()

    expect(names()).toEqual(['p1.jpg', 'p9.jpg', 'p9.jpg'])
    expect(picker.value).toBe('')
  })

  it('keeps the focus in the dialog when the twentieth takes the button to add more away', async () => {
    await open(photos(19))
    const picker = dialog().querySelector<HTMLInputElement>('input[type="file"]')!
    button('Weitere hinzufügen')!.focus()

    Object.defineProperty(picker, 'files', { value: [file('p20.jpg')], configurable: true })
    await fireEvent.change(picker)
    await flush()

    expect(button('Weitere hinzufügen')).toBeNull()
    expect(dialog().contains(document.activeElement)).toBe(true)
  })

  it('releases every picture when the dialog goes', async () => {
    const { unmount } = await open(photos(2))

    unmount()

    expect(revoked).toEqual(['blob:1', 'blob:2'])
  })

  it('has the focus in the text field', async () => {
    await open(photos(2))

    expect(document.activeElement).toBe(textField())
  })
})

describe('the line about the place', () => {
  it.each([
    ['a video', 'media' as const, [file('clip.mp4', 'video/mp4')]],
    ['a video among photos', 'media' as const, [file('a.jpg'), file('clip.mov', 'video/quicktime')]],
    ['a file', 'file' as const, [file('a.pdf', 'application/pdf')]],
    ['a GIF among photos', 'media' as const, [file('a.jpg'), new File(['GIF89a...'], 'wave.gif', { type: 'image/gif' })]],
    ['a GIF under another name', 'media' as const, [new File(['GIF87a...'], 'wave.jpg', { type: 'image/jpeg' })]],
  ])('stands there for %s', async (_, kind, files) => {
    await open(files, { kind })

    expect(dialog().textContent).toContain(UNCHANGED)
  })

  it('does not stand there for photos alone, also not for one that is only named like a GIF', async () => {
    await open([...photos(3), file('wave.gif', 'image/gif')])

    expect(dialog().textContent).not.toContain('unverändert')
    expect(dialog().textContent).not.toContain('Aufnahmeort')
  })
})

describe('sending', () => {
  it('sends the files with the typed text, and closes with an empty row', async () => {
    const { onClose } = await open(photos(2), { text: 'alt' })
    await fireEvent.input(textField(), { target: { value: 'Vom Fest' } })

    await pressSend()

    expect(sentBody()).toMatchObject({ receipts: ['r-p1.jpg', 'r-p2.jpg'], text: 'Vom Fest', asFile: false })
    expect(onClose.mock.calls).toEqual([['']])
    expect(server.removals).toHaveLength(0)
  })

  it('shows the progress of each file and how many are up, politely', async () => {
    await open(photos(2))
    const counter = () => dialog().querySelector('[aria-live="polite"]')!.textContent?.trim()
    expect(counter()).toBe('')

    await press(send())

    expect(counter()).toBe('0 von 2 hochgeladen')
    FakeXhr.all[0]!.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 2 })
    await flush()
    const bar = within(rows()[0]!).getByRole('progressbar', { name: 'p1.jpg wird hochgeladen' }) as HTMLProgressElement
    expect([bar.value, bar.max]).toEqual([50, 100])

    FakeXhr.all[0]!.ok()
    await flush()
    expect(counter()).toBe('1 von 2 hochgeladen')
  })

  it('has a bar for every file that is not up yet', async () => {
    await open(photos(4))

    await press(send())

    expect(rows().map((row) => (within(row).queryByRole('progressbar') as HTMLProgressElement | null)?.value)).toEqual([0, 0, 0, 0])
  })

  it('cannot be changed while the files go up, and can be cancelled', async () => {
    await open(photos(2))

    await press(send())

    expect([textField().readOnly, button('p1.jpg entfernen'), button('Weitere hinzufügen')]).toEqual([true, null, null])
    expect([off(send()), off(cancel())]).toEqual([true, false])
  })

  it('cannot be closed while the message is sent, and a double click makes one', async () => {
    server.replies = ['never']
    const { onClose } = await open(photos(1))
    await press(send())
    await fireEvent.click(send())
    await finishUploads()

    await fireEvent.click(send())
    await press(cancel())
    await escape()
    await press(backdrop())

    expect([off(send()), off(cancel())]).toEqual([true, true])
    expect([server.posts.length, FakeXhr.all.length]).toEqual([1, 1])
    expect(question()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('is refused in an archived room: says why, keeps everything and lets it be changed', async () => {
    server.replies = [refused(403, 'forbidden')]
    const { onClose } = await open(photos(2), { text: 'Fest' })

    await pressSend()

    const alert = within(dialog()).getByRole('alert')
    expect(alert.textContent).toBe('Das ist in diesem Raum nicht erlaubt. Vielleicht wurde er inzwischen archiviert.')
    expect(scrolled).toContain(alert)
    expect([names().length, textField().value, textField().readOnly, off(send())]).toEqual([2, 'Fest', false, false])
    expect(button('p1.jpg entfernen')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['rate_limited', 429, 'Zu viele Nachrichten in kurzer Zeit. Bitte gleich noch einmal versuchen.'],
    ['upload_expired', 410, 'Die hochgeladenen Dateien sind abgelaufen. Bitte noch einmal senden.'],
    ['invalid_request', 400, 'Die Nachricht wurde nicht gesendet.'],
  ])('says for %s what happened', async (code, status, sentence) => {
    server.replies = Array.from({ length: 6 }, () => refused(status, code))
    await open(photos(1))
    vi.useFakeTimers()
    await fireEvent.click(send())
    await vi.advanceTimersByTimeAsync(0)
    while (FakeXhr.open().length) {
      FakeXhr.open()[0]!.ok()
      await vi.advanceTimersByTimeAsync(0)
    }
    await vi.advanceTimersByTimeAsync(30_000)

    expect(within(dialog()).getByRole('alert').textContent).toBe(sentence)
  })

  it('does not send a text that is too long, and says why', async () => {
    await open(photos(1), { text: 'a'.repeat(2001) })

    await press(send())

    expect(off(send())).toBe(true)
    expect(dialog().textContent).toContain('Der Text ist zu lang: höchstens 2000 Zeichen.')
    expect(FakeXhr.all).toHaveLength(0)
  })
})

/** Sends two photos of which the second is refused with this answer. */
async function secondFails(answer: (xhr: FakeXhr) => void) {
  const opened = await open(photos(2))
  await press(send())
  FakeXhr.open()[0]!.ok()
  await flush()
  answer(FakeXhr.open()[0]!)
  await flush()
  return opened
}

describe('when a file fails', () => {
  it.each([
    ['a type that is refused', 415, 'type_not_allowed', 'Dieser Dateityp ist nicht erlaubt. Möglich sind Fotos, Videos, Ton, PDF, Textdateien (.txt), Word, Excel, PowerPoint und OpenDocument, ohne Makros.', false],
    ['the daily amount', 429, 'upload_limit', 'Die Tagesmenge für Dateien ist erreicht.', true],
    ['a chat that is away', 503, 'chat_unavailable', 'Der Chat ist gerade nicht erreichbar.', true],
    ['a room that does not take it', 403, 'forbidden', 'Das ist in diesem Raum nicht erlaubt. Vielleicht wurde er inzwischen archiviert.', true],
    ['an upload that took too long', 408, 'upload_timeout', 'Das Hochladen hat zu lange gedauert. Versuche es mit einer besseren Verbindung erneut.', true],
    ['anything else', 400, 'invalid_request', 'Das Hochladen hat nicht geklappt.', true],
  ])('says so for %s, on that file', async (_, status, code, sentence, again) => {
    await secondFails((xhr) => xhr.refuse(status, code))

    expect(rows()[1]!.textContent).toContain(sentence)
    expect(within(rows()[1]!).queryByRole('button', { name: 'Erneut versuchen' }) !== null).toBe(again)
    expect(within(rows()[1]!).getByRole('button', { name: 'Weglassen' })).toBeInTheDocument()
    expect([off(send()), server.posts.length, rows()[0]!.textContent?.includes(sentence)]).toEqual([true, 0, false])
  })

  it('says that there is no connection, and Try again sends the message', async () => {
    const { onClose } = await secondFails((xhr) => xhr.lose())
    expect(rows()[1]!.textContent).toContain('Keine Verbindung.')

    await press(tryAgain()!)
    await finishUploads()

    expect(FakeXhr.all).toHaveLength(3)
    expect(sentBody().receipts).toEqual(['r-p1.jpg', 'r-p2.jpg'])
    expect(onClose).toHaveBeenCalledWith('')
  })

  it.each([
    ['above the limit', file('a.pdf', 'application/pdf', MAX_FILE_BYTES + 1), 'Zu groß: höchstens 20 MB je Datei.'],
    ['empty', file('a.pdf', 'application/pdf', 0), 'Die Datei ist leer.'],
  ])('says at once that a file is %s, with no way to try it again', async (_, chosen, sentence) => {
    await open([chosen], { kind: 'file' })

    expect(rows()[0]!.textContent).toContain(sentence)
    expect(tryAgain()).toBeNull()
    expect(off(send())).toBe(true)
  })

  it('says of a photo that cannot be read that a file is sent unchanged', async () => {
    prepare.mockImplementation(async () => null)
    await open([file('IMG_1.HEIC', 'image/heic')])

    await press(send())

    expect(rows()[0]!.textContent).toContain('Dieses Foto kann hier nicht gelesen werden. Als Datei wird es unverändert gesendet.')
    expect([tryAgain(), FakeXhr.all.length, server.posts.length]).toEqual([null, 0, 0])
  })

  it('keeps the focus in the dialog when Try again goes with its press', async () => {
    await secondFails((xhr) => xhr.lose())
    const again = tryAgain()!
    again.focus()

    await press(again)

    expect(tryAgain()).toBeNull()
    expect(dialog().contains(document.activeElement)).toBe(true)
  })

  it('leaves it out when asked to, and keeps the focus in the dialog', async () => {
    await secondFails((xhr) => xhr.refuse(415, 'type_not_allowed'))
    const leave = button('Weglassen')!
    leave.focus()

    await press(leave)

    expect(names()).toEqual(['p1.jpg'])
    expect(dialog().contains(document.activeElement)).toBe(true)
    expect(off(send())).toBe(false)
  })
})

describe('after an uncertain send', () => {
  async function uncertain(reply: Response | Error = new TypeError('offline')) {
    server.replies = [reply]
    const opened = await open(photos(2), { text: 'Fest' })
    await pressSend()
    return opened
  }

  it('says so, locks everything and offers only Try again and Close', async () => {
    await uncertain()

    expect(within(dialog()).getByRole('alert').textContent).toBe(UNKNOWN)
    expect([textField().readOnly, button(/entfernen/), button('Weitere hinzufügen'), button('Weglassen')]).toEqual([true, null, null, null])
    expect([button('Senden'), button('Abbrechen')]).toEqual([null, null])
    expect([off(tryAgain()!), off(close()!)]).toEqual([false, false])
    expect(document.activeElement).toBe(tryAgain())
  })

  it('tries again with the same send, and is done when it succeeds', async () => {
    const { onClose } = await uncertain(refused(503, 'chat_unavailable'))

    await press(tryAgain()!)

    expect(server.posts[1]!.body).toBe(server.posts[0]!.body)
    expect(onClose.mock.calls).toEqual([['']])
  })

  it.each([
    ['Close', async () => press(close()!)],
    ['Escape', escape],
    ['a click beside', async () => press(backdrop())],
  ])('closes at once with %s, keeps the text and removes nothing', async (_, leave) => {
    const { onClose, unmount } = await uncertain()
    await leave()

    expect(onClose.mock.calls).toEqual([['Fest']])
    unmount()
    await flush()
    expect([question(), server.removals.length]).toEqual([null, 0])
  })

  it('offers only Close from 25 minutes on', async () => {
    server.replies = [new TypeError('offline')]
    await open(photos(1))
    vi.useFakeTimers()
    await fireEvent.click(send())
    await vi.advanceTimersByTimeAsync(0)
    FakeXhr.open()[0]!.ok()
    await vi.advanceTimersByTimeAsync(0)
    expect(tryAgain()).not.toBeNull()

    await vi.advanceTimersByTimeAsync(25 * 60_000)

    expect([tryAgain(), close() !== null]).toEqual([null, true])
    expect(dialog().textContent).toContain(UNKNOWN)
  })

  // A sleeping device holds the timers back: only the clock has moved when it wakes.
  it.each([
    ['the page is shown again', () => fireEvent(document, new Event('visibilitychange'))],
    ['the page comes back from the history', () => fireEvent(window, new Event('pageshow'))],
  ])('takes Try again away when %s after more than 25 minutes', async (_, wake) => {
    await uncertain()
    expect(tryAgain()).not.toBeNull()

    vi.setSystemTime(Date.now() + 40 * 60_000)
    await wake()
    await flush()

    expect([tryAgain(), close() !== null, server.posts.length]).toEqual([null, true, 1])
    expect(document.activeElement).toBe(close())
  })
})

describe('closing before the message went out', () => {
  it.each([
    ['Cancel', async () => press(cancel())],
    ['Escape', escape],
    ['a click beside', async () => press(backdrop())],
  ])('asks after %s, inside the dialog', async (_, leave) => {
    const { onClose } = await open(photos(2))

    await leave()

    expect(question()).not.toBeNull()
    expect([button('Verwerfen') !== null, button('Weiter bearbeiten') !== null, button('Senden')]).toEqual([true, true, null])
    expect(document.activeElement).toBe(button('Weiter bearbeiten'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['its button', async () => press(button('Weiter bearbeiten')!)],
    ['Escape', escape],
  ])('stays with everything in it after %s', async (_, stay) => {
    const { onClose } = await open(photos(2), { text: 'Fest' })
    await press(cancel())

    await stay()

    expect([question(), names().length, textField().value]).toEqual([null, 2, 'Fest'])
    expect(dialog().contains(document.activeElement)).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })

  // The answer stands where a button was: the second click of a double click does not count as an answer.
  it('does not discard with the second click of a row', async () => {
    const { onClose } = await open(photos(2))
    await press(cancel())

    await fireEvent.click(button('Verwerfen')!, { detail: 2 })
    await flush()

    expect([onClose.mock.calls.length, question() !== null, rows().length]).toEqual([0, true, 2])
  })

  // detail 0 is a click that a key made.
  it.each([0, 1])('discards with a click of count %i', async (detail) => {
    const { onClose } = await open(photos(2))
    await press(cancel())

    await fireEvent.click(button('Verwerfen')!, { detail })
    await flush()

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('discards: aborts what runs, removes what is up and leaves the row as it is', async () => {
    const { onClose } = await open(photos(3), { text: 'Fest' })
    await press(send())
    FakeXhr.open()[0]!.ok()
    await flush()
    const running = FakeXhr.open()
    await press(cancel())

    await press(button('Verwerfen')!)

    expect(running.map((x) => x.aborted)).toEqual([true, true])
    expect(server.removals).toMatchObject([{ receipts: ['r-p1.jpg'], keepalive: false }])
    expect(onClose.mock.calls).toEqual([[]])
  })

  it('does not send while the person is asked', async () => {
    await open(photos(1))
    await press(send())
    await press(cancel())

    await finishUploads()
    expect(server.posts).toHaveLength(0)

    await press(button('Weiter bearbeiten')!)
    expect(server.posts).toHaveLength(1)
  })

  it('closes without asking when nothing is chosen any more', async () => {
    const { onClose } = await open(photos(1))
    await press(button('p1.jpg entfernen')!)
    expect(off(send())).toBe(true)

    await press(cancel())

    expect(question()).toBeNull()
    expect(onClose.mock.calls).toEqual([[]])
  })
})

describe('when the page goes away', () => {
  const unload = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('asks before the page is left while files go up or the message is sent, and not else', async () => {
    server.replies = ['never']
    await open(photos(1))
    expect(unload()).toBe(false)

    await press(send())
    expect(unload()).toBe(true)
    await finishUploads()
    expect(unload()).toBe(true)
  })

  it('before the send: aborts the uploads and removes with keepalive', async () => {
    const { unmount } = await open(photos(2))
    await press(send())
    FakeXhr.open()[0]!.ok()
    await flush()

    unmount()
    await flush()

    expect(FakeXhr.all[1]!.aborted).toBe(true)
    expect(server.removals).toMatchObject([{ receipts: ['r-p1.jpg'], keepalive: true }])
  })

  it('while the send runs: removes nothing and aborts nothing', async () => {
    server.replies = ['never']
    const { unmount } = await open(photos(1))
    await pressSend()

    unmount()
    await flush()

    expect([server.removals.length, server.posts[0]!.init.signal]).toEqual([0, undefined])
  })
})
