/**
 * finance leaf: what storeFor does when first contact races (PG-free).
 *
 * The real-Postgres twin is tenant-store.first-contact.integration.test.ts: it proves that parallel
 * first requests succeed. This file pins the pieces that cannot be reached there, because the lock
 * makes them rare on a real server: a creator that took no lock (an older colour) loses or wins the
 * race at CREATE DATABASE or inside a migration file, and the error it causes must not reach the
 * caller as a 500.
 *
 * The `postgres` driver is replaced by an in-memory stand-in that records, in order, what each
 * connection did, and that can be told to fail the next CREATE DATABASE or migration statement with
 * a given error.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  databases: new Set<string>(),
  catalog: [] as { tenant_id: string; slug: string; db_name: string }[],
  /** Everything of interest, in order: `LOCK@<database>`, `CREATE DATABASE <name>`. */
  log: [] as string[],
  /** Errors the next CREATE DATABASE statements throw (one each). `alsoCreate`: the other creator won. */
  createFailures: [] as (Error & { alsoCreate?: boolean })[],
  /** Errors the next migration statements throw (one each, first file statement first). */
  migrationFailures: [] as Error[],
  /** How many migration failures were actually thrown. */
  migrationThrown: 0,
  /** One record per connection the code opened: which database, whether it took the session lock, whether it ended. */
  conns: [] as { db: string; locked: boolean; ended: boolean }[],
  /** When set, the next statement matching `pattern` waits for `release` after announcing itself. */
  gate: null as { pattern: RegExp; reached: () => void; release: Promise<void> } | null,
}))

vi.mock('postgres', () => {
  const dbOf = (url: string): string => new URL(url).pathname.slice(1)

  const factory = (url: string, _opts?: unknown) => {
    const conn = { db: dbOf(url), locked: false, ended: false }
    h.conns.push(conn)
    const run = (text: string, params: readonly unknown[]): unknown[] => {
      if (/SELECT count\(\*\) AS count FROM pg_database/i.test(text)) {
        return [{ count: h.databases.has(typeof params[0] === 'string' ? params[0] : '') ? '1' : '0' }]
      }
      if (/pg_advisory_lock\(/i.test(text)) {
        conn.locked = true
        h.log.push('LOCK@' + dbOf(url))
        return []
      }
      if (/pg_advisory_xact_lock\(/i.test(text)) {
        h.log.push('XLOCK@' + dbOf(url))
        return []
      }
      const lockTimeout = /^\s*SET LOCAL lock_timeout\s*=\s*(\d+)/i.exec(text)
      if (lockTimeout) {
        h.log.push(`LOCK_TIMEOUT=${lockTimeout[1]}@${dbOf(url)}`)
        return []
      }
      const create = /^\s*CREATE DATABASE "([^"]+)"/i.exec(text)
      if (create) {
        const failure = h.createFailures.shift()
        if (failure !== undefined) {
          if (failure.alsoCreate) h.databases.add(create[1]!)
          throw failure
        }
        h.databases.add(create[1]!)
        h.log.push(`CREATE DATABASE ${create[1]}`)
        return []
      }
      if (/FROM tenant_catalog WHERE tenant_id = \$1 OR slug = \$2/i.test(text)) {
        return h.catalog
          .filter((r) => r.tenant_id === params[0] || r.slug === params[1])
          .map(({ tenant_id, slug }) => ({ tenant_id, slug }))
      }
      if (/INSERT INTO tenant_catalog/i.test(text)) {
        const [id, slug, dbName] = params as [string, string, string]
        if (!h.catalog.some((r) => r.tenant_id === id || r.slug === slug)) {
          h.catalog.push({ tenant_id: id, slug, db_name: dbName })
        }
        return []
      }
      if (/CREATE TABLE IF NOT EXISTS (?!tenant_catalog)/i.test(text)) {
        const failure = h.migrationFailures.shift()
        if (failure !== undefined) {
          h.migrationThrown++
          throw failure
        }
        h.log.push('MIGRATE@' + dbOf(url))
      }
      return []
    }
    const guarded = (text: string, params: readonly unknown[]): Promise<unknown[]> => {
      const gate = h.gate
      if (gate !== null && gate.pattern.test(text)) {
        h.gate = null
        gate.reached()
        return gate.release.then(() => guarded(text, params))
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
    sql.end = () => {
      conn.ended = true
      if (conn.locked) h.log.push('UNLOCK@' + conn.db)
      return Promise.resolve()
    }
    sql.begin = async (fn: (tx: unknown) => Promise<unknown>) => fn(sql)
    return sql
  }
  return { default: factory }
})

// Imported AFTER vi.mock so the stand-in driver is in place.
const { storeFor, storeForExisting, TenantNotProvisionedError, TenantDatabaseMissingError, _resetTenantStoreForTests } =
  await import('../src/tenant-store.ts')

const PREFIX = 'finance_test_'
const CONTROL_DB = PREFIX + 'control'
const OPTS = {
  // Never port 5432 - that is the LIVE Postgres on the staging host. The driver is mocked anyway.
  pgUrl: 'postgres://u:p@127.0.0.1:59999/postgres',
  dbPrefix: PREFIX,
} as const

const T = { id: 'd1000000-0000-4000-8000-0000000000d1', slug: 'race-a' }
const TENANT_DB = PREFIX + T.slug

/** The connections to the customer's database that are pools, not the short-lived lock holder. */
const tenantPools = () => h.conns.filter((c) => c.db === TENANT_DB && !c.locked)

function pgError(code: string, message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, ...extra })
}

