// modules/handover/test/lifecycle.integration.test.ts
//
// The sealed snapshot on the REAL lifecycle (not the model in support/scratch-pg.ts): enableModule
// creates t_<tenant>__handover OWNER m_handover, migrates it as m_handover and grants DML to
// m_handover_app, in that order. Then, as the app role the leaf connects as:
//   - the blanket grant really has given back UPDATE and DELETE on the sealed tables,
//   - and the sealed tables are still sealed (the trigger's owner check), the three functions work,
//   - and the leaf's schema gate accepts the database the lifecycle left.
// The platform database is gremion_platform on the same throwaway scratch server (the lifecycle refuses any other name).
//
// The enable path of an operator, end to end on the real lifecycle: enableModule creates the database and applies
// 001-002, the leaf serves it, disableModule exports it under rp-hnd-record (pg_dump inside the scratch container; the
// export holds the track the leaf wrote), blocks it (the next request on every route answers 404
// tenant_not_provisioned), and enabling again unblocks it with the same track. The scratch container is
// HANDOVER_TEST_PG_CONTAINER, or the container that publishes the port of HANDOVER_TEST_PG_URL; a suite that finds
// neither FAILS (it never skips the half that proves the export).
import { randomBytes, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  disableModule,
  enableModule,
  migratePlatform,
  pgDumpExporter,
  type EnableGate,
  type LifecycleDeps,
  type LifecycleModule,
  type ModuleServer,
} from '@gremion/tenant-store/lifecycle'
import { buildApp } from '../src/app.ts'
import { isRefusal } from '../src/store/tenant-db.ts'
import { APP_ROLE, connectAdmin, connectScratchDb, dropScratchDb, OWNER_ROLE, PLATFORM_DB, scratchServerUrl, scratchServerUrlAs, tenantHandoverDb, type ScratchSql } from './support/scratch-pg.ts'
import { TENANT_A } from './support/tenants.ts'

const MODULE_SERVICE = 'handover-postgres'
const APP_PASSWORD = randomBytes(24).toString('base64url')
const OPERATOR = { kind: 'operator' as const, id: randomUUID() }
const USER_A = '11111111-1111-4111-8111-111111111111'

const HANDOVER_DIR = fileURLToPath(new URL('../', import.meta.url))
/** Inside the module; .scratch/ is gitignored. */
const EXPORT_DIR = fileURLToPath(new URL(`../.scratch/exports/${process.pid}/`, import.meta.url))

/** The scratch container: pg_dump and pg_restore run INSIDE it (the server's own major). */
function scratchContainer(): string {
  const named = process.env.HANDOVER_TEST_PG_CONTAINER
  if (named) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(named)) throw new Error('[lifecycle] HANDOVER_TEST_PG_CONTAINER is not a container name')
    return named
  }
  const port = new URL(scratchServerUrl()).port
  const found = spawnSync('docker', ['ps', '--filter', `publish=${port}`, '--format', '{{.Names}}'], { encoding: 'utf8' })
  const names = (found.stdout ?? '').split(/\r?\n/).filter((n) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(n))
  if (found.status !== 0 || names.length !== 1) {
    throw new Error('[lifecycle] no scratch container found: set HANDOVER_TEST_PG_CONTAINER (the container running HANDOVER_TEST_PG_URL); disableModule exports with pg_dump inside it')
  }
  return names[0]!
}

/** The lifecycle runs against the shipped module.json as it is; nothing is overridden. */
const moduleJson = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8')) as LifecycleModule['moduleJson']
const handoverModule: LifecycleModule = { id: 'handover', dir: HANDOVER_DIR, moduleJson }

let admin: ScratchSql
let platform: ScratchSql
const pools: ScratchSql[] = []
let deps: LifecycleDeps

