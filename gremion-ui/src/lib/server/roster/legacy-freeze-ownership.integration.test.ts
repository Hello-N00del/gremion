// The roster fence (migration 0068) under the privilege layout a customer database really has: the
// earlier tables belong to the customer's OWNER role (provisioning applies the chain with the session
// role set to it), while files added later are applied by the app role itself (the boot fleet runs
// upgrades with the stored app URL, no role switch). The app role is a member of the owner role, the
// owner is not a member of the app role, so a table the later file creates (rollout_flag) belongs to
// the app role and the owner role has no privilege on it.
//
// The foreign-key cascade from org_units runs as the owner of the cascading table, and the BEFORE DELETE
// trigger fires inside it: the fence has to read the flag whatever role the cascade runs as. The other
// integration suites connect as a superuser and cannot see this, so this suite builds the split itself
// in a throwaway database and drives the writes as the app role.
//
// Runs under `pnpm test:integration` (DATABASE_URL names a throwaway test server).
import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isRosterFrozenError } from './cutover-lock'
import { createThrowawayDb, type ThrowawayDb } from './testing/throwaway-db'

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../migrations')
const LATER = ['0068_rollout_and_shadow.sql', '0069_audit_scope_index.sql']

let db: ThrowawayDb
let ownerRole = ''
let appRole = ''
const ids = { parent: crypto.randomUUID(), unit: crypto.randomUUID(), role: crypto.randomUUID() }

