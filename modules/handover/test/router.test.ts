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
    const m = router.match('GET', '/api/v1/tracks/abc')
    expect(m.type).toBe('matched')
    if (m.type === 'matched') expect(m.params).toEqual({ id: 'abc' })
  })

  it('captures several segments and decodes them', () => {
    const m = router.match('POST', '/api/v1/events/e%201/signatories/s2/sign')
    expect(m.type).toBe('matched')
    if (m.type === 'matched') expect(m.params).toEqual({ id: 'e 1', sid: 's2' })
  })

  it('a :param captures exactly one segment', () => {
    expect(router.match('GET', '/api/v1/tracks/a/b').type).toBe('not-found')
    expect(router.match('GET', '/api/v1/tracks/').type).toBe('not-found')
  })

  it('answers method-not-allowed with the allowed methods, and not-found for an unknown path', () => {
    const m = router.match('DELETE', '/api/v1/tracks')
    expect(m.type).toBe('method-not-allowed')
    if (m.type === 'method-not-allowed') expect([...m.allowed].sort()).toEqual(['GET', 'POST'])
    expect(router.match('GET', '/nope').type).toBe('not-found')
  })

  it('treats regex metacharacters in a route path literally', () => {
    const r = createRouter([{ method: 'GET', path: '/a.b/:id', handler: noop }])
    expect(r.match('GET', '/a.b/1').type).toBe('matched')
    expect(r.match('GET', '/axb/1').type).toBe('not-found')
  })
})
