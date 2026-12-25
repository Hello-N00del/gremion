// TRD-196 — the kernel's own erasure step: the subject's users/memberships/role
// data in the tenant DB. Runs as the module id `kernel`; it also answers for the
// always-on (non-toggleable) core and governance manifests, whose subject data
// is exactly these tables.
//
// Per-table policy (docs/compliance/retention-catalogue.md):
//
//   RC-IDT-TENURE (tenures, governance memberships: record period, pseudonymised
//   on request, TRD-160) -- KEPT AS A RECORD, the person removed:
//     role_assignments        every row of the subject (active, grace, expired,
//                             vacated) is first copied into role_assignment_history
//                             with user_keycloak_id NULL, then the live row is
//                             deleted (its scheduled_notifications cascade).
//                             ended_reason: expired|grace -> 'expired',
//                             active|vacated -> 'removed'; end_date: the term end,
//                             capped at today for a still-running term, today when
//                             open. A not-yet-started assignment is not a tenure
//                             and is only deleted.
//     role_assignment_history user_keycloak_id -> NULL (migration 0012).
//     org_unit_members        an ELECTED row is copied into
//     caucus_membership       governance_membership_record (migration 0060, no
//                             subject column) and the live row deleted; a caucus
//                             seat likewise. The live row cannot keep a pseudonym:
//                             it drives the reconcile worker's add-only member sync.
//     role_assignments.assigned_by_keycloak_id -> 'erased' (the act stays, the
//                             actor does not).
//   RC-IDT-HELPER / operative data -- DELETED:
//     org_unit_members (unelected, employee), notification_read_marker,
//     scheduled_notifications, term_reminder_sent, provisioning_member_ops already DONE (status 'ok').
//   RC-BRD (board cards: operative, not a register record) -- PSEUDONYMISED:
//     card.assignee_keycloak_id -> NULL, card.created_by -> 'erased' (the board
//     module hook's markers; the card stays for the body, the person does not).
//     The table is kernel-applied (0034), so this runs even when the board
//     module or its hook is absent; the board hook then finds nothing left.
//   committee_elections.created_by is the elections module hook's (nil uuid).
//   Register records -- KEPT, reported as residuals (table, column, rows, reason):
//     protocols.created_by/submitted_by/approved_by, protocol_attendance.user_keycloak_id,
//     protocol_action_items.assignee_keycloak_id (RC-GOV-PROT: the protocol
//     record, action items included), resolution_challenges.raised_by/resolved_by
//     (Beschluss register), audit_log.user_id (hash chain), erasure_report.requested_by (the
//     accountability of erasures this person requested). Their redaction is
//     TRD-160's; a column is listed only while it still holds the subject.
//   Erasure processing -- ENQUEUED, never cancelled:
//     provisioning_member_ops one durable remove-op (migration 0037) per
//                             provisioned subsystem of every unit the subject
//                             leaves, in the SAME tx as the membership delete (as
//                             removeUserEverywhere does); the reconcile worker
//                             drains them (Keycloak/Matrix/Nextcloud groups). A
//                             pending or failed op is NEVER deleted.
//
//   Chat polls with an action (poll_action, RC-MSG-ACTION):
//     poll_action.created_by -> NULL, and the title and place the person typed (in `plan`) -> empty. Here and not in
//     the messaging hook, which returns early once the account is gone. The row stays with its dates: the job that
//     would act for it finds no creator, enters nothing and tells the room the date.
//
//   Module Karenz (phase 2, Task 12) -- tables of the 30-day switch-off:
//     module_karenz_notice    the subject's rows of the mail ledger are operative data -- DELETED.
//     retained_record         sealed copies that name the subject are NEVER altered (the stored bytes stay
//                             as sealed); they are served redacted. A copy already PUBLISHED to a sink
//                             (the files module's folder) is published again, redacted, under the same
//                             filename after the erasure committed (republishForErasure). A sink that
//                             cannot be reached is a residual of the report: the person stays legible there.
//
//   User management (roster.source = app | kernel; idt.* through kernel-person.ts)
//     The subject's person in the kernel model is blanked (name, address, subject; state `erased`), every
//     membership and tenure ends at once and every grant is revoked, in BOTH roster modes. With the roster
//     in the kernel model the elected memberships are recorded from idt, and the legacy roster tables,
//     frozen since the cutover, are scrubbed as above under the writer name `erasure`. The account id is
//     also taken out of rights_shadow_log.user_id, rollout_flag.set_by, roster_cutover_run.started_by and
//     member_invite (the person's own invites are deleted; the ones the person made lose the inviter's id and the
//     free text of their basis, RC-IDT-INVITE).
//
// NOT touched, by design: audit_log (hash chain, TRD-160 redaction layer) and
// the protocol/Beschluss register (open conflict, TRD section 2.4). The external
// identities themselves are the separate `identity` step (identity-hook.ts),
// which stays `skipped` while the queued remove-ops are pending.
import type { Sql } from '@gremion/db'
import type { ErasureResidual, ModuleErasureHook } from '@gremion/ports/erasure'
import type { PgTransaction } from '$lib/server/db/tx'
import { enqueueMemberRemoveOps } from '$lib/server/governance/provisioning/member-ops'
import type { Subsystem } from '$lib/server/governance/provisioning/types'
import { republishRetainedForSubject, type RepublishResult } from '$lib/server/module-karenz/retained/serve'
import { setRosterWriter, withRosterWriteLock } from '$lib/server/roster/cutover-lock'
import { getTenant, type TenantContext } from '$lib/server/tenant/context'
import { eraseKernelCopy, eraseKernelPerson, keepKernelRecords, kernelModelClosed, kernelPersonOf, tableExists } from './kernel-person'
import { safeFailureReason, subjectRef } from './orchestrator'

