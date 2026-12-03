#!/usr/bin/env node
// node --test suite: the `--migrate-only` copies of the CD leaf step stay identical, and the calendar leaf's
// step stays the no-database entry it became.
//
// Why. content and publishing each carry their own copy of src/migrate-only.ts (a leaf imports no shared
// package, so the step cannot live in one place), and each copy has the same two test files. The copies
// differ only in the leaf's name: its directory, its environment-variable prefix, its database prefix. A fix
// made in one copy and not in the other (the lock bound, the exit codes, the diagnostic line) is a defect the
// other leaf still has, and nothing else would notice: each copy passes its own tests.
//
// calendar carried a third copy until its customers moved into the databases the module lifecycle owns
// (t_<tenant>__calendar, migrated by the module step, like board). Its step now opens no database: it answers
// the host's counts contract with zero counts and takes no argument (modules/calendar/src/migrate-only.ts),
// and its integration test went with the database code. That difference is the design, so calendar is not
// in the parity set; it is pinned instead: the step has no database code, still names its leaf, still
// declares the counts contract exactly as the other leaves do, and has no integration test. A calendar step
// that grows database code again fails here and has to rejoin the parity set.
//
// The parity rule: after the leaf's own tokens are replaced by a placeholder, the copies of each file are
// byte for byte the same (line endings ignored). A drift names the file and the first line that differs.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** The leaves that carry a copy of the step: directory, the name the source calls the leaf, its env-variable prefix. */
export const LEAVES = [
  { dir: 'content', leaf: 'content', env: 'CONTENT' },
  { dir: 'publishing', leaf: 'newsletter', env: 'NEWSLETTER' },
]

/** The leaf whose customer databases the module lifecycle migrates: its step opens no database. */
export const LIFECYCLE_LEAF = { dir: 'calendar', leaf: 'calendar', env: 'CALENDAR' }

/** Every file that is a copy across the leaves, relative to modules/<dir>/. */
export const COPIED = ['src/migrate-only.ts', 'test/migrate-only.test.ts', 'test/migrate-only.integration.test.ts']

/** One copy with its line endings made LF and the leaf's own tokens replaced by placeholders. */
export function normalized(text, { dir, leaf, env }) {
  return text
    .replace(/\r\n/g, '\n')
    .split(`modules/${dir}/`)
    .join('modules/@DIR@/')
    .split(`${env}_`)
    .join('@ENV@_')
    .split(`${leaf}_`)
    .join('@LEAF@_')
    .split(`LEAF = '${leaf}'`)
    .join("LEAF = '@LEAF@'")
}

/**
 * The drift between copies: [] when every copy equals the first, else one finding per copy that differs,
 * naming the leaf and the first line (1-based) where it departs from the first copy.
 */
export function driftOf(copies) {
  const [first, ...rest] = copies
  const base = normalized(first.text, first.leaf).split('\n')
  const findings = []
  for (const c of rest) {
    const lines = normalized(c.text, c.leaf).split('\n')
    const n = Math.max(base.length, lines.length)
    for (let i = 0; i < n; i++) {
      if (base[i] !== lines[i]) {
        findings.push(`${c.leaf.dir} differs from ${first.leaf.dir} at line ${i + 1}: ${JSON.stringify(lines[i] ?? '<missing>')} vs ${JSON.stringify(base[i] ?? '<missing>')}`)
        break
      }
    }
  }
  return findings
}

/** The counts contract the host reads, as the source declares it (LF, trimmed), or null when it is absent. */
export function countsContractOf(text) {
  const m = /^export interface MigrateOnlyCounts \{\n[\s\S]*?\n\}$/m.exec(text.replace(/\r\n/g, '\n'))
  return m ? m[0] : null
}

/**
 * What a lifecycle leaf's step must not contain: anything that opens, names or migrates a customer database.
 * Returns one finding per pattern present ([] when the step is the no-database entry).
 */
