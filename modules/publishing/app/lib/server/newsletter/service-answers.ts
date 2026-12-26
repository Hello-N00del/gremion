// What the newsletter routes answer when the service cannot say how things stand.
import { json } from '@sveltejs/kit'
import type { NewsletterBackendPort } from './backend/port'

/** A change the service did not answer in time: it may still happen, so the answer promises neither way. */
export function outcomeUnknown(): Response {
  return json(
    {
      success: false,
      error: 'The newsletter service did not answer in time: the outcome is not known. Read the newsletter again before repeating.',
      outcome_unknown: true,
    },
    { status: 503 },
  )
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