/** Test-only allow fixture for the level-1 gate. */
const allowGate: EnableGate = async (_tenantId, moduleKey) => {
  const [r] = await platform<{ id: string }[]>`
    INSERT INTO plt.isolation_test_result (module_id, test_kind, passed, run_at, evidence_ref, release_tip_sha)
    SELECT module_id, 'cross_customer', true, now(), 'scratch-fixture:handover-lifecycle', ${'a'.repeat(40)}
      FROM plt.module WHERE module_key = ${moduleKey}
    RETURNING isolation_test_result_id::text AS id`
  if (!r) throw new Error(`[lifecycle] no plt.module row for ${moduleKey}`)
  return { isolationTestResultId: r.id, dpiaDecisionId: randomUUID() }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** The schema gate's verdict cache (packages/tenant-store schema-gate default TTL). */
const GATE_TTL_MS = 5000

async function failure(run: () => PromiseLike<unknown>): Promise<string> {
  try {
    await run()
  } catch (err) {
    return err instanceof Error ? err.message : JSON.stringify(err)
  }
  throw new Error('the statement was accepted, expected it to fail')
}

beforeAll(async () => {
  const container = scratchContainer()
  admin = connectAdmin()
  await dropScratchDb(admin, tenantHandoverDb(TENANT_A.id))
  await dropScratchDb(admin, PLATFORM_DB)
  await admin.unsafe(`CREATE DATABASE "${PLATFORM_DB}"`)
  platform = connectScratchDb(PLATFORM_DB, { max: 3 })
  await migratePlatform(platform, { releaseRef: 'dist-v0.0.1', log: () => {} })
  await platform`
    INSERT INTO plt.module (module_key, name, owning_context_code, toggleable, created_by_kind, updated_by_kind)
    VALUES ('handover', 'handover', 'hnd', true, 'system', 'system')`
  await platform`
    INSERT INTO plt.module_version (module_id, semver, retention_profile_default_id, created_by_kind, updated_by_kind)
    SELECT module_id, ${handoverModule.moduleJson.runtime.version}, ${handoverModule.moduleJson.runtime.export?.retentionProfile ?? 'rp-hnd-record'}, 'system', 'system'
      FROM plt.module WHERE module_key = 'handover'`

  const server: ModuleServer = {
    admin: admin as never,
    open(database, options) {
      const sql = connectScratchDb(database, { max: 2, ...(options?.role ? { role: options.role } : {}) })
      pools.push(sql)
      return sql as never
    },
  }
  deps = {
    platform: platform as never,
    server: (service) => {
      if (service !== MODULE_SERVICE) throw new Error(`[lifecycle] no module server ${service}`)
      return server
    },
    enableGate: allowGate,
    secrets: { appPassword: () => APP_PASSWORD },
    exporter: pgDumpExporter({
      pgDump: ['docker', 'exec', '-i', container, 'pg_dump'],
      pgRestore: ['docker', 'exec', '-i', container, 'pg_restore'],
      connection: (t) => {
        if (t.service !== MODULE_SERVICE) throw new Error(`[lifecycle] no container for ${t.service}`)
        return { args: ['-U', 'postgres', '-d', t.database] }
      },
    }),
    exportDir: EXPORT_DIR,
    releaseRef: 'dist-v0.0.1',
    log: () => {},
  }
}, 60_000)

afterAll(async () => {
  await Promise.all(pools.map((p) => p.end({ timeout: 5 }).catch(() => {})))
  await platform?.end({ timeout: 5 })
  if (admin) {
    await dropScratchDb(admin, tenantHandoverDb(TENANT_A.id))
    await dropScratchDb(admin, PLATFORM_DB)
    await admin.end({ timeout: 5 })
  }
  rmSync(EXPORT_DIR, { recursive: true, force: true })
}, 60_000)

describe('the sealed snapshot on the real lifecycle', () => {
  it('enableModule creates, migrates as the owner and grants the app role; the app role still cannot change a sealed row', async () => {
    const db = tenantHandoverDb(TENANT_A.id)
    const enabled = await enableModule(TENANT_A.id, handoverModule, OPERATOR, deps)
    expect(enabled).toMatchObject({ database: db, created: true, applied: ['001_init.sql', '002_snapshot_immutability.sql'], noop: false })

    const [owned] = await admin<{ owner: string }[]>`SELECT r.rolname AS owner FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE d.datname = ${db}`
    expect(owned!.owner).toBe(OWNER_ROLE)

    const app = connectScratchDb(db, { max: 2, user: APP_ROLE })
    try {
      // the lifecycle's blanket grant came AFTER migration 002's REVOKE, so the privileges are back
      for (const table of ['handover_snapshot', 'handover_snapshot_value', 'handover_snapshot_redaction']) {
        const [p] = await app<{ upd: boolean; del: boolean }[]>`SELECT has_table_privilege(current_user, ${table}, 'UPDATE') AS upd, has_table_privilege(current_user, ${table}, 'DELETE') AS del`
        expect(p, table).toEqual({ upd: true, del: true })
      }
      const [tableOwner] = await app<{ tableowner: string }[]>`SELECT tableowner FROM pg_tables WHERE tablename = 'handover_snapshot'`
      expect(tableOwner!.tableowner).toBe(OWNER_ROLE)

      const [t] = await app<{ id: string }[]>`INSERT INTO handover_track (key, name) VALUES ('lifecycle', 'Vorstand') RETURNING id`
      const [e] = await app<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id, state) VALUES (${t!.id}, ${USER_A}, 'HANDOFF') RETURNING id`
      const [s] = await app<{ id: string }[]>`INSERT INTO handover_snapshot (event_id, payload, content_hash) VALUES (${e!.id}, ${app.json({ v: 1 })}, 'h') RETURNING id`
      await app`INSERT INTO handover_snapshot_value (snapshot_id, path, value, salt) VALUES (${s!.id}, '/notes', 'Ordner im Schrank', 'salt')`

      expect(await failure(() => app`UPDATE handover_snapshot SET content_hash = 'x' WHERE id = ${s!.id}`)).toMatch(/handover_snapshot_immutable/)
      expect(await failure(() => app`UPDATE handover_snapshot SET payload = ${app.json({ x: 1 })} WHERE id = ${s!.id}`)).toMatch(/handover_snapshot_immutable/)
      expect(await failure(() => app`DELETE FROM handover_snapshot WHERE id = ${s!.id}`)).toMatch(/handover_snapshot_immutable/)
      expect(await failure(() => app`UPDATE handover_snapshot_value SET value = NULL WHERE snapshot_id = ${s!.id}`)).toMatch(/handover_snapshot_immutable/)
      expect(await failure(() => app`DELETE FROM handover_snapshot_value WHERE snapshot_id = ${s!.id}`)).toMatch(/handover_snapshot_immutable/)

      // the three functions work for the app role the lifecycle created
      await app`SELECT handover_finalize_snapshot(${s!.id}::uuid, 7, 'abc')`
      await app`SELECT handover_finalize_snapshot(${s!.id}::uuid, 7, 'abc')`
      expect(await failure(() => app`SELECT handover_finalize_snapshot(${s!.id}::uuid, 8, 'abc')`)).toMatch(/audit_mismatch/)
      await app`SELECT handover_redact_value(${s!.id}::uuid, '/notes', 'Auskunftsverlangen', ${USER_A})`
      const [v] = await app<{ value: string | null; salt: string | null }[]>`SELECT value, salt FROM handover_snapshot_value WHERE snapshot_id = ${s!.id}`
      expect(v).toEqual({ value: null, salt: null })
      const [n] = await app<{ n: string | number }[]>`SELECT handover_pseudonymise_redaction_actor(${USER_A}, 'erased-0001') AS n`
      expect(Number(n!.n)).toBe(1)
      const [snap] = await app<{ audit_log_id: string; payload: unknown }[]>`SELECT audit_log_id::text, payload FROM handover_snapshot WHERE id = ${s!.id}`
      expect(snap).toEqual({ audit_log_id: '7', payload: { v: 1 } })

      // additions are refused through the real grant order as well: a value after finalize, a redaction row by
      // hand, and a snapshot inserted with its audit anchor already set
      expect(await failure(() => app`INSERT INTO handover_snapshot_value (snapshot_id, path, value, salt) VALUES (${s!.id}, '/forged', 'v', 's')`)).toMatch(/handover_snapshot_immutable/)
      expect(await failure(() => app`INSERT INTO handover_snapshot_redaction (snapshot_id, path, reason, actor) VALUES (${s!.id}, '/notes', 'forged', ${USER_A})`)).toMatch(/handover_snapshot_immutable/)
      const [t2] = await app<{ id: string }[]>`INSERT INTO handover_track (key, name) VALUES ('lifecycle-2', 'Kassenwart') RETURNING id`
      const [e2] = await app<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id, state) VALUES (${t2!.id}, ${USER_A}, 'HANDOFF') RETURNING id`
      expect(
        await failure(() => app`INSERT INTO handover_snapshot (event_id, payload, content_hash, audit_log_id, audit_row_hash, finalized_at) VALUES (${e2!.id}, ${app.json({ v: 1 })}, 'h', 1, 'forged', now())`),
      ).toMatch(/handover_snapshot_immutable/)
    } finally {
      await app.end({ timeout: 5 })
    }
  }, 60_000)

  it("the leaf's schema gate accepts the database the lifecycle left, and the leaf connects as the app role only", async () => {
    const leaf = buildApp({ GREMION_HANDOVER_PG_URL: scratchServerUrlAs(APP_ROLE, APP_PASSWORD), INTERNAL_HANDOVER_SECRET: 'lifecycle-secret' })
    try {
      const sql = await leaf.storeFor(TENANT_A)
      expect(isRefusal(sql)).toBe(false)
      if (isRefusal(sql)) return
      const [who] = await sql<{ usr: string }[]>`SELECT current_user AS usr`
      expect(who!.usr).toBe(APP_ROLE)
      const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_track`
      expect(row!.n).toBeGreaterThanOrEqual(0)
    } finally {
      await leaf.close()
    }
  }, 60_000)

  it('disableModule exports the database under rp-hnd-record and blocks it (the next request is 404 tenant_not_provisioned), and enabling again brings the same track back', async () => {
    const SECRET = 'lifecycle-secret'
    const leaf = buildApp({ GREMION_HANDOVER_PG_URL: scratchServerUrlAs(APP_ROLE, APP_PASSWORD), INTERNAL_HANDOVER_SECRET: SECRET })
    await new Promise<void>((resolve) => leaf.server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(leaf.server.address() as AddressInfo).port}/api/v1`
    const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const res = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}units=&admin=1`, {
        method,
        headers: {
          'x-internal-auth': SECRET,
          'x-tenant-id': TENANT_A.id,
          'x-tenant-slug': TENANT_A.slug,
          'x-actor-id': USER_A,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const text = await res.text()
      return { status: res.status, body: text ? JSON.parse(text) : null }
    }
    try {
      // the module is enabled by the first test; a track written through the leaf is what has to survive the round trip
      const created = await call('POST', '/tracks', { name: 'Lifecycle-Referat' })
      expect(created.status, JSON.stringify(created.body)).toBe(201)
      const trackId = created.body.data.id as string
      expect((await call('GET', `/tracks/${trackId}`)).status).toBe(200)

      // let the schema gate's verdict lapse and refresh it, so the request after the disable runs on a cached ok verdict
      await sleep(GATE_TTL_MS + 200)
      const t0 = Date.now()
      expect((await call('GET', '/tracks')).status).toBe(200)

      const disabled = await disableModule(TENANT_A.id, handoverModule, OPERATOR, deps)
      expect(disabled).toMatchObject({ database: tenantHandoverDb(TENANT_A.id), dropped: false, blocked: true, noop: false })
      expect(disabled.export?.bytes).toBeGreaterThan(0)
      // the export is taken under the profile the module declares, and holds the track the leaf wrote
      expect(moduleJson.runtime.export?.retentionProfile).toBe('rp-hnd-record')
      const [version] = await platform<{ retention_profile_default_id: string }[]>`
        SELECT v.retention_profile_default_id FROM plt.module_version v JOIN plt.module m ON m.module_id = v.module_id WHERE m.module_key = 'handover'`
      expect(version!.retention_profile_default_id).toBe('rp-hnd-record')
      const restored = spawnSync('docker', ['exec', '-i', scratchContainer(), 'pg_restore', '--data-only', '--table=handover_track', '-f', '-'], {
        input: readFileSync(disabled.export!.path),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
      expect(restored.status, restored.stderr).toBe(0)
      expect(restored.stdout, 'the export of t_<tenant>__handover must contain the track the leaf wrote').toContain('Lifecycle-Referat')
      const [canConnect] = await admin<{ can: boolean }[]>`SELECT has_database_privilege(${APP_ROLE}, ${tenantHandoverDb(TENANT_A.id)}, 'CONNECT') AS can`
      expect(canConnect?.can).toBe(false)

      // the very next request, on every kind of route, is 404 tenant_not_provisioned
      const firstAt = Date.now()
      const after = [
        await call('GET', '/tracks'),
        await call('GET', `/tracks/${trackId}`),
        await call('GET', '/events'),
        await call('POST', '/tracks', { name: 'Nach dem Abschalten' }),
        await call('GET', `/snapshots/${randomUUID()}`),
      ]
      expect(firstAt - t0, 'the disable outlasted the gate TTL: the cached-verdict path was not exercised').toBeLessThan(GATE_TTL_MS)
      expect(after.map((r) => r.status)).toEqual([404, 404, 404, 404, 404])
      for (const r of after) expect(r.body).toEqual({ success: false, error: 'tenant_not_provisioned' })

      // switched on again within the 30 days: unblocked, the same track
      await sleep(GATE_TTL_MS + 200)
      const again = await enableModule(TENANT_A.id, handoverModule, OPERATOR, deps)
      expect(again).toMatchObject({ database: tenantHandoverDb(TENANT_A.id), noop: false })
      const back = await call('GET', `/tracks/${trackId}`)
      expect(back.status).toBe(200)
      expect(back.body.data.name).toBe('Lifecycle-Referat')
      const [canAgain] = await admin<{ can: boolean }[]>`SELECT has_database_privilege(${APP_ROLE}, ${tenantHandoverDb(TENANT_A.id)}, 'CONNECT') AS can`
      expect(canAgain?.can).toBe(true)
    } finally {
      await leaf.close()
    }
  }, 120_000)
})
