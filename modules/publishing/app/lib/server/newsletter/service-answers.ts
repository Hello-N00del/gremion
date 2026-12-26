// What the newsletter routes answer when the service cannot say how things stand.
import { json } from '@sveltejs/kit'
import type { NewsletterBackendPort } from './backend/port'

/**
 * A change the service did not answer in time: it may still happen, so the answer promises neither way. It is
 * logged here, for every caller: no audit entry is written for it.
 */
export function outcomeUnknown(action: 'send now' | 'schedule' | 'take back', id: number, err: unknown): Response {
  console.error('[newsletter] the service did not answer in time, the outcome is not known', { action, id, err })
  return json(
    {
      success: false,
      error: 'The newsletter service did not answer in time: the outcome is not known. Read the newsletter again before repeating.',
      outcome_unknown: true,
    },
    { status: 503 },
  )
}

/** The answer to a change the service accepted: a success also when the newsletter cannot be read again (`data` is null then). */
export async function changed(backend: NewsletterBackendPort, id: number): Promise<Response> {
  let data = null
  try {
    data = await backend.getNewsletter(id)
  } catch (err) {
    console.error('[newsletter] reading a newsletter again after a change failed', { id, err })
  }
  return json({ success: true, data })
}

/**
 * The status to name after the service refused a change: the newsletter is read again, and where that fails the
 * status read before stands in. A failed read never turns the refusal into another error.
 */
export async function statusAfterRefusal(backend: NewsletterBackendPort, id: number, before: string): Promise<string> {
  try {
    return (await backend.getNewsletter(id))?.status ?? before
  } catch (err) {
    console.error('[newsletter] reading a newsletter again after a refusal failed', { id, err })
    return before
  }
}
