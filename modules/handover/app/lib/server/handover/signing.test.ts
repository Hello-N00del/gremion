// @vitest-environment node
// Signing a handover: only the designated signatory themself, with a FRESH step-up (LoA 2 within the platform
// window), and the last signature of the signing floor triggers the finish, once.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventsServiceError, type EventView } from './backend/events-client'
import { HandoverServiceError } from './backend/http'

const h = vi.hoisted(() => ({ env: {} as Record<string, string | undefined> }))
vi.mock('$env/dynamic/private', () => ({ env: h.env }))

import { createSigner } from './signing'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const NOW = Date.parse('2027-03-01T10:00:00.000Z')
const AUTH_FRESH = NOW / 1000 - 120
const view = (over: Partial<EventView> = {}): EventView =>
  ({
    id: EVENT,
    state: 'HANDOFF',
    outgoingUserId: 'alice',
    signatories: [
      { id: 's-alice', partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example', capacity: null, stepUpAt: null, signedAt: null },
      { id: 's-bob', partyKind: 'incoming', userId: 'bob', displayName: 'Bob Example', capacity: null, stepUpAt: null, signedAt: null },
    ],
    floor: { ok: false, missing: ['incoming'] },
    frozen: false,
    snapshotPending: false,
    ...over,
  }) as EventView

const user = (id: string, over: Record<string, unknown> = {}) => ({ id, roles: ['member'], loa: 2, authTime: AUTH_FRESH, ...over })

function setup(opts: { seen?: EventView | null; after?: EventView; finish?: () => Promise<EventView> } = {}) {
  const seen = opts.seen === undefined ? view() : opts.seen
  const sign = vi.fn(async () => ({ id: 's-alice' }))
  const get = vi.fn(async () => opts.after ?? view())
  const finish = vi.fn(opts.finish ?? (async () => view({ state: 'SIGNED' })))
  const authorize = vi.fn(async () => {
    if (!seen) throw new EventsServiceError(404, 'not_found')
    return { view: seen, relations: new Set(['signatory']), admin: false }
  })
  const signer = createSigner({ events: { sign, get } as never, access: { authorize } as never, finish, now: () => NOW })
  return { signer, sign, get, finish, authorize }
}

beforeEach(() => {
  h.env.STEPUP_FRESHNESS_SECONDS = undefined
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('signEvent: the step-up', () => {
  it('a step-up 301 seconds old is 401 STEP_UP_REQUIRED with the required level, and nothing is sent to the leaf', async () => {
    const { signer, sign } = setup()
    const err = await signer.signEvent(user('alice', { authTime: NOW / 1000 - 301 }), EVENT, 's-alice', 'Referentin').catch((e) => e)
    expect(err).toBeInstanceOf(EventsServiceError)
    expect({ status: err.status, code: err.code, details: err.details }).toEqual({ status: 401, code: 'STEP_UP_REQUIRED', details: { requiredLoa: 2 } })
    expect(sign).not.toHaveBeenCalled()
  })

  it('exactly 300 seconds old is still fresh', async () => {
    const { signer, sign } = setup()
    await signer.signEvent(user('alice', { authTime: NOW / 1000 - 300 }), EVENT, 's-alice', 'Referentin')
    expect(sign).toHaveBeenCalledTimes(1)
  })

  it('a password login (LoA 1) is 401 however fresh', async () => {
    const { signer, sign } = setup()
    await expect(signer.signEvent(user('alice', { loa: 1 }), EVENT, 's-alice', 'Referentin')).rejects.toMatchObject({ status: 401, code: 'STEP_UP_REQUIRED', details: { requiredLoa: 2 } })
    expect(sign).not.toHaveBeenCalled()
  })

  it('the freshness window is the platform one (STEPUP_FRESHNESS_SECONDS), as the erasure reads it', async () => {
    h.env.STEPUP_FRESHNESS_SECONDS = '60'
    const { signer, sign } = setup()
    await expect(signer.signEvent(user('alice', { authTime: NOW / 1000 - 120 }), EVENT, 's-alice', 'x')).rejects.toMatchObject({ status: 401 })
    h.env.STEPUP_FRESHNESS_SECONDS = '900'
    await signer.signEvent(user('alice', { authTime: NOW / 1000 - 600 }), EVENT, 's-alice', 'x')
    expect(sign).toHaveBeenCalledTimes(1)
    h.env.STEPUP_FRESHNESS_SECONDS = 'soon'
    await expect(signer.signEvent(user('alice', { authTime: NOW / 1000 - 400 }), EVENT, 's-alice', 'x')).rejects.toMatchObject({ status: 401 })
  })

  it('a fresh step-up reaches the leaf with the time of the authentication as stepUpAt, and the actor', async () => {
    const { signer, sign } = setup()
    await signer.signEvent(user('alice'), EVENT, 's-alice', 'Referentin Finanzen')
    expect(sign).toHaveBeenCalledWith('alice', EVENT, 's-alice', { stepUpAt: new Date(AUTH_FRESH * 1000).toISOString(), capacity: 'Referentin Finanzen' })
  })
})

describe('signEvent: who signs', () => {
  it('somebody else than the designated signatory is 403 forbidden, before the step-up is looked at', async () => {
    const { signer, sign } = setup()
    await expect(signer.signEvent(user('bob', { loa: 1 }), EVENT, 's-alice', 'x')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    expect(sign).not.toHaveBeenCalled()
  })

  it('an admin who is no party cannot sign for somebody', async () => {
    const { signer } = setup()
    await expect(signer.signEvent({ ...user('root'), roles: ['it-admin'] }, EVENT, 's-alice', 'x')).rejects.toMatchObject({ status: 403 })
  })

  it('an event the person cannot see is 404 not_found', async () => {
    const { signer } = setup({ seen: null })
    await expect(signer.signEvent(user('eve'), EVENT, 's-alice', 'x')).rejects.toMatchObject({ status: 404, code: 'not_found' })
  })

  it('a signatory id the event does not have is 404 not_found', async () => {
    const { signer } = setup()
    await expect(signer.signEvent(user('alice'), EVENT, 's-nobody', 'x')).rejects.toMatchObject({ status: 404, code: 'not_found' })
  })
})

describe('signEvent: the finish', () => {
  it('the first signature of the floor does not finish the event', async () => {
    const { signer, finish } = setup({ after: view({ floor: { ok: false, missing: ['incoming'] } }) })
    const result = await signer.signEvent(user('alice'), EVENT, 's-alice', 'Referentin')
    expect(finish).not.toHaveBeenCalled()
    expect(result.state).toBe('HANDOFF')
  })

  it('the last required signature finishes the event once, and the answer is the finished event', async () => {
    const { signer, finish } = setup({ after: view({ floor: { ok: true, missing: [] } }) })
    const result = await signer.signEvent(user('bob'), EVENT, 's-bob', 'Nachfolger')
    expect(finish).toHaveBeenCalledTimes(1)
    expect(finish).toHaveBeenCalledWith({ id: 'bob', roles: ['member'] }, EVENT)
    expect(result.state).toBe('SIGNED')
  })

  it('a finish that waits for the audit entry does not undo the signature: the answer shows the pending snapshot', async () => {
    const pending = view({ floor: { ok: true, missing: [] }, frozen: true, snapshotPending: true })
    const { signer, finish } = setup({ after: pending, finish: async () => Promise.reject(new EventsServiceError(502, 'audit_pending')) })
    const result = await signer.signEvent(user('bob'), EVENT, 's-bob', 'Nachfolger')
    expect(finish).toHaveBeenCalledTimes(1)
    expect(result.snapshotPending).toBe(true)
  })

  it('a refused freeze (gate or floor) after the signature does not turn the signature into an error either', async () => {
    const { signer } = setup({ after: view({ floor: { ok: true, missing: [] } }), finish: async () => Promise.reject(new HandoverServiceError(422, 'gate_open', { blocking: ['x'] })) })
    await expect(signer.signEvent(user('bob'), EVENT, 's-bob', 'Nachfolger')).resolves.toMatchObject({ state: 'HANDOFF' })
  })

  it('audit_mismatch is surfaced, never swallowed', async () => {
    const mismatch = new HandoverServiceError(409, 'audit_mismatch')
    const { signer } = setup({ after: view({ floor: { ok: true, missing: [] } }), finish: async () => Promise.reject(mismatch) })
    await expect(signer.signEvent(user('bob'), EVENT, 's-bob', 'Nachfolger')).rejects.toBe(mismatch)
  })

  it('a double click after the event is SIGNED does not finish it again', async () => {
    const { signer, finish } = setup({ after: view({ state: 'SIGNED', frozen: true, floor: { ok: true, missing: [] } }) })
    await signer.signEvent(user('bob'), EVENT, 's-bob', 'Nachfolger')
    expect(finish).not.toHaveBeenCalled()
  })
})
