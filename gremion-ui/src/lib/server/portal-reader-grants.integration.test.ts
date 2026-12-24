/**
 * B4a Task 3, adapted to TASK-054's result (TASK-028): the anonymous portal's
 * reader role holds SELECT on EXACTLY what the portal reads, proven in a real
 * Postgres, one scratch database per case -- created and dropped by this file.
 *
 *   1. content-OFF (the kernel chain alone) completes, and gremion_public_reader
 *      holds SELECT on exactly {org_units, protocols}: none of calendar_events,
 *      event_recurrence, protocol_resolutions, resolution_challenges (catalog
 *      AND a live SET ROLE probe);
 *   2. 058 still ABORTS on a missing required table;
 *   3. content-ON (the chain plus modules/content 1200) gives a news_posts the
 *      reader can actually SELECT;
 *   4. of org_units and protocols the reader sees the ROWS the portal shows,
 *      and every other role keeps every row. Proven with a customer database's
 *      ownership (a NOBYPASSRLS owner role, the app role a member of it), both
 *      for an upgrade (the file applied by the app role over existing rows) and
 *      for a new database (the whole chain applied by the owner);
 *   5. in both layouts, of those two tables the reader reads the COLUMNS the
 *      portal uses and no other: the portal's own query texts (read from
 *      gremion-public/src/lib/server/public-db.ts, not copied) answer as the
 *      reader, every other column is refused, and the app role keeps every column.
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
 * the watched-RED drill of cases 4 (0071_public_reader_rows.sql) and 5
 * (0072_public_reader_columns.sql).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'
import { assertNonProductionDbUrl } from '../../../tests/integration/assert-safe-test-db-url'

assertNonProductionDbUrl(process.env.DATABASE_URL ?? '', 'DATABASE_URL')

const UI_ROOT = path.resolve(__dirname, '..', '..', '..')
const MIGRATIONS = path.join(UI_ROOT, 'migrations')
const CONTENT_1200 = path.resolve(UI_ROOT, '..', 'modules', 'content', 'app', 'migrations', '1200_content_news_posts.sql')
const READER = 'gremion_public_reader'
const EXACT_READ_SET = ['org_units', 'protocols']
const PORTAL_DB_SOURCE = path.resolve(UI_ROOT, '..', 'gremion-public', 'src', 'lib', 'server', 'public-db.ts')
const MUST_NOT_READ = ['calendar_events', 'event_recurrence', 'protocol_resolutions', 'resolution_challenges']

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

async function scratchDb(label: string, owner?: string): Promise<postgres.Sql> {
  const name = `portal_grants_test_${label}_${RUN}`
  await admin.unsafe(`CREATE DATABASE ${name}${owner ? ` OWNER ${owner}` : ''}`)
  created.push(name)
  return postgres(urlFor(name), { max: 1, onnotice: () => {} })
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
  it('content-OFF: the kernel chain completes and the reader reads exactly {org_units, protocols}', async () => {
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

/** The columns of the two tables that the portal's queries select, filter and sort by. */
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
}
/** Columns that must be among the refused ones (else the refusals below could be empty). */
const INTERNAL_COLUMNS = {
  org_units: ['kind'],
  protocols: ['approval_poll_id', 'approved_by', 'created_by', 'nextcloud_draft_path', 'revision_notes', 'submitted_by'],
}

async function columnsOf(sql: postgres.Sql, table: string): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    SELECT attname::text AS name FROM pg_attribute
    WHERE attrelid = ${'public.' + table}::regclass AND attnum > 0 AND NOT attisdropped
    ORDER BY attname`
  return rows.map((r) => r.name)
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

describe('the rows the portal role sees', () => {
  const OWNER = `portal_rows_o_${RUN}`
  const APP = `portal_rows_a_${RUN}`
  const SELECT_ONLY = `portal_rows_s_${RUN}`
  const databases = new Map<string, postgres.Sql>()

  /**
   * A customer database: owned by OWNER, the earlier chain applied as OWNER, rows written by APP,
   * then the files from ROWS_FROM on applied as `lateRole`.
   */
  async function customerDb(label: string, lateRole: string): Promise<void> {
    const sql = await scratchDb(label, OWNER)
    databases.set(label, sql)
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
      await tx.unsafe(`GRANT SELECT ON org_units, protocols TO ${SELECT_ONLY}`)
    })
    await apply(lateRole, late)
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
        })
      }
      // a database copy sets row_security = off; the server refuses that for a role the policies bind
      await asRole(db(), APP, async (tx) => {
        await tx.unsafe('SET LOCAL row_security = off')
        expect(await idsIn(tx, 'protocols')).toEqual(ALL_PROTOCOLS)
        expect(await idsIn(tx, 'org_units')).toEqual(ALL_UNITS)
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

    it('the portal role reads the columns the portal uses, and every other column is refused', async () => {
      for (const table of ['org_units', 'protocols'] as const) {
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
      for (const table of ['org_units', 'protocols'] as const) {
        const all = await columnsOf(db(), table)
        for (const role of [APP, SELECT_ONLY]) {
          const rows = await asRole(db(), role, async (tx) => [...(await tx.unsafe(`SELECT * FROM public.${table}`))])
          expect(rows.length, `${role} ${table}`).toBeGreaterThan(1)
          expect(Object.keys(rows[0]!).sort(), `${role} ${table}`).toEqual(all)
        }
      }
    })

    it('row security is enabled on both tables and not forced', async () => {
      const rows = await db()<{ relname: string; on: boolean; forced: boolean }[]>`
        SELECT relname, relrowsecurity AS "on", relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname IN ('org_units', 'protocols')
        ORDER BY relname`
      expect([...rows]).toEqual([
        { relname: 'org_units', on: true, forced: false },
        { relname: 'protocols', on: true, forced: false },
      ])
    })
  })
})
