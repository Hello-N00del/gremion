// The files of one chat message: what each kind shows, which address it asks, and what is said when a file
// cannot be loaded, played or downloaded.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import type { MessageFile } from '../../server/messages/files/file-events'
import MessageFiles from './MessageFiles.svelte'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))

const ROOM = '!vorstand/1:matrix.test'
const EVENT = '$foto+1/a:matrix.test'
const address = (index: number) => `/api/messages/rooms/${encodeURIComponent(ROOM)}/messages/${encodeURIComponent(EVENT)}/files/${index}`

const GONE = 'Diese Datei ist nicht mehr verfügbar.'
const FAILED = 'Die Datei konnte nicht geladen werden.'
const NO_VIDEO = 'Dieses Video kann hier nicht abgespielt werden.'
const NO_SOUND = 'Dieser Ton kann hier nicht abgespielt werden.'
const RETRY = 'Erneut versuchen'

const photo = (n: number, extra: Partial<MessageFile> = {}): MessageFile => ({
  name: `foto${n}.jpg`, type: 'image/jpeg', view: 'image', size: 1000, width: 3000, height: 2000, ...extra,
})
const video = (n: number, extra: Partial<MessageFile> = {}): MessageFile => ({
  name: `film${n}.mp4`, type: 'video/mp4', view: 'video', size: 4_200_000, ...extra,
})
const sound: MessageFile = { name: 'ton.mp3', type: 'audio/mpeg', view: 'audio', size: 300_000 }
const paper: MessageFile = { name: 'satzung.pdf', type: 'application/pdf', view: 'download', size: 1_400_000 }
const broken: MessageFile = { name: 'weg.jpg', type: 'image/jpeg', view: 'unavailable' }
const photos = (count: number) => Array.from({ length: count }, (_, i) => photo(i + 1))

function show(files: MessageFile[], text = '') {
  return render(MessageFiles, { props: { roomId: ROOM, eventId: EVENT, files, text } })
}

async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await tick()
  }
}

/** Every request for a file answers with this status; 0 stands for no connection. */
function answer(status: number) {
  const cancel = vi.fn(async () => {})
  const fetchMock = vi.fn(async () => {
    if (status === 0) throw new TypeError('offline')
    return { ok: status >= 200 && status < 300, status, body: { cancel } } as unknown as Response
  })
  vi.stubGlobal('fetch', fetchMock)
  return Object.assign(fetchMock, { cancel })
}

const sources = (container: Element) => [...container.querySelectorAll('img')].map((img) => img.getAttribute('src'))
const texts = (container: Element, selector: string) =>
  [...container.querySelectorAll(selector)].map((el) => el.textContent!.replace(/\s+/g, ' ').trim())
