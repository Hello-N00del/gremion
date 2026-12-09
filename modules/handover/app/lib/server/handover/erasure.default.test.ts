// @vitest-environment node
// The hook as it is wired by default (identity provider, tenant context, leaf client): a failure of the name lookup
// is a failure of the erasure, not "no name". Only a person who is gone from the identity provider has no name.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const TENANT = '0192f0c4-0000-7000-8000-0000000000a0'
const SUBJECT = '0192f0c4-3333-7000-8000-0000000000b1'

const getUser = vi.fn()
const erasePerson = vi.fn()

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => ({ getUser }) }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: TENANT }) }))
vi.mock('./backend/events-client', () => ({ eventsClient: { erasePerson } }))

const { handoverErasureHook } = await import('./erasure')
const ctx = { tenantId: TENANT, subjectId: SUBJECT, db: null }

beforeEach(() => {
  getUser.mockReset()
  erasePerson.mockReset()
  erasePerson.mockResolvedValue({ pseudonym: 'erased-0123456789abcdef', counts: { events: 1 } })
})

describe('handoverErasureHook, default wiring', () => {
  it('sends the full name the identity provider holds', async () => {
    getUser.mockResolvedValue({ firstName: 'Alice', lastName: 'Example' })
    await handoverErasureHook.erase(ctx)
    expect(erasePerson.mock.calls[0]![2]).toEqual(['Alice Example'])
  })

  it('a person who is gone from the identity provider has no name: the erasure still runs, by id', async () => {
    getUser.mockRejectedValue(new Error('User not found'))
    const result = await handoverErasureHook.erase(ctx)
    expect(result.status).toBe('erased')
    expect(erasePerson.mock.calls[0]![2]).toEqual([])
  })

  it('an identity provider that is down or refuses fails the erasure and nothing is erased: the texts naming the person would stay for good', async () => {
    for (const err of [new Error('Keycloak unreachable'), new TypeError('fetch failed'), new Error('Forbidden')]) {
      getUser.mockRejectedValue(err)
      await expect(handoverErasureHook.erase(ctx)).rejects.toBe(err)
    }
    expect(erasePerson).not.toHaveBeenCalled()
  })
})
