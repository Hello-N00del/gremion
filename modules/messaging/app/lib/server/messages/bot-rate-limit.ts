// Synapse limits how fast one account makes rooms and sends events, the kick that takes a member out included. The
// account the app works with (the admin bot, one per homeserver) does both for every customer, so it is taken out of
// these limits with the admin API's per-user override. Ordinary accounts and the server's settings stay as they are.
// The chat server stores the override; it is asked for before the first room or removal of a process, and again
// after a 429.

const TIMEOUT_MS = 5000

// One request per homeserver and token; kept while it runs and after it succeeded.
const asked = new Map<string, Promise<void>>()

const keyOf = (baseUrl: string, token: string) => `${baseUrl}\n${token}`

async function setOverride(baseUrl: string, token: string): Promise<void> {
  const call = async (path: string, init: RequestInit = {}): Promise<unknown> => {
    const res = await fetch(baseUrl + path, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (!res.ok) throw new Error(`Synapse answered ${res.status} to ${init.method ?? 'GET'} ${path}`)
    return res.json()
  }
  // the account of the token, whatever the configuration calls it
  const { user_id: userId } = (await call('/_matrix/client/v3/account/whoami')) as { user_id?: unknown }
  if (typeof userId !== 'string' || userId === '') throw new Error('Synapse did not say which account the token is of')
  await call(`/_synapse/admin/v1/users/${encodeURIComponent(userId)}/override_ratelimit`, {
    method: 'POST',
    // zero for both switches the limits of this account off
    body: JSON.stringify({ messages_per_second: 0, burst_count: 0 })
  })
}

/** Takes the account of `token` out of the rate limits. Never throws: without it the work goes on, limited. */
export function liftBotRateLimit(baseUrl: string, token: string): Promise<void> {
  const key = keyOf(baseUrl, token)
  let request = asked.get(key)
  if (!request) {
    request = setOverride(baseUrl, token).catch((err: unknown) => {
      asked.delete(key)
      console.error(`[chat] the rate limit of the chat bot account was not lifted: ${err instanceof Error ? err.message : String(err)}`)
    })
    asked.set(key, request)
  }
  return request
}

/** The time a 429 asks to wait, in milliseconds: `retry_after_ms` of the body, else the Retry-After header in seconds. */
export function retryAfterMs(res: Response, body: { retry_after_ms?: unknown }): number | undefined {
  const ms = body.retry_after_ms
  if (typeof ms === 'number' && ms >= 0) return ms
  const seconds = res.headers.get('retry-after')
  return seconds !== null && /^\d+$/.test(seconds) ? Number(seconds) * 1000 : undefined
}

/** After a 429: the next room or removal asks for the override again. */
export function forgetBotRateLimit(baseUrl: string, token: string): void {
  asked.delete(keyOf(baseUrl, token))
}

export function __resetBotRateLimitForTests(): void {
  asked.clear()
}
