// @gremion/service-auth: the customer check of a signed-in request (proxy proof,
// host, customer, token), shared by every service behind the proxy.
//
//   checkEdgeRequest(request, reply, deps, serviceName)
//     -> { ok: true, tenant, claims }   nothing has been sent
//     -> { ok: false, reply }           the refusal has been sent
//
// deps: proxySecret, platformDomain, tenancy.lookupHost, tokens.verify,
// hostRejection, log. serviceName starts every log line.
//
// Two made-up customers, each with a signing key of its own, checked by the real
// token verifier. The request and the reply are small doubles that record what
// is read and what is sent.
import { createLocalJWKSet, errors, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  checkEdgeRequest,
  constantTimeEqual,
  createTokenVerifier,
  isTokenRefusal,
  PROBLEM,
  RETRY_AFTER_REGISTRY,
  RETRY_AFTER_SUSPENDED,
  type TenantRow,
  type TenantStatus,
  type TokenVerifier,
} from '../src/index.ts'

type Args = Parameters<typeof checkEdgeRequest>
type Deps = Args[2]
type Headers = Record<string, string | string[] | undefined>

const APEX = 'example.org'
const PROXY_PROOF = 'proxy-secret-for-tests-0123456789'
const A_ID = '0192f0c1-2b3c-7d4e-8f00-00000000000a'
const B_ID = '0192f0c1-2b3c-7d4e-8f00-00000000000b'
const A_HOST = 'a.example.org'
const B_HOST = 'b.example.org'

function customer(customerId: string, slug: string, status: TenantStatus = 'active'): TenantRow {
  return {
    customerId,
    slug,
    status,
    realm: `realm-${slug}`,
    issuer: `https://${slug}.example.org/realms/realm-${slug}`,
    kcInternal: `http://keycloak.example.org/realms/realm-${slug}`,
    dbConnRef: `file:/run/secrets/kernel_db_${slug}`,
  }
}

const signers = new Map<string, CryptoKey>()
const keySets = new Map<string, ReturnType<typeof createLocalJWKSet>>()

beforeAll(async () => {
  for (const id of [A_ID, B_ID]) {
    const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
    signers.set(id, privateKey)
    keySets.set(id, createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'realm-key', use: 'sig' }] }))
  }
})

/** A token of the customer's own realm: its key, its issuer. */
function tokenOf(row: TenantRow, expiresInSeconds = 300): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid: 'realm-key' })
    .setIssuer(row.issuer)
    .setAudience('gremion-kernel-api')
    .setSubject(`person-${row.slug}`)
    .setExpirationTime(Math.floor(Date.now() / 1000) + expiresInSeconds)
    .sign(signers.get(row.customerId)!)
}

const rowA = customer(A_ID, 'a')
const rowB = customer(B_ID, 'b')

interface Options {
  /** host -> customer row; default: the two customers */
  hosts?: Map<string, TenantRow>
  registryError?: Error
  emitterError?: Error
  verify?: TokenVerifier['verify']
  deps?: Partial<Deps>
  service?: string
}

/** Run the check once over recording doubles. */
async function check(headers: Headers, o: Options = {}) {
  const hosts = o.hosts ?? new Map([[A_HOST, rowA], [B_HOST, rowB]])
  const lookups: string[] = []
  const verifies: string[] = []
  const events: Array<[string, string]> = []
  const logs: Array<{ level: string; msg: string; fields: unknown }> = []
  const verifier = createTokenVerifier({ keySetFor: (t) => keySets.get(t.customerId)! })
  const line = (level: string) => (msg: string, fields?: Record<string, unknown>) => void logs.push({ level, msg, fields })

  const deps = {
    proxySecret: PROXY_PROOF,
    platformDomain: APEX,
    tenancy: {
      async lookupHost(host: string) {
        lookups.push(host)
        if (o.registryError) throw o.registryError
        return hosts.get(host) ?? null
      },
    },
    tokens: {
      async verify(token: string, tenant: TenantRow) {
        verifies.push(tenant.customerId)
        return (o.verify ?? verifier.verify)(token, tenant)
      },
    },
    hostRejection: Object.assign(
      (reason: string, host: string | null | undefined) => {
        if (o.emitterError) throw o.emitterError
        events.push([reason, host ?? ''])
      },
      { size: () => 0 },
    ),
    log: { info: line('info'), warn: line('warn'), error: line('error') },
    ...o.deps,
  } as unknown as Deps

  const sent = { sends: 0, status: 0, headers: {} as Record<string, string>, body: undefined as unknown }
  const reply = {
    code(status: number) {
      sent.status = status
      return reply
    },
    type(value: string) {
      sent.headers['content-type'] = value
      return reply
    },
    header(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value
      return reply
    },
    send(payload: unknown) {
      sent.sends++
      sent.body = typeof payload === 'string' ? JSON.parse(payload) : payload
      return reply
    },
  }

  const outcome = await checkEdgeRequest({ headers } as unknown as Args[0], reply as unknown as Args[1], deps, o.service ?? 'kernel-api')
  return { outcome, reply, sent, lookups, verifies, events, logs }
}

