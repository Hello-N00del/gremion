// GET / POST /api/calendar/automations/minutes/protocol/[id]
//
// The dates a PUBLISHED protocol names, offered to the people who may approve
// minutes: a CouncilAdmin or a voting member of the body. GET lists them and
// says which are already in the calendar; POST writes the ones the person
// confirmed. Publishing never calls this route, so it cannot fail because of
// the calendar. The text, the task due dates and the body are read from the
// stored protocol, never from the request; the person chooses the title and
// the place, which everybody who may see the committee's dates can read in the
// calendar (lib/server/calendar/event-visibility.ts).
//
// Each date has its own external id (`<protocol id>:<key>`). The route looks it
// up before writing and skips a date that is there, so a retry after an attempt
// that stopped half way writes only the rest. This is a check in the app, not a
// unique constraint in the database. Existing events are never changed or
// removed.
//
// GET  → { success: true, data: { candidates: [{ key, kind, startAt, endAt,
//          allDay, doubt, location, context, added }], more } }
// POST { events: [{ key, title, location? }] }
//      → { success: true, data: { created, skipped } }

import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { getProtocol, isVotingMemberOfBody, listActionItems, type Protocol } from '$lib/server/protocols/protocol-db'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { resolveCalendarBackendOr503 } from '$lib/server/calendar/backend/resolve'
import { minutesCandidates } from '$lib/server/calendar/calendar-automations'
import { m } from '$lib/i18n/paraglide/messages.js'

const bodySchema = z.object({
  events: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        title: z.string().trim().min(1).max(500),
        location: z.string().trim().max(500).nullable().default(null),
      }),
    )
    .min(1)
    .max(50)
    .refine((events) => new Set(events.map((e) => e.key)).size === events.length),
})

// Protocols whose dates are being written right now. Looking an event up and
// creating it are two calls; this keeps two confirmations in one app process
// from both passing the lookup.
const writing = new Set<string>()

async function requireOffer(event: RequestEvent): Promise<{ protocol: Protocol; userId: string }> {
  const session = await event.locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  requireUuidParams(event, 'id')

  const protocol = await getProtocol(event.params.id!)
  // Someone who may not take over dates gets the same answer whether or not the protocol exists.
  const allowed =
    hasRole(user.roles, Role.CouncilAdmin) ||
    (protocol !== null && (await isVotingMemberOfBody(protocol.committee_id, user.id)))
  if (!allowed) throw error(403, m['api.minutesDatesNotEligible']())
  if (!protocol) throw error(404, m['api.minutesNotFound']())
  if (protocol.status !== 'published') throw error(409, m['api.minutesDatesNotPublished']())
  return { protocol, userId: user.id }
}

async function offeredBy(protocol: Protocol): Promise<ReturnType<typeof minutesCandidates>> {
  return minutesCandidates({
    bodyHtml: protocol.body_html,
    meetingDate: protocol.meeting_date,
    actionItems: await listActionItems(protocol.id),
    now: new Date(),
  })
}

const externalIdOf = (protocolId: string, key: string) => `${protocolId}:${key}`

export const GET: RequestHandler = async (event) => {
  const { protocol } = await requireOffer(event)
  const backend = resolveCalendarBackendOr503()
  if (backend instanceof Response) return backend

  const { candidates: offered, more } = await offeredBy(protocol)
  let existing: unknown[]
  try {
    existing = await Promise.all(
      offered.map((c) => backend.findEventByExternalId('minutes', externalIdOf(protocol.id, c.key))),
    )
  } catch (e) {
    console.error('[calendar/minutes-dates] lookup failed:', e)
    throw error(503, m['api.minutesDatesCalendarFailed']())
  }

  const candidates = offered.map((c, i) => ({
    ...c,
    startAt: c.startAt.toISOString(),
    endAt: c.endAt?.toISOString() ?? null,
    added: Boolean(existing[i]),
  }))
  return json({ success: true, data: { candidates, more } })
}

export const POST: RequestHandler = async (event) => {
  const { protocol, userId } = await requireOffer(event)
  const backend = resolveCalendarBackendOr503()
  if (backend instanceof Response) return backend

  const parsed = bodySchema.safeParse(await event.request.json().catch(() => null))
  if (!parsed.success) throw error(400, m['api.invalidRequest']())

  const offered = new Map((await offeredBy(protocol)).candidates.map((c) => [c.key, c]))
  const chosen = parsed.data.events.map((wanted) => {
    const candidate = offered.get(wanted.key)
    if (!candidate) throw error(400, m['api.minutesDatesChanged']())
    return { candidate, title: wanted.title, location: wanted.location || null }
  })

  // No await between the check and the claim.
  if (writing.has(protocol.id)) throw error(409, m['api.minutesDatesBusy']())
  writing.add(protocol.id)
  try {
    const types = await backend.listEventTypes()
    const meetingTypeId = types.find((t) => t.name === 'Treffen')?.id ?? null
    const deadlineTypeId = types.find((t) => t.name === 'Frist')?.id ?? null

    let created = 0
    for (const { candidate, title, location } of chosen) {
      const externalId = externalIdOf(protocol.id, candidate.key)
      if (await backend.findEventByExternalId('minutes', externalId)) continue
      await backend.createEvent({
        title,
        description: null,
        location,
        startAt: candidate.startAt,
        endAt:
          candidate.endAt ??
          (candidate.allDay ? candidate.startAt : new Date(candidate.startAt.getTime() + 60 * 60 * 1000)),
        allDay: candidate.allDay,
        eventTypeId: candidate.kind === 'deadline' ? deadlineTypeId : meetingTypeId,
        isMultiCommittee: false,
        createdBy: userId,
        source: 'minutes',
        externalId,
        committeeIds: [protocol.committee_id],
        recurrence: null,
      })
      created++
    }
    return json({ success: true, data: { created, skipped: chosen.length - created } })
  } catch (e) {
    console.error('[calendar/minutes-dates] writing failed:', e)
    // Nothing is removed: a retry skips what was stored and writes the rest.
    throw error(503, m['api.minutesDatesCalendarFailed']())
  } finally {
    writing.delete(protocol.id)
  }
}
