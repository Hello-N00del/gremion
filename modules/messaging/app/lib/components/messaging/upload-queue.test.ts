// The queue of chosen files: what is uploaded and when, how the send goes out and ends, and when uploads may
// be removed again. XMLHttpRequest, fetch, the clock and the redrawing of photos are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_FILE_BYTES } from './attachment-rules'
import { UploadQueue } from './upload-queue.svelte'
import { prepareMedia } from './shrink-photo'
import { FakeXhr, fakeFiles, refused, type Reply } from './fixtures/upload-fakes'

vi.mock('./shrink-photo', async (importOriginal) => ({ ...(await importOriginal<object>()), prepareMedia: vi.fn() }))

const ROOM = '!vorstand:matrix.test'
const BASE = `/api/messages/rooms/${encodeURIComponent(ROOM)}`

let server = fakeFiles()

const prepare = vi.mocked(prepareMedia)
const flush = () => vi.advanceTimersByTimeAsync(0)
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-15T10:00:00Z'))
  FakeXhr.all = []
  server = fakeFiles()
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  vi.stubGlobal('fetch', vi.fn(server.fetch))
  prepare.mockReset()
  prepare.mockImplementation(async (file) => ({ file, width: 800, height: 600 }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const file = (name: string, type = 'image/jpeg', size = 3) => {
  const out = new File(['abc'], name, { type })
  if (size !== 3) Object.defineProperty(out, 'size', { value: size })
  return out
}
const photos = (count: number) => Array.from({ length: count }, (_, i) => file(`p${i + 1}.jpg`))
const media = (files: File[], text = '') => new UploadQueue(ROOM, 'media', files, text)
const open = FakeXhr.open
const uploaded = () => FakeXhr.all.map((x) => x.name)

/** Answers every upload, as it comes, until none is left. */
async function finishUploads() {
  await flush()
  while (open().length) {
    open()[0]!.ok()
    await flush()
  }
}
/** Sends, with every upload answered. */
async function sendAll(queue: UploadQueue) {
  void queue.send()
  await finishUploads()
}
const body = (i = server.posts.length - 1) => JSON.parse(server.posts[i]!.body) as { receipts: string[]; text: string; sendId: string; asFile: boolean }
const states = (queue: UploadQueue) => queue.items.map((item) => item.state)

describe('choosing', () => {
  it('uploads nothing before the send', async () => {
    const queue = media(photos(3))
    await flush()

    expect(FakeXhr.all).toHaveLength(0)
    expect(prepare).not.toHaveBeenCalled()
    expect(states(queue)).toEqual(['waiting', 'waiting', 'waiting'])
  })

  it('takes the first 20 of more and says so', () => {
    const queue = media(photos(21))

    expect(queue.items.map((i) => i.name)).toEqual(photos(20).map((f) => f.name))
    expect(queue.truncated).toBe(true)
  })

  it('adds up to 20 in all', () => {
    const queue = media(photos(18))
    expect(queue.truncated).toBe(false)

    queue.add([file('a.jpg'), file('b.jpg'), file('c.jpg')])

    expect(queue.items).toHaveLength(20)
    expect(queue.truncated).toBe(true)
  })

  it('takes one file as a file', () => {
    const queue = new UploadQueue(ROOM, 'file', [file('a.pdf', 'application/pdf'), file('b.pdf', 'application/pdf')], '')

    expect(queue.items.map((i) => i.name)).toEqual(['a.pdf'])
  })

  it.each([
    ['a video above the limit', 'media' as const, file('clip.mp4', 'video/mp4', MAX_FILE_BYTES + 1), 'file_too_large'],
    ['a file above the limit', 'file' as const, file('a.pdf', 'application/pdf', MAX_FILE_BYTES + 1), 'file_too_large'],
    ['an empty file', 'file' as const, file('a.pdf', 'application/pdf', 0), 'file_empty'],
    ['an empty photo', 'media' as const, file('a.jpg', 'image/jpeg', 0), 'file_empty'],
  ])('marks %s at once', (_, kind, chosen, code) => {
    const queue = new UploadQueue(ROOM, kind, [chosen], '')

    expect(queue.items[0]).toMatchObject({ state: 'failed', code })
  })

  it('takes a file of exactly the limit, and a large photo that is drawn smaller', () => {
    expect(states(new UploadQueue(ROOM, 'file', [file('a.pdf', 'application/pdf', MAX_FILE_BYTES)], ''))).toEqual(['waiting'])
    expect(states(media([file('a.jpg', 'image/jpeg', MAX_FILE_BYTES + 5)]))).toEqual(['waiting'])
  })
})

describe('uploading', () => {
  it('has at most two on the way, each drawn directly before its upload', async () => {
    const queue = media(photos(5))
    void queue.send()
    await flush()

    expect(open()).toHaveLength(2)
    expect(prepare).toHaveBeenCalledTimes(2)

    open()[0]!.ok()
    await flush()
    expect(open()).toHaveLength(2)
    expect(prepare).toHaveBeenCalledTimes(3)

    await finishUploads()
    expect(uploaded()).toEqual(['p1.jpg', 'p2.jpg', 'p3.jpg', 'p4.jpg', 'p5.jpg'])
  })

  it('posts the file and its size to the media route of the room', async () => {
    const queue = media(photos(1))
    void queue.send()
    await flush()

    const [xhr] = FakeXhr.all
    expect([xhr!.method, xhr!.url]).toEqual(['POST', `${BASE}/media`])
    expect([xhr!.name, xhr!.form.get('width'), xhr!.form.get('height'), xhr!.form.get('claim')]).toEqual(['p1.jpg', '800', '600', null])
  })

  it('sends the drawn file, not the chosen one, and no size where there is none', async () => {
    prepare.mockImplementationOnce(async () => ({ file: file('drawn.webp', 'image/webp') }))
    const queue = media(photos(1))
    void queue.send()
    await flush()

    expect([FakeXhr.all[0]!.name, FakeXhr.all[0]!.form.has('width')]).toEqual(['drawn.webp', false])
  })

  it('says of a sound in WebM that it is sound', async () => {
    const queue = new UploadQueue(ROOM, 'file', [file('memo.webm', 'audio/webm')], '')
    void queue.send()
    await flush()

    expect(FakeXhr.all[0]!.form.get('claim')).toBe('audio')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('reports the progress of each file', async () => {
    const queue = media(photos(1))
    void queue.send()
    await flush()
    expect(queue.items[0]).toMatchObject({ state: 'uploading', percent: 0 })

    FakeXhr.all[0]!.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 3 })
    expect(queue.items[0]!.percent).toBe(33)
    expect(queue.done).toBe(0)

    await finishUploads()
    expect([queue.items[0]!.state, queue.done]).toEqual(['done', 1])
  })

  it('keeps the order of choosing when the second ends first', async () => {
    const queue = media(photos(2))
    void queue.send()
    await flush()

    open()[1]!.ok()
    await flush()
    expect(server.posts).toHaveLength(0)
    open()[0]!.ok()
    await flush()

    expect(body().receipts).toEqual(['r-p1.jpg', 'r-p2.jpg'])
  })

  it.each([
    ['busy', 503],
    ['rate_limited', 429],
  ])('tries %s again by itself after the time given', async (code, status) => {
    const queue = media(photos(1))
    void queue.send()
    await flush()

    for (let i = 0; i < 2; i++) {
      FakeXhr.all.at(-1)!.refuse(status, code, { 'Retry-After': '2' })
      await wait(1999)
      expect(FakeXhr.all).toHaveLength(i + 1)
      await wait(1)
      expect(FakeXhr.all).toHaveLength(i + 2)
    }
    FakeXhr.all.at(-1)!.ok()
    await flush()

    expect(queue.phase).toBe('sent')
  })

  it('gives up after five repeats', async () => {
    const queue = media(photos(1))
    void queue.send()
    await flush()

    for (let i = 0; i < 6; i++) {
      FakeXhr.all.at(-1)!.refuse(503, 'busy', { 'Retry-After': '2' })
      await wait(2000)
    }

    expect(FakeXhr.all).toHaveLength(6)
    expect(queue.items[0]).toMatchObject({ state: 'failed', code: 'busy' })
    expect([queue.phase, server.posts.length]).toEqual(['choosing', 0])
  })

  it.each([
    ['the daily amount', 429, { success: false, error: 'upload_limit' }, 'upload_limit'],
    ['a refused type', 415, { success: false, error: 'type_not_allowed' }, 'type_not_allowed'],
    ['a chat server that is away', 503, { success: false, error: 'chat_unavailable' }, 'chat_unavailable'],
    ['the size guard, which answers no code', 413, 'Payload Too Large', 'file_too_large'],
    ['an answer that says nothing', 500, 'oops', 'failed'],
  ])('marks the file for %s and repeats nothing by itself', async (_, status, answer, code) => {
    const queue = media(photos(1))
    void queue.send()
    await flush()

    FakeXhr.all[0]!.answer(status, answer)
    await wait(60_000)

    expect(FakeXhr.all).toHaveLength(1)
    expect(queue.items[0]).toMatchObject({ state: 'failed', code })
    expect(server.posts).toHaveLength(0)
  })

  it('marks a photo that is still too large once drawn, and does not upload it', async () => {
    prepare.mockImplementationOnce(async () => ({ file: file('big.jpg', 'image/jpeg', MAX_FILE_BYTES + 1) }))
    const queue = media(photos(1))
    void queue.send()
    await flush()

    expect(queue.items[0]).toMatchObject({ state: 'failed', code: 'file_too_large' })
    expect(FakeXhr.all).toHaveLength(0)
  })

  it('leaves a photo that cannot be read out until it is removed', async () => {
    prepare.mockImplementationOnce(async () => null)
    const queue = media(photos(2))
    await sendAll(queue)

    expect(queue.items[0]).toMatchObject({ state: 'failed', code: 'unreadable' })
    expect(uploaded()).toEqual(['p2.jpg'])
    expect(server.posts).toHaveLength(0)
    await queue.send()
    expect(server.posts).toHaveLength(0)

    queue.remove(queue.items[0]!.id)
    await sendAll(queue)

    expect(uploaded()).toEqual(['p2.jpg'])
    expect(body().receipts).toEqual(['r-p2.jpg'])
  })
})

/** Twenty photos of which the eighth is refused. */
async function oneOfTwentyFails() {
  const queue = media(photos(20))
  void queue.send()
  await flush()
  while (open().length) {
    const next = open()[0]!
    if (next.name === 'p8.jpg') next.refuse(503, 'chat_unavailable')
    else next.ok()
    await flush()
  }
  return queue
}

describe('when a file fails', () => {
  it('sends nothing and keeps everything', async () => {
    const queue = await oneOfTwentyFails()

    expect([queue.phase, server.posts.length, queue.items.length, queue.done]).toEqual(['choosing', 0, 20, 19])
    await queue.send()
    expect(server.posts).toHaveLength(0)
  })

  it('tried again: uploads only that one and sends all twenty in order', async () => {
    const queue = await oneOfTwentyFails()

    void queue.retry(queue.items[7]!.id)
    await finishUploads()

    expect(uploaded().filter((name) => name === 'p8.jpg')).toHaveLength(2)
    expect(FakeXhr.all).toHaveLength(21)
    expect(body().receipts).toEqual(photos(20).map((f) => `r-${f.name}`))
    expect(queue.phase).toBe('sent')
  })

  it('left out: the send goes with the other nineteen', async () => {
    const queue = await oneOfTwentyFails()

    queue.remove(queue.items[7]!.id)
    await sendAll(queue)

    expect(FakeXhr.all).toHaveLength(20)
    expect(body().receipts).toHaveLength(19)
  })

  it('a lost connection: one Try again takes up all that had none, one message in order', async () => {
    const queue = media(photos(10))
    void queue.send()
    await flush()
    for (let i = 0; i < 7; i++) {
      open()[0]!.ok()
      await flush()
    }
    while (open().length) {
      open()[0]!.lose()
      await flush()
    }
    expect(queue.items.filter((i) => i.code === 'connection').map((i) => i.name)).toEqual(['p8.jpg', 'p9.jpg', 'p10.jpg'])

    void queue.retry(queue.items[8]!.id)
    await finishUploads()

    expect(server.posts).toHaveLength(1)
    expect(body().receipts).toEqual(photos(10).map((f) => `r-${f.name}`))
  })
})

describe('the send', () => {
  it('names the receipts, the trimmed text and a send id, and is done', async () => {
    const queue = media(photos(2), '  Vom Sommerfest \n')

    await sendAll(queue)

    expect(server.posts[0]!.url).toBe(`${BASE}/files`)
    expect(body()).toEqual({ receipts: ['r-p1.jpg', 'r-p2.jpg'], text: 'Vom Sommerfest', sendId: expect.stringMatching(/^[0-9a-f-]{36}$/), asFile: false })
    expect(queue.phase).toBe('sent')
    expect(server.removals).toHaveLength(0)
  })

  it('says of a file that it is one', async () => {
    await sendAll(new UploadQueue(ROOM, 'file', [file('a.pdf', 'application/pdf')], ''))

    expect(body().asFile).toBe(true)
  })

  it('goes out once however often Send is pressed', async () => {
    const queue = media(photos(1))

    void queue.send()
    void queue.send()
    await finishUploads()
    void queue.send()
    await flush()

    expect([FakeXhr.all.length, server.posts.length]).toEqual([1, 1])
  })

  it.each([
    ['a lost answer', () => new TypeError('offline') as Reply, 0],
    ['30 seconds without one', () => 'never' as Reply, 30_000],
    ['a 503', () => refused(503, 'chat_unavailable') as Reply, 0],
    ['a 500 of a proxy', () => new Response('oops', { status: 500 }) as Reply, 0],
    ['an answer that is not the route\'s', () => new Response('<html>', { status: 200 }) as Reply, 0],
  ])('is uncertain after %s: nothing can be changed, and a repeat sends the same', async (_, reply, ms) => {
    server.replies = [reply()]
    const queue = media(photos(2), 'Fest')
    await sendAll(queue)
    await wait(ms)
    expect(queue.phase).toBe('unknown')

    queue.add([file('z.jpg')])
    queue.remove(queue.items[0]!.id)
    queue.text = 'anders'
    await queue.send()
    expect([queue.items.length, server.posts.length]).toEqual([2, 1])

    void queue.repeat()
    await flush()

    expect(server.posts).toHaveLength(2)
    expect(server.posts[1]!.body).toBe(server.posts[0]!.body)
    expect(FakeXhr.all).toHaveLength(2)
    expect(queue.phase).toBe('sent')
  })

  it('repeats once when asked twice at the same moment', async () => {
    server.replies = [new TypeError('offline')]
    const queue = media(photos(1))
    await sendAll(queue)

    void queue.repeat()
    void queue.repeat()
    await flush()

    expect(server.posts).toHaveLength(2)
  })

  it('waits 29 seconds before it calls the outcome uncertain, and does not abort the request', async () => {
    server.replies = ['never']
    const queue = media(photos(1))
    await sendAll(queue)

    await wait(29_999)
    expect(queue.phase).toBe('sending')
    await wait(1)

    expect(queue.phase).toBe('unknown')
    expect(server.posts[0]!.init.signal).toBeUndefined()
  })

  it.each([
    ['403 forbidden', refused(403, 'forbidden'), 'forbidden'],
    ['400 invalid_request', refused(400, 'invalid_request'), 'invalid_request'],
  ])('says why after %s, and an unchanged repeat keeps the send id', async (_, reply, code) => {
    server.replies = [reply]
    const queue = media(photos(2), 'Fest')
    await sendAll(queue)
    expect([queue.phase, queue.refusal]).toEqual(['choosing', code])

    await sendAll(queue)

    expect(FakeXhr.all).toHaveLength(2)
    expect(body(1)).toEqual(body(0))
  })

  it('takes a new send id when the text was changed after a refusal, and when a file was', async () => {
    server.replies = [refused(403, 'forbidden'), refused(403, 'forbidden')]
    const queue = media(photos(2), 'Fest')
    await sendAll(queue)
    queue.text = 'Sommerfest'
    await sendAll(queue)
    queue.remove(queue.items[1]!.id)
    await sendAll(queue)

    expect(new Set([body(0).sendId, body(1).sendId, body(2).sendId]).size).toBe(3)
  })

  it('uploads expired receipts again, removes the old ones, and sends with a new send id', async () => {
    server.replies = [refused(410, 'upload_expired')]
    const queue = media(photos(2))
    void queue.send()
    await flush()
    const [first, second] = open()
    first!.ok('old-1')
    second!.ok('old-2')
    await flush()
    expect(server.removals.map((r) => r.receipts)).toEqual([['old-1', 'old-2']])

    await finishUploads()

    expect(FakeXhr.all).toHaveLength(4)
    expect(body(1).receipts).toEqual(['r-p1.jpg', 'r-p2.jpg'])
    expect(body(1).sendId).not.toBe(body(0).sendId)
    expect(queue.phase).toBe('sent')
  })

  it('uploads again only the receipts that are old enough to have expired', async () => {
    const queue = media(photos(2))
    void queue.send()
    await flush()
    open()[0]!.ok('old-1')
    await flush()
    open()[0]!.refuse(503, 'chat_unavailable')
    await flush()
    await wait(61 * 60_000)
    server.replies = [refused(410, 'upload_expired')]

    void queue.retry(queue.items[1]!.id)
    await finishUploads()

    expect(uploaded()).toEqual(['p1.jpg', 'p2.jpg', 'p2.jpg', 'p1.jpg'])
    expect(body().receipts).toEqual(['r-p1.jpg', 'r-p2.jpg'])
  })

  it('does not upload again twice for one press of Send', async () => {
    server.replies = [refused(410, 'upload_expired'), refused(410, 'upload_expired')]
    const queue = media(photos(1))
    await sendAll(queue)

    expect([server.posts.length, FakeXhr.all.length]).toEqual([2, 2])
    expect([queue.phase, queue.refusal]).toEqual(['choosing', 'upload_expired'])
  })

  it.each([
    ['a 403', refused(403, 'forbidden')],
    ['an expired upload', refused(410, 'upload_expired')],
  ])('stays uncertain when a repeat is answered with %s: nothing uploaded, nothing removed', async (_, reply) => {
    server.replies = [new TypeError('offline'), reply]
    const queue = media(photos(2))
    await sendAll(queue)

    void queue.repeat()
    await wait(60_000)

    expect([queue.phase, server.posts.length, FakeXhr.all.length]).toEqual(['unknown', 2, 2])
    queue.close()
    await flush()
    expect(server.removals).toHaveLength(0)
  })

  it('repeats by itself when there were too many messages, five times at most', async () => {
    server.replies = Array.from({ length: 6 }, () => refused(429, 'rate_limited', { 'Retry-After': '5' }))
    const queue = media(photos(1))
    await sendAll(queue)
    expect(queue.phase).toBe('waiting')

    await wait(4999)
    expect(server.posts).toHaveLength(1)
    await wait(30_000)

    expect(server.posts).toHaveLength(6)
    expect(new Set(server.posts.map((p) => p.body)).size).toBe(1)
    expect([queue.phase, queue.refusal]).toEqual(['choosing', 'rate_limited'])
  })

  it('repeats by itself also in an uncertain send, which stays uncertain', async () => {
    server.replies = [new TypeError('offline'), ...Array.from({ length: 6 }, () => refused(429, 'rate_limited', { 'Retry-After': '5' }))]
    const queue = media(photos(1))
    await sendAll(queue)

    void queue.repeat()
    await wait(60_000)

    expect([server.posts.length, queue.phase]).toEqual([7, 'unknown'])
  })

  it('offers no repeat from 25 minutes after the first attempt', async () => {
    server.replies = [new TypeError('offline')]
    const queue = media(photos(1))
    await sendAll(queue)

    await wait(25 * 60_000 - 1)
    expect(queue.expired).toBe(false)
    await wait(1)
    expect(queue.expired).toBe(true)
    await queue.repeat()

    expect(server.posts).toHaveLength(1)
  })

  it('does not count an attempt that was refused: the chat server remembers no id of it', async () => {
    server.replies = [refused(403, 'forbidden'), new TypeError('offline')]
    const queue = media(photos(1))
    await sendAll(queue)
    await wait(26 * 60_000)

    await sendAll(queue)
    expect([queue.phase, queue.expired]).toEqual(['unknown', false])
    await queue.repeat()

    expect([server.posts.length, queue.phase]).toEqual([3, 'sent'])
  })

  it('counts the 25 minutes from the first attempt, not from a repeat', async () => {
    server.replies = [new TypeError('offline'), new TypeError('offline')]
    const queue = media(photos(1))
    await sendAll(queue)
    await wait(20 * 60_000)
    void queue.repeat()
    await wait(5 * 60_000)

    expect(queue.expired).toBe(true)
  })
})

// A sleeping device holds the timers of a page back: the clock moves on and no timer runs.
describe('the 25 minutes when no timer ran', () => {
  const START = new Date('2026-01-15T10:00:00Z').getTime()
  const sleepUntil = (ms: number) => vi.setSystemTime(START + ms)

  async function lost(...replies: Reply[]) {
    server.replies = [new TypeError('offline'), ...replies]
    const queue = media(photos(1))
    await sendAll(queue)
    return queue
  }

  it('sends no repeat that is asked for afterwards', async () => {
    const queue = await lost()

    sleepUntil(40 * 60_000)
    await wait(1000)
    await queue.repeat()

    expect([server.posts.length, queue.phase, queue.expired]).toEqual([1, 'unknown', true])
  })

  it('still sends one a moment before they are over', async () => {
    const queue = await lost()

    sleepUntil(25 * 60_000 - 1)
    await queue.repeat()

    expect([server.posts.length, queue.phase]).toEqual([2, 'sent'])
  })

  it('sends none from the 25th minute on', async () => {
    const queue = await lost()

    sleepUntil(25 * 60_000)
    await queue.repeat()

    expect([server.posts.length, queue.expired]).toEqual([1, true])
  })

  it('counts them from the first attempt, not from a repeat', async () => {
    const queue = await lost(new TypeError('offline'))

    sleepUntil(20 * 60_000)
    await queue.repeat()
    sleepUntil(26 * 60_000)
    await queue.repeat()

    expect([server.posts.length, queue.expired]).toEqual([2, true])
  })

  it('does not repeat by itself after a wait that lasted beyond them', async () => {
    const queue = await lost(refused(429, 'rate_limited', { 'Retry-After': '5' }))
    void queue.repeat()
    await flush()
    expect([server.posts.length, queue.phase]).toEqual([2, 'waiting'])

    sleepUntil(40 * 60_000)
    await wait(5000)

    expect([server.posts.length, queue.phase, queue.expired]).toEqual([2, 'unknown', true])
  })

  it('offers no repeat when the outcome is known to be uncertain only afterwards', async () => {
    server.replies = ['never']
    const queue = media(photos(1))
    await sendAll(queue)

    sleepUntil(40 * 60_000)
    await wait(30_000)

    expect([queue.phase, queue.expired]).toEqual(['unknown', true])
  })

  it('notices them when asked, as the dialog does when the device wakes', async () => {
    const queue = await lost()

    sleepUntil(25 * 60_000 - 1)
    queue.checkAge()
    expect(queue.expired).toBe(false)
    sleepUntil(25 * 60_000)
    queue.checkAge()

    expect(queue.expired).toBe(true)
  })

  it('has nothing to notice after a refused send', async () => {
    server.replies = [refused(403, 'forbidden')]
    const queue = media(photos(1))
    await sendAll(queue)

    sleepUntil(40 * 60_000)
    queue.checkAge()

    expect(queue.expired).toBe(false)
  })
})

describe('closing and leaving', () => {
  it('before the send: aborts what runs and removes what is uploaded, once', async () => {
    const queue = media(photos(4))
    void queue.send()
    await flush()
    open()[0]!.ok()
    await flush()
    const running = open()
    expect(running).toHaveLength(2)

    queue.close()
    queue.close()
    await flush()

    expect(running.map((x) => x.aborted)).toEqual([true, true])
    expect(server.removals).toEqual([{ url: `${BASE}/media`, receipts: ['r-p1.jpg'], keepalive: false }])
    expect([server.posts.length, FakeXhr.all.length]).toEqual([0, 3])
  })

  it('removes nothing when nothing was uploaded', async () => {
    media(photos(2)).close()
    await flush()

    expect(server.removals).toHaveLength(0)
  })

  it('removes with keepalive when the page is left', async () => {
    server.replies = [refused(403, 'forbidden')]
    const queue = media(photos(2))
    await sendAll(queue)

    queue.close(true)
    await flush()

    expect(server.removals).toEqual([{ url: `${BASE}/media`, receipts: ['r-p1.jpg', 'r-p2.jpg'], keepalive: true }])
  })

  it('removes a single file that is taken out after it was uploaded', async () => {
    server.replies = [refused(403, 'forbidden')]
    const queue = media(photos(2))
    await sendAll(queue)

    queue.remove(queue.items[0]!.id)
    await flush()

    expect(server.removals.map((r) => r.receipts)).toEqual([['r-p1.jpg']])
  })

  it('only logs a removal that fails', async () => {
    server.removalFails = true
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    server.replies = [refused(403, 'forbidden')]
    const queue = media(photos(1))
    await sendAll(queue)

    queue.close()
    await flush()

    expect(server.removals).toHaveLength(1)
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls)).not.toContain('r-p1')
  })

  it.each([
    ['while the send runs', ['never'] as Reply[], 0],
    ['after a lost answer', [new TypeError('offline')] as Reply[], 0],
    ['after a 503', [refused(503, 'chat_unavailable')] as Reply[], 0],
    ['after a lost answer followed by a 403', [new TypeError('offline'), refused(403, 'forbidden')] as Reply[], 1],
    ['after the send succeeded', [] as Reply[], 0],
  ])('%s: removes nothing', async (_, answers, repeats) => {
    server.replies = answers
    const queue = media(photos(2))
    await sendAll(queue)
    for (let i = 0; i < repeats; i++) {
      void queue.repeat()
      await flush()
    }

    queue.close(true)
    queue.remove(queue.items[0]!.id)
    await wait(60_000)

    expect(server.removals).toHaveLength(0)
  })

  it('in the wait before a repeat: ends the repeats and removes, as after a refusal', async () => {
    server.replies = [refused(429, 'rate_limited', { 'Retry-After': '5' })]
    const queue = media(photos(1))
    await sendAll(queue)

    queue.close()
    await wait(60_000)

    expect([server.posts.length, server.removals.length]).toEqual([1, 1])
  })

  it('in the wait of an uncertain send: ends the repeats and removes nothing', async () => {
    server.replies = [new TypeError('offline'), refused(429, 'rate_limited', { 'Retry-After': '5' })]
    const queue = media(photos(1))
    await sendAll(queue)
    void queue.repeat()
    await flush()
    expect([queue.phase, queue.uncertain]).toEqual(['waiting', true])

    queue.close()
    await wait(60_000)

    expect([server.posts.length, server.removals.length]).toEqual([2, 0])
  })

  it('holds the send back while the person is asked, and goes on when the answer is to stay', async () => {
    const queue = media(photos(1))
    void queue.send()
    queue.hold()
    await finishUploads()
    expect(server.posts).toHaveLength(0)

    queue.release()
    await flush()

    expect([server.posts.length, queue.phase]).toEqual([1, 'sent'])
  })

  it('sends nothing when the answer is to discard', async () => {
    const queue = media(photos(1))
    void queue.send()
    queue.hold()
    await finishUploads()

    queue.close()
    queue.release()
    await flush()

    expect([server.posts.length, server.removals.length]).toEqual([0, 1])
  })

  it('does not upload a photo that was still being drawn when the dialog closed', async () => {
    let drawn!: () => void
    prepare.mockImplementationOnce(
      (chosen) => new Promise((resolve) => (drawn = () => resolve({ file: chosen }))),
    )
    const queue = media(photos(1))
    void queue.send()
    await flush()

    queue.close()
    drawn()
    await flush()

    expect(FakeXhr.all).toHaveLength(0)
  })
})
