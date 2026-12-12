// modules/vault/test/schema.integration.test.ts
//
// The vault schema (migrations 001 to 003) on a real Postgres, migrated by the ONE runner as the
// lifecycle does it (owner role, then the app role's blanket grant), and accepted by the tenant
// store's schema gate through the leaf's own wiring (buildApp). The constraints that the rest of the
// module leans on are pinned here: a second wrap for one (unit, version, person), a wrap without its
// key tag, a version without its proof hash, a second open rotation of one unit, a client-supplied
// entry id taken twice.
import { createHash, randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp, MIGRATIONS_DIR, type VaultApp } from '../src/app.ts'
import {
  APP_ROLE,
  connectAdmin,
  connectScratchDb,
  dropScratchDb,
  leafPgUrl,
  provisionLikeLifecycle,
  tenantVaultDb,
  type ScratchSql,
} from './support/scratch-pg.ts'
import { ALICE, BOB, CAROL, COMMITTEE, COUNCIL, filler, keyIdOf, proofHashOf, proofOf, seedUnit, seedWrap, uuidN } from './support/seed.ts'
import { TENANT_A } from './support/tenants.ts'


const SECRET = randomBytes(18).toString('base64url')
const DB = tenantVaultDb(TENANT_A.id)

let admin: ScratchSql
let owner: ScratchSql
let app: ScratchSql
let applied: string[] = []
let leaf: VaultApp

/** The SQLSTATE of the statement's failure; fails the case when it was accepted. */
async function sqlstate(run: () => PromiseLike<unknown>): Promise<string> {
  try {
    await run()
  } catch (err) {
    return String((err as { code?: unknown }).code)
  }
  throw new Error('the statement was accepted, expected it to fail')
}

beforeAll(async () => {
  admin = connectAdmin()
  applied = await provisionLikeLifecycle(admin, DB)
  owner = connectScratchDb(DB, { max: 2, role: 'm_vault' })
  app = connectScratchDb(DB, { max: 2, role: APP_ROLE })
  leaf = buildApp({ GREMION_VAULT_PG_URL: leafPgUrl(), INTERNAL_VAULT_SECRET: SECRET }, { log: () => {} })
}, 60_000)

afterAll(async () => {
  await leaf?.close()
  await app?.end({ timeout: 5 })
  await owner?.end({ timeout: 5 })
  if (admin) {
    await dropScratchDb(admin, DB)
    await admin.end({ timeout: 5 })
  }
}, 60_000)

