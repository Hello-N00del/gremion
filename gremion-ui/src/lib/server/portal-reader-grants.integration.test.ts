/**
 * B4a Task 3, adapted to TASK-054's result (TASK-028): the anonymous portal's
 * reader role holds SELECT on EXACTLY what the portal reads, and on the released
 * copy of resolutions of 0075, proven in a real Postgres, one scratch database
 * per case -- created and dropped by this file.
 *
 *   1. content-OFF (the kernel chain alone) completes, and gremion_public_reader
 *      holds SELECT on exactly {org_units, portal_resolutions, protocols}: none
 *      of calendar_events, event_recurrence, protocol_internal,
 *      protocol_resolutions, resolution_challenges (catalog AND a live SET ROLE
 *      probe);
 *   2. 058 still ABORTS on a missing required table;
 *   3. content-ON (the chain plus modules/content 1200) gives a news_posts the
 *      reader can actually SELECT;
 *   4. of org_units and protocols the reader sees the ROWS the portal shows,
 *      and every other role keeps every row. Proven with a customer database's
 *      ownership (a NOBYPASSRLS owner role, the app role a member of it), both
 *      for an upgrade (the file applied by the app role over existing rows) and
 *      for a new database (the whole chain applied by the owner);
 *   5. in both layouts, of those two tables and of portal_resolutions the reader
 *      reads the COLUMNS granted and no other: the portal's own query texts (read
 *      from gremion-public/src/lib/server/public-db.ts, not copied) answer as the
 *      reader, every other column is refused, and the app role keeps every column;
 *   6. in both layouts, 0075: the reader sees the released resolutions of
 *      published minutes of visible units and never the internal part of the
 *      minutes; the released copy is accepted only as a true copy of a resolution
 *      that may be public, and is no row for the reader from the moment that
 *      resolution is internal or no longer the same; standing and pointers change
 *      and rows go without the check of the copy; and the default export holds
 *      the internal part and the released copy.
 *
 * DESTRUCTIVE: it CREATEs and DROPs databases on the server DATABASE_URL names.
 * So, like every truncating or dropping harness, it runs the no-truncate guard
 * itself at import -- before any connection, not relying on setupFiles -- and
 * again on every URL it derives (spec B section 6). Run it with:
 *   GREMION_PRODUCTION_STACK=none pnpm vitest run --config vitest.integration.config.ts \
 *     src/lib/server/portal-reader-grants.integration.test.ts
 *
 * PORTAL_GRANT_PROOF_058 replaces 058's bytes with another file -- only for the
 * watched-RED drill against the pre-TASK-054 058 (`git show fa99132:...`).
 * PORTAL_GRANT_PROOF_OMIT=<basename> leaves one kernel file out of the chain,
 * the watched-RED drill of cases 4 (0071_public_reader_rows.sql), 5
 * (0072_public_reader_columns.sql) and 6
 * (0075_portal_resolutions_and_internal_minutes.sql).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import postgres from 'postgres'
import { connectExportReader, ensureExportReader, exportTenant, retireExportReader } from '@gremion/tenant-store/export'
import { assertNonProductionDbUrl } from '../../../tests/integration/assert-safe-test-db-url'

assertNonProductionDbUrl(process.env.DATABASE_URL ?? '', 'DATABASE_URL')

const UI_ROOT = path.resolve(__dirname, '..', '..', '..')
const MIGRATIONS = path.join(UI_ROOT, 'migrations')
const CONTENT_1200 = path.resolve(UI_ROOT, '..', 'modules', 'content', 'app', 'migrations', '1200_content_news_posts.sql')
const READER = 'gremion_public_reader'
const EXACT_READ_SET = ['org_units', 'portal_resolutions', 'protocols']
const PORTAL_DB_SOURCE = path.resolve(UI_ROOT, '..', 'gremion-public', 'src', 'lib', 'server', 'public-db.ts')
const MUST_NOT_READ = ['calendar_events', 'event_recurrence', 'protocol_internal', 'protocol_resolutions', 'resolution_challenges']

/** The same server and user as the (guarded) DATABASE_URL, another database. */
function sameServer(db: string): string {
  const u = new URL(process.env.DATABASE_URL as string)
  u.pathname = `/${db}`
  return u.toString()
}

/** A scratch database URL -- guarded again, and its name carries "test". */
function urlFor(db: string): string {
  const url = sameServer(db)
  assertNonProductionDbUrl(url, `DATABASE_URL (database ${db})`)
  return url
}

/**
 * The maintenance connection that CREATEs and DROPs the scratch databases. Not
 * re-guarded on purpose: it is the server and credentials of DATABASE_URL,
 * which the guard judged at import, and only the database name differs. The
 * loopback test-name convention is about which database a harness TRUNCATES;
 * run through it, `postgres` (the maintenance database) would refuse the
 * documented fixture. This connection only ever drops the databases this file
 * created, by the names it recorded.
 */
function adminUrl(): string {
  return sameServer('postgres')
}

/** The kernel chain, sorted, seeds skipped -- what db.ts runs with seeds off. */
function kernelChain(): Array<{ name: string; sql: string }> {
  const override = process.env.PORTAL_GRANT_PROOF_058
  const omit = process.env.PORTAL_GRANT_PROOF_OMIT
  return readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && !f.endsWith('_seed.sql') && f !== omit)
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(
        name === '0058_public_reader_grants.sql' && override ? override : path.join(MIGRATIONS, name),
        'utf8',
      ),
    }))
}

const RUN = `${process.pid}_${Math.random().toString(36).slice(2, 8)}`
const created: string[] = []
const createdRoles: string[] = []
let admin: postgres.Sql
let createdRole = false

const connect = (database: string): postgres.Sql => postgres(urlFor(database), { max: 1, onnotice: () => {} })

