// Whether a removal failed only because what it removes is not there (any more). The removal outbox and the teardown of a
// shared resource both pass such a failure over.
export function isNotFound(err: unknown): boolean {
  const s = err as { status?: number; statusCode?: number; response?: { status?: number } }
  const code = s?.status ?? s?.statusCode ?? s?.response?.status
  if (code === 404) return true
  const msg = String((err as Error)?.message ?? '')
  // Infra/transport/misconfig failures must NEVER be classified as "already gone":
  // ENOTFOUND/EAI_AGAIN etc. contain "notfound"-ish substrings; KC's "Realm not found."
  // means misconfiguration, not a deleted membership.
  if (/getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|fetch failed|realm/i.test(msg)) return false
  // \b prevents matching inside single-word codes like ENOTFOUND (reviewer-verified).
  return /\bnot[ _-]?found\b/i.test(msg) || /already (gone|absent)/i.test(msg)
}
