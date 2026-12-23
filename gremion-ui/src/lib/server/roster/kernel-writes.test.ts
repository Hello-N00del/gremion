// The Bearer client of the roster writes (user management, U10a): what it sends, what it makes of the answers, what it never does.
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tenant = vi.hoisted(() => ({ host: 'tenant.example.org' as string | null }))
vi.mock('$lib/server/tenant/context', () => ({ getTenantOrNull: () => (tenant.host === null ? null : { primaryHost: tenant.host }) }))

import { runWithRequestStore } from '$lib/rights/request-store'
import {
  KERNEL_WRITE_OPERATIONS,
  KernelWriteError,
  kernelWriteErrorBody,
  kernelWriteErrorResponse,
  kernelWrites,
  resolveKernelWritesConfig,
  type KernelHttpRequest,
  type KernelTransport,
  type KernelWritesConfig,
} from './kernel-writes'

const ID = (n: number) => `0195a000-0000-7000-8000-${String(n).padStart(12, '0')}`
const TOKEN = 'tok-SECRET-value-1234567890'
const TRUST = 'trust-SECRET-value-abcdef'
const HOST = 'tenant.example.org'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(here, '../../../../..')

/** A transport that answers what the test says and remembers what it was asked. */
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

let errors: string[]
beforeEach(() => {
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.map(String).join(' ')))
})
afterEach(() => vi.restoreAllMocks())