const duplicateDatabase = (): Error & { alsoCreate?: boolean } =>
  Object.assign(pgError('42P04', `database "${TENANT_DB}" already exists`), { alsoCreate: true })
const datnameIndexViolation = (): Error & { alsoCreate?: boolean } =>
  Object.assign(
    pgError('23505', 'duplicate key value violates unique constraint "pg_database_datname_index"', {
      constraint_name: 'pg_database_datname_index',
    }),
    { alsoCreate: true },
  )

beforeEach(async () => {
  await _resetTenantStoreForTests()
  h.databases.clear()
  h.catalog.length = 0
  h.log.length = 0
  h.createFailures.length = 0
  h.migrationFailures.length = 0
  h.migrationThrown = 0
  h.conns.length = 0
  h.gate = null
  // the control database exists: these tests are about the customer's own database
  h.databases.add(CONTROL_DB)
})

describe('CREATE DATABASE lost to another creator is not a failure', () => {
  it('42P04 (duplicate_database): the caller gets its pool', async () => {
    h.createFailures.push(duplicateDatabase())
    await expect(storeFor(T, OPTS)).resolves.toBeDefined()
    expect(h.databases.has(TENANT_DB)).toBe(true)
  })

  it('23505 on pg_database_datname_index (the message of the field report): the caller gets its pool', async () => {
    h.createFailures.push(datnameIndexViolation())
    await expect(storeFor(T, OPTS)).resolves.toBeDefined()
  })

  it('23505 on any other constraint is still a failure', async () => {
    h.createFailures.push(
      pgError('23505', 'duplicate key value violates unique constraint "tenant_catalog_slug_key"', {
        constraint_name: 'tenant_catalog_slug_key',
      }),
    )
    await expect(storeFor(T, OPTS)).rejects.toMatchObject({ code: '23505' })
  })

  it('a refused CREATE DATABASE (42501) is still a failure', async () => {
    h.createFailures.push(pgError('42501', 'permission denied to create database'))
    await expect(storeFor(T, OPTS)).rejects.toMatchObject({ code: '42501' })
  })

  it('55006 (template busy) is retried, then succeeds', async () => {
    h.createFailures.push(pgError('55006', 'source database "template1" is being accessed by other users'))
    await expect(storeFor(T, OPTS)).resolves.toBeDefined()
    expect(h.log).toContain(`CREATE DATABASE ${TENANT_DB}`)
  })
})