/** The headers of a proxied request for `host`. */
function edge(host: string, token?: string, over: Headers = {}): Headers {
  return {
    host,
    'x-forwarded-host': host,
    'x-proxy-trust': PROXY_PROOF,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...over,
  }
}

const NOT_SERVED = { type: 'urn:gremion:problem:not-found', title: 'Not Found', status: 404, detail: 'No customer is served at this address.' }
const NO_TOKEN = { type: 'urn:gremion:problem:unauthorized', title: 'Unauthorized', status: 401, detail: 'A bearer access token of this customer is required.' }
const BAD_TOKEN = { type: 'urn:gremion:problem:unauthorized', title: 'Unauthorized', status: 401, detail: 'The access token is not valid for this customer.' }

describe('an accepted request', () => {
  it.each([
    ['A', rowA, A_HOST],
    ['B', rowB, B_HOST],
  ])("customer %s's token on its own host -> its row and claims, nothing sent", async (_name, row, host) => {
    const r = await check(edge(host, await tokenOf(row)))
    expect(r.outcome).toEqual({ ok: true, tenant: row, claims: expect.objectContaining({ sub: `person-${row.slug}`, iss: row.issuer }) })
    expect(r.sent.sends).toBe(0)
    expect(r.lookups).toEqual([host])
    expect(r.verifies).toEqual([row.customerId])
    expect(r.events).toEqual([])
    expect(r.logs).toEqual([])
  })

  it('Host and X-Forwarded-Host differing only in case, port or the root dot are the same host', async () => {
    const r = await check(edge(A_HOST, await tokenOf(rowA), { host: 'A.Example.org:443', 'x-forwarded-host': `${A_HOST}.` }))
    expect(r.outcome).toMatchObject({ ok: true, tenant: rowA })
    expect(r.lookups).toEqual([A_HOST])
  })
})

describe('not configured', () => {
  it.each([
    ['no proxy secret', { proxySecret: undefined }],
    ['no platform domain', { platformDomain: undefined }],
  ])('%s -> 503 naming no service, nothing is read', async (_name, deps) => {
    const r = await check(edge(A_HOST, await tokenOf(rowA)), { deps, service: 'governance' })
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(503)
    expect(r.sent.body).toMatchObject({ type: 'urn:gremion:problem:not-configured', status: 503, detail: 'This service is not configured.' })
    expect(r.sent.headers['retry-after']).toBe('5')
    expect(r.sent.headers['cache-control']).toBe('no-store')
    expect(r.lookups).toEqual([])
    expect(r.verifies).toEqual([])
    expect(r.events).toEqual([])
  })
})

describe('the proxy proof', () => {
  it.each([
    ['missing', undefined],
    ['wrong', `${PROXY_PROOF}x`],
    ['only a prefix', PROXY_PROOF.slice(0, -1)],
    ['sent as two values', [PROXY_PROOF, PROXY_PROOF]],
  ])('x-proxy-trust %s -> 403, nothing is read', async (_name, trust) => {
    const r = await check(edge(A_HOST, await tokenOf(rowA), { 'x-proxy-trust': trust }))
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(403)
    expect(r.sent.body).toEqual({ type: 'urn:gremion:problem:forbidden', title: 'Forbidden', status: 403, detail: 'The request did not come through the proxy.' })
    expect(r.sent.headers['content-type']).toMatch(/^application\/problem\+json/)
    expect(r.lookups).toEqual([])
    expect(r.verifies).toEqual([])
    expect(r.events).toEqual([])
  })

  it('comes before the host: with no proof a bad host is 403 and is not recorded', async () => {
    const r = await check(edge('a..example.org', await tokenOf(rowA), { 'x-proxy-trust': undefined }))
    expect(r.sent.status).toBe(403)
    expect(r.lookups).toEqual([])
    expect(r.events).toEqual([])
  })
})