const button = (container: Element, name: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
const links = (container: Element) => [...container.querySelectorAll('a')]

beforeEach(() => {
  document.documentElement.lang = 'de'
  answer(206)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.documentElement.lang = ''
})

describe('one picture', () => {
  it('is a button with the picture at its proportions, loaded only when near the screen', () => {
    const { container } = show([photo(1)])

    const img = container.querySelector('img')!
    const box = img.closest('button')!
    expect(img.getAttribute('src')).toBe(address(0))
    expect(img.getAttribute('alt')).toBe('foto1.jpg')
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(img.getAttribute('decoding')).toBe('async')
    expect(box.style.getPropertyValue('--ratio')).toBe(String(1.5))
    expect(box.style.getPropertyValue('--natural')).toBe('3000px')
    expect(container.querySelector('.files-text')).toBeNull()
  })

  it('reserves 4 to 3 when the message does not say how large it is', () => {
    const { container } = show([photo(1, { width: undefined, height: undefined })])

    expect(container.querySelector('img')!.closest('button')!.style.getPropertyValue('--ratio')).toBe(String(4 / 3))
  })
})

describe('several pictures and videos', () => {
  it.each([2, 4])('are %i tiles without a number', (count) => {
    const { container } = show(photos(count))

    expect(container.querySelectorAll('.tile')).toHaveLength(count)
    expect(sources(container)).toEqual(Array.from({ length: count }, (_, i) => address(i)))
    expect(container.textContent).not.toContain('+')
  })

  it.each([[5, '+1'], [20, '+16']])('of %i are four tiles, the last saying %s and how many there are', (count, more) => {
    const { container } = show(photos(count))

    const tiles = container.querySelectorAll('.tile button')
    expect(tiles).toHaveLength(4)
    expect(sources(container)).toHaveLength(4)
    expect(tiles[3]!.textContent!.trim()).toBe(more)
    expect(tiles[3]!.getAttribute('aria-label')).toContain(String(count))
    expect(tiles[2]!.getAttribute('aria-label')).toBeNull()
  })

  it('shows a video as a tile with its name, loading nothing', () => {
    const { container } = show([photo(1), video(2)])

    expect(container.querySelectorAll('.tile')).toHaveLength(2)
    expect(container.querySelector('video')).toBeNull()
    expect(sources(container)).toEqual([address(0)])
    expect(texts(container, '.tile button')[1]).toBe('film2.mp4')
    expect(container.querySelectorAll('.tile button')[1]!.querySelector('svg')).not.toBeNull()
  })

  it('shows only the number on the last tile when a video stands there, and keeps its name for screen readers', () => {
    const { container } = show([photo(1), photo(2), photo(3), video(4), photo(5)])

    const last = container.querySelectorAll('.tile button')[3]!
    expect(last.textContent!.trim()).toBe('+1')
    expect(last.querySelector('svg')).toBeNull()
    expect(last.getAttribute('aria-label')).toContain('film4.mp4')
  })

  it('counts only pictures and videos for the tiles, keeps the place of each in the address, and lists the rest below', () => {
    const { container } = show([paper, photo(1), broken, photo(2), sound])

    expect(container.querySelectorAll('.tile')).toHaveLength(2)
    expect(sources(container)).toEqual([address(1), address(3)])
    expect(links(container).map((a) => a.getAttribute('href'))).toEqual([address(0)])
    expect(container.querySelector('audio')!.getAttribute('src')).toBe(address(4))
    expect(container.textContent).toContain(GONE)
    expect(container.querySelector('.tiles')!.compareDocumentPosition(links(container)[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('shows one picture beside other files large, not as a tile', () => {
    const { container } = show([photo(1), paper])

    expect(container.querySelector('.tiles')).toBeNull()
    expect(sources(container)).toEqual([address(0)])
    expect(links(container)).toHaveLength(1)
  })
})

describe('text and names', () => {
  it('puts the text below the files, with its line breaks, as text', () => {
    const { container } = show([photo(1)], 'Erste Zeile\n<img src=x onerror=alert(1)> <b>fett</b>')

    const text = container.querySelector('.files-text')!
    expect(text.textContent).toBe('Erste Zeile\n<img src=x onerror=alert(1)> <b>fett</b>')
    expect(text.children).toHaveLength(0)
    expect(container.querySelector('img')!.compareDocumentPosition(text)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('shows a name with HTML in it as text', () => {
    const { container } = show([{ ...paper, name: '<b>x</b>.pdf' }])

    expect(links(container)[0]!.textContent).toContain('<b>x</b>.pdf')
    expect(container.querySelector('b')).toBeNull()
  })

  it.each([
    ['de', 512, '512 Byte'],
    ['de', 1_400_000, '1,4 MB'],
    ['en', 1_400_000, '1.4 MB'],
    ['de', 999_999, '1 MB'],
    ['de', 20_000_000, '20 MB'],
    ['de', 42_300, '42 kB'],
  ])('states the size in the language of the page (%s, %i bytes)', (lang, size, shown) => {
    document.documentElement.lang = lang
    const { container } = show([{ ...paper, size }])

    expect(container.querySelector('.file-size')!.textContent).toBe(shown)
  })

  it('says no size when the message has none', () => {
    const { container } = show([{ ...paper, size: undefined }])

    expect(container.querySelector('.file-size')).toBeNull()
  })
})

describe('a file to download', () => {
  it('is a line with a link that downloads, its name and its size', () => {
    const { container } = show([paper])

    const [link] = links(container)
    expect(link!.getAttribute('href')).toBe(address(0))
    expect(link!.hasAttribute('download')).toBe(true)
    expect(link!.textContent).toContain('satzung.pdf')
    expect(link!.textContent).toContain('1,4 MB')
    expect(link!.querySelector('svg')).not.toBeNull()
  })

  it('that has no readable address is a sentence without a link', () => {
    const { container } = show([broken])

    expect(container.textContent?.trim()).toBe(GONE)
    expect(links(container)).toEqual([])
    expect(container.querySelector('img')).toBeNull()
  })

  /** Every click on a link that reaches the page, and whether the browser would still act on it. */
  function clicks() {
    const seen: boolean[] = []
    const record = (event: Event) => {
      if (!(event.target as Element).closest('a')) return
      seen.push(!event.defaultPrevented)
      event.preventDefault()
    }
    document.addEventListener('click', record)
    return { seen, stop: () => document.removeEventListener('click', record) }
  }

  it('is checked before the download starts', async () => {
    const fetchMock = answer(206)
    const { container } = show([paper])
    const { seen, stop } = clicks()

    await fireEvent.click(links(container)[0]!)
    await settle()
    stop()

    expect(fetchMock).toHaveBeenCalledWith(address(0), { headers: { Range: 'bytes=0-0' }, cache: 'no-store' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.cancel).toHaveBeenCalled()
    // the click of the person is held back, the one after the check goes to the browser
    expect(seen).toEqual([false, true])
  })

  it.each([
    [404, GONE],
    [503, FAILED],
    [0, FAILED],
  ])('that answers %i says why and starts no download', async (status, sentence) => {
    answer(status)
    const { container } = show([paper])
    const { seen, stop } = clicks()

    await fireEvent.click(links(container)[0]!)
    await settle()
    stop()

    expect(container.textContent).toContain(sentence)
    expect(seen).toEqual([false])
    expect(links(container)).toEqual([])
  })

  it('can be tried again after a failure', async () => {
    answer(503)
    const { container } = show([paper])
    await fireEvent.click(links(container)[0]!)
    await settle()
    const fetchMock = answer(206)
    const { seen, stop } = clicks()

    await fireEvent.click(button(container, RETRY)!)
    await settle()
    stop()

    expect(links(container)).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([false, true])
  })

  it('asks once for two quick clicks', async () => {
    const fetchMock = answer(206)
    const { container } = show([paper])
    const { stop } = clicks()

    const link = links(container)[0]!
    void fireEvent.click(link)
    void fireEvent.click(link)
    await settle()
    stop()

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('a picture that does not load', () => {
  it.each([
    [404, GONE, false],
    [503, FAILED, true],
    [206, FAILED, true],
    [0, FAILED, true],
  ])('asks the address once and on %i says why instead of a broken picture', async (status, sentence, retry) => {
    const fetchMock = answer(status)
    const { container } = show([photo(1)])

    await fireEvent.error(container.querySelector('img')!)
    await settle()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[role="status"]')!.textContent).toContain(sentence)
    expect(button(container, RETRY) !== undefined).toBe(retry)
    // in the same space as the picture
    expect(container.querySelector<HTMLElement>('.photo')!.style.getPropertyValue('--ratio')).toBe(String(1.5))
  })

  it('is loaded again with "try again"', async () => {
    answer(503)
    const { container } = show([photo(1)])
    await fireEvent.error(container.querySelector('img')!)
    await settle()

    await fireEvent.click(button(container, RETRY)!)
    await settle()

    expect(sources(container)).toEqual([address(0)])
    expect(document.activeElement).toBe(container.querySelector('img')!.closest('button'))
  })

  it('says it in its tile, and the other tiles stay', async () => {
    answer(404)
    const { container } = show(photos(3))

    await fireEvent.error(container.querySelectorAll('img')[1]!)
    await settle()

    expect(sources(container)).toEqual([address(0), address(2)])
    expect(container.querySelectorAll('.tile')[1]!.textContent).toContain(GONE)
  })
})

describe('video and sound', () => {
  it('has the player of the browser and loads nothing before it is played', () => {
    const fetchMock = answer(206)
    const { container } = show([video(1)])

    const player = container.querySelector('video')!
    expect(player.getAttribute('src')).toBe(address(0))
    expect(player.getAttribute('preload')).toBe('none')
    expect(player.hasAttribute('controls')).toBe(true)
    expect(player.hasAttribute('playsinline')).toBe(true)
    expect(player.hasAttribute('poster')).toBe(false)
    expect(player.closest<HTMLElement>('.video')!.style.getPropertyValue('--ratio')).toBe(String(16 / 9))
    expect(container.textContent).toContain('film1.mp4')
    expect(container.textContent).toContain('4,2 MB')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('takes the proportions the message gives', () => {
    const { container } = show([video(1, { width: 1080, height: 1920 })])

    expect(container.querySelector<HTMLElement>('.video')!.style.getPropertyValue('--ratio')).toBe(String(1080 / 1920))
  })

  it('has a player for sound, with its name', () => {
    const { container } = show([sound])

    const player = container.querySelector('audio')!
    expect(player.getAttribute('src')).toBe(address(0))
    expect(player.getAttribute('preload')).toBe('none')
    expect(player.hasAttribute('controls')).toBe(true)
    expect(container.textContent).toContain('ton.mp3')
  })

  it.each([
    ['video', video(1), NO_VIDEO],
    ['audio', sound, NO_SOUND],
  ])('gives way to a sentence and the download line when a %s cannot be played', async (tag, file, sentence) => {
    answer(206)
    const { container } = show([file])

    await fireEvent.error(container.querySelector(tag)!)
    await settle()

    expect(container.querySelector(tag)).toBeNull()
    expect(container.textContent).toContain(sentence)
    expect(links(container).map((a) => [a.getAttribute('href'), a.hasAttribute('download')])).toEqual([[address(0), true]])
    expect(button(container, RETRY)).toBeUndefined()
  })

  it('names a sound that cannot be played once', async () => {
    const { container } = show([sound])

    await fireEvent.error(container.querySelector('audio')!)
    await settle()

    expect(container.textContent!.match(/ton\.mp3/g)).toHaveLength(1)
  })

  it.each([['video', video(1)], ['audio', sound]])('says that a %s is gone', async (tag, file) => {
    answer(404)
    const { container } = show([file])

    await fireEvent.error(container.querySelector(tag)!)
    await settle()

    expect(container.querySelector(tag)).toBeNull()
    expect(container.textContent).toContain(GONE)
    expect(links(container)).toEqual([])
  })

})