describe('CREATE DATABASE runs under the server-wide lock, and only when the database is missing', () => {
  it('the lock is taken on the maintenance database before the CREATE DATABASE', async () => {
    await storeFor(T, OPTS)
    const lock = h.log.indexOf('LOCK@postgres')
    const create = h.log.indexOf(`CREATE DATABASE ${TENANT_DB}`)
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(create).toBeGreaterThan(lock)
  })

  it('an existing database is opened without taking that lock', async () => {
    h.databases.add(TENANT_DB)
    await storeFor(T, OPTS)
    expect(h.log).not.toContain('LOCK@postgres')
    expect(h.log.filter((l) => l.startsWith('CREATE DATABASE'))).toEqual([])
  })

  it('the migrations run under a lock on the customer database: taken before, released after', async () => {
    await storeFor(T, OPTS)
    const lock = h.log.indexOf('LOCK@' + TENANT_DB)
    const firstMigration = h.log.indexOf('MIGRATE@' + TENANT_DB)
    const lastMigration = h.log.lastIndexOf('MIGRATE@' + TENANT_DB)
    const unlock = h.log.indexOf('UNLOCK@' + TENANT_DB)
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(firstMigration).toBeGreaterThan(lock)
    expect(unlock).toBeGreaterThan(lastMigration)
  })

  it('the lock is released when a migration fails', async () => {
    h.migrationFailures.push(pgError('42601', 'syntax error'))
    await expect(storeFor(T, OPTS)).rejects.toMatchObject({ code: '42601' })
    expect(h.log).toContain('UNLOCK@' + TENANT_DB)
    expect(h.conns.filter((c) => c.locked).every((c) => c.ended)).toBe(true)
  })
})

describe('concurrent first requests in one process share one flight', () => {
  it('N parallel storeFor calls create the database once and hand out one pool', async () => {
    const pools = await Promise.all(Array.from({ length: 6 }, () => storeFor(T, OPTS)))
    expect(new Set(pools).size).toBe(1)
    expect(h.log.filter((l) => l === `CREATE DATABASE ${TENANT_DB}`)).toHaveLength(1)
    expect(h.log.filter((l) => l === 'LOCK@' + TENANT_DB)).toHaveLength(1)
  })

  it('a failed flight is not cached: the next call starts again', async () => {
    h.createFailures.push(pgError('42501', 'permission denied to create database'))
    await expect(storeFor(T, OPTS)).rejects.toMatchObject({ code: '42501' })
    await expect(storeFor(T, OPTS)).resolves.toBeDefined()
  })
})