async function scratchDb(label: string, owner?: string): Promise<postgres.Sql> {
  const name = `portal_grants_test_${label}_${RUN}`
  await admin.unsafe(`CREATE DATABASE ${name}${owner ? ` OWNER ${owner}` : ''}`)
  created.push(name)
  return connect(name)
}

async function applyAll(sql: postgres.Sql, files: Array<{ name: string; sql: string }>): Promise<void> {
  for (const f of files) {
    try {
      await sql.unsafe(f.sql)
    } catch (e) {
      throw new Error(`${f.name}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

/** Every relation in `public` the reader may SELECT in, whole or by column, sorted. */
async function readable(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ relname: string }[]>`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m','p')
      AND has_any_column_privilege(${READER}, c.oid, 'SELECT')
    ORDER BY c.relname`
  return rows.map((r) => r.relname)
}

/** Runs a SELECT as the reader; resolves to the error message, or null. */
async function selectAsReader(sql: postgres.Sql, table: string): Promise<string | null> {
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${READER}`)
      await tx.unsafe(`SELECT 1 FROM public.${table} LIMIT 1`)
    })
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

beforeAll(async () => {
  admin = postgres(adminUrl(), { max: 1, onnotice: () => {} })
  const [{ exists }] = await admin<{ exists: boolean }[]>`
    SELECT EXISTS (SELECT FROM pg_roles WHERE rolname = ${READER}) AS exists`
  if (!exists) {
    // Mirrors docker/postgres/init-databases.sh: the role the portal logs in as.
    await admin.unsafe(`CREATE ROLE ${READER} NOLOGIN`)
    createdRole = true
  }
})

afterAll(async () => {
  if (!admin) return
  // Every step is attempted even when an earlier one fails; the first error is
  // re-thrown at the end so a failed cleanup is never silent.
  const errors: unknown[] = []
  for (const name of created) {
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    } catch (e) {
      errors.push(e)
    }
  }
  // roles are cluster-wide: dropped after the databases that held their objects
  for (const role of createdRoles) {
    try {
      await admin.unsafe(`DROP ROLE IF EXISTS ${role}`)
    } catch (e) {
      errors.push(e)
    }
  }
  try {
    if (createdRole) {
      // Only when THIS file created the role: every grant it holds was made
      // here. 008 grants CONNECT on a database by fixed name (`gremion`), i.e.
      // outside the scratch database, and a database-level grant blocks DROP ROLE.
      const dbs = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datacl::text LIKE ${'%' + READER + '=%'}`
      for (const { datname } of dbs) {
        await admin.unsafe(`REVOKE ALL ON DATABASE "${datname.replace(/"/g, '""')}" FROM ${READER}`)
      }
      await admin.unsafe(`DROP ROLE IF EXISTS ${READER}`)
    }
  } catch (e) {
    errors.push(e)
  }
  await admin.end()
  if (errors.length > 0) throw errors[0]
})

