// The cutover check (user management, U7; Review Focus 1: "counts equal but meaning differs"): the legacy roster tables and the
// kernel model are counted from both sides, metric by metric, and any difference is named. Read only.
//
// METRICS (legacy side = the legacy tables, idt side = the kernel model, restricted to what the backfill made, i.e. the rows that carry
// a legacy id, so kernel-side rows of another origin do not blur the comparison):
//   persons        the distinct subjects of the three legacy tables, the holders of the five admin realm roles (when given), and the
//                  shared placeholder when a history row has no holder
//   bodies         the root committees
//   org_units      org_units
//   seats          committee_roles
//   memberships    org_unit_members
//   tenures        role_assignments + role_assignment_history
//   tenures.superseded  the history rows the run parked (given by the run) against the parked rows: they are part of `tenures`
//   grants.<role>  the live grants the membership triggers derive, per role (member, helper, initiative_member): from the legacy
//                  membership type and voting flag (the group setting is NULL after the backfill, so every initiative_member derives `member`)
//   grants.office  the live office grants: the open assignments whose planned end plus the grace days is not past
//   admin_grants.<role>  the realm role holders per role whose account is enabled (a disabled account gets no grant) against the live customer-scoped grants of source `migration`
//   voting_without_committee, office_without_committee   must be 0 on both sides: a voting member or an office without a committee
//                  would make the derived grant body-wide, and the roster facts answer per committee
//
// The persons metric needs the realm role holders, which only Keycloak knows: `admins` is given by the run (it read them) and left
// out when absent, and then the admin metrics are not compared.
import { kernelRead } from './kernel-read'
import { ADMINISTRATION_BODY_KIND, ADMIN_REALM_ROLES, SEAT_GRACE_MAX, type AdminRoleKey } from './mapping'
import type { KernelTx } from './system-writer'

interface VerifyDiff {
  metric: string
  legacy: number
  idt: number
}

export interface VerifyResult {
  ok: boolean
  diffs: VerifyDiff[]
  counts: Record<string, { legacy: number; idt: number }>
}

export interface VerifyOptions {
  /** admin role key -> the subjects holding the matching realm role with an enabled account (read from Keycloak by the caller) */
  admins?: ReadonlyMap<AdminRoleKey, readonly string[]>
  /** every further subject that must have a person: the holders whose account is disabled */
  people?: readonly string[]
  /** how many history rows the run holds as superseded; left out = that metric is not compared */
  superseded?: number
}

const n = async (tx: KernelTx, q: Promise<unknown>): Promise<number> => Number(((await q) as { c: string | number }[])[0]?.c ?? 0)

