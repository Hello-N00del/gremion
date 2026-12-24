import { describe, expect, it } from 'vitest'
import { RIGHTS, rightDef } from '../src/catalogue.ts'
import { BUNDLES, CATALOGUE_VERSION, FINANCE_RIGHTS, VENDOR_ROLES, bundleForMembership } from '../src/bundles.ts'
import { vendorRoleSeedSql } from '../src/testing/seed-sql.ts'

const STATUTE = RIGHTS.filter((r) => r.statuteBound).map((r) => r.key)
const NON_STATUTE = RIGHTS.filter((r) => !r.statuteBound).map((r) => r.key).sort()

describe('built-in bundles', () => {
  it('pins the catalogue version', () => {
    expect(CATALOGUE_VERSION).toBe('1.2.0')
  })

  it('no bundle and no vendor role contains a statute-bound key', () => {
    expect(STATUTE).toHaveLength(4)
    for (const [name, keys] of Object.entries(BUNDLES)) for (const k of STATUTE) expect(keys, `${name} holds ${k}`).not.toContain(k)
    for (const role of VENDOR_ROLES) for (const k of STATUTE) expect(role.capabilities, `${role.key} holds ${k}`).not.toContain(k)
  })

  it('every bundle key is a catalogue key and bundles hold no duplicates', () => {
    for (const [name, keys] of Object.entries(BUNDLES)) {
      expect(new Set(keys).size, name).toBe(keys.length)
      for (const k of keys) expect(rightDef(k), `${name}: ${k}`).toBeDefined()
    }
  })

  it('council_admin manages but does not operate', () => {
    const c = BUNDLES.council_admin
    for (const k of ['idt.protocol.write', 'files.use', 'newsletter.manage', 'newsletter.send', 'fin.expense.approve']) expect(c).not.toContain(k)
    expect(c).toContain('idt.membership.manage')
    expect(c).toContain('idt.module.switch')
    expect([...c].sort()).toEqual([
      'brd.board.administer', 'cal.event.manage', 'cal.settings.manage', 'idt.audit.read', 'idt.body.read', 'idt.grant.manage', 'idt.grant.read',
      'idt.groups.manage', 'idt.invite.send', 'idt.members.view', 'idt.membership.manage', 'idt.module.switch', 'idt.person.manage',
      'idt.portal.manage', 'idt.role.manage', 'idt.structure.manage', 'messages.rooms.manage',
    ])
  })

  // The operator's rule for the switch-over: it-admin keeps exactly today's reach. The finance rights and the Instagram
  // publish right answer no holder of the realm role today (their old gates are group lists the realm role never fills; the
  // finance configuration gate, which the flat group it-admin passes, is a listed pending decision in the equivalence test), so
  // the bundle withholds them until the finance flip (F3) completes them from the finance manifest, or the operator approves them by name.
  const WITHHELD = [...FINANCE_RIGHTS, 'content.publish.instagram'].sort()

  it('it_admin holds every non-statute right except the withheld ones', () => {
    expect([...BUNDLES.it_admin].sort()).toEqual(NON_STATUTE.filter((k) => !WITHHELD.includes(k)))
    for (const k of WITHHELD) expect(BUNDLES.it_admin, k).not.toContain(k)
  })

  it('body_admin is the pinned committee admin list', () => {
    expect([...BUNDLES.body_admin].sort()).toEqual([
      'brd.board.administer', 'idt.audit.read', 'idt.body.read', 'idt.grant.manage', 'idt.grant.read', 'idt.invite.send',
      'idt.members.view', 'idt.membership.manage', 'idt.role.manage', 'idt.structure.manage',
    ])
  })

  it('helper is the pinned list', () => {
    expect([...BUNDLES.helper].sort()).toEqual([
      'brd.board.use', 'brd.card.be_assigned', 'brd.card.own', 'cal.event.view', 'gov.agenda_item.propose', 'gov.motion.propose',
      'gov.nonpublic.read', 'idt.public.read',
    ])
  })

  it('member holds the helper rights plus the member-level a rights, and nothing management', () => {
    for (const k of BUNDLES.helper) expect(BUNDLES.member).toContain(k)
    for (const k of ['idt.members.view', 'idt.protocol.challenge', 'idt.profile.edit', 'cal.event.create', 'cal.automation.minutes', 'gov.votes.view',
      'gov.poll.use', 'elections.view', 'content.view', 'files.use', 'messages.use', 'handover.use', 'vault.use']) expect(BUNDLES.member).toContain(k)
    for (const k of ['idt.membership.manage', 'idt.protocol.write', 'newsletter.manage', 'fin.ledger.read', 'idt.retained.read']) expect(BUNDLES.member).not.toContain(k)
  })

  it('helpers lose member rights', () => {
    for (const k of ['files.use', 'idt.members.view', 'vault.use']) expect(BUNDLES.helper).not.toContain(k)
  })

  it('vorstand, finance and auditor hold the retained-reader rights; the others do not', () => {
    for (const b of ['vorstand', 'finance', 'auditor', 'it_admin'] as const) {
      expect(BUNDLES[b], b).toContain('idt.retained.read')
      expect(BUNDLES[b], b).toContain('files.retained.read')
    }
    for (const b of ['member', 'helper', 'council_admin', 'body_admin', 'chair', 'marketing'] as const) {
      expect(BUNDLES[b], b).not.toContain('idt.retained.read')
      expect(BUNDLES[b], b).not.toContain('files.retained.read')
    }
  })

  it('FINANCE_RIGHTS is every fin.* right of the catalogue', () => {
    expect([...FINANCE_RIGHTS].sort()).toEqual(RIGHTS.filter((x) => x.key.startsWith('fin.')).map((x) => x.key).sort())
  })

  it('no vendor bundle holds a fin.* right until the finance flip; finance holds member plus the retained readers and no newsletter right', () => {
    for (const [name, keys] of Object.entries(BUNDLES)) for (const k of FINANCE_RIGHTS) expect(keys, `${name}: ${k}`).not.toContain(k)
    for (const k of ['idt.retained.read', 'files.retained.read', 'files.use', 'idt.members.view']) expect(BUNDLES.finance).toContain(k)
    expect(BUNDLES.finance).not.toContain('newsletter.send')
    expect(BUNDLES.finance).not.toContain('newsletter.manage')
  })

  it('auditor reads: floor, grants, retained (the ledger right waits for the finance flip)', () => {
    expect([...BUNDLES.auditor].sort()).toEqual(['cal.event.view', 'files.retained.read', 'idt.grant.read', 'idt.public.read', 'idt.retained.read'])
  })

  it('the customer-scoped finance and vorstand bundles carry no unit-level right: a unit right comes from the own membership grant', () => {
    for (const b of ['finance', 'vorstand'] as const) for (const k of BUNDLES[b]) expect(rightDef(k)?.level, `${b}: ${k}`).toBe('a')
  })

  it('protocol_taker and marketing carry their operating rights', () => {
    expect(BUNDLES.protocol_taker).toEqual(expect.arrayContaining(['gov.protocol.take', 'gov.nonpublic.read', 'idt.protocol.write', 'idt.protocol.publish']))
    expect(BUNDLES.marketing).toEqual(expect.arrayContaining(['newsletter.manage', 'newsletter.send']))
  })

  it('the kernel roles keep their keys; vorstand is new and customer-scoped; floor is not a role', () => {
    const keys = VENDOR_ROLES.map((r) => r.key).sort()
    expect(keys).toEqual(['auditor', 'body_admin', 'chair', 'council_admin', 'finance', 'helper', 'initiative_lead', 'initiative_member', 'it_admin', 'marketing', 'member', 'protocol_taker', 'vorstand'])
    expect(VENDOR_ROLES.find((r) => r.key === 'vorstand')?.scopeLevel).toBe('customer')
    for (const k of ['council_admin', 'it_admin', 'finance', 'auditor', 'vorstand']) expect(VENDOR_ROLES.find((r) => r.key === k)?.scopeLevel, k).toBe('customer')
    expect(VENDOR_ROLES.every((r) => r.labelDe.length > 0 && r.labelEn.length > 0)).toBe(true)
  })

  it('body-scoped vendor roles never carry a customer-only right', () => {
    const only = new Set(RIGHTS.filter((r) => r.customerOnlyBundle).map((r) => r.key))
    for (const r of VENDOR_ROLES.filter((x) => x.scopeLevel === 'body')) for (const k of r.capabilities) expect(only.has(k), `${r.key}: ${k}`).toBe(false)
  })

  it('maps participation to a bundle: the ordinary member of any unit kind keeps member rights by default', () => {
    expect(bundleForMembership('elected_member', 'committee')).toBe('member')
    expect(bundleForMembership('employee', 'council')).toBe('member')
    expect(bundleForMembership('initiative_member', 'committee')).toBe('member')
    expect(bundleForMembership('initiative_member', 'council')).toBe('member')
    expect(bundleForMembership('initiative_member', 'group')).toBe('member')
    expect(bundleForMembership('initiative_member', 'group', null)).toBe('member')
    expect(bundleForMembership('initiative_member', 'group', undefined)).toBe('member')
    expect(bundleForMembership('non_voting_helper', 'committee')).toBe('helper')
    expect(bundleForMembership('non_voting_helper', 'group')).toBe('helper')
  })

  // A14: what an ordinary member of a group may do is a setting of that group (a unit role key), never of the person.
  it('a group may select another bundle for its ordinary members: the three built-ins and its own customer-defined role', () => {
    expect(bundleForMembership('initiative_member', 'group', 'member')).toBe('member')
    expect(bundleForMembership('initiative_member', 'group', 'helper')).toBe('helper')
    expect(bundleForMembership('initiative_member', 'group', 'initiative_member')).toBe('initiative_member')
    expect(bundleForMembership('initiative_member', 'group', 'cr_0123456789ab')).toBe('cr_0123456789ab')
  })

  it('the unit role key applies to the participation kind initiative_member in a group unit only', () => {
    for (const kind of ['committee', 'council'] as const) expect(bundleForMembership('initiative_member', kind, 'helper')).toBe('member')
    expect(bundleForMembership('elected_member', 'group', 'helper')).toBe('member')
    expect(bundleForMembership('employee', 'group', 'initiative_member')).toBe('member')
    expect(bundleForMembership('non_voting_helper', 'group', 'cr_0123456789ab')).toBe('helper')
  })

  it('an invalid unit role key is refused, an admin or office bundle never reachable through it', () => {
    for (const key of ['it_admin', 'council_admin', 'body_admin', 'finance', 'auditor', 'vorstand', 'chair', 'marketing', 'protocol_taker', 'initiative_lead',
      'floor', 'ofc_0123456789ab', 'cr_xyz', 'cr_0123456789abc', 'CR_0123456789ab', '', ' member', 'member ']) {
      expect(() => bundleForMembership('initiative_member', 'group', key), JSON.stringify(key)).toThrow(/unit_member_role_invalid/)
    }
    // refused wherever it sits, so a stale or hand-written value never passes silently in another unit kind
    expect(() => bundleForMembership('initiative_member', 'committee', 'it_admin')).toThrow(/unit_member_role_invalid/)
  })

  it('every built-in the setting may name is a vendor role that holds no admin right', () => {
    const roleKeys = new Set(VENDOR_ROLES.map((r) => r.key))
    for (const k of ['member', 'helper', 'initiative_member'] as const) {
      expect(roleKeys.has(k), k).toBe(true)
      for (const r of BUNDLES[k]) expect(rightDef(r)?.privileged, `${k}: ${r}`).toBe(false)
    }
  })
})

