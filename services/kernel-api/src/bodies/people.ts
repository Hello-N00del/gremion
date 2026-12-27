// services/kernel-api/src/bodies/people.ts -- persons, memberships, tenures
// (see core.ts for the rules every operation obeys).
//
// The roster rules of usermgmt U8, all one transaction per operation:
//  - SELF-GRANT FENCE: a person never places themselves into a committee with the vote, takes an office, lengthens their own office,
//    corrects their own membership or ensures their own account into a committee; they may end their own membership or tenure (resign) and place
//    themselves as a non-voting helper without an office (the one narrow case). Derived grants have the granter `system`, so the
//    grant-level self_grant never fires on them: this is the fence.
//  - A voting membership and an office always name a committee (unit_required).
//  - AN ARCHIVED COMMITTEE TAKES NOBODY: a placement and a correction lock the committee against its archive (lockCommittee).
//  - STATUTE-BOUND CHANGES (the vote, an office taken up or ended) write idt.roster_change and return its `changeId`; conferring the
//    vote on a correction names its basis (basis_required). Dates that make an ended voting membership run again confer it too, also
//    from a later day on.
//  - "END NOW" (`now: true`) stores the true day in valid_until / ended_on AND the instant in ended_at: rights end at once. A planned
//    end (a date only) leaves ended_at NULL and is live to the end of that day (idt.is_live). A successor that starts on the day a
//    predecessor ended now shifts the predecessor to the day before (roster_change note succession_day_shift); when the predecessor
//    started that very day the successor is refused (same_day_restart: start tomorrow). A row that has NOT started yet and is ended now is
//    withdrawn: it is parked on a free day in the window far before any real roster date (start and end together), so its planned dates and
//    every day up to today are free again, and no dated read shows it as a vote or an office that was ever held (see roster.ts PARKED_FROM).
//  - A TERM IS NEVER LENGTHENED BY ENDING IT: the holder's effective end is the recorded end, else the planned end plus grace. A later
//    end is refused, "end now" on a term that ran out keeps its last day, and a hand-over leaves a predecessor whose own end is earlier on
//    that day (a term end). Lengthening is a correction.
//  - Only the columns that really change are written: the derived-grant triggers fire on the columns of the SET list.
import { randomBytes } from 'node:crypto'
import { isPrivilegedCapability } from '../authz/catalogue.ts'
import { GrantError } from '../authz/errors.ts'
import { requireStepUpForOffice, roleIsPrivileged } from '../authz/roles.ts'
import { DERIVED_SOURCES, nowSecondsOf, requireRecentSignIn, requireStepUp } from '../authz/shared.ts'
import { BodiesError } from './errors.ts'
import { by, expectVersion, one, type Core, type OpCtx, type Written } from './core.ts'
import { checkBasis, endMembershipRow, endMode, endTenureRow, isCalendarDay, lockCommittee, recordChange, refuseLaterEnd, refuseSelf, requireUnit, today, updateColumns, type Basis, type EndInput, type MembershipEndReason, type TenureEndReason, type TenureRow } from './roster.ts'

export type ParticipationKind = 'elected_member' | 'non_voting_helper' | 'employee' | 'initiative_member' | 'initiative_lead'
export type MembershipSource = 'admin' | 'control_panel' | 'import' | 'provisioning'
export type TenureSource = 'election' | 'delegation' | 'appointment' | 'succession'
export type { EndInput, MembershipEndReason, TenureEndReason } from './roster.ts'

type Tx = Parameters<Parameters<Core['run']>[1]>[0]

/** A write that returns the id of the aggregate, its version and, for a statute-bound change, the id of the ledger row. */
export type WrittenChange = Written & { changeId: string | null }

const VOTE_GAINED: Partial<Record<ParticipationKind, ParticipationKind>> = { non_voting_helper: 'initiative_member' }
const VOTE_LOST: Partial<Record<ParticipationKind, ParticipationKind>> = { initiative_member: 'non_voting_helper' }

/** In an archived committee a correction never leaves a row live: its end stays before today. */
async function refuseRevival(tx: Tx, end: string | null, what: string): Promise<void> {
  if (end === null || end >= (await today(tx))) throw new BodiesError('INVALID', `${what}: its committee is archived, a correction does not make it live again`)
}

