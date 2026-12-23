// A new customer's roster moves to the kernel model as an operation of its own (user management, U14): pending while the kernel model is not
// there, a no-op when it already is, the cutover of the existing code otherwise, run by a service principal that is no person.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '../../db'
import { resetRolloutCacheForTest } from '../../rollout'
import { kernelRead } from '../../roster/kernel-read'
import { applyKernelChain } from '../../roster/testing/apply-kernel-chain'
import { accounts, fakeKc, legacy, realmKc, resetRosterWorld, sub } from '../../roster/testing/backfill-world'
import { KcAdminError } from '../../keycloak-admin'
import { adoptKernelRoster, PROVISIONER_ACTOR, type AdoptDeps } from './kernel-adoption'

beforeEach(async () => {
  await resetRosterWorld()
}, 120_000)
afterEach(async () => {
  // a flag that stays `kernel` freezes every file after this one
  await getDb()`TRUNCATE rollout_flag`
  resetRolloutCacheForTest()
})

const COMMAND = 'adopt-kernel-roster <slug>'

interface Admins {
  council?: string
  it?: string
}

function deps(admins: Admins) {
  const ids = [admins.council, admins.it].filter((x): x is string => x !== undefined)
  const kc = fakeKc({ users: accounts(...ids), roles: { 'council-admin': admins.council ? [admins.council] : [], 'it-admin': admins.it ? [admins.it] : [] } })
  // as ensureAdmins left the realm: each administrator holds the realm role directly
  const realm = realmKc({ ...(admins.council ? { [admins.council]: ['council-admin'] } : {}), ...(admins.it ? { [admins.it]: ['it-admin'] } : {}) })
  const ensureAppReader = vi.fn(async () => {})
  const log = vi.fn()
  const adopt: AdoptDeps = { kc: Object.assign({}, kc, realm.kc), ensureAppReader, nextCommand: COMMAND, log }
  return { kc, realm, ensureAppReader, log, deps: adopt }
}

