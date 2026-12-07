// modules/handover/src/store/index.ts
//
// The handover leaf's store: the types every store module shares. The store ops themselves live in
// one file per area (tracks.ts, events.ts, snapshots.ts, contributions.ts), each owned by one unit of
// the build; they take an explicit `sql` handle as their first argument. That handle is ONE tenant's
// (tenant, handover) pool, t_<hex32>__handover, opened by @gremion/tenant-store behind the schema gate
// (./tenant-db.ts, wired once in ../app.ts). Nothing here opens a connection, reads a url or migrates:
// the database is created and migrated outside the leaf, by the lifecycle's enableModule.

import type { TenantStore } from '@gremion/tenant-store'

/** A tenant's pool as @gremion/tenant-store hands it out (the package exports no Sql). */
export type Sql = Awaited<ReturnType<TenantStore['openTenantDb']>>

/** Guard-validated tenant identity. The id (a canonical UUIDv7) is the storage
 *  key; the slug is validated and never used to choose a database. */
export interface TenantRef {
  readonly id: string
  readonly slug: string
}