/** Counts both sides on the caller's transaction (the backfill's own, or a read-only one). */
export async function verifyIn(tx: KernelTx, opts: VerifyOptions = {}): Promise<VerifyResult> {
  const counts: Record<string, { legacy: number; idt: number }> = {}
  const put = (metric: string, legacy: number, idt: number) => {
    counts[metric] = { legacy, idt }
  }
  const UNITS = tx`(SELECT id FROM org_units)`
  const SEATS = tx`(SELECT id FROM committee_roles)`

  // persons
  const subjects = ((await tx`
    SELECT user_keycloak_id AS s FROM org_unit_members
    UNION SELECT user_keycloak_id FROM role_assignments
    UNION SELECT user_keycloak_id FROM role_assignment_history WHERE user_keycloak_id IS NOT NULL`) as unknown as { s: string }[]).map((r) => r.s)
  const wanted = new Set(subjects)
  for (const list of opts.admins?.values() ?? []) for (const s of list) wanted.add(s)
  for (const s of opts.people ?? []) wanted.add(s)
  const erasedHolders = (await n(tx, tx`SELECT count(*) AS c FROM role_assignment_history WHERE user_keycloak_id IS NULL`)) > 0
  const personsIdt = await n(tx, tx`SELECT count(*) AS c FROM idt.person WHERE idp_subject = ANY(${[...wanted]}::text[])`)
  const placeholder = erasedHolders ? await n(tx, tx`SELECT count(*) AS c FROM idt.person WHERE account_state = 'erased' AND idp_subject IS NULL AND pseudonym = 'p_erased_placeholder'`) : 0
  put('persons', wanted.size + (erasedHolders ? 1 : 0), personsIdt + placeholder)

  // structure
  put('bodies', await n(tx, tx`SELECT count(*) AS c FROM org_units WHERE parent_id IS NULL`), await n(tx, tx`SELECT count(DISTINCT body_id) AS c FROM idt.org_unit WHERE app_unit_id IN ${UNITS}`))
  put('org_units', await n(tx, tx`SELECT count(*) AS c FROM org_units`), await n(tx, tx`SELECT count(*) AS c FROM idt.org_unit WHERE app_unit_id IN ${UNITS}`))
  put('seats', await n(tx, tx`SELECT count(*) AS c FROM committee_roles`), await n(tx, tx`SELECT count(*) AS c FROM idt.seat WHERE app_seat_id IN ${SEATS}`))

  // people
  put(
    'memberships',
    await n(tx, tx`SELECT count(*) AS c FROM org_unit_members`),
    await n(tx, tx`SELECT count(*) AS c FROM idt.membership m JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id WHERE u.app_unit_id IN ${UNITS} AND m.source = 'import' AND NOT ('backfill_orphan' = ANY(m.warning_codes))`),
  )
  put(
    'tenures',
    (await n(tx, tx`SELECT count(*) AS c FROM role_assignments`)) + (await n(tx, tx`SELECT count(*) AS c FROM role_assignment_history`)),
    await n(tx, tx`SELECT count(*) AS c FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE s.app_seat_id IN ${SEATS} AND NOT ('backfill_orphan' = ANY(t.warning_codes))`),
  )

  if (opts.superseded !== undefined) {
    put(
      'tenures.superseded',
      opts.superseded,
      await n(tx, tx`SELECT count(*) AS c FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE s.app_seat_id IN ${SEATS} AND 'backfill_superseded' = ANY(t.warning_codes) AND NOT ('backfill_orphan' = ANY(t.warning_codes))`),
    )
  }

  // the derived grants, per derived role
  const memberGrants = (role: string) =>
    n(
      tx,
      tx`SELECT count(*) AS c FROM idt.authz_grant g
           JOIN idt.membership m ON m.membership_id = g.origin_membership_id
           JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
          WHERE g.source = 'membership_default' AND g.role_key = ${role} AND g.state IN ('scheduled', 'active') AND u.app_unit_id IN ${UNITS} AND m.source = 'import'`,
    )
  put('grants.member', await n(tx, tx`SELECT count(*) AS c FROM org_unit_members WHERE membership_type IN ('elected', 'employee') OR (membership_type = 'unelected' AND voting)`), await memberGrants('member'))
  put('grants.helper', await n(tx, tx`SELECT count(*) AS c FROM org_unit_members WHERE membership_type = 'unelected' AND NOT voting`), await memberGrants('helper'))
  put('grants.initiative_member', 0, await memberGrants('initiative_member'))
  put(
    'grants.office',
    await n(
      tx,
      tx`SELECT count(*) AS c FROM role_assignments a JOIN committee_roles r ON r.id = a.role_id
          WHERE a.status IN ('active', 'grace') AND (a.end_date IS NULL OR a.end_date + least(${SEAT_GRACE_MAX}, greatest(0, r.grace_period_days)) >= current_date)`,
    ),
    await n(
      tx,
      tx`SELECT count(*) AS c FROM idt.authz_grant g
           JOIN idt.tenure t ON t.tenure_id = g.origin_tenure_id
           JOIN idt.seat s ON s.seat_id = t.seat_id
          WHERE g.source = 'seat_tenure' AND g.state IN ('scheduled', 'active') AND s.app_seat_id IN ${SEATS}`,
    ),
  )

  // the admin realm roles against the customer-scoped grants
  if (opts.admins) {
    for (const { roleKey } of ADMIN_REALM_ROLES) {
      put(
        `admin_grants.${roleKey}`,
        new Set(opts.admins.get(roleKey) ?? []).size,
        await n(
          tx,
          tx`SELECT count(*) AS c FROM idt.authz_grant g JOIN idt.body b ON b.body_id = g.body_id AND b.kind_key = ${ADMINISTRATION_BODY_KIND}
              WHERE g.grant_kind = 'role' AND g.role_key = ${roleKey} AND g.resource_id IS NULL AND g.source = 'migration' AND g.state IN ('scheduled', 'active')`,
        ),
      )
    }
  }

  // nobody votes or holds an office without a committee
  put('voting_without_committee', 0, await n(tx, tx`SELECT count(*) AS c FROM idt.membership WHERE voting AND org_unit_id IS NULL`))
  put('office_without_committee', 0, await n(tx, tx`SELECT count(*) AS c FROM idt.seat WHERE seat_kind = 'office' AND org_unit_id IS NULL`))

  const diffs = Object.entries(counts)
    .filter(([, v]) => v.legacy !== v.idt)
    .map(([metric, v]) => ({ metric, legacy: v.legacy, idt: v.idt }))
  return { ok: diffs.length === 0, diffs, counts }
}

/**
 * Compares the legacy roster with the kernel model now (read only). Without `admins` the metrics that need Keycloak are left out.
 */
export function verifyCutover(opts: VerifyOptions = {}): Promise<VerifyResult> {
  return kernelRead((tx) => verifyIn(tx as unknown as KernelTx, opts))
}
