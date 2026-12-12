// modules/vault/test/app.integration.test.ts
//
// The leaf built by the shipped factory buildApp(env), against real (customer, vault) databases
// t_<hex32>__vault on the scratch server, opened only through @gremion/tenant-store behind the
// schema gate:
//   A  provisioned and migrated        -> the pool
//   B  database exists, never migrated -> 503 schema_not_current (the leaf never migrates)
//   C  no database                     -> 404 tenant_not_provisioned (the leaf never creates one)
// plus the boot refusals: no module server url, an unusable one.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp, type VaultApp } from '../src/app.ts'
import { isRefusal } from '../src/store/tenant-db.ts'
import { COUNCIL, seedUnit } from './support/seed.ts'
import {
  connectAdmin,
  connectScratchDb,
  createEmptyDb,
  databaseNames,
  dropScratchDb,
  provisionLikeLifecycle,
  tenantVaultDb,
  type ScratchSql,
} from './support/scratch-pg.ts'
import { TENANT_A, TENANT_B, TENANT_C } from './support/tenants.ts'
import { leafRequest, startLeaf, stopLeaf, type RunningLeaf } from './support/leaf.ts'

const SECRET = randomBytes(18).toString('base64url')
const DB_A = tenantVaultDb(TENANT_A.id)
const DB_B = tenantVaultDb(TENANT_B.id)
const DB_C = tenantVaultDb(TENANT_C.id)

let admin: ScratchSql
let running: RunningLeaf
let leaf: VaultApp

beforeAll(async () => {
  admin = connectAdmin()
  await dropScratchDb(admin, DB_C)
  await provisionLikeLifecycle(admin, DB_A)
  await createEmptyDb(admin, DB_B)
  running = await startLeaf(SECRET)
  leaf = running.app
}, 60_000)

afterAll(async () => {
  await stopLeaf(running)
  if (admin) {
    await dropScratchDb(admin, DB_A)
    await dropScratchDb(admin, DB_B)
    await admin.end({ timeout: 5 })
  }
}, 60_000)

describe('buildApp', () => {
  it('refuses to build without GREMION_VAULT_PG_URL, naming the variable', () => {
    expect(() => buildApp({ INTERNAL_VAULT_SECRET: SECRET })).toThrow(/GREMION_VAULT_PG_URL is not set/)
  })

  it('refuses a module server url that does not resolve', () => {
    expect(() => buildApp({ GREMION_VAULT_PG_URL: 'not a url', INTERNAL_VAULT_SECRET: SECRET })).toThrow(/GREMION_VAULT_PG_URL is unusable/)
  })

  it('opens the database of the request tenant and no other', async () => {
    const a = await leaf.storeFor(TENANT_A)
    expect(isRefusal(a), JSON.stringify(a)).toBe(false)
    const own = connectScratchDb(DB_A, { max: 1 })
    try {
      await seedUnit(own, COUNCIL)
    } finally {
      await own.end({ timeout: 5 })
    }
    if (isRefusal(a)) throw new Error('unreachable')
    const [r] = await a<{ n: number }[]>`SELECT count(*)::int AS n FROM vault_unit`
    expect(r!.n).toBe(1)
  })

  it('answers 404 tenant_not_provisioned for a customer with no database, and creates none', async () => {
    const c = await leaf.storeFor(TENANT_C)
    expect(c).toMatchObject({ status: 404, code: 'tenant_not_provisioned' })
    expect(await databaseNames(admin)).not.toContain(DB_C)
  })

  it('answers 503 schema_not_current for a database that was never migrated, and does not migrate it', async () => {
    const b = await leaf.storeFor(TENANT_B)
    expect(b).toMatchObject({ status: 503, code: 'schema_not_current' })
    const probe = connectScratchDb(DB_B, { max: 1 })
    try {
      const [r] = await probe<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE schemaname = 'public'`
      expect(r!.n).toBe(0)
    } finally {
      await probe.end({ timeout: 5 })
    }
  })
})

describe('the running leaf', () => {
  it('answers /healthz with no tenant and no database', async () => {
    const r = await leafRequest(running, { as: null, method: 'GET', path: '/healthz', auth: false })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ status: 'ok' })
  })

  it('is 403 without the secret and 400 for a tenant id that is not a UUIDv7', async () => {
    expect((await leafRequest(running, { as: TENANT_A, method: 'GET', path: '/api/v1/nothing', secret: 'wrong' })).status).toBe(403)
    const v4 = { id: '11111111-1111-4111-8111-111111111111', slug: 'x' }
    expect((await leafRequest(running, { as: v4, method: 'GET', path: '/api/v1/nothing' })).status).toBe(400)
  })

  it('answers 404 for a path the leaf does not have', async () => {
    const r = await leafRequest(running, { as: TENANT_A, method: 'GET', path: '/api/v1/nothing' })
    expect(r.status).toBe(404)
  })
})
