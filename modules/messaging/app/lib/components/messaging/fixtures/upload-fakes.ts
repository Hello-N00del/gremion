// Stand-ins for the two routes a message with files is made with, for the tests of the queue, the dialog and the
// page: XMLHttpRequest for the uploads, and the answers fetch gives to the send and to the removal.

export class FakeXhr {
  static all: FakeXhr[] = []
  /** The uploads that still wait for an answer. */
  static open = () => FakeXhr.all.filter((xhr) => !xhr.answered && !xhr.aborted)

  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  method = ''
  url = ''
  form!: FormData
  status = 0
  responseText = ''
  aborted = false
  answered = false
  #headers: Record<string, string> = {}

  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  send(form: FormData) {
    this.form = form
    FakeXhr.all.push(this)
  }
  abort() {
    this.aborted = true
    this.onabort?.()
  }
  getResponseHeader(name: string) {
    return this.#headers[name] ?? null
  }
  get name() {
    return (this.form.get('file') as File).name
  }
  answer(status: number, body: unknown, headers: Record<string, string> = {}) {
    this.answered = true
    this.status = status
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body)
    this.#headers = headers
    this.onload?.()
  }
  ok(receipt = `r-${this.name}`) {
    this.answer(200, { success: true, data: { receipt, name: this.name, type: 'image/jpeg', size: 1 } })
  }
  refuse(status: number, error: string, headers?: Record<string, string>) {
    this.answer(status, { success: false, error }, headers)
  }
  /** The connection is lost. */
  lose() {
    this.answered = true
    this.onerror?.()
  }
}

/** What the send answers: an answer, a failure of the network, or nothing at all. */
export type Reply = Response | Error | 'never'

const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers })
export const sent = () => json(200, { success: true, data: { eventId: '$m:matrix.test' } })
export const refused = (status: number, error: string, headers?: Record<string, string>) =>
  json(status, { success: false, error }, headers)

/** The send (POST .../files) and the removal (DELETE .../media). `replies` are used in order, then success. */
export function fakeFiles() {
  const server = {
    replies: [] as Reply[],
    posts: [] as { url: string; body: string; init: RequestInit }[],
    removals: [] as { url: string; receipts: string[]; keepalive: boolean }[],
    removalFails: false,
    async fetch(url: string, init: RequestInit): Promise<Response> {
      if (init.method === 'DELETE') {
        server.removals.push({ url, receipts: JSON.parse(init.body as string).receipts, keepalive: init.keepalive === true })
        if (server.removalFails) throw new TypeError('offline')
        return json(200, { success: true, data: { failed: 0 } })
      }
      server.posts.push({ url, body: init.body as string, init })
      const reply = server.replies.shift() ?? sent()
      if (reply === 'never') return new Promise<Response>(() => {})
      if (reply instanceof Error) throw reply
      return reply
    },
  }
  return server
}
