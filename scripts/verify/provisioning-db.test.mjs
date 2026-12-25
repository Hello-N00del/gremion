// The provisioning package's database specs (packages/provisioning pnpm run test:integration: test/integration
// on one scratch PostgreSQL 18) as the integration part 'provisioning-db'. A vitest run that collected no file
// exits 0, and a beforeAll that throws reports every case of its file as SKIPPED, so the part pins every spec
// file on disk, a floor of passing cases, and no skips and no failures.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseWorkflow, verifyInvocations } from '../check-ci-verify-coverage.mjs'
import * as integration from './suites/integration.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SPECS = 'packages/provisioning/test/integration'

const files = () => integration.provisioningDbSpecFiles(ROOT)
const floor = () => integration.PROVISIONING_DB_MIN_TESTS
const provisioningPart = (over = {}) => ({
  label: '@gremion/provisioning database (test:integration)',
  toolMissing: null,
  unparseable: false,
  collected: floor(),
  passed: floor(),
  failed: 0,
  skipped: 0,
  skipsByFile: {},
  collectedFiles: files(),
  detail: '',
  ...over,
})

/** A scratch repo root holding `names` (paths relative to the spec folder), then `body(root)`. */
function withTree(names, body) {
  const root = mkdtempSync(path.join(tmpdir(), 'provisioning-specs-'))
  try {
    for (const name of names) {
      const file = path.join(root, ...SPECS.split('/'), ...name.split('/'))
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, '')
    }
    return body(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('the provisioning-db part is registered', () => {
  assert.equal(typeof integration.INTEGRATION_PARTS['provisioning-db'], 'function')
})

test('the provisioning-db part is run by verify-integration-db and by no other job', () => {
  const ci = readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
  const where = verifyInvocations(parseWorkflow(ci))
    .filter((i) => i.names.includes('integration:provisioning-db'))
    .map((i) => i.jobId)
  assert.deepEqual(where, ['verify-integration-db'])
})

test('provisioning-db: the pinned spec files are the *.int.test.ts files of the spec folder, at any depth', () => {
  const tree = ['a.int.test.ts', 'a.test.ts', 'scratch.ts', 'run.mjs', 'nested/deeper/b.int.test.ts', '../outside.int.test.ts']
  withTree(tree, (root) => {
    assert.deepEqual(integration.provisioningDbSpecFiles(root), [`${SPECS}/a.int.test.ts`, `${SPECS}/nested/deeper/b.int.test.ts`])
  })
})

test('provisioning-db: the spec files of this repository are found, and the floor covers the suite', () => {
  const found = files()
  assert.ok(found.length >= 7, found.join(', '))
  for (const f of found) assert.match(f, /^packages\/provisioning\/test\/integration\/([\w-]+\/)*[\w-]+\.int\.test\.ts$/)
  assert.ok(floor() >= 163, `floor ${floor()}`)
})

test('provisioning-db: every spec file collected, at or above the floor, none skipped or failed is a pass', () => {
  const p = integration.judgeProvisioningDb(provisioningPart(), { files: files() })
  assert.equal(p.failed, 0, JSON.stringify(p))
  assert.equal(p.passed, floor())
})

test('provisioning-db: a green exit that missed a file, skipped a case or ran too few is a failure, never a pass', () => {
  /** @type {{what: string, over: Record<string, unknown>, expected: RegExp}[]} */
  const cases = [
    { what: 'zero tests', over: { collected: 0, passed: 0, collectedFiles: [] }, expected: /was not among the files vitest reported running/ },
    { what: 'one file was not collected', over: { collectedFiles: files().slice(1) }, expected: /was not among the files vitest reported running/ },
    { what: 'a file whose beforeAll threw reports its cases skipped', over: { skipped: 8, passed: floor() - 8 }, expected: /skipped 8 case\(s\)/ },
    { what: 'one skipped case above the floor', over: { collected: floor() + 1, skipped: 1 }, expected: /skipped 1 case\(s\)/ },
    { what: 'fewer cases than the floor', over: { collected: 10, passed: 10 }, expected: new RegExp(`only 10 of the ${floor()} `) },
  ]
  for (const { what, over, expected } of cases) {
    const p = integration.judgeProvisioningDb(provisioningPart(over), { files: files() })
    assert.ok(p.failed >= 1, `${what}: ${JSON.stringify(p)}`)
    assert.match(p.detail, expected, what)
  }
})

test('provisioning-db: no spec file on disk is a failure (an empty directory must not read as a pass)', () => {
  withTree(['scratch.ts'], (root) => {
    const none = integration.provisioningDbSpecFiles(root)
    assert.deepEqual(none, [])
    const p = integration.judgeProvisioningDb(provisioningPart(), { files: none })
    assert.ok(p.failed >= 1, JSON.stringify(p))
    assert.match(p.detail, /no spec file found/)
  })
})
