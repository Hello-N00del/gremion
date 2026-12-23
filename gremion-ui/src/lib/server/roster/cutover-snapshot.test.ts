// @vitest-environment node
// What the content hash of the clean rollback reads (cutover.ts snapshotIn), no database: a stand-in hashes, per table, exactly the columns the
// statement names (the whole row for `t::text`). The columns of each table are read from the kernel API's migrations.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { snapshotDiff, snapshotIn } from './cutover'

const CHAIN = fileURLToPath(new URL('../../../../../services/kernel-api/migrations/', import.meta.url))
const TABLES = ['person', 'body', 'org_unit', 'seat', 'membership', 'tenure', 'authz_grant', 'roster_change', 'role']

/** What the hash leaves out: generated columns, and on a grant what the kernel API's sweep moves by date alone. A revocation writes `revoked_*`. */
const NOT_HASHED: Record<string, string[]> = {
  person: ['email_lower'],
  membership: ['retention_profile_id'],
  authz_grant: ['state', 'retention_profile_id', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version'],
}

function chainColumns(): Record<string, string[]> {
  const out: Record<string, string[]> = Object.fromEntries(TABLES.map((t) => [t, []]))
  const files = (readdirSync(CHAIN, { recursive: true }) as string[]).filter((f) => f.endsWith('.sql')).map((f) => f.replaceAll('\\', '/'))
  for (const file of files.sort((a, b) => a.split('/').at(-1)!.localeCompare(b.split('/').at(-1)!))) {
    let table: string | null = null
    for (const line of readFileSync(CHAIN + file, 'utf8').split(/\r?\n/)) {
      const create = /^CREATE TABLE idt\.(\w+)\s*\(/.exec(line)
      if (create) table = out[create[1]!] ? create[1]! : null
      else if (table && line.startsWith(')')) table = null
      else if (table) {
        const column = /^ {2}([a-z_]+)\s+[a-z]/.exec(line)
        if (column) out[table]!.push(column[1]!)
      }
      const added = /ALTER TABLE idt\.(\w+) ADD COLUMN (\w+)/.exec(line)
      if (added) out[added[1]!]?.push(added[2]!)
    }
  }
  return out
}

type Row = Record<string, unknown>
const COLUMNS = chainColumns()
const tableOf = (statement: string): string => (statement.includes('FROM idt.role WHERE') ? 'role' : /FROM idt\.(\w+) t\b/.exec(statement)![1]!)
/** The columns a statement hashes; null for the whole row. */
const namedBy = (statement: string): string[] | null => {
  const row = /ROW\(([^)]*)\)/.exec(statement)
  return row ? row[1]!.split(',').map((c) => c.trim().replace(/^t\./, '')) : null
}

/** One row per table, every column of the chain holding a value of its own. */
const world = (): Record<string, Row> => Object.fromEntries(TABLES.map((t) => [t, Object.fromEntries(COLUMNS[t]!.map((c) => [c, `${c}-1`]))]))

function standIn(rows: Record<string, Row>) {
  const statements: string[] = []
  const tx = {
    unsafe: async (statement: string) => {
      statements.push(statement)
      const row = rows[tableOf(statement)]!
      const read = namedBy(statement) ?? Object.keys(row)
      return [{ n: 1, h: createHash('md5').update(JSON.stringify(read.map((c) => row[c]))).digest('hex') }]
    },
  }
  return { tx: tx as never, statements }
}

async function diffAfter(change: (rows: Record<string, Row>) => void): Promise<string[]> {
  const rows = world()
  const before = await snapshotIn(standIn(rows).tx)
  change(rows)
  return snapshotDiff(before, await snapshotIn(standIn(rows).tx))
}

describe('the content hash of the clean rollback', () => {
  it('names its columns: per table the hashed and the left-out ones are together every column of the kernel chain', async () => {
    const s = standIn(world())
    await snapshotIn(s.tx)
    expect(s.statements.map(tableOf).sort()).toEqual([...TABLES].sort())
    for (const statement of s.statements) {
      const table = tableOf(statement)
      const hashed = namedBy(statement) ?? []
      expect([...hashed, ...(NOT_HASHED[table] ?? [])].sort(), table).toEqual([...COLUMNS[table]!].sort())
    }
  })

  it('a grant the sweep activates or expires by its date leaves the hash as it was', async () => {
    expect(
      await diffAfter((r) => {
        for (const c of ['state', 'retention_profile_id', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version']) r['authz_grant']![c] = `${c}-2`
      }),
    ).toEqual([])
  })

  it.each([
    ['a revocation (and the close a derive trigger writes)', ['state', 'revoked_at', 'revoked_by_kind', 'revoked_by', 'revoke_reason', 'updated_at', 'row_version']],
    ['another role', ['role_key']],
    ['another end', ['valid_until']],
    ['another holder', ['subject_person_id']],
  ])('%s of a grant is seen', async (_what, columns) => {
    expect(await diffAfter((r) => columns.forEach((c) => (r['authz_grant']![c] = `${c}-2`)))).toEqual(['authz_grant'])
  })

  it.each(TABLES.filter((t) => t !== 'authz_grant'))('%s: a change of any stored column, the row version included, is seen', async (table) => {
    for (const column of COLUMNS[table]!.filter((c) => !(NOT_HASHED[table] ?? []).includes(c))) {
      expect(await diffAfter((r) => (r[table]![column] = `${column}-2`)), column).toEqual([table])
    }
  })

  it('a column a later release adds does not change the hash', async () => {
    expect(await diffAfter((r) => TABLES.forEach((t) => (r[t]!['added_later'] = 'x')))).toEqual([])
  })
})