describe('the forwarded host', () => {
  it.each([
    ['absent', undefined],
    ['a list', 'a.example.org, other.example'],
    ['userinfo in front', 'other.example:80@a.example.org'],
    ['an empty label', 'a..example.org'],
  ])('X-Forwarded-Host %s -> 404 unparseable, nothing is read', async (_name, forwarded) => {
    const r = await check(edge(A_HOST, await tokenOf(rowA), { 'x-forwarded-host': forwarded }))
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(404)
    expect(r.sent.body).toEqual(NOT_SERVED)
    expect(r.events).toEqual([['unparseable', forwarded ?? '']])
    expect(r.lookups).toEqual([])
    expect(r.verifies).toEqual([])
  })

  it.each([
    ['another host', B_HOST],
    ['absent', undefined],
  ])('Host %s -> 404 forged, nothing is read', async (_name, host) => {
    const r = await check(edge(A_HOST, await tokenOf(rowA), { host }))
    expect(r.sent.status).toBe(404)
    expect(r.sent.body).toEqual(NOT_SERVED)
    expect(r.events).toEqual([['forged', A_HOST]])
    expect(r.lookups).toEqual([])
    expect(r.verifies).toEqual([])
  })

  it.each([APEX, `control.${APEX}`, `www.${APEX}`, `mta-sts.${APEX}`])('the reserved name %s -> 404, even when bound, nothing is read', async (host) => {
    const r = await check(edge(host, await tokenOf(rowA)), { hosts: new Map([[host, rowA]]) })
    expect(r.sent.status).toBe(404)
    expect(r.sent.body).toEqual(NOT_SERVED)
    expect(r.events).toEqual([['unbound', host]])
    expect(r.lookups).toEqual([])
    expect(r.verifies).toEqual([])
  })

  it('a rejection emitter that throws still ends in the 404', async () => {
    const r = await check(edge('nobody.example', await tokenOf(rowA)), { emitterError: new Error('sink closed') })
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(404)
    expect(r.sent.body).toEqual(NOT_SERVED)
    expect(r.sent.sends).toBe(1)
  })
})

describe('the registry lookup and the customer status', () => {
  it.each(['nobody.example', `x.${A_HOST}`])('the unbound host %s -> 404 after exactly one lookup of the whole host', async (host) => {
    const r = await check(edge(host, await tokenOf(rowA)))
    expect(r.sent.status).toBe(404)
    expect(r.sent.body).toEqual(NOT_SERVED)
    expect(r.lookups).toEqual([host])
    expect(r.events).toEqual([['unbound', host]])
    expect(r.verifies).toEqual([])
  })

  it.each(['provisioning', 'deleting', 'deleted'] as const)('%s -> 404 inactive, no token check', async (status) => {
    const r = await check(edge(A_HOST, await tokenOf(rowA)), { hosts: new Map([[A_HOST, customer(A_ID, 'a', status)]]) })
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(404)
    expect(r.sent.body).toEqual(NOT_SERVED)
    expect(r.events).toEqual([['inactive', A_HOST]])
    expect(r.verifies).toEqual([])
  })

  it('suspended -> 503 with Retry-After, no token check, no rejection event', async () => {
    const r = await check(edge(A_HOST, await tokenOf(rowA)), { hosts: new Map([[A_HOST, customer(A_ID, 'a', 'suspended')]]) })
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(503)
    expect(r.sent.body).toEqual({ type: 'urn:gremion:problem:customer-unavailable', title: 'Service Unavailable', status: 503, detail: 'This customer is suspended.' })
    expect(r.sent.headers['retry-after']).toBe('30')
    expect(r.sent.headers['cache-control']).toBe('no-store')
    expect(r.verifies).toEqual([])
    expect(r.events).toEqual([])
  })

  it('an unavailable registry -> 503 with Retry-After, logged under the service name', async () => {
    const r = await check(edge(A_HOST, await tokenOf(rowA)), { registryError: new Error('connect ECONNREFUSED control') })
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(503)
    expect(r.sent.body).toEqual({ type: 'urn:gremion:problem:registry-unavailable', title: 'Service Unavailable', status: 503, detail: 'The customer registry is unavailable.' })
    expect(r.sent.headers['retry-after']).toBe('5')
    expect(r.sent.headers['cache-control']).toBe('no-store')
    expect(r.logs).toEqual([{ level: 'error', msg: 'kernel-api: control registry lookup failed', fields: { host: A_HOST, err: 'connect ECONNREFUSED control' } }])
    expect(r.verifies).toEqual([])
    expect(r.events).toEqual([])
  })
})

