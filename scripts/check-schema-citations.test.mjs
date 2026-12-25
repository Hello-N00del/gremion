#!/usr/bin/env node
// docs/schema-citations.md was written from the code. Each test reads a fact from the tree
// and checks that the page still says it. Top-level test() declarations only
// (scripts/verify/suites/unit.mjs cross-checks the declared count with node's).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const PAGE = 'docs/schema-citations.md'
const PLATFORM = 'packages/tenant-store/src/lifecycle/platform-migrations'
const GOV = 'services/governance/migrations/0001_gov_setup.sql'

const sqlFiles = (dir) => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.sql')).map((f) => `${dir}/${f}`)
/** Every shipped migration, from the chain register. */
const migrations = () =>
  JSON.parse(read('scripts/migrations/ranges.json'))
    .chains.flatMap((c) => c.dirs)
    .filter((d) => existsSync(join(ROOT, d)))
    .flatMap(sqlFiles)
/** The text of the `###` section whose heading starts with `start`, on one line. */
const section = (start) => (read(PAGE).split(/^##+ /m).find((s) => s.startsWith(start)) ?? '').replace(/\s+/g, ' ')
/** The list item or table row that starts with `start`, with its continuation lines, on one line. */
const item = (text, start) => {
  const lines = text.split('\n')
  const at = lines.findIndex((l) => l.startsWith(start))
  if (at < 0) return ''
  let end = at + 1
  while (end < lines.length && lines[end].startsWith('  ')) end++
  return lines.slice(at, end).join(' ').replace(/\s+/g, ' ')
}

test('section 2.21 and its lines name the test-run removal function of the governance database', () => {
  assert.match(read(GOV), /^CREATE FUNCTION gov\.remove_test_run\(/m)
  assert.ok(item(read(PAGE), '- §2.21:').includes('`gov.remove_test_run`'), 'the 2.21 item does not name gov.remove_test_run')
  assert.match(item(read(PAGE), '| 6712-6751, 6917-6961 |'), /removal/)
})

test('the page says that the foreign keys "added by section 3" and their table are not in the tree', () => {
  const sql = read(GOV)
  const keys = [...sql.matchAll(/foreign key (\w+) added by section 3/g)].map((m) => m[1])
  assert.ok(keys.length > 0)
  const said = item(read(PAGE), '- "section 3":')
  for (const key of keys) {
    assert.ok(!sql.includes(`CONSTRAINT ${key}`), `${key} exists: the page can say where`)
    assert.ok(said.includes(`\`${key}\``), `${key} is not named`)
  }
  assert.doesNotMatch(sql, /CREATE TABLE gov\.resolution\b/)
  assert.ok(said.includes('`gov.resolution`'))
})

test('the page says where a migration without a header or a lock_timeout stands', () => {
  const older = migrations().filter((f) => {
    const sql = read(f)
    return !sql.startsWith('-- gremion:phase ') || !/^SET (LOCAL )?lock_timeout\b/im.test(sql)
  })
  assert.ok(older.length > 0, 'every shipped migration has both: the page can drop the exceptions')
  const page = read(PAGE).replace(/\s+/g, ' ')
  assert.ok(page.includes('expand-contract-baseline.json'), 'the baseline is not named')
  assert.ok(page.includes('lint-waivers.json'), 'the waivers are not named')
  assert.doesNotMatch(page, /every (migration|file) (declares|sets)/i)
})

test('section 1.1 names each platform schema with exactly the helper functions it has', () => {
  const bySchema = new Map()
  for (const file of sqlFiles(PLATFORM)) {
    for (const [, schema, fn] of read(file).matchAll(/^CREATE FUNCTION (\w+)\.(touch_row|refuse_update)\(/gm)) {
      bySchema.set(schema, (bySchema.get(schema) ?? new Set()).add(fn))
    }
  }
  assert.ok(bySchema.size > 1)
  const said = item(read(PAGE), '- §1.1:')
  for (const [schema, fns] of bySchema) {
    if (fns.size === 2) {
      assert.ok(said.includes(`\`${schema}\``), `${schema} is not named`)
      assert.ok(!said.includes(`\`${schema}\` has only`), `${schema} has both functions, the page says it has only one`)
    } else assert.ok(said.includes(`\`${schema}\` has only \`${[...fns][0]}()\``), `${schema} has only ${[...fns][0]}`)
  }
})

test('section 0.6 names every migration that starts from the template', () => {
  const marker = read('packages/events/sql/plumbing.sql').split('\n').find((l) => l.startsWith('-- Standard '))
  assert.ok(marker)
  const copies = migrations().filter((f) => read(f).includes(marker))
  assert.ok(copies.length > 1)
  const said = section('§0.6:')
  for (const file of copies) assert.ok(said.includes(file.split('/').pop()), `${file} is not named`)
  assert.doesNotMatch(said, /start of its first migration/)
  const header = read('packages/events/src/plumbing.ts').split('\nimport ')[0].replace(/\n\/\/ ?/g, ' ')
  assert.match(header, /BYTE-FOR-BYTE/)
  assert.doesNotMatch(header, /its first (hash-locked )?migration/)
})

test('the DB-IDT-IMPORTROW row names the rejection reasons that are no validation result', () => {
  const source = read('packages/member-import/src/validate.ts')
  const reasons = [...source.match(/export type RejectReason =([^\n]*\n(?:\s+\|[^\n]*\n)+)/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1])
  const results = source.match(/validation_result enum\n\/\/ \(([^)]*)\)/)[1].split(/[\s,/]+/).filter(Boolean)
  const extra = reasons.filter((r) => !results.includes(r))
  assert.ok(extra.length > 0 && extra.length < reasons.length)
  const row = item(read(PAGE), '| `DB-IDT-IMPORTROW` |')
  for (const reason of extra) assert.ok(row.includes(`\`${reason}\``), `${reason} is not named`)
})

test('the customer_slug_check entry names the constraints that carry the rule', () => {
  const names = sqlFiles(PLATFORM).flatMap((f) => [...read(f).matchAll(/CONSTRAINT (\w+_customer_slug_check)\b/g)].map((m) => m[1]))
  assert.ok(names.length > 0)
  const said = item(read(PAGE), '- `customer_slug_check`:')
  for (const name of names) assert.ok(said.includes(`\`${name}\``), `${name} is not named`)
})

test('the key shape entry names the constraint that holds the shape', () => {
  const sql = read('services/kernel-api/migrations/authz/0004_idt_role_capability.sql')
  const [, name, shape] = sql.match(/CONSTRAINT (\w+)\s+CHECK \(capability_key ~ '([^']+)'\)/)
  assert.ok(read('services/kernel-api/test/authz/stepup.test.ts').includes(`const shape = /${shape}/`))
  const said = item(read(PAGE), '- "key shape":')
  assert.ok(said.includes(`\`${name}\``), `${name} is not named`)
})

test('the generated column entry names every column that a citation means', () => {
  assert.match(read(`${PLATFORM}/0004_plt_provisioning_step.sql`), /step_order\s+smallint\s+GENERATED ALWAYS AS/)
  assert.match(read('packages/provisioning/src/steps.ts'), /step_order is the column SCHEMA generates/)
  assert.match(read(GOV), /is_late\s+boolean\s+GENERATED ALWAYS AS/)
  const said = item(read(PAGE), '- "generated column":')
  assert.ok(said.includes('`gov.motion.is_late`'))
  assert.ok(said.includes('`plt.provisioning_step.step_order`'), 'step_order is not named')
})

test('the glossary explains the frequent marks and says that its table is not complete', () => {
  const marks = read('docs/glossary.md').split('## Marks in comments and tests')[1]
  for (const mark of ['`UX-<n>`', '`spec §<n>`', '`SP-<n>`', '`MED-<n>`', '`HIGH-<n>`', '`LOW-<n>`']) {
    assert.ok(marks.includes(mark), `${mark} has no row`)
  }
  assert.match(marks.replace(/\s+/g, ' '), /does not list every mark/)
})

test('the glossary links each design specification that is in the tree from the row of its letter', () => {
  const specs = readdirSync(join(ROOT, 'docs/design-specs')).filter((f) => f.endsWith('.md'))
  assert.ok(specs.length > 0)
  const marks = read('docs/glossary.md').split('## Marks in comments and tests')[1]
  for (const file of specs) {
    const letter = file.match(/^spec-([a-z])-/)?.[1].toUpperCase()
    assert.ok(letter, `${file} has no letter`)
    const row = item(marks, `| \`spec ${letter} …\``)
    assert.ok(row.includes(`](./design-specs/${file})`), `the row of spec ${letter} does not link ${file}`)
  }
  assert.doesNotMatch(marks.replace(/\s+/g, ' '), /Those documents are not in this repository/)
})
