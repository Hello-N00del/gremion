// services/kernel-api/src/authz/catalogue.ts — the closed, versioned authz
// catalogue (TASK-081 brief s.5.2): the roles and capabilities a customer's
// kernel database is synced to. Since 1.2.0 (usermgmt U4) the catalogue is a thin
// adapter over @gremion/rights, the one id space shared with the app's can(): the rights,
// their level, privilege and statute-bound flag, and the vendor role bundles are defined there and
// nowhere else. What this file adds is the kernel's own wire shape and two named overlays (below).
// The scan (test/authz/no-role-check.test.ts) keeps role comparisons out of the rest of src/** and out of
// packages/service-auth/src.
//
// Key shape: DOMAIN's literal name where it has one (newsletter.send), else
// <owning context>.<action> [A]. module_key resolves the owning module; kernel
// capabilities (idt.*) and the meeting rights of the governance core belong to no
// module and decide without a module test.
import { BUNDLES, CATALOGUE_VERSION as RIGHTS_VERSION, RIGHTS, VENDOR_ROLES, type RightKey } from '@gremion/rights'

export const CATALOGUE_VERSION: string = RIGHTS_VERSION

export interface CapabilityDef {
  key: string
  /** The module that owns it (plt.module.module_key), or null for a kernel (idt.*) capability and a meeting right of the governance core. */
  moduleKey: string | null
  privileged: boolean
  resourceKind?: string
  /** A fact of the roster (votes, counts for quorum, holds an office, holds a portfolio): never in a role, a bundle or a grant. */
  statuteBound: boolean
  /** c = customer, u = unit, a = any unit (see @gremion/rights). */
  level: 'c' | 'u' | 'a'
  /** True for rights only a customer-wide admin may put into a role or an office bundle (fin.*, the retained readers). */
  customerOnlyBundle: boolean
}

export interface RoleDef {
  key: string
  labelDe: string
  labelEn: string
  scopeLevel: 'body' | 'customer'
  privileged: boolean
  capabilities: readonly string[]
  /**
   * TRD-113/TRD-091 role inclusion: which roles a holder of this role may grant.
   * 'body' = the body-level roles, 'all' = every role, 'none' = none. Capabilities are
   * grantable when a grantable role carries them.
   */
  grants: 'body' | 'all' | 'none'
}

// The two rights that act on one meeting keep their resource kind (catalogue 1.1.0), which the rights package does not carry.
const RESOURCE_KIND: Readonly<Record<string, string>> = { 'gov.protocol.take': 'meeting', 'gov.meeting.chair': 'meeting' }

export const CAPABILITIES: readonly CapabilityDef[] = Object.freeze(
  RIGHTS.map((r): CapabilityDef =>
    Object.freeze({
      key: r.key,
      moduleKey: r.moduleKey,
      privileged: r.privileged,
      ...(RESOURCE_KIND[r.key] ? { resourceKind: RESOURCE_KIND[r.key]! } : {}),
      statuteBound: r.statuteBound,
      level: r.level,
      customerOnlyBundle: r.customerOnlyBundle,
    })),
)

// NAMED OVERLAY (gate G1, the operator's rule of 2026-12-13: finance, auditor, vorstand and it-admin keep exactly today's rights).
// Catalogue 1.1.0 gives the finance role fin.expense.approve and fin.ledger.read and the auditor fin.ledger.read. The shared bundles
// of @gremion/rights hold no fin.* right (the finance gates of the old model are group based and the full set is decided at G1/F3),
// so syncing them as they are would remove rights the roles hold today. The kernel keeps the 1.1.0 rights of these two roles here
// and adds nothing else. The consequence to read at G1: @gremion/rights/testing's vendorRoleSeedSql, which has no such overlay, writes
// rows that differ from this sync for these two roles.
const KEPT_FROM_1_1_0: Readonly<Record<string, readonly RightKey[]>> = {
  finance: ['fin.expense.approve', 'fin.ledger.read'],
  auditor: ['fin.ledger.read'],
}

export const ROLES: readonly RoleDef[] = Object.freeze(
  VENDOR_ROLES.map((r): RoleDef =>
    Object.freeze({
      key: r.key,
      labelDe: r.labelDe,
      labelEn: r.labelEn,
      scopeLevel: r.scopeLevel,
      privileged: r.privileged,
      capabilities: Object.freeze([...new Set<string>([...BUNDLES[r.key], ...(KEPT_FROM_1_1_0[r.key] ?? [])])]),
      grants: r.grants,
    })),
)

const CAP_BY_KEY = new Map(CAPABILITIES.map((c) => [c.key, c]))
const ROLE_BY_KEY = new Map(ROLES.map((r) => [r.key, r]))

