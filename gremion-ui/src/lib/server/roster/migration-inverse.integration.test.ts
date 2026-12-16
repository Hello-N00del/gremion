// The documented rollback of migrations 0068 and 0069 (user management, U3) is proven, not trusted: the
// statements are read out of the `-- Inverse` blocks in the two file headers (so the text and the test
// cannot drift), run against a database that has both files, and then both files are applied again.
//
// Everything happens inside ONE transaction that is rolled back at the end (DDL is transactional in
// Postgres), so the shared integration database is left exactly as it was found.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { getDb } from '../db'

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../migrations')
const F0068 = '0068_rollout_and_shadow.sql'
const F0069 = '0069_audit_scope_index.sql'

/** The statements of the `-- Inverse ...` block of a migration header: the `--   <statement>` lines that follow it. */
function inverseStatements(text: string): string[] {
  const lines = text.split(/\r?\n/)
  const at = lines.findIndex((l) => l.startsWith('-- Inverse'))
  if (at < 0) throw new Error('no "-- Inverse" block in the header')
  // the block's own first line may continue over one more `-- ` line (a sentence, not a statement)
  const body: string[] = []
  for (const l of lines.slice(at + 1)) {
    const m = /^--   (\S.*)$/.exec(l)
    if (!m) {
      if (body.length === 0 && l.startsWith('-- ')) continue
      break
    }
    body.push(m[1]!)
  }
  return body
    .join(' ')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

const read = (name: string) => readFileSync(join(MIGRATIONS, name), 'utf8')

class Rollback extends Error {}

/** One catalog read: what 0068 and 0069 create, by name. */
async function present(tx: ReturnType<typeof getDb>) {
  const r = await tx<{ kind: string; name: string }[]>`
    SELECT 'trigger' AS kind, tgname AS name FROM pg_trigger WHERE tgname LIKE 'legacy_roster_freeze%' AND NOT tgisinternal
    UNION ALL SELECT 'function', proname FROM pg_proc WHERE proname = 'legacy_roster_freeze' AND pronamespace = 'public'::regnamespace
    UNION ALL SELECT 'table', relname FROM pg_class WHERE relname IN ('rollout_flag', 'rights_shadow_log', 'roster_cutover_run') AND relnamespace = 'public'::regnamespace
    UNION ALL SELECT 'column', attname FROM pg_attribute WHERE attrelid = 'scheduled_notifications'::regclass AND attname = 'tenure_id' AND NOT attisdropped
    UNION ALL SELECT 'index', indexname FROM pg_indexes WHERE indexname = 'audit_log_scope_idx' AND schemaname = 'public'`
  return r.map((x) => `${x.kind}:${x.name}`).sort()
}

describe('the documented inverse of 0068 and 0069', () => {
  it('reads a non-empty, plausible statement list out of each header', () => {
    const a = inverseStatements(read(F0068))
    expect(a).toHaveLength(9)
    expect(a.every((s) => /^(DROP|ALTER) /.test(s))).toBe(true)
    expect(inverseStatements(read(F0069))).toEqual(['DROP INDEX audit_log_scope_idx'])
  })

  it('runs against a database with both files and leaves none of their objects; both files then apply again', async () => {
    const sql = getDb()
    const inverse = [...inverseStatements(read(F0069)), ...inverseStatements(read(F0068))]
    const everything = [
      'column:tenure_id',
      'function:legacy_roster_freeze',
      'index:audit_log_scope_idx',
      'table:rights_shadow_log',
      'table:roster_cutover_run',
      'table:rollout_flag',
      'trigger:legacy_roster_freeze',
      'trigger:legacy_roster_freeze',
      'trigger:legacy_roster_freeze',
      'trigger:legacy_roster_freeze',
      'trigger:legacy_roster_freeze_insert_delete',
      'trigger:legacy_roster_freeze_mirror',
    ].sort()
    const seen: Record<string, string[]> = {}
    try {
      await sql.begin(async (tx) => {
        seen.before = await present(tx as never)
        for (const stmt of inverse) await tx.unsafe(stmt)
        seen.afterInverse = await present(tx as never)
        // the files apply again, in order, exactly as the runner applies them (one transaction each)
        await tx.unsafe(read(F0068))
        await tx.unsafe(read(F0069))
        seen.afterReapply = await present(tx as never)
        throw new Rollback()
      })
    } catch (e) {
      if (!(e instanceof Rollback)) throw e
    }
    expect(seen.before).toEqual(everything)
    expect(seen.afterInverse).toEqual([])
    expect(seen.afterReapply).toEqual(everything)
    // and the rollback of this test left the shared database as it was
    expect(await present(sql)).toEqual(everything)
  })
})
