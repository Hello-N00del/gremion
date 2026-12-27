// Ending what another person holds through the person API (POST memberships/{id}/end, PATCH org-units/{id} state archived) asks for a recent
// sign-in: auth_time inside the step-up window, or a fresh level-2 step-up. Over the REAL app with a scripted tenant database.
import { describe, expect, it } from 'vitest'
import type { Sql } from '@gremion/db'
import { checkRecentSignIn, STEPUP_MAX_AGE_SECONDS } from '../../src/authz/stepup.ts'
import { A_HOST, appWith, edge, world } from '../harness/fakes.ts'
import { normalise, type RecordedQuery } from '../harness/query-recorder.ts'

const NOW = 1_800_000_000
const now = () => Math.floor(Date.now() / 1000)

describe('checkRecentSignIn', () => {
  it.each([
    ['a sign-in just now', { auth_time: NOW - 5 }, true],
    ['a sign-in at the edge of the window', { auth_time: NOW - STEPUP_MAX_AGE_SECONDS }, true],
    ['an older sign-in', { auth_time: NOW - STEPUP_MAX_AGE_SECONDS - 1 }, false],
    ['no sign-in time', {}, false],
    ['a sign-in time that is no number', { auth_time: String(NOW) }, false],
    ['a sign-in time far ahead', { auth_time: NOW + 600 }, false],
    ['a sign-in just now at level 2', { acr: 'loa2', auth_time: NOW - 5 }, true],
    ['an older sign-in at level 2', { acr: 'loa2', auth_time: NOW - 900 }, false],
  ])('%s', (_name, claims, ok) => {
    expect(checkRecentSignIn(claims, NOW).ok).toBe(ok)
  })
})

const U = (n: number) => `0192f0c1-2b3c-7d4e-8f00-00000000${String(n).padStart(4, '0')}`
const UNIT = U(2)
const ACTOR = U(3)
const OTHER = U(9)
const MEMBERSHIP = U(5)

/** `holder`: whose membership it is. `others`: does the committee hold anything of another person? */
function setup(authTime: number, o: { holder?: string; others?: boolean } = {}) {
  const records: RecordedQuery[] = []
  const tx = (strings: TemplateStringsArray, ...params: unknown[]) => {
    const text = normalise(strings.map((s, i) => (i === 0 ? s : `$${i}${s}`)).join(''))
    records.push({ text, params })
    if (text.startsWith('SELECT set_config')) return Promise.resolve([{ set_config: params[0] }])
    if (text.includes('SELECT person_id FROM idt.person WHERE customer_id')) return Promise.resolve([{ person_id: ACTOR }])
    if (text.includes('AS others')) return Promise.resolve([{ others: o.others ?? true }])
    if (text.includes('FROM idt.org_unit WHERE customer_id') && text.includes('FOR UPDATE'))
      return Promise.resolve([{ body_id: U(1), kind_key: 'committee', name: 'N', parent_org_unit_id: null, member_role_key: null, state: 'active', row_version: 1 }])
    if (text.includes('FROM idt.membership WHERE customer_id') && text.includes('membership_id = '))
      return Promise.resolve([{ membership_id: MEMBERSHIP, body_id: U(1), org_unit_id: UNIT, person_id: o.holder ?? OTHER, participation_kind: 'elected_member', voting: true, valid_from: '2026-01-01', valid_until: null, end_reason: null, over: false }])
    // whatever comes after the check is not scripted: reaching it is what "went on" means here
    return Promise.reject(new Error(`unscripted query: ${text}`))
  }
  const sql = Object.assign(tx, { begin: async (fn: (t: unknown) => Promise<unknown>) => fn(tx), end: async () => {}, array: (a: unknown[]) => a }) as unknown as Sql
  const { app } = appWith(world(), {
    tenantDb: { sqlFor: async () => sql },
    authorizer: { authorize: async () => true },
    tokens: { verify: async (_t, tenant) => ({ sub: 'person-1', iss: tenant.issuer, auth_time: authTime }) },
  })
  return { app, records }
}

const end = (app: ReturnType<typeof setup>['app']) =>
  app.inject({ method: 'POST', url: `/api/v1/memberships/${MEMBERSHIP}/end`, headers: edge(A_HOST, 'token-a'), payload: { endReason: 'removed', now: true } })
const archive = (app: ReturnType<typeof setup>['app']) =>
  app.inject({ method: 'PATCH', url: `/api/v1/org-units/${UNIT}`, headers: edge(A_HOST, 'token-a'), payload: { state: 'archived' } })
const writes = (records: RecordedQuery[]) => records.filter((r) => /^(INSERT|UPDATE|DELETE)/.test(r.text))
/** The statement each route runs first after the check: the script does not answer it, so a request that reaches it ends there with a 500. */
const PAST_END = 'SELECT current_date::text AS d'
const PAST_ARCHIVE = "SELECT count(*)::int AS n FROM idt.org_unit WHERE customer_id = $1::uuid AND parent_org_unit_id = $2::uuid AND state = 'active'"
const reached = (res: { statusCode: number }, records: RecordedQuery[]) => [res.statusCode, records.at(-1)?.text]

describe.each([
  ['ending a membership of another person', end, PAST_END],
  ['archiving a committee that holds other people', archive, PAST_ARCHIVE],
] as const)('%s', (_name, act, past) => {
  it('with an old sign-in answers 403 sign-in-again and writes nothing', async () => {
    const { app, records } = setup(now() - 900)
    const res = await act(app)
    expect([res.statusCode, res.json().type]).toEqual([403, 'urn:gremion:problem:sign-in-again'])
    expect(res.headers['www-authenticate']).toBeUndefined()
    expect(writes(records)).toEqual([])
    expect(records.map((r) => r.text)).not.toContain(past)
    await app.close()
  })

  it('with a recent sign-in goes on', async () => {
    const { app, records } = setup(now() - 5)
    expect(reached(await act(app), records)).toEqual([500, past])
    await app.close()
  })
})

describe('what is only the own of the person asks for nothing', () => {
  it('ending the own membership with an old sign-in goes on', async () => {
    const { app, records } = setup(now() - 900, { holder: ACTOR })
    expect(reached(await end(app), records)).toEqual([500, PAST_END])
    await app.close()
  })

  it('archiving a committee that holds nobody else goes on (the clean-up of a creation that failed)', async () => {
    const { app, records } = setup(now() - 900, { others: false })
    expect(reached(await archive(app), records)).toEqual([500, PAST_ARCHIVE])
    await app.close()
  })
})
