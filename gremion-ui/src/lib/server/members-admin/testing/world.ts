// The world of the route tests of the members admin API (user management, U17): a clean kernel model with `roster.source = 'kernel'`, the stand-in
// kernel on a real socket, a directory of handles, and the people to act as. Test code only.
import { randomUUID } from 'node:crypto'
import { runWithRequestStore } from '$lib/rights/request-store'
import { getDb } from '../../db'
import { resetRolloutCacheForTest, setRollout } from '../../rollout'
import { requireTenant, runWithTenant } from '../../tenant/context'
import { portDeps, resetPortDepsForTest } from '../../roster/kernel-port'
import { kernelWrite, systemWriter } from '../../roster/system-writer'
import { realmKc, resetRosterWorld } from '../../roster/testing/backfill-world'
import { TENANT_HOST, TRUST, tokenFor } from '../../roster/testing/port-world'
import { auditSeam } from '../audit'
import { peopleDeps } from '../people'
import { startStandInKernel, type StandInKernel } from './stand-in-kernel'

export interface Person {
  sub: string
  personId: string
  handle: string
}

export interface Unit {
  bodyId: string
  unitId: string
  appUnitId: string
}

export interface RightsWorld {
  kernel: StandInKernel
  realm: ReturnType<typeof realmKc>
  /** the person ids `portDeps.project` was called with (every realm-role projection of the routes) */
  projections: string[]
  administrationBodyId: string
  /** runs `fn` as the signed-in person (a request store with their token and a tenant host) */
  as<T>(sub: string, fn: () => Promise<T>): Promise<T>
  /** a person with an account; `role` is a customer-scoped role held in the administration body (customer-wide), `disabled` makes the account disabled */
  person(o?: { role?: string; disabled?: boolean }): Promise<Person>
  /** a committee with its body; `kind` is the idt kind key of the unit */
  unit(o?: { kind?: string }): Promise<Unit>
  /** a committee admin (a body_admin grant restricted to the committee) */
  bodyAdmin(p: Person, unit: Unit): Promise<void>
  /** a live membership of the person in the unit */
  member(p: Person, unit: Unit, o?: { voting?: boolean; kind?: 'elected_member' | 'non_voting_helper' | 'initiative_member' }): Promise<string>
  /** an office of the unit with its own bundle, held by nobody or by `holder` */
  office(unit: Unit, o?: { holder?: Person; capabilityKeys?: string[]; title?: string }): Promise<{ seatId: string; roleKey: string; tenureId: string | null }>
  close(): Promise<void>
}

const SAVED = { url: process.env.KERNEL_API_URL, trust: process.env.TENANT_PROXY_SHARED_SECRET, people: { ...peopleDeps }, audit: { ...auditSeam } }

export async function startRightsWorld(): Promise<RightsWorld> {
  await resetRosterWorld()
  const kernel = await startStandInKernel()
  process.env.KERNEL_API_URL = kernel.url
  process.env.TENANT_PROXY_SHARED_SECRET = TRUST
  const handles = new Map<string, string>()
  const names = new Map<string, string>()
  peopleDeps.resolveHandle = async (h) => handles.get(h) ?? null
  peopleDeps.usernameOf = async (s) => names.get(s) ?? null
  const realm = realmKc()
  resetPortDepsForTest()
  const projections: string[] = []
  portDeps.projection = { kc: realm.kc, mode: 'shadow', retryDelayMs: 0 }
  portDeps.project = async (personId) => {
    projections.push(personId)
    return undefined
  }
  await setRollout('roster.source', 'kernel', 'test')
  resetRolloutCacheForTest()
  const administrationBodyId = await kernelWrite((tx) => systemWriter(tx).ensureAdministrationBody())
  return {
    kernel,
    realm,
    projections,
    administrationBodyId,
    as: (sub, fn) => runWithTenant({ ...requireTenant(), primaryHost: TENANT_HOST }, () => runWithRequestStore({ accessToken: tokenFor(sub) }, fn)),
    async person(o = {}) {
      const sub = randomUUID()
      const handle = `u${sub.slice(0, 8)}`
      const personId = await kernelWrite(async (tx) => {
        const w = systemWriter(tx)
        const id = await w.ensurePerson(sub, { name: 'Test Person', email: `${sub.slice(0, 8)}@example.org` })
        if (o.role) await w.grantCustomerRole(id, o.role, administrationBodyId)
        if (o.disabled) await w.setPersonState(id, 'disabled')
        return id
      })
      handles.set(handle, sub)
      names.set(sub, handle)
      return { sub, personId, handle }
    },
    async unit(o = {}) {
      const appUnitId = randomUUID()
      return kernelWrite(async (tx) => {
        const w = systemWriter(tx)
        const bodyId = await w.ensureBody({ appRootId: randomUUID(), kindKey: 'referat', name: `B ${randomUUID().slice(0, 8)}` })
        const unitId = await w.ensureOrgUnit({ appUnitId, bodyId, parentOrgUnitId: null, kindKey: o.kind ?? 'committee', name: 'U' })
        return { bodyId, unitId, appUnitId }
      })
    },
    async bodyAdmin(p, unit) {
      await kernelWrite(async (tx) => {
        await tx`
          INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, resource_kind, resource_id, valid_from, granter_kind, source, state, created_by_kind, updated_by_kind)
          VALUES (uuidv7(), idt.current_customer_id(), ${unit.bodyId}, ${p.personId}, 'role', 'body_admin', 'org_unit', ${unit.unitId}, now(), 'system', 'migration', 'active', 'system', 'system')`
      })
    },
    async member(p, unit, o = {}) {
      return kernelWrite(async (tx) => {
        const m = await systemWriter(tx).startMembership({ bodyId: unit.bodyId, unitId: unit.unitId, personId: p.personId, kind: o.kind ?? 'elected_member', voting: o.voting ?? true, validFrom: '2025-01-01', source: 'admin' })
        return m.membershipId
      })
    },
    async office(unit, o = {}) {
      return kernelWrite(async (tx) => {
        const w = systemWriter(tx)
        const roleKey = `ofc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
        await w.ensureOfficeRole({ roleKey, unitId: unit.unitId, label: o.title ?? 'Amt', capabilityKeys: o.capabilityKeys ?? [] })
        const s = await w.upsertSeat({ appSeatId: null, bodyId: unit.bodyId, unitId: unit.unitId, title: o.title ?? 'Amt', fillMode: 'appointment', graceDays: 14, roleKey })
        let tenureId: string | null = null
        if (o.holder) tenureId = (await w.startTenure({ bodyId: unit.bodyId, seatId: s.seatId, personId: o.holder.personId, startsOn: '2025-01-01', plannedEndOn: null, source: 'appointment', electionRef: null })).tenureId
        return { seatId: s.seatId, roleKey, tenureId }
      })
    },
    async close() {
      await kernel.close()
      resetPortDepsForTest()
      Object.assign(peopleDeps, SAVED.people)
      Object.assign(auditSeam, SAVED.audit)
      await getDb()`DELETE FROM rollout_flag`
      resetRolloutCacheForTest()
      if (SAVED.url === undefined) delete process.env.KERNEL_API_URL
      else process.env.KERNEL_API_URL = SAVED.url
      if (SAVED.trust === undefined) delete process.env.TENANT_PROXY_SHARED_SECRET
      else process.env.TENANT_PROXY_SHARED_SECRET = SAVED.trust
    },
  }
}
