// @vitest-environment node
//
// Every text /api/setup/test-smtp answers with follows the language of the request: the two refusal
// errors, their two hints, the invalid-input answer and the per-user rate-limit answer. What is refused,
// the status codes and the field names are pinned by server.test.ts and stay as they are.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  lookupError: null as Error | null,
}))

vi.mock('nodemailer', () => {
  const createTransport = () => ({ sendMail: async () => ({ messageId: 'ok' }) })
  return { default: { createTransport }, createTransport }
})
vi.mock('node:dns/promises', () => {
  const lookup = async () => {
    if (h.lookupError) throw h.lookupError
    return [{ address: '2001:db8::25', family: 6 }]
  }
  return { default: { lookup }, lookup }
})
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({ smtp: { host: '' } }) }))
vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => 'default',
  getTenant: () => ({ id: 'default', primaryHost: undefined, services: {} }),
}))
vi.mock('$lib/server/tenant/secrets', () => ({ resolveSecret: () => 'unused' }))

import { POST } from './+server'
import { __resetRateLimits } from '$lib/server/rate-limit'
import { inLocale } from '$lib/i18n/in-locale.testkit'
import { Role } from '$lib/auth'

type Locale = 'de' | 'en'
const USER = { id: 'it-admin-1', roles: [Role.ITAdmin], email: 'admin@example.org' }
const BODY = { host: 'smtp.example.com', port: 587, user: 'smtp-user', password: 'secret', from_address: 'noreply@example.org' }
const GERMAN = /[äöüÄÖÜß]|\b(nicht|nur|oder|und|für|Namen|setzen|prüfen|ungültig|Eingabe)\b/i

async function answer(locale: Locale, over: Record<string, unknown> = {}, ip = '2001:db8::9') {
  const request = new Request('http://localhost/api/setup/test-smtp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...BODY, ...over }),
  })
  const event = { request, locals: { auth: async () => ({ user: USER }) }, getClientAddress: () => ip }
  const res = await inLocale(locale, async () => await POST(event as never))
  return { status: res.status, headers: res.headers, body: (await res.json()) as { success: boolean; error: string; hint?: string } }
}

beforeEach(() => {
  __resetRateLimits()
  h.lookupError = null
})

/** The parts of the refusal hint that are the same in every language. */
const REFUSAL_TOKENS = ['SMTP_TEST_ALLOW_PRIVATE=1', '.env', 'gremion-ui', 'docker compose up -d --force-recreate', 'docker compose restart', '10/8', '172.16/12', '192.168/16', 'fc00::/7', '100.64/10', 'CGNAT']

describe('POST /api/setup/test-smtp — a refused address', () => {
  it('de: the error and the hint are German', async () => {
    const { status, body } = await answer('de', { host: 'fd00::1' })
    expect(status).toBe(400)
    expect(body.error).toBe('SMTP-Host ist keine erlaubte externe Adresse')
    expect(body.hint).toContain('Nur öffentlich erreichbare SMTP-Server')
    for (const token of REFUSAL_TOKENS) expect(body.hint).toContain(token)
  })

  it('en: the error and the hint are English and keep the rule', async () => {
    const de = await answer('de', { host: 'fd00::1' })
    const { status, body } = await answer('en', { host: 'fd00::1' })
    expect(status).toBe(400)
    expect(body.error).not.toBe(de.body.error)
    expect(body.error).not.toMatch(GERMAN)
    expect(body.hint).toBeTruthy()
    expect(body.hint).not.toMatch(GERMAN)
    for (const token of REFUSAL_TOKENS) expect(body.hint).toContain(token)
  })
})

describe('POST /api/setup/test-smtp — a name that does not resolve', () => {
  beforeEach(() => {
    h.lookupError = new Error('getaddrinfo ENOTFOUND')
  })

  it('de: the error and the hint are German and name the timeout', async () => {
    const { status, body } = await answer('de')
    expect(status).toBe(400)
    expect(body.error).toBe('SMTP-Host konnte nicht aufgelöst werden')
    expect(body.hint).toContain('per DNS aufgelöst')
    expect(body.hint).toContain('5 s')
  })

  it('en: the error and the hint are English and name the timeout', async () => {
    const de = await answer('de')
    const { status, body } = await answer('en')
    expect(status).toBe(400)
    expect(body.error).not.toBe(de.body.error)
    expect(body.error).not.toMatch(GERMAN)
    expect(body.hint).toMatch(/DNS/)
    expect(body.hint).not.toMatch(GERMAN)
    expect(body.hint).toMatch(/\b5\s?(s\b|seconds)/)
  })
})

describe('POST /api/setup/test-smtp — the answers the handler writes itself', () => {
  it('invalid input is answered in the language of the request', async () => {
    const de = await answer('de', { from_address: 'no-address' })
    const en = await answer('en', { from_address: 'no-address' })
    expect([de.status, en.status]).toEqual([400, 400])
    expect(en.body.error).toBeTruthy()
    expect(en.body.error).not.toMatch(GERMAN)
    expect(de.body.error).not.toBe(en.body.error)
    expect(de.body.error).not.toMatch(/invalid|expected|required/i)
  })

  it('the per-user rate limit is answered in the language of the request', async () => {
    // A new client address each time: only the per-user budget (5 an hour) runs out.
    for (let i = 1; i <= 5; i++) expect((await answer('de', {}, `2001:db8::1:${i}`)).status).toBe(200)
    const de = await answer('de', {}, '2001:db8::1:6')
    const en = await answer('en', {}, '2001:db8::1:7')
    for (const res of [de, en]) {
      expect(res.status).toBe(429)
      expect(res.headers.get('Retry-After')).toBe('60')
      expect(res.body.success).toBe(false)
    }
    expect(en.body.error).toBeTruthy()
    expect(en.body.error).not.toMatch(GERMAN)
    expect(de.body.error).not.toBe(en.body.error)
    expect(de.body.error).not.toMatch(/rate limit exceeded/i)
  })
})
