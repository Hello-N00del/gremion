// modules/vault/src/store/index.ts
//
// Domain types of the vault leaf's store. The leaf reaches a customer's database ONLY through
// @gremion/tenant-store (openTenantDb behind one schema gate, wired once in ../app.ts); every store
// function takes the customer's pool (or a transaction on it) as its first argument and opens no
// connection, reads no url and migrates nothing. The database is created and migrated outside the
// leaf.
//
// The query functions live in one file per area: reach.ts (who may reach and hold what), append-log.ts
// (the one writer of the log), and one file for each of keys, units, recovery, entries, log, rotation,
// reconcile and erase.

import type postgres from 'postgres'
import type { TenantStore } from '@gremion/tenant-store'

/** A customer's pool as @gremion/tenant-store hands it out (the package exports no Sql type). */
export type Sql = Awaited<ReturnType<TenantStore['openTenantDb']>>

/**
 * What every store function takes first: the customer's pool OR a transaction on it. Both extend the
 * driver's ISql (tagged template, `sql(list)`, `sql.json`), and that is all a store function may use;
 * a function that needs `begin` or `end` takes the pool (`Sql`) instead. Type-only import: the leaf
 * never imports the driver as a value (store-seam.test.ts).
 */
export type Db = postgres.ISql<{}>

/** Guard-validated tenant identity. The id (a canonical UUIDv7) is the storage key; the slug is
 *  validated and never used to choose a database. */
export interface TenantRef {
  readonly id: string
  readonly slug: string
}

/**
 * What the app half sends with every scoped call (x-vault-actor, x-vault-units) and, on
 * POST /units/:id only, x-vault-chain. `units` are the units the actor is a DIRECT member of inside
 * the council tree, as the kernel roster says right now. `chain` is the unit's id followed by its
 * kernel ancestors up to the council root, or null when the call carries none.
 */
export interface Scope {
  readonly actor: string
  readonly units: readonly string[]
  readonly chain: readonly string[] | null
}

/** How a unit is in reach of the actor: a direct member, or a member of one of its ancestors. */
export type Reach = 'member' | 'ancestor'

/**
 * What the actor's keys cover for one unit. `own`: an active member wrap on the unit itself, and the
 * unit is in scope.units. `above`: an active member wrap on a stored ancestor of the unit that is
 * itself in scope.units.
 */
export interface Holding {
  readonly own: boolean
  readonly above: boolean
}

/** Every kind of row the log takes. */
export const LOG_KINDS = [
  'key_register',
  'key_replace',
  'setup',
  'grant',
  'revoke',
  'rotate_begin',
  'rotate_read',
  'rotate_finish',
  'reveal',
  'ancestor_open',
  'recovery_use',
  'recovery_replace',
  'import',
  'export',
] as const
export type LogKind = (typeof LOG_KINDS)[number]
