import { describe, expect, it } from 'vitest'
import { ADMINISTRATION_BODY_KIND, RIGHTS, RIGHT_KEY_PATTERN, rightDef } from '../src/catalogue.ts'

// The 22 capability keys of the kernel catalogue as it stood before the rights package
// (services/kernel-api/src/authz/catalogue.ts, version 1.1.0). They must all survive.
const OLD_KERNEL_KEYS = [
  'idt.grant.manage', 'idt.grant.read', 'idt.body.read', 'idt.structure.manage', 'idt.membership.manage', 'idt.person.manage',
  'gov.nonpublic.read', 'gov.agenda_item.propose', 'gov.motion.propose', 'gov.vote.cast', 'gov.quorum.count',
  'gov.office.hold', 'gov.portfolio.hold', 'gov.protocol.take', 'gov.meeting.chair',
  'brd.card.own', 'brd.card.be_assigned', 'brd.board.administer',
  'cal.event.manage', 'fin.expense.approve', 'fin.ledger.read', 'newsletter.send',
]

describe('rights catalogue', () => {
  it('names the kind of the administration body, the one the customer-wide roles are held in', () => {
    expect(ADMINISTRATION_BODY_KIND).toBe('verwaltung')
  })

  it('holds a non-trivial catalogue', () => {
    expect(RIGHTS.length).toBeGreaterThanOrEqual(70)
  })

  it('every key matches the key pattern and keys are unique', () => {
    const seen = new Set<string>()
    for (const r of RIGHTS) {
      expect(r.key, r.key).toMatch(RIGHT_KEY_PATTERN)
      expect(seen.has(r.key), `duplicate ${r.key}`).toBe(false)
      seen.add(r.key)
    }
  })

  it('moduleKey is null iff the key starts with idt. or is a meeting right of the governance core', () => {
    const core = new Set([
      'gov.nonpublic.read', 'gov.agenda_item.propose', 'gov.motion.propose', 'gov.protocol.take', 'gov.meeting.chair',
      'gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold',
    ])
    for (const r of RIGHTS) expect(r.moduleKey === null, r.key).toBe(r.key.startsWith('idt.') || core.has(r.key))
  })

  it('labels are non-empty in both languages', () => {
    for (const r of RIGHTS) {
      expect(r.labelDe.trim().length, r.key).toBeGreaterThan(0)
      expect(r.labelEn.trim().length, r.key).toBeGreaterThan(0)
    }
  })

  it('newsletter.send keeps its module, level and flags', () => {
    expect(RIGHTS.find((r) => r.key === 'newsletter.send')).toMatchObject({ moduleKey: 'publishing', level: 'u', privileged: false, statuteBound: false })
  })

  it('exactly the four gov.* facts are statute-bound', () => {
    const bound = RIGHTS.filter((r) => r.statuteBound).map((r) => r.key).sort()
    expect(bound).toEqual(['gov.office.hold', 'gov.portfolio.hold', 'gov.quorum.count', 'gov.vote.cast'])
  })

  it('keeps all 22 keys of the old kernel catalogue', () => {
    expect(OLD_KERNEL_KEYS).toHaveLength(22)
    for (const k of OLD_KERNEL_KEYS) expect(rightDef(k), k).toBeDefined()
  })

  it('fin.*, idt.retained.read and files.retained.read are level a and customer-only bundles', () => {
    const keys = RIGHTS.filter((r) => r.key.startsWith('fin.') || r.key === 'idt.retained.read' || r.key === 'files.retained.read')
    expect(keys.map((r) => r.key).sort()).toEqual([
      'files.retained.read', 'fin.budget.approve', 'fin.budget.edit', 'fin.config.manage', 'fin.expense.approve', 'fin.ledger.read', 'idt.retained.read',
    ])
    for (const r of keys) {
      expect(r.level, r.key).toBe('a')
      expect(r.customerOnlyBundle, r.key).toBe(true)
    }
    for (const r of RIGHTS.filter((x) => !keys.includes(x))) expect(r.customerOnlyBundle, r.key).toBe(false)
  })

  it('the floor rights are level a', () => {
    for (const k of ['idt.public.read', 'cal.event.view']) expect(rightDef(k)?.level).toBe('a')
  })

  it('privileged rights are the five old ones plus idt.role.manage and idt.erasure.manage', () => {
    expect(RIGHTS.filter((r) => r.privileged).map((r) => r.key).sort()).toEqual([
      'fin.expense.approve', 'idt.erasure.manage', 'idt.grant.manage', 'idt.membership.manage', 'idt.person.manage', 'idt.role.manage', 'idt.structure.manage',
    ])
  })
})
