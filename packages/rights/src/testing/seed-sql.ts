// @gremion/rights/testing: SQL for integration tests (the app's and the kernel's), not for product code.
// The product writes these rows through the catalogue sync of the kernel API; the tests of the app that run
// before that sync lands call this after the kernel chain is applied.

import { VENDOR_ROLES } from '../bundles.ts'
import { CATALOGUE_VERSION } from '../bundles.ts'
import { CORE_GOVERNANCE_OWNER_ID, RIGHTS, type RightDef } from '../catalogue.ts'

const lit = (s: string): string => `'${s.replaceAll("'", "''")}'`

// the owner id of a capability row: the module's; none for a kernel (idt.*) right; the fixed core id for a meeting right
function ownerId(r: RightDef): string {
  if (r.moduleKey !== null) return `md5(${lit(`gremion-module:${r.moduleKey}`)})::uuid`
  return r.key.startsWith('idt.') ? 'NULL' : lit(CORE_GOVERNANCE_OWNER_ID)
}

// the two rights that act on one meeting (kernel catalogue 1.1.0 keeps them resource-scoped)
const RESOURCE_KIND: Readonly<Record<string, string>> = { 'gov.protocol.take': 'meeting', 'gov.meeting.chair': 'meeting' }

/**
 * Idempotent SQL that writes the capability rows (every right of the catalogue) and the vendor role rows
 * (all bundles including body_admin, `member` without the statute-bound keys, and vorstand) into the kernel
 * schema of the customer whose id is set in `gremion.customer_id` (idt.current_customer_id()).
 *
 * Run it as the schema owner or inside the customer transaction after the kernel chain is applied. A module
 * right gets a stable module id derived from its module key, because no module registry exists in a test database; a meeting
 * right of the governance core gets CORE_GOVERNANCE_OWNER_ID, as the kernel sync writes it.
 * Running it twice changes nothing: a row that already holds the values is not rewritten (the row trigger would bump updated_at and
 * row_version), and a role row of another origin is never touched.
 * The statute_bound column (added by the rights-guards migration, 0007) is written from the catalogue: the four statute-bound keys are
 * true and every other key false, so a test world matches a customer whose catalogue the kernel sync has written. The conflict update repairs
 * a row that holds a stale flag. The seed must be run after the kernel chain that carries that column.
 */
export function vendorRoleSeedSql(): string {
  const caps = RIGHTS.map((r) => {
    const kind = RESOURCE_KIND[r.key]
    return `(${lit(r.key)}, (SELECT idt.current_customer_id()), ${ownerId(r)}, ${lit(CATALOGUE_VERSION)}, ${kind ? lit(kind) : 'NULL'}, ${r.privileged}, ${r.statuteBound}, 'available', 'system', 'system')`
  })
  const roles = VENDOR_ROLES.map((r) => {
    const keys = r.capabilities.length === 0 ? "'{}'::text[]" : `ARRAY[${r.capabilities.map(lit).join(', ')}]::text[]`
    return `(${lit(r.key)}, (SELECT idt.current_customer_id()), ${lit(r.labelDe)}, ${lit(r.labelEn)}, ${lit(r.scopeLevel)}, ${r.privileged}, ${keys}, 'vendor_default', 'active', 'system', 'system')`
  })
  return `INSERT INTO idt.capability (capability_key, customer_id, module_id, manifest_version, resource_kind, privileged, statute_bound, state, created_by_kind, updated_by_kind)
VALUES
  ${caps.join(',\n  ')}
ON CONFLICT (capability_key) DO UPDATE
   SET module_id = EXCLUDED.module_id, manifest_version = EXCLUDED.manifest_version, resource_kind = EXCLUDED.resource_kind,
       privileged = EXCLUDED.privileged, statute_bound = EXCLUDED.statute_bound, state = EXCLUDED.state, updated_by_kind = 'system'
 WHERE (idt.capability.module_id, idt.capability.manifest_version, idt.capability.resource_kind, idt.capability.privileged, idt.capability.statute_bound, idt.capability.state)
       IS DISTINCT FROM (EXCLUDED.module_id, EXCLUDED.manifest_version, EXCLUDED.resource_kind, EXCLUDED.privileged, EXCLUDED.statute_bound, EXCLUDED.state);

INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, origin, state, created_by_kind, updated_by_kind)
VALUES
  ${roles.join(',\n  ')}
ON CONFLICT (role_key) DO UPDATE
   SET label_de = EXCLUDED.label_de, label_en = EXCLUDED.label_en, scope_level = EXCLUDED.scope_level,
       privileged = EXCLUDED.privileged, capability_keys = EXCLUDED.capability_keys, state = 'active', updated_by_kind = 'system'
 WHERE (idt.role.label_de, idt.role.label_en, idt.role.scope_level, idt.role.privileged, idt.role.capability_keys, idt.role.state)
       IS DISTINCT FROM (EXCLUDED.label_de, EXCLUDED.label_en, EXCLUDED.scope_level, EXCLUDED.privileged, EXCLUDED.capability_keys, 'active')
   AND idt.role.origin = 'vendor_default';
`
}