describe('what a call carries', () => {
  it('Bearer of the caller, host and x-forwarded-host equal to the tenant host, the proxy trust, a JSON body on the right path', async () => {
    const { transport, calls } = scripted(() => ({ status: 201, body: { id: ID(1), rowVersion: 1 } }))
    const out = await kernelWrites(cfg(transport)).createOrgUnit(ID(7), { kindKey: 'committee', name: 'Finanzen', appUnitId: ID(2), orgUnitId: ID(2) })
    expect(out).toEqual({ id: ID(1), rowVersion: 1 })
    expect(calls).toHaveLength(1)
    const [c] = calls
    expect(c!.method).toBe('POST')
    expect(c!.path).toBe(`/api/v1/bodies/${ID(7)}/org-units`)
    expect(c!.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(c!.headers.host).toBe(HOST)
    expect(c!.headers['x-forwarded-host']).toBe(c!.headers.host)
    expect(c!.headers['x-proxy-trust']).toBe(TRUST)
    expect(JSON.parse(c!.body)).toEqual({ kindKey: 'committee', name: 'Finanzen', appUnitId: ID(2), orgUnitId: ID(2) })
    expect(c!.timeoutMs).toBe(10_000)
  })

  it('an id that is no uuid never becomes a path', async () => {
    const { transport, calls } = scripted(() => ({ status: 200, body: { id: ID(1), rowVersion: 2 } }))
    await expect(kernelWrites(cfg(transport)).updateOrgUnit('../../authz/grants', { name: 'x' })).rejects.toMatchObject({ code: 'bad_request' })
    expect(calls).toHaveLength(0)
  })
})

describe('no request, no kernel call', () => {
  const KEEP = { url: process.env.KERNEL_API_URL, trust: process.env.TENANT_PROXY_SHARED_SECRET }
  afterEach(() => {
    if (KEEP.url === undefined) delete process.env.KERNEL_API_URL
    else process.env.KERNEL_API_URL = KEEP.url
    if (KEEP.trust === undefined) delete process.env.TENANT_PROXY_SHARED_SECRET
    else process.env.TENANT_PROXY_SHARED_SECRET = KEEP.trust
    tenant.host = HOST
  })

  it('outside a request store the configuration throws no_request_context (loudly), the system writer is never a fallback', () => {
    process.env.KERNEL_API_URL = 'http://kernel-api-blue:3000'
    process.env.TENANT_PROXY_SHARED_SECRET = TRUST
    expect(() => resolveKernelWritesConfig()).toThrowError(expect.objectContaining({ name: 'KernelWriteError', code: 'no_request_context' }))
    expect(errors.join('\n')).toContain('no_request_context')
  })

  it('a store without a token is the same refusal', () => {
    process.env.KERNEL_API_URL = 'http://kernel-api-blue:3000'
    process.env.TENANT_PROXY_SHARED_SECRET = TRUST
    for (const accessToken of [null, undefined, '']) {
      expect(() => runWithRequestStore({ accessToken }, () => resolveKernelWritesConfig())).toThrowError(expect.objectContaining({ code: 'no_request_context' }))
    }
  })

  it('inside a request the token, the tenant host, the address and the secret are read; a missing one is a named failure, not a guess', () => {
    process.env.KERNEL_API_URL = 'http://kernel-api-blue:3000'
    process.env.TENANT_PROXY_SHARED_SECRET = TRUST
    const c = runWithRequestStore({ accessToken: TOKEN }, () => resolveKernelWritesConfig())
    expect(c).toMatchObject({ baseUrl: 'http://kernel-api-blue:3000', proxyTrust: TRUST, host: HOST, token: TOKEN })
    delete process.env.KERNEL_API_URL
    expect(() => runWithRequestStore({ accessToken: TOKEN }, () => resolveKernelWritesConfig())).toThrowError(expect.objectContaining({ code: 'kernel_not_configured' }))
    process.env.KERNEL_API_URL = 'http://kernel-api-blue:3000'
    tenant.host = null
    expect(() => runWithRequestStore({ accessToken: TOKEN }, () => resolveKernelWritesConfig())).toThrowError(expect.objectContaining({ code: 'no_tenant_host' }))
  })
})

describe('what the answers become', () => {
  const write = (answer: () => { status: number; body?: unknown } | Error) => {
    const s = scripted(answer)
    return { ...s, run: () => kernelWrites(cfg(s.transport)).endTenure(ID(5), { now: true }) }
  }

  it('401 insufficient_user_authentication is the step-up, with status 401 and requiredLoa 2 - and nothing else is', async () => {
    const t = write(() => problem(401, 'insufficient-user-authentication'))
    const err = (await t.run().catch((e: unknown) => e)) as KernelWriteError
    expect(err).toBeInstanceOf(KernelWriteError)
    expect(err.code).toBe('STEP_UP_REQUIRED')
    expect(err.status).toBe(401)
    expect(err.stepUp).toBe(true)
    expect(kernelWriteErrorBody(err)).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    const res = kernelWriteErrorResponse(err)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    // a plain 401 (an expired token) is no step-up: the user signs in again, not "second factor"
    const plain = (await write(() => problem(401, 'unauthorized')).run().catch((e: unknown) => e)) as KernelWriteError
    expect(plain.code).toBe('unauthorized')
    expect(plain.stepUp).toBe(false)
    expect(plain.status).toBe(401)
  })

  it('the roster codes of authz/errors.ts all map to a stable code of their own and keep the kernel status', async () => {
    const src = readFileSync(resolve(REPO, 'services/kernel-api/src/authz/errors.ts'), 'utf8').replace(/\r\n/g, '\n')
    const block = /export type GrantErrorCode =([\s\S]*?)\n\nconst STATUS/.exec(src)![1]!
    const codes = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!)
    const status = Object.fromEntries([...src.matchAll(/^\s+([a-z_]+): (\d{3}),/gm)].map((m) => [m[1]!, Number(m[2])]))
    expect(codes.length).toBeGreaterThan(20)
    for (const code of codes) {
      const st = status[code]!
      const err = (await write(() => problem(st, code.replaceAll('_', '-'))).run().catch((e: unknown) => e)) as KernelWriteError
      expect(err, code).toBeInstanceOf(KernelWriteError)
      expect(err.status, code).toBe(st)
      expect(err.code, code).toBe(code === 'insufficient_user_authentication' ? 'STEP_UP_REQUIRED' : code)
    }
  })

  it.each([
    ['the no-person 403', problem(403, 'no-person'), 'no_person', 403],
    ['a conflict', problem(409, 'conflict'), 'conflict', 409],
    ['a missing record', problem(404, 'not-found'), 'not_found', 404],
    ['a refused input', problem(400, 'validation-failed'), 'validation_failed', 400],
    ['the customer unavailable', problem(503, 'customer-unavailable'), 'kernel_unavailable', 503],
    ['same_day_restart', problem(409, 'same-day-restart'), 'same_day_restart', 409],
    ['unit_scope', problem(403, 'unit-scope'), 'unit_scope', 403],
  ])('%s becomes %s with status %i', async (_n, answer, code, status) => {
    const err = (await write(() => answer).run().catch((e: unknown) => e)) as KernelWriteError
    expect([err.code, err.status]).toEqual([code, status])
  })

  it('an unknown problem keeps its status and is never a success; a refusal is not an unknown outcome, a 5xx is', async () => {
    const unknown = (await write(() => problem(418, 'teapot')).run().catch((e: unknown) => e)) as KernelWriteError
    expect([unknown.code, unknown.status, unknown.outcomeUnknown]).toEqual(['kernel_problem', 418, false])
    const noBody = (await write(() => ({ status: 502, body: 'bad gateway' })).run().catch((e: unknown) => e)) as KernelWriteError
    expect([noBody.code, noBody.status, noBody.outcomeUnknown]).toEqual(['kernel_problem', 502, true])
    const refused = (await write(() => problem(403, 'self-grant')).run().catch((e: unknown) => e)) as KernelWriteError
    expect(refused.outcomeUnknown).toBe(false)
    const internal = (await write(() => problem(500, 'internal')).run().catch((e: unknown) => e)) as KernelWriteError
    expect([internal.code, internal.outcomeUnknown]).toEqual(['kernel_internal', true])
    // a 503 the kernel answers before it writes (the customer or its registry or identity provider is unavailable, not configured) wrote nothing
    for (const type of ['customer-unavailable', 'registry-unavailable', 'identity-unavailable', 'not-configured']) {
      const e = (await write(() => problem(503, type)).run().catch((x: unknown) => x)) as KernelWriteError
      expect([type, e.status, e.outcomeUnknown]).toEqual([type, 503, false])
    }
    // any other 5xx stays unknown, a 503 with no problem body included
    const gateway = (await write(() => ({ status: 503, body: 'upstream down' })).run().catch((e: unknown) => e)) as KernelWriteError
    expect([gateway.status, gateway.outcomeUnknown]).toEqual([503, true])
    const bad = (await write(() => problem(502, 'customer-unavailable')).run().catch((e: unknown) => e)) as KernelWriteError
    expect(bad.outcomeUnknown).toBe(true)
    // a 3xx or a 2xx the call does not expect is no success
    const odd = (await write(() => ({ status: 204 })).run().catch((e: unknown) => e)) as KernelWriteError
    expect(odd).toBeInstanceOf(KernelWriteError)
    expect(odd.outcomeUnknown).toBe(true)
  })

  it('a success whose body the contract does not declare is a failure with an unknown outcome, never a made-up id', async () => {
    for (const body of ['not json', { id: 'not-a-uuid', rowVersion: 1 }, { rowVersion: 1 }, null]) {
      const err = (await write(() => ({ status: 200, body })).run().catch((e: unknown) => e)) as KernelWriteError
      expect(err.code).toBe('kernel_bad_response')
      expect(err.status).toBe(502)
      expect(err.outcomeUnknown).toBe(true)
    }
  })

  it('a network failure is not retried, surfaces as 502 and may have been done', async () => {
    const t = write(() => new KernelWriteError('kernel_unreachable', 502, { outcomeUnknown: true }))
    const err = (await t.run().catch((e: unknown) => e)) as KernelWriteError
    expect([err.code, err.status, err.outcomeUnknown]).toEqual(['kernel_unreachable', 502, true])
    expect(t.calls).toHaveLength(1)
    const other = write(() => new Error('socket hang up for anna@example.org'))
    const e2 = (await other.run().catch((e: unknown) => e)) as KernelWriteError
    expect([e2.code, e2.status]).toEqual(['kernel_unreachable', 502])
    expect(other.calls).toHaveLength(1)
  })

  it('a log line carries the operation, the code and the status - never the token, the trust value, a name or an address', async () => {
    await write(() => problem(403, 'unit-scope')).run().catch(() => undefined)
    await write(() => new Error(`connect failed for anna@example.org with ${TOKEN}`)).run().catch(() => undefined)
    const log = errors.join('\n')
    expect(log).toContain('endTenure')
    expect(log).toContain('unit_scope')
    for (const secret of [TOKEN, TRUST, 'anna@example.org', 'Anna Example']) expect(log).not.toContain(secret)
  })
})