describe('portal reader grants (B4a Task 3 on the TASK-054 result)', () => {
  it('content-OFF: the kernel chain completes and the reader reads exactly {org_units, portal_resolutions, protocols}', async () => {
    const sql = await scratchDb('off')
    try {
      const chain = kernelChain()
      expect(chain.length).toBeGreaterThanOrEqual(28) // vacuity floor (fresh-init-proof.sh)
      await applyAll(sql, chain)
      expect(await readable(sql)).toEqual(EXACT_READ_SET)
      for (const t of MUST_NOT_READ) {
        const [{ exists }] = await sql<
          { exists: boolean }[]
        >`SELECT to_regclass(${'public.' + t}) IS NOT NULL AS exists`
        expect(exists, `${t} exists (else the negative below is vacuous)`).toBe(true)
        expect(await selectAsReader(sql, t), t).toMatch(/permission denied/)
      }
      for (const t of EXACT_READ_SET) expect(await selectAsReader(sql, t), t).toBeNull()
      const [{ n }] = await sql<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM to_regclass('public.news_posts') r WHERE r IS NOT NULL`
      expect(n, 'content-OFF creates no news_posts').toBe(0)
    } finally {
      await sql.end()
    }
  }, 120_000)

  it('058 still aborts when a table it requires is missing', async () => {
    const sql = await scratchDb('missing')
    try {
      await sql.unsafe('CREATE TABLE protocols (id int)') // org_units deliberately absent
      const m058 = kernelChain().find((f) => f.name === '0058_public_reader_grants.sql')
      expect(m058).toBeDefined()
      await expect(applyAll(sql, [m058!])).rejects.toThrow(/do not exist: org_units/)
      expect(await readable(sql)).toEqual([])
    } finally {
      await sql.end()
    }
  }, 60_000)

  it('content-ON: 1200 after the kernel chain gives a news_posts the reader can SELECT', async () => {
    const sql = await scratchDb('on')
    try {
      await applyAll(sql, [
        ...kernelChain(),
        {
          name: '1200_content_news_posts.sql',
          sql: readFileSync(CONTENT_1200, 'utf8'),
        },
      ])
      expect(await readable(sql)).toEqual([...EXACT_READ_SET, 'news_posts'].sort())
      expect(await selectAsReader(sql, 'news_posts')).toBeNull()
    } finally {
      await sql.end()
    }
  }, 120_000)
})

/** The kernel file that limits the reader to the rows the portal shows. */
const ROWS_FROM = '0071_'

const OPEN_UNIT = '00000000-0000-4000-8000-000000000001'
const CLOSED_UNIT = '00000000-0000-4000-8000-000000000002'
const DRAFT = '00000000-0000-4000-8000-000000000101'
const SUBMITTED = '00000000-0000-4000-8000-000000000102'
const PUBLISHED = '00000000-0000-4000-8000-000000000103'
const PUBLISHED_CLOSED_UNIT = '00000000-0000-4000-8000-000000000104'
const ALL_UNITS = [OPEN_UNIT, CLOSED_UNIT]
const ALL_PROTOCOLS = [DRAFT, SUBMITTED, PUBLISHED, PUBLISHED_CLOSED_UNIT]

/**
 * The columns the reader holds: of org_units and protocols those the portal's queries select,
 * filter and sort by (0072); of portal_resolutions those 0075 grants.
 */
const PORTAL_COLUMNS = {
  org_units: ['created_at', 'description', 'id', 'name', 'parent_id', 'visibility'],
  protocols: [
    'body_html',
    'committee_id',
    'created_at',
    'id',
    'meeting_date',
    'pdf_nextcloud_path',
    'status',
    'title',
  ],
  portal_resolutions: [
    'number',
    'protocol_id',
    'resolution_id',
    'result',
    'revisit_kind',
    'revisits',
    'sequence_nr',
    'standing',
    'standing_by',
    'text',
  ],
}
/** Columns that must be among the refused ones (else the refusals below could be empty). */
const INTERNAL_COLUMNS = {
  org_units: ['kind'],
  protocols: ['approval_poll_id', 'approved_by', 'created_by', 'nextcloud_draft_path', 'revision_notes', 'submitted_by'],
  portal_resolutions: ['released_at'],
}

async function columnsOf(sql: postgres.Sql, table: string): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    SELECT attname::text AS name FROM pg_attribute
    WHERE attrelid = ${'public.' + table}::regclass AND attnum > 0 AND NOT attisdropped`
  return rows.map((r) => r.name).sort()
}

/**
 * The tagged `sql` templates of the portal's query module, in file order. The
 * module is read, not imported: it builds with the portal app's own config.
 * The count of SELECTs guards that no query is written in another way.
 */
function portalQueries(): { absent: string; list: string; byId: string; committees: string } {
  const source = readFileSync(PORTAL_DB_SOURCE, 'utf8')
  const code = source.split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n')
  const templates = [...code.matchAll(/(?:\bsql|getPublicDb\(\))<[^>]*>`([^`]*)`/g)].map((m) => m[1]!)
  const selects = (text: string) => text.match(/\bSELECT\b/gi)?.length ?? 0
  expect(templates, 'a query added to public-db.ts has to be run here too').toHaveLength(4)
  expect(selects(templates.join('\n'))).toBe(selects(code))
  const [absent, list, byId, committees] = templates as [string, string, string, string]
  return { absent, list, byId, committees }
}

/** One of those templates, run with its `${name}` places bound as parameters. */
async function runPortalQuery(
  tx: postgres.TransactionSql,
  template: string,
  values: Record<string, string | number | null> = {},
): Promise<postgres.Row[]> {
  const params: Array<string | number | null> = []
  const text = template.replace(/\$\{(\w+)\}/g, (_, name: string) => {
    if (!(name in values)) throw new Error(`no value for \${${name}} of a portal query`)
    params.push(values[name]!)
    return `$${params.length}`
  })
  return [...(await tx.unsafe(text, params))]
}

/** Thrown to roll a transaction back after its assertions have passed. */
const ROLLBACK = new Error('rollback')

/** `fn` in one transaction as `role` (null: the superuser connection itself). */
async function asRole<T>(
  sql: postgres.Sql,
  role: string | null,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    if (role) await tx.unsafe(`SET LOCAL ROLE ${role}`)
    return fn(tx)
  }) as Promise<T>
}

async function idsIn(tx: postgres.TransactionSql, table: 'org_units' | 'protocols'): Promise<string[]> {
  const rows = await tx.unsafe<{ id: string }[]>(`SELECT id FROM public.${table} ORDER BY id`)
  return rows.map((r) => r.id)
}

/** `fn` as `role` in a transaction that is rolled back once its assertions have passed. */
async function rolledBack(
  sql: postgres.Sql,
  role: string | null,
  fn: (tx: postgres.TransactionSql) => Promise<void>,
): Promise<void> {
  await expect(
    asRole(sql, role, async (tx) => {
      await fn(tx)
      throw ROLLBACK
    }),
  ).rejects.toBe(ROLLBACK)
}

const RES_PASSED = '00000000-0000-4000-8000-000000000301'
const RES_REJECTED = '00000000-0000-4000-8000-000000000302'
const RES_CLOSED_UNIT = '00000000-0000-4000-8000-000000000303'
const RES_DRAFT = '00000000-0000-4000-8000-000000000304'
const RES_SUBMITTED = '00000000-0000-4000-8000-000000000305'
const RES_INTERNAL = '00000000-0000-4000-8000-000000000306'
const RES_UNKNOWN = '00000000-0000-4000-8000-000000000399'

/** A released copy of a resolution: the columns the guard of 0075 compares. */
interface Copy {
  resolution_id: string
  protocol_id: string
  sequence_nr: number
  number: string | null
  text: string
  result: string
}

/** The true copy of RES_REJECTED, the public resolution the fixtures leave unreleased. */
const TRUE_COPY: Copy = {
  resolution_id: RES_REJECTED,
  protocol_id: PUBLISHED,
  sequence_nr: 2,
  number: null,
  text: 'Second resolution',
  result: 'rejected',
}

function insertCopy(tx: postgres.TransactionSql, row: Copy) {
  return tx`
    INSERT INTO portal_resolutions (resolution_id, protocol_id, sequence_nr, number, text, result)
    VALUES (${row.resolution_id}, ${row.protocol_id}, ${row.sequence_nr}, ${row.number}, ${row.text}, ${row.result})`
}

/** Releases a resolution with its own columns. */
function release(tx: postgres.TransactionSql, id: string) {
  return tx`
    INSERT INTO portal_resolutions (resolution_id, protocol_id, sequence_nr, number, text, result)
    SELECT id, protocol_id, sequence_nr, global_nr, text, result FROM protocol_resolutions WHERE id = ${id}`
}

/** What the guard answers; the message tells its refusal from a missing privilege (same code). */
const REFUSED = { code: '42501', message: expect.stringContaining('not a true copy') }

async function releasedIds(tx: postgres.TransactionSql): Promise<string[]> {
  const rows = await tx<{ resolution_id: string }[]>`
    SELECT resolution_id FROM public.portal_resolutions ORDER BY resolution_id`
  return rows.map((r) => r.resolution_id)
}

async function internalPartIds(tx: postgres.TransactionSql): Promise<string[]> {
  const rows = await tx<{ protocol_id: string }[]>`
    SELECT protocol_id FROM public.protocol_internal ORDER BY protocol_id`
  return rows.map((r) => r.protocol_id)
}

describe('the rows the portal role sees', () => {
  const OWNER = `portal_rows_o_${RUN}`
  const APP = `portal_rows_a_${RUN}`
  const SELECT_ONLY = `portal_rows_s_${RUN}`
  const databases = new Map<string, postgres.Sql>()
  const databaseNames = new Map<string, string>()
  /** Rows in portal_resolutions right after the migrations, before the fixtures release any. */
  const releasedByMigration = new Map<string, number>()

  /**
   * A customer database: owned by OWNER, the earlier chain applied as OWNER, rows written by APP,
   * then the files from ROWS_FROM on applied as `lateRole`.
   */
  async function customerDb(label: string, lateRole: string): Promise<void> {
    const sql = await scratchDb(label, OWNER)
    databases.set(label, sql)
    databaseNames.set(label, created.at(-1)!)
    // an extension needs a superuser; a customer database has it before the chain runs
    await sql.unsafe('CREATE EXTENSION IF NOT EXISTS pgcrypto')
    await sql.unsafe(`GRANT CREATE, USAGE ON SCHEMA public TO ${OWNER}, ${APP}`)
    const apply = async (role: string, files: Array<{ name: string; sql: string }>) => {
      for (const f of files) {
        try {
          await asRole(sql, role, (tx) => tx.unsafe(f.sql))
        } catch (e) {
          throw new Error(`${f.name} as ${role}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
    }
    const chain = kernelChain()
    const early = chain.filter((f) => f.name < ROWS_FROM)
    const late = chain.filter((f) => f.name >= ROWS_FROM)
    await apply(OWNER, early)
    await asRole(sql, APP, async (tx) => {
      await tx`INSERT INTO org_units (id, name, kind, visibility) VALUES
        (${OPEN_UNIT}, 'Open unit', 'committee', 'all_members'),
        (${CLOSED_UNIT}, 'Closed unit', 'committee', 'committee_only')`
      await tx`INSERT INTO protocols (id, committee_id, meeting_date, title, created_by, status) VALUES
        (${DRAFT}, ${OPEN_UNIT}, current_date, 'Draft', 'u-1', 'draft'),
        (${SUBMITTED}, ${OPEN_UNIT}, current_date, 'Submitted', 'u-1', 'submitted'),
        (${PUBLISHED}, ${OPEN_UNIT}, current_date, 'Published', 'u-1', 'published'),
        (${PUBLISHED_CLOSED_UNIT}, ${CLOSED_UNIT}, current_date, 'Published, closed unit', 'u-1', 'published')`
      await tx`INSERT INTO protocol_resolutions (id, protocol_id, sequence_nr, global_nr, text, result) VALUES
        (${RES_PASSED}, ${PUBLISHED}, 1, 'B-1', 'First resolution', 'passed'),
        (${RES_REJECTED}, ${PUBLISHED}, 2, ${null}, 'Second resolution', 'rejected'),
        (${RES_CLOSED_UNIT}, ${PUBLISHED_CLOSED_UNIT}, 1, 'B-1', 'Resolution of the closed unit', 'passed'),
        (${RES_DRAFT}, ${DRAFT}, 1, ${null}, 'Resolution of a draft', 'passed'),
        (${RES_SUBMITTED}, ${SUBMITTED}, 1, ${null}, 'Resolution of submitted minutes', 'passed')`
      await tx.unsafe(`GRANT SELECT ON org_units, protocols TO ${SELECT_ONLY}`)
    })
    await apply(lateRole, late)
    // what the tables of 0075 hold: an internal resolution, a released one of each unit, two internal parts
    await asRole(sql, APP, async (tx) => {
      const [before] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM portal_resolutions`
      releasedByMigration.set(label, before!.n)
      await tx`INSERT INTO protocol_resolutions (id, protocol_id, sequence_nr, text, result, internal)
        VALUES (${RES_INTERNAL}, ${PUBLISHED}, 3, 'Internal resolution', 'passed', true)`
      await release(tx, RES_PASSED)
      await release(tx, RES_CLOSED_UNIT)
      await tx`INSERT INTO protocol_internal (protocol_id, internal_text) VALUES
        (${DRAFT}, 'Internal part of the draft'),
        (${PUBLISHED}, 'Internal part of the published minutes')`
      await tx.unsafe(`GRANT SELECT ON portal_resolutions, protocol_internal TO ${SELECT_ONLY}`)
    })
  }

  beforeAll(async () => {
    for (const role of [OWNER, APP, SELECT_ONLY]) {
      await admin.unsafe(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`)
      createdRoles.push(role)
    }
    await admin.unsafe(`GRANT ${OWNER} TO ${APP}`)
    await customerDb('upgraded', APP)
    await customerDb('new', OWNER)
  }, 240_000)

  afterAll(async () => {
    for (const sql of databases.values()) await sql.end()
  })

  describe.each(['upgraded', 'new'])('%s database', (label) => {
    const db = () => databases.get(label)!

    it('the portal role sees the published protocol of the visible unit and the visible unit, nothing else', async () => {
      await asRole(db(), null, async (tx) => {
        expect(await idsIn(tx, 'protocols'), 'control: the rows are there').toEqual(ALL_PROTOCOLS)
        expect(await idsIn(tx, 'org_units'), 'control: the rows are there').toEqual(ALL_UNITS)
      })
      await asRole(db(), READER, async (tx) => {
        expect(await idsIn(tx, 'protocols')).toEqual([PUBLISHED])
        expect(await idsIn(tx, 'org_units')).toEqual([OPEN_UNIT])
        for (const id of [DRAFT, SUBMITTED, PUBLISHED_CLOSED_UNIT]) {
          expect(await tx`SELECT id FROM protocols WHERE id = ${id}`, id).toHaveLength(0)
        }
        expect(await tx`SELECT id FROM org_units WHERE id = ${CLOSED_UNIT}`).toHaveLength(0)
      })
    })

    it('the app role and a role that only holds SELECT see every row', async () => {
      for (const role of [APP, SELECT_ONLY]) {
        await asRole(db(), role, async (tx) => {
          expect(await idsIn(tx, 'protocols'), role).toEqual(ALL_PROTOCOLS)
          expect(await idsIn(tx, 'org_units'), role).toEqual(ALL_UNITS)
          expect(await releasedIds(tx), role).toEqual([RES_PASSED, RES_CLOSED_UNIT])
          expect(await internalPartIds(tx), role).toEqual([DRAFT, PUBLISHED])
        })
      }
      // a database copy sets row_security = off; the server refuses that for a role the policies bind
      await asRole(db(), APP, async (tx) => {
        await tx.unsafe('SET LOCAL row_security = off')
        expect(await idsIn(tx, 'protocols')).toEqual(ALL_PROTOCOLS)
        expect(await idsIn(tx, 'org_units')).toEqual(ALL_UNITS)
        expect(await releasedIds(tx)).toEqual([RES_PASSED, RES_CLOSED_UNIT])
        expect(await internalPartIds(tx)).toEqual([DRAFT, PUBLISHED])
      })
    })

    it('the app role still inserts, updates and deletes in both tables, and a unit delete cascades', async () => {
      const unit = '00000000-0000-4000-8000-000000000003'
      const role = '00000000-0000-4000-8000-000000000201'
      const protocol = '00000000-0000-4000-8000-000000000105'
      const done = asRole(db(), APP, async (tx) => {
        await tx`INSERT INTO org_units (id, name, kind, visibility) VALUES (${unit}, 'Third unit', 'committee', 'committee_only')`
        await tx`INSERT INTO committee_roles (id, org_unit_id, name) VALUES (${role}, ${unit}, 'Chair')`
        await tx`INSERT INTO protocols (id, committee_id, meeting_date, title, created_by) VALUES (${protocol}, ${unit}, current_date, 'New', 'u-1')`
        expect(await tx`UPDATE org_units SET name = 'Renamed' WHERE id = ${unit} RETURNING id`).toHaveLength(1)
        expect(await tx`UPDATE protocols SET status = 'submitted' WHERE id = ${protocol} RETURNING id`).toHaveLength(1)
        expect(await tx`DELETE FROM protocols WHERE id = ${protocol} RETURNING id`).toHaveLength(1)
        expect(await tx`DELETE FROM org_units WHERE id = ${unit} RETURNING id`).toHaveLength(1)
        expect(await tx`SELECT id FROM committee_roles WHERE id = ${role}`).toHaveLength(0)
        throw ROLLBACK
      })
      await expect(done).rejects.toBe(ROLLBACK)
    })

    it('the queries of the portal run as the portal role and answer with the published rows', async () => {
      const q = portalQueries()
      await asRole(db(), READER, async (tx) => {
        expect(await runPortalQuery(tx, q.absent)).toEqual([{ absent: false }])
        expect((await runPortalQuery(tx, q.committees)).map((c) => c.id)).toEqual([OPEN_UNIT])
        const list = async (filterId: string | null) =>
          (await runPortalQuery(tx, q.list, { filterId, limit: 50 })).map((r) => [r.id, r.committee_name])
        expect(await list(null)).toEqual([[PUBLISHED, 'Open unit']])
        expect(await list(OPEN_UNIT)).toEqual([[PUBLISHED, 'Open unit']])
        expect(await list(CLOSED_UNIT)).toEqual([])
        expect(await runPortalQuery(tx, q.byId, { id: PUBLISHED })).toMatchObject([
          { id: PUBLISHED, committee_name: 'Open unit' },
        ])
        expect(await runPortalQuery(tx, q.byId, { id: DRAFT })).toEqual([])
      })
    })

    it('the portal role reads the columns granted to it, and every other column is refused', async () => {
      for (const table of ['org_units', 'protocols', 'portal_resolutions'] as const) {
        const all = await columnsOf(db(), table)
        const refused = all.filter((c) => !PORTAL_COLUMNS[table].includes(c))
        expect(refused, table).toEqual(expect.arrayContaining(INTERNAL_COLUMNS[table]))
        const [held] = await db()<{ table: boolean; write: boolean }[]>`
          SELECT has_table_privilege(${READER}, ${'public.' + table}, 'SELECT') AS "table",
                 has_any_column_privilege(${READER}, ${'public.' + table}, 'INSERT, UPDATE, REFERENCES') AS write`
        expect(held, table).toEqual({ table: false, write: false })
        for (const column of [...refused, '*']) {
          await expect(
            asRole(db(), READER, async (tx) => {
              await tx.unsafe(`SELECT ${column} FROM public.${table} LIMIT 1`)
            }),
            `${table}.${column}`,
          ).rejects.toThrow(/permission denied/)
        }
        await asRole(db(), READER, async (tx) => {
          await tx.unsafe(`SELECT ${PORTAL_COLUMNS[table].join(', ')} FROM public.${table}`)
          // fresh-init-proof.sh logs the reader in and reads with no column named
          expect(await tx.unsafe(`SELECT 1 AS one FROM public.${table} LIMIT 1`)).toHaveLength(1)
        })
      }
    })

    it('the app role and a role that holds SELECT on the tables keep every column', async () => {
      for (const table of ['org_units', 'protocols', 'portal_resolutions'] as const) {
        const all = await columnsOf(db(), table)
        for (const role of [APP, SELECT_ONLY]) {
          const rows = await asRole(db(), role, async (tx) => [...(await tx.unsafe(`SELECT * FROM public.${table}`))])
          expect(rows.length, `${role} ${table}`).toBeGreaterThan(1)
          expect(Object.keys(rows[0]!).sort(), `${role} ${table}`).toEqual(all)
        }
      }
    })

    it('row security is enabled on the four tables and not forced', async () => {
      const rows = await db()<{ relname: string; on: boolean; forced: boolean }[]>`
        SELECT relname, relrowsecurity AS "on", relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace
          AND relname IN ('org_units', 'portal_resolutions', 'protocol_internal', 'protocols')
        ORDER BY relname`
      expect([...rows]).toEqual([
        { relname: 'org_units', on: true, forced: false },
        { relname: 'portal_resolutions', on: true, forced: false },
        { relname: 'protocol_internal', on: true, forced: false },
        { relname: 'protocols', on: true, forced: false },
      ])
    })

    it('the migrations release nothing, existing resolutions are not internal, and an insert without the mark gets false', async () => {
      expect(releasedByMigration.get(label)).toBe(0)
      await rolledBack(db(), APP, async (tx) => {
        const marked = await tx<{ id: string }[]>`SELECT id FROM protocol_resolutions WHERE internal`
        expect(marked.map((r) => r.id)).toEqual([RES_INTERNAL])
        const [added] = await tx<{ internal: boolean }[]>`
          INSERT INTO protocol_resolutions (protocol_id, sequence_nr, text, result)
          VALUES (${PUBLISHED}, 9, 'Added as before', 'passed') RETURNING internal`
        expect(added!.internal).toBe(false)
      })
    })

    it('the portal role sees the released resolutions of published minutes of visible units, and only those', async () => {
      await asRole(db(), null, async (tx) => {
        expect(await releasedIds(tx), 'control: the rows are there').toEqual([RES_PASSED, RES_CLOSED_UNIT])
      })
      await asRole(db(), READER, async (tx) => {
        expect(await releasedIds(tx)).toEqual([RES_PASSED])
      })
      await rolledBack(db(), APP, async (tx) => {
        const seen = async () => {
          await tx.unsafe(`SET LOCAL ROLE ${READER}`)
          const ids = await releasedIds(tx)
          await tx.unsafe(`SET LOCAL ROLE ${APP}`)
          return ids
        }
        await tx`UPDATE org_units SET visibility = 'committee_only' WHERE id = ${OPEN_UNIT}`
        expect(await seen(), 'unit closed').toEqual([])
        await tx`UPDATE org_units SET visibility = 'all_members' WHERE id = ${OPEN_UNIT}`
        expect(await seen(), 'unit open again').toEqual([RES_PASSED])
        await tx`UPDATE protocols SET status = 'draft' WHERE id = ${PUBLISHED}`
        expect(await seen(), 'minutes no longer published').toEqual([])
      })
    })

    it('a released row whose resolution is internal or no longer the same is no row for the portal role', async () => {
      const changes = [
        'internal = true',
        `text = 'Altered'`,
        `result = 'rejected'`,
        `global_nr = 'B-9'`,
        'global_nr = NULL',
        'sequence_nr = 7',
        `protocol_id = '${DRAFT}'`,
      ]
      for (const change of changes) {
        await rolledBack(db(), APP, async (tx) => {
          // a second released row that stays as it was: the portal role must keep seeing it
          await release(tx, RES_REJECTED)
          // frees the number the moved resolution takes in the draft (protocol_id, sequence_nr is unique)
          await tx`DELETE FROM protocol_resolutions WHERE id = ${RES_DRAFT}`
          await tx.unsafe(`UPDATE protocol_resolutions SET ${change} WHERE id = '${RES_PASSED}'`)
          expect(await releasedIds(tx), `control: the copy is still there (${change})`).toContain(RES_PASSED)
          await tx.unsafe(`SET LOCAL ROLE ${READER}`)
          expect(await releasedIds(tx), change).toEqual([RES_REJECTED])
        })
      }
    })

    it('a column the copy does not hold changes without hiding the row, and a mark taken back shows it again', async () => {
      await rolledBack(db(), APP, async (tx) => {
        const seen = async () => {
          await tx.unsafe(`SET LOCAL ROLE ${READER}`)
          const ids = await releasedIds(tx)
          await tx.unsafe(`SET LOCAL ROLE ${APP}`)
          return ids
        }
        await tx`UPDATE protocol_resolutions SET votes_yes = 5, decided_at = now() WHERE id = ${RES_PASSED}`
        expect(await seen(), 'votes and time of the decision').toEqual([RES_PASSED])
        await tx`UPDATE protocol_resolutions SET internal = true WHERE id = ${RES_PASSED}`
        expect(await seen(), 'marked internal').toEqual([])
        await tx`UPDATE protocol_resolutions SET internal = false WHERE id = ${RES_PASSED}`
        expect(await seen(), 'mark taken back').toEqual([RES_PASSED])
      })
    })

    it('the function behind the policy says yes for a row the portal shows and for nothing else', async () => {
      await asRole(db(), READER, async (tx) => {
        const [answer] = await tx`
          SELECT portal_resolution_shown(${RES_PASSED}) AS shown,
                 portal_resolution_shown(${RES_CLOSED_UNIT}) AS "releasedInClosedUnit",
                 portal_resolution_shown(${RES_REJECTED}) AS "publicNotReleased",
                 portal_resolution_shown(${RES_INTERNAL}) AS internal,
                 portal_resolution_shown(${RES_UNKNOWN}) AS unknown`
        expect(answer).toEqual({
          shown: true,
          releasedInClosedUnit: false,
          publicNotReleased: false,
          internal: false,
          unknown: false,
        })
      })
      // minutes that are no longer published: no, to whoever asks
      await rolledBack(db(), APP, async (tx) => {
        await tx`UPDATE protocols SET status = 'draft' WHERE id = ${PUBLISHED}`
        const [answer] = await tx`SELECT portal_resolution_shown(${RES_PASSED}) AS shown`
        expect(answer).toEqual({ shown: false })
      })
    })

    it('the function behind the policy runs with a pinned search_path, and the portal role may run it by a grant of its own', async () => {
      const rows = await db()<{ prosecdef: boolean; proconfig: string[] | null; granted: boolean }[]>`
        SELECT p.prosecdef, p.proconfig,
               EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                        WHERE a.grantee = ${READER}::regrole AND a.privilege_type = 'EXECUTE') AS granted
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = 'portal_resolution_shown'`
      expect(rows.map((r) => ({ ...r }))).toEqual([{ prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'], granted: true }])
    })

    it('a release beside an uncommitted internal mark leaves no row for the portal role', async () => {
      // the guard reads without a lock: what keeps the portal right here is the check at read time
      const marker = connect(databaseNames.get(label)!)
      try {
        let released: Promise<unknown> = Promise.resolve()
        await marker.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${APP}`)
          await tx`UPDATE protocol_resolutions SET internal = true WHERE id = ${RES_REJECTED}`
          released = asRole(db(), APP, async (other) => {
            await release(other, RES_REJECTED)
          })
          // not awaited to the end inside: a release that waited for this transaction would hang it
          await Promise.race([released, new Promise((resolve) => setTimeout(resolve, 2_000))])
        })
        await released
        await asRole(db(), APP, async (tx) => {
          expect(await releasedIds(tx), 'control: the release passed the guard').toContain(RES_REJECTED)
        })
        await asRole(db(), READER, async (tx) => {
          expect(await releasedIds(tx)).toEqual([RES_PASSED])
        })
      } finally {
        await marker.end()
        await asRole(db(), APP, async (tx) => {
          await tx`DELETE FROM portal_resolutions WHERE resolution_id = ${RES_REJECTED}`
          await tx`UPDATE protocol_resolutions SET internal = false WHERE id = ${RES_REJECTED}`
        })
      }
    })

    it('a pointer to a row the portal role cannot read is an id without a row behind it', async () => {
      await rolledBack(db(), null, async (tx) => {
        await release(tx, RES_REJECTED)
        await tx`UPDATE portal_resolutions SET standing = 'replaced', standing_by = ${RES_REJECTED} WHERE resolution_id = ${RES_PASSED}`
        const behind = async () => {
          const rows = await tx`
            SELECT a.resolution_id, a.standing_by, b.resolution_id AS target
              FROM portal_resolutions a LEFT JOIN portal_resolutions b ON b.resolution_id = a.standing_by
             WHERE a.resolution_id = ${RES_PASSED}`
          return rows.map((r) => ({ ...r }))
        }
        await tx.unsafe(`SET LOCAL ROLE ${READER}`)
        expect(await behind()).toEqual([{ resolution_id: RES_PASSED, standing_by: RES_REJECTED, target: RES_REJECTED }])
        await tx.unsafe('RESET ROLE')
        await tx`UPDATE protocol_resolutions SET internal = true WHERE id = ${RES_REJECTED}`
        await tx.unsafe(`SET LOCAL ROLE ${READER}`)
        expect(await behind()).toEqual([{ resolution_id: RES_PASSED, standing_by: RES_REJECTED, target: null }])
      })
    })

    it('the internal part of the minutes is never readable by the portal role', async () => {
      await expect(asRole(db(), READER, async (tx) => internalPartIds(tx))).rejects.toThrow(/permission denied/)
      // row security alone holds it back: still no row after a grant on the whole table
      await rolledBack(db(), null, async (tx) => {
        expect(await internalPartIds(tx), 'control: the rows are there').toEqual([DRAFT, PUBLISHED])
        await tx.unsafe(`GRANT SELECT ON protocol_internal TO ${READER}`)
        await tx.unsafe(`SET LOCAL ROLE ${READER}`)
        expect(await internalPartIds(tx)).toEqual([])
      })
    })

    it('the released copy refuses a new row that is not a true copy of a public resolution of published minutes', async () => {
      await rolledBack(db(), APP, async (tx) => {
        await insertCopy(tx, TRUE_COPY)
        expect(await releasedIds(tx), 'control: the true copy is accepted').toContain(RES_REJECTED)
      })
      const refused: Array<[string, Partial<Copy>]> = [
        ['an unknown resolution', { resolution_id: RES_UNKNOWN }],
        ['the minutes of another resolution', { protocol_id: PUBLISHED_CLOSED_UNIT }],
        ['another sequence_nr', { sequence_nr: 7 }],
        ['another number', { number: 'B-9' }],
        ['another text', { text: 'Altered' }],
        ['another result', { result: 'passed' }],
        [
          'an internal resolution',
          { resolution_id: RES_INTERNAL, sequence_nr: 3, text: 'Internal resolution', result: 'passed' },
        ],
        [
          'a resolution of a draft',
          { resolution_id: RES_DRAFT, protocol_id: DRAFT, sequence_nr: 1, text: 'Resolution of a draft', result: 'passed' },
        ],
        [
          'a resolution of submitted minutes',
          {
            resolution_id: RES_SUBMITTED,
            protocol_id: SUBMITTED,
            sequence_nr: 1,
            text: 'Resolution of submitted minutes',
            result: 'passed',
          },
        ],
      ]
      for (const [what, change] of refused) {
        await expect(
          asRole(db(), APP, async (tx) => {
            await insertCopy(tx, { ...TRUE_COPY, ...change })
          }),
          what,
        ).rejects.toMatchObject(REFUSED)
      }
    })

    it('the released copy refuses a change of a copied column away from its resolution', async () => {
      const changes = [
        `resolution_id = '${RES_REJECTED}'`,
        `protocol_id = '${PUBLISHED_CLOSED_UNIT}'`,
        'sequence_nr = 7',
        'number = NULL',
        `text = 'Altered'`,
        `result = 'rejected'`,
      ]
      for (const change of changes) {
        await expect(
          asRole(db(), APP, async (tx) => {
            await tx.unsafe(`UPDATE portal_resolutions SET ${change} WHERE resolution_id = '${RES_PASSED}'`)
          }),
          change,
        ).rejects.toMatchObject(REFUSED)
      }
      // the same value written again is refused once the source is internal or its minutes are not published
      for (const source of [
        `UPDATE protocol_resolutions SET internal = true WHERE id = '${RES_PASSED}'`,
        `UPDATE protocols SET status = 'draft' WHERE id = '${PUBLISHED}'`,
      ]) {
        await expect(
          asRole(db(), APP, async (tx) => {
            await tx.unsafe(source)
            await tx`UPDATE portal_resolutions SET text = text WHERE resolution_id = ${RES_PASSED}`
          }),
          source,
        ).rejects.toMatchObject(REFUSED)
      }
    })

    // In the next two the source of the pointing row is marked internal first, so that its row is no
    // longer a true copy: a guard that fired on these updates would refuse them.
    it('standing and pointers change without the copy being checked again', async () => {
      await rolledBack(db(), APP, async (tx) => {
        await release(tx, RES_REJECTED)
        await tx`UPDATE protocol_resolutions SET internal = true WHERE id = ${RES_PASSED}`
        const changed = await tx`
          UPDATE portal_resolutions
             SET standing = 'replaced', standing_by = ${RES_REJECTED}, revisits = ${RES_REJECTED},
                 revisit_kind = 'replaces'
           WHERE resolution_id = ${RES_PASSED}
          RETURNING resolution_id`
        expect(changed).toHaveLength(1)
      })
    })

    it('removing a released row empties the pointers that name it', async () => {
      await rolledBack(db(), APP, async (tx) => {
        await release(tx, RES_REJECTED)
        await tx`
          UPDATE portal_resolutions SET standing_by = ${RES_REJECTED}, revisits = ${RES_REJECTED}
           WHERE resolution_id = ${RES_PASSED}`
        await tx`UPDATE protocol_resolutions SET internal = true WHERE id = ${RES_PASSED}`
        await tx`DELETE FROM portal_resolutions WHERE resolution_id = ${RES_REJECTED}`
        const rows = await tx`
          SELECT resolution_id, standing_by, revisits FROM portal_resolutions
           WHERE resolution_id = ${RES_PASSED}`
        expect([...rows]).toEqual([{ resolution_id: RES_PASSED, standing_by: null, revisits: null }])
      })
    })

    it('deleting minutes whose released rows point at each other removes them and the internal part', async () => {
      await rolledBack(db(), APP, async (tx) => {
        await release(tx, RES_REJECTED)
        await tx`UPDATE portal_resolutions SET standing_by = ${RES_REJECTED} WHERE resolution_id = ${RES_PASSED}`
        await tx`UPDATE portal_resolutions SET revisits = ${RES_PASSED} WHERE resolution_id = ${RES_REJECTED}`
        expect(await tx`DELETE FROM protocols WHERE id = ${PUBLISHED} RETURNING id`).toHaveLength(1)
        expect(await releasedIds(tx)).toEqual([RES_CLOSED_UNIT])
        expect(await internalPartIds(tx)).toEqual([DRAFT])
      })
    })
  })

  it('the default export of a database built from the whole chain holds the internal part and the released copy', async () => {
    const reader = `portal_rows_x_${RUN}`
    const out = mkdtempSync(path.join(tmpdir(), 'portal-export-'))
    const database = databaseNames.get('new')!
    let pool: ReturnType<typeof connectExportReader> | undefined
    try {
      const { user, password } = await ensureExportReader(admin as unknown as Parameters<typeof ensureExportReader>[0], {
        databases: [database],
        role: reader,
      })
      createdRoles.push(reader)
      const url = new URL(urlFor(database))
      url.username = user
      url.password = password // base64url, nothing to escape
      pool = connectExportReader(url.toString())
      const dir = path.join(out, 'export')
      const { verify } = await exportTenant({ slug: 'acme', outDir: dir, kernel: pool, modules: [] })
      expect(verify).toMatchObject({ ok: true, problems: [] })
      const rows = JSON.parse(readFileSync(path.join(dir, 'kernel', 'protocol_internal.json'), 'utf8')) as Array<{
        protocol_id: string
        internal_text: string
      }>
      rows.sort((a, b) => a.protocol_id.localeCompare(b.protocol_id))
      expect(rows.map((r) => [r.protocol_id, r.internal_text])).toEqual([
        [DRAFT, 'Internal part of the draft'],
        [PUBLISHED, 'Internal part of the published minutes'],
      ])
      // what only the released copy holds goes with it: where a resolution stands and when it was released
      const copies = JSON.parse(readFileSync(path.join(dir, 'kernel', 'portal_resolutions.json'), 'utf8')) as Array<
        Record<string, unknown>
      >
      expect(copies.map((r) => r.resolution_id)).toEqual([RES_PASSED, RES_CLOSED_UNIT])
      for (const row of copies) {
        expect(row).toMatchObject({
          standing: 'as_voted',
          standing_by: null,
          revisits: null,
          revisit_kind: null,
          released_at: expect.any(String),
        })
      }
    } finally {
      await pool?.end()
      await retireExportReader(admin as unknown as Parameters<typeof retireExportReader>[0], reader)
      rmSync(out, { recursive: true, force: true })
    }
  }, 120_000)
})
