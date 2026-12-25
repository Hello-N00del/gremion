// The integration parts for the database suites outside the web app (suites/integration-modules.mjs). A
// vitest run that collected no file exits 0, and a skipped case or a spec file the config stopped
// including is as quiet, so each part pins the spec files on disk, no skips and a floor of passing cases.
// No container is started here: the runs themselves are proved by the CI job.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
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
const sorted = (list) => list.toSorted((a, b) => a.localeCompare(b, 'en'))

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
  assert.deepEqual(modules.kernelApiDbSpecFiles(ROOT), sorted(named.map((m) => `services/kernel-api/${m[1]}`)))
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

// ── the module database specs ────────────────────────────────────────────────

const MODULE_IDS = Object.keys(modules.MODULE_DB_SUITES)
const specsOf = (id) => modules.moduleDbSpecFiles(ROOT, id)
const modulePartOf = (id, over = {}) => ({
  label: id,
  toolMissing: null,
  unparseable: false,
  collected: 3,
  passed: 3,
  failed: 0,
  skipped: 0,
  skipsByFile: {},
  collectedFiles: specsOf(id),
  detail: '',
  ...over,
})

/**
 * moduleDbPart with docker and vitest scripted: what it would start, what each module's run is handed
 * and what is removed again. `fail` names a docker call to fail, `vitest` overrides a module's part.
 */
