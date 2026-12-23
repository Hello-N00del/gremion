// usermgmt U8: the helpers the grant service, the role domain and the roster operations share. The refusals of the database's own
// guards are typed problems (never a bare 500): every token the guards raise maps to its error, an unrecognised check violation is
// `constraint`, and anything that is not a check violation passes through untouched.
import { describe, expect, it } from 'vitest'
import { GrantError } from '../../src/authz/errors.ts'
import { dbRefusal, dbRefusalToken, requireStepUp } from '../../src/authz/shared.ts'
import { BodiesError, mapPgError } from '../../src/bodies/errors.ts'

const pg = (message: string, code = '23514') => Object.assign(new Error(message), { code })
const TOKENS: [string, string, number][] = [
  ['statute_bound_refused', 'statute_bound_refused', 422],
  ['role_owner_scope', 'role_owner_scope', 422],
  ['seat_bundle_invalid', 'seat_bundle_invalid', 422],
  ['unit_member_role_invalid', 'unit_member_role_invalid', 422],
  ['last_council_admin', 'last_council_admin', 409],
  ['derived_grant_manual_revoke', 'derived_grant', 409],
]

describe('the refusals of the database guards', () => {
  it.each(TOKENS)('%s is the typed error %s (status %i), wherever it is raised from', (token, code, status) => {
    const e = dbRefusalToken(pg(`${token}: something about a row`))
    expect(e).toBeInstanceOf(GrantError)
    expect([e!.code, e!.status]).toEqual([code, status])
    expect((dbRefusal(pg(`${token}: x`)) as GrantError).code).toBe(code)
    // the domain service's own error mapper answers the same typed error, not a bare INVALID
    expect(() => mapPgError(pg(`${token}: x`))).toThrow(GrantError)
  })
  it('an unrecognised check violation is `constraint` (422) for a writer that wants a typed answer and a plain INVALID in the domain service; other errors pass through', () => {
    expect((dbRefusal(pg('some other check')) as GrantError).code).toBe('constraint')
    expect(dbRefusalToken(pg('some other check'))).toBeNull()
    expect(() => mapPgError(pg('some other check'))).toThrow(BodiesError)
    const other = pg('duplicate', '23505')
    expect(dbRefusal(other)).toBe(other)
    const plain = new Error('boom')
    expect(dbRefusal(plain)).toBe(plain)
    expect(() => mapPgError(plain)).toThrow(plain)
  })
  it('a token is matched as a whole word only', () => {
    expect(dbRefusalToken(pg('xseat_bundle_invalidy'))).toBeNull()
  })
})

describe('requireStepUp', () => {
  const now = 1_800_000_000
  it('accepts a fresh second factor, refuses a stale one, a weak one and a missing one with insufficient_user_authentication (401)', () => {
    expect(() => requireStepUp({ acr: 'loa2', auth_time: now - 10 }, now)).not.toThrow()
    for (const claims of [{ acr: 'loa2', auth_time: now - 4000 }, { acr: 'loa1', auth_time: now - 10 }, { acr: 'loa2' }, {}]) {
      expect(() => requireStepUp(claims, now)).toThrow(expect.objectContaining({ code: 'insufficient_user_authentication', status: 401 }))
    }
  })
})