const source = async () => ((await getDb()`SELECT value FROM rollout_flag WHERE key = 'roster.source'`) as unknown as { value: string }[])[0]?.value ?? null
const auditFloor = async () => Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM audit_log`) as unknown as { m: number }[])[0]!.m)
const auditSince = async (floor: number) => (await getDb()`SELECT user_id, field FROM audit_log WHERE id > ${floor} ORDER BY id`) as unknown as { user_id: string; field: string }[]
const runs = async () => Number(((await getDb()`SELECT count(*)::int AS n FROM roster_cutover_run`) as unknown as { n: number }[])[0]!.n)

describe('pending: the kernel model is not ready', () => {
  it('no idt at all: pending idt_missing, no run row, no audit entry, the flag untouched', async () => {
    await getDb().unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
    const floor = await auditFloor()
    const t = deps({ council: sub(), it: sub() })
    const r = await adoptKernelRoster(t.deps)
    expect(r).toEqual({ status: 'pending', code: 'idt_missing', next: COMMAND })
    expect(await source()).toBeNull()
    expect(await runs()).toBe(0)
    expect(await auditSince(floor)).toEqual([])
    expect(t.log.mock.calls.flat().join('\n')).toContain(COMMAND)
  })

  it('the chain applied but its catalogue not synced: pending catalogue_not_synced', async () => {
    await getDb().unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
    await applyKernelChain(getDb())
    const floor = await auditFloor()
    const r = await adoptKernelRoster(deps({ council: sub(), it: sub() }).deps)
    expect(r).toMatchObject({ status: 'pending', code: 'catalogue_not_synced' })
    expect(await source()).toBeNull()
    expect(await auditSince(floor)).toEqual([])
  })

  it('the unit kinds missing: pending kinds_missing', async () => {
    await getDb().unsafe(`UPDATE idt.org_unit_kind SET state = 'retired' WHERE kind_key = 'group'`)
    const r = await adoptKernelRoster(deps({ council: sub(), it: sub() }).deps)
    expect(r).toMatchObject({ status: 'pending', code: 'kinds_missing' })
    expect(await source()).toBeNull()
  })

  it('asks for the app role grant before it looks at the model', async () => {
    await getDb().unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
    const t = deps({})
    await adoptKernelRoster(t.deps)
    expect(t.ensureAppReader).toHaveBeenCalledTimes(1)
  })
})

describe('already on the kernel roster', () => {
  it('moves nothing and says so: no run, no audit entry (a refused flip would write one); the administrators are projected again', async () => {
    const council = sub()
    const a = deps({ council, it: sub() })
    expect((await adoptKernelRoster(a.deps)).status).toBe('adopted')
    const floor = await auditFloor()
    const before = await runs()
    a.realm.held.get(council)!.delete('council-admin')
    const again = await adoptKernelRoster(a.deps)
    expect(again).toMatchObject({ status: 'already_kernel', projection: { projected: 2, failed: 0 } })
    expect(a.realm.held.get(council)?.has('council-admin')).toBe(true)
    expect(await runs()).toBe(before)
    expect(await auditSince(floor)).toEqual([])
  })

  it('a projection that fails is named in the log line, at the move and on the repeat, and the next repeat makes up for it', async () => {
    const a = deps({ council: sub(), it: sub() })
    const add = a.deps.kc.addRequiredActions.bind(a.deps.kc)
    a.deps.kc.addRequiredActions = async () => {
      throw new Error('Keycloak is down for anna@example.org')
    }
    const lines = () => a.log.mock.calls.flat().join('\n')
    const first = await adoptKernelRoster(a.deps)
    expect(first).toMatchObject({ status: 'adopted', projection: { failed: 2 } })
    expect(lines()).toContain(`the realm roles of 2 administrator(s) could not be brought in line: run ${COMMAND} again`)
    a.log.mockClear()
    expect(await adoptKernelRoster(a.deps)).toMatchObject({ status: 'already_kernel', projection: { projected: 0, failed: 2 } })
    expect(lines()).toContain('could not be brought in line')
    expect(lines()).not.toContain('@')
    a.deps.kc.addRequiredActions = add
    a.log.mockClear()
    expect(await adoptKernelRoster(a.deps)).toMatchObject({ status: 'already_kernel', projection: { projected: 2, failed: 0 } })
    expect(lines()).not.toContain('could not be brought in line')
  })
})

describe('the cutover as the system', () => {
  it('makes the persons and the customer-scoped grants of BOTH admins, the body and unit of the first root with its anchor id, and sets the flag last', async () => {
    const council = sub()
    const it = sub()
    const root = await legacy.unit({ name: `Rat ${randomUUID().slice(0, 6)}`, kind: 'council' })
    const floor = await auditFloor()
    const t = deps({ council, it })
    const r = await adoptKernelRoster(t.deps)
    expect(r).toMatchObject({ status: 'adopted', admins: { council_admin: 1, it_admin: 1 } })
    expect(await source()).toBe('kernel')
    const grants = await kernelRead(async (tx) => (await tx`
      SELECT p.idp_subject, g.role_key, g.source, b.kind_key FROM idt.authz_grant g
        JOIN idt.person p ON p.person_id = g.subject_person_id JOIN idt.body b ON b.body_id = g.body_id
       WHERE g.state = 'active' AND g.source = 'migration' ORDER BY g.role_key`) as unknown as { idp_subject: string; role_key: string; source: string; kind_key: string }[])
    expect(grants).toEqual([
      { idp_subject: council, role_key: 'council_admin', source: 'migration', kind_key: 'verwaltung' },
      { idp_subject: it, role_key: 'it_admin', source: 'migration', kind_key: 'verwaltung' },
    ])
    const unit = await kernelRead(async (tx) => (await tx`SELECT app_unit_id::text AS app_unit_id, kind_key FROM idt.org_unit`) as unknown as { app_unit_id: string; kind_key: string }[])
    expect(unit).toEqual([{ app_unit_id: root, kind_key: 'council' }])
    // the audit entries of the run name the service principal, not a person
    const entries = await auditSince(floor)
    expect(entries.length).toBeGreaterThan(0)
    expect(new Set(entries.map((e) => e.user_id))).toEqual(new Set([PROVISIONER_ACTOR]))
    expect(entries.map((e) => e.field)).toContain('roster.cutover.flip')
    expect(entries.filter((e) => e.field === 'admin.grant')).toHaveLength(2)
    // the realm roles of both admins were projected afterwards
    expect(t.realm.held.get(council)?.has('council-admin')).toBe(true)
    expect(t.realm.held.get(it)?.has('it-admin')).toBe(true)
  })

  it('a failure before the last step leaves the flag unset, and a repeat completes it', async () => {
    const it = sub()
    await legacy.unit({ name: `Rat ${randomUUID().slice(0, 6)}`, kind: 'council' })
    // only an it-admin: the cutover needs a council admin
    const first = await adoptKernelRoster(deps({ it }).deps)
    expect(first).toMatchObject({ status: 'refused', code: 'no_council_admin' })
    expect(await source()).toBeNull()
    expect(await kernelRead(async (tx) => (await tx`SELECT 1 FROM idt.authz_grant WHERE source = 'migration'`) as unknown as unknown[])).toEqual([]) // everything of the run went with it
    // the council admin is there now
    const second = await adoptKernelRoster(deps({ it, council: sub() }).deps)
    expect(second.status).toBe('adopted')
    expect(await source()).toBe('kernel')
  })

  it('an unexpected failure is a token, never a message, and leaves app mode', async () => {
    const member = sub()
    const unit = await legacy.unit({ name: `Rat ${randomUUID().slice(0, 6)}`, kind: 'council' })
    await legacy.member({ unit, sub: member })
    const kc = fakeKc({ users: accounts(member), fail: true })
    const r = await adoptKernelRoster({ kc: Object.assign({}, kc, realmKc().kc), nextCommand: COMMAND })
    expect(r.status).toBe('failed')
    expect(JSON.stringify(r)).not.toContain('Keycloak is down')
    expect(await source()).toBeNull()
  })
})

// A realm without the finance module has no `finance` and `auditor` role (Keycloak answers 404 for them). Reading that as "nobody holds it" is
// gatherKeycloak's, for every caller (its cases: roster/gather-keycloak.test.ts; preview, run and flip through the route's client:
// api/settings/roster-cutover.integration.test.ts). Here only that the adoption hands its client over as it is and still moves such a customer.
describe('a realm without the finance roles', () => {
  /** Keycloak answers 404 for a role the realm does not have: the base template carries neither `finance` nor `auditor`. */
  function realmWithout(roles: string[], admins: Admins) {
    const t = deps(admins)
    const listed = t.kc.listRealmRoleMembers.bind(t.kc)
    t.kc.listRealmRoleMembers = async (role: string) => {
      if (roles.includes(role)) throw new KcAdminError(404, '')
      return listed(role)
    }
    return t
  }

  it('a role the realm does not have has no holder: the move runs through', async () => {
    const t = realmWithout(['finance', 'auditor'], { council: sub(), it: sub() })
    const r = await adoptKernelRoster({ ...t.deps, kc: Object.assign({}, t.kc, t.realm.kc) })
    expect(r).toMatchObject({ status: 'adopted', admins: { council_admin: 1, it_admin: 1, finance: 0, auditor: 0 } })
    expect(await source()).toBe('kernel')
  })
})
