// The answers of the rights routes (user management, U17): one shape, stable codes, texts from the catalogue, nothing of what the kernel said.
import { describe, expect, it, vi } from 'vitest'
import de from '$lib/i18n/messages/de.json'
import en from '$lib/i18n/messages/en.json'
import { KernelWriteError } from '$lib/server/roster/kernel-writes'
import { RosterPortError } from '$lib/server/roster/write-fence'
import { auditValue, audit, auditSeam } from './audit'
import { failedWrite, failure, success, textOf } from './errors'

const body = async (r: Response) => (await r.json()) as Record<string, unknown>

describe('failedWrite', () => {
  it('a kernel refusal keeps its status and names the problem 1:1; the text is the catalogue text of the code', async () => {
    const f = failedWrite(new KernelWriteError('self_grant', 403, { problem: 'self-grant' }))!
    expect(f.response.status).toBe(403)
    expect(await body(f.response)).toEqual({ success: false, code: 'self_grant', error: textOf('self_grant'), problem: 'self_grant' })
    expect([f.code, f.outcomeUnknown, f.stepUp]).toEqual(['self_grant', false, false])
  })
  it('the step-up is 401 with exactly { error, requiredLoa } and is no refusal', async () => {
    const f = failedWrite(new KernelWriteError('STEP_UP_REQUIRED', 401, { problem: 'insufficient-user-authentication' }))!
    expect(f.response.status).toBe(401)
    expect(await body(f.response)).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    expect(f.stepUp).toBe(true)
  })
  it('a failure to get an answer is outcomeUnknown with 502 and no problem name', async () => {
    const f = failedWrite(new KernelWriteError('kernel_timeout', 502, { outcomeUnknown: true }))!
    expect(f.response.status).toBe(502)
    const answer = await body(f.response)
    expect(answer).toMatchObject({ success: false, code: 'outcome_unknown', outcomeUnknown: true })
    expect(answer).not.toHaveProperty('problem')
    // an ambiguous 5xx WITH a problem body is unknown too
    const g = failedWrite(new KernelWriteError('kernel_internal', 500, { problem: 'internal', outcomeUnknown: true }))!
    expect(g.response.status).toBe(502)
    expect(g.outcomeUnknown).toBe(true)
  })
  it('the fence and the port are answered with their own code and status; a cutover that runs is retryable', async () => {
    const f = failedWrite(new RosterPortError('cutover_running'))!
    expect(f.response.status).toBe(503)
    expect(await body(f.response)).toMatchObject({ code: 'cutover_running', retryable: true })
    const g = failedWrite(new RosterPortError('roster_not_cut_over'))!
    expect(g.response.status).toBe(409)
  })
  it('anything else is not ours: null, so it is rethrown and never turns into a success', () => {
    expect(failedWrite(new Error('boom'))).toBeNull()
    expect(failedWrite('x')).toBeNull()
  })
  it('an unknown code answers the generic failure text but keeps the name of the kernel problem', async () => {
    const f = failedWrite(new KernelWriteError('kernel_problem', 418, { problem: 'teapot' }))!
    expect(await body(f.response)).toMatchObject({ code: 'failed', problem: 'kernel_problem' })
  })
})

describe('success and failure', () => {
  it('a success carries its data and, when there are any, warnings with a code and a text', async () => {
    expect(await body(success({ a: 1 }))).toEqual({ success: true, data: { a: 1 } })
    const w = await body(success(1, [{ code: 'projection_failed', detail: 'keycloak_failed' }], 201))
    expect(w.warnings).toEqual([{ code: 'projection_failed', error: textOf('projection_failed'), detail: 'keycloak_failed' }])
  })
  it('every code of this layer has a text in both languages, du-form German, and no kernel text path', async () => {
    const codes = Object.keys(de).filter((k) => k.startsWith('api.rights.')).map((k) => k.slice('api.rights.'.length))
    expect(codes.length).toBeGreaterThan(30)
    for (const c of codes) {
      expect(typeof (de as Record<string, string>)[`api.rights.${c}`]).toBe('string')
      expect(typeof (en as Record<string, string>)[`api.rights.${c}`]).toBe('string')
      // the text of the code itself: a code without an entry of its own in errors.ts answers the generic failure text and fails here
      const own = [(de as Record<string, string>)[`api.rights.${c}`], (en as Record<string, string>)[`api.rights.${c}`]]
      expect(own, c).toContain((await body(failure(c, 400))).error)
    }
    for (const c of codes) expect((de as Record<string, string>)[`api.rights.${c}`], c).not.toMatch(/\bSie\b|\bIhre?\b|\bIhnen\b/)
  })
})

describe('the audit value', () => {
  const S = '0195a000-0000-7000-8000-0000000000c1'
  it('is `<scope>:<ids>:<result>` and never carries an address or free text', () => {
    expect(auditValue({ scopeId: S, parts: ['g1', 'idt.members.view'], result: 'ok' })).toBe(`${S}:g1:idt.members.view:ok`)
    const v = auditValue({ scopeId: S, parts: ['anna@example.org', 'Anna Example'], result: 'ok' })
    expect(v).not.toContain('@')
    expect(v).not.toContain('Anna')
  })
  it('a write that fails is logged by code and ids and answers false (the route adds a warning, the act is not undone)', async () => {
    const saved = auditSeam.write
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      auditSeam.write = async () => {
        throw new Error('db down')
      }
      expect(await audit({ actor: 'u', field: 'role.create', scopeId: S, parts: ['r1'], result: 'ok' })).toBe(false)
      expect(spy.mock.calls.join(' ')).toContain('audit_failed')
      expect(spy.mock.calls.join(' ')).toContain(`${S}:r1:ok`)
    } finally {
      auditSeam.write = saved
      spy.mockRestore()
    }
  })
})
