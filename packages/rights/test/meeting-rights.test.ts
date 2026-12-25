// Meeting rights belong to the governance core: they are decided whether or not the votes module is enabled.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CORE_GOVERNANCE_OWNER_ID, RIGHTS, evaluate, vendorRoleFacts, type Facts, type RightKey } from '../src/index.ts'
import { vendorRoleSeedSql } from '../src/testing/seed-sql.ts'

const VOTES: readonly string[] = ['gov.poll.create', 'gov.poll.manage', 'gov.poll.use', 'gov.votes.view']
const CORE: readonly string[] = [
  'gov.agenda_item.propose', 'gov.meeting.chair', 'gov.motion.propose', 'gov.nonpublic.read', 'gov.office.hold',
  'gov.portfolio.hold', 'gov.protocol.take', 'gov.quorum.count', 'gov.vote.cast',
]
const OWNER_ID = 'db14827c-da8c-c48c-d80e-caa8fb89f3c7'

const UNIT = '00000000-0000-7000-8000-00000000000a'
const BODY = '00000000-0000-7000-8000-0000000000b1'
const facts = (over: Partial<Facts> = {}): Facts => ({
  grants: [],
  unitBody: new Map([[UNIT, BODY]]),
  verwaltungBodyId: null,
  roles: vendorRoleFacts(),
  now: new Date('2026-12-14T10:00:00Z'),
  disabledModules: new Set(['votes']),
  votingUnits: new Set(),
  officeUnits: new Set(),
  accountActive: true,
  ...over,
})
const granted = (capabilityKey: string) =>
  ({ kind: 'capability' as const, capabilityKey, bodyId: BODY, resourceId: UNIT, validFrom: new Date('2026-01-01T00:00:00Z'), validUntil: null, state: 'active' })

describe('meeting rights of the governance core', () => {
  it('of the gov.* rights only the votes and poll rights belong to the votes module, the other nine to no module', () => {
    const gov = RIGHTS.filter((r) => r.key.startsWith('gov.'))
    expect(gov.filter((r) => r.moduleKey === 'votes').map((r) => r.key).sort()).toEqual(VOTES)
    expect(gov.filter((r) => r.moduleKey === null).map((r) => r.key).sort()).toEqual(CORE)
  })

  it('the core owner id is fixed and is the md5 form of gremion-module:governance', () => {
    expect(CORE_GOVERNANCE_OWNER_ID).toBe(OWNER_ID)
    const h = createHash('md5').update('gremion-module:governance').digest('hex')
    expect(CORE_GOVERNANCE_OWNER_ID).toBe(`${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`)
  })

  it('the seed SQL writes the core owner id for gov.meeting.chair', () => {
    const row = vendorRoleSeedSql().split('\n').find((l) => l.includes("('gov.meeting.chair', (SELECT idt.current_customer_id())"))
    expect(row).toContain(`(SELECT idt.current_customer_id()), '${OWNER_ID}'`)
  })

  it('a granted meeting right is allowed with votes disabled; a granted poll right is not', () => {
    for (const key of ['gov.nonpublic.read', 'gov.agenda_item.propose', 'gov.motion.propose', 'gov.protocol.take', 'gov.meeting.chair'] as RightKey[]) {
      expect(evaluate(facts(), key, { unit: UNIT }), `${key} without a grant`).toBe(false)
      expect(evaluate(facts({ grants: [granted(key)] }), key, { unit: UNIT }), key).toBe(true)
    }
    const poll = facts({ grants: [granted('gov.poll.create')] })
    expect(evaluate(poll, 'gov.poll.create', { unit: UNIT })).toBe(false)
    expect(evaluate({ ...poll, disabledModules: new Set() }, 'gov.poll.create', { unit: UNIT })).toBe(true)
  })

  it('the roster facts answer the vote, the quorum, the office and the portfolio with votes disabled', () => {
    const roster = facts({ votingUnits: new Set([UNIT]), officeUnits: new Set([UNIT]) })
    for (const key of ['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold'] as RightKey[]) {
      expect(evaluate(facts(), key, { unit: UNIT }), `${key} without the fact`).toBe(false)
      expect(evaluate(roster, key, { unit: UNIT }), key).toBe(true)
    }
  })
})