function scripted({ fail = () => false, vitest = () => ({}), hasTool = () => true, readImage = () => 'postgres:18-test' } = {}) {
  const docker = []
  const runs = []
  let next = 40000
  const ports = new Map()
  let clock = 0
  const exec = (cmd, args) => {
    if (cmd !== 'docker') return { code: 0, stdout: '', stderr: '' } // the broker probe
    docker.push(args)
    if (fail(args)) return { code: 1, stdout: '', stderr: 'scripted failure' }
    if (args[0] === 'run') ports.set(args[args.indexOf('--name') + 1], (next += 1))
    if (args[0] === 'exec') return { code: 0, stdout: '1\n', stderr: '' }
    if (args[0] === 'port') return { code: 0, stdout: `127.0.0.1:${ports.get(args[1])}\n`, stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const part = modules.moduleDbPart({
    root: ROOT,
    hasTool,
    exec,
    ...(readImage ? { readImage } : {}),
    sleep: () => {},
    now: () => (clock += 1000),
    runVitest: (options) => {
      runs.push(options)
      return modulePartOf(options.label, vitest(options.label))
    },
  })
  const started = docker.filter((a) => a[0] === 'run').map((a) => a[a.indexOf('--name') + 1])
  const removed = docker.filter((a) => a[0] === 'rm').map((a) => a.at(-1))
  return { part, docker, runs, started, removed }
}

test('the module-db part is registered and run by verify-integration-modules alone', () => {
  assert.equal(typeof INTEGRATION_PARTS['module-db'], 'function')
  assert.deepEqual(jobsRunning('integration:module-db'), ['verify-integration-modules'])
})

test('every module with database specs is in the table, and no other', () => {
  const found = readdirSync(path.join(ROOT, 'modules'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(ROOT, 'modules', e.name, 'test')))
    .filter((e) => readdirSync(path.join(ROOT, 'modules', e.name, 'test'), { recursive: true }).some((f) => f.endsWith('.integration.test.ts')))
    .map((e) => e.name)
  assert.deepEqual(sorted(MODULE_IDS), sorted(found))
})

test("each module's table row says what its integration config includes and what its specs read", () => {
  for (const [id, suite] of Object.entries(modules.MODULE_DB_SUITES)) {
    const config = read(`modules/${id}/vitest.integration.config.ts`)
    const included = [...(/include: \[([^\]]*)\]/.exec(config)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1])
    assert.deepEqual(included, ['test/**/*.integration.test.ts', ...(suite.relay ? ['test/relay.test.ts'] : [])], `${id} include`)

    const testDir = path.join(ROOT, 'modules', id, 'test')
    const sources = readdirSync(testDir, { recursive: true }).filter((f) => f.endsWith('.ts'))
    const text = sources.map((f) => readFileSync(path.join(testDir, f), 'utf8')).join('\n')
    assert.ok(text.includes(`'${suite.urlEnv}'`) || text.includes(`process.env.${suite.urlEnv}`), `${id} does not read ${suite.urlEnv}`)
    const containerEnv = /\b([A-Z]+_TEST_PG_CONTAINER)\b/.exec(text)?.[1]
    assert.equal(suite.containerEnv, containerEnv, `${id} container variable`)
    assert.equal(Boolean(suite.broker), text.includes('process.env.NATS_TEST_URL'), `${id} broker`)
  }
})

test("a module's spec files are its *.integration.test.ts and, where the config names it, test/relay.test.ts", () => {
  const tree = ['calendar', 'board'].flatMap((id) =>
    ['a.integration.test.ts', 'nested/b.integration.test.ts', 'relay.test.ts', 'c.test.ts', 'support/x.ts'].map((f) => `modules/${id}/test/${f}`),
  )
  withTree(tree, (root) => {
    assert.deepEqual(modules.moduleDbSpecFiles(root, 'calendar'), [
      'modules/calendar/test/a.integration.test.ts',
      'modules/calendar/test/nested/b.integration.test.ts',
      'modules/calendar/test/relay.test.ts',
    ])
    assert.deepEqual(modules.moduleDbSpecFiles(root, 'board'), ['modules/board/test/a.integration.test.ts', 'modules/board/test/nested/b.integration.test.ts'])
  })
})

test('a module passes only when every spec file ran, no case was skipped and at least one passed', () => {
  const judge = (over) => modules.judgeModuleDb('board', modulePartOf('board', over), { files: specsOf('board') })
  assert.equal(judge().failed, 0)
  const [first, ...others] = specsOf('board')
  assert.match(judge({ collectedFiles: others }).detail, new RegExp(`${first} was not among the files`))
  assert.match(judge({ skipped: 1 }).detail, /skipped 1 case/)
  assert.match(judge({ collected: 0, passed: 0 }).detail, /only 0 of the 1 board database cases passed/)
  assert.equal(judge({ passed: 2, failed: 1 }).failed, 1)
  assert.match(modules.judgeModuleDb('board', modulePartOf('board'), { files: [] }).detail, /no spec file found under modules\/board\/test/)
})

test('each module gets a scratch server of its own, on a loopback port, and its own variables', () => {
  const { part, docker, runs, started, removed } = scripted()
  assert.equal(part.failed, 0, part.detail)
  assert.equal(part.collected, 3 * MODULE_IDS.length)
  assert.equal(part.passed, 3 * MODULE_IDS.length)
  assert.deepEqual(runs.map((r) => r.label), MODULE_IDS)

  const servers = docker.filter((a) => a[0] === 'run' && a.includes('postgres:18-test'))
  assert.equal(servers.length, MODULE_IDS.length)
  for (const args of servers) {
    // The handover specs log in as roles without a password, which only a server that trusts admits.
    assert.ok(args.includes('POSTGRES_HOST_AUTH_METHOD=trust'), args.join(' '))
    assert.equal(args[args.indexOf('-p') + 1], '127.0.0.1::5432')
  }
  for (const run of runs) {
    const suite = modules.MODULE_DB_SUITES[run.label]
    assert.equal(run.cwd, path.join(ROOT, 'modules', run.label))
    assert.deepEqual([run.cmd, ...run.args], ['pnpm', 'run', 'test:integration'])
    const url = new URL(run.env[suite.urlEnv])
    assert.equal(url.hostname, '127.0.0.1')
    assert.equal(url.username, 'postgres')
    assert.equal(url.password, '')
    assert.ok(url.port !== '' && url.port !== '5432', url.port)
    if (suite.containerEnv) assert.ok(started.includes(run.env[suite.containerEnv]), `${run.label} container`)
    if (suite.broker) assert.match(run.env.NATS_TEST_URL, /^nats:\/\/127\.0\.0\.1:\d+$/)
    else assert.equal(run.env.NATS_TEST_URL, undefined)
  }
  assert.equal(docker.filter((a) => a[0] === 'run' && a.includes(modules.NATS_IMAGE)).length, 1)
  assert.equal(started.length, MODULE_IDS.length + 1)
  assert.deepEqual(sorted(removed), sorted(started))
})

test('the servers run the digest-pinned PostgreSQL 18 image of the kernel compose file', () => {
  const { part, docker } = scripted({ readImage: null })
  assert.equal(part.failed, 0, part.detail)
  const images = docker.filter((a) => a[0] === 'run' && a.includes('POSTGRES_HOST_AUTH_METHOD=trust')).map((a) => a.at(-1))
  assert.equal(images.length, MODULE_IDS.length)
  for (const image of images) assert.match(image, /^postgres:18[^@]*@sha256:[0-9a-f]{64}$/)
})

test('an image that cannot be read is named, and nothing is started', () => {
  const { part, docker } = scripted({
    readImage: () => {
      throw new Error('no anchor in the compose file')
    },
  })
  assert.equal(part.unparseable, true)
  assert.match(part.detail, /no database image: no anchor in the compose file/)
  assert.equal(docker.length, 0)
})

test('one failing module does not stop the others, and each is named with its result', () => {
  const { part, runs, started, removed } = scripted({
    vitest: (id) => {
      if (id === 'board') throw new Error('boom in board')
      if (id === 'calendar') return { unparseable: true, detail: 'no report' }
      if (id === 'content') return { skipped: 2 }
      return {}
    },
  })
  assert.equal(runs.length, MODULE_IDS.length)
  assert.equal(part.unparseable, false)
  assert.equal(part.failed, 3)
  assert.match(part.detail, /^board: FAILED.*boom in board/m)
  assert.match(part.detail, /^calendar: FAILED.*no report/m)
  assert.match(part.detail, /^content: FAILED/m)
  assert.match(part.detail, /^vault: 3 passed$/m)
  assert.deepEqual(sorted(removed), sorted(started))
})

test('a server that does not start fails its module and is still removed', () => {
  const { part, runs, started, removed } = scripted({ fail: (args) => args[0] === 'run' && args.some((a) => a.endsWith('-finance')) })
  assert.equal(part.failed, 1)
  assert.match(part.detail, /^finance: FAILED.*docker run failed/m)
  assert.ok(!runs.some((r) => r.label === 'finance'))
  assert.equal(runs.length, MODULE_IDS.length - 1)
  // The one `docker run` refused is removed by name too: it can leave a created container behind.
  assert.ok(removed.some((name) => name.endsWith('-finance')))
  assert.deepEqual(sorted(removed), sorted(started))
})

test('a broker that does not start is named, and leaves its variable unset', () => {
  const { part, runs } = scripted({ fail: (args) => args[0] === 'run' && args.includes(modules.NATS_IMAGE) })
  assert.match(part.detail, /^broker: docker run failed/m)
  assert.ok(runs.every((r) => r.env.NATS_TEST_URL === undefined))
})

test('module-db: without docker the part says so instead of running', () => {
  const { part, docker } = scripted({ hasTool: () => false })
  assert.equal(part.toolMissing, 'docker')
  assert.equal(docker.length, 0)
})

test('the broker image is the one the ports proof runs', () => {
  assert.equal(modules.NATS_IMAGE, /^IMAGE="\$\{NATS_TEST_IMAGE:-([^}]+)\}"$/m.exec(read('packages/ports/scripts/nats-test.sh'))?.[1])
})

test('the broker probe accepts a JetStream greeting and nothing less', async () => {
  const probe = (port) =>
    new Promise((resolve) => execFile(process.execPath, ['-e', modules.JETSTREAM_PROBE, String(port)], { timeout: 10_000 }, (error) => resolve(error ? (error.code ?? 1) : 0)))
  for (const [greeting, expected] of [
    ['INFO {"server_id":"x","jetstream":true}\r\n', 0],
    ['INFO {"server_id":"x"}\r\n', 1],
  ]) {
    const server = createServer((socket) => {
      socket.on('error', () => {}) // the probe exits without reading to the end
      socket.end(greeting)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      assert.equal(await probe(server.address().port), expected, greeting)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }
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
