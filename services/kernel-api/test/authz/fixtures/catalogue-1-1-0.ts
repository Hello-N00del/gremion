// A frozen copy of the authz catalogue 1.1.0 and of the sync that wrote it, exactly as the previous server image ships them.
// It exists for two proofs and must never be edited to follow the product:
//  * the new sync upgrades a database that holds 1.1.0 (the vendor member role still carries the four statute-bound keys);
//  * a rollback to the previous image cannot re-sync once the statute_bound flag is set (the old sync raises, see rollback-sync.int.test.ts).
import { inCustomerTx, type Sql } from '../../../src/authz/tx.ts'

export const LEGACY_VERSION = '1.1.0'

interface Cap {
  key: string
  moduleKey: string | null
  privileged: boolean
  resourceKind?: string
}
const cap = (key: string, moduleKey: string | null, o: { privileged?: boolean; resourceKind?: string } = {}): Cap =>
  ({ key, moduleKey, privileged: o.privileged ?? false, ...(o.resourceKind ? { resourceKind: o.resourceKind } : {}) })

export const LEGACY_CAPABILITIES: readonly Cap[] = [
  cap('idt.grant.manage', null, { privileged: true }),
  cap('idt.grant.read', null),
  cap('idt.body.read', null),
  cap('idt.structure.manage', null, { privileged: true }),
  cap('idt.membership.manage', null, { privileged: true }),
  cap('idt.person.manage', null, { privileged: true }),
  cap('gov.nonpublic.read', 'votes'),
  cap('gov.agenda_item.propose', 'votes'),
  cap('gov.motion.propose', 'votes'),
  cap('gov.vote.cast', 'votes'),
  cap('gov.quorum.count', 'votes'),
  cap('gov.office.hold', 'votes'),
  cap('gov.portfolio.hold', 'votes'),
  cap('gov.protocol.take', 'votes', { resourceKind: 'meeting' }),
  cap('gov.meeting.chair', 'votes', { resourceKind: 'meeting' }),
  cap('brd.card.own', 'board'),
  cap('brd.card.be_assigned', 'board'),
  cap('brd.board.administer', 'board'),
  cap('cal.event.manage', 'calendar'),
  cap('fin.expense.approve', 'finance', { privileged: true }),
  cap('fin.ledger.read', 'finance'),
  cap('newsletter.send', 'publishing'),
]

const MEMBER = [
  'gov.nonpublic.read', 'gov.agenda_item.propose', 'gov.motion.propose', 'brd.card.own', 'brd.card.be_assigned',
  'gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold',
]
interface Role {
  key: string
  labelDe: string
  labelEn: string
  scopeLevel: 'body' | 'customer'
  privileged: boolean
  capabilities: readonly string[]
}
const role = (key: string, labelDe: string, labelEn: string, capabilities: readonly string[], o: { privileged?: boolean; scopeLevel?: 'body' | 'customer' } = {}): Role =>
  ({ key, labelDe, labelEn, scopeLevel: o.scopeLevel ?? 'body', privileged: o.privileged ?? false, capabilities })

export const LEGACY_ROLES: readonly Role[] = [
  role('member', 'Mitglied', 'Member', MEMBER),
  role('helper', 'Helfer:in', 'Helper', MEMBER.slice(0, 5)),
  role('chair', 'Vorsitz', 'Chair', ['gov.meeting.chair', 'gov.nonpublic.read']),
  role('protocol_taker', 'Protokollant:in', 'Protocol taker', ['gov.protocol.take', 'gov.nonpublic.read']),
  role('body_admin', 'Gremienadmin', 'Body admin', ['idt.grant.manage', 'idt.grant.read', 'idt.body.read', 'idt.structure.manage', 'idt.membership.manage', 'brd.board.administer'], { privileged: true }),
  role('council_admin', 'Rats-Admin', 'Council admin', ['idt.grant.manage', 'idt.grant.read', 'idt.body.read', 'idt.structure.manage', 'idt.membership.manage', 'idt.person.manage', 'cal.event.manage', 'brd.board.administer'], { privileged: true, scopeLevel: 'customer' }),
  role('it_admin', 'IT-Admin', 'IT admin', ['idt.grant.manage', 'idt.grant.read', 'idt.body.read', 'idt.person.manage'], { privileged: true, scopeLevel: 'customer' }),
  role('marketing', 'Oeffentlichkeitsarbeit', 'Marketing', ['newsletter.send']),
  role('finance', 'Finanzen', 'Finance', ['fin.expense.approve', 'fin.ledger.read'], { privileged: true, scopeLevel: 'customer' }),
  role('initiative_lead', 'Initiativenleitung', 'Initiative lead', ['brd.card.own', 'brd.card.be_assigned']),
  role('initiative_member', 'Initiativenmitglied', 'Initiative member', ['brd.card.be_assigned']),
  role('auditor', 'Revision', 'Auditor', ['fin.ledger.read', 'idt.grant.read'], { privileged: true, scopeLevel: 'customer' }),
]

