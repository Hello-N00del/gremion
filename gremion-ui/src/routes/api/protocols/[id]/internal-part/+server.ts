import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { writeInternalPart, type InternalPartWrite } from '$lib/server/protocols/protocol-internal-db'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { INTERNAL_PART_MAX } from '$lib/governance/internal-part'
import { currentIntlTag } from '$lib/i18n/format'
import { m } from '$lib/i18n/paraglide/messages.js'

function requireAdmin(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  if (!hasRole(user.roles, Role.CouncilAdmin)) throw error(403, m['api.adminsOnly']())
  return user
}

// Saves the internal part of minutes that are a draft. The text is written nowhere else, so
// a failure is reported without it.
export async function PUT(event: RequestEvent) {
  requireAdmin(event)
  requireUuidParams(event, 'id')
  const body: unknown = await event.request.json().catch(() => null)
  const text = (body as { text?: unknown } | null)?.text
  // U+0000 cannot be stored
  if (typeof text !== 'string' || text.includes('\u0000')) throw error(400, m['api.invalidRequest']())
  if (text.length > INTERNAL_PART_MAX) {
    throw error(400, m['api.internalPartTooLong']({ max: INTERNAL_PART_MAX.toLocaleString(currentIntlTag()) }))
  }

  let written: InternalPartWrite
  try {
    written = await writeInternalPart(event.params.id!, text)
  } catch (e) {
    // the database's own error can carry what was sent: only its code goes on to the log
    const { code } = e as { code?: unknown }
    throw new Error(`[protocols/internal-part] not saved: ${typeof code === 'string' ? code : 'unknown'}`)
  }
  if (written.refused !== null) {
    if (written.refused === 'missing') throw error(404, m['api.minutesNotFound']())
    throw error(403, m['api.internalPartOnlyDraft']())
  }
  return json({ internalPart: written.internalPart })
}
