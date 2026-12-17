// The Bearer client of the rights writes (user management, U17): roles, per-person grants and their revocation. The same wire as the roster
// client (kernel-writes.ts: transport, headers, timeout, problem table, failure classes); this file pins what is its own: the six operations
// against the OpenAPI document, the path guard for a role KEY (not a uuid), operations that carry no body, the strict reading of the answers.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tenant = vi.hoisted(() => ({ host: 'tenant.example.org' as string | null }))
vi.mock('$lib/server/tenant/context', () => ({ getTenantOrNull: () => (tenant.host === null ? null : { primaryHost: tenant.host }) }))

import { runWithRequestStore } from '$lib/rights/request-store'
import { KernelWriteError, kernelWrites, type KernelHttpRequest, type KernelTransport, type KernelWritesConfig } from './kernel-writes'
import { KERNEL_RIGHTS_OPERATIONS, kernelRightsWrites } from './kernel-rights-writes'

const ID = (n: number) => `0195a000-0000-7000-8000-${String(n).padStart(12, '0')}`
const TOKEN = 'tok-SECRET-value-1234567890'
const TRUST = 'trust-SECRET-value-abcdef'
const HOST = 'tenant.example.org'
const here = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(here, '../../../../..')

function scripted(answer: (req: KernelHttpRequest) => { status: number; body?: unknown } | Error) {
  const calls: KernelHttpRequest[] = []
  const transport: KernelTransport = async (_base, req) => {
    calls.push(req)
    const a = answer(req)
    if (a instanceof Error) throw a
    return { status: a.status, body: a.body === undefined ? '' : typeof a.body === 'string' ? a.body : JSON.stringify(a.body) }
  }
  return { transport, calls }
}
const cfg = (transport: KernelTransport, over: Partial<KernelWritesConfig> = {}): KernelWritesConfig => ({ baseUrl: 'http://kernel-api-blue:3000', proxyTrust: TRUST, host: HOST, token: TOKEN, transport, ...over })
const problem = (status: number, suffix: string) => ({ status, body: { type: `urn:gremion:problem:${suffix}`, title: 'x', status, detail: 'a name Anna Example and anna@example.org must never be echoed' } })

const ROLE = { roleKey: 'cr_000000000001', labelDe: 'Kasse', labelEn: 'Cash', scopeLevel: 'body', privileged: false, capabilityKeys: ['idt.members.view'], origin: 'customer_defined', state: 'active', ownerOrgUnitId: ID(2), rowVersion: 1 }
const GRANT = { grantId: ID(10), bodyId: ID(3), subjectPersonId: ID(4), grantKind: 'role', key: 'cr_000000000001', resourceKind: 'org_unit', resourceId: ID(2), validFrom: '2026-12-16T10:00:00.000Z', validUntil: null, granterKind: 'person', source: 'customer_admin', state: 'active', revokedAt: null, revokeReason: null, rowVersion: 1 }
const DERIVED = { grantId: ID(11), bodyId: ID(3), subjectPersonId: ID(4), key: 'member', source: 'membership_default', originKind: 'membership', originId: ID(12), resourceKind: 'org_unit', resourceId: ID(2), validFrom: '2026-12-16T10:00:00.000Z', validUntil: null, state: 'active' }

let errors: string[]
beforeEach(() => {
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.map(String).join(' ')))
})
afterEach(() => vi.restoreAllMocks())

