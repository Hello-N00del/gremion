// operationIds of the `roster` tag (usermgmt U8): the people-management writes of a signed-in person. Caller identity is the Bearer user
// path of tenancy/hook.ts (the verified `sub` is the actor; no body field names one). Every write is ONE transaction through the identity
// domain service, asked of the PDP-backed authorizer first (the scope form: the committee, or the customer). A refusal is problem+json
// with a stable type (see handlers/write.ts); the response contract rejects any field the spec does not declare.
import type { OperationHandler } from '@gremion/fastify-service-template'
import type { KernelApiDeps } from '../app/deps.ts'
import type { Basis } from '../bodies/roster.ts'
import { personWrite, type WriteDeps } from './write.ts'

type Deps = WriteDeps & Pick<KernelApiDeps, 'registry'>

const written = (id: string, rowVersion: number, changeId?: string | null) => ({ id, rowVersion, ...(changeId ? { changeId } : {}) })
const idOf = (request: { params: unknown }, name: string): string => (request.params as Record<string, string>)[name]!

type EndBody = { endReason?: 'term_end' | 'resigned' | 'removed' | 'data_correction'; endedOn?: string; now?: boolean; basis?: Basis }
/** An end without a stated reason is read from how it was given: now is a removal, a date is the end of a term. */
const reasonOf = (b: { endReason?: string; now?: boolean }) => b.endReason ?? (b.now ? 'removed' : 'term_end')

export function rosterHandlers(deps: Deps): Record<
  'ensurePerson' | 'createOrgUnit' | 'updateOrgUnit' | 'createSeat' | 'updateSeat' | 'correctMembership' | 'endMembership' | 'startTenure' | 'endTenure' | 'endTenuresBulk',
  OperationHandler
> {
  return {
    ensurePerson: personWrite(
      deps,
      { status: (o: { created: boolean }) => (o.created ? 201 : 200), respond: (o: { personId: string; accountState: string; created: boolean; rowVersion: number }) => ({ personId: o.personId, accountState: o.accountState, created: o.created, rowVersion: o.rowVersion }) },
      (svc, ctx, request) => svc.ensurePerson(ctx, request.body as { idpSubject: string; displayName: string; email: string; orgUnitId?: string }),
    ),

    createOrgUnit: personWrite(
      deps,
      { status: 201, respond: (o: { orgUnitId: string; rowVersion: number }) => written(o.orgUnitId, o.rowVersion) },
      (svc, ctx, request) => svc.createOrgUnit(ctx, { ...(request.body as { kindKey: string; name: string; appUnitId: string; orgUnitId?: string; parentOrgUnitId?: string | null }), bodyId: idOf(request, 'bodyId') }),
    ),

    updateOrgUnit: personWrite(
      deps,
      { status: 200, respond: (o: { orgUnitId: string; rowVersion: number }) => written(o.orgUnitId, o.rowVersion) },
      (svc, ctx, request) => svc.updateOrgUnit({ ...ctx, confirmRemovals: true }, idOf(request, 'orgUnitId'), request.body as { name?: string; parentOrgUnitId?: string | null; state?: 'archived'; memberRoleKey?: string | null; expectedVersion?: number }),
    ),

    createSeat: personWrite(
      deps,
      { status: 201, respond: (o: { seatId: string; rowVersion: number; conferredRoleKey: string | null }) => ({ id: o.seatId, rowVersion: o.rowVersion, conferredRoleKey: o.conferredRoleKey }) },
      (svc, ctx, request) =>
        svc.createSeat(ctx, {
          ...(request.body as { orgUnitId: string; title: string; seatKind: 'voting_member' | 'office' | 'advisory'; fillMode: 'direct_election' | 'delegation' | 'appointment'; voting: boolean; holderCardinality?: 'single' | 'multiple'; delegatingBodyId?: string | null; graceDays?: number; templateKey?: string }),
          bodyId: idOf(request, 'bodyId'),
        }),
    ),

    updateSeat: personWrite(
      deps,
      { status: 200, respond: (o: { seatId: string; rowVersion: number; conferredRoleKey: string | null }) => ({ id: o.seatId, rowVersion: o.rowVersion, conferredRoleKey: o.conferredRoleKey }) },
      (svc, ctx, request) => svc.updateSeat(ctx, idOf(request, 'seatId'), request.body as { title?: string; graceDays?: number; orgUnitId?: string; conferredRoleKey?: string | null; capabilityKeys?: string[]; expectedVersion?: number }),
    ),

    correctMembership: personWrite(
      deps,
      { status: 200, respond: (o: { membershipId: string; rowVersion: number; changeId: string | null }) => written(o.membershipId, o.rowVersion, o.changeId) },
      (svc, ctx, request) => svc.correctMembership(ctx, idOf(request, 'membershipId'), request.body as { voting?: boolean; validFrom?: string; validUntil?: string | null; wahlperiodeId?: string | null; basis?: Basis; expectedVersion?: number }),
    ),

    endMembership: personWrite(
      deps,
      { status: 200, respond: (o: { membershipId: string; rowVersion: number; changeId: string | null }) => written(o.membershipId, o.rowVersion, o.changeId) },
      (svc, ctx, request) => {
        const b = request.body as EndBody
        return svc.endMembership({ ...ctx, confirmRemovals: true }, idOf(request, 'membershipId'), { ...b, endReason: reasonOf(b) as 'term_end' | 'removed' | 'resigned' | 'data_correction' })
      },
    ),

    startTenure: personWrite(
      deps,
      { status: 201, respond: (o: { tenureId: string; rowVersion: number; changeId: string | null }) => written(o.tenureId, o.rowVersion, o.changeId) },
      (svc, ctx, request) => {
        const b = request.body as { personId: string; startsOn: string; plannedEndOn?: string | null; wahlperiodeId?: string | null; source: 'election' | 'delegation' | 'appointment'; mandateBeschlussRef?: string | null; succession?: boolean; basis?: Basis }
        // a single-holder seat with a live holder hands over by default: the old tenure ends the day before (the derived grants swap)
        return svc.startTenure(ctx, { ...b, seatId: idOf(request, 'seatId'), succession: b.succession ?? true })
      },
    ),

    endTenure: personWrite(
      deps,
      { status: 200, respond: (o: { tenureId: string; rowVersion: number; changeId: string | null }) => written(o.tenureId, o.rowVersion, o.changeId) },
      (svc, ctx, request) => {
        const b = request.body as EndBody & { endReason?: 'term_end' | 'resigned' | 'removed' | 'succeeded' | 'data_correction' }
        return svc.endTenure(ctx, idOf(request, 'tenureId'), { ...b, endReason: reasonOf(b) as 'term_end' | 'removed' | 'resigned' | 'succeeded' | 'data_correction' })
      },
    ),

    endTenuresBulk: personWrite(
      deps,
      { status: 200, respond: (o: { tenures: { tenureId: string; rowVersion: number; changeId: string }[] }) => ({ tenures: o.tenures }) },
      (svc, ctx, request) => {
        const b = request.body as { tenureIds: string[]; endReason?: 'term_end' | 'resigned' | 'removed' | 'succeeded' | 'data_correction'; endedOn?: string; now?: boolean; basis?: Basis }
        return svc.endTenuresBulk(ctx, { ...b, endReason: (b.endReason ?? reasonOf(b)) as 'term_end' | 'removed' | 'resigned' | 'succeeded' | 'data_correction' })
      },
    ),
  }
}
