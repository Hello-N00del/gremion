// @vitest-environment node
// The handover module's erasure hook: it asks the leaf to erase the person (its records are redacted in place,
// the commitments stay) and reports what the leaf did. A leaf that fails is `failed` for the erasure orchestrator,
// never `erased`; a leaf whose database is blocked (the module is off) is `deferred`, and replayed at re-enable.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runErasure, type ErasureDeps } from '$lib/server/erasure/orchestrator'
import { HandoverServiceError } from './backend/http'
import { createErasureHook, fullNameOf } from './erasure'

const TENANT = '0192f0c4-0000-7000-8000-0000000000a0'
const SUBJECT = '0192f0c4-3333-7000-8000-0000000000b1'
const COUNTS = { events: 1, signatories: 2, gaps: 0, steps: 0, questions: 0, contributions: 1, tracks: 0, sections: 0, snapshotValuesRedacted: 5, redactionActors: 0 }

function hookWith(over: { erasePerson?: ReturnType<typeof vi.fn>; name?: string; requestTenant?: string } = {}) {
  const erasePerson = over.erasePerson ?? vi.fn(async () => ({ pseudonym: 'erased-0123456789abcdef', counts: COUNTS }))
  const hook = createErasureHook({
    events: { erasePerson } as never,
    nameOf: async () => over.name ?? '',
    requestTenantId: () => over.requestTenant ?? TENANT,
  })
  return { hook, erasePerson }
}

const ctx = { tenantId: TENANT, subjectId: SUBJECT, db: null }

describe('handoverErasureHook', () => {
  it('is the hook of the module handover and needs no kernel connection (the leaf holds its own database)', () => {
    const { hook } = hookWith()
    expect(hook.moduleId).toBe('handover')
    expect(hook.requiresConnection).toBe(false)
  })

  it('calls the leaf erase route with the user id, and reports the counts of the leaf as erased', async () => {
    const { hook, erasePerson } = hookWith()
    const result = await hook.erase(ctx)
    expect(erasePerson).toHaveBeenCalledTimes(1)
    expect(erasePerson.mock.calls[0]![1]).toBe(SUBJECT)
    expect(result).toEqual({ status: 'erased', counts: COUNTS })
  })

  it('sends the name the kernel still holds for the person, so a text that names them goes too', async () => {
    const { hook, erasePerson } = hookWith({ name: 'Alice Example' })
    await hook.erase(ctx)
    expect(erasePerson.mock.calls[0]![2]).toEqual(['Alice Example'])
  })

  it('sends no name when the kernel does not have one (the id comes back as the name)', async () => {
    const { hook, erasePerson } = hookWith({ name: SUBJECT })
    await hook.erase(ctx)
    expect(erasePerson.mock.calls[0]![2]).toEqual([])
    const blank = hookWith({ name: '  ' })
    await blank.hook.erase(ctx)
    expect(blank.erasePerson.mock.calls[0]![2]).toEqual([])
  })

  it('sends no single word as a name: a user name or one given name would redact every text of that word across the tenant, for good', async () => {
    for (const name of ['alice', 'alice.example', 'Alice']) {
      const { hook, erasePerson } = hookWith({ name })
      await hook.erase(ctx)
      expect(erasePerson.mock.calls[0]![2], name).toEqual([])
    }
  })

  it('fullNameOf is first and last name of the identity provider, nothing else: never the user name', () => {
    expect(fullNameOf({ firstName: 'Alice', lastName: 'Example' })).toBe('Alice Example')
    expect(fullNameOf({ firstName: ' Alice ', lastName: ' Example ' })).toBe('Alice Example')
    expect(fullNameOf({ firstName: 'Alice', lastName: '' })).toBe('')
    expect(fullNameOf({ firstName: undefined, lastName: 'Example' })).toBe('')
    expect(fullNameOf({ username: 'alice', firstName: '', lastName: '' } as never)).toBe('')
  })

  it('does nothing for another tenant than the one of the request: the erasure would run in the wrong customer database', async () => {
    const { hook, erasePerson } = hookWith({ requestTenant: '0192f0c4-0000-7000-8000-0000000000a1' })
    await expect(hook.erase(ctx)).rejects.toThrow(/tenant/)
    expect(erasePerson).not.toHaveBeenCalled()
  })

  it('a leaf failure is thrown, not swallowed', async () => {
    const boom = new HandoverServiceError(500, 'internal error')
    const { hook } = hookWith({ erasePerson: vi.fn().mockRejectedValue(boom) })
    await expect(hook.erase(ctx)).rejects.toBe(boom)
    const down = hookWith({ erasePerson: vi.fn().mockRejectedValue(new TypeError('fetch failed')) })
    await expect(down.hook.erase(ctx)).rejects.toThrow('fetch failed')
  })

  it('a blocked leaf database (the module is switched off) is deferred: owed, replayed at re-enable', async () => {
    const { hook } = hookWith({ erasePerson: vi.fn().mockRejectedValue(new HandoverServiceError(404, 'tenant_not_provisioned')) })
    const result = await hook.erase(ctx)
    expect(result.status).toBe('deferred')
  })

  it('a 404 of another kind is not read as a blocked database', async () => {
    const { hook } = hookWith({ erasePerson: vi.fn().mockRejectedValue(new HandoverServiceError(404, 'person_not_found')) })
    await expect(hook.erase(ctx)).rejects.toThrow('person_not_found')
  })
})

describe('as the erasure orchestrator sees it', () => {
  function deps(hook: ReturnType<typeof hookWith>['hook']): ErasureDeps {
    return {
      enabledModuleIds: () => ['handover'],
      hookFor: () => hook as never,
      connectionFor: () => null,
      resolveSubject: async () => ({ id: SUBJECT, username: 'alice', email: 'alice@example.org' }),
      store: { begin: async () => 'r1', record: async () => undefined, finish: async () => undefined, sweepStale: async () => 0 },
      now: () => new Date('2027-03-01T10:00:00.000Z'),
    }
  }
  const input = { tenantId: TENANT, subjectId: SUBJECT, requestedBy: 'admin-1' }
  // the report keeps a keyed pseudonym of the subject, never the id (orchestrator.subjectRef)
  beforeAll(() => {
    vi.stubEnv('AUTH_SECRET', 'test-secret-for-the-subject-reference')
  })
  afterAll(() => {
    vi.unstubAllEnvs()
  })

  it('a leaf failure is reported as failed and the erasure as incomplete', async () => {
    const { hook } = hookWith({ erasePerson: vi.fn().mockRejectedValue(new HandoverServiceError(500, 'internal error')) })
    const report = await runErasure(input, deps(hook))
    expect(report.modules.map((m) => [m.moduleId, m.status])).toEqual([['handover', 'failed']])
    expect(report.status).toBe('incomplete')
  })

  it('a success is reported as erased with the counts of the leaf', async () => {
    const { hook } = hookWith()
    const report = await runErasure(input, deps(hook))
    expect(report.modules[0]).toMatchObject({ moduleId: 'handover', status: 'erased', counts: COUNTS })
    expect(report.status).toBe('complete')
  })
})
