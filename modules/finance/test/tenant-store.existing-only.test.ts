/**
 * finance leaf: background loops open only the stores of customers that already exist (PG-free).
 *
 * storeFor() is the request path: first contact of a new customer claims its catalog row and creates
 * its database. The org-unit mirror consumer and the healthz probe look customers up in the leaf's
 * own catalog and use storeForExisting() instead, which attaches to what is there and never creates a catalog row or
 * a database. A customer whose row was removed, or whose database is gone, is therefore not served
 * (and not re-created) by a tick.
 *
 * The `postgres` driver is replaced by an in-memory stand-in that records every CREATE DATABASE and
 * every catalog INSERT, and that answers a query on a database which no longer exists with 3D000.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({
  databases: new Set<string>(),
  catalog: [] as { tenant_id: string; slug: string; db_name: string }[],
  /** Everything of interest, in order: `CREATE DATABASE <name>`, `INSERT CATALOG <slug>`. */
  log: [] as string[],
  ended: 0,
  /** Every end() call: the database of the pool and the argument (a bare end() has none). */
  endArgs: [] as { db: string; opts: unknown }[],
  /** Customer databases whose `SELECT 1` never settles (a connection that died with a query in flight). */
  hangProbe: new Set<string>(),
  /** Customer databases whose pool end() never settles unless it is given a timeout (the same defect). */
  hangEnd: new Set<string>(),
  /** Awaited once by the next catalog lookup (a test parks a warm check there). */
  holdBinding: null as (() => Promise<void>) | null,
}))

vi.mock('postgres', () => {
  const dbOf = (url: string): string => new URL(url).pathname.slice(1)

  const factory = (url: string, _opts?: unknown) => {
    const run = (text: string, params: readonly unknown[]): unknown[] => {
      if (/SELECT count\(\*\) AS count FROM pg_database/i.test(text)) {
        return [{ count: h.databases.has(typeof params[0] === 'string' ? params[0] : '') ? '1' : '0' }]
      }
      if (/pg_advisory_lock\(/i.test(text)) return []
      const create = /^\s*CREATE DATABASE "([^"]+)"/i.exec(text)
      if (create) {
        h.databases.add(create[1]!)
        h.log.push(`CREATE DATABASE ${create[1]}`)
        return []
      }
      if (/FROM tenant_catalog WHERE tenant_id = \$1 OR slug = \$2/i.test(text)) {
        return h.catalog
          .filter((r) => r.tenant_id === params[0] || r.slug === params[1])
          .map(({ tenant_id, slug }) => ({ tenant_id, slug }))
      }
      if (/SELECT tenant_id, slug FROM tenant_catalog/i.test(text)) {
        return h.catalog.map(({ tenant_id, slug }) => ({ tenant_id, slug }))
      }
      if (/INSERT INTO tenant_catalog/i.test(text)) {
        const [id, slug, dbName] = params as [string, string, string]
        h.log.push(`INSERT CATALOG ${slug}`)
        if (!h.catalog.some((r) => r.tenant_id === id || r.slug === slug)) {
          h.catalog.push({ tenant_id: id, slug, db_name: dbName })
        }
        return []
      }
      if (/^\s*SELECT 1\b/i.test(text) && !h.databases.has(dbOf(url))) {
        throw Object.assign(new Error(`database "${dbOf(url)}" does not exist`), { code: '3D000' })
      }
      return []
    }
    const guarded = async (text: string, params: readonly unknown[]): Promise<unknown[]> => {
      if (/^\s*SELECT 1\b/i.test(text) && h.hangProbe.has(dbOf(url))) return new Promise<unknown[]>(() => {})
      if (h.holdBinding !== null && /FROM tenant_catalog WHERE tenant_id = \$1 OR slug = \$2/i.test(text)) {
        const hold = h.holdBinding
        h.holdBinding = null
        await hold()
      }
      try {
        return Promise.resolve(run(text, params))
      } catch (err) {
        return Promise.reject(err)
      }
    }
    const sql = ((strings: TemplateStringsArray | string, ...vals: unknown[]) => {
      const text = typeof strings === 'string' ? strings : strings.join(' ? ')
      return guarded(text, vals)
    }) as unknown as Record<string, unknown> & ((...a: unknown[]) => Promise<unknown[]>)
    sql.unsafe = (text: string, params?: unknown[]) => guarded(text, params ?? [])
    sql.end = (opts?: unknown) => {
      h.ended++
      h.endArgs.push({ db: dbOf(url), opts })
      const bounded = typeof (opts as { timeout?: unknown } | undefined)?.timeout === 'number'
      if (h.hangEnd.has(dbOf(url)) && !bounded) return new Promise<void>(() => {})
      return Promise.resolve()
    }
    sql.begin = async (fn: (tx: unknown) => Promise<unknown>) => fn(sql)
    return sql
  }
  return { default: factory }
})