describe('against a real HTTP server (not a fetch stub)', () => {
  let server: http.Server
  let seen: { host?: string; xfh?: string; trust?: string; auth?: string; method?: string; url?: string; body?: string } = {}
  let hang = false
  beforeEach(async () => {
    seen = {}
    hang = false
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        seen = { host: req.headers.host, xfh: req.headers['x-forwarded-host'] as string, trust: req.headers['x-proxy-trust'] as string, auth: req.headers.authorization, method: req.method, url: req.url, body: Buffer.concat(chunks).toString('utf8') }
        if (hang) return
        res.setHeader('content-type', 'application/json')
        res.statusCode = 201
        res.end(JSON.stringify({ id: ID(9), rowVersion: 1 }))
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  })
  afterEach(async () => {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  })
  const base = () => `http://127.0.0.1:${(server.address() as { port: number }).port}`

  it('Host, x-forwarded-host and x-proxy-trust arrive as sent: the kernel needs Host and x-forwarded-host equal', async () => {
    const out = await kernelWrites({ baseUrl: base(), proxyTrust: TRUST, host: HOST, token: TOKEN }).createBody({ kindKey: 'referat', name: 'Referat' })
    expect(out).toEqual({ id: ID(9), rowVersion: 1 })
    expect(seen.host).toBe(HOST)
    expect(seen.xfh).toBe(HOST)
    expect(seen.trust).toBe(TRUST)
    expect(seen.auth).toBe(`Bearer ${TOKEN}`)
    expect([seen.method, seen.url]).toEqual(['POST', '/api/v1/bodies'])
    expect(JSON.parse(seen.body!)).toEqual({ kindKey: 'referat', name: 'Referat' })
  })

  it('an answer that does not come within the timeout is kernel_timeout (502, outcome unknown), once', async () => {
    hang = true
    const err = (await kernelWrites({ baseUrl: base(), proxyTrust: TRUST, host: HOST, token: TOKEN, timeoutMs: 150 }).createBody({ kindKey: 'referat', name: 'Referat' }).catch((e: unknown) => e)) as KernelWriteError
    expect([err.code, err.status, err.outcomeUnknown]).toEqual(['kernel_timeout', 502, true])
  })

  it('a server that is not there is kernel_unreachable (502) and a DEFINITE failure: the connection was never made, nothing was written', async () => {
    const url = base()
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
    const err = (await kernelWrites({ baseUrl: url, proxyTrust: TRUST, host: HOST, token: TOKEN, timeoutMs: 500 }).createBody({ kindKey: 'referat', name: 'Referat' }).catch((e: unknown) => e)) as KernelWriteError
    expect([err.code, err.status, err.outcomeUnknown]).toEqual(['kernel_unreachable', 502, false])
    server = http.createServer() // for afterEach
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  })
})

