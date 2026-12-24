// The kernel API's authorisation database suites (services/kernel-api pnpm run test:authz-int: test/authz
// and test/isolation/body on one scratch PostgreSQL 18) as the integration part 'kernel-authz-db'. A vitest
// run that collected no file exits 0, and a beforeAll that throws reports every case of its file as SKIPPED,
// so the part pins every spec file on disk, a floor of passing cases, and no skips and no failures.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseWorkflow, verifyInvocations } from '../check-ci-verify-coverage.mjs'
import * as integration from './suites/integration.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const AUTHZ = 'services/kernel-api/test/authz'
const BODY = 'services/kernel-api/test/isolation/body'

const files = () => integration.kernelAuthzDbSpecFiles(ROOT)
const floor = () => integration.KERNEL_AUTHZ_DB_MIN_TESTS
const kernelPart = (over = {}) => ({
  label: 'kernel-api authorisation database (test:authz-int)',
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

/** A scratch repo root holding `names` (paths relative to services/kernel-api/test), then `body(root)`. */
function withTree(names, body) {
  const root = mkdtempSync(path.join(tmpdir(), 'kernel-authz-specs-'))
  try {
    for (const name of names) {
      const file = path.join(root, 'services', 'kernel-api', 'test', ...name.split('/'))
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, '')
    }
    return body(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('the kernel-authz-db part is registered', () => {
  assert.equal(typeof integration.INTEGRATION_PARTS['kernel-authz-db'], 'function')
})

test('the kernel-authz-db part is run by verify-integration-db and by no other job', () => {
  const ci = readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
  const where = verifyInvocations(parseWorkflow(ci))
    .filter((i) => i.names.includes('integration:kernel-authz-db'))
    .map((i) => i.jobId)
  assert.deepEqual(where, ['verify-integration-db'])
})

test('kernel-authz-db: the pinned spec files are the *.int.test.ts files of both folders, at any depth', () => {
  const tree = [
    'authz/a.int.test.ts',
    'authz/a.test.ts',
    'authz/world.ts',
    'authz/fixtures/notes.md',
    'authz/nested/deeper/b.int.test.ts',
    'isolation/body/c.int.test.ts',
    'isolation/body/harness.ts',
    'bodies/outside.int.test.ts',
  ]
  withTree(tree, (root) => {
    assert.deepEqual(integration.kernelAuthzDbSpecFiles(root), [`${AUTHZ}/a.int.test.ts`, `${AUTHZ}/nested/deeper/b.int.test.ts`, `${BODY}/c.int.test.ts`])
  })
})

test('kernel-authz-db: missing spec folders list no file', () => {
  assert.deepEqual(integration.kernelAuthzDbSpecFiles(path.join(tmpdir(), 'kernel-authz-specs-does-not-exist')), [])
})

test('kernel-authz-db: the spec files of this repository come from both folders, and the floor covers the suite', () => {
  const found = files()
  assert.ok(found.length >= 27, found.join(', '))
  assert.ok(found.some((f) => f.startsWith(`${AUTHZ}/`)), found.join(', '))
  assert.ok(found.some((f) => f.startsWith(`${BODY}/`)), found.join(', '))
  for (const f of found) assert.match(f, /^services\/kernel-api\/test\/(authz|isolation\/body)\/([\w-]+\/)*[\w-]+\.int\.test\.ts$/)
  assert.ok(floor() >= 581, `floor ${floor()}`)
})

test('kernel-authz-db: every spec file collected, at or above the floor, none skipped or failed is a pass', () => {
  const p = integration.judgeKernelAuthzDb(kernelPart(), { files: files() })
  assert.equal(p.failed, 0, JSON.stringify(p))
  assert.equal(p.passed, floor())
})

test('kernel-authz-db: a green exit that missed a file, skipped a case or ran too few is a failure, never a pass', () => {
  /** @type {{what: string, over: Record<string, unknown>, expected: RegExp}[]} */
  const cases = [
    { what: 'zero tests', over: { collected: 0, passed: 0, collectedFiles: [] }, expected: /was not among the files vitest reported running/ },
    { what: 'one file was not collected', over: { collectedFiles: files().slice(1) }, expected: /was not among the files vitest reported running/ },
    { what: 'a file whose beforeAll threw reports its cases skipped', over: { skipped: 8, passed: floor() - 8 }, expected: /skipped 8 case\(s\)/ },
    { what: 'one skipped case above the floor', over: { collected: floor() + 1, skipped: 1 }, expected: /skipped 1 case\(s\)/ },
    { what: 'fewer cases than the floor', over: { collected: 10, passed: 10 }, expected: new RegExp(`only 10 of the ${floor()} `) },
  ]
  for (const { what, over, expected } of cases) {
    const p = integration.judgeKernelAuthzDb(kernelPart(over), { files: files() })
    assert.ok(p.failed >= 1, `${what}: ${JSON.stringify(p)}`)
    assert.match(p.detail, expected, what)
  }
})

test('kernel-authz-db: no spec file on disk is a failure (an empty directory must not read as a pass)', () => {
  withTree(['authz/world.ts'], (root) => {
    const none = integration.kernelAuthzDbSpecFiles(root)
    assert.deepEqual(none, [])
    const p = integration.judgeKernelAuthzDb(kernelPart(), { files: none })
    assert.ok(p.failed >= 1, JSON.stringify(p))
    assert.match(p.detail, /no spec file found/)
  })
})

test('kernel-authz-db: a real failure keeps its detail and count; a missing docker or unparseable report passes through untouched', () => {
  const failed = integration.judgeKernelAuthzDb(kernelPart({ failed: 2, passed: 30, detail: 'boom', collectedFiles: files().slice(1) }), { files: files() })
  assert.equal(failed.failed, 2, 'the real failures are not counted twice')
  assert.match(failed.detail, /^boom/)
  assert.ok(failed.detail.includes(`${files()[0]} was not among the files vitest reported running`), failed.detail)
  const noDocker = { label: 'x', toolMissing: 'docker' }
  assert.deepEqual(integration.judgeKernelAuthzDb(noDocker, { files: files() }), noDocker)
  const noReport = { label: 'x', unparseable: true, detail: 'no report' }
  assert.deepEqual(integration.judgeKernelAuthzDb(noReport, { files: files() }), noReport)
})
