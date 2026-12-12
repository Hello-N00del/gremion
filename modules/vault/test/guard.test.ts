// modules/vault/test/guard.test.ts
//
// The internal guard (shared secret, tenant headers) and the scope headers of the vault leaf. PG-free.
//   guard   x-internal-auth (403), x-tenant-id a canonical lowercase UUIDv7 (400), x-tenant-slug (400)
//   scope   x-vault-actor (400 when missing or malformed), x-vault-units (at most 100 ids), and, on
//           POST /units/:id only, x-vault-chain (at most 32 ids, the unit first)
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkGuard, isHealthzPath } from '../src/http/guard.ts'
import { MAX_CHAIN, MAX_UNITS, parseScope } from '../src/http/scope.ts'
import { uuidN } from './support/seed.ts'

const SECRET = randomBytes(18).toString('base64url')
const V7 = '01920000-0000-7000-8000-00000000000a'

function headers(over: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return { 'x-internal-auth': SECRET, 'x-tenant-id': V7, 'x-tenant-slug': 'alpha', ...over }
}

describe('isHealthzPath', () => {
  it('exempts /healthz and its subpaths only', () => {
    expect(isHealthzPath('/healthz')).toBe(true)
    expect(isHealthzPath('/healthz/ready')).toBe(true)
    expect(isHealthzPath('/healthzzz')).toBe(false)
    expect(isHealthzPath('/health')).toBe(false)
    expect(isHealthzPath('/api/v1/me')).toBe(false)
  })
})

/** The refusal of a guard result; fails the case when the request was let through. */
function refused<T extends { ok: boolean }>(r: T): Extract<T, { ok: false }> {
  if (r.ok) throw new Error('expected a refusal, the request was let through')
  return r as Extract<T, { ok: false }>
}

describe('checkGuard', () => {
  const path = '/api/v1/me'
  it('is 403 without the secret, with a wrong one, and when the server has none', () => {
    for (const h of [headers({ 'x-internal-auth': undefined }), headers({ 'x-internal-auth': 'wrong' })]) {
      const r = checkGuard({ path, headers: h, secret: SECRET })
      expect(refused(r).status).toBe(403)
    }
    const none = checkGuard({ path, headers: headers(), secret: undefined })
    expect(refused(none).status).toBe(403)
  })

  it('accepts the secret with a valid tenant and returns the tenant', () => {
    const r = checkGuard({ path, headers: headers(), secret: SECRET })
    expect(r).toEqual({ ok: true, tenant: { id: V7, slug: 'alpha' } })
  })

  it('is 400 for a tenant id that is not a canonical lowercase UUIDv7', () => {
    for (const id of ['11111111-1111-4111-8111-111111111111', V7.toUpperCase(), `{${V7}}`, V7.replaceAll('-', ''), 'tenant-a', '']) {
      const r = checkGuard({ path, headers: headers({ 'x-tenant-id': id }), secret: SECRET })
      expect(refused(r).status, id).toBe(400)
    }
  })

  it('checks the secret first: a bad tenant id with a wrong secret is 403, not 400', () => {
    const r = checkGuard({ path, headers: headers({ 'x-internal-auth': 'wrong', 'x-tenant-id': 'nope' }), secret: SECRET })
    expect(refused(r).status).toBe(403)
  })

  it('is 400 for a missing or malformed slug', () => {
    for (const slug of [undefined, '', 'Upper', 'a_b', 'x'.repeat(31)]) {
      const r = checkGuard({ path, headers: headers({ 'x-tenant-slug': slug }), secret: SECRET })
      expect(refused(r).status, String(slug)).toBe(400)
    }
  })
})

