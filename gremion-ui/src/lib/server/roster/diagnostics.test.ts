// What the roster cutover may log and store about a failure: codes only, never a message.
import { describe, expect, it, vi } from 'vitest'
import { KcAdminError } from '$lib/server/keycloak-admin'
import { diagnose, failureToken, logFailure } from './diagnostics'
import { ProjectionError } from './realm-projection'

const pg = (o: Record<string, string>) => Object.assign(new Error('duplicate key (email_lower)=(user@example.org)'), { name: 'PostgresError', ...o })

describe('diagnose', () => {
  it('a database error: the SQLSTATE and the constraint', () => {
    const d = diagnose(pg({ code: '23505', constraint_name: 'person_email_lower_key', detail: 'Key (email_lower)=(user@example.org) already exists.' }))
    expect(d).toEqual({ name: 'PostgresError', sqlstate: '23505', constraint: 'person_email_lower_key' })
    expect(failureToken(d)).toBe('db_23505')
  })

  it('a Keycloak answer: the HTTP status, also when a ProjectionError wraps it', () => {
    expect(diagnose(new KcAdminError(503, 'user@example.org'))).toEqual({ name: 'KcAdminError', httpStatus: 503 })
    const wrapped = diagnose(new ProjectionError('keycloak_failed', 'x', { cause: new KcAdminError(403, 'user@example.org') }))
    expect(wrapped).toEqual({ name: 'ProjectionError', code: 'keycloak_failed', httpStatus: 403 })
    expect(failureToken(wrapped)).toBe('keycloak_403')
  })

  it('a lost connection: its code; anything else: the class name and the word error', () => {
    expect(failureToken(diagnose(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })))).toBe('econnrefused')
    expect(failureToken(diagnose(new TypeError('user@example.org')))).toBe('error')
    expect(diagnose('user@example.org')).toEqual({ name: 'Error' })
  })

  it('a field that is not shaped like a code is dropped, and nothing of a message reaches the log', () => {
    const odd = Object.assign(new Error('user@example.org'), { name: 'user@example.org', code: 'user@example.org', constraint_name: 'user@example.org', status: 99999 })
    expect(diagnose(odd)).toEqual({ name: 'Error' })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      logFailure('the flip failed', pg({ code: '23505' }))
      expect(log.mock.calls.flat().join(' ')).toBe('[roster-cutover] the flip failed: {"name":"PostgresError","sqlstate":"23505"}')
    } finally {
      log.mockRestore()
    }
  })
})