describe('a host that cannot be found', () => {
  it('is kernel_unreachable with the outcome known: no connection was made, nothing was written', async () => {
    const err = (await kernelWrites({ baseUrl: 'http://no-such-kernel.invalid:3000', proxyTrust: TRUST, host: HOST, token: TOKEN, timeoutMs: 8000 }).createBody({ kindKey: 'referat', name: 'Referat' }).catch((e: unknown) => e)) as KernelWriteError
    expect([err.code, err.status, err.outcomeUnknown]).toEqual(['kernel_unreachable', 502, false])
  }, 15_000)
})

describe('a connection that went down AFTER the request was sent', () => {
  it('is kernel_unreachable with the outcome UNKNOWN: the kernel may have committed', async () => {
    const server = http.createServer((req) => {
      req.on('data', () => undefined)
      req.on('end', () => req.socket.destroy())
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
      const err = (await kernelWrites({ baseUrl: url, proxyTrust: TRUST, host: HOST, token: TOKEN, timeoutMs: 2000 }).createBody({ kindKey: 'referat', name: 'Referat' }).catch((e: unknown) => e)) as KernelWriteError
      expect([err.code, err.status, err.outcomeUnknown]).toEqual(['kernel_unreachable', 502, true])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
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
  /** the schema with its `$ref`s resolved against the document */
  const withRefs = (schema: unknown) => JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', '"spec#/components/'))

  const operationOf = (name: keyof typeof KERNEL_WRITE_OPERATIONS) => {
    const spec_ = KERNEL_WRITE_OPERATIONS[name]
    const op = spec.paths[spec_.path]?.[spec_.method.toLowerCase()]
    expect(op?.operationId, `${name}: ${spec_.method} ${spec_.path} is not in the document under that operationId`).toBe(name)
    return op!
  }

  it('every operation of the client is in the document with its method, path and operationId', () => {
    const names = Object.keys(KERNEL_WRITE_OPERATIONS) as (keyof typeof KERNEL_WRITE_OPERATIONS)[]
    expect(names.map((n) => operationOf(n).operationId)).toEqual(names)
  })

  it('every request body the client builds is valid against the schema of the document, and its success answer is read as declared', async () => {
    const answers: Record<string, { status: number; body: unknown }> = {
      createBody: { status: 201, body: { id: ID(1), rowVersion: 1 } },
      createOrgUnit: { status: 201, body: { id: ID(1), rowVersion: 1 } },
      updateOrgUnit: { status: 200, body: { id: ID(1), rowVersion: 2 } },
      createSeat: { status: 201, body: { id: ID(1), rowVersion: 1, conferredRoleKey: 'ofc_000000000001' } },
      updateSeat: { status: 200, body: { id: ID(1), rowVersion: 2, conferredRoleKey: null } },
      startMembership: { status: 201, body: { id: ID(1), rowVersion: 1, changeId: ID(2) } },
      correctMembership: { status: 200, body: { id: ID(1), rowVersion: 2, changeId: ID(2) } },
      endMembership: { status: 200, body: { id: ID(1), rowVersion: 3 } },
      startTenure: { status: 201, body: { id: ID(1), rowVersion: 1, changeId: ID(2) } },
      endTenure: { status: 200, body: { id: ID(1), rowVersion: 3, changeId: ID(2) } },
      endTenuresBulk: { status: 200, body: { tenures: [{ tenureId: ID(1), rowVersion: 3, changeId: ID(2) }] } },
      ensurePerson: { status: 201, body: { personId: ID(1), accountState: 'active', created: true, rowVersion: 2 } },
    }
    const basis = { kind: 'paper', note: 'recalled' } as const
    const calls: Record<string, (w: ReturnType<typeof kernelWrites>) => Promise<unknown>> = {
      createBody: (w) => w.createBody({ kindKey: 'referat', name: 'Referat', shortName: 'R', parentBodyId: null }),
      createOrgUnit: (w) => w.createOrgUnit(ID(1), { kindKey: 'committee', name: 'Finanzen', appUnitId: ID(2), orgUnitId: ID(2), parentOrgUnitId: null }),
      updateOrgUnit: (w) => w.updateOrgUnit(ID(1), { name: 'Neu', parentOrgUnitId: null, state: 'archived', memberRoleKey: null }),
      createSeat: (w) => w.createSeat(ID(1), { orgUnitId: ID(2), title: 'Kasse', seatKind: 'office', fillMode: 'appointment', voting: false, holderCardinality: 'single', graceDays: 14 }),
      updateSeat: (w) => w.updateSeat(ID(1), { title: 'Kasse', graceDays: 20, capabilityKeys: ['fin.ledger.read'] }),
      startMembership: (w) => w.startMembership(ID(1), { personId: ID(3), orgUnitId: ID(2), participationKind: 'initiative_member', voting: true, validFrom: '2026-12-16', basis }),
      correctMembership: (w) => w.correctMembership(ID(1), { voting: true, basis: { kind: 'decision', ref: ID(4) } }),
      endMembership: (w) => w.endMembership(ID(1), { now: true, endReason: 'removed', basis }),
      startTenure: (w) => w.startTenure(ID(1), { personId: ID(3), startsOn: '2026-12-16', plannedEndOn: '2027-12-16', source: 'election', mandateBeschlussRef: ID(4), basis }),
      endTenure: (w) => w.endTenure(ID(1), { now: true, endReason: 'removed', basis }),
      endTenuresBulk: (w) => w.endTenuresBulk({ tenureIds: [ID(1)], endedOn: '2026-12-31', endReason: 'term_end' }),
      ensurePerson: (w) => w.ensurePerson({ idpSubject: 'sub-1', displayName: 'Test Person', email: 'test@example.org', orgUnitId: ID(2) }),
    }
    expect(Object.keys(calls).sort()).toEqual(Object.keys(KERNEL_WRITE_OPERATIONS).sort())
    for (const name of Object.keys(calls) as (keyof typeof KERNEL_WRITE_OPERATIONS)[]) {
      const op = operationOf(name)
      const { transport, calls: seen } = scripted(() => answers[name]!)
      await calls[name]!(kernelWrites(cfg(transport)))
      expect(seen).toHaveLength(1)
      const sent = JSON.parse(seen[0]!.body)
      const v = validate(withRefs(op.requestBody!.content['application/json'].schema))
      expect(v(sent), `${name}: ${JSON.stringify(v.errors)} for ${JSON.stringify(sent)}`).toBe(true)
      // the path the client built is the template of the document with uuids filled in
      const template = KERNEL_WRITE_OPERATIONS[name].path.replace(/\{[^}]+\}/g, '[0-9a-f-]{36}')
      expect(seen[0]!.path).toMatch(new RegExp(`^${template}$`))
      // the answer it reads is the one the document declares for its success status
      const okStatus = String(answers[name]!.status)
      const declared = op.responses[okStatus]?.content?.['application/json']?.schema
      expect(declared, `${name}: the document declares no ${okStatus} body`).toBeDefined()
      const rv = validate(withRefs(declared))
      expect(rv(answers[name]!.body), `${name} answer: ${JSON.stringify(rv.errors)}`).toBe(true)
    }
  })

  it('the client sends nothing the schema forbids: an undeclared field would fail the same test (the check has teeth)', () => {
    const op = operationOf('endTenure')
    const v = validate(withRefs(op.requestBody!.content['application/json'].schema))
    expect(v({ now: true, extra: 1 })).toBe(false)
  })
})