describe('the vault schema', () => {
  it('applies 001 to 003 through runMigrations and the schema gate accepts manifest.json', async () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    expect(files).toEqual(['001_init.sql', '002_access_log_survives_delete.sql', '003_vault_e2e_schema.sql'])
    expect(applied).toEqual(files)
    // the gate loads manifest.json when the leaf is built and compares the ledger of this database with it
    const pool = await leaf.storeFor(TENANT_A)
    expect('status' in pool, JSON.stringify(pool)).toBe(false)
  })

  it('creates the tables of the end-to-end schema', async () => {
    const rows = await owner<{ tablename: string }[]>`SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename LIKE 'vault\_%' ORDER BY tablename`
    expect(rows.map((r) => r.tablename)).toEqual(
      expect.arrayContaining([
        'vault_entry',
        'vault_key_store',
        'vault_log',
        'vault_member',
        'vault_member_wrap',
        'vault_parent_wrap',
        'vault_recovery',
        'vault_recovery_wrap',
        'vault_rotation',
        'vault_seed_wrap',
        'vault_unit',
        'vault_unit_version',
        'vault_user_key',
      ]),
    )
  })

  it('vault_member_wrap rejects a second wrap for one (unit, version, person) and a wrap without its key tag', async () => {
    await seedUnit(owner, COUNCIL)
    await seedWrap(owner, COUNCIL, ALICE)
    expect(await sqlstate(() => seedWrap(owner, COUNCIL, ALICE, { member: false }))).toBe('23505')
    expect(
      await sqlstate(
        () => owner`INSERT INTO vault_member_wrap (unit_id, version, user_id, key_id, wrap, granted_by)
                    VALUES (${COUNCIL}, 1, ${BOB}, ${keyIdOf(BOB)}, ${filler(1256, 1)}, ${ALICE})`,
      ),
    ).toBe('23502')
  })

  it('vault_unit_version rejects a row without proof_hash', async () => {
    expect(
      await sqlstate(
        () => owner`INSERT INTO vault_unit_version (unit_id, version, commitment, created_by) VALUES (${COUNCIL}, 2, ${filler(32, 5)}, ${ALICE})`,
      ),
    ).toBe('23502')
    // and a proof hash is what the leaf will compare: SHA-256 of the proof
    const [row] = await owner<{ proof_hash: Buffer }[]>`SELECT proof_hash FROM vault_unit_version WHERE unit_id = ${COUNCIL} AND version = 1`
    expect(row!.proof_hash.equals(proofHashOf(proofOf(COUNCIL, 1)))).toBe(true)
    expect(row!.proof_hash.equals(createHash('sha256').update(proofOf(COUNCIL, 1)).digest())).toBe(true)
  })

  it('vault_unit holds a unit once', async () => {
    expect(await sqlstate(() => seedUnit(owner, COUNCIL))).toBe('23505')
  })

  it('vault_entry rejects a duplicate client-supplied id and starts at revision 1', async () => {
    const id = uuidN(0xe01)
    await owner`INSERT INTO vault_entry (id, unit_id, version, overview, secret, created_by, updated_by)
                VALUES (${id}, ${COUNCIL}, 1, ${filler(300, 1)}, ${filler(300, 2)}, ${ALICE}, ${ALICE})`
    expect(
      await sqlstate(
        () => owner`INSERT INTO vault_entry (id, unit_id, version, overview, secret, created_by, updated_by)
                    VALUES (${id}, ${COUNCIL}, 1, ${filler(300, 3)}, ${filler(300, 4)}, ${ALICE}, ${ALICE})`,
      ),
    ).toBe('23505')
    const [row] = await owner<{ revision: number }[]>`SELECT revision FROM vault_entry WHERE id = ${id}`
    expect(row!.revision).toBe(1)
  })

  it('vault_rotation rejects a second row for one unit', async () => {
    await owner`INSERT INTO vault_rotation (unit_id, from_version, to_version, started_by) VALUES (${COUNCIL}, 1, 2, ${ALICE})`
    expect(
      await sqlstate(() => owner`INSERT INTO vault_rotation (unit_id, from_version, to_version, started_by) VALUES (${COUNCIL}, 1, 2, ${BOB})`),
    ).toBe('23505')
  })

  it('vault_recovery_wrap takes one row per council version, and one active recovery key', async () => {
    const [rec] = await owner<{ id: string }[]>`
      INSERT INTO vault_recovery (public_key, state, created_by) VALUES (${filler(1249, 9)}, 'active', ${ALICE}) RETURNING id`
    for (const v of [1, 2, 3]) {
      await owner`INSERT INTO vault_recovery_wrap (recovery_id, unit_version, wrap, pk_tag) VALUES (${rec!.id}, ${v}, ${filler(1256, 7)}, ${filler(32, 8)})`
    }
    expect(
      await sqlstate(() => owner`INSERT INTO vault_recovery_wrap (recovery_id, unit_version, wrap, pk_tag) VALUES (${rec!.id}, 2, ${filler(1256, 7)}, ${filler(32, 8)})`),
    ).toBe('23505')
    expect(
      await sqlstate(() => owner`INSERT INTO vault_recovery (public_key, state, created_by) VALUES (${filler(1249, 10)}, 'active', ${BOB})`),
    ).toBe('23505')
    // a replaced row keeps its dates and may stand beside the active one
    await owner`INSERT INTO vault_recovery (public_key, state, created_by, replaced_at) VALUES (${filler(1249, 11)}, 'replaced', ${BOB}, now())`
  })

  it('a member state and a log kind outside their lists are refused', async () => {
    expect(await sqlstate(() => owner`INSERT INTO vault_member (unit_id, user_id, state) VALUES (${COUNCIL}, ${CAROL}, 'pending')`)).toBe('23514')
    expect(await sqlstate(() => owner`INSERT INTO vault_log (actor, kind) VALUES (${ALICE}, 'made_up_kind')`)).toBe('23514')
  })

  it('the app role may read and write every table but holds no migration rights', async () => {
    await seedUnit(app, COMMITTEE, { parentId: COUNCIL })
    const [r] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM vault_unit`
    expect(r!.n).toBe(2)
    expect(await sqlstate(() => app.unsafe('CREATE TABLE vault_rogue (x int)'))).toBe('42501')
  })

  it('the kernel ids carry no foreign key into this database (a unit is a plain uuid)', async () => {
    const fks = await owner<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
                                              WHERE c.contype = 'f' AND t.relname LIKE 'vault\_%' AND t.relname NOT IN ('vault_item', 'access_log')`
    expect(fks[0]!.n).toBe(0)
  })
})