export interface LegacySyncInput {
  customerId: string
  moduleIds: ReadonlyMap<string, string>
  enabledModules: ReadonlySet<string>
}

/** The 1.1.0 sync, statement for statement (roles, then capabilities; no statute_bound column). */
export async function legacySyncAuthzCatalogue(sql: Sql, input: LegacySyncInput) {
  return inCustomerTx(sql, input.customerId, async (tx) => {
    for (const r of LEGACY_ROLES) {
      await tx`
        INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, origin, state, created_by_kind, updated_by_kind)
        VALUES (${r.key}, ${input.customerId}::uuid, ${r.labelDe}, ${r.labelEn}, ${r.scopeLevel}, ${r.privileged}, ${tx.array([...r.capabilities])}::text[], 'vendor_default', 'active', 'system', 'system')
        ON CONFLICT (role_key) DO UPDATE
           SET label_de = EXCLUDED.label_de, label_en = EXCLUDED.label_en, scope_level = EXCLUDED.scope_level,
               privileged = EXCLUDED.privileged, capability_keys = EXCLUDED.capability_keys, updated_by_kind = 'system'
         WHERE (idt.role.label_de, idt.role.label_en, idt.role.scope_level, idt.role.privileged, idt.role.capability_keys, idt.role.state)
               IS DISTINCT FROM (EXCLUDED.label_de, EXCLUDED.label_en, EXCLUDED.scope_level, EXCLUDED.privileged, EXCLUDED.capability_keys, 'active')
               AND idt.role.origin = 'vendor_default'`
    }
    const skipped: string[] = []
    const disabled: string[] = []
    let capabilities = 0
    for (const c of LEGACY_CAPABILITIES) {
      let moduleId: string | null = null
      if (c.moduleKey) {
        moduleId = input.moduleIds.get(c.moduleKey) ?? null
        if (!moduleId) {
          skipped.push(c.key)
          continue
        }
      }
      const state = c.moduleKey === null || input.enabledModules.has(c.moduleKey) ? 'available' : 'module_disabled'
      if (state === 'module_disabled') disabled.push(c.key)
      await tx`
        INSERT INTO idt.capability (capability_key, customer_id, module_id, manifest_version, resource_kind, privileged, state, created_by_kind, updated_by_kind)
        VALUES (${c.key}, ${input.customerId}::uuid, ${moduleId}::uuid, ${LEGACY_VERSION}, ${c.resourceKind ?? null}, ${c.privileged}, ${state}, 'system', 'system')
        ON CONFLICT (capability_key) DO UPDATE
           SET module_id = EXCLUDED.module_id, manifest_version = EXCLUDED.manifest_version, resource_kind = EXCLUDED.resource_kind,
               privileged = EXCLUDED.privileged, state = EXCLUDED.state, updated_by_kind = 'system'
         WHERE (idt.capability.module_id, idt.capability.manifest_version, idt.capability.resource_kind, idt.capability.privileged, idt.capability.state)
               IS DISTINCT FROM (EXCLUDED.module_id, EXCLUDED.manifest_version, EXCLUDED.resource_kind, EXCLUDED.privileged, EXCLUDED.state)`
      capabilities++
    }
    if (skipped.length) {
      await tx`UPDATE idt.capability SET state = 'module_disabled', updated_by_kind = 'system' WHERE capability_key = ANY (${tx.array(skipped)}::text[]) AND state <> 'module_disabled'`
    }
    return { roles: LEGACY_ROLES.length, capabilities, skipped, disabled }
  })
}