describe('the same wire as the roster client', () => {
  it('sends the very headers kernelWrites sends: Bearer, host = x-forwarded-host, proxy trust, accept, the 10 s timeout', async () => {
    const roster = scripted(() => ({ status: 201, body: { id: ID(1), rowVersion: 1 } }))
    await kernelWrites(cfg(roster.transport)).createBody({ kindKey: 'referat', name: 'Referat' })
    const rights = scripted(() => ({ status: 201, body: ROLE }))
    await kernelRightsWrites(cfg(rights.transport)).createRole({ unitId: ID(2), labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: ['idt.members.view'] })
    const a = roster.calls[0]!
    const b = rights.calls[0]!
    expect(b.headers).toEqual(a.headers)
    expect(b.timeoutMs).toBe(a.timeoutMs)
    expect(b.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(b.headers.host).toBe(HOST)
    expect(b.headers['x-forwarded-host']).toBe(HOST)
    expect(b.headers['x-proxy-trust']).toBe(TRUST)
  })

  it('outside a request there is no kernel call: no_request_context, as for the roster client', () => {
    process.env.KERNEL_API_URL = 'http://kernel-api-blue:3000'
    expect(() => kernelRightsWrites()).toThrowError(expect.objectContaining({ name: 'KernelWriteError', code: 'no_request_context' }))
    delete process.env.KERNEL_API_URL
  })

  it('inside a request it reads the configuration of that request', () => {
    process.env.KERNEL_API_URL = 'http://kernel-api-blue:3000'
    process.env.TENANT_PROXY_SHARED_SECRET = TRUST
    expect(() => runWithRequestStore({ accessToken: TOKEN }, () => kernelRightsWrites())).not.toThrow()
    delete process.env.KERNEL_API_URL
    delete process.env.TENANT_PROXY_SHARED_SECRET
  })
})

describe('paths and bodies', () => {
  it('a role key goes into a path by the pattern of the document, never an uuid test and never a free string', async () => {
    const { transport, calls } = scripted(() => ({ status: 200, body: ROLE }))
    const w = kernelRightsWrites(cfg(transport))
    await w.updateRole('cr_000000000001', { labelDe: 'Neu' })
    await w.retireRole('ofc_000000000002')
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ['PATCH', '/api/v1/roles/cr_000000000001'],
      ['POST', '/api/v1/roles/ofc_000000000002/retire'],
    ])
    for (const bad of ['../authz/grants', 'Cr_1', 'cr 1', '', 'a', 'x'.repeat(41), 'cr_1/retire']) {
      await expect(w.retireRole(bad), bad).rejects.toMatchObject({ code: 'bad_request' })
      await expect(w.updateRole(bad, { labelDe: 'x' }), bad).rejects.toMatchObject({ code: 'bad_request' })
    }
    expect(calls).toHaveLength(2)
  })

  it('a grant id and a person id are uuids, or no call is made', async () => {
    const { transport, calls } = scripted(() => ({ status: 200, body: GRANT }))
    const w = kernelRightsWrites(cfg(transport))
    await expect(w.revokeAuthzGrant('../x')).rejects.toMatchObject({ code: 'bad_request' })
    await expect(w.revokeAllAuthzGrants('nope')).rejects.toMatchObject({ code: 'bad_request' })
    expect(calls).toHaveLength(0)
  })

  it('retire, revoke and revoke-all declare no request body: they carry none and no content-type (an empty JSON body is a 400 at the kernel)', async () => {
    const answers: Record<string, unknown> = { retire: ROLE, revoke: GRANT, all: { grants: [GRANT], remainingDerived: [DERIVED] } }
    for (const [name, run] of [
      ['retire', (w: ReturnType<typeof kernelRightsWrites>) => w.retireRole('cr_000000000001')],
      ['revoke', (w: ReturnType<typeof kernelRightsWrites>) => w.revokeAuthzGrant(ID(10))],
      ['all', (w: ReturnType<typeof kernelRightsWrites>) => w.revokeAllAuthzGrants(ID(4))],
    ] as const) {
      const { transport, calls } = scripted(() => ({ status: 200, body: answers[name] }))
      await run(kernelRightsWrites(cfg(transport)))
      expect(calls[0]!.body, name).toBe('')
      expect(Object.keys(calls[0]!.headers), name).not.toContain('content-type')
    }
  })
})

