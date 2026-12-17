// @vitest-environment node
// What gatherKeycloak does when the realm does not have an admin realm role (user management, U7/U14). The realm template carries `member`, `council-admin`,
// `it-admin` and `vorstand`; `finance` and `auditor` come with the finance module. Keycloak answers 404 for the holders and the carrying groups of a role the
// realm does not have: nobody holds it. Read here, in the one place that reads them, as exactly that. Every other failure still fails the run: an outage must
// never turn the holders of a role into nobody. Pure over the Keycloak client: no database.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KcAdminError, KeycloakAdminClient } from '$lib/server/keycloak-admin'
import { gatherKeycloak, type KcSource } from './backfill'

const COUNCIL = '0192f3e0-0000-7000-8000-000000000001'
const MEMBER = '0192f3e0-0000-7000-8000-000000000002'
const user = (id: string) => ({ id, username: `u-${id.slice(-2)}`, email: `${id.slice(-2)}@example.org`, firstName: 'Test', lastName: 'User', enabled: true })
const ABSENT = ['finance', 'auditor']

interface Plan {
  /** per realm role: what the holders read answers; an Error is thrown */
  members?: Record<string, readonly string[] | Error>
  groups?: Record<string, readonly string[] | Error>
  groupMembers?: Record<string, readonly string[] | Error>
  subGroups?: Record<string, readonly string[] | Error>
}

/** A client whose answers come from the plan; a role the plan does not name has no holder and no group. The calls are recorded. */
function client(plan: Plan): { kc: KcSource; calls: string[] } {
  const calls: string[] = []
  const answer = <T>(table: Record<string, readonly string[] | Error> | undefined, key: string, make: (id: string) => T): T[] => {
    const v = table?.[key] ?? []
    if (v instanceof Error) throw v
    return v.map(make)
  }
  const kc = {
    async getUser(id: string) {
      calls.push(`getUser ${id}`)
      return user(id)
    },
    async listRealmRoleMembers(role: string) {
      calls.push(`members ${role}`)
      return answer(plan.members, role, user)
    },
    async listRealmRoleGroups(role: string) {
      calls.push(`groups ${role}`)
      return answer(plan.groups, role, (name) => ({ id: `g-${name}`, name, path: `/${name}` }))
    },
    async getGroupMembers(groupId: string) {
      calls.push(`groupMembers ${groupId}`)
      return answer(plan.groupMembers, groupId, user)
    },
    async listSubGroups(groupId: string) {
      calls.push(`subGroups ${groupId}`)
      return answer(plan.subGroups, groupId, (name) => ({ id: `g-${name}`, name, path: `/${name}` }))
    },
    async listGroups() {
      return []
    },
  }
  return { kc: kc as unknown as KcSource, calls }
}

const notFound = () => new KcAdminError(404, '')
const absentRoles = (): Record<string, Error> => Object.fromEntries(ABSENT.map((r) => [r, notFound()]))

describe('a realm role the realm does not have (404 for the role)', () => {
  it('has no holder and no carrying group; the roles the realm has are read as before', async () => {
    const { kc } = client({ members: { 'council-admin': [COUNCIL], ...absentRoles() }, groups: { ...absentRoles() } })
    const dir = await gatherKeycloak(kc, [MEMBER])
    expect(dir.holders.get('council_admin')!.map((u) => u.id)).toEqual([COUNCIL])
    expect(dir.holders.get('finance')).toEqual([])
    expect(dir.holders.get('auditor')).toEqual([])
    expect(dir.adminGroups).toMatchObject({ council_admin: 0, finance: 0, auditor: 0 })
    expect([...dir.users.keys()].sort()).toEqual([COUNCIL, MEMBER].sort())
  })

  it('the holders read alone (the groups read answers) and the groups read alone (the holders read answers) are each read as none', async () => {
    const onlyMembers = client({ members: absentRoles() })
    expect((await gatherKeycloak(onlyMembers.kc, [])).holders.get('finance')).toEqual([])
    const onlyGroups = client({ groups: absentRoles() })
    expect((await gatherKeycloak(onlyGroups.kc, [])).adminGroups).toMatchObject({ finance: 0, auditor: 0 })
  })

  it('a client that cannot read groups at all is read as before', async () => {
    const { kc } = client({ members: absentRoles() })
    const bare: KcSource = { getUser: kc.getUser.bind(kc), listRealmRoleMembers: kc.listRealmRoleMembers.bind(kc) }
    const dir = await gatherKeycloak(bare, [])
    expect(dir.holders.get('auditor')).toEqual([])
  })
})

