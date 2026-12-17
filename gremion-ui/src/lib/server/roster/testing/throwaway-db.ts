// A throwaway database next to the integration database, for tests that need the kernel model (`idt.*`)
// with Row Level Security that actually binds (user management, U3). The integration connection is a
// superuser, which bypasses RLS: a test that proves "zero rows without the customer id" needs a
// database of its own and a NOBYPASSRLS role. Test code only.
//
// It creates and removes a database and a role on the server DATABASE_URL names, so it runs the
// no-truncate guard on every URL it derives, exactly like the other pg-backed suites.
import { randomBytes } from 'node:crypto'
import postgres from 'postgres'
import { assertNonProductionDbUrl } from '../../../../../tests/integration/assert-safe-test-db-url'

export interface ThrowawayDb {
  /** a superuser connection to the throwaway database (RLS does not bind it) */
  owner: postgres.Sql
  /** a connection whose session role is a NOLOGIN NOSUPERUSER NOBYPASSRLS role: RLS binds it. Granted nothing yet. */
  app: postgres.Sql
  /** the role's name, for GRANT statements */
  appRole: string
  dbName: string
  drop(): Promise<void>
}

/**
 * `adminUrl` is the integration suite's DATABASE_URL (the caller reads it: a test file may, a shipped helper may not).
 */
export async function createThrowawayDb(prefix: string, adminUrl: string): Promise<ThrowawayDb> {
  assertNonProductionDbUrl(adminUrl, 'DATABASE_URL')
  const run = randomBytes(6).toString('hex')
  const dbName = `${prefix}_test_${run}`
  const appRole = `${prefix}_test_app_${run}`
  const urlFor = (database: string) => {
    const u = new URL(adminUrl)
    u.pathname = `/${database}`
    assertNonProductionDbUrl(u.toString(), `DATABASE_URL (database ${database})`)
    return u.toString()
  }
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} })
  await admin.unsafe(`CREATE DATABASE ${dbName}`)
  await admin.unsafe(`CREATE ROLE ${appRole} NOLOGIN NOSUPERUSER NOBYPASSRLS`)
  const owner = postgres(urlFor(dbName), { max: 2, onnotice: () => {} })
  // max 1: the "no setting leaks to the next checkout" assertions need the same connection every time
  const app = postgres(urlFor(dbName), { max: 1, onnotice: () => {}, connection: { role: appRole } })
  return {
    owner,
    app,
    appRole,
    dbName,
    async drop() {
      await app.end({ timeout: 5 }).catch(() => {})
      await owner.end({ timeout: 5 }).catch(() => {})
      await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS ${appRole}`)
      await admin.end({ timeout: 5 })
    },
  }
}