describe('what the answers become', () => {
  const run = (answer: () => { status: number; body?: unknown } | Error, op: 'createRole' | 'issue' | 'all' = 'createRole') => {
    const s = scripted(answer)
    const w = kernelRightsWrites(cfg(s.transport))
    const call =
      op === 'createRole'
        ? () => w.createRole({ labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: [] })
        : op === 'issue'
          ? () => w.issueAuthzGrant({ bodyId: ID(3), subjectPersonId: ID(4), grantKind: 'role', key: 'member', granterRole: 'council_admin' })
          : () => w.revokeAllAuthzGrants(ID(4))
    return { ...s, run: call }
  }

  it('the success answers are read as declared: a role, a grant, the revoked grants with the derived ones that stay', async () => {
    expect(await run(() => ({ status: 201, body: ROLE })).run()).toEqual(ROLE)
    expect(await run(() => ({ status: 201, body: GRANT }), 'issue').run()).toMatchObject({ grantId: ID(10), key: 'cr_000000000001', resourceId: ID(2) })
    const all = (await run(() => ({ status: 200, body: { grants: [GRANT], remainingDerived: [DERIVED] } }), 'all').run()) as unknown as { grants: unknown[]; remainingDerived: Record<string, unknown>[] }
    expect(all.grants).toHaveLength(1)
    expect(all.remainingDerived[0]).toMatchObject({ originKind: 'membership', originId: ID(12), key: 'member' })
  })

  it('a 2xx whose body is not what the document declares is a failure with an UNKNOWN outcome, never a made-up row (createRole repeated would make a second role)', async () => {
    for (const body of ['not json', null, {}, { ...ROLE, roleKey: 7 }, { ...ROLE, capabilityKeys: 'x' }, { ...ROLE, scopeLevel: 'planet' }, { ...ROLE, rowVersion: 0 }]) {
      const err = (await run(() => ({ status: 201, body })).run().catch((e: unknown) => e)) as KernelWriteError
      expect([err.code, err.status, err.outcomeUnknown], JSON.stringify(body)).toEqual(['kernel_bad_response', 502, true])
    }
    for (const body of [{ ...GRANT, grantId: 'x' }, { ...GRANT, state: 'weird' }, { ...GRANT, grantKind: 'both' }, null]) {
      const err = (await run(() => ({ status: 201, body }), 'issue').run().catch((e: unknown) => e)) as KernelWriteError
      expect(err.code, JSON.stringify(body)).toBe('kernel_bad_response')
    }
    const badAll = (await run(() => ({ status: 200, body: { grants: [GRANT], remainingDerived: [{ ...DERIVED, originKind: 'x' }] } }), 'all').run().catch((e: unknown) => e)) as KernelWriteError
    expect(badAll.code).toBe('kernel_bad_response')
  })

  it('the guardrail refusals arrive as their own stable codes with the status of the kernel, and are no unknown outcome', async () => {
    for (const [status, type, code] of [
      [403, 'self-grant', 'self_grant'],
      [403, 'admin-reach', 'admin_reach'],
      [409, 'last-council-admin', 'last_council_admin'],
      [422, 'statute-bound-refused', 'statute_bound_refused'],
      [422, 'role-owner-scope', 'role_owner_scope'],
      [403, 'role-vendor-immutable', 'role_vendor_immutable'],
      [409, 'role-in-use', 'role_in_use'],
      [422, 'unknown-subject', 'unknown_subject'],
      [403, 'unit-scope', 'unit_scope'],
      [403, 'granter-role-mismatch', 'granter_role_mismatch'],
    ] as const) {
      const err = (await run(() => problem(status, type), 'issue').run().catch((e: unknown) => e)) as KernelWriteError
      expect([err.code, err.status, err.outcomeUnknown, err.problem], type).toEqual([code, status, false, type])
    }
  })

  it('401 insufficient_user_authentication is the step-up, for a role, a grant and revoke-all alike; a plain 401 is not', async () => {
    for (const op of ['createRole', 'issue', 'all'] as const) {
      const err = (await run(() => problem(401, 'insufficient-user-authentication'), op).run().catch((e: unknown) => e)) as KernelWriteError
      expect([err.code, err.status, err.stepUp], op).toEqual(['STEP_UP_REQUIRED', 401, true])
    }
    const plain = (await run(() => problem(401, 'unauthorized')).run().catch((e: unknown) => e)) as KernelWriteError
    expect([plain.code, plain.stepUp]).toEqual(['unauthorized', false])
  })

  it('a failure to get an answer is not retried and may have been done: createRole is never repeated by the client', async () => {
    const t = run(() => new KernelWriteError('kernel_timeout', 502, { outcomeUnknown: true }))
    const err = (await t.run().catch((e: unknown) => e)) as KernelWriteError
    expect([err.code, err.status, err.outcomeUnknown]).toEqual(['kernel_timeout', 502, true])
    expect(t.calls).toHaveLength(1)
    const internal = (await run(() => problem(500, 'internal')).run().catch((e: unknown) => e)) as KernelWriteError
    expect([internal.code, internal.outcomeUnknown]).toEqual(['kernel_internal', true])
  })

  it('a log line carries the operation, the code and the status - never the token, the trust value, a name or an address', async () => {
    await run(() => problem(403, 'self-grant'), 'issue').run().catch(() => undefined)
    await run(() => new Error(`connect failed for anna@example.org with ${TOKEN}`)).run().catch(() => undefined)
    const log = errors.join('\n')
    expect(log).toContain('issueAuthzGrant')
    expect(log).toContain('self_grant')
    for (const secret of [TOKEN, TRUST, 'anna@example.org', 'Anna Example']) expect(log).not.toContain(secret)
  })
})