describe('parseScope', () => {
  const U1 = uuidN(1)
  const U2 = uuidN(2)
  const U3 = uuidN(3)
  const scoped = (over: Record<string, string | undefined> = {}) => ({ 'x-vault-actor': 'alice@example.org', 'x-vault-units': `${U1},${U2}`, ...over })
  const bad = (r: ReturnType<typeof parseScope>): string => {
    expect(r.ok).toBe(false)
    if (r.ok) throw new Error('unreachable')
    expect(r.status).toBe(400)
    return r.error
  }

  it('reads the actor, the units and no chain', () => {
    const r = parseScope(scoped())
    expect(r).toEqual({ ok: true, scope: { actor: 'alice@example.org', units: [U1, U2], chain: null } })
  })

  it('is 400 when x-vault-actor is missing, empty or outside ^[A-Za-z0-9_.:@-]{1,128}$', () => {
    bad(parseScope(scoped({ 'x-vault-actor': undefined })))
    bad(parseScope(scoped({ 'x-vault-actor': '' })))
    bad(parseScope(scoped({ 'x-vault-actor': 'a b' })))
    bad(parseScope(scoped({ 'x-vault-actor': 'a/b' })))
    bad(parseScope(scoped({ 'x-vault-actor': 'x'.repeat(129) })))
    expect(parseScope(scoped({ 'x-vault-actor': 'x'.repeat(128) })).ok).toBe(true)
    expect(parseScope(scoped({ 'x-vault-actor': '0192a3b4-0000-7000-8000-000000000001' })).ok).toBe(true)
  })

  it('treats a missing or empty x-vault-units as no unit at all (never as every unit)', () => {
    expect(parseScope(scoped({ 'x-vault-units': undefined }))).toEqual({ ok: true, scope: { actor: 'alice@example.org', units: [], chain: null } })
    expect(parseScope(scoped({ 'x-vault-units': '' }))).toEqual({ ok: true, scope: { actor: 'alice@example.org', units: [], chain: null } })
  })

  it('is 400 for more than 100 units, a malformed id, an empty element, and accepts exactly 100', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => uuidN(i + 1)).join(',')
    expect(MAX_UNITS).toBe(100)
    expect(parseScope(scoped({ 'x-vault-units': many(100) })).ok).toBe(true)
    bad(parseScope(scoped({ 'x-vault-units': many(101) })))
    bad(parseScope(scoped({ 'x-vault-units': `${U1},not-a-uuid` })))
    bad(parseScope(scoped({ 'x-vault-units': `${U1},,${U2}` })))
    bad(parseScope(scoped({ 'x-vault-units': `${U1},` })))
    bad(parseScope(scoped({ 'x-vault-units': uuidN(0xab).toUpperCase() })))
  })

  it('keeps a duplicate unit once (a set, so a repeat cannot count twice towards the cap)', () => {
    const r = parseScope(scoped({ 'x-vault-units': `${U1},${U1},${U2}` }))
    expect(r.ok && r.scope.units).toEqual([U1, U2])
  })

  describe('x-vault-chain on POST /units/:id', () => {
    const withChain = (v: string | undefined) => parseScope(scoped({ 'x-vault-chain': v }), { chain: true })
    it('is read when asked for: the unit first, then its ancestors up to the root', () => {
      const r = withChain(`${U3},${U2},${U1}`)
      expect(r).toEqual({ ok: true, scope: { actor: 'alice@example.org', units: [U1, U2], chain: [U3, U2, U1] } })
    })
    it('is 400 when missing, empty, malformed, repeated or longer than 32 ids', () => {
      bad(withChain(undefined))
      bad(withChain(''))
      bad(withChain(`${U3},nope`))
      bad(withChain(`${U3},${U2},${U3}`))
      expect(MAX_CHAIN).toBe(32)
      const chain = (n: number) => Array.from({ length: n }, (_, i) => uuidN(i + 1)).join(',')
      expect(withChain(chain(32)).ok).toBe(true)
      bad(withChain(chain(33)))
    })
    it('is ignored on every other route (the scope then carries no chain)', () => {
      const r = parseScope(scoped({ 'x-vault-chain': `${U3},${U2}` }))
      expect(r.ok && r.scope.chain).toBeNull()
      // even a malformed one: only POST /units/:id reads it
      expect(parseScope(scoped({ 'x-vault-chain': 'garbage' })).ok).toBe(true)
    })
  })

  it('reads the headers of a node request (a repeated header is joined, so it fails the actor pattern)', () => {
    expect(bad(parseScope({ 'x-vault-actor': 'alice@example.org, bob@example.org' }))).toMatch(/x-vault-actor/)
  })
})
