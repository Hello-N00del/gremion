import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { hasRole, Role } from '$lib/auth'
import { resolveNewsletterBackendOr503 } from '$lib/server/newsletter/backend/resolve'
import type { NewsletterBackendPort } from '$lib/server/newsletter/backend/port'
import { NewsletterNoAnswerError, NewsletterServiceError } from '$lib/server/newsletter/backend/service-client'
import { outcomeUnknown, statusAfterRefusal } from '$lib/server/newsletter/service-answers'
import { writeAuditEntry } from '$lib/server/audit-db'
import { z } from 'zod'
import { parseRouteId } from '$lib/server/newsletter/route-ids'

// The scheduler sends any row with scheduled_at <= now(), so scheduling is a deferred send-now.
const MIN_LEAD_MS = 5 * 60_000

// A time schedules a draft or moves a scheduled newsletter; null takes a scheduled one back to a draft.
const scheduleSchema = z.object({
  scheduled_at: z.string().datetime({ offset: true }).nullable(),
})

/** Too late: the answer names the status the newsletter has now, so the page can say what happened. */
function refused(action: 'schedule' | 'take back', status: string): Response {
  return json(
    { success: false, error: `Cannot ${action} newsletter with status '${status}'`, newsletter_status: status },
    { status: 409 }
  )
}

/** Audit entry for a change to the send time. A failed write is logged; the change stands. */
async function audit(userId: string, field: string, id: number, value: Record<string, unknown>): Promise<void> {
  try {
    await writeAuditEntry({ userId, field, oldValue: null, newValue: JSON.stringify(value) })
  } catch (auditErr) {
    console.error('[newsletter:schedule] audit write failed', { id, field, auditErr })
  }
}

async function takeBack(backend: NewsletterBackendPort, id: number, userId: string): Promise<Response> {
  const newsletter = await backend.getNewsletter(id)
  if (!newsletter) return json({ success: false, error: 'Not found' }, { status: 404 })
  // A draft is what was asked for: taken back by an earlier request.
  if (newsletter.status !== 'draft') {
    if (newsletter.status !== 'scheduled') return refused('take back', newsletter.status)
    try {
      await backend.updateNewsletter(id, { status: 'draft' })
      await audit(userId, 'newsletter_unscheduled', id, { newsletter_id: id })
    } catch (err) {
      if (err instanceof NewsletterNoAnswerError) return outcomeUnknown()
      // The service refuses a newsletter that is not scheduled any more: sending began, or someone
      // else took it back first.
      if (!(err instanceof NewsletterServiceError) || err.status !== 409) throw err
      const status = await statusAfterRefusal(backend, id, newsletter.status)
      if (status !== 'draft') return refused('take back', status)
    }
  }
  return json({ success: true, data: await backend.getNewsletter(id) })
}

export const POST: RequestHandler = async ({ request, params, locals }) => {
  if (!locals.user || !(hasRole(locals.user.roles, Role.ITAdmin) || hasRole(locals.user.roles, Role.CouncilAdmin))) {
    return json({ success: false, error: 'Forbidden' }, { status: 403 })
  }
  const id = parseRouteId(params.id)
  if (id === null) return json({ success: false, error: 'Not found' }, { status: 404 })
  const body = await request.json()
  const parsed = scheduleSchema.safeParse(body)
  if (!parsed.success) {
    return json({ success: false, error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 })
  }
  const requested = parsed.data.scheduled_at
  if (requested !== null && new Date(requested).getTime() < Date.now() + MIN_LEAD_MS) {
    return json({ success: false, error: 'scheduled_at must be at least 5 minutes in the future' }, { status: 400 })
  }
  const backend = resolveNewsletterBackendOr503()
  if (backend instanceof Response) return backend
  if (requested === null) return takeBack(backend, id, locals.user.id)
  const newsletter = await backend.getNewsletter(id)
  if (!newsletter) return json({ success: false, error: 'Not found' }, { status: 404 })
  if (!['draft', 'scheduled'].includes(newsletter.status)) return refused('schedule', newsletter.status)
  const scheduledAt = new Date(requested).toISOString()
  // The service takes ISO 8601. The audit entry below keeps its space-separated UTC form.
  const utc = scheduledAt.replace('T', ' ').replace('Z', '')
  try {
    await backend.updateNewsletter(id, { status: 'scheduled', scheduled_at: scheduledAt })
  } catch (err) {
    if (err instanceof NewsletterNoAnswerError) return outcomeUnknown()
    // The service refuses a newsletter whose sending has begun since it was read above.
    if (!(err instanceof NewsletterServiceError) || err.status !== 409) throw err
    const status = await statusAfterRefusal(backend, id, newsletter.status)
    return refused('schedule', status)
  }
  await audit(locals.user.id, 'newsletter_scheduled', id, { newsletter_id: id, scheduled_at: utc })
  return json({ success: true, data: await backend.getNewsletter(id) })
}
