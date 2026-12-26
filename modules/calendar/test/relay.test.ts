/**
 * Unit tests for services/calendar/src/relay.ts against a real outbox table.
 *
 * Covers what the sender is given for each row (the tenant id, the row's own id, type, time and payload) and
 * that a delivered row is not sent again. The delivery rules are in outbox-delivery.test.ts, the HTTP call in
 * packages/ports/src/http-audit-publisher.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import postgres from 'postgres'
import { storeFor, _resetTenantStoreForTests, type TenantRef } from '../src/tenant-store.ts'
import { enqueueOutbox } from '../src/outbox.ts'
import { runRelayPass } from '../src/relay.ts'
import type { AuditRow } from '@gremion/ports/http-audit-publisher'
import { requireEphemeralTestPgUrl, assertSafeTestEnv } from './support/pg-test-guard.ts'
import { fixtureId, provisionLifecycleDbs } from './support/scratch-pg.ts'

// ── fail-closed guard ─────────────────────────────────────────────────────────
const TEST_PG_URL = requireEphemeralTestPgUrl()
const TEST_DB_PREFIX = 'calendar_test_'
assertSafeTestEnv(TEST_PG_URL, TEST_DB_PREFIX)

// ── test tenant ───────────────────────────────────────────────────────────────
const RELAY_TENANT: TenantRef = {
  id: fixtureId('dddddddddddd'),
  slug: 'relaytest',
}
const TENANT_ID = RELAY_TENANT.id

// ── helpers ───────────────────────────────────────────────────────────────────
let admin: ReturnType<typeof postgres>
let sql: Awaited<ReturnType<typeof storeFor>>

async function dropTestDbs(pgSql: ReturnType<typeof postgres>): Promise<void> {
  const rows = await pgSql<{ datname: string }[]>`
    SELECT datname FROM pg_database
    WHERE datname LIKE 'calendar_test_%' OR datname ~ '^t_0192000000007000[0-9a-f]{16}__calendar$'
  `
  for (const { datname } of rows) {
    await pgSql.unsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${datname}' AND pid <> pg_backend_pid()`,
    )
    await pgSql.unsafe(`DROP DATABASE IF EXISTS "${datname}"`)
  }
}

beforeAll(async () => {
  admin = postgres(TEST_PG_URL, { max: 1, prepare: false })
  await dropTestDbs(admin)
  await provisionLifecycleDbs(TEST_PG_URL, [RELAY_TENANT.id])
  sql = await storeFor(RELAY_TENANT, { pgUrl: TEST_PG_URL, dbPrefix: TEST_DB_PREFIX, moduleUrl: TEST_PG_URL })
})

afterAll(async () => {
  await _resetTenantStoreForTests()
  await dropTestDbs(admin)
  await admin.end()
})

beforeEach(async () => {
  await sql`DELETE FROM outbox`
})

// ── relay ─────────────────────────────────────────────────────────────────────
/** A sender that keeps what it was given and answers each call with `delivery`. */
function app(delivery: 'delivered' | 'unavailable' = 'delivered') {
  const given: { tenant: string; row: AuditRow }[] = []
  return {
    given,
    send: async (tenant: string, row: AuditRow) => {
      given.push({ tenant, row })
      return { delivery, status: delivery === 'delivered' ? '200' : '503' }
    },
  }
}

describe('runRelayPass', () => {
  it('gives the sender the tenant id and the row: its own id, type, time and payload object', async () => {
    const id = await sql.begin(async (tx) => enqueueOutbox(tx as never, 'event.created', { n: 99, list: ['a'] }))
    const { given, send } = app()

    await expect(runRelayPass(sql, TENANT_ID, send)).resolves.toEqual({ ok: 1, failed: 0 })

    expect(given).toHaveLength(1)
    expect(given[0]!.tenant).toBe(TENANT_ID)
    expect(given[0]!.row).toMatchObject({ id, event_type: 'event.created', payload: { n: 99, list: ['a'] } })
    expect(given[0]!.row.created_at).toBeInstanceOf(Date)
  })

  it('sends a delivered row once, and one that was not taken again', async () => {
    await sql.begin(async (tx) => enqueueOutbox(tx as never, 'event.deleted', {}))
    const down = app('unavailable')
    const up = app()

    await runRelayPass(sql, TENANT_ID, down.send)
    await runRelayPass(sql, TENANT_ID, up.send)
    await runRelayPass(sql, TENANT_ID, up.send)

    expect(up.given.map((g) => g.row.id)).toEqual(down.given.map((g) => g.row.id))
    expect(up.given).toHaveLength(1)
  })
})
