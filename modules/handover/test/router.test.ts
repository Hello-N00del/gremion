import { describe, it, expect } from 'vitest'
import { createRouter, type Route } from '../src/http/router.ts'

const noop: Route['handler'] = async () => {}

describe('createRouter', () => {
  const router = createRouter([
    { method: 'GET', path: '/api/v1/tracks', handler: noop },
    { method: 'POST', path: '/api/v1/tracks', handler: noop },
    { method: 'GET', path: '/api/v1/tracks/:id', handler: noop },
    { method: 'POST', path: '/api/v1/events/:id/signatories/:sid/sign', handler: noop },
  ])

  it('matches a static path and a path with one captured segment', () => {
    expect(router.match('GET', '/api/v1/tracks').type).toBe('matched')
    expect(router.match('GET', '/api/v1/tracks/abc')).toMatchObject({ type: 'matched', params: { id: 'abc' } })
  })

  it('captures several segments and decodes them', () => {
    expect(router.match('POST', '/api/v1/events/e%201/signatories/s2/sign')).toMatchObject({ type: 'matched', params: { id: 'e 1', sid: 's2' } })
  })

  it('a malformed percent-encoding in a segment is no route (not-found), never a throw', () => {
    expect(router.match('GET', '/api/v1/tracks/%E0%A4%A')).toEqual({ type: 'not-found' })
    expect(router.match('POST', '/api/v1/events/%/signatories/s2/sign')).toEqual({ type: 'not-found' })
  })

  it('a :param captures exactly one segment', () => {
    expect(router.match('GET', '/api/v1/tracks/a/b').type).toBe('not-found')
    expect(router.match('GET', '/api/v1/tracks/').type).toBe('not-found')
  })

  it('answers method-not-allowed with the allowed methods, and not-found for an unknown path', () => {
    expect(router.match('DELETE', '/api/v1/tracks')).toEqual({ type: 'method-not-allowed', allowed: new Set(['GET', 'POST']) })
    expect(router.match('GET', '/nope').type).toBe('not-found')
  })

  it('treats regex metacharacters in a route path literally', () => {
    const r = createRouter([{ method: 'GET', path: '/a.b/:id', handler: noop }])
    expect(r.match('GET', '/a.b/1').type).toBe('matched')
    expect(r.match('GET', '/axb/1').type).toBe('not-found')
  })
})
