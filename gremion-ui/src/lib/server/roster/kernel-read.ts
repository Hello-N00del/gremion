// The app reads the kernel model (`idt.*`) directly (user management, U3; design: "the app READS idt,
// the kernel API WRITES"). Every idt table is FORCE ROW LEVEL SECURITY on `gremion.customer_id`, so a
// plain select answers zero rows: a read goes through kernelRead, one TRANSACTION whose first statement
// sets the customer id for that transaction only (set_config(.., true)). The setting ends with the
// transaction: the pooled connection's next checkout has none, so nothing leaks to another request.
//
// READ ONLY, enforced by the database: the app's writes to idt go through the kernel API (with the
// signed-in person's token) or the system writer, never through this function.
//
// A failure THROWS. A roster read never turns an error into an empty list: an empty list means "nobody
// is placed" and would silently take rights away.
import type { Sql } from '@gremion/db'
import { getDb } from '$lib/server/db'
import type { PgTransaction } from '$lib/server/db/tx'
import { requireTenant } from '$lib/server/tenant/context'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface KernelReadOptions {
  /** Test seam: the pool to read through (a NOBYPASSRLS session). Default: the current tenant's pool. */
  db?: Sql
  /** Test seam: the customer id to set. Default: the current tenant's id. */
  customerId?: string
}

export async function kernelRead<T>(fn: (tx: PgTransaction) => Promise<T>, opts: KernelReadOptions = {}): Promise<T> {
  const customerId = opts.customerId ?? requireTenant().id
  if (!UUID.test(customerId)) throw new RangeError(`kernelRead: the customer id is not a uuid: ${JSON.stringify(customerId)}`)
  const db = opts.db ?? getDb()
  return (await db.begin('read only', async (tx) => {
    await tx`SELECT set_config('gremion.customer_id', ${customerId}, true)`
    return fn(tx as unknown as PgTransaction)
  })) as T
}
