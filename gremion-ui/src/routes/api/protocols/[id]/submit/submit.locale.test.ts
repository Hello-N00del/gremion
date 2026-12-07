// @vitest-environment node
//
// fu22-english-complete: the refusal of a decision that does not fit the meeting is two sentences, the
// resolution's own reason and the advice. They are joined with a space, in both languages, and speak one language.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  getProtocol: vi.fn(),
  setProtocolStatus: vi.fn(),
  listResolutions: vi.fn(),
  getQuorumContext: vi.fn(),
}))
vi.mock('$lib/server/governance/quorum', () => ({ getQuorumContext: h.getQuorumContext }))
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: h.getProtocol,
  setProtocolStatus: h.setProtocolStatus,
  listResolutions: h.listResolutions,
}))
vi.mock('$lib/auth', () => ({ hasRole: () => true, Role: { CouncilAdmin: 'council-admin' } }))

import { paraglideMiddleware } from '$lib/i18n/paraglide/server.js'
import { defineCustomServerStrategy } from '$lib/i18n/paraglide/runtime.js'
import { GREMION_STRATEGY, type Locale } from '$lib/i18n/locale'
import { POST } from './+server'

const localeOf = new WeakMap<Request, Locale>()
defineCustomServerStrategy(GREMION_STRATEGY, { getLocale: (request) => (request ? localeOf.get(request) : undefined) })

function post(locale: Locale): Promise<Response> {
  const probe = new Request('http://localhost/')
  localeOf.set(probe, locale)
  const event = {
    locals: { user: { id: 'u1', roles: ['council-admin'] } },
    params: { id: '123e4567-e89b-12d3-a456-426614174001' },
  } as unknown as Parameters<typeof POST>[0]
  return paraglideMiddleware(probe, () => POST(event))
}

describe('POST /api/protocols/[id]/submit: the attendance refusal', () => {
  beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.getProtocol.mockResolvedValue({ id: 'p1', committee_id: 'c1', title: 'VV', meeting_date: '2026-04-16', status: 'draft' })
    h.getQuorumContext.mockResolvedValue({ eligibleVotingCount: 3, presentVotingCount: 2, quorate: true })
    h.listResolutions.mockResolvedValue([
      { id: 'r2', sequence_nr: 2, text: 'x', adoption_mode: 'tally', required_majority: 'simple', votes_yes: 999, votes_no: 0, votes_abstain: 0, result: 'passed' },
    ])
  })

  it.each([
    ['de', /^Beschluss 2: .*\. Vor dem Einreichen die Anwesenheit korrigieren/],
    ['en', /^Resolution 2: .*\. Before submitting, correct the attendance/],
  ] as const)('%s: a space between the reason and the advice', async (locale, shape) => {
    const res = await post(locale)
    expect(res.status).toBe(422)
    const { error } = (await res.json()) as { error: string }
    expect(error).toMatch(shape)
    expect(error).not.toMatch(/[.!?][A-ZÄÖÜ]/)
    expect(h.setProtocolStatus).not.toHaveBeenCalled()
  })

  it('en: no German word in the English refusal', async () => {
    const { error } = (await (await post('en')).json()) as { error: string }
    expect(error).not.toMatch(/Beschluss|Anwesenheit|Stimm|Einreichen|übersteigen/)
  })
})
