// What the invite flow reads from the kernel model (user management, U20a). Reads only: every write goes to the kernel as the signed-in person.
// Each function is one short transaction through `rosterRead`, run BEFORE the roster lock is taken and never inside it.
import { RIGHTS } from '@gremion/rights'
import { rosterRead } from '$lib/server/roster/ids'

const PRIVILEGED_RIGHTS: readonly string[] = RIGHTS.filter((r) => r.privileged).map((r) => r.key)

export interface PersonRef {
  personId: string
  subject: string | null
  state: 'invited' | 'active' | 'disabled' | 'erased'
}

interface PersonSql {
  person_id: string
  idp_subject: string | null
  account_state: PersonRef['state']
}
const personOf = (r: PersonSql): PersonRef => ({ personId: r.person_id, subject: r.idp_subject, state: r.account_state })

/** The persons (never an erased one, which has no address) holding this normalised address. */
export function personsByEmail(email: string): Promise<PersonRef[]> {
  return rosterRead({}, async (tx) =>
    ((await tx`SELECT person_id::text, idp_subject, account_state FROM idt.person WHERE email_lower = ${email} AND account_state <> 'erased'`) as unknown as PersonSql[]).map(personOf),
  )
}

export function personBySubject(subject: string): Promise<PersonRef | null> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`SELECT person_id::text, idp_subject, account_state FROM idt.person WHERE idp_subject = ${subject}`) as unknown as PersonSql[]
    return rows[0] ? personOf(rows[0]) : null
  })
}

/** The address the model holds for a signed-in person, normalised, or null. */
export function addressOfSubject(subject: string): Promise<string | null> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`SELECT email_lower FROM idt.person WHERE idp_subject = ${subject}`) as unknown as { email_lower: string | null }[]
    return rows[0]?.email_lower ?? null
  })
}

export function today(): Promise<string> {
  return rosterRead({}, async (tx) => ((await tx`SELECT current_date::text AS d`) as unknown as { d: string }[])[0]!.d)
}

export interface RoleInfo {
  key: string
  scopeLevel: 'body' | 'customer'
  /** the kernel org_unit that owns a custom role; null for a built-in or customer-wide one */
  ownerOrgUnitId: string | null
  active: boolean
  /** giving or taking it asks for a fresh second factor, as the kernel judges it */
  privileged: boolean
}

export async function roleInfo(key: string): Promise<RoleInfo | null> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT role_key, scope_level, owner_org_unit_id::text AS owner, state, privileged OR capability_keys && ${[...PRIVILEGED_RIGHTS]}::text[] AS privileged
        FROM idt.role WHERE role_key = ${key}`) as unknown as { role_key: string; scope_level: 'body' | 'customer'; owner: string | null; state: string; privileged: boolean }[]
    const r = rows[0]
    return r ? { key: r.role_key, scopeLevel: r.scope_level, ownerOrgUnitId: r.owner, active: r.state === 'active', privileged: r.privileged } : null
  })
}

export interface SeatInfo {
  seatId: string
  orgUnitId: string
  bodyId: string
  active: boolean
  /** a seat for one holder that somebody holds or is about to hold */
  heldBy: string[]
  single: boolean
  conferredRoleKey: string | null
}

/** An office by its kernel seat id or its legacy id, with the people who hold it now or from a later day. */
export function seatInfo(id: string): Promise<SeatInfo | null> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT s.seat_id::text, s.org_unit_id::text, s.body_id::text, s.state, s.holder_cardinality, s.conferred_role_key,
             coalesce((SELECT array_agg(t.person_id::text) FROM idt.tenure t
                        WHERE t.seat_id = s.seat_id AND (t.ended_on IS NULL OR t.ended_on >= current_date) AND (t.ended_at IS NULL OR t.ended_at > now())), '{}') AS held_by
        FROM idt.seat s
       WHERE (s.seat_id = ${id}::uuid OR s.app_seat_id = ${id}::uuid) AND s.seat_kind = 'office' LIMIT 1`) as unknown as {
      seat_id: string
      org_unit_id: string
      body_id: string
      state: string
      holder_cardinality: string
      conferred_role_key: string | null
      held_by: string[]
    }[]
    const r = rows[0]
    return r ? { seatId: r.seat_id, orgUnitId: r.org_unit_id, bodyId: r.body_id, active: r.state === 'active', single: r.holder_cardinality === 'single', heldBy: r.held_by, conferredRoleKey: r.conferred_role_key } : null
  })
}