export const KERNEL_MODULE_ID = 'kernel'
export const ERASED_MARKER = 'erased'
/** Stands for an erased inviter: member_invite.invited_by is a uuid and not nullable. */
const NO_ACCOUNT = '00000000-0000-0000-0000-000000000000'

const PROTOCOL_RECORD = "council record (RC-GOV-PROT, record period): redaction is TRD-160's, not this seam's"
const REGISTER_RECORD = "Beschluss register (record period): redaction is TRD-160's, not this seam's"

/** Subject-id columns the kernel step deliberately leaves, and why. */
export const KERNEL_RESIDUAL_COLUMNS: readonly Omit<ErasureResidual, 'rows'>[] = [
  { table: 'protocols', column: 'created_by', reason: PROTOCOL_RECORD },
  { table: 'protocols', column: 'submitted_by', reason: PROTOCOL_RECORD },
  { table: 'protocols', column: 'approved_by', reason: PROTOCOL_RECORD },
  { table: 'protocol_attendance', column: 'user_keycloak_id', reason: PROTOCOL_RECORD },
  { table: 'protocol_action_items', column: 'assignee_keycloak_id', reason: PROTOCOL_RECORD },
  { table: 'resolution_challenges', column: 'raised_by', reason: REGISTER_RECORD },
  { table: 'resolution_challenges', column: 'resolved_by', reason: REGISTER_RECORD },
  { table: 'audit_log', column: 'user_id', reason: 'tamper-evident hash chain: redaction layer TRD-160' },
  {
    table: 'erasure_report',
    column: 'requested_by',
    reason: 'accountability record of erasures this person requested (record period)',
  },
]

export interface RepublishInput {
  db: Sql
  tenantId: string
  subjectId: string
}

export interface RepublishDeps {
  getTenant?: () => TenantContext
  republishRetainedForSubject?: (tenant: TenantContext, ref: string) => Promise<RepublishResult>
}

const NOTHING_REPUBLISHED: RepublishResult = { published: 0, unreachable: [], failed: [] }