export const DATABASE_CODE = [
  { what: 'imports the postgres driver', re: /from\s+['"]postgres['"]|require\(\s*['"]postgres['"]\s*\)/ },
  { what: 'imports the leaf tenant store', re: /from\s+['"]\.\/tenant-store(\.js|\.ts)?['"]/ },
  { what: 'reads a database url', re: /_PG_URL\b|PG_URL_ENV/ },
  { what: 'names a database prefix', re: /DEFAULT_DB_PREFIX|dbPrefix/ },
  { what: 'takes the migration lock', re: /MIGRATE_LOCK_NAME|pg_advisory|pg_try_advisory/ },
  { what: 'runs migrations', re: /\brunMigrations\b|\bmigrate\(|MAX_ATTEMPTS/ },
]
export function databaseCodeIn(text) {
  return DATABASE_CODE.filter((p) => p.re.test(text)).map((p) => p.what)
}

const read = (dir, rel, root = ROOT) => readFileSync(path.join(root, 'modules', dir, rel), 'utf8')
const copiesOf = (rel, root = ROOT) => LEAVES.map((leaf) => ({ leaf, text: read(leaf.dir, rel, root) }))

// One explicit test() per copied file: the unit:node count reads declared test() calls, so a loop that
// registers them would be reported as a count mismatch. The next test pins that the list below is COPIED.
test("the copies of src/migrate-only.ts are identical apart from the leaf's own names", () => {
  assert.deepEqual(driftOf(copiesOf('src/migrate-only.ts')), [])
})

test("the copies of test/migrate-only.test.ts are identical apart from the leaf's own names", () => {
  assert.deepEqual(driftOf(copiesOf('test/migrate-only.test.ts')), [])
})

test("the copies of test/migrate-only.integration.test.ts are identical apart from the leaf's own names", () => {
  assert.deepEqual(driftOf(copiesOf('test/migrate-only.integration.test.ts')), [])
})

test('every copied file has its own parity test above, and the parity set is two leaves (not a set of one)', () => {
  assert.deepEqual(COPIED, ['src/migrate-only.ts', 'test/migrate-only.test.ts', 'test/migrate-only.integration.test.ts'])
  assert.deepEqual(LEAVES.map((l) => l.dir), ['content', 'publishing'])
})

test('guard efficacy: a copy that drifts by one line is reported, with the leaf and the line', () => {
  const copies = copiesOf('src/migrate-only.ts')
  assert.deepEqual(driftOf(copies), [])
  const drifted = copies.map((c, i) =>
    i === 1 ? { ...c, text: c.text.replace('export const MAX_ATTEMPTS = 4', 'export const MAX_ATTEMPTS = 5') } : c,
  )
  assert.notEqual(drifted[1].text, copies[1].text, 'the planted drift must change the copy')
  const findings = driftOf(drifted)
  assert.equal(findings.length, 1)
  assert.match(findings[0], /^publishing differs from content at line \d+:/)
})

test('guard efficacy: a leaf name that is not replaced is a drift, not a pass (the substitution does not hide a hard-coded name)', () => {
  const copies = copiesOf('src/migrate-only.ts')
  const drifted = copies.map((c, i) =>
    i === 1 ? { ...c, text: c.text.replace("process.stderr.write(`[${LEAF}]", "process.stderr.write(`[content]") } : c,
  )
  assert.notEqual(drifted[1].text, copies[1].text, 'the planted drift must change the copy')
  assert.equal(driftOf(drifted).length, 1)
})

test('the step names its leaf once, as LEAF, and every diagnostic goes through it', () => {
  for (const { leaf, text } of copiesOf('src/migrate-only.ts')) {
    assert.match(text, new RegExp(`const LEAF = '${leaf.leaf}'`))
    assert.match(text, new RegExp(`const PG_URL_ENV = '${leaf.env}_PG_URL'`))
    assert.match(text, new RegExp(`const DEFAULT_DB_PREFIX = '${leaf.leaf}_'`))
  }
  assert.match(read(LIFECYCLE_LEAF.dir, 'src/migrate-only.ts'), new RegExp(`const LEAF = '${LIFECYCLE_LEAF.leaf}'`))
})

test('calendar: the step opens no database, and declares the counts contract exactly as the copies do', () => {
  const text = read(LIFECYCLE_LEAF.dir, 'src/migrate-only.ts')
  assert.deepEqual(databaseCodeIn(text), [])
  assert.match(text, /export async function runMigrateOnlyCli\(/)
  const contract = countsContractOf(text)
  assert.notEqual(contract, null, 'calendar declares no MigrateOnlyCounts')
  for (const { leaf, text: copy } of copiesOf('src/migrate-only.ts')) {
    assert.equal(countsContractOf(copy), contract, `${leaf.dir} declares a different MigrateOnlyCounts than calendar`)
  }
})

test('calendar: the PG-free test stays, the integration test of the database step is gone', () => {
  assert.equal(existsSync(path.join(ROOT, 'modules', LIFECYCLE_LEAF.dir, 'test/migrate-only.test.ts')), true)
  assert.equal(existsSync(path.join(ROOT, 'modules', LIFECYCLE_LEAF.dir, 'test/migrate-only.integration.test.ts')), false)
})

test('guard efficacy: database code in the calendar step is reported (every pattern fires on a copy that has it)', () => {
  for (const { text } of copiesOf('src/migrate-only.ts')) {
    assert.deepEqual(databaseCodeIn(text), DATABASE_CODE.map((p) => p.what))
  }
  const calendar = read(LIFECYCLE_LEAF.dir, 'src/migrate-only.ts')
  const planted = calendar.replace("const LEAF = 'calendar'", "const LEAF = 'calendar'\nconst PG_URL_ENV = 'CALENDAR_PG_URL'")
  assert.notEqual(planted, calendar, 'the planted line must change the step')
  assert.deepEqual(databaseCodeIn(planted), ['reads a database url'])
  // a contract that lost a field no longer equals the copies' contract
  const narrowed = calendar.replace(/ {2}failed: number\r?\n/, '')
  assert.notEqual(narrowed, calendar, 'the planted contract change must change the step')
  assert.notEqual(countsContractOf(narrowed), countsContractOf(calendar))
})