export const capabilityDef = (key: string): CapabilityDef | undefined => CAP_BY_KEY.get(key)
export const roleDef = (key: string): RoleDef | undefined => ROLE_BY_KEY.get(key)
/** A right a granter may confer as a bare capability without holding it or a bundle carrying it: unit-level, not a roster fact, not customer-bundle-only. */
export function isBareGrantable(key: string): boolean {
  const d = CAP_BY_KEY.get(key)
  return d !== undefined && d.level === 'u' && !d.statuteBound && !d.customerOnlyBundle
}
/**
 * TRD-113/TRD-091: does the role the granter acts under include the role or capability being granted?
 * The decision lives here with the role-to-capability sets; grants.ts never compares a role key.
 *
 * `scope` is the scope level of the body the grant is made in (customer = the verwaltung, body = any other).
 * It narrows a CAPABILITY grant by the same rule that scopes a role grant (customer-level roles are granted in
 * the verwaltung only, body-level roles outside it): the capability must be carried by a role the granter may
 * grant AND that is grantable at that scope. Without it a granter who may confer body roles only (it_admin)
 * could confer customer-level authority in the verwaltung as a bare capability.
 */
export function roleIncludes(granterRole: string, grantKind: 'role' | 'capability', key: string, scope?: 'body' | 'customer', customerRole?: { scopeLevel: 'body' | 'customer' }): boolean {
  const g = ROLE_BY_KEY.get(granterRole)
  if (!g || g.grants === 'none') return false
  // a customer-defined role (a custom role or an office bundle, read from the database by the caller) is not in the vendor list:
  // a granter that may grant every role may grant it, one that may grant body roles only may grant it when it is body-scoped
  if (grantKind === 'role' && customerRole) return g.grants === 'all' || customerRole.scopeLevel === 'body'
  const grantable = ROLES.filter((r) => g.grants === 'all' || r.scopeLevel === 'body')
  if (grantKind === 'role') return grantable.some((r) => r.key === key)
  // plan U4 guardrail (6): a granter hands out a unit-level right without any bundle carrying it (the administrators hold none of the content,
  // elections or calendar management rights themselves). Only unit-level rights: no roster fact, no customer-bundle-only right, no customer or
  // any-unit reach. In the verwaltung (customer-level authority) only a granter who may grant every role may do it, as for a role.
  if (isBareGrantable(key) && (g.grants === 'all' || scope !== 'customer')) return true
  return grantable.some((r) => (scope === undefined || r.scopeLevel === scope) && r.capabilities.includes(key))
}
export const isPrivilegedRole = (key: string): boolean => ROLE_BY_KEY.get(key)?.privileged ?? false

/** The roles whose rows come from the roster (migration authz/0008) and are never handed out by a customer administrator. */
export const ROSTER_ROLE_KEYS: ReadonlySet<string> = new Set(['member', 'helper', 'initiative_member', 'initiative_lead'])
/** The customer-wide administrator roles: holding one is customer-wide admin reach. */
export const CUSTOMER_ADMIN_ROLE_KEYS: ReadonlySet<string> = new Set(['council_admin', 'it_admin'])
export const isPrivilegedCapability = (key: string): boolean => CAP_BY_KEY.get(key)?.privileged ?? false
/**
 * The one answer to "is this role privileged" (issuing, revoking and retiring it, and an office that confers it, then ask for a fresh
 * step-up): the catalogue for a built-in role; for a role the database holds, its row's flag or a privileged right among its keys.
 */
export function privilegedRole(roleKey: string, row?: { privileged: boolean; capability_keys: readonly string[] } | null): boolean {
  if (ROLE_BY_KEY.has(roleKey)) return isPrivilegedRole(roleKey)
  return !!row && (row.privileged || row.capability_keys.some((k) => isPrivilegedCapability(k)))
}
export const moduleOfCapability = (key: string): string | null | undefined => CAP_BY_KEY.get(key)?.moduleKey

/** Every module key the catalogue names (what the sweep watches for enabled -> disabled). */
export const CATALOGUE_MODULE_KEYS: readonly string[] = Object.freeze([...new Set(CAPABILITIES.flatMap((c) => (c.moduleKey ? [c.moduleKey] : [])))].sort())

// finance never carries newsletter.send (PRD-IDN-007, PRD-PUB-002); a load-time check
// so a catalogue edit cannot ship it (the database CHECK role_finance_check is the second guard).
if (ROLE_BY_KEY.get('finance')?.capabilities.includes('newsletter.send')) throw new Error('authz catalogue: finance must never carry newsletter.send')
for (const r of ROLES) for (const k of r.capabilities) if (!CAP_BY_KEY.has(k)) throw new Error(`authz catalogue: role ${r.key} names unknown capability ${k}`)
