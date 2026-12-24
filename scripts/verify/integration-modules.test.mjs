// The integration parts for the database suites outside the web app (suites/integration-modules.mjs). A
// vitest run that collected no file exits 0, and a skipped case or a spec file the config stopped
// including is as quiet, so each part pins the spec files on disk, no skips and a floor of passing cases.
// No container is started here: the runs themselves are proved by the CI job.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseWorkflow, verifyInvocations } from '../check-ci-verify-coverage.mjs'
import { INTEGRATION_PARTS } from './suites/integration.mjs'
import * as modules from './suites/integration-modules.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n')
const workflow = () => parseWorkflow(read('.github/workflows/ci.yml'))
const jobsRunning = (name) => verifyInvocations(workflow()).filter((i) => i.names.includes(name)).map((i) => i.jobId)

/** A scratch repo root holding `files` (repo-relative), then `body(root)`. */
function withTree(files, body) {
  const root = mkdtempSync(path.join(tmpdir(), 'integration-modules-'))
  try {
    for (const name of files) {
      const file = path.join(root, ...name.split('/'))
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, '')
    }
    return body(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// ── the kernel API's own database suite ──────────────────────────────────────

const KERNEL = 'services/kernel-api/test'

const kernelPart = (over = {}) => ({
  label: 'kernel-api integration (test:integration)',
  toolMissing: null,
  unparseable: false,
  collected: modules.KERNEL_API_DB_MIN_TESTS,
  passed: modules.KERNEL_API_DB_MIN_TESTS,
  failed: 0,
  skipped: 0,
  skipsByFile: {},
  collectedFiles: modules.kernelApiDbSpecFiles(ROOT),
  detail: '',
  ...over,
})
const judgeKernel = (over) => modules.judgeKernelApiDb(kernelPart(over), { files: modules.kernelApiDbSpecFiles(ROOT) })

test('the kernel-api part is registered and run by verify-integration-modules alone', () => {
  assert.equal(INTEGRATION_PARTS['kernel-api'], modules.MODULE_INTEGRATION_PARTS['kernel-api'])
  assert.equal(typeof INTEGRATION_PARTS['kernel-api'], 'function')
  assert.deepEqual(jobsRunning('integration:kernel-api'), ['verify-integration-modules'])
})

test('kernel-api: the pinned spec files are what vitest.integration.config.ts includes', () => {
  const tree = [
    `${KERNEL}/app/a.int.test.ts`,
    `${KERNEL}/app/a.test.ts`,
    `${KERNEL}/migrate/nested/b.int.test.ts`,
    `${KERNEL}/bodies/live.int.test.ts`,
    `${KERNEL}/authz/c.int.test.ts`,
    `${KERNEL}/isolation/body/d.int.test.ts`,
  ]
  withTree(tree, (root) => {
    assert.deepEqual(modules.kernelApiDbSpecFiles(root), [`${KERNEL}/app/a.int.test.ts`, `${KERNEL}/migrate/nested/b.int.test.ts`])
  })
  // The exclusions above are the config's: a fourth one there needs a line in the suite.
  const config = read('services/kernel-api/vitest.integration.config.ts')
  assert.match(config, /include: \['test\/\*\*\/\*\.int\.test\.ts'\]/)
  assert.match(config, /exclude: \['test\/bodies\/live\.int\.test\.ts', 'test\/authz\/\*\*', 'test\/isolation\/body\/\*\*', '\*\*\/node_modules\/\*\*'\]/)
})

test('kernel-api: the floor and the files are the integration block of suite-size.test.ts', () => {
  const block = /\n  integration: \{\n([\s\S]*?)\n  \},\n/.exec(read(`${KERNEL}/suite-size.test.ts`))?.[1]
  assert.ok(block, 'suite-size.test.ts has no integration block')
  const named = [...block.matchAll(/'(test\/[^']+\.int\.test\.ts)': (\d+),/g)]
  assert.equal(modules.KERNEL_API_DB_MIN_TESTS, named.reduce((sum, m) => sum + Number(m[2]), 0))
  assert.deepEqual(modules.kernelApiDbSpecFiles(ROOT), named.map((m) => `services/kernel-api/${m[1]}`).toSorted())
})

test('kernel-api: every spec file collected, at or above the floor, none skipped or failed is a pass', () => {
  const part = kernelPart()
  assert.equal(modules.judgeKernelApiDb(part, { files: modules.kernelApiDbSpecFiles(ROOT) }), part)
})

test('kernel-api: a green exit that missed a file, skipped a case or ran too few is a failure', () => {
  const [first, ...others] = modules.kernelApiDbSpecFiles(ROOT)
  for (const [over, said] of [
    [{ collectedFiles: others }, new RegExp(`${first} was not among the files`)],
    [{ skipped: 1 }, /skipped 1 case/],
    [{ passed: modules.KERNEL_API_DB_MIN_TESTS - 1 }, /only \d+ of the \d+ kernel API integration cases passed/],
  ]) {
    const part = judgeKernel(over)
    assert.equal(part.failed, 1, JSON.stringify(over))
    assert.match(part.detail, said)
  }
  assert.match(modules.judgeKernelApiDb(kernelPart(), { files: [] }).detail, /no spec file found/)
})

test('the kernel-api part runs test:integration in services/kernel-api', () => {
  const calls = []
  const part = modules.kernelApiDbPart({
    root: ROOT,
    hasTool: () => true,
    runVitest: (options) => {
      calls.push(options)
      return kernelPart()
    },
  })
  assert.equal(part.failed, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].cwd, path.join(ROOT, 'services', 'kernel-api'))
  assert.deepEqual([calls[0].cmd, ...calls[0].args], ['pnpm', 'run', 'test:integration'])
})

test('kernel-api: without docker the part says so instead of running', () => {
  const part = modules.kernelApiDbPart({ root: ROOT, hasTool: () => false, runVitest: () => assert.fail('must not run') })
  assert.equal(part.toolMissing, 'docker')
})

// ── the CI job ───────────────────────────────────────────────────────────────

test('the job pulls the Keycloak image of the two proofs before verify starts', () => {
  const images = ['audience', 'stepup-deny'].map((name) => /const IMAGE = '([^']+)'/.exec(read(`${KERNEL}/keycloak/${name}.int.test.ts`))?.[1])
  assert.ok(images[0] && images[0] === images[1], `the two proofs name ${images.join(' and ')}`)
  const steps = workflow().jobs['verify-integration-modules']?.steps ?? []
  const pull = steps.findIndex((s) => String(s.run ?? '').trim() === `docker pull ${images[0]}`)
  const verify = steps.findIndex((s) => s.id === 'verify')
  assert.ok(pull >= 0 && verify > pull, `no step pulls ${images[0]} before verify`)
})

// The gate job runs combine-records.mjs with no `pnpm install` and reads the part names through this file.
test('the suite file loads with node built-ins and scripts/verify/lib alone', () => {
  const imports = [...read('scripts/verify/suites/integration-modules.mjs').matchAll(/^import [^\n]*? from '([^']+)'/gm)].map((m) => m[1])
  assert.ok(imports.length > 0)
  for (const from of imports) assert.match(from, /^(?:node:|\.\.\/lib\/)/)
})
