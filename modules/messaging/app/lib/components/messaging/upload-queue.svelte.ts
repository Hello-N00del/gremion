// The files chosen for one message, without any markup: what is uploaded and when, how the message is sent and
// how that can end, and when uploads may be removed again. Nothing is uploaded before the send.
import { MAX_FILE_BYTES, MAX_FILES } from './attachment-rules'
import { isGif } from './is-gif'
import { prepareMedia, type PreparedMedia } from './shrink-photo'

export interface QueueItem {
  id: number
  /** The chosen file. */
  source: File
  /** Set once its bytes say it is a GIF. */
  gif?: boolean
  name: string
  size: number
  state: 'waiting' | 'shrinking' | 'uploading' | 'done' | 'failed'
  /** How much of the upload has gone, 0 to 100. */
  percent: number
  /** Why it failed. */
  code: string | null
}

/** "choosing": everything can be changed, also after a refused send. "waiting": the send is repeated in a
 *  moment. "unknown": the message may exist, so nothing can be changed. */
export type QueuePhase = 'choosing' | 'uploading' | 'sending' | 'waiting' | 'unknown' | 'sent'

/** The files that can never be taken, whatever is tried again. */
export const FINAL_CODES: ReadonlySet<string> = new Set(['file_too_large', 'file_empty', 'type_not_allowed', 'unreadable'])

// Two at once, each drawn directly before its upload, so that at most two large pictures are in memory.
const AT_ONCE = 2
const REPEATS = 5
const SEND_DEADLINE_MS = 30_000
// The chat server remembers a send id for at least 30 minutes.
const REPEAT_UNTIL_MS = 25 * 60_000
// An upload receipt is valid for 60 minutes.
const RECEIPT_STALE_MS = 59 * 60_000

type Answer = { sent: true } | { refused: string; after: number } | null

type Uploaded = { receipt: string } | { code: string; after: number }

/** Seconds of a Retry-After header as milliseconds. */
const pause = (header: string | null, seconds: number) => (Number(header) || seconds) * 1000

function postFile(url: string, form: FormData, started: (xhr: XMLHttpRequest) => void, progress: (percent: number) => void) {
  return new Promise<Uploaded>((resolve) => {
    const xhr = new XMLHttpRequest()
    const lost = () => resolve({ code: 'connection', after: 0 })
    xhr.open('POST', url)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) progress(Math.floor((e.loaded * 100) / e.total))
    }
    xhr.onerror = lost
    xhr.onabort = lost
    xhr.onload = () => {
      let body: { success?: boolean; error?: string; data?: { receipt?: unknown } } | null = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        // an answer of something between the page and the app
      }
      const receipt = body?.data?.receipt
      if (xhr.status === 200 && body?.success && typeof receipt === 'string') return resolve({ receipt })
      const code = body?.error ?? (xhr.status === 413 ? 'file_too_large' : 'failed')
      resolve({ code, after: pause(xhr.getResponseHeader('Retry-After'), 2) })
    }
    started(xhr)
    xhr.send(form)
  })
}

export class UploadQueue {
  items = $state<QueueItem[]>([])
  phase = $state<QueuePhase>('choosing')
  text = $state('')
  /** More files were chosen than one message takes. */
  truncated = $state(false)
  /** Why the last send was refused. */
  refusal = $state<string | null>(null)
  /** No answer told whether the message was sent. It stays so until a repeat succeeds. */
  uncertain = $state(false)
  /** Too long ago for a repeat. */
  expired = $state(false)

  readonly #base: string
  #nextId = 0
  #closed = false
  // A message may hold the uploaded files. From the moment a send goes out, until it is refused with no
  // uncertain attempt before. Only while this is false are uploads removed (#remove).
  #held = false
  #receipts = new Map<number, { receipt: string; at: number }>()
  #requests = new Set<XMLHttpRequest>()
  #wakers = new Set<() => void>()
  #asked: Promise<void> | null = null
  #answer: (() => void) | null = null
  // The last send as it went out, and the id that belongs to exactly this content.
  #send: { content: string; body: string } | null = null
  // When the first attempt went out that the chat server may remember, and the timer that ends the offer.
  #since: number | undefined
  #expiry: ReturnType<typeof setTimeout> | undefined
  #uploadedAgain = false

  constructor(
    roomId: string,
    readonly kind: 'media' | 'file',
    files: File[],
    text: string,
  ) {
    this.#base = `/api/messages/rooms/${encodeURIComponent(roomId)}`
    this.text = text
    this.add(files)
  }

  get done(): number {
    return this.items.filter((item) => item.state === 'done').length
  }

  get failed(): boolean {
    return this.items.some((item) => item.state === 'failed')
  }

  /** Uploads or the send run. */
  get running(): boolean {
    return this.phase === 'uploading' || this.phase === 'sending' || this.phase === 'waiting'
  }