/** Does the person hold a grant of a privileged role or right, now or from a later day (an office's grant is one of these)? */
export function holdsPrivileged(personId: string): Promise<boolean> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT 1 FROM idt.authz_grant g LEFT JOIN idt.role r ON r.role_key = g.role_key
       WHERE g.subject_person_id = ${personId}::uuid AND g.state IN ('scheduled', 'active') AND (g.valid_until IS NULL OR g.valid_until > now())
         AND (coalesce(r.privileged, false) OR coalesce(r.capability_keys && ${[...PRIVILEGED_RIGHTS]}::text[], false) OR g.capability_key = ANY(${[...PRIVILEGED_RIGHTS]}::text[]))
       LIMIT 1`) as unknown as unknown[]
    return rows.length > 0
  })
}

/**
 * The membership of the person in the committee that is live or still to come, with its standing, or null. `until` (here and in the two reads below):
 * only a record made no later than that moment counts.
 */
export function liveMembership(personId: string, orgUnitId: string, until: string | null = null): Promise<{ id: string; kind: string; voting: boolean } | null> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT m.membership_id::text AS id, m.participation_kind AS kind, m.voting FROM idt.membership m
       WHERE m.person_id = ${personId}::uuid AND m.org_unit_id = ${orgUnitId}::uuid AND m.ended_at IS NULL AND (m.valid_until IS NULL OR m.valid_until >= current_date)
         AND (${until}::text IS NULL OR m.created_at <= ${until}::text::timestamptz)
       ORDER BY m.valid_from, m.membership_id LIMIT 1`) as unknown as { id: string; kind: string; voting: boolean }[]
    return rows[0] ?? null
  })
}

export function liveTenure(personId: string, seatId: string, until: string | null = null): Promise<string | null> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT t.tenure_id::text AS id FROM idt.tenure t
       WHERE t.person_id = ${personId}::uuid AND t.seat_id = ${seatId}::uuid AND t.ended_at IS NULL AND (t.ended_on IS NULL OR t.ended_on >= current_date)
         AND (${until}::text IS NULL OR t.created_at <= ${until}::text::timestamptz)
       ORDER BY t.starts_on, t.tenure_id LIMIT 1`) as unknown as { id: string }[]
    return rows[0]?.id ?? null
  })
}

/** An open grant of this role, given by hand, restricted to the committee (or customer-wide when `orgUnitId` is null). */
export function liveGrant(personId: string, roleKey: string, orgUnitId: string | null, until: string | null = null): Promise<string | null> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT g.grant_id::text AS id FROM idt.authz_grant g
       WHERE g.subject_person_id = ${personId}::uuid AND g.grant_kind = 'role' AND g.role_key = ${roleKey} AND g.state IN ('scheduled', 'active')
         AND (g.valid_until IS NULL OR g.valid_until > now()) AND g.source NOT IN ('membership_default', 'seat_tenure')
         AND g.resource_id IS NOT DISTINCT FROM ${orgUnitId}::uuid AND (${until}::text IS NULL OR g.created_at <= ${until}::text::timestamptz)
       LIMIT 1`) as unknown as { id: string }[]
    return rows[0]?.id ?? null
  })
}

export interface OpenGrant {
  grantId: string
  key: string
  /** the kernel org_unit the grant is restricted to */
  orgUnitId: string | null
  privileged: boolean
}

