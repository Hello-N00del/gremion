// services/kernel-api/src/bodies/structure.ts -- bodies, org units, seats,
// wahlperioden (the structure half of the domain service; see core.ts for the
// rules every operation obeys).
import type { Sql } from '@gremion/db'
import { GrantError } from '../authz/errors.ts'
import { checkBundleChange, checkUnitMemberRole, createRoleInTx, holdsMembershipOpen, holdsSeatOpen, requireStepUpForKeys, requireStepUpForOffice, roleRights, templateRights, updateRoleInTx, type RoleActor, type RoleDeps } from '../authz/roles.ts'
import { holdsRoleOpen, nowSecondsOf, requireRecentSignIn } from '../authz/shared.ts'
import { BodiesError } from './errors.ts'
import { by, expectVersion, one, type Core, type OpCtx, type Written } from './core.ts'
import { endMembershipRow, endTenureRow, requireUnit, updateColumns, type MembershipEndReason, type MembershipRow, type TenureEndReason, type TenureRow } from './roster.ts'

const roleDeps = (ctx: OpCtx): RoleDeps => {
  if (!ctx.enabledModules) throw new BodiesError('INVALID', 'the module registry is needed to decide the rights of a role')
  return { enabledModules: ctx.enabledModules, ...(ctx.nowSeconds ? { nowSeconds: ctx.nowSeconds } : {}) }
}
const roleActor = (ctx: OpCtx): RoleActor => {
  if (ctx.actor.kind !== 'person' || !ctx.claims) throw new BodiesError('INVALID', 'the token of the signed-in person is needed')
  return { kind: 'person', claims: ctx.claims }
}