/** Runs `fn` in one transaction whose current role is `role` (a superuser connection, SET LOCAL ROLE: the role lasts for the transaction). */
async function asRole<T>(role: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return db.owner.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE ${role}`)
    return fn(tx)
  }) as Promise<T>
}

async function expectFrozen(label: string, run: () => Promise<unknown>) {
  let err: unknown
  try {
    await run()
  } catch (e) {
    err = e
  }
  expect(err, `${label} must raise roster_frozen`).toBeDefined()
  expect(isRosterFrozenError(err), `${label}: ${(err as Error)?.message}`).toBe(true)
}

async function applyFile(role: string, name: string) {
  const text = readFileSync(join(MIGRATIONS, name), 'utf8')
  await asRole(role, (tx) => tx.unsafe(text))
}

beforeAll(async () => {
  db = await createThrowawayDb('u3_own', process.env.DATABASE_URL ?? '')
  const run = randomBytes(4).toString('hex')
  ownerRole = `u3_own_o_${run}`
  appRole = `u3_own_a_${run}`
  await db.owner.unsafe(`CREATE ROLE ${ownerRole} NOLOGIN NOSUPERUSER NOBYPASSRLS`)
  await db.owner.unsafe(`CREATE ROLE ${appRole} NOLOGIN NOSUPERUSER NOBYPASSRLS`)
  await db.owner.unsafe(`GRANT ${ownerRole} TO ${appRole}`)
  await db.owner.unsafe(`GRANT CREATE, USAGE ON SCHEMA public TO ${ownerRole}, ${appRole}`)
  // an extension needs a superuser; a customer database has it before the chain runs
  await db.owner.unsafe('CREATE EXTENSION IF NOT EXISTS pgcrypto')
  // the chain before 0068, as the owner role (what provisioning does; the dev seeds are not part of a customer's chain)
  const files = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && !LATER.includes(f) && f < LATER[0]! && !/seed/.test(f))
    .sort()
  for (const f of files) await applyFile(ownerRole, f)
  // the files after it, as the app role: an upgrade
  for (const f of LATER) await applyFile(appRole, f)
}, 120_000)

afterAll(async () => {
  await db?.drop()
  // roles are cluster-wide: dropped after the database that held their objects
  if (ownerRole) {
    const a = postgres(process.env.DATABASE_URL ?? '', { max: 1, onnotice: () => {} })
    await a.unsafe(`DROP ROLE IF EXISTS ${appRole}`).catch(() => {})
    await a.unsafe(`DROP ROLE IF EXISTS ${ownerRole}`).catch(() => {})
    await a.end({ timeout: 5 })
  }
}, 60_000)

async function seed(tx: postgres.TransactionSql) {
  await tx`INSERT INTO org_units (id, name, kind, description) VALUES (${ids.parent}, 'Own parent', 'group', 'own-test')`
  await tx`INSERT INTO org_units (id, name, kind, description, parent_id) VALUES (${ids.unit}, 'Own unit', 'committee', 'own-test', ${ids.parent})`
  await tx`INSERT INTO committee_roles (id, org_unit_id, name) VALUES (${ids.role}, ${ids.unit}, 'Chair')`
  await tx`INSERT INTO role_assignment_history (role_id, user_keycloak_id, start_date, end_date, ended_reason)
           VALUES (${ids.role}, 'u-2', current_date - 30, current_date - 1, 'expired')`
}

describe('legacy roster freeze with split table ownership (owner role owns the roster tables, the app role owns rollout_flag)', () => {
  it('the layout under test is the split one: the roster tables belong to the owner role, rollout_flag to the app role, and the owner has no access to the flag', async () => {
    const rows = await db.owner<{ relname: string; owner: string }[]>`
      SELECT c.relname, pg_get_userbyid(c.relowner) AS owner FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('org_units', 'committee_roles', 'role_assignment_history', 'rollout_flag')`
    const by = Object.fromEntries(rows.map((r) => [r.relname, r.owner]))
    expect(by).toEqual({ org_units: ownerRole, committee_roles: ownerRole, role_assignment_history: ownerRole, rollout_flag: appRole })
    const [p] = await db.owner<{ ok: boolean }[]>`SELECT has_table_privilege(${ownerRole}, 'public.rollout_flag', 'SELECT') AS ok`
    expect(p!.ok).toBe(false)
  })

  it('while the flag has no kernel row, deleting an org unit that has a role and a history row succeeds (the cascade does not hit a privilege error)', async () => {
    await asRole(appRole, async (tx) => {
      await seed(tx)
      await tx`DELETE FROM org_units WHERE id = ${ids.unit}`
      const [left] = await tx`SELECT (SELECT count(*) FROM committee_roles WHERE id = ${ids.role})::int AS r, (SELECT count(*) FROM role_assignment_history WHERE role_id = ${ids.role})::int AS h`
      expect(left).toEqual({ r: 0, h: 0 })
      await tx`DELETE FROM org_units WHERE id = ${ids.parent}`
    })
  })

  it('after the flip the structure writer passes the cascading delete, and a direct delete on the cascading table, or a cascade without a writer, is still refused', async () => {
    await asRole(appRole, async (tx) => {
      await seed(tx)
      await tx`INSERT INTO rollout_flag (key, value) VALUES ('roster.source', 'kernel')`
    })
    try {
      await expectFrozen('direct delete on committee_roles as structure', () =>
        asRole(appRole, async (tx) => {
          await tx`SELECT set_config('gremion.roster_writer', 'structure', true)`
          await tx`DELETE FROM committee_roles WHERE id = ${ids.role}`
        }),
      )
      await expectFrozen('cascading delete with no writer', () => asRole(appRole, (tx) => tx`DELETE FROM org_units WHERE id = ${ids.unit}`))
      await asRole(appRole, async (tx) => {
        await tx`SELECT set_config('gremion.roster_writer', 'structure', true)`
        await tx`DELETE FROM org_units WHERE id = ${ids.unit}`
        const [left] = await tx`SELECT (SELECT count(*) FROM committee_roles WHERE id = ${ids.role})::int AS r, (SELECT count(*) FROM role_assignment_history WHERE role_id = ${ids.role})::int AS h`
        expect(left).toEqual({ r: 0, h: 0 })
      })
    } finally {
      // the flag goes first: with it gone the fence is inert and the leftovers can be removed
      await asRole(appRole, async (tx) => {
        await tx`DELETE FROM rollout_flag`
        await tx`DELETE FROM org_units WHERE id IN (${ids.unit}, ${ids.parent})`
      })
    }
  })
})