describe('a migration file that collides with a creator that took no lock', () => {
  it('42P07 once: retried, the caller gets its pool', async () => {
    h.migrationFailures.push(pgError('42P07', 'relation "x" already exists'))
    await expect(storeFor(T, OPTS)).resolves.toBeDefined()
    expect(h.migrationThrown).toBe(1)
  })

  it('"tuple concurrently updated" (XX000) once: retried', async () => {
    h.migrationFailures.push(pgError('XX000', 'tuple concurrently updated'))
    await expect(storeFor(T, OPTS)).resolves.toBeDefined()
  })

  it('23505 on a pg_ catalogue index once: retried', async () => {
    h.migrationFailures.push(
      pgError('23505', 'duplicate key value violates unique constraint "pg_type_typname_nsp_index"', {
        constraint_name: 'pg_type_typname_nsp_index',
      }),
    )
    await expect(storeFor(T, OPTS)).resolves.toBeDefined()
  })

  it('the retry is bounded: a collision that never clears fails after three attempts and ends the pool', async () => {
    for (let i = 0; i < 6; i++) h.migrationFailures.push(pgError('42P07', 'relation "x" already exists'))
    await expect(storeFor(T, OPTS)).rejects.toMatchObject({ code: '42P07' })
    expect(h.migrationThrown).toBe(3)
    // the customer's own pool: a connection to its database that never took the session lock
    const pools = tenantPools()
    expect(pools).toHaveLength(1)
    expect(pools[0]!.ended).toBe(true)
  })

  it('a pool handed out is still open', async () => {
    await storeFor(T, OPTS)
    const pools = tenantPools()
    expect(pools).toHaveLength(1)
    expect(pools[0]!.ended).toBe(false)
  })

  it('an error of the file itself (42601) is final, not retried', async () => {
    h.migrationFailures.push(pgError('42601', 'syntax error'), pgError('42601', 'syntax error'))
    await expect(storeFor(T, OPTS)).rejects.toMatchObject({ code: '42601' })
    expect(h.migrationThrown).toBe(1)
  })

  it('a unique violation of a USER table is final, not retried', async () => {
    h.migrationFailures.push(
      pgError('23505', 'duplicate key value violates unique constraint "budget_pkey"', {
        constraint_name: 'budget_pkey',
      }),
      pgError('23505', 'x', { constraint_name: 'budget_pkey' }),
    )
    await expect(storeFor(T, OPTS)).rejects.toMatchObject({ code: '23505' })
    expect(h.migrationThrown).toBe(1)
  })
})

describe('the control database is created under the same rules', () => {
  it('a missing control database lost to another creator (42P04) is not a failure', async () => {
    h.databases.delete(CONTROL_DB)
    h.createFailures.push(
      Object.assign(pgError('42P04', `database "${CONTROL_DB}" already exists`), { alsoCreate: true }),
    )
    // the stand-in only registers a database named in the failure's own CREATE statement
    await expect(storeFor(T, OPTS)).resolves.toBeDefined()
    expect(h.databases.has(TENANT_DB)).toBe(true)
  })

  it('the control database is created under the server-wide lock, before the customer database', async () => {
    h.databases.delete(CONTROL_DB)
    await storeFor(T, OPTS)
    const lock = h.log.indexOf('LOCK@postgres')
    const createControl = h.log.indexOf(`CREATE DATABASE ${CONTROL_DB}`)
    const createTenant = h.log.indexOf(`CREATE DATABASE ${TENANT_DB}`)
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(createControl).toBeGreaterThan(lock)
    expect(createTenant).toBeGreaterThan(createControl)
  })
})

describe('a background attach shares the flight of a first request', () => {
  it('storeForExisting during a first contact joins it and creates nothing itself', async () => {
    const first = storeFor(T, OPTS)
    const attach = storeForExisting(T, OPTS)
    const [pool, attached] = await Promise.all([first, attach])
    expect(attached).toBe(pool)
    expect(h.log.filter((l) => l === `CREATE DATABASE ${TENANT_DB}`)).toHaveLength(1)
  })
})

