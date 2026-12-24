// Which buttons of a row of the pending list the server would answer with a refusal: taking back as invite.ts `endInvite` asks, sending again
// as its `checkChoices` and `applyChoices` ask. A key is there only to take a button away, and what cannot be told (a write whose answer was
// lost, a failed read) keeps the button.
import type { Facts } from '@gremion/rights'
import { loadFacts } from '$lib/rights/load'
import { mayActOnEveryInvitation, mayResendInvitation, mayRevokeInvitation, type RoleLevel } from './act-rights'
import { COMMITTEE_ADMIN_ROLE } from './grants'
import { liveGrant, membershipOpen, openGrants, openTenure, personBySubject, roleInfo, type RoleInfo } from './invite-reads'
import type { InviteRow, Placed } from './invite-store'
import { locateUnit } from './scope'

export interface InviteLimits {
  canResend?: false
  canRevoke?: false
}

/** The writes a row noted and never got an id for: what they made is not known. */
const unanswered = (p: Placed): Set<string> =>
  new Set((p.intent ?? []).filter((w) => (w === 'membership' ? !p.membershipId : w === 'tenure' ? !p.tenureId : !p.grants?.[w.slice('grant:'.length)])))

async function rowLimits(facts: Facts, row: InviteRow, info: (key: string) => Promise<RoleInfo | null>): Promise<InviteLimits> {
  const placed = row.placed
  const lost = unanswered(placed)
  const grants = await openGrants(Object.values(placed.grants ?? {}))
  const levelOf = async (key: string, customerWide: boolean): Promise<RoleLevel> => (await info(key))?.scopeLevel ?? (customerWide ? 'customer' : 'body')

  const canRevoke =
    lost.size > 0 ||
    mayRevokeInvitation(facts, {
      unitId: row.unitId,
      placement: (placed.tenureId ? (await openTenure(placed.tenureId)) !== null : false) || (placed.membershipId ? await membershipOpen(placed.membershipId) : false),
      grants: await Promise.all(grants.map(async (g) => ({ inUnit: g.orgUnitId !== null, level: await levelOf(g.key, g.orgUnitId === null) }))),
    })

  const open = new Set(grants.map((g) => g.grantId))
  const keys = [...new Set([...row.roleKeys, ...(row.admin ? [COMMITTEE_ADMIN_ROLE] : [])])]
  const roles: { key: string; level: RoleLevel; toWrite: boolean }[] = []
  for (const key of keys) {
    const role = await info(key)
    // a role that is gone by now is left out by the send itself
    if (role === null || !role.active) continue
    const recorded = placed.grants?.[key]
    roles.push({ key, level: role.scopeLevel, toWrite: !(recorded !== undefined && open.has(recorded)) && !lost.has(`grant:${key}`) })
  }
  let canResend = mayResendInvitation(facts, { unitId: row.unitId, roles })
  // a role the person holds already (given beside this invitation) is not written again: asked only where it would decide
  if (!canResend && mayResendInvitation(facts, { unitId: row.unitId, roles: roles.map((r) => ({ ...r, toWrite: false })) })) {
    const person = await personBySubject(row.kcUserId)
    const unit = row.unitId === null ? null : (await locateUnit(row.unitId)).row
    if (person !== null) {
      for (const r of roles) if (r.toWrite && (await liveGrant(person.personId, r.key, r.level === 'body' ? (unit?.orgUnitId ?? null) : null)) !== null) r.toWrite = false
      canResend = mayResendInvitation(facts, { unitId: row.unitId, roles })
    }
  }

  return { ...(canResend ? {} : { canResend: false }), ...(canRevoke ? {} : { canRevoke: false }) }
}

/** For one reading of the pending list: the facts of the reader once, each role looked up once. */
export async function inviteLimits(actor: { id: string }): Promise<(row: InviteRow) => Promise<InviteLimits>> {
  let logged = false
  const unread = (err: unknown): InviteLimits => {
    if (!logged) console.error(`[invite] the buttons of the pending list could not be told apart (code limits_unread, ${err instanceof Error ? err.name : 'error'})`)
    logged = true
    return {}
  }
  let facts: Facts
  try {
    facts = await loadFacts(actor)
    // somebody who may do all of it everywhere keeps every button, with no further read
    if (mayActOnEveryInvitation(facts)) return async () => ({})
  } catch (err) {
    const none = unread(err)
    return async () => none
  }
  const roles = new Map<string, Promise<RoleInfo | null>>()
  const info = (key: string) => {
    let hit = roles.get(key)
    if (!hit) {
      hit = roleInfo(key)
      roles.set(key, hit)
    }
    return hit
  }
  return (row) => rowLimits(facts, row, info).catch(unread)
}
