// What of an invitation's choices the kernel model holds. `heldNow` is the one rule for "is this there": the invite flow looks up with it what a
// write without an answer made, and the pending list says with it what an invitation really gives. Reads only.
//
// Every read is one short transaction of its own and a customer's pool is small, so the list reads a few invitations at a time, one read after
// the other within each, and the labels once for the whole list.
import { COMMITTEE_ADMIN_ROLE } from './grants'
import { liveGrant, liveMembership, liveTenure, officeTitles, personBySubject, roleInfo, roleLabels, seatInfo } from './invite-reads'
import type { InviteRow, Selections, Standing } from './invite-store'
import { locateUnit, type UnitRef } from './scope'

export type Write = 'membership' | 'tenure' | `grant:${string}`
export const roleOf = (what: `grant:${string}`): string => what.slice('grant:'.length)

/** What the model holds now of one of these writes (made no later than `until`), or null. */
export async function heldNow(what: Write, sel: Selections, unit: UnitRef | null, personId: string, until: string | null = null): Promise<string | null> {
  if (what === 'membership') return unit === null ? null : ((await liveMembership(personId, unit.orgUnitId, until))?.id ?? null)
  if (what === 'tenure') {
    const seat = sel.seatId === null ? null : await seatInfo(sel.seatId)
    return seat === null ? null : liveTenure(personId, seat.seatId, until)
  }
  const info = await roleInfo(roleOf(what))
  if (info === null) return null
  if (info.scopeLevel !== 'body') return liveGrant(personId, info.key, null, until)
  return unit === null ? null : liveGrant(personId, info.key, unit.orgUnitId, until)
}

/** What an invitation gives. In each field `null` says that there is nothing to give, or that it could not be read. */
export interface InviteAccess {
  /** is the person in the chosen committee */
  standing: boolean | null
  office: { title: string | null; given: boolean | null } | null
  roles: { key: string; labelDe: string | null; labelEn: string | null; given: boolean | null }[]
  /** is the person the admin of the committee, where that was chosen */
  admin: boolean | null
}

export interface RowAccess {
  /** the standing the person has now; the chosen one while there is none, or it could not be read */
  standing: Standing | null
  access: InviteAccess
}

/** The invitations whose model reads run at the same time. */
const ROWS_AT_ONCE = 3

/** One answer per invitation, in their order, asked a few invitations at a time. */
export async function fewAtATime<T, R>(rows: readonly T[], one: (row: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < rows.length; i += ROWS_AT_ONCE) out.push(...(await Promise.all(rows.slice(i, i + ROWS_AT_ONCE).map(one))))
  return out
}

const standingOf = (held: { kind: string; voting: boolean }): Standing => (!held.voting ? 'non_voting' : held.kind === 'elected_member' ? 'elected' : 'voting')

/** The roles an invitation chose, apart from the committee admin, which has its own field. */
const roleKeysOf = (row: InviteRow): string[] => [...new Set(row.roleKeys)].filter((k) => !(row.admin && k === COMMITTEE_ADMIN_ROLE))

/** The access of each invitation, by its id. A read that fails leaves what it was asked for unknown, never the list unanswered. */
export async function readAccess(rows: readonly InviteRow[]): Promise<Map<string, RowAccess>> {
  let logged = false
  const failed = (err: unknown) => {
    // one line for the whole list, the class of the error only
    if (!logged) console.error(`[invite] the access of an invitation could not be read (code access_unreadable, ${err instanceof Error ? err.name : 'unknown'})`)
    logged = true
  }
  const none = <T>() => new Map<string, T>()
  const keys = [...new Set(rows.flatMap(roleKeysOf))]
  const seats = [...new Set(rows.flatMap((r) => (r.seatId === null ? [] : [r.seatId])))]
  const labels = keys.length === 0 ? none<{ labelDe: string; labelEn: string }>() : await roleLabels(keys).catch((err) => (failed(err), none<{ labelDe: string; labelEn: string }>()))
  const titles = seats.length === 0 ? none<string>() : await officeTitles(seats).catch((err) => (failed(err), none<string>()))

  const units = new Map<string, Promise<UnitRef | null>>()
  const unitOf = (id: string) => {
    let hit = units.get(id)
    if (!hit) {
      hit = locateUnit(id).then((u) => u.row)
      units.set(id, hit)
    }
    return hit
  }

  /** The answer of one row: what was chosen, each with whether it was found (null: not read). */
  const shape = (row: InviteRow, standing: boolean | null, office: boolean | null, roles: (boolean | null)[], admin: boolean | null): InviteAccess => ({
    standing,
    office: row.seatId === null ? null : { title: titles.get(row.seatId) ?? null, given: office },
    roles: roleKeysOf(row).map((key, i) => ({ key, labelDe: labels.get(key)?.labelDe ?? null, labelEn: labels.get(key)?.labelEn ?? null, given: roles[i] ?? null })),
    admin,
  })

  const one = async (row: InviteRow): Promise<RowAccess> => {
    try {
      const unit = row.unitId === null ? null : await unitOf(row.unitId)
      const person = await personBySubject(row.kcUserId)
      const held = async (what: Write) => person !== null && (await heldNow(what, row, unit, person.personId)) !== null
      const membership = person === null || unit === null ? null : await liveMembership(person.personId, unit.orgUnitId)
      const office = row.seatId === null ? null : await held('tenure')
      const roles: boolean[] = []
      for (const key of roleKeysOf(row)) roles.push(await held(`grant:${key}`))
      const admin = row.admin ? await held(`grant:${COMMITTEE_ADMIN_ROLE}`) : null
      return {
        standing: membership === null ? row.standing : standingOf(membership),
        access: shape(row, row.unitId === null ? null : membership !== null, office, roles, admin),
      }
    } catch (err) {
      failed(err)
      return { standing: row.standing, access: shape(row, null, null, [], null) }
    }
  }

  const read = await fewAtATime(rows, one)
  return new Map(rows.map((row, n) => [row.id, read[n]!]))
}