// Imported AFTER vi.mock so the stand-in driver is in place.
const {
  storeFor,
  storeForExisting,
  listTenants,
  _resetTenantStoreForTests,
  _poolRegistryForTests,
  TenantNotProvisionedError,
  TenantDatabaseMissingError,
  TenantIdentityMismatchError,
} = await import('../src/tenant-store.ts')

const PREFIX = 'finance_test_'
const CONTROL_DB = PREFIX + 'control'
const OPTS = {
  // Never port 5432 - that is the LIVE Postgres on the staging host. The driver is mocked anyway.
  pgUrl: 'postgres://u:p@127.0.0.1:59999/postgres',
  dbPrefix: PREFIX,
} as const

const T = { id: 'e1000000-0000-4000-8000-0000000000e1', slug: 'bg-a' }
const TENANT_DB = PREFIX + T.slug

/** Every customer database created and every catalog row claimed so far (the control database aside). */
const creations = (): string[] =>
  h.log.filter((l) => (l.startsWith('CREATE DATABASE') && !l.endsWith(CONTROL_DB)) || l.startsWith('INSERT CATALOG'))

beforeEach(async () => {
  h.hangProbe.clear()
  h.hangEnd.clear()
  h.holdBinding = null
  await _resetTenantStoreForTests()
  h.databases.clear()
  h.catalog.length = 0
  h.log.length = 0
  h.ended = 0
  h.endArgs.length = 0
  // the control database exists: these tests are about the customer's own database
  h.databases.add(CONTROL_DB)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  h.hangProbe.clear()
  h.hangEnd.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('storeForExisting never creates', () => {
  it('a customer with no catalog row: refused, no catalog row and no database', async () => {
    await expect(storeForExisting(T, OPTS)).rejects.toBeInstanceOf(TenantNotProvisionedError)
    expect(creations()).toEqual([])
    expect(h.catalog).toEqual([])
    expect(h.databases.has(TENANT_DB)).toBe(false)
  })

  it('a catalog row whose database is gone: refused, the database is not re-created', async () => {
    h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
    await expect(storeForExisting(T, OPTS)).rejects.toBeInstanceOf(TenantDatabaseMissingError)
    expect(creations()).toEqual([])
    expect(h.databases.has(TENANT_DB)).toBe(false)
    expect(h.catalog).toHaveLength(1)
  })

  it('a pair the catalog binds differently: TenantIdentityMismatchError, nothing created', async () => {
    h.catalog.push({ tenant_id: T.id, slug: 'other-slug', db_name: PREFIX + 'other-slug' })
    await expect(storeForExisting(T, OPTS)).rejects.toBeInstanceOf(TenantIdentityMismatchError)
    expect(creations()).toEqual([])
  })

  it('a customer that exists (row and database): handed its pool, the same one again', async () => {
    h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
    h.databases.add(TENANT_DB)
    const first = await storeForExisting(T, OPTS)
    const second = await storeForExisting(T, OPTS)
    expect(second).toBe(first)
    expect(creations()).toEqual([])
  })

  it('a customer whose first request created the store: the background accessor attaches to it', async () => {
    const viaRequest = await storeFor(T, OPTS)
    expect(h.databases.has(TENANT_DB)).toBe(true)
    expect(h.catalog.map((r) => r.slug)).toEqual([T.slug])
    expect(await storeForExisting(T, OPTS)).toBe(viaRequest)
  })
})

describe('a pool outlives neither its catalog row nor its database', () => {
  it('the catalog row removed under a warm pool: refused and the pool ended', async () => {
    h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
    h.databases.add(TENANT_DB)
    await storeForExisting(T, OPTS)
    expect(_poolRegistryForTests.get(T.id)).toBeDefined()
    h.catalog.length = 0
    await expect(storeForExisting(T, OPTS)).rejects.toBeInstanceOf(TenantNotProvisionedError)
    // evicted from the registry itself (an end() count would also see the existence probe's admin pool)
    expect(_poolRegistryForTests.get(T.id)).toBeUndefined()
    expect(_poolRegistryForTests.keys()).not.toContain(T.id)
    expect(creations()).toEqual([])
    // and it stays refused: nothing re-creates the row
    await expect(storeForExisting(T, OPTS)).rejects.toBeInstanceOf(TenantNotProvisionedError)
    expect(h.catalog).toEqual([])
  })

  it('the database dropped under a warm pool: refused, the pool ended, nothing re-created', async () => {
    h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
    h.databases.add(TENANT_DB)
    await storeForExisting(T, OPTS)
    expect(_poolRegistryForTests.get(T.id)).toBeDefined()
    h.databases.delete(TENANT_DB)
    await expect(storeForExisting(T, OPTS)).rejects.toBeInstanceOf(TenantDatabaseMissingError)
    // evicted from the registry itself (an end() count would also see the existence probe's admin pool)
    expect(_poolRegistryForTests.get(T.id)).toBeUndefined()
    expect(_poolRegistryForTests.keys()).not.toContain(T.id)
    // the next tick meets a cold registry and is refused the same way, still without creating
    await expect(storeForExisting(T, OPTS)).rejects.toBeInstanceOf(TenantDatabaseMissingError)
    expect(creations()).toEqual([])
    expect(h.databases.has(TENANT_DB)).toBe(false)
  })

  it('a warm pool whose database is still there is kept and handed out again', async () => {
    h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
    h.databases.add(TENANT_DB)
    const sql = await storeForExisting(T, OPTS)
    expect(await storeForExisting(T, OPTS)).toBe(sql)
    expect(_poolRegistryForTests.get(T.id)).toBe(sql)
  })
})

describe('a warm pool whose probe fails while the database exists', () => {
  it('the error is rethrown and the pool is kept', async () => {
    h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
    h.databases.add(TENANT_DB)
    const sql = await storeForExisting(T, OPTS)
    // the pool's own probe fails (a dropped connection), yet the server still holds the database
    const failing = Object.assign(
      async (strings: TemplateStringsArray | string) => {
        if (String(strings).includes('SELECT 1')) {
          throw Object.assign(new Error('connection dropped'), { code: 'ECONNRESET' })
        }
        return []
      },
      { end: sql.end },
    )
    _poolRegistryForTests.set(T.id, failing as never, T.slug)
    await expect(storeForExisting(T, OPTS)).rejects.toMatchObject({ code: 'ECONNRESET' })
    expect(_poolRegistryForTests.get(T.id)).toBe(failing)
    expect(creations()).toEqual([])
  })
})

describe('a pool that failed its migrations', () => {
  it('is ended with a timeout, so a dead socket cannot hold the open', async () => {
    h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
    h.databases.add(TENANT_DB)
    // an empty manifest names no migration file: the open fails before any SQL, on the pool it just made
    await expect(storeForExisting(T, { ...OPTS, _overrideManifest: {} })).rejects.toThrow(/manifest/)
    // the pool of the customer database itself (not the admin or control connections)
    const ends = h.endArgs.filter((e) => e.db === TENANT_DB)
    expect(ends.length).toBeGreaterThan(0)
    expect(ends.every((e) => typeof (e.opts as { timeout?: unknown } | undefined)?.timeout === 'number')).toBe(true)
    expect(_poolRegistryForTests.get(T.id)).toBeUndefined()
  })
})

describe('a pass over the leaf catalog', () => {
  /** The production wiring: the catalog lister, then the store of each listed customer via storeForExisting. */
  const pass = async (
    seen: string[],
    list: () => Promise<{ id: string; slug: string }[]> = () => listTenants(OPTS),
  ): Promise<void> => {
    for (const tenant of await list()) {
      seen.push(tenant.slug)
      await storeForExisting(tenant, OPTS).catch(() => {})
    }
  }

  it('after the catalog row is removed a pass creates no database and no catalog row', async () => {
    await storeFor(T, OPTS) // the customer's first request
    expect(h.catalog).toHaveLength(1)
    // the customer is deleted (row first, then its database) after a pass listed it and the leaf restarted
    h.catalog.length = 0
    h.databases.delete(TENANT_DB)
    await _resetTenantStoreForTests()
    h.log.length = 0
    const seen: string[] = []
    await pass(seen, async () => [T])
    await pass(seen)
    expect(seen).toEqual([T.slug]) // only the stale listing reached the store; the catalog lists nobody
    expect(creations()).toEqual([])
    expect(h.catalog).toEqual([])
    expect(h.databases.has(TENANT_DB)).toBe(false)
  })

  it('a dropped database is not re-created by a pass after a leaf restart', async () => {
    await storeFor(T, OPTS)
    h.databases.delete(TENANT_DB) // dropped; the catalog row is still there
    await _resetTenantStoreForTests() // the restart: no warm pool is left to fail on its own
    h.log.length = 0
    const seen: string[] = []
    await pass(seen)
    await pass(seen)
    expect(seen.length).toBeGreaterThan(0)
    expect(creations()).toEqual([])
    expect(h.databases.has(TENANT_DB)).toBe(false)
  })

  it('a new active customer still gets its database on its first request, and is then listed', async () => {
    const seen: string[] = []
    await pass(seen)
    expect(seen).toEqual([]) // nothing listed yet: the pass does not conjure the customer
    await storeFor(T, OPTS)
    expect(h.databases.has(TENANT_DB)).toBe(true)
    await pass(seen)
    expect(seen).toContain(T.slug)
  })
})

describe('a background attach is bounded in time', () => {
  // postgres 3.4.9: a connection that closes with a query in flight leaves that query pending, so a plain
  // end() on the pool and a probe that lands on that connection never settle. Fake timers run the bounds out.
  const B = { id: 'e9000000-0000-4000-8000-0000000000e9', slug: 'bg-b' }
  const B_DB = PREFIX + B.slug
  const HUNG = Symbol('hung')

  /** Advance fake time until `p` settles; a call with no bound of its own runs the window out and yields HUNG. */
  async function within<R>(p: Promise<R>, windowMs = 60_000): Promise<R | typeof HUNG> {
    let done = false
    const watched = p.then(
      (v) => {
        done = true
        return v
      },
      (e: unknown) => {
        done = true
        throw e
      },
    )
    watched.catch(() => {})
    for (let t = 0; t < windowMs && !done; t += 1000) await vi.advanceTimersByTimeAsync(1000)
    return done ? watched : HUNG
  }

  const seed = (t: { id: string; slug: string }): void => {
    h.catalog.push({ tenant_id: t.id, slug: t.slug, db_name: PREFIX + t.slug })
    h.databases.add(PREFIX + t.slug)
  }

  /** The production wiring of a pass: each listed customer's store through storeForExisting, one failure never stops the rest. */
  const tick = async (tenants: { id: string; slug: string }[], reached: string[]): Promise<void> => {
    for (const tenant of tenants) {
      try {
        await storeForExisting(tenant, OPTS)
        reached.push(tenant.slug)
      } catch {
        /* skipped for this pass */
      }
    }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('a pool whose end() settles only with a timeout: the row removed under it still ends in bounded time', async () => {
    seed(T)
    await storeForExisting(T, OPTS)
    h.hangEnd.add(TENANT_DB)
    h.catalog.length = 0
    await expect(within(storeForExisting(T, OPTS))).rejects.toBeInstanceOf(TenantNotProvisionedError)
    expect(_poolRegistryForTests.get(T.id)).toBeUndefined()
    expect(creations()).toEqual([])
  })

  it('a pool whose end() settles only with a timeout: the database dropped under it still ends in bounded time', async () => {
    seed(T)
    await storeForExisting(T, OPTS)
    h.hangEnd.add(TENANT_DB)
    h.databases.delete(TENANT_DB)
    await expect(within(storeForExisting(T, OPTS))).rejects.toBeInstanceOf(TenantDatabaseMissingError)
    expect(_poolRegistryForTests.get(T.id)).toBeUndefined()
    expect(creations()).toEqual([])
  })

  it('a probe that never settles while the database exists: a lost connection, bounded, pool kept, logged', async () => {
    seed(T)
    const sql = await storeForExisting(T, OPTS)
    h.hangProbe.add(TENANT_DB)
    await expect(within(storeForExisting(T, OPTS))).rejects.toMatchObject({ code: 'TENANT_PROBE_TIMEOUT' })
    expect(_poolRegistryForTests.get(T.id)).toBe(sql)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(T.id))
    expect(creations()).toEqual([])
    expect(h.databases.has(TENANT_DB)).toBe(true)
  })

  it('a probe that never settles and the database is gone: refused as missing, pool evicted, nothing re-created', async () => {
    seed(T)
    await storeForExisting(T, OPTS)
    h.hangProbe.add(TENANT_DB)
    h.databases.delete(TENANT_DB)
    await expect(within(storeForExisting(T, OPTS))).rejects.toBeInstanceOf(TenantDatabaseMissingError)
    expect(_poolRegistryForTests.get(T.id)).toBeUndefined()
    expect(creations()).toEqual([])
    expect(h.databases.has(TENANT_DB)).toBe(false)
  })

  it('a pass reaches the next customer after one whose probe never settles', async () => {
    seed(T)
    seed(B)
    await storeForExisting(T, OPTS)
    await storeForExisting(B, OPTS)
    h.hangProbe.add(TENANT_DB)
    const reached: string[] = []
    expect(await within(tick([T, B], reached))).not.toBe(HUNG)
    expect(reached).toContain(B.slug)
    expect(reached).not.toContain(T.slug)
    expect(_poolRegistryForTests.get(B.id)).toBeDefined()
    expect(h.databases.has(B_DB)).toBe(true)
    expect(creations()).toEqual([])
  })

  it('a pool replaced while the check was running is not ended by it', async () => {
    seed(T)
    await storeForExisting(T, OPTS)
    let replacementEnded = 0
    const replacement = {
      end: (): Promise<void> => {
        replacementEnded++
        return Promise.resolve()
      },
    }
    // a request re-creates the pool while the background check is on the catalog lookup, and the row is gone
    h.holdBinding = async () => {
      h.catalog.length = 0
      _poolRegistryForTests.set(T.id, replacement as never, T.slug)
    }
    await expect(within(storeForExisting(T, OPTS))).rejects.toBeInstanceOf(TenantNotProvisionedError)
    expect(replacementEnded).toBe(0)
    expect(_poolRegistryForTests.get(T.id)).toBe(replacement)
  })
})