  add(files: File[]) {
    if (this.phase !== 'choosing') return
    const free = (this.kind === 'media' ? MAX_FILES : 1) - this.items.length
    this.truncated = this.kind === 'media' && files.length > free
    for (const source of files.slice(0, free)) {
      // A photo gets smaller when it is drawn, so its size says nothing yet.
      const asItIs = this.kind === 'file' || source.type.startsWith('video/')
      const code = source.size === 0 ? 'file_empty' : asItIs && source.size > MAX_FILE_BYTES ? 'file_too_large' : null
      const state = code ? 'failed' : 'waiting'
      const id = this.#nextId++
      this.items.push({ id, source, name: source.name, size: source.size, state, percent: 0, code })
      if (this.kind === 'media') void this.#markGif(id, source)
    }
  }

  /** A GIF is sent as it is, and known by its bytes, as the upload knows it. */
  async #markGif(id: number, source: File) {
    // A file that cannot be read any more says so when it is uploaded.
    const gif = await isGif(source).catch(() => false)
    const item = this.items.find((entry) => entry.id === id)
    if (gif && item) item.gif = true
  }

  remove(id: number) {
    if (this.phase !== 'choosing') return
    const receipt = this.#receipts.get(id)?.receipt
    this.#receipts.delete(id)
    this.items = this.items.filter((item) => item.id !== id)
    this.truncated = false
    if (receipt) this.#remove([receipt], false)
  }

  async send(): Promise<void> {
    if (this.phase !== 'choosing' || this.items.length === 0 || this.failed) return
    await this.#run()
  }

  /** Takes up the send again with this file, and with every other one that had no connection. */
  async retry(id: number): Promise<void> {
    if (this.phase !== 'choosing') return
    for (const item of this.items) {
      if (item.state === 'failed' && (item.id === id || item.code === 'connection') && !FINAL_CODES.has(item.code!)) {
        Object.assign(item, { state: 'waiting', code: null, percent: 0 })
      }
    }
    await this.#run()
  }

  /** Whether it is too long ago for a repeat, by the clock: a sleeping device holds the timers of a page back.
   *  Asked before each repeat, and by the page when it wakes. */
  checkAge(): boolean {
    if (this.#since !== undefined && Date.now() - this.#since >= REPEAT_UNTIL_MS) this.expired = true
    return this.expired
  }

  /** The same send once more, after an uncertain one. */
  async repeat(): Promise<void> {
    if (this.phase !== 'unknown' || this.checkAge()) return
    // At once, so that a second call starts nothing.
    this.phase = 'sending'
    await this.#deliver()
  }

  /** The person is asked whether to discard: the message does not go out meanwhile. */
  hold() {
    this.#asked ??= new Promise((resolve) => (this.#answer = resolve))
  }

  async #stayed() {
    while (this.#asked) await this.#asked
  }

  release() {
    this.#answer?.()
    this.#asked = null
    this.#answer = null
  }

  /** Ends everything that is still to come and removes what may be removed. */
  close(leaving = false) {
    if (this.#closed) return
    this.#closed = true
    this.#forgetExpiry()
    for (const xhr of this.#requests) xhr.abort()
    for (const wake of this.#wakers) wake()
    this.release()
    this.#remove([...this.#receipts.values()].map((upload) => upload.receipt), leaving)
  }

  #forgetExpiry() {
    clearTimeout(this.#expiry)
    this.#expiry = undefined
    this.#since = undefined
    this.expired = false
  }

  /** The one place where uploads are removed. */
  #remove(receipts: string[], leaving: boolean) {
    if (this.#held || receipts.length === 0) return
    fetch(`${this.#base}/media`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ receipts }),
      keepalive: leaving,
    })
      .then((res) => {
        if (!res.ok) console.error('[messages] removing uploads failed', { status: res.status })
      })
      .catch((err) => console.error('[messages] removing uploads failed', { error: err instanceof Error ? err.name : 'unknown' }))
  }

  #sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer)
        this.#wakers.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, ms)
      this.#wakers.add(wake)
    })
  }

  async #run() {
    this.phase = 'uploading'
    this.refusal = null
    this.#uploadedAgain = false
    await this.#deliver()
  }

  async #upload(item: QueueItem) {
    const fail = (code: string) => Object.assign(item, { state: 'failed', code })
    let prepared: PreparedMedia | null = { file: item.source }
    if (this.kind === 'media') {
      item.state = 'shrinking'
      prepared = await prepareMedia(item.source)
      if (this.#closed) return
      if (!prepared) return fail('unreadable')
    }
    const { file, width, height } = prepared
    if (file.size > MAX_FILE_BYTES) return fail('file_too_large')

    for (let repeats = 0; ; repeats++) {
      Object.assign(item, { state: 'uploading', percent: 0 })
      const form = new FormData()
      form.append('file', file, file.name)
      if (width && height) {
        form.append('width', String(width))
        form.append('height', String(height))
      }
      // The bytes of a WebM file do not say whether it holds sound only.
      if (file.type === 'audio/webm') form.append('claim', 'audio')
      let request: XMLHttpRequest | undefined
      const answer = await postFile(
        `${this.#base}/media`,
        form,
        (xhr) => this.#requests.add((request = xhr)),
        (percent) => (item.percent = percent),
      )
      this.#requests.delete(request!)
      if (this.#closed) return
      if ('receipt' in answer) {
        this.#receipts.set(item.id, { receipt: answer.receipt, at: Date.now() })
        item.state = 'done'
        return
      }
      if ((answer.code !== 'busy' && answer.code !== 'rate_limited') || repeats === REPEATS) return fail(answer.code)
      await this.#sleep(answer.after)
      if (this.#closed) return
    }
  }

  async #uploadWaiting() {
    const next = () => this.items.find((item) => item.state === 'waiting')
    const worker = async () => {
      for (let item = next(); item && !this.#closed; item = next()) {
        item.state = 'uploading'
        await this.#upload(item)
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, worker))
  }

  /** The body of the send: a repeat of the same files and text keeps its id, anything else gets a new one. */
  #body(): string {
    const receipts = this.items.map((item) => this.#receipts.get(item.id)!.receipt)
    const text = this.text.trim()
    const content = JSON.stringify([receipts, text])
    if (this.#send?.content !== content) {
      const body = JSON.stringify({ receipts, text, sendId: crypto.randomUUID(), asFile: this.kind === 'file' })
      this.#send = { content, body }
    }
    return this.#send.body
  }

  async #post(body: string): Promise<Answer> {
    const request = fetch(`${this.#base}/files`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
      .then(async (res): Promise<Answer> => {
        const answer = await res.json().catch(() => null)
        if (res.ok && answer?.success) return { sent: true }
        if (res.status < 400 || res.status >= 500) return null
        return { refused: answer?.error ?? 'failed', after: pause(res.headers.get('Retry-After'), 5) }
      })
      .catch(() => null)
    // The request is not aborted: it may still arrive.
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<null>((resolve) => (timer = setTimeout(resolve, SEND_DEADLINE_MS, null)))
    const answer = await Promise.race([request, deadline])
    clearTimeout(timer)
    return answer
  }

  // Uploads what waits and sends, or repeats an uncertain send. A repeat sends the very same body: the chat
  // server answers a repeated send id with the first message, so a change would be lost while the page reports
  // success.
  async #deliver() {
    for (let repeats = 0; ; ) {
      if (!this.uncertain) await this.#uploadWaiting()
      await this.#stayed()
      if (this.#closed) return
      // Also after a wait before a repeat: the device may have slept through it.
      if (this.uncertain && this.checkAge()) {
        this.phase = 'unknown'
        return
      }
      if (!this.uncertain && (this.failed || this.items.length === 0)) {
        this.phase = 'choosing'
        return
      }
      const body = this.uncertain ? this.#send!.body : this.#body()
      this.phase = 'sending'
      this.#held = true
      // From the first attempt that the chat server may remember.
      this.#since ??= Date.now()
      this.#expiry ??= setTimeout(() => (this.expired = true), REPEAT_UNTIL_MS)
      const answer = await this.#post(body)
      if (this.#closed) return
      if (answer && 'sent' in answer) {
        this.phase = 'sent'
        this.#forgetExpiry()
        return
      }
      if (!answer) {
        this.uncertain = true
        this.checkAge()
        this.phase = 'unknown'
        return
      }
      // A refusal says that there is no message, but only of the attempt it answers.
      if (!this.uncertain) {
        this.#held = false
        this.#forgetExpiry()
      }
      if (answer.refused === 'rate_limited' && repeats < REPEATS) {
        repeats++
        this.phase = 'waiting'
        await this.#sleep(answer.after)
        continue
      }
      if (this.uncertain) {
        this.phase = 'unknown'
        return
      }
      if (answer.refused === 'upload_expired' && !this.#uploadedAgain) {
        this.#uploadedAgain = true
        this.#forgetExpired()
        this.phase = 'uploading'
        continue
      }
      this.refusal = answer.refused
      this.phase = 'choosing'
      return
    }
  }

  /** Puts the files whose receipts have expired back to waiting and removes their old uploads. The answer does
   *  not name them: they are the old ones, or all of them when none looks old from here. */
  #forgetExpired() {
    const old = this.items.filter((item) => Date.now() - this.#receipts.get(item.id)!.at >= RECEIPT_STALE_MS)
    const stale = old.length > 0 ? old : this.items
    const receipts = stale.map((item) => this.#receipts.get(item.id)!.receipt)
    for (const item of stale) {
      this.#receipts.delete(item.id)
      Object.assign(item, { state: 'waiting', percent: 0 })
    }
    this.#remove(receipts, false)
  }
}
