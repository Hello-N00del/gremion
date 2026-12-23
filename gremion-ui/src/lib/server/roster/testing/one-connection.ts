// A tenant pool of ONE connection (test code only): a step that asks the pool for a second connection while its caller holds the only one
// never finishes, and `within` turns that into a failure instead of a hang.
import { evictTenantPool } from '../../db/pool-registry'
import { requireTenant, runWithTenant } from '../../tenant/context'

/** Runs `fn` with the current tenant's pool replaced by one that has a single connection; the normal pool is made again afterwards. */
export async function withOneConnection<T>(fn: () => Promise<T>): Promise<T> {
  const tenant = { ...requireTenant(), dbMax: 1 }
  evictTenantPool(tenant.id)
  try {
    return await runWithTenant(tenant, fn)
  } finally {
    evictTenantPool(tenant.id)
  }
}

/** The result of `p`, or a failure after `ms`. Use it INSIDE the transaction that holds the connection, so the failure releases it. */
export function within<T>(p: Promise<T>, ms = 3_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the step waits for a second pool connection')), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}