describe('every other failure still fails the run', () => {
  it.each([
    ['members', 403],
    ['members', 500],
    ['members', 502],
    ['groups', 403],
    ['groups', 500],
    ['groups', 401],
  ])('the %s read of a role answering %i stops the run', async (read, status) => {
    const plan: Plan = read === 'members' ? { members: { finance: new KcAdminError(status, '') } } : { groups: { finance: new KcAdminError(status, '') } }
    await expect(gatherKeycloak(client(plan).kc, [])).rejects.toMatchObject({ name: 'KcAdminError', status })
  })

  it('an outage that is no HTTP answer (a timeout, a refused connection) stops the run', async () => {
    await expect(gatherKeycloak(client({ members: { finance: new Error('connect ECONNREFUSED') } }).kc, [])).rejects.toThrow('ECONNREFUSED')
    await expect(gatherKeycloak(client({ groups: { auditor: new Error('timed out') } }).kc, [])).rejects.toThrow('timed out')
  })

  it('a 404 that is not a Keycloak answer (an error of another kind with that number) is not "the role is absent"', async () => {
    const lookalike = Object.assign(new Error('not found'), { status: 404 })
    await expect(gatherKeycloak(client({ members: { finance: lookalike } }).kc, [])).rejects.toBe(lookalike)
  })

  it('a 404 for the members of a group that carries a role is a failure, not an empty group', async () => {
    const { kc } = client({ groups: { 'council-admin': ['rat'] }, groupMembers: { 'g-rat': notFound() } })
    await expect(gatherKeycloak(kc, [])).rejects.toMatchObject({ name: 'KcAdminError', status: 404 })
  })

  it('a 404 for the subgroups of a group that carries a role is a failure too', async () => {
    const { kc } = client({ groups: { 'council-admin': ['rat'] }, groupMembers: { 'g-rat': [MEMBER] }, subGroups: { 'g-rat': notFound() } })
    await expect(gatherKeycloak(kc, [])).rejects.toMatchObject({ name: 'KcAdminError', status: 404 })
  })
})

// The same through the REAL client: the 404 comes out of its request path as the class the gather reads, not as a stand-in's.
describe('through the real KeycloakAdminClient', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** Token endpoint answers; `GET .../roles/<role>/users|groups` answers per role: a status, or the rows. */
  function realClient(answers: Record<string, number | unknown[]>): KeycloakAdminClient {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('/protocol/openid-connect/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 300 }), { status: 200 })
        const m = /\/roles\/([^/]+)\/(users|groups)\?/.exec(url)
        const a = m ? answers[`${m[1]}/${m[2]}`] : undefined
        if (typeof a === 'number') return new Response('{"error":"role not found"}', { status: a })
        return new Response(JSON.stringify(a ?? []), { status: 200 })
      }),
    )
    return new KeycloakAdminClient('http://kc-test:8080', 'r1', 'cid', 'secret')
  }

  it('404 for finance and auditor: no holder, no group; the council admin is read', async () => {
    const kc = realClient({
      'council-admin/users': [user(COUNCIL)],
      'finance/users': 404,
      'finance/groups': 404,
      'auditor/users': 404,
      'auditor/groups': 404,
    })
    const dir = await gatherKeycloak(kc, [])
    expect(dir.holders.get('council_admin')!.map((u) => u.id)).toEqual([COUNCIL])
    expect(dir.holders.get('finance')).toEqual([])
    expect(dir.holders.get('auditor')).toEqual([])
  })

  it.each([403, 500])('%i for a role stops the run', async (status) => {
    await expect(gatherKeycloak(realClient({ 'finance/users': status }), [])).rejects.toMatchObject({ status })
    await expect(gatherKeycloak(realClient({ 'finance/groups': status }), [])).rejects.toMatchObject({ status })
  })
})