describe('the wire contract (services/kernel-api/openapi/kernel-core.json)', () => {
  const spec = JSON.parse(readFileSync(resolve(REPO, 'services/kernel-api/openapi/kernel-core.json'), 'utf8')) as {
    paths: Record<string, Record<string, { operationId?: string; requestBody?: { content: { 'application/json': { schema: unknown } } }; responses: Record<string, { content?: { 'application/json': { schema: unknown } } }> }>>
    components: Record<string, unknown>
  }
  const kernelRequire = createRequire(resolve(REPO, 'services/kernel-api/package.json'))
  const Ajv = kernelRequire('ajv').default ?? kernelRequire('ajv')
  const addFormats = kernelRequire('ajv-formats').default ?? kernelRequire('ajv-formats')
  const ajv = new Ajv({ strict: false, allErrors: true })
  addFormats(ajv)
  ajv.addSchema({ components: spec.components }, 'spec')
  const validate = (schema: unknown) => ajv.compile({ ...(schema as object), $defs: undefined, definitions: undefined })
  const withRefs = (schema: unknown) => JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', '"spec#/components/'))
  const operationOf = (name: keyof typeof KERNEL_RIGHTS_OPERATIONS) => {
    const o = KERNEL_RIGHTS_OPERATIONS[name]
    const op = spec.paths[o.path]?.[o.method.toLowerCase()]
    expect(op?.operationId, `${name}: ${o.method} ${o.path} is not in the document under that operationId`).toBe(name)
    return op!
  }

  it('every operation of the client is in the document with its method, path and operationId, and declares a body exactly when the client sends one', () => {
    const names = Object.keys(KERNEL_RIGHTS_OPERATIONS) as (keyof typeof KERNEL_RIGHTS_OPERATIONS)[]
    expect(names.map((n) => operationOf(n).operationId)).toEqual(names)
    for (const n of names) expect(operationOf(n).requestBody !== undefined, n).toBe(KERNEL_RIGHTS_OPERATIONS[n].body)
  })

  it('every request body the client builds is valid against the schema, and its success answer is read as declared', async () => {
    const answers: Record<string, { status: number; body: unknown }> = {
      createRole: { status: 201, body: ROLE },
      updateRole: { status: 200, body: ROLE },
      retireRole: { status: 200, body: { ...ROLE, state: 'retired' } },
      issueAuthzGrant: { status: 201, body: GRANT },
      revokeAuthzGrant: { status: 200, body: { ...GRANT, state: 'revoked', revokedAt: '2026-12-16T11:00:00.000Z', revokeReason: 'manual' } },
      revokeAllAuthzGrants: { status: 200, body: { grants: [GRANT], remainingDerived: [DERIVED] } },
    }
    const calls: Record<string, (w: ReturnType<typeof kernelRightsWrites>) => Promise<unknown>> = {
      createRole: (w) => w.createRole({ unitId: ID(2), labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: ['idt.members.view'] }),
      updateRole: (w) => w.updateRole('cr_000000000001', { labelDe: 'Neu', labelEn: 'New', capabilityKeys: [] }),
      retireRole: (w) => w.retireRole('cr_000000000001'),
      issueAuthzGrant: (w) => w.issueAuthzGrant({ bodyId: ID(3), subjectPersonId: ID(4), grantKind: 'capability', key: 'idt.members.view', granterRole: 'body_admin', resource: { kind: 'org_unit', id: ID(2) }, validFrom: '2026-12-16T10:00:00.000Z', validUntil: null }),
      revokeAuthzGrant: (w) => w.revokeAuthzGrant(ID(10)),
      revokeAllAuthzGrants: (w) => w.revokeAllAuthzGrants(ID(4)),
    }
    expect(Object.keys(calls).sort()).toEqual(Object.keys(KERNEL_RIGHTS_OPERATIONS).sort())
    for (const name of Object.keys(calls) as (keyof typeof KERNEL_RIGHTS_OPERATIONS)[]) {
      const op = operationOf(name)
      const { transport, calls: seen } = scripted(() => answers[name]!)
      await calls[name]!(kernelRightsWrites(cfg(transport)))
      expect(seen).toHaveLength(1)
      // an operation that declares no body sends none (checked above); one that declares a body sends one the schema accepts
      const bodySchemas = op.requestBody ? [op.requestBody.content['application/json'].schema] : []
      for (const schema of bodySchemas) {
        const v = validate(withRefs(schema))
        const sent = JSON.parse(seen[0]!.body)
        expect(v(sent), `${name}: ${JSON.stringify(v.errors)} for ${JSON.stringify(sent)}`).toBe(true)
      }
      const template = KERNEL_RIGHTS_OPERATIONS[name].path.replace(/\{roleKey\}/, 'ROLEKEY').replace(/\{[^}]+\}/g, '[0-9a-f-]{36}').replace('ROLEKEY', '[a-z][a-z0-9_]{1,39}')
      expect(seen[0]!.path).toMatch(new RegExp(`^${template}$`))
      const okStatus = String(answers[name]!.status)
      const declared = op.responses[okStatus]?.content?.['application/json']?.schema
      expect(declared, `${name}: the document declares no ${okStatus} body`).toBeDefined()
      const rv = validate(withRefs(declared))
      expect(rv(answers[name]!.body), `${name} answer: ${JSON.stringify(rv.errors)}`).toBe(true)
    }
  })

  it('the check has teeth: an undeclared field fails the same validation', () => {
    const v = validate(withRefs(operationOf('issueAuthzGrant').requestBody!.content['application/json'].schema))
    expect(v({ bodyId: ID(3), subjectPersonId: ID(4), grantKind: 'role', key: 'member', granterRole: 'x', extra: 1 })).toBe(false)
  })
})