/** Those of the grants that are still open. */
export function openGrants(ids: readonly string[]): Promise<OpenGrant[]> {
  if (ids.length === 0) return Promise.resolve([])
  return rosterRead({}, async (tx) =>
    (
      (await tx`
        SELECT g.grant_id::text, coalesce(g.role_key, g.capability_key) AS key, g.resource_id::text,
               coalesce(r.privileged, false) OR coalesce(r.capability_keys && ${[...PRIVILEGED_RIGHTS]}::text[], false) AS privileged
          FROM idt.authz_grant g LEFT JOIN idt.role r ON r.role_key = g.role_key
         WHERE g.grant_id = ANY(${[...ids]}::uuid[]) AND g.state IN ('scheduled', 'active') AND (g.valid_until IS NULL OR g.valid_until > now())`) as unknown as { grant_id: string; key: string; resource_id: string | null; privileged: boolean }[]
    ).map((r) => ({ grantId: r.grant_id, key: r.key, orgUnitId: r.resource_id, privileged: r.privileged })),
  )
}

/** The office term if it still runs, and whether ending it asks for a fresh second factor. */
export function openTenure(id: string): Promise<{ privileged: boolean } | null> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT coalesce(r.privileged, false) OR coalesce(r.capability_keys && ${[...PRIVILEGED_RIGHTS]}::text[], false) AS privileged
        FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id LEFT JOIN idt.role r ON r.role_key = s.conferred_role_key
       WHERE t.tenure_id = ${id}::uuid AND t.ended_at IS NULL AND (t.ended_on IS NULL OR t.ended_on >= current_date)`) as unknown as { privileged: boolean }[]
    return rows[0] ?? null
  })
}

export function membershipOpen(id: string): Promise<boolean> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`SELECT 1 FROM idt.membership WHERE membership_id = ${id}::uuid AND ended_at IS NULL AND (valid_until IS NULL OR valid_until >= current_date)`) as unknown as unknown[]
    return rows.length > 0
  })
}

/** Does the person hold anything at all: a committee, an office or a right, now or from a later day? */
export function holdsAnything(personId: string): Promise<boolean> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT (EXISTS (SELECT 1 FROM idt.membership m WHERE m.person_id = ${personId}::uuid AND m.ended_at IS NULL AND (m.valid_until IS NULL OR m.valid_until >= current_date))
           OR EXISTS (SELECT 1 FROM idt.tenure t WHERE t.person_id = ${personId}::uuid AND t.ended_at IS NULL AND (t.ended_on IS NULL OR t.ended_on >= current_date))
           OR EXISTS (SELECT 1 FROM idt.authz_grant g WHERE g.subject_person_id = ${personId}::uuid AND g.state IN ('scheduled', 'active') AND (g.valid_until IS NULL OR g.valid_until > now()))) AS held`) as unknown as { held: boolean }[]
    return rows[0]!.held
  })
}

/** The names of roles in both languages, by role key, in one read. */
export function roleLabels(keys: readonly string[]): Promise<Map<string, { labelDe: string; labelEn: string }>> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`SELECT role_key, label_de, label_en FROM idt.role WHERE role_key = ANY(${[...keys]}::text[])`) as unknown as { role_key: string; label_de: string; label_en: string }[]
    return new Map(rows.map((r) => [r.role_key, { labelDe: r.label_de, labelEn: r.label_en }]))
  })
}

/** The titles of offices, each under its kernel seat id and its legacy id, in one read. */
export function officeTitles(ids: readonly string[]): Promise<Map<string, string>> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT s.seat_id::text, s.app_seat_id::text, s.title FROM idt.seat s
       WHERE s.seat_kind = 'office' AND (s.seat_id = ANY(${[...ids]}::uuid[]) OR s.app_seat_id = ANY(${[...ids]}::uuid[]))`) as unknown as { seat_id: string; app_seat_id: string | null; title: string }[]
    return new Map(rows.flatMap((r) => [r.seat_id, ...(r.app_seat_id === null ? [] : [r.app_seat_id])].map((id) => [id, r.title] as const)))
  })
}
