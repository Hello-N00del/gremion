// "Placed": whoever a removal leaves alone. One definition, used by the pass that takes people out
// (reconcile-removals.ts) and by the worker before it carries a queued removal out (worker.ts). A read that fails THROWS:
// neither "placed" nor "not placed" is ever answered on a guess.
import { getRollout } from '../../rollout'
import { kernelRead } from '../../roster/kernel-read'
import { kernelOrgUnitIdsWithOfficesForUser } from '../../roster/read'
import { isMemberOf } from '../org-units-db'

/**
 * Subjects among `subjects` with a membership in the unit that is NOT ended (live, or still to start: the Keycloak add is made
 * at placement time, whatever the start date, so a person placed for next week is rightly in the group).
 */
export async function withOpenMembership(unitId: string, subjects: readonly string[]): Promise<Set<string>> {
  if (subjects.length === 0) return new Set()
  return kernelRead(async (tx) => {
    const rows = await tx<{ subject: string }[]>`
      SELECT DISTINCT p.idp_subject AS subject
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE u.app_unit_id = ${unitId} AND p.idp_subject = ANY(${[...subjects]}::text[])
         AND (m.ended_at IS NULL OR m.ended_at > now()) AND (m.valid_until IS NULL OR m.valid_until >= current_date)`
    return new Set(rows.map((r) => r.subject))
  })
}

/** By the kernel model: a live membership, a live office of the unit, or a membership still to start. */
export async function isPlacedInKernel(unitId: string, subject: string): Promise<boolean> {
  if ((await kernelOrgUnitIdsWithOfficesForUser(subject)).includes(unitId)) return true
  return (await withOpenMembership(unitId, [subject])).has(subject)
}

/**
 * When the person's last placement in the unit ended, memberships and office tenures alike; null: none has ended. An end
 * that was recorded after the day it names counts from the time it was recorded.
 */
export async function lastPlacementEnd(unitId: string, subject: string): Promise<Date | null> {
  return kernelRead(async (tx) => {
    const rows = await tx<{ ended_at: Date | null }[]>`
      SELECT max(greatest(e.at, e.written)) AS ended_at
        FROM (
          SELECT m.person_id, least(m.ended_at, (m.valid_until + 1)::timestamptz) AS at, m.updated_at AS written
            FROM idt.membership m
            JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
           WHERE u.app_unit_id = ${unitId}
          UNION ALL
          SELECT t.person_id, least(t.ended_at, (coalesce(t.ended_on, t.planned_end_on + s.grace_days) + 1)::timestamptz), t.updated_at
            FROM idt.tenure t
            JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office'
            JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
           WHERE u.app_unit_id = ${unitId}) e
        JOIN idt.person p ON p.person_id = e.person_id
       WHERE p.idp_subject = ${subject} AND e.at <= now()`
    return rows[0]?.ended_at ?? null
  })
}

/**
 * How the person is placed, by the roster source the flag names (in app mode that is the roster row alone): 'member' by a
 * live membership, 'office_or_later' only by an office or a membership still to start, null not at all. The worker closes a
 * queued removal for 'member' alone and keeps it for 'office_or_later': when an office ends nothing is called, and only a
 * person who is still in the unit's group is found again.
 */
export async function placementOf(unitId: string, subject: string): Promise<'member' | 'office_or_later' | null> {
  if (await isMemberOf(unitId, subject)) return 'member'
  if ((await getRollout('roster.source')) === 'kernel' && (await isPlacedInKernel(unitId, subject))) return 'office_or_later'
  return null
}