describe('the access token', () => {
  it.each([
    ['absent', undefined],
    ['of another scheme', 'Basic dXNlcjpwYXNz'],
    ['an empty bearer', 'Bearer '],
    ['two words', 'Bearer one two'],
  ])('authorization %s -> 401, the verifier is not asked', async (_name, authorization) => {
    const r = await check(edge(A_HOST, undefined, { authorization }))
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(401)
    expect(r.sent.body).toEqual(NO_TOKEN)
    expect(r.sent.headers['www-authenticate']).toBe('Bearer')
    expect(r.verifies).toEqual([])
  })

  it.each([
    ['B', rowB, rowA, A_HOST],
    ['A', rowA, rowB, B_HOST],
  ])("customer %s's token is refused on the other customer's host", async (_name, owner, served, host) => {
    const r = await check(edge(host, await tokenOf(owner)))
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(401)
    expect(r.sent.body).toEqual(BAD_TOKEN)
    expect(r.sent.headers['www-authenticate']).toBe('Bearer')
    expect(r.lookups).toEqual([host])
    expect(r.verifies).toEqual([served.customerId])
    expect(r.logs).toEqual([{ level: 'warn', msg: 'kernel-api: token refused', fields: { customerId: served.customerId, errorClass: 'JWSSignatureVerificationFailed', err: expect.any(String) } }])
  })

  it('an expired token -> 401', async () => {
    const r = await check(edge(A_HOST, await tokenOf(rowA, -120)))
    expect(r.sent.status).toBe(401)
    expect(r.sent.body).toEqual(BAD_TOKEN)
  })

  it.each([
    ['a key set timeout', new errors.JWKSTimeout(), 'JWKSTimeout'],
    ['a network error', new TypeError('fetch failed'), 'TypeError'],
    ['a thrown string', 'boom', 'string'],
  ])('%s -> 503 identity-unavailable with Retry-After, logged under the service name', async (_name, failure, errorClass) => {
    const r = await check(edge(A_HOST, await tokenOf(rowA)), {
      verify: async () => {
        throw failure
      },
    })
    expect(r.outcome).toEqual({ ok: false, reply: r.reply })
    expect(r.sent.status).toBe(503)
    expect(r.sent.body).toEqual({ type: 'urn:gremion:problem:identity-unavailable', title: 'Service Unavailable', status: 503, detail: 'The identity provider of this customer is unavailable.' })
    expect(r.sent.headers['retry-after']).toBe('5')
    expect(r.sent.headers['cache-control']).toBe('no-store')
    const err = failure instanceof Error ? failure.message : failure
    expect(r.logs).toEqual([{ level: 'error', msg: 'kernel-api: identity provider unavailable', fields: { customerId: A_ID, errorClass, err } }])
  })

  it('log lines start with the service name that was given', async () => {
    const r = await check(edge(A_HOST, await tokenOf(rowB)), { service: 'example-service' })
    expect(r.logs.map((l) => l.msg)).toEqual(['example-service: token refused'])
  })
})

describe('the shared helpers', () => {
  it('exports the problem types and the retry-after values', () => {
    expect(PROBLEM).toEqual({
      forbidden: 'urn:gremion:problem:forbidden',
      unauthorized: 'urn:gremion:problem:unauthorized',
      notFound: 'urn:gremion:problem:not-found',
      customerUnavailable: 'urn:gremion:problem:customer-unavailable',
      registryUnavailable: 'urn:gremion:problem:registry-unavailable',
      identityUnavailable: 'urn:gremion:problem:identity-unavailable',
      notConfigured: 'urn:gremion:problem:not-configured',
    })
    expect([RETRY_AFTER_SUSPENDED, RETRY_AFTER_REGISTRY]).toEqual([30, 5])
  })

  it('tells a refused token from an unavailable identity provider', () => {
    expect(isTokenRefusal(new errors.JWKSNoMatchingKey())).toBe(true)
    expect(isTokenRefusal(new errors.JWKSTimeout())).toBe(false)
  })

  it('compares two secrets of any length', () => {
    expect(constantTimeEqual(PROXY_PROOF, PROXY_PROOF)).toBe(true)
    expect(constantTimeEqual(`${PROXY_PROOF}x`, PROXY_PROOF)).toBe(false)
    expect(constantTimeEqual('', PROXY_PROOF)).toBe(false)
  })
})