describe('vendorRoleSeedSql (@gremion/rights/testing)', () => {
  const sql = vendorRoleSeedSql()

  it('writes every catalogue right and every vendor role exactly once, idempotently', () => {
    for (const r of RIGHTS) expect(sql.split(`('${r.key}', (SELECT idt.current_customer_id())`).length - 1, r.key).toBe(1)
    for (const r of VENDOR_ROLES) expect(sql.split(`('${r.key}', (SELECT idt.current_customer_id())`).length - 1, r.key).toBe(1)
    expect(sql.match(/ON CONFLICT \(capability_key\) DO UPDATE/g)).toHaveLength(1)
    expect(sql.match(/ON CONFLICT \(role_key\) DO UPDATE/g)).toHaveLength(1)
    expect(sql).toContain("AND idt.role.origin = 'vendor_default'")
  })

  // The row trigger bumps updated_at and row_version on every UPDATE, so a second run is a no-op only when the conflict update is
  // skipped for a row that already holds the values (the same guard the kernel sync uses).
  it('a second run rewrites no row that already holds the values', () => {
    expect(sql).toMatch(/\(idt\.capability\.module_id, idt\.capability\.manifest_version, idt\.capability\.resource_kind, idt\.capability\.privileged, idt\.capability\.statute_bound, idt\.capability\.state\)\s+IS DISTINCT FROM \(EXCLUDED\.module_id, EXCLUDED\.manifest_version, EXCLUDED\.resource_kind, EXCLUDED\.privileged, EXCLUDED\.statute_bound, EXCLUDED\.state\)/)
    expect(sql).toMatch(/\(idt\.role\.label_de, idt\.role\.label_en, idt\.role\.scope_level, idt\.role\.privileged, idt\.role\.capability_keys, idt\.role\.state\)\s+IS DISTINCT FROM \(EXCLUDED\.label_de, EXCLUDED\.label_en, EXCLUDED\.scope_level, EXCLUDED\.privileged, EXCLUDED\.capability_keys, 'active'\)/)
    expect(sql.match(/IS DISTINCT FROM/g)).toHaveLength(2)
  })

  // a test world matches a synced customer: the flag the kernel sync writes is written here too, on insert and on a repeat run
  it('writes statute_bound for the four statute keys and false for every other key, and repairs a stale flag on conflict', () => {
    const capsPart = sql.slice(0, sql.indexOf('INSERT INTO idt.role'))
    expect(capsPart).toContain('privileged, statute_bound, state, created_by_kind, updated_by_kind)')
    for (const r of RIGHTS) {
      const row = capsPart.split('\n').find((l) => l.includes(`('${r.key}', (SELECT idt.current_customer_id())`))
      expect(row, r.key).toBeDefined()
      expect(row, r.key).toMatch(new RegExp(`, ${r.privileged}, ${r.statuteBound}, 'available', 'system', 'system'\\)`))
    }
    expect(STATUTE.map((k) => capsPart.split('\n').filter((l) => l.includes(`('${k}',`) && l.includes(', true, \'available\'')).length)).toEqual([1, 1, 1, 1])
    expect(capsPart).toContain('statute_bound = EXCLUDED.statute_bound')
  })

  it('module rights carry a module id and kernel rights none (the table check ties them to the key prefix)', () => {
    expect(sql).toContain("('idt.public.read', (SELECT idt.current_customer_id()), NULL,")
    expect(sql).toMatch(/\('newsletter\.send', \(SELECT idt\.current_customer_id\(\)\), md5\('gremion-module:publishing'\)::uuid,/)
    for (const r of RIGHTS.filter((x) => x.key.startsWith('idt.'))) expect(sql, r.key).toContain(`('${r.key}', (SELECT idt.current_customer_id()), NULL,`)
  })

  // the table check asks for an owner id on every gov.* row, so the meeting rights of the governance core carry a fixed one
  it('the meeting rights of the governance core carry the core owner id, the poll rights the votes module id', () => {
    const core = [
      'gov.nonpublic.read', 'gov.agenda_item.propose', 'gov.motion.propose', 'gov.protocol.take', 'gov.meeting.chair',
      'gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold',
    ]
    for (const k of core) expect(sql, k).toContain(`('${k}', (SELECT idt.current_customer_id()), 'db14827c-da8c-c48c-d80e-caa8fb89f3c7'`)
    for (const k of ['gov.votes.view', 'gov.poll.use', 'gov.poll.create', 'gov.poll.manage']) {
      expect(sql, k).toContain(`('${k}', (SELECT idt.current_customer_id()), md5('gremion-module:votes')::uuid,`)
    }
  })

  it('no role row carries a statute-bound key', () => {
    const rolesPart = sql.slice(sql.indexOf('INSERT INTO idt.role'))
    for (const k of STATUTE) expect(rolesPart.includes(`'${k}'`), k).toBe(false)
  })
})