/**
 * After the erasure committed: publish again, redacted, every published retained copy that names the
 * subject. The erasure reports (the redaction source) already hold the subject: the orchestrator opens
 * the report header before the first hook. When no retained copy names the subject nothing is asked and no
 * tenant context is needed. The request tenant must be the tenant being erased; the copies are read through
 * the pool the erasure itself used.
 */
export async function republishForErasure(input: RepublishInput, deps: RepublishDeps = {}): Promise<RepublishResult> {
  const ref = subjectRef(input.tenantId, input.subjectId)
  const [hit] = await input.db<{ found: number }[]>`SELECT 1 AS found FROM retained_record WHERE ${ref}::text = ANY (subject_refs) LIMIT 1`
  if (!hit) return NOTHING_REPUBLISHED
  const tenant = (deps.getTenant ?? getTenant)()
  if (tenant.id !== input.tenantId) throw new Error('republish after an erasure: the request tenant is not the tenant being erased')
  return (deps.republishRetainedForSubject ?? republishRetainedForSubject)({ ...tenant, db: input.db }, ref)
}

export interface KernelHookDeps {
  /** Republish the retained copies that name the subject (default: republishForErasure). */
  republish?: (input: RepublishInput) => Promise<RepublishResult>
}

export function createKernelErasureHook(deps: KernelHookDeps = {}): ModuleErasureHook<Sql> {
  const republish = deps.republish ?? ((input: RepublishInput) => republishForErasure(input))
  return {
    moduleId: KERNEL_MODULE_ID,
    async erase({ db, tenantId, subjectId }) {
      // The orchestrator never passes null to a connection-requiring hook; guard anyway.
      if (db === null) return { status: 'skipped', reason: 'no database connection' }
      // One transaction, under the shared roster lock: a cutover flip is ordered before or behind it, and the
      // roster source is read fresh behind the lock. A refusal or a failure leaves nothing half done.
      const { counts, residuals } = await db.begin((raw) => withRosterWriteLock(raw as unknown as PgTransaction, async (source) => {
        const tx = raw
        const c: Record<string, number> = {}
        const left: ErasureResidual[] = []
        const inKernel = source === 'kernel'
        // asked before anything is written: with the roster in the app tables a model the app role cannot use yet is left alone
        const closed = !inKernel && (await kernelModelClosed(tx as unknown as PgTransaction))
        const personId = await kernelPersonOf(tx as unknown as PgTransaction, tenantId, subjectId)
        if (inKernel) await setRosterWriter(tx as unknown as PgTransaction, 'erasure')
        // the records and the units come from the model BEFORE its memberships are ended
        const kernel = inKernel && personId !== null ? await keepKernelRecords(tx as unknown as PgTransaction, personId) : { unitIds: [] as string[], records: 0 }

        // HIGH-1: queue the external removals BEFORE the membership rows go, in this tx.
        // Same subsystem filter as removeUserEverywhere: any ledger row with an external
        // id still holds a live external resource (the drain is 404-tolerant for the rest).
        const legacyUnits = await tx<{ org_unit_id: string }[]>`
          SELECT DISTINCT org_unit_id FROM org_unit_members WHERE user_keycloak_id = ${subjectId}`
        const units = [...new Set([...legacyUnits.map((u) => u.org_unit_id), ...kernel.unitIds])].map((id) => ({ org_unit_id: id }))
        const resources = units.length === 0 ? [] : await tx<{ org_unit_id: string; subsystem: Subsystem }[]>`
          SELECT org_unit_id, subsystem FROM provisioning_resources
          WHERE external_id IS NOT NULL AND org_unit_id IN ${tx(units.map((u) => u.org_unit_id))}
          ORDER BY org_unit_id, subsystem`
        c.provisioning_member_ops_enqueued = 0
        for (const { org_unit_id: unitId } of units) {
          const subs = resources.filter((r) => r.org_unit_id === unitId).map((r) => r.subsystem)
          await enqueueMemberRemoveOps(tx as unknown as PgTransaction, unitId, subjectId, subs)
          c.provisioning_member_ops_enqueued += subs.length
        }
        // Only finished ops may go; pending/failed ones are the outbox of the external removal.
        c.provisioning_member_ops_done_purged = (
          await tx`DELETE FROM provisioning_member_ops WHERE user_keycloak_id = ${subjectId} AND status = 'ok'`
        ).count

        // HIGH-2 (RC-IDT-TENURE): the governance record survives, the person does not.
        c.governance_membership_record = kernel.records + (
          await tx`
            INSERT INTO governance_membership_record
              (source, org_unit_id, caucus_id, membership_type, voting, term_start, term_end, joined_at)
            SELECT 'org_unit_members', org_unit_id, NULL, membership_type, voting, term_start, term_end, joined_at
            FROM org_unit_members WHERE user_keycloak_id = ${subjectId} AND membership_type = 'elected'
              AND NOT (org_unit_id = ANY (${kernel.unitIds}::uuid[]))
            UNION ALL
            SELECT 'caucus_membership', council_org_unit_id, caucus_id, NULL, NULL, term_start, term_end, joined_at
            FROM caucus_membership WHERE user_keycloak_id = ${subjectId}`
        ).count
        c.role_assignment_history_archived = (
          await tx`
            INSERT INTO role_assignment_history (role_id, user_keycloak_id, start_date, end_date, ended_reason)
            SELECT role_id, NULL, s, e, r FROM (
              SELECT role_id,
                     COALESCE(start_date, created_at::date) AS s,
                     CASE WHEN status IN ('active', 'grace')
                          THEN LEAST(COALESCE(end_date, current_date), current_date)
                          ELSE COALESCE(end_date, current_date) END AS e,
                     CASE WHEN status IN ('expired', 'grace') THEN 'expired' ELSE 'removed' END AS r
              FROM role_assignments WHERE user_keycloak_id = ${subjectId}
            ) t
            WHERE s <= e`
        ).count

        c.org_unit_members = (await tx`DELETE FROM org_unit_members WHERE user_keycloak_id = ${subjectId}`).count
        c.caucus_membership = (await tx`DELETE FROM caucus_membership WHERE user_keycloak_id = ${subjectId}`).count
        c.notification_read_marker = (await tx`DELETE FROM notification_read_marker WHERE user_keycloak_id = ${subjectId}`).count
        c.scheduled_notifications = (await tx`DELETE FROM scheduled_notifications WHERE recipient_keycloak_id = ${subjectId}`).count
        c.term_reminder_sent = (await tx`DELETE FROM term_reminder_sent WHERE recipient_keycloak_id = ${subjectId}`).count
        c.role_assignments = (await tx`DELETE FROM role_assignments WHERE user_keycloak_id = ${subjectId}`).count
        c.role_assignments_assigned_by = (
          await tx`UPDATE role_assignments SET assigned_by_keycloak_id = ${ERASED_MARKER} WHERE assigned_by_keycloak_id = ${subjectId}`
        ).count
        c.role_assignment_history = (
          await tx`UPDATE role_assignment_history SET user_keycloak_id = NULL WHERE user_keycloak_id = ${subjectId}`
        ).count

        // RC-BRD: operative board data, not a register record.
        c.card_assignee = (await tx`UPDATE card SET assignee_keycloak_id = NULL WHERE assignee_keycloak_id = ${subjectId}`).count
        c.card_created_by = (await tx`UPDATE card SET created_by = ${ERASED_MARKER} WHERE created_by = ${subjectId}`).count

        // Module Karenz: the mail ledger of a switch-off holds the holder's user id. Operative data.
        c.module_karenz_notice = (await tx`DELETE FROM module_karenz_notice WHERE user_id = ${subjectId}`).count

        // Chat polls that still wait to act: without a creator nothing is entered for them. The typed text goes too.
        c.poll_action = 0
        if (await tableExists(tx as unknown as PgTransaction, 'public', 'poll_action')) {
          c.poll_action = (await tx`UPDATE poll_action SET created_by = NULL, plan = plan || '{"title":"","place":""}'::jsonb WHERE created_by = ${subjectId}`).count
        }

        // User management: the other places that hold the account id, then the person in the kernel model.
        c.rights_shadow_log = (await tx`UPDATE rights_shadow_log SET user_id = NULL WHERE user_id::text = ${subjectId}`).count
        c.rollout_flag = (await tx`UPDATE rollout_flag SET set_by = ${ERASED_MARKER} WHERE set_by = ${subjectId}`).count
        c.roster_cutover_run = (await tx`UPDATE roster_cutover_run SET started_by = ${ERASED_MARKER} WHERE started_by = ${subjectId}`).count
        c.member_invite = 0
        c.member_invite_invited_by = 0
        if (await tableExists(tx as unknown as PgTransaction, 'public', 'member_invite')) {
          c.member_invite = (await tx`DELETE FROM member_invite WHERE kc_user_id::text = ${subjectId}`).count
          // one statement: once the inviter is overwritten, the rows the person wrote a note into cannot be found again
          c.member_invite_invited_by = (await tx`UPDATE member_invite SET invited_by = ${NO_ACCOUNT}, basis = basis - 'note' WHERE invited_by::text = ${subjectId}`).count
        }
        c.idt_person_erased = 0
        if (personId !== null) {
          if (inKernel) {
            await eraseKernelPerson(tx as unknown as PgTransaction, personId)
            c.idt_person_erased = 1
          } else if (await eraseKernelCopy(tx as unknown as PgTransaction, personId)) {
            c.idt_person_erased = 1
          } else {
            left.push({
              table: 'idt.person',
              column: 'idp_subject',
              rows: 1,
              reason: 'the only council admin of the kernel-model copy: name and address are blanked, the account row stays until another person holds the role (a later cutover run reads name and address again while the account exists)',
            })
          }
        }

        if (closed) {
          left.push({
            table: 'idt.person',
            column: 'idp_subject',
            rows: null,
            reason: 'the kernel model is not open to the app role yet, so its copy of the person was not looked at: run the tenant reconcile, then run the erasure again',
          })
        }

        // What stays, said out loud (MED-3): counted inside the same tx, after the writes.
        for (const col of KERNEL_RESIDUAL_COLUMNS) {
          const [{ n }] = await tx<{ n: number }[]>`
            SELECT count(*)::int AS n FROM ${tx(col.table)} WHERE ${tx(col.column)}::text = ${subjectId}`
          if (n > 0) left.push({ ...col, rows: n })
        }
        return { counts: c, residuals: left }
      }))
      // After the commit: a sealed copy that was published keeps the person legible in the sink until it is
      // published again redacted. A failure here never undoes the erasure; it is a residual of the report.
      try {
        const out = await republish({ db, tenantId, subjectId })
        counts.retained_copies_republished = out.published
        const open = out.unreachable.length + out.failed.length
        if (open > 0) {
          residuals.push({
            table: 'retained_record',
            column: 'subject_refs',
            rows: open,
            reason: 'published copy still shows the person: its sink is off or failed, the copy is republished redacted when the sink is reachable again (see the Karenz settings page)',
          })
        }
      } catch (err) {
        console.error('[erasure] republishing the retained copies after an erasure failed:', safeFailureReason(err))
        residuals.push({
          table: 'retained_record',
          column: 'subject_refs',
          rows: null,
          reason: `published copies were not checked after the erasure (${safeFailureReason(err)}): republish them redacted by hand or run the erasure again`,
        })
      }
      return { status: 'erased', counts, residuals }
    },
  }
}

export const kernelErasureHook: ModuleErasureHook<Sql> = createKernelErasureHook()