export function structureOps(c: Core) {
  /** A group's setting for its ordinary members: valid, within the actor's reach, never a way to raise one's own rights. */
  const checkMemberRoleChange = async (ctx: OpCtx, tx: Sql, unitId: string, unitKind: string, from: string | null, to: string | null): Promise<void> => {
    const after = await checkUnitMemberRole(tx, unitId, unitKind, to)
    const before = from === null ? await checkUnitMemberRole(tx, unitId, unitKind, null) : ((await roleRights(tx, from)) ?? [])
    const added = after.filter((k) => !before.includes(k))
    if (ctx.actor.kind !== 'person' || added.length === 0) return
    if (await holdsMembershipOpen(tx, ctx.actor.id, unitId)) throw new GrantError('self_grant', 'a person never raises what the members of their own group may do')
    await checkBundleChange(tx, roleDeps(ctx), { kind: 'person', claims: ctx.claims ?? {} }, ctx.actor.id, null, added)
  }

  /** The grants of a group's ordinary members follow the setting: the one writer touches the rows, which fires the derive trigger (ended rows get no grant back). */
  const rederiveGroupMembers = async (ctx: OpCtx, tx: Sql, unitId: string): Promise<void> => {
    await tx`
      UPDATE idt.membership SET participation_kind = participation_kind
       WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${unitId}::uuid AND participation_kind = 'initiative_member'
         AND (valid_until IS NULL OR valid_until >= current_date) AND (ended_at IS NULL OR ended_at > now())`
  }

  /** Does archiving the committee end anything of another person (a live or coming membership or office)? An empty one ends nothing of anybody. */
  const holdsOthers = async (ctx: OpCtx, tx: Sql, unitId: string): Promise<boolean> =>
    one(
      await tx<{ others: boolean }[]>`
        SELECT (
          EXISTS (SELECT 1 FROM idt.membership WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${unitId}::uuid AND person_id <> ${ctx.actor.id}::uuid
                    AND (valid_until IS NULL OR valid_until >= current_date) AND (ended_at IS NULL OR ended_at > now()))
          OR EXISTS (SELECT 1 FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id AND s.customer_id = t.customer_id
                      WHERE t.customer_id = ${ctx.customerId}::uuid AND s.org_unit_id = ${unitId}::uuid AND t.person_id <> ${ctx.actor.id}::uuid
                        AND (t.ended_on IS NULL OR t.ended_on >= current_date) AND (t.ended_at IS NULL OR t.ended_at > now()))
        ) AS others`,
      'other people in the unit',
    ).others

  /** Ends everything that lives in a committee NOW and retires its seats: nobody stays placed and no derived grant stays open. */
  const emptyUnit = async (ctx: OpCtx, tx: Sql, unitId: string, bodyId: string): Promise<void> => {
    const a = by(ctx.actor)
    const kids = one(await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM idt.org_unit WHERE customer_id = ${ctx.customerId}::uuid AND parent_org_unit_id = ${unitId}::uuid AND state = 'active'`, 'child units').n
    if (kids > 0) throw new BodiesError('CONFLICT', `org unit ${unitId} still has ${kids} active child unit(s)`)
    // row by row through the enders of a single removal: a row that has not started is withdrawn (parked, one free day each), and every row
    // keeps the end reason it already carries
    const members = await tx<(MembershipRow & { end_reason: MembershipEndReason | null })[]>`
      SELECT membership_id::text, body_id::text, org_unit_id::text, person_id::text, participation_kind, voting, valid_from::text AS valid_from, end_reason FROM idt.membership
       WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${unitId}::uuid AND (valid_until IS NULL OR valid_until >= current_date) AND (ended_at IS NULL OR ended_at > now())
       ORDER BY membership_id FOR UPDATE`
    for (const m of members) await endMembershipRow(c, tx, ctx, m, { now: true, endReason: m.end_reason ?? 'removed', reasonInLedger: true })
    const holders = await tx<(TenureRow & { end_reason: TenureEndReason | null })[]>`
      SELECT t.tenure_id::text, t.body_id::text, s.org_unit_id::text, t.seat_id::text, t.person_id::text, s.seat_kind, t.starts_on::text AS starts_on, t.end_reason,
             t.ended_on::text AS ended_on, (t.planned_end_on + s.grace_days)::text AS planned_until
        FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id AND s.customer_id = t.customer_id
       WHERE t.customer_id = ${ctx.customerId}::uuid AND s.org_unit_id = ${unitId}::uuid AND (t.ended_on IS NULL OR t.ended_on >= current_date) AND (t.ended_at IS NULL OR t.ended_at > now())
       ORDER BY t.tenure_id FOR UPDATE OF t`
    for (const t of holders) await endTenureRow(c, tx, ctx, t, { now: true, endReason: t.end_reason ?? 'removed' })
    const seats = await tx<{ seat_id: string; row_version: number }[]>`
      UPDATE idt.seat SET state = 'retired', retired_at = now(), updated_by_kind = ${a.kind}, updated_by = ${a.id}
       WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${unitId}::uuid AND state = 'active' RETURNING seat_id::text, row_version::int AS row_version`
    for (const s of seats) await c.emit(tx, ctx, 'seat.retired', s.row_version, s.seat_id, { seat_id: s.seat_id, body_id: bodyId })
  }

  return {
    // ------------------------------------------------------------- bodies
    createBody: (ctx: OpCtx, i: { kindKey: string; name: string; shortName?: string | null; parentBodyId?: string | null }): Promise<Written & { bodyId: string }> =>
      c.run(ctx, async (tx) => {
        await c.allow(ctx, tx, 'body.create', i.parentBodyId ?? null)
        await c.kindOf(tx, ctx.customerId, i.kindKey, 'body')
        const a = by(ctx.actor)
        const r = one(
          await tx<{ body_id: string; row_version: number }[]>`
            INSERT INTO idt.body (customer_id, kind_key, name, short_name, parent_body_id, created_by_kind, created_by, updated_by_kind, updated_by)
            VALUES (${ctx.customerId}::uuid, ${i.kindKey}, ${i.name}, ${i.shortName ?? null}, ${i.parentBodyId ?? null}, ${a.kind}, ${a.id}, ${a.kind}, ${a.id})
            RETURNING body_id, row_version::int AS row_version`,
          'body insert',
        )
        await c.emit(tx, ctx, 'body.created', r.row_version, r.body_id, { body_id: r.body_id, kind_key: i.kindKey, parent_body_id: i.parentBodyId ?? null })
        return { bodyId: r.body_id, rowVersion: r.row_version }
      }),

    updateBody: (ctx: OpCtx, bodyId: string, i: { name?: string; shortName?: string | null; parentBodyId?: string | null; expectedVersion?: number }): Promise<Written & { bodyId: string }> =>
      c.run(ctx, async (tx) => {
        const b = one(
          await tx<{ kind_key: string; name: string; short_name: string | null; parent_body_id: string | null; state: string; row_version: number }[]>`
            SELECT kind_key, name, short_name, parent_body_id, state, row_version::int AS row_version FROM idt.body WHERE customer_id = ${ctx.customerId}::uuid AND body_id = ${bodyId}::uuid FOR UPDATE`,
          `body ${bodyId}`,
        )
        await c.allow(ctx, tx, 'body.update', bodyId)
        if (b.state !== 'active') throw new BodiesError('INVALID', `body ${bodyId} is archived`)
        expectVersion(b.row_version, i.expectedVersion, `body ${bodyId}`)
        const parent = i.parentBodyId === undefined ? b.parent_body_id : i.parentBodyId
        const a = by(ctx.actor)
        const v = one(
          await tx<{ row_version: number }[]>`
            UPDATE idt.body SET name = ${i.name ?? b.name}, short_name = ${i.shortName === undefined ? b.short_name : i.shortName}, parent_body_id = ${parent},
                   updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND body_id = ${bodyId}::uuid RETURNING row_version::int AS row_version`,
          'body update',
        ).row_version
        await c.emit(tx, ctx, 'body.updated', v, bodyId, { body_id: bodyId, kind_key: b.kind_key, parent_body_id: parent })
        return { bodyId, rowVersion: v }
      }),

    archiveBody: (ctx: OpCtx, bodyId: string): Promise<Written & { bodyId: string }> =>
      c.run(ctx, async (tx) => {
        const b = one(await tx<{ state: string }[]>`SELECT state FROM idt.body WHERE customer_id = ${ctx.customerId}::uuid AND body_id = ${bodyId}::uuid FOR UPDATE`, `body ${bodyId}`)
        await c.allow(ctx, tx, 'body.archive', bodyId)
        if (b.state === 'archived') throw new BodiesError('INVALID', `body ${bodyId} is already archived`)
        const open = one(
          await tx<{ n: number }[]>`
            SELECT ((SELECT count(*) FROM idt.org_unit WHERE customer_id = ${ctx.customerId}::uuid AND body_id = ${bodyId}::uuid AND state = 'active')
                  + (SELECT count(*) FROM idt.seat WHERE customer_id = ${ctx.customerId}::uuid AND body_id = ${bodyId}::uuid AND state = 'active')
                  + (SELECT count(*) FROM idt.membership WHERE customer_id = ${ctx.customerId}::uuid AND body_id = ${bodyId}::uuid AND (valid_until IS NULL OR valid_until >= current_date) AND (ended_at IS NULL OR ended_at > now()))
                  + (SELECT count(*) FROM idt.tenure WHERE customer_id = ${ctx.customerId}::uuid AND body_id = ${bodyId}::uuid AND ended_on IS NULL))::int AS n`,
          'body usage',
        ).n
        if (open > 0) throw new BodiesError('CONFLICT', `body ${bodyId} still has ${open} active org unit(s), seat(s), open membership(s) or tenure(s)`)
        const a = by(ctx.actor)
        const r = one(
          await tx<{ row_version: number; archived_at: Date }[]>`
            UPDATE idt.body SET state = 'archived', archived_at = now(), updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND body_id = ${bodyId}::uuid RETURNING row_version::int AS row_version, archived_at`,
          'body archive',
        )
        await c.emit(tx, ctx, 'body.archived', r.row_version, bodyId, { body_id: bodyId, archived_at: r.archived_at.toISOString() })
        return { bodyId, rowVersion: r.row_version }
      }),

    // ----------------------------------------------------------- org units
    /** `appUnitId` is the legacy id of the committee (the port keeps returning it); `orgUnitId`, when given, is the v7 id the new committee is minted with. */
    createOrgUnit: (ctx: OpCtx, i: { bodyId: string; kindKey: string; name: string; parentOrgUnitId?: string | null; appUnitId?: string | null; orgUnitId?: string | null }): Promise<Written & { orgUnitId: string }> =>
      c.run(ctx, async (tx) => {
        await c.allow(ctx, tx, 'orgunit.create', i.bodyId, i.parentOrgUnitId ?? null)
        await c.activeBody(tx, ctx.customerId, i.bodyId)
        const k = await c.kindOf(tx, ctx.customerId, i.kindKey, 'unit')
        const a = by(ctx.actor)
        const r = one(
          await tx<{ org_unit_id: string; row_version: number }[]>`
            INSERT INTO idt.org_unit (org_unit_id, customer_id, body_id, parent_org_unit_id, kind_key, name, app_unit_id, created_by_kind, created_by, updated_by_kind, updated_by)
            VALUES (coalesce(${i.orgUnitId ?? null}::uuid, uuidv7()), ${ctx.customerId}::uuid, ${i.bodyId}::uuid, ${i.parentOrgUnitId ?? null}, ${i.kindKey}, ${i.name}, ${i.appUnitId ?? null}::uuid, ${a.kind}, ${a.id}, ${a.kind}, ${a.id})
            RETURNING org_unit_id, row_version::int AS row_version`,
          'org unit insert',
        )
        await c.emit(tx, ctx, 'orgunit.created', r.row_version, r.org_unit_id, {
          org_unit_id: r.org_unit_id, body_id: i.bodyId, parent_org_unit_id: i.parentOrgUnitId ?? null, kind_key: i.kindKey, is_organ: k.is_organ,
        })
        return { orgUnitId: r.org_unit_id, rowVersion: r.row_version }
      }),

    /**
     * Name, parent, archive, and what an ordinary member of a group may do (`memberRoleKey`, amendment A14: a group only; written and
     * re-derived in one transaction; needs idt.role.manage in the unit; the actor never raises their own rights this way).
     * `state: 'archived'` ends every live membership and tenure of the committee NOW, retires its seats and archives it, in one transaction:
     * a kernel committee is never deleted, and an archived one leaves no live derived grant and no placed person.
     */
    updateOrgUnit: (
      ctx: OpCtx,
      orgUnitId: string,
      i: { name?: string; parentOrgUnitId?: string | null; state?: 'archived'; memberRoleKey?: string | null; expectedVersion?: number },
    ): Promise<Written & { orgUnitId: string }> =>
      c.run(ctx, async (tx) => {
        const u = one(
          await tx<{ body_id: string; kind_key: string; name: string; parent_org_unit_id: string | null; member_role_key: string | null; state: string; row_version: number }[]>`
            SELECT body_id, kind_key, name, parent_org_unit_id, member_role_key, state, row_version::int AS row_version FROM idt.org_unit WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${orgUnitId}::uuid FOR UPDATE`,
          `org unit ${orgUnitId}`,
        )
        const structural = i.name !== undefined || i.parentOrgUnitId !== undefined || i.state !== undefined
        const roleChange = i.memberRoleKey !== undefined && i.memberRoleKey !== u.member_role_key
        if (structural || !roleChange) await c.allow(ctx, tx, 'orgunit.update', u.body_id, orgUnitId)
        if (roleChange) await c.allow(ctx, tx, 'orgunit.member_role', u.body_id, orgUnitId)
        // moving a committee under another one needs the authority over that parent too, as creating a child there does
        if (i.parentOrgUnitId) await c.allow(ctx, tx, 'orgunit.update', u.body_id, i.parentOrgUnitId)
        if (u.state !== 'active') throw new BodiesError('INVALID', `org unit ${orgUnitId} is archived`)
        expectVersion(u.row_version, i.expectedVersion, `org unit ${orgUnitId}`)
        const a = by(ctx.actor)
        if (roleChange) await checkMemberRoleChange(ctx, tx, orgUnitId, u.kind_key, u.member_role_key, i.memberRoleKey!)
        if (i.state === 'archived') {
          if (ctx.confirmRemovals && (await holdsOthers(ctx, tx, orgUnitId))) requireRecentSignIn(ctx.claims ?? {}, nowSecondsOf(ctx))
          await emptyUnit(ctx, tx, orgUnitId, u.body_id)
        }
        const parent = i.parentOrgUnitId === undefined ? u.parent_org_unit_id : i.parentOrgUnitId
        const v = one(
          await tx<{ row_version: number }[]>`
            UPDATE idt.org_unit SET name = ${i.name ?? u.name}, parent_org_unit_id = ${parent}, member_role_key = ${i.memberRoleKey === undefined ? u.member_role_key : i.memberRoleKey},
                   state = CASE WHEN ${i.state === 'archived'}::boolean THEN 'archived' ELSE state END, archived_at = CASE WHEN ${i.state === 'archived'}::boolean THEN now() ELSE archived_at END,
                   updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${orgUnitId}::uuid RETURNING row_version::int AS row_version`,
          'org unit update',
        ).row_version
        if (roleChange) await rederiveGroupMembers(ctx, tx, orgUnitId)
        if (i.state === 'archived') await c.emit(tx, ctx, 'orgunit.archived', v, orgUnitId, { org_unit_id: orgUnitId, body_id: u.body_id })
        else await c.emit(tx, ctx, 'orgunit.updated', v, orgUnitId, { org_unit_id: orgUnitId, body_id: u.body_id, kind_key: u.kind_key })
        return { orgUnitId, rowVersion: v }
      }),

    archiveOrgUnit: (ctx: OpCtx, orgUnitId: string): Promise<Written & { orgUnitId: string }> =>
      c.run(ctx, async (tx) => {
        const u = one(await tx<{ body_id: string; state: string }[]>`SELECT body_id, state FROM idt.org_unit WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${orgUnitId}::uuid FOR UPDATE`, `org unit ${orgUnitId}`)
        await c.allow(ctx, tx, 'orgunit.archive', u.body_id, orgUnitId)
        if (u.state === 'archived') throw new BodiesError('INVALID', `org unit ${orgUnitId} is already archived`)
        const open = one(
          await tx<{ n: number }[]>`
            SELECT ((SELECT count(*) FROM idt.org_unit WHERE customer_id = ${ctx.customerId}::uuid AND parent_org_unit_id = ${orgUnitId}::uuid AND state = 'active')
                  + (SELECT count(*) FROM idt.seat WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${orgUnitId}::uuid AND state = 'active')
                  + (SELECT count(*) FROM idt.membership WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${orgUnitId}::uuid AND (valid_until IS NULL OR valid_until >= current_date) AND (ended_at IS NULL OR ended_at > now())))::int AS n`,
          'org unit usage',
        ).n
        if (open > 0) throw new BodiesError('CONFLICT', `org unit ${orgUnitId} still has ${open} active child unit(s), seat(s) or open membership(s)`)
        const a = by(ctx.actor)
        const v = one(
          await tx<{ row_version: number }[]>`
            UPDATE idt.org_unit SET state = 'archived', archived_at = now(), updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND org_unit_id = ${orgUnitId}::uuid RETURNING row_version::int AS row_version`,
          'org unit archive',
        ).row_version
        await c.emit(tx, ctx, 'orgunit.archived', v, orgUnitId, { org_unit_id: orgUnitId, body_id: u.body_id })
        return { orgUnitId, rowVersion: v }
      }),

    // --------------------------------------------------------------- seats
    /**
     * An office (`seatKind: 'office'`) always names a committee and, when a person creates it, gets its own bundle role (ofc_<12 hex>,
     * owned by the committee, an optional starting set from a built-in role as `templateKey`), created through the role domain in the same
     * transaction: the actor needs idt.role.manage in the committee, and the rights they put in follow the rules of every bundle edit.
     */
    createSeat: (
      ctx: OpCtx,
      i: {
        bodyId: string
        orgUnitId?: string | null
        title: string
        seatKind: 'voting_member' | 'office' | 'advisory'
        fillMode: 'direct_election' | 'delegation' | 'appointment'
        delegatingBodyId?: string | null
        conferredRoleKey?: string | null
        holderCardinality?: 'single' | 'multiple'
        voting: boolean
        graceDays?: number | null
        templateKey?: string | null
      },
    ): Promise<Written & { seatId: string; conferredRoleKey: string | null }> =>
      c.run(ctx, async (tx) => {
        await c.allow(ctx, tx, 'seat.create', i.bodyId, i.orgUnitId ?? null)
        await c.activeBody(tx, ctx.customerId, i.bodyId)
        if (i.seatKind === 'office') requireUnit(i.orgUnitId, 'an office')
        if (i.orgUnitId) {
          const unit = one(
            await tx<{ can_hold_seats: boolean; state: string }[]>`
              SELECT k.can_hold_seats, u.state FROM idt.org_unit u JOIN idt.org_unit_kind k ON k.customer_id = u.customer_id AND k.kind_key = u.kind_key AND k.level = u.kind_level
               WHERE u.customer_id = ${ctx.customerId}::uuid AND u.org_unit_id = ${i.orgUnitId}::uuid AND u.body_id = ${i.bodyId}::uuid FOR SHARE OF u`,
            `org unit ${i.orgUnitId} of body ${i.bodyId}`,
          )
          if (unit.state !== 'active' || !unit.can_hold_seats) throw new BodiesError('INVALID', `org unit ${i.orgUnitId} cannot hold seats (archived, or its kind does not allow seats)`)
        }
        let conferred = i.conferredRoleKey ?? null
        if (conferred === null && i.seatKind === 'office' && ctx.actor.kind === 'person') {
          const bundle = await createRoleInTx(
            tx, roleDeps(ctx), ctx.customerId, roleActor(ctx),
            { unitId: i.orgUnitId!, labelDe: i.title.slice(0, 100), labelEn: i.title.slice(0, 100), capabilityKeys: i.templateKey ? templateRights(i.templateKey) : [] },
            'ofc',
          )
          conferred = bundle.roleKey
        }
        const a = by(ctx.actor)
        const r = one(
          await tx<{ seat_id: string; row_version: number }[]>`
            INSERT INTO idt.seat (customer_id, body_id, org_unit_id, title, seat_kind, fill_mode, delegating_body_id, conferred_role_key, holder_cardinality, voting, grace_days,
                                  created_by_kind, created_by, updated_by_kind, updated_by)
            VALUES (${ctx.customerId}::uuid, ${i.bodyId}::uuid, ${i.orgUnitId ?? null}, ${i.title}, ${i.seatKind}, ${i.fillMode}, ${i.delegatingBodyId ?? null}, ${conferred},
                    ${i.holderCardinality ?? 'single'}, ${i.voting}, coalesce(${i.graceDays ?? null}::int, 14), ${a.kind}, ${a.id}, ${a.kind}, ${a.id})
            RETURNING seat_id, row_version::int AS row_version`,
          'seat insert',
        )
        await c.emit(tx, ctx, 'seat.created', r.row_version, r.seat_id, {
          seat_id: r.seat_id, body_id: i.bodyId, org_unit_id: i.orgUnitId ?? null, seat_kind: i.seatKind, fill_mode: i.fillMode, voting: i.voting,
        })
        return { seatId: r.seat_id, rowVersion: r.row_version, conferredRoleKey: conferred }
      }),

    /**
     * Title, grace period, committee, the role the office confers and the rights of that bundle. A change of the role, the committee or the
     * grace period re-derives the grants of the open tenures in the same transaction (the derived-grant trigger fires on the tenure row).
     * The actor never adds rights to an office they hold or take up (the rule of updateRole, one function). No outbox event exists for a
     * seat update today, so none is written.
     */
    updateSeat: (
      ctx: OpCtx,
      seatId: string,
      i: { title?: string; graceDays?: number; orgUnitId?: string; conferredRoleKey?: string | null; capabilityKeys?: readonly string[]; expectedVersion?: number },
    ): Promise<Written & { seatId: string; conferredRoleKey: string | null }> =>
      c.run(ctx, async (tx) => {
        const s = one(
          await tx<{ body_id: string; org_unit_id: string | null; title: string; grace_days: number; conferred_role_key: string | null; state: string; row_version: number }[]>`
            SELECT body_id, org_unit_id, title, grace_days, conferred_role_key, state, row_version::int AS row_version FROM idt.seat
             WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${seatId}::uuid FOR UPDATE`,
          `seat ${seatId}`,
        )
        await c.allow(ctx, tx, 'seat.update', s.body_id, s.org_unit_id)
        if (s.state !== 'active') throw new BodiesError('INVALID', `seat ${seatId} is retired`)
        expectVersion(s.row_version, i.expectedVersion, `seat ${seatId}`)
        const moves = i.orgUnitId !== undefined && i.orgUnitId !== s.org_unit_id
        if (moves) {
          await c.allow(ctx, tx, 'seat.update', s.body_id, i.orgUnitId!)
          const unit = one(
            await tx<{ can_hold_seats: boolean; state: string }[]>`
              SELECT k.can_hold_seats, u.state FROM idt.org_unit u JOIN idt.org_unit_kind k ON k.customer_id = u.customer_id AND k.kind_key = u.kind_key AND k.level = u.kind_level
               WHERE u.customer_id = ${ctx.customerId}::uuid AND u.org_unit_id = ${i.orgUnitId!}::uuid AND u.body_id = ${s.body_id}::uuid FOR SHARE OF u`,
            `org unit ${i.orgUnitId} of body ${s.body_id}`,
          )
          if (unit.state !== 'active' || !unit.can_hold_seats) throw new BodiesError('INVALID', `org unit ${i.orgUnitId} cannot hold seats`)
        }
        // the person who holds the office (or takes it up) never moves it to another committee, which re-scopes their own rights (the same keys elsewhere are
        // new rights there, a seat with no bundle still opens the office in the new committee), nor raises its grace period, which stretches or revives them
        const stretches = i.graceDays !== undefined && i.graceDays > s.grace_days
        if ((moves || stretches) && ctx.actor.kind === 'person' && (await holdsSeatOpen(tx, ctx.actor.id, seatId))) {
          throw new GrantError('self_grant', 'a person never moves an office they hold themselves, nor stretches its grace period')
        }
        const target = i.conferredRoleKey === undefined ? s.conferred_role_key : i.conferredRoleKey
        const swaps = target !== s.conferred_role_key
        // the bundle belongs to the committee that owns it: a seat that confers one moves to another committee only together with its bundle (a role
        // of the new committee, or none); the database's seat guard (migration authz/0007) refuses the foreign bundle with seat_bundle_invalid
        // handing the holders another bundle, or taking theirs off, is the right over bundles of the committee, not only over its seats
        if (swaps || i.capabilityKeys !== undefined) await c.allow(ctx, tx, 'seat.bundle', s.body_id, moves ? i.orgUnitId! : s.org_unit_id)
        if (swaps && ctx.actor.kind === 'person') {
          // the rights the office gains by the swap: never for the person who holds the office or the new bundle, privileged ones with a step-up
          const before = s.conferred_role_key === null ? [] : ((await roleRights(tx, s.conferred_role_key)) ?? [])
          const after = target === null ? [] : ((await roleRights(tx, target)) ?? [])
          const added = after.filter((k) => !before.includes(k))
          if (added.length > 0 && target !== null && ((await holdsSeatOpen(tx, ctx.actor.id, seatId)) || (await holdsRoleOpen(tx, ctx.actor.id, target)))) {
            throw new GrantError('self_grant', 'a person never adds rights to an office they hold themselves')
          }
          await checkBundleChange(tx, roleDeps(ctx), roleActor(ctx), ctx.actor.id, null, added, before.filter((k) => !after.includes(k)))
        }
        if (moves && ctx.actor.kind === 'person') {
          // a move re-scopes every right of the bundle to another committee even when the keys stay the same (no key is added or removed above): a
          // privileged one asks for the fresh step-up like every other change of that bundle
          const there = target === null ? [] : ((await roleRights(tx, target)) ?? [])
          const here = s.conferred_role_key === null ? [] : ((await roleRights(tx, s.conferred_role_key)) ?? [])
          requireStepUpForKeys(roleActor(ctx), roleDeps(ctx), [...here, ...there])
        }
        if (stretches) {
          // a longer grace period gives the rights of an office back (or keeps them longer) for every holder the re-derivation below touches: with a privileged
          // right in the bundle that is giving the role again, so it asks for the fresh login like issuing it; the office nobody holds asks for nothing
          const touched = await tx<{ held: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM idt.tenure WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${seatId}::uuid
                            AND (ended_on IS NULL OR ended_on >= current_date) AND (ended_at IS NULL OR ended_at > now())) AS held`
          if (touched[0]?.held === true) await requireStepUpForOffice(tx, ctx, target)
        }
        const next = {
          title: i.title ?? s.title,
          grace_days: i.graceDays ?? s.grace_days,
          org_unit_id: moves ? i.orgUnitId! : s.org_unit_id,
          conferred_role_key: target,
        }
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== s[k])
        if (changed.length === 0 && i.capabilityKeys === undefined) throw new BodiesError('INVALID', `the update of seat ${seatId} changes nothing`)
        const CAST: Record<keyof typeof next, string> = { title: 'text', grace_days: 'int', org_unit_id: 'uuid', conferred_role_key: 'text' }
        let rowVersion = s.row_version
        if (changed.length > 0) {
          rowVersion = await updateColumns(tx, 'idt.seat', 'seat_id', seatId, ctx.customerId, changed.map((k) => ({ column: k, value: next[k], cast: CAST[k] })), by(ctx.actor))
          if (changed.includes('conferred_role_key') || changed.includes('org_unit_id') || changed.includes('grace_days')) {
            // the derived grant follows the seat (role, committee, grace period): touching the tenure's person column fires its trigger, which closes the old
            // grant and writes the new one; an ended tenure gets none back
            await tx`
              UPDATE idt.tenure SET person_id = person_id
               WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${seatId}::uuid AND (ended_on IS NULL OR ended_on >= current_date) AND (ended_at IS NULL OR ended_at > now())`
          }
        }
        if (i.capabilityKeys !== undefined) {
          if (target === null) throw new BodiesError('INVALID', `seat ${seatId} confers no role to give rights to`)
          await updateRoleInTx(tx, roleDeps(ctx), ctx.customerId, roleActor(ctx), target, { capabilityKeys: i.capabilityKeys })
        }
        return { seatId, rowVersion, conferredRoleKey: target }
      }),

    retireSeat: (ctx: OpCtx, seatId: string): Promise<Written & { seatId: string }> =>
      c.run(ctx, async (tx) => {
        const s = one(await tx<{ body_id: string; org_unit_id: string | null; state: string }[]>`SELECT body_id, org_unit_id, state FROM idt.seat WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${seatId}::uuid FOR UPDATE`, `seat ${seatId}`)
        await c.allow(ctx, tx, 'seat.retire', s.body_id, s.org_unit_id)
        if (s.state === 'retired') throw new BodiesError('INVALID', `seat ${seatId} is already retired`)
        const open = one(await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM idt.tenure WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${seatId}::uuid AND ended_on IS NULL`, 'seat usage').n
        if (open > 0) throw new BodiesError('CONFLICT', `seat ${seatId} still has an open tenure`)
        const a = by(ctx.actor)
        const v = one(
          await tx<{ row_version: number }[]>`
            UPDATE idt.seat SET state = 'retired', retired_at = now(), updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND seat_id = ${seatId}::uuid RETURNING row_version::int AS row_version`,
          'seat retire',
        ).row_version
        await c.emit(tx, ctx, 'seat.retired', v, seatId, { seat_id: seatId, body_id: s.body_id })
        return { seatId, rowVersion: v }
      }),

    // --------------------------------------------------------- wahlperioden
    createWahlperiode: (ctx: OpCtx, i: { bodyId: string; orgUnitId?: string | null; label: string; startsOn: string; endsOn: string }): Promise<Written & { wahlperiodeId: string }> =>
      c.run(ctx, async (tx) => {
        await c.allow(ctx, tx, 'wahlperiode.create', i.bodyId)
        await c.activeBody(tx, ctx.customerId, i.bodyId)
        const a = by(ctx.actor)
        const r = one(
          await tx<{ wahlperiode_id: string; row_version: number }[]>`
            INSERT INTO idt.wahlperiode (customer_id, body_id, org_unit_id, label, starts_on, ends_on, created_by_kind, created_by, updated_by_kind, updated_by)
            VALUES (${ctx.customerId}::uuid, ${i.bodyId}::uuid, ${i.orgUnitId ?? null}, ${i.label}, ${i.startsOn}::date, ${i.endsOn}::date, ${a.kind}, ${a.id}, ${a.kind}, ${a.id})
            RETURNING wahlperiode_id, row_version::int AS row_version`,
          'wahlperiode insert',
        )
        await c.emit(tx, ctx, 'wahlperiode.created', r.row_version, r.wahlperiode_id, {
          wahlperiode_id: r.wahlperiode_id, body_id: i.bodyId, org_unit_id: i.orgUnitId ?? null, starts_on: i.startsOn, ends_on: i.endsOn,
        })
        return { wahlperiodeId: r.wahlperiode_id, rowVersion: r.row_version }
      }),

    closeWahlperiode: (ctx: OpCtx, wahlperiodeId: string): Promise<Written & { wahlperiodeId: string }> =>
      c.run(ctx, async (tx) => {
        const w = one(await tx<{ body_id: string; state: string }[]>`SELECT body_id, state FROM idt.wahlperiode WHERE customer_id = ${ctx.customerId}::uuid AND wahlperiode_id = ${wahlperiodeId}::uuid FOR UPDATE`, `wahlperiode ${wahlperiodeId}`)
        await c.allow(ctx, tx, 'wahlperiode.close', w.body_id)
        if (w.state === 'closed') throw new BodiesError('INVALID', `wahlperiode ${wahlperiodeId} is already closed`)
        const a = by(ctx.actor)
        const v = one(
          await tx<{ row_version: number }[]>`
            UPDATE idt.wahlperiode SET state = 'closed', updated_by_kind = ${a.kind}, updated_by = ${a.id}
             WHERE customer_id = ${ctx.customerId}::uuid AND wahlperiode_id = ${wahlperiodeId}::uuid RETURNING row_version::int AS row_version`,
          'wahlperiode close',
        ).row_version
        await c.emit(tx, ctx, 'wahlperiode.closed', v, wahlperiodeId, { wahlperiode_id: wahlperiodeId, body_id: w.body_id })
        return { wahlperiodeId, rowVersion: v }
      }),
  }
}
