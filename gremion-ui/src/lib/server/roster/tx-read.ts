// Roster reads on a transaction the CALLER already holds (user management, U11).
//
// WHY: quorum, the org-unit dependents count and the delete route run inside a transaction that holds locks (a
// `FOR UPDATE` on the unit row, the protocol publish). The port's own reads (kernelRead) open a SECOND pool connection
// for the idt tables; a handful of such requests at once, each holding one connection and waiting for another, can empty
// a small pool. So a caller that holds a transaction reads the kernel model ON IT: the customer id is named on that
// transaction (transaction-local, it ends with it; no app table's policy reads it, and the services that do (the events outbox, the locale preference) set it themselves, to the same customer) and the port's readers run with
// `{ tx }`.
//
// The source of the roster is read FRESH on the same transaction (getRolloutFresh): the answer and the flag come from one
// snapshot of the database, and no cache can point a kernel customer at the frozen legacy tables.
import type { PgTransaction } from '$lib/server/db/tx'
import { requireTenant } from '$lib/server/tenant/context'
import { getRolloutFresh, type RosterSource } from '../rollout'
import { kernelRosterFacts } from './read'
import type { RosterFacts } from './types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface TxReadOptions {
  /** Test seam: the customer id to name. Default: the current tenant's id. */
  customerId?: string
}

/** Names the customer on the caller's transaction, so reads of idt on it pass Row Level Security. Transaction-local. */
export async function nameCustomerOn(tx: PgTransaction, opts: TxReadOptions = {}): Promise<void> {
  const customerId = opts.customerId ?? requireTenant().id
  if (!UUID.test(customerId)) throw new RangeError(`nameCustomerOn: the customer id is not a uuid: ${JSON.stringify(customerId)}`)
  await tx`SELECT set_config('gremion.customer_id', ${customerId}, true)`
}

/** Where the roster of this customer lives, read on the caller's transaction (never cached). */
export function rosterSourceOn(tx: PgTransaction): Promise<RosterSource> {
  return getRolloutFresh('roster.source', tx)
}

/**
 * The roster facts of a unit (kernel mode), read on the caller's transaction: no second connection. A unit the model
 * does not know answers empty facts (nobody is placed), as kernelRosterFacts does. App mode never calls this.
 */
export async function kernelRosterFactsOn(tx: PgTransaction, unitId: string, opts: TxReadOptions = {}): Promise<RosterFacts> {
  await nameCustomerOn(tx, opts)
  return kernelRosterFacts(unitId, undefined, { tx })
}