describe('a first request that arrives while a background attach is running', () => {
  /** The first catalog read of a customer: the attach is the only caller that gets this far on its own. */
  const CATALOG_READ = /FROM tenant_catalog WHERE tenant_id = \$1 OR slug = \$2/i

  /** Hold the next catalog read; `release()` lets it go. `reached` resolves once the attach is parked there. */
  function holdNextCatalogRead(): { reached: Promise<void>; release: () => void } {
    let release!: () => void
    let reached!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    const arrived = new Promise<void>((resolve) => (reached = resolve))
    h.gate = { pattern: CATALOG_READ, reached, release: released }
    return { reached: arrived, release }
  }

  /** Let every waiting caller run as far as it can without the gate opening. */
  const settleWaiters = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

  const settled = <R>(p: Promise<R>): Promise<{ value?: R; error?: unknown }> =>
    p.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )

  const createCount = () => h.log.filter((l) => l === `CREATE DATABASE ${TENANT_DB}`).length

  it('waits for the attach; when the attach finds no customer it goes on to create it, once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const gate = holdNextCatalogRead()
      const attach = settled(storeForExisting(T, OPTS))
      await gate.reached

      const request = storeFor(T, OPTS)
      await settleWaiters()
      // joined, not racing it: nothing has been claimed or created while the attach is still deciding
      expect(h.catalog).toEqual([])
      expect(createCount()).toBe(0)

      gate.release()
      const pool = await request
      expect((await attach).error).toBeInstanceOf(TenantNotProvisionedError)
      expect(pool).toBeDefined()
      expect(createCount()).toBe(1)
      expect(h.catalog).toHaveLength(1)
      // an expected refusal is not a warning
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('waits for the attach; when the attach finds a catalog row but no database it creates the database, without a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // a customer whose row is there and whose database is not: the second refusal of the attach
      h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
      const gate = holdNextCatalogRead()
      const attach = settled(storeForExisting(T, OPTS))
      await gate.reached

      const request = storeFor(T, OPTS)
      await settleWaiters()
      expect(createCount()).toBe(0)

      gate.release()
      const pool = await request
      expect((await attach).error).toBeInstanceOf(TenantDatabaseMissingError)
      expect(pool).toBeDefined()
      expect(createCount()).toBe(1)
      // an expected refusal is not a warning
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('waits for the attach; when the attach succeeds it gets the attach pool and creates nothing', async () => {
    h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
    h.databases.add(TENANT_DB)
    const gate = holdNextCatalogRead()
    const attach = settled(storeForExisting(T, OPTS))
    await gate.reached

    const request = storeFor(T, OPTS)
    await settleWaiters()
    expect(h.log.filter((l) => l === 'LOCK@' + TENANT_DB)).toHaveLength(0)

    gate.release()
    const pool = await request
    expect((await attach).value).toBe(pool)
    expect(createCount()).toBe(0)
    expect(tenantPools()).toHaveLength(1)
    expect(h.log.filter((l) => l === 'LOCK@' + TENANT_DB)).toHaveLength(1)
  })

  it('waits for the attach; when the attach fails for another reason it opens its own and says why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      h.catalog.push({ tenant_id: T.id, slug: T.slug, db_name: TENANT_DB })
      h.databases.add(TENANT_DB)
      h.migrationFailures.push(pgError('42601', 'syntax error in a migration file'))
      const gate = holdNextCatalogRead()
      const attach = settled(storeForExisting(T, OPTS))
      await gate.reached

      const request = storeFor(T, OPTS)
      await settleWaiters()
      gate.release()

      // the request is not failed by the attach's fault: it meets the customer on its own flight
      const pool = await request
      expect(pool).toBeDefined()
      expect((await attach).error).toMatchObject({ code: '42601' })
      expect(h.migrationThrown).toBe(1)
      // the attach's own pool was ended; the request's is open
      const pools = tenantPools()
      expect(pools).toHaveLength(2)
      expect(pools.filter((p) => !p.ended)).toHaveLength(1)
      // the swallowed fault is visible in the log, with its reason
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]![0]).toEqual(expect.stringContaining(T.slug))
      expect(warn.mock.calls[0]![0]).toEqual(expect.stringContaining('syntax error in a migration file'))
    } finally {
      warn.mockRestore()
    }
  })
})

describe('the control database bootstrap waits no longer than every other first-contact lock', () => {
  it('sets the lock timeout before it asks for the transaction lock on the control database', async () => {
    await storeFor(T, OPTS)
    const timeout = h.log.indexOf(`LOCK_TIMEOUT=30000@${CONTROL_DB}`)
    const lock = h.log.indexOf(`XLOCK@${CONTROL_DB}`)
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(timeout).toBeGreaterThanOrEqual(0)
    expect(timeout).toBeLessThan(lock)
  })
})
