// The stream of new chat events (/api/messages/sync) of this browser tab. The chat page and a running call
// both listen to it; there is one connection while at least one of them does.

export interface ChatStreamListener {
  open?(): void
  error?(): void
  /** The server says its own sync failed; it closes the stream and the browser opens it again. */
  syncError?(): void
  /** One batch, as sent. `first` on the first batch of a stream: what happened before it is not in it. */
  message?(data: string, first: boolean): void
}

const URL = '/api/messages/sync'
// The browser gives a stream up for good when the server refuses it (a release, a sign-in that ran out).
// It does not say which of the two, so the wait doubles with every refusal in a row.
const REOPEN_AFTER_MS = 10_000
const REOPEN_AT_LEAST_EVERY_MS = 300_000

const listeners = new Set<ChatStreamListener>()
const observers = new Set<(data: string) => void>()
let source: EventSource | null = null
let reopen: ReturnType<typeof setTimeout> | null = null
let wait = REOPEN_AFTER_MS

function close(): void {
  if (reopen !== null) clearTimeout(reopen)
  reopen = null
  source?.close()
  source = null
}

function open(): void {
  if (typeof EventSource === 'undefined') return
  const stream = new EventSource(URL)
  source = stream
  let first = true
  stream.onopen = () => {
    first = true
    wait = REOPEN_AFTER_MS
    for (const l of listeners) l.open?.()
  }
  stream.onerror = () => {
    for (const l of listeners) l.error?.()
    // 2 = CLOSED: no reconnect of the browser's own will follow
    if (stream.readyState !== 2 || source !== stream || reopen !== null) return
    reopen = setTimeout(() => {
      close()
      open()
    }, wait)
    wait = Math.min(wait * 2, REOPEN_AT_LEAST_EVERY_MS)
  }
  stream.addEventListener('sync-error', () => {
    for (const l of listeners) l.syncError?.()
  })
  stream.onmessage = (e: MessageEvent<string>) => {
    const wasFirst = first
    first = false
    for (const l of listeners) l.message?.(e.data, wasFirst)
    for (const observe of observers) observe(e.data)
  }
}

/**
 * Listens to the stream; the returned function leaves it. With `fresh`, a stream that already runs is
 * started anew, so that the newcomer gets a first batch.
 */
export function joinChatStream(listener: ChatStreamListener, { fresh = false } = {}): () => void {
  listeners.add(listener)
  if (fresh) close()
  if (!source) open()
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    close()
    wait = REOPEN_AFTER_MS
  }
}

/** Sees the batches while somebody else holds a stream open; it opens none. */
export function observeChatStream(observe: (data: string) => void): () => void {
  observers.add(observe)
  return () => {
    observers.delete(observe)
  }
}