export function peopleOps(c: Core) {
  const personState = async (tx: Tx, customerId: string, personId: string): Promise<string> =>
    one(await tx<{ account_state: string }[]>`SELECT account_state FROM idt.person WHERE customer_id = ${customerId}::uuid AND person_id = ${personId}::uuid FOR UPDATE`, `person ${personId}`).account_state

  const placeable = async (tx: Tx, customerId: string, personId: string): Promise<void> => {
    const person = one(await tx<{ account_state: string }[]>`SELECT account_state FROM idt.person WHERE customer_id = ${customerId}::uuid AND person_id = ${personId}::uuid`, `person ${personId}`)
    if (person.account_state === 'erased') throw new BodiesError('INVALID', `person ${personId} is erased`)
  }

  /** The unit and the body of a committee the actor names (for the either-or authority of ensurePerson). */
  const unitBody = async (tx: Tx, customerId: string, orgUnitId: string): Promise<string> =>
    one(await tx<{ body_id: string }[]>`SELECT body_id::text FROM idt.org_unit WHERE customer_id = ${customerId}::uuid AND org_unit_id = ${orgUnitId}::uuid`, `org unit ${orgUnitId}`).body_id

  /**
   * Does the person hold, or are they about to hold, anything outside this committee: a membership or an office (however far ahead it starts) of another
   * committee or of none, or a direct grant that is not tied to it? Rights derived from a roster row are found through the row itself.
   */
  const holdsOutside = async (tx: Tx, customerId: string, personId: string, unitId: string): Promise<boolean> =>
    one(
      await tx<{ held: boolean }[]>`
        SELECT (
          EXISTS (SELECT 1 FROM idt.membership m
                   WHERE m.customer_id = ${customerId}::uuid AND m.person_id = ${personId}::uuid AND m.org_unit_id IS DISTINCT FROM ${unitId}::uuid
                     AND (m.valid_until IS NULL OR m.valid_until >= current_date) AND (m.ended_at IS NULL OR m.ended_at > now()))
          OR EXISTS (SELECT 1 FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id AND s.customer_id = t.customer_id
                      WHERE t.customer_id = ${customerId}::uuid AND t.person_id = ${personId}::uuid AND s.org_unit_id IS DISTINCT FROM ${unitId}::uuid
                        AND (t.ended_on IS NULL OR t.ended_on >= current_date) AND (t.ended_at IS NULL OR t.ended_at > now()))
          OR EXISTS (SELECT 1 FROM idt.authz_grant g
                      WHERE g.customer_id = ${customerId}::uuid AND g.subject_person_id = ${personId}::uuid AND g.state IN ('active', 'scheduled')
                        AND (g.valid_until IS NULL OR g.valid_until > now()) AND g.source NOT IN ('membership_default', 'seat_tenure')
                        AND (g.resource_kind IS DISTINCT FROM 'org_unit' OR g.resource_id IS DISTINCT FROM ${unitId}::uuid))
        ) AS held`,
      'holdings of the person',
    ).held

  /**
   * Binding a sign-in to an invited person hands that account what the person already holds. With a privileged office or grant among it, the
   * binding is handled like giving that standing directly, before the first write: a caller who is not customer-wide binds only when the
   * privileged standing comes from the roster and they could place it themselves (idt.membership.manage in the committee), never a right
   * granted directly; and a signed-in caller needs the fresh login. A person without privileged standing asks for nothing.
   */
  const checkStandingForBinding = async (ctx: OpCtx, tx: Tx, personId: string, committee: { unitId: string; bodyId: string } | null): Promise<void> => {
    const held = await tx<{ role_key: string | null; capability_key: string | null; source: string }[]>`
      SELECT role_key, capability_key, source FROM idt.authz_grant
       WHERE customer_id = ${ctx.customerId}::uuid AND subject_person_id = ${personId}::uuid AND state IN ('active', 'scheduled') AND (valid_until IS NULL OR valid_until > now())`
    const privileged: { source: string }[] = []
    for (const g of held) {
      if (g.role_key !== null ? await roleIsPrivileged(tx, g.role_key) : isPrivilegedCapability(g.capability_key!)) privileged.push(g)
    }
    if (privileged.length === 0) return
    // `committee` is null for a customer-wide administrator
    if (committee && (privileged.some((g) => !DERIVED_SOURCES.has(g.source)) || !(await c.may(ctx, tx, 'membership.start', committee.bodyId, committee.unitId)))) {
      throw new GrantError('unit_scope', 'the person holds a privileged office or right: a customer-wide administrator activates them')
    }
    if (ctx.actor.kind === 'person') requireStepUp(ctx.claims ?? {}, nowSecondsOf(ctx))
  }

  return {
    // -------------------------------------------------------------- persons
    invitePerson: (ctx: OpCtx, i: { email: string; displayName: string }): Promise<Written & { personId: string }> =>
      c.run(ctx, async (tx) => {
        await c.allow(ctx, tx, 'person.invite', null)
        const a = by(ctx.actor)
        const pseudonym = `p_${randomBytes(12).toString('hex')}`
        const r = one(
          await tx<{ person_id: string; row_version: number }[]>`
            INSERT INTO idt.person (customer_id, display_name, email, pseudonym, created_by_kind, created_by, updated_by_kind, updated_by)
            VALUES (${ctx.customerId}::uuid, ${i.displayName}, ${i.email}, ${pseudonym}, ${a.kind}, ${a.id}, ${a.kind}, ${a.id})
            RETURNING person_id, row_version::int AS row_version`,
          'person insert',
        )
        await c.emit(tx, ctx, 'person.invited', r.row_version, r.person_id, { person_id: r.person_id, customer_id: ctx.customerId })
        return { personId: r.person_id, rowVersion: r.row_version }
      }),

    /**
     * The one producer of idp_subject: the person of this subject, or of this e-mail address, or a new one (invited, then active in the
     * same transaction). Idempotent. The actor needs idt.person.manage customer-wide, or idt.invite.send in the committee named by
     * `orgUnitId`. A person never ensures their own account into a committee (the self-grant fence). A committee admin binds a subject to an
     * invited person only when that person holds nothing outside the committee (a customer-wide administrator activates anyone). Binding a
     * person with privileged standing asks for more (checkStandingForBinding).
     */
    ensurePerson: (
      ctx: OpCtx,
      i: { idpSubject: string; displayName: string; email: string; orgUnitId?: string | null },
    ): Promise<Written & { personId: string; accountState: string; created: boolean }> =>
      c.run(ctx, async (tx) => {
        const customerWide = await c.may(ctx, tx, 'person.ensure', null)
        let committee: { unitId: string; bodyId: string } | null = null
        if (!customerWide) {
          if (!i.orgUnitId) throw new BodiesError('FORBIDDEN', 'person.ensure is not permitted for this caller')
          committee = { unitId: i.orgUnitId, bodyId: await unitBody(tx, ctx.customerId, i.orgUnitId) }
          await c.allow(ctx, tx, 'person.ensure_in_unit', committee.bodyId, committee.unitId)
        }
        const a = by(ctx.actor)
        const found = await tx<{ person_id: string; idp_subject: string | null; account_state: string; row_version: number }[]>`
          SELECT person_id::text, idp_subject, account_state, row_version::int AS row_version FROM idt.person
           WHERE customer_id = ${ctx.customerId}::uuid AND account_state <> 'erased' AND (idp_subject = ${i.idpSubject} OR email_lower = lower(${i.email}))
           ORDER BY (idp_subject = ${i.idpSubject}) DESC FOR UPDATE`
        const existing = found[0]
        if (existing) {
          if (existing.idp_subject !== null && existing.idp_subject !== i.idpSubject) throw new BodiesError('CONFLICT', 'the e-mail address belongs to another account', 'person_email_lower_key')
          if (i.orgUnitId) refuseSelf(ctx, existing.person_id, 'ensures into a committee')
          if (existing.idp_subject === null && existing.account_state === 'invited') {
            // a committee admin binds an identity to a person who has nothing outside their committee: binding a subject to someone who holds an office or
            // a right elsewhere would hand that standing to whoever signs in as the subject (activating any invited person is a customer-wide right)
            if (!customerWide && (await holdsOutside(tx, ctx.customerId, existing.person_id, i.orgUnitId!))) {
              throw new GrantError('unit_scope', 'the person holds a membership, an office or a right outside this committee: a customer-wide administrator activates them')
            }
            await checkStandingForBinding(ctx, tx, existing.person_id, committee)
            const act = one(
              await tx<{ row_version: number; activated_at: Date }[]>`
                UPDATE idt.person SET account_state = 'active', idp_subject = ${i.idpSubject}, activated_at = now(), updated_by_kind = ${a.kind}, updated_by = ${a.id}
                 WHERE customer_id = ${ctx.customerId}::uuid AND person_id = ${existing.person_id}::uuid RETURNING row_version::int AS row_version, activated_at`,
              'person activate',
            )
            await c.emit(tx, ctx, 'person.activated', act.row_version, existing.person_id, { person_id: existing.person_id, activated_at: act.activated_at.toISOString() })
            return { personId: existing.person_id, rowVersion: act.row_version, accountState: 'active', created: false }
          }
          return { personId: existing.person_id, rowVersion: existing.row_version, accountState: existing.account_state, created: false }
        }
        const pseudonym = `p_${randomBytes(12).toString('hex')}`
        const r = one(
          await tx<{ person_id: string; row_version: number }[]>`
            INSERT INTO idt.person (customer_id, display_name, email, pseudonym, created_by_kind, created_by, updated_by_kind, updated_by)
            VALUES (${ctx.customerId}::uuid, ${i.displayName}, ${i.email}, ${pseudonym}, ${a.kind}, ${a.id}, ${a.kind}, ${a.id})
            RETURNING person_id, row_version::int AS row_version`,
          'person insert',
        )
        await c.emit(tx, ctx, 'person.invited', r.row_version, r.person_id, { person_id: r.person_id, customer_id: ctx.customerId })
        const act = one(
          await tx<{ row_version: number; activated_at: Date }[]>`
            UPDATE idt.person SET account_state = 'active', idp_subject = ${i.idpSubject}, activated_at = now(), updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND person_id = ${r.person_id}::uuid RETURNING row_version::int AS row_version, activated_at`,
          'person activate',
        )
        await c.emit(tx, ctx, 'person.activated', act.row_version, r.person_id, { person_id: r.person_id, activated_at: act.activated_at.toISOString() })
        return { personId: r.person_id, rowVersion: act.row_version, accountState: 'active', created: true }
      }),

    activatePerson: (ctx: OpCtx, personId: string, i: { idpSubject: string }): Promise<Written & { personId: string }> =>
      c.run(ctx, async (tx) => {
        const state = await personState(tx, ctx.customerId, personId)
        await c.allow(ctx, tx, 'person.activate', null)
        if (state !== 'invited') throw new BodiesError('INVALID', `person ${personId} is ${state}, only an invited person is activated`)
        const a = by(ctx.actor)
        const r = one(
          await tx<{ row_version: number; activated_at: Date }[]>`
            UPDATE idt.person SET account_state = 'active', idp_subject = ${i.idpSubject}, activated_at = now(), updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND person_id = ${personId}::uuid RETURNING row_version::int AS row_version, activated_at`,
          'person activate',
        )
        await c.emit(tx, ctx, 'person.activated', r.row_version, personId, { person_id: personId, activated_at: r.activated_at.toISOString() })
        return { personId, rowVersion: r.row_version }
      }),

    disablePerson: (ctx: OpCtx, personId: string): Promise<Written & { personId: string }> =>
      c.run(ctx, async (tx) => {
        const state = await personState(tx, ctx.customerId, personId)
        await c.allow(ctx, tx, 'person.disable', null)
        if (state !== 'active') throw new BodiesError('INVALID', `person ${personId} is ${state}, only an active person is disabled`)
        const a = by(ctx.actor)
        const r = one(
          await tx<{ row_version: number; disabled_at: Date }[]>`
            UPDATE idt.person SET account_state = 'disabled', disabled_at = now(), updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND person_id = ${personId}::uuid RETURNING row_version::int AS row_version, disabled_at`,
          'person disable',
        )
        await c.emit(tx, ctx, 'person.disabled', r.row_version, personId, { person_id: personId, disabled_at: r.disabled_at.toISOString() })
        return { personId, rowVersion: r.row_version }
      }),

    enablePerson: (ctx: OpCtx, personId: string): Promise<Written & { personId: string }> =>
      c.run(ctx, async (tx) => {
        const state = await personState(tx, ctx.customerId, personId)
        await c.allow(ctx, tx, 'person.enable', null)
        if (state !== 'disabled') throw new BodiesError('INVALID', `person ${personId} is ${state}, only a disabled person is enabled`)
        const a = by(ctx.actor)
        const v = one(
          await tx<{ row_version: number }[]>`
            UPDATE idt.person SET account_state = 'active', disabled_at = NULL, updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND person_id = ${personId}::uuid RETURNING row_version::int AS row_version`,
          'person enable',
        ).row_version
        await c.emit(tx, ctx, 'person.enabled', v, personId, { person_id: personId })
        return { personId, rowVersion: v }
      }),

    // ---------------------------------------------------------- memberships
    startMembership: (
      ctx: OpCtx,
      i: {
        personId: string
        bodyId: string
        orgUnitId?: string | null
        participationKind: ParticipationKind
        voting: boolean
        validFrom: string
        validUntil?: string | null
        wahlperiodeId?: string | null
        source: MembershipSource
        basis?: Basis | null
      },
    ): Promise<WrittenChange & { membershipId: string }> =>
      c.run(ctx, async (tx) => {
        await c.allow(ctx, tx, 'membership.start', i.bodyId, i.orgUnitId ?? null)
        // a voting membership names a committee (the vote is held and counted per committee); a non-voting helper is refused by the database itself
        if (i.voting && i.participationKind !== 'non_voting_helper') requireUnit(i.orgUnitId, 'a voting membership')
        await c.activeBody(tx, ctx.customerId, i.bodyId)
        if (i.orgUnitId) {
          const unit = one(await tx<{ state: string }[]>`SELECT state FROM idt.org_unit WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${i.orgUnitId}::uuid AND body_id = ${i.bodyId}::uuid FOR SHARE`, `org unit ${i.orgUnitId} of body ${i.bodyId}`)
          if (unit.state !== 'active') throw new BodiesError('INVALID', `org unit ${i.orgUnitId} is archived`)
        }
        await placeable(tx, ctx.customerId, i.personId)
        // the one narrow self-placement: as a non-voting helper, no vote (a membership is no office)
        refuseSelf(ctx, i.personId, 'places', i.participationKind === 'non_voting_helper' && i.voting === false)
        const a = by(ctx.actor)
        // a predecessor of the same kind that ended NOW on the very day this one starts would overlap it (the ranges are inclusive)
        const prev = await tx<{ membership_id: string; valid_from: string; voting: boolean; row_version: number; wahlperiode_id: string | null }[]>`
          SELECT membership_id::text, valid_from::text, voting, row_version::int AS row_version, wahlperiode_id::text FROM idt.membership
           WHERE customer_id = ${ctx.customerId}::uuid AND person_id = ${i.personId}::uuid AND body_id = ${i.bodyId}::uuid
             AND coalesce(org_unit_id, body_id) = coalesce(${i.orgUnitId ?? null}::uuid, ${i.bodyId}::uuid) AND participation_kind = ${i.participationKind}
             AND ended_at IS NOT NULL AND ended_at <= now() AND valid_until = ${i.validFrom}::date FOR UPDATE`
        const dayBefore = prev.length > 0 ? one(await tx<{ d: string }[]>`SELECT (${i.validFrom}::date - 1)::text AS d`, 'day').d : ''
        for (const p of prev) {
          if (p.valid_from >= i.validFrom) throw new GrantError('same_day_restart', 'the earlier membership started and ended today: start the new one tomorrow')
          const v = await updateColumns(tx, 'idt.membership', 'membership_id', p.membership_id, ctx.customerId, [{ column: 'valid_until', value: dayBefore, cast: 'date' }], a)
          await c.emit(tx, ctx, 'membership.corrected', v, p.membership_id, { membership_id: p.membership_id, changed: ['valid_until'], valid_from: p.valid_from, valid_until: dayBefore, voting: p.voting })
          await recordChange(tx, ctx, { bodyId: i.bodyId, orgUnitId: i.orgUnitId ?? null, kind: 'term_shift', personId: i.personId, membershipId: p.membership_id, noteCode: 'succession_day_shift' })
        }
        // voting is NOT pre-checked for a non_voting_helper: membership_voting_check (23514) is the guard.
        const r = one(
          await tx<{ membership_id: string; row_version: number }[]>`
            INSERT INTO idt.membership (customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, valid_until, wahlperiode_id, source,
                                        created_by_kind, created_by, updated_by_kind, updated_by)
            VALUES (${ctx.customerId}::uuid, ${i.bodyId}::uuid, ${i.orgUnitId ?? null}, ${i.personId}::uuid, ${i.participationKind}, ${i.voting}, ${i.validFrom}::date,
                    ${i.validUntil ?? null}::date, ${i.wahlperiodeId ?? null}, ${i.source}, ${a.kind}, ${a.id}, ${a.kind}, ${a.id})
            RETURNING membership_id, row_version::int AS row_version`,
          'membership insert',
        )
        await c.emit(tx, ctx, 'membership.started', r.row_version, r.membership_id, {
          membership_id: r.membership_id, body_id: i.bodyId, org_unit_id: i.orgUnitId ?? null, person_id: i.personId, participation_kind: i.participationKind, voting: i.voting, valid_from: i.validFrom,
        })
        const changeId = i.voting
          ? await recordChange(tx, ctx, {
              bodyId: i.bodyId, orgUnitId: i.orgUnitId ?? null, kind: 'voting', personId: i.personId, membershipId: r.membership_id,
              before: null, after: { voting: true, participation_kind: i.participationKind }, basis: i.basis ?? null,
            })
          : null
        return { membershipId: r.membership_id, rowVersion: r.row_version, changeId }
      }),

    /**
     * Corrects a membership. Only the columns that really change are written (the derived-grant triggers fire on the columns of the SET
     * list). Conferring the vote names its basis; a non-voting helper who gets the vote becomes an initiative member in the same call
     * (kind and flag together), and the reverse for an initiative member who loses it. A correction of the dates that makes an ended voting
     * membership run again (idt.is_live on its end and its end instant; the start may lie ahead) gives the vote like `voting: true`: basis
     * and roster_change row. One row for the vote.
     */
    correctMembership: (
      ctx: OpCtx,
      membershipId: string,
      i: { voting?: boolean; validFrom?: string; validUntil?: string | null; wahlperiodeId?: string | null; basis?: Basis | null; expectedVersion?: number },
    ): Promise<WrittenChange & { membershipId: string }> =>
      c.run(ctx, async (tx) => {
        const at = one(await tx<{ org_unit_id: string | null }[]>`SELECT org_unit_id::text FROM idt.membership WHERE customer_id = ${ctx.customerId}::uuid AND membership_id = ${membershipId}::uuid`, `membership ${membershipId}`)
        const committee = at.org_unit_id === null ? null : await lockCommittee(tx, ctx.customerId, at.org_unit_id)
        const m = one(
          await tx<{ body_id: string; org_unit_id: string | null; person_id: string; participation_kind: ParticipationKind; voting: boolean; valid_from: string; valid_until: string | null; wahlperiode_id: string | null; row_version: number; dead: boolean; over: boolean }[]>`
            SELECT body_id, org_unit_id, person_id, participation_kind, voting, valid_from::text AS valid_from, valid_until::text AS valid_until, wahlperiode_id, row_version::int AS row_version,
                   (ended_at IS NOT NULL AND ended_at <= now()) AS dead, (valid_until IS NOT NULL AND valid_until < current_date) AS over
              FROM idt.membership WHERE customer_id = ${ctx.customerId}::uuid AND membership_id = ${membershipId}::uuid FOR UPDATE`,
          `membership ${membershipId}`,
        )
        await c.allow(ctx, tx, 'membership.correct', m.body_id, m.org_unit_id)
        refuseSelf(ctx, m.person_id, 'corrects the membership of')
        expectVersion(m.row_version, i.expectedVersion, `membership ${membershipId}`)
        const basis = checkBasis(i.basis)
        const votingChanges = i.voting !== undefined && i.voting !== m.voting
        if (votingChanges && i.voting === true) {
          requireUnit(m.org_unit_id, 'a voting membership')
          if (basis === null) throw new GrantError('basis_required', 'conferring the vote names what it is based on')
        }
        // kind and flag change together: a helper who gets the vote is an initiative member, an initiative member who loses it is a helper
        const kind = votingChanges ? (i.voting ? VOTE_GAINED : VOTE_LOST)[m.participation_kind] ?? m.participation_kind : m.participation_kind
        const next = {
          voting: votingChanges ? i.voting! : m.voting,
          participation_kind: kind,
          valid_from: i.validFrom ?? m.valid_from,
          valid_until: i.validUntil === undefined ? m.valid_until : i.validUntil,
          wahlperiode_id: i.wahlperiodeId === undefined ? m.wahlperiode_id : i.wahlperiodeId,
        }
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== m[k])
        if (changed.length === 0) throw new BodiesError('INVALID', `the correction of membership ${membershipId} changes nothing`)
        if (committee === 'archived' && !m.dead) await refuseRevival(tx, next.valid_until, `membership ${membershipId}`)
        // the term ran out with the vote, and the corrected end is today or later: the vote is given again, now or from the corrected start on
        const votesAgain = m.voting && next.voting && m.over && !m.dead && (next.valid_until === null || next.valid_until >= (await today(tx)))
        if (votesAgain && basis === null) throw new GrantError('basis_required', 'making an ended voting membership live again names what it is based on')
        const CAST: Record<keyof typeof next, string> = { voting: 'boolean', participation_kind: 'text', valid_from: 'date', valid_until: 'date', wahlperiode_id: 'uuid' }
        const v = await updateColumns(tx, 'idt.membership', 'membership_id', membershipId, ctx.customerId, changed.map((k) => ({ column: k, value: next[k], cast: CAST[k] })), by(ctx.actor))
        await c.emit(tx, ctx, 'membership.corrected', v, membershipId, { membership_id: membershipId, changed, valid_from: next.valid_from, valid_until: next.valid_until, voting: next.voting })
        const changeId = votingChanges || votesAgain
          ? await recordChange(tx, ctx, {
              bodyId: m.body_id, orgUnitId: m.org_unit_id, kind: 'voting', personId: m.person_id, membershipId,
              before: { voting: m.voting && !votesAgain, participation_kind: m.participation_kind }, after: { voting: next.voting, participation_kind: next.participation_kind }, basis,
            })
          : null
        return { membershipId, rowVersion: v, changeId }
      }),

    /**
     * Ends a membership. "Ended" means an end_reason was recorded, NOT that valid_until is set: a fixed-term membership
     * (valid_until in the future, no end_reason) is still open and may be ended early, to an earlier-or-equal date.
     * It can never be pushed further out here (that is a correction). `now: true` ends it at once (today AND the instant), also when a
     * planned end is recorded but still ahead.
     */
    endMembership: (ctx: OpCtx, membershipId: string, i: EndInput & { validUntil?: string; endReason: MembershipEndReason }): Promise<WrittenChange & { membershipId: string }> =>
      c.run(ctx, async (tx) => {
        const m = one(
          await tx<{ membership_id: string; body_id: string; org_unit_id: string | null; person_id: string; participation_kind: string; voting: boolean; end_reason: string | null; valid_from: string; valid_until: string | null; over: boolean }[]>`
            SELECT membership_id::text, body_id, org_unit_id, person_id, participation_kind, voting, end_reason, valid_from::text AS valid_from, valid_until::text AS valid_until,
                   ((valid_until IS NOT NULL AND valid_until < current_date) OR (ended_at IS NOT NULL AND ended_at <= now())) AS over
              FROM idt.membership WHERE customer_id = ${ctx.customerId}::uuid AND membership_id = ${membershipId}::uuid FOR UPDATE`,
          `membership ${membershipId}`,
        )
        await c.allow(ctx, tx, 'membership.end', m.body_id, m.org_unit_id)
        const endedOn = i.endedOn ?? i.validUntil
        const mode = endMode({ ...(i.now !== undefined ? { now: i.now } : {}), ...(endedOn !== undefined ? { endedOn } : {}) }, `membership ${membershipId}`)
        // "ended" means an end was recorded; the one thing a recorded end still AHEAD (a planned term end) allows is ending now: a removal takes
        // effect at once whatever was planned (an end already past, or any later change of the date, is a correction)
        if (m.end_reason !== null && (m.over || mode !== 'now')) throw new BodiesError('INVALID', `membership ${membershipId} is already ended`)
        if (mode === 'now') {
          if (m.valid_until !== null && m.valid_until < (await today(tx))) throw new BodiesError('INVALID', `membership ${membershipId} is already over`)
        } else if (m.valid_until !== null && endedOn! > m.valid_until) {
          throw new BodiesError('INVALID', `membership ${membershipId} ends before ${endedOn}: ending a membership never extends it (correct it instead)`)
        }
        // ending the own membership is the person's own affair
        if (ctx.confirmRemovals && m.person_id !== ctx.actor.id) requireRecentSignIn(ctx.claims ?? {}, nowSecondsOf(ctx))
        const out = await endMembershipRow(c, tx, ctx, m, { ...(mode === 'now' ? { now: true } : { endedOn: endedOn! }), endReason: i.endReason, basis: i.basis ?? null })
        return { membershipId, rowVersion: out.rowVersion, changeId: out.changeId }
      }),

    // -------------------------------------------------------------- tenures
    /**
     * Starts a tenure of `personId` on `seatId`. With `succession: true` the
     * seat's open tenure ends the day before (end_reason 'succeeded'; the new
     * tenure's source is 'succession') in the SAME transaction, so a
     * single-holder seat never has two holders (the gist EXCLUDE would refuse
     * it) and both events commit together. A tenure that ended NOW on the very day
     * this one starts moves to the day before (succession_day_shift).
     */
    startTenure: (
      ctx: OpCtx,
      i: { seatId: string; personId: string; startsOn: string; plannedEndOn?: string | null; wahlperiodeId?: string | null; source: TenureSource; mandateBeschlussRef?: string | null; succession?: boolean; basis?: Basis | null },
    ): Promise<WrittenChange & { tenureId: string }> =>
      c.run(ctx, async (tx) => {
        // the committee before the seat (lockCommittee); a seat that moved in between is read again by the next request
        const at = one(await tx<{ org_unit_id: string | null }[]>`SELECT org_unit_id::text FROM idt.seat WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${i.seatId}::uuid`, `seat ${i.seatId}`)
        const committee = at.org_unit_id === null ? null : await lockCommittee(tx, ctx.customerId, at.org_unit_id)
        const s = one(
          await tx<{ body_id: string; org_unit_id: string | null; holder_cardinality: string; seat_kind: string; state: string; conferred_role_key: string | null; grace_days: number }[]>`
            SELECT body_id, org_unit_id, holder_cardinality, seat_kind, state, conferred_role_key, grace_days FROM idt.seat WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${i.seatId}::uuid FOR UPDATE`,
          `seat ${i.seatId}`,
        )
        if (s.org_unit_id !== at.org_unit_id) throw new BodiesError('CONFLICT', `seat ${i.seatId} moved to another committee while it was read`)
        await c.allow(ctx, tx, 'tenure.start', s.body_id, s.org_unit_id)
        if (committee === 'archived') throw new BodiesError('INVALID', `org unit ${s.org_unit_id} is archived`)
        if (s.state !== 'active') throw new BodiesError('INVALID', `seat ${i.seatId} is retired`)
        refuseSelf(ctx, i.personId, 'takes an office for')
        requireUnit(s.org_unit_id, 'an office')
        await placeable(tx, ctx.customerId, i.personId)
        const a = by(ctx.actor)
        const basis = checkBasis(i.basis)
        // an office whose bundle holds a privileged right is given like the same role directly: a fresh login, before the first write (the hand-over below included)
        await requireStepUpForOffice(tx, ctx, s.conferred_role_key)
        // a hand-over happens on a single-holder seat with an open holder only; the caller's source stays unless a predecessor really was ended
        let source: TenureSource = i.source
        if (i.succession && s.holder_cardinality === 'single') {
          // the predecessor ends the day before the new start, or on the last day of their own term when that is earlier (then it is a term end)
          const [prev] = await tx<{ tenure_id: string; body_id: string; person_id: string; starts_on: string; ended_day: string; ran_out: boolean | null }[]>`
            SELECT tenure_id, body_id, person_id, starts_on::text AS starts_on, least(${i.startsOn}::date - 1, planned_end_on + ${s.grace_days}::int)::text AS ended_day,
                   planned_end_on + ${s.grace_days}::int < ${i.startsOn}::date - 1 AS ran_out FROM idt.tenure
             WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${i.seatId}::uuid AND ended_on IS NULL FOR UPDATE`
          if (prev) {
            source = 'succession'
            if (prev.starts_on > prev.ended_day) throw new GrantError('same_day_restart', 'the holder before started today: start the new tenure tomorrow')
            const endReason: TenureEndReason = prev.ran_out === true ? 'term_end' : 'succeeded'
            const e = await updateColumns(tx, 'idt.tenure', 'tenure_id', prev.tenure_id, ctx.customerId, [
              { column: 'ended_on', value: prev.ended_day, cast: 'date' },
              { column: 'end_reason', value: endReason, cast: 'text' },
            ], a)
            await c.emit(tx, ctx, 'tenure.ended', e, prev.tenure_id, { tenure_id: prev.tenure_id, seat_id: i.seatId, seat_kind: s.seat_kind, body_id: prev.body_id, person_id: prev.person_id, ended_on: prev.ended_day, end_reason: endReason })
            await recordChange(tx, ctx, { bodyId: s.body_id, orgUnitId: s.org_unit_id, kind: 'office_end', personId: prev.person_id, tenureId: prev.tenure_id, before: { seat_id: i.seatId }, after: { ended_on: prev.ended_day, end_reason: endReason }, basis })
          }
        }
        // a holder that ended NOW on the very day this one starts would overlap it (inclusive ranges): the earlier one moves to the day before
        if (s.holder_cardinality === 'single') {
          const shifted = await tx<{ tenure_id: string; body_id: string; person_id: string; starts_on: string; ended_day: string }[]>`
            SELECT tenure_id, body_id, person_id, starts_on::text AS starts_on, (${i.startsOn}::date - 1)::text AS ended_day FROM idt.tenure
             WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${i.seatId}::uuid AND ended_at IS NOT NULL AND ended_at <= now() AND ended_on = ${i.startsOn}::date FOR UPDATE`
          for (const p of shifted) {
            if (p.starts_on > p.ended_day) throw new GrantError('same_day_restart', 'the holder before started and ended today: start the new tenure tomorrow')
            const e = await updateColumns(tx, 'idt.tenure', 'tenure_id', p.tenure_id, ctx.customerId, [{ column: 'ended_on', value: p.ended_day, cast: 'date' }], a)
            await c.emit(tx, ctx, 'tenure.corrected', e, p.tenure_id, { tenure_id: p.tenure_id, seat_kind: s.seat_kind, changed: ['ended_on'], starts_on: p.starts_on, ended_on: p.ended_day })
            await recordChange(tx, ctx, { bodyId: s.body_id, orgUnitId: s.org_unit_id, kind: 'term_shift', personId: p.person_id, tenureId: p.tenure_id, noteCode: 'succession_day_shift' })
          }
        }
        const r = one(
          await tx<{ tenure_id: string; row_version: number }[]>`
            INSERT INTO idt.tenure (customer_id, body_id, seat_id, seat_holder_cardinality, person_id, wahlperiode_id, starts_on, planned_end_on, source, mandate_beschluss_ref,
                                    created_by_kind, created_by, updated_by_kind, updated_by)
            VALUES (${ctx.customerId}::uuid, ${s.body_id}::uuid, ${i.seatId}::uuid, ${s.holder_cardinality}, ${i.personId}::uuid, ${i.wahlperiodeId ?? null}, ${i.startsOn}::date,
                    ${i.plannedEndOn ?? null}::date, ${source}, ${i.mandateBeschlussRef ?? null}, ${a.kind}, ${a.id}, ${a.kind}, ${a.id})
            RETURNING tenure_id, row_version::int AS row_version`,
          'tenure insert',
        )
        await c.emit(tx, ctx, 'tenure.started', r.row_version, r.tenure_id, {
          tenure_id: r.tenure_id, seat_id: i.seatId, seat_kind: s.seat_kind, body_id: s.body_id, person_id: i.personId, starts_on: i.startsOn, source, mandate_beschluss_ref: i.mandateBeschlussRef ?? null,
        })
        const changeId = await recordChange(tx, ctx, {
          bodyId: s.body_id, orgUnitId: s.org_unit_id, kind: 'office_assign', personId: i.personId, tenureId: r.tenure_id, before: null, after: { seat_id: i.seatId, starts_on: i.startsOn, source }, basis,
        })
        return { tenureId: r.tenure_id, rowVersion: r.row_version, changeId }
      }),

    correctTenure: (ctx: OpCtx, tenureId: string, i: { startsOn?: string; plannedEndOn?: string | null; endedOn?: string; expectedVersion?: number }): Promise<Written & { tenureId: string }> =>
      c.run(ctx, async (tx) => {
        const at = one(await tx<{ org_unit_id: string | null }[]>`
          SELECT s.org_unit_id::text FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id AND s.customer_id = t.customer_id WHERE t.customer_id = ${ctx.customerId}::uuid AND t.tenure_id = ${tenureId}::uuid`, `tenure ${tenureId}`)
        const committee = at.org_unit_id === null ? null : await lockCommittee(tx, ctx.customerId, at.org_unit_id)
        const t = one(
          await tx<{ body_id: string; org_unit_id: string | null; person_id: string; starts_on: string; planned_end_on: string | null; ended_on: string | null; row_version: number; seat_kind: string; conferred_role_key: string | null; dead: boolean }[]>`
            SELECT (t.ended_at IS NOT NULL AND t.ended_at <= now()) AS dead, t.body_id, s.org_unit_id, t.person_id::text AS person_id, t.starts_on::text AS starts_on, t.planned_end_on::text AS planned_end_on, t.ended_on::text AS ended_on, t.row_version::int AS row_version, s.seat_kind, s.conferred_role_key
              FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id AND s.customer_id = t.customer_id WHERE t.customer_id = ${ctx.customerId}::uuid AND t.tenure_id = ${tenureId}::uuid FOR UPDATE OF t`,
          `tenure ${tenureId}`,
        )
        await c.allow(ctx, tx, 'tenure.correct', t.body_id, t.org_unit_id)
        expectVersion(t.row_version, i.expectedVersion, `tenure ${tenureId}`)
        // the three dates are compared as days below, so only the one spelling is taken
        for (const [field, v] of [['startsOn', i.startsOn], ['plannedEndOn', i.plannedEndOn], ['endedOn', i.endedOn]] as const) {
          if (v === undefined || (field === 'plannedEndOn' && v === null)) continue
          if (!isCalendarDay(v)) throw new BodiesError('INVALID', `tenure ${tenureId}: ${field} is a calendar day written YYYY-MM-DD`)
        }
        if (i.endedOn !== undefined && t.ended_on === null) throw new BodiesError('INVALID', `tenure ${tenureId} is open: end it with endTenure, a correction only moves an existing end`)
        const next = { starts_on: i.startsOn ?? t.starts_on, planned_end_on: i.plannedEndOn === undefined ? t.planned_end_on : i.plannedEndOn, ended_on: i.endedOn ?? t.ended_on }
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== t[k])
        if (changed.length === 0) throw new BodiesError('INVALID', `the correction of tenure ${tenureId} changes nothing`)
        if (committee === 'archived' && !t.dead) await refuseRevival(tx, next.ended_on, `tenure ${tenureId}`)
        // a correction that lengthens the time in office (an earlier start, a later or removed planned end, a later end) gives the rights of the office again:
        // with a privileged right in the bundle that is issuing the role, so it asks for the fresh login; shortening the term asks for nothing
        const lengthens = next.starts_on < t.starts_on
          || (t.planned_end_on !== null && (next.planned_end_on === null || next.planned_end_on > t.planned_end_on))
          || (t.ended_on !== null && next.ended_on !== null && next.ended_on > t.ended_on)
        if (lengthens) {
          refuseSelf(ctx, t.person_id, 'lengthens an office of')
          await requireStepUpForOffice(tx, ctx, t.conferred_role_key)
        }
        const v = await updateColumns(tx, 'idt.tenure', 'tenure_id', tenureId, ctx.customerId, changed.map((k) => ({ column: k, value: next[k], cast: 'date' })), by(ctx.actor))
        await c.emit(tx, ctx, 'tenure.corrected', v, tenureId, { tenure_id: tenureId, seat_kind: t.seat_kind, changed, starts_on: next.starts_on, ended_on: next.ended_on })
        return { tenureId, rowVersion: v }
      }),

    endTenure: (ctx: OpCtx, tenureId: string, i: EndInput & { endReason: TenureEndReason }): Promise<WrittenChange & { tenureId: string }> =>
      c.run(ctx, async (tx) => {
        const t = one(
          await tx<(TenureRow & { over: boolean; conferred_role_key: string | null })[]>`
            SELECT t.tenure_id::text, t.body_id::text, s.org_unit_id::text, t.seat_id::text, t.person_id::text, t.ended_on::text AS ended_on, s.seat_kind, t.starts_on::text AS starts_on, s.conferred_role_key,
                   (t.planned_end_on + s.grace_days)::text AS planned_until,
                   ((t.ended_on IS NOT NULL AND t.ended_on < current_date) OR (t.ended_at IS NOT NULL AND t.ended_at <= now())) AS over
              FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id AND s.customer_id = t.customer_id WHERE t.customer_id = ${ctx.customerId}::uuid AND t.tenure_id = ${tenureId}::uuid FOR UPDATE OF t`,
          `tenure ${tenureId}`,
        )
        await c.allow(ctx, tx, 'tenure.end', t.body_id, t.org_unit_id)
        if (t.ended_on !== null && (t.over || i.now !== true)) throw new BodiesError('INVALID', `tenure ${tenureId} is already ended`)
        refuseLaterEnd(t, i)
        // ending the holder of an office with a privileged right is revoking the same role directly: a fresh login, before the first write
        await requireStepUpForOffice(tx, ctx, t.conferred_role_key)
        const out = await endTenureRow(c, tx, ctx, t, i)
        return { tenureId, rowVersion: out.rowVersion, changeId: out.changeId }
      }),

    /** Ends many tenures in ONE transaction (at most 200): one refusal, one unknown id, and none is ended. */
    endTenuresBulk: (ctx: OpCtx, i: EndInput & { tenureIds: readonly string[]; endReason: TenureEndReason }): Promise<{ tenures: { tenureId: string; rowVersion: number; changeId: string }[] }> =>
      c.run(ctx, async (tx) => {
        const ids = [...new Set(i.tenureIds)]
        if (ids.length === 0 || ids.length > 200) throw new BodiesError('INVALID', 'tenureIds holds between 1 and 200 tenures')
        const rows = await tx<(TenureRow & { over: boolean; conferred_role_key: string | null })[]>`
          SELECT t.tenure_id::text, t.body_id::text, s.org_unit_id::text, t.seat_id::text, t.person_id::text, t.ended_on::text AS ended_on, s.seat_kind, t.starts_on::text AS starts_on, s.conferred_role_key,
                   (t.planned_end_on + s.grace_days)::text AS planned_until,
                   ((t.ended_on IS NOT NULL AND t.ended_on < current_date) OR (t.ended_at IS NOT NULL AND t.ended_at <= now())) AS over
            FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id AND s.customer_id = t.customer_id
           WHERE t.customer_id = ${ctx.customerId}::uuid AND t.tenure_id = ANY (${tx.array(ids)}::uuid[]) ORDER BY t.tenure_id FOR UPDATE OF t`
        if (rows.length !== ids.length) throw new BodiesError('NOT_FOUND', 'one of the tenures does not exist')
        // authority and state for every row first, then the fresh login for the offices that need one (one privileged office refuses the whole call), then the writes
        for (const t of rows) {
          await c.allow(ctx, tx, 'tenure.end', t.body_id, t.org_unit_id)
          if (t.ended_on !== null && (t.over || i.now !== true)) throw new BodiesError('INVALID', `tenure ${t.tenure_id} is already ended`)
          refuseLaterEnd(t, i)
        }
        for (const roleKey of new Set(rows.map((t) => t.conferred_role_key))) await requireStepUpForOffice(tx, ctx, roleKey)
        const out: { tenureId: string; rowVersion: number; changeId: string }[] = []
        for (const t of rows) {
          const r = await endTenureRow(c, tx, ctx, t, i)
          out.push({ tenureId: t.tenure_id, rowVersion: r.rowVersion, changeId: r.changeId })
        }
        return { tenures: out }
      }),
  }
}

