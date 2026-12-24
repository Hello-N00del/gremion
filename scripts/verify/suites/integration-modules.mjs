// The integration parts for the database suites outside the web app. suites/integration.mjs adds them to
// INTEGRATION_PARTS, so they run as `verify --only integration:<part>`; CI runs them in
// verify-integration-modules.
//
// combine-records.mjs reads the part names through this file in a job that installs nothing: keep the
// static imports to node: built-ins and scripts/verify/lib.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { judgeDbSuite, specFilesUnder } from '../lib/db-suite.mjs'
import { headSha } from '../lib/git.mjs'
import { run, toolAvailable } from '../lib/proc.mjs'
import { REPO_ROOT, runVitestJson } from '../lib/vitest.mjs'

// ── the kernel API's own database suite ──────────────────────────────────────

const KERNEL_API_TEST_DIR = 'services/kernel-api/test'
// What services/kernel-api/vitest.integration.config.ts excludes: the live proof needs a broker (proof.sh),
// and the other two folders are the authorisation suite (part kernel-authz-db).
const KERNEL_API_EXCLUDED = [`${KERNEL_API_TEST_DIR}/bodies/live.int.test.ts`, `${KERNEL_API_TEST_DIR}/authz/`, `${KERNEL_API_TEST_DIR}/isolation/body/`]

/**
 * The sum of the `integration` block of services/kernel-api/test/suite-size.test.ts; dropping a case means
 * lowering it here, in review.
 */
export const KERNEL_API_DB_MIN_TESTS = 66

/** The repo-relative spec files of the kernel API's integration suite, as they stand on disk. */
export function kernelApiDbSpecFiles(root) {
  return specFilesUnder(root, KERNEL_API_TEST_DIR, '.int.test.ts').filter((f) => !KERNEL_API_EXCLUDED.some((x) => f === x || (x.endsWith('/') && f.startsWith(x))))
}

/**
 * @param {Parameters<typeof judgeDbSuite>[0]} part a runVitestJson part
 * @param {{files: string[]}} expected the spec files on disk
 */
export function judgeKernelApiDb(part, { files }) {
  return judgeDbSuite(part, { files, where: KERNEL_API_TEST_DIR, suite: 'kernel API integration', floor: KERNEL_API_DB_MIN_TESTS })
}

/**
 * `pnpm run test:integration` in services/kernel-api. The harness (test/harness/stack.mjs) starts one
 * scratch PostgreSQL 18 and a PgBouncer by explicit name, runs vitest with the arguments it was given and
 * removes both. Two spec files start a Keycloak container of their own.
 */
export function kernelApiDbPart({ root, runVitest = runVitestJson, hasTool = toolAvailable }) {
  const label = 'kernel-api integration (test:integration)'
  if (!hasTool('docker')) return { label, toolMissing: 'docker' }
  const cwd = path.join(root, 'services', 'kernel-api')
  return judgeKernelApiDb(runVitest({ label, cwd, cmd: 'pnpm', args: ['run', 'test:integration'], root }), { files: kernelApiDbSpecFiles(root) })
}

// ── the module database specs ────────────────────────────────────────────────

/**
 * The modules with database specs under modules/<id>/test: the variable that names their scratch server,
 * the one that names its container (the specs run the database's own tools inside it), whether
 * test/relay.test.ts belongs to the suite, and whether a spec needs the broker.
 */
export const MODULE_DB_SUITES = {
  board: { urlEnv: 'BOARD_TEST_PG_URL', containerEnv: 'BOARD_TEST_PG_CONTAINER' },
  calendar: { urlEnv: 'CALENDAR_TEST_PG_URL', containerEnv: 'CALENDAR_TEST_PG_CONTAINER', relay: true, broker: true },
  content: { urlEnv: 'CONTENT_TEST_PG_URL', relay: true, broker: true },
  finance: { urlEnv: 'FINANCE_TEST_PG_URL' },
  handover: { urlEnv: 'HANDOVER_TEST_PG_URL', containerEnv: 'HANDOVER_TEST_PG_CONTAINER' },
  publishing: { urlEnv: 'NEWSLETTER_TEST_PG_URL', relay: true, broker: true },
  vault: { urlEnv: 'VAULT_TEST_PG_URL' },
}

/** The image packages/ports/scripts/nats-test.sh runs. */
export const NATS_IMAGE = 'nats:2.12-alpine'

/**
 * Exit 0 when 127.0.0.1:<argv[1]> greets as a NATS server with JetStream: a published port accepts
 * connections before the server behind it answers.
 */
export const JETSTREAM_PROBE = [
  "const socket = require('node:net').connect(Number(process.argv[1]), '127.0.0.1')",
  "let seen = ''",
  'const done = (code) => process.exit(code)',
  "socket.setTimeout(2000, () => done(1))",
  "socket.on('data', (data) => {",
  '  seen += data',
  '  if (seen.includes(String.fromCharCode(10))) done(/^INFO .*"jetstream":true/.test(seen) ? 0 : 1)',
  '})',
  "socket.on('error', () => done(1))",
  "socket.on('close', () => done(1))",
].join('\n')

const READY_TIMEOUT_MS = 90_000

// Synchronous, as the whole suite is.
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** The kernel's digest-pinned PostgreSQL 18 image, read the way the database harnesses read it. */
function postgresImage() {
  // Loaded on use: the gate job reads this file's part names and needs nothing of the harness.
  return createRequire(import.meta.url)('../../../packages/tenant-store/test/harness/stack.mjs').moduleImage()
}

/** The repo-relative spec files of a module's database suite, as they stand on disk. */
export function moduleDbSpecFiles(root, id) {
  const dir = `modules/${id}/test`
  const relay = `${dir}/relay.test.ts`
  const specs = specFilesUnder(root, dir, '.integration.test.ts')
  return MODULE_DB_SUITES[id].relay && existsSync(path.join(root, ...relay.split('/'))) ? [...specs, relay] : specs
}

/**
 * @param {string} id the module
 * @param {Parameters<typeof judgeDbSuite>[0]} part a runVitestJson part
 * @param {{files: string[]}} expected the module's spec files on disk
 */
export function judgeModuleDb(id, part, { files }) {
  return judgeDbSuite(part, { files, where: `modules/${id}/test`, suite: `${id} database`, floor: 1 })
}

/**
 * Starts a container by name, its port published on an ephemeral loopback port, and waits until `ready`
 * holds twice in a row. The caller removes it by name, whatever this returns.
 */
function startContainer({ exec, sleep, now, name, port, runArgs, ready }) {
  const started = exec('docker', ['run', '-d', '--name', name, '-p', `127.0.0.1::${port}`, ...runArgs])
  if (started.code !== 0) return { ok: false, detail: `docker run failed: ${String(started.stderr || started.stdout)}` }
  const deadline = now() + READY_TIMEOUT_MS
  let streak = 0
  while (now() < deadline) {
    const published = /:(\d+)\s*$/m.exec(exec('docker', ['port', name, `${port}/tcp`]).stdout)?.[1]
    streak = published && ready(Number(published)) ? streak + 1 : 0
    if (streak >= 2) return { ok: true, port: Number(published) }
    sleep(500)
  }
  return { ok: false, detail: `${name} never became ready within ${READY_TIMEOUT_MS / 1000}s` }
}

const removeContainer = (exec, name) => exec('docker', ['rm', '-f', '-v', name])

/** One module's run: a scratch server of its own, the module's `test:integration`, then the server is removed. */
function runModule({ id, suite, root, name, brokerUrl, image, exec, sleep, now, runVitest }) {
  try {
    // trust: the handover specs log in as roles that have no password. The port is loopback only.
    const server = startContainer({
      exec,
      sleep,
      now,
      name,
      port: 5432,
      runArgs: ['-e', 'POSTGRES_HOST_AUTH_METHOD=trust', image],
      // Over TCP: the image's first, temporary server answers on the socket only.
      ready: () => {
        const probe = exec('docker', ['exec', name, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-tAc', 'SELECT 1'])
        return probe.code === 0 && probe.stdout.trim() === '1'
      },
    })
    if (!server.ok) return { label: id, unparseable: true, detail: server.detail }

    const env = { ...process.env, [suite.urlEnv]: `postgres://postgres@127.0.0.1:${server.port}/postgres` }
    if (suite.containerEnv) env[suite.containerEnv] = name
    // Nothing from the caller's shell may point a spec at another server.
    delete env.NATS_TEST_URL
    delete env.CALENDAR_TEST_PG_ADMIN_USER
    if (suite.broker && brokerUrl) env.NATS_TEST_URL = brokerUrl

    const part = runVitest({ label: id, cwd: path.join(root, 'modules', id), cmd: 'pnpm', args: ['run', 'test:integration'], env, root })
    return judgeModuleDb(id, part, { files: moduleDbSpecFiles(root, id) })
  } catch (err) {
    return { label: id, unparseable: true, detail: String(err?.message ?? err) }
  } finally {
    removeContainer(exec, name)
  }
}

/**
 * The seven results as one part. A module without a result counts as one failure, so that it never
 * erases what the others reported; each module has its own line in `detail`.
 */
function combineModuleResults(label, results, notes = []) {
  const out = { label, toolMissing: null, unparseable: false, collected: 0, passed: 0, failed: 0, skipped: 0, skipsByFile: {} }
  const lines = [...notes]
  for (const { id, part } of results) {
    if (part.toolMissing) {
      out.toolMissing ??= part.toolMissing
      lines.push(`${id}: FAILED, missing tool: ${part.toolMissing}`)
      continue
    }
    if (part.unparseable) {
      out.collected += 1
      out.failed += 1
      lines.push(`${id}: FAILED, no result: ${part.detail}`)
      continue
    }
    for (const key of ['collected', 'passed', 'failed', 'skipped']) out[key] += part[key] ?? 0
    Object.assign(out.skipsByFile, part.skipsByFile ?? {})
    lines.push((part.failed ?? 0) > 0 || (part.skipped ?? 0) > 0 ? `${id}: FAILED (${part.passed} passed, ${part.failed} failed, ${part.skipped} skipped)\n${part.detail}` : `${id}: ${part.passed} passed`)
  }
  return { ...out, detail: lines.join('\n') }
}

/**
 * Every module's database specs, one module after the other, each on a fresh PostgreSQL 18, with one
 * JetStream server for the broker specs (they skip themselves without one). Plain `docker run`, every
 * container removed by name. All modules run even when one fails.
 */
export function moduleDbPart({ root, exec = run, runVitest = runVitestJson, hasTool = toolAvailable, sleep = sleepMs, now = Date.now, readImage = postgresImage }) {
  const label = 'module database specs (test:integration)'
  if (!hasTool('docker')) return { label, toolMissing: 'docker' }
  const prefix = `verify-${headSha(root).slice(0, 8)}-${process.pid}-mod`
  let image
  try {
    image = readImage()
  } catch (err) {
    return { label, unparseable: true, detail: `no database image: ${String(err?.message ?? err)}` }
  }
  const broker = `${prefix}-nats`
  const results = []
  const notes = []
  try {
    const nats = startContainer({
      exec,
      sleep,
      now,
      name: broker,
      port: 4222,
      runArgs: [NATS_IMAGE, '-js'],
      ready: (port) => exec(process.execPath, ['-e', JETSTREAM_PROBE, String(port)]).code === 0,
    })
    if (!nats.ok) notes.push(`broker: ${nats.detail}`)
    const brokerUrl = nats.ok ? `nats://127.0.0.1:${nats.port}` : null
    for (const [id, suite] of Object.entries(MODULE_DB_SUITES)) {
      results.push({ id, part: runModule({ id, suite, root, name: `${prefix}-${id}`, brokerUrl, image, exec, sleep, now, runVitest }) })
    }
  } finally {
    removeContainer(exec, broker)
  }
  return combineModuleResults(label, results, notes)
}

export const MODULE_INTEGRATION_PARTS = {
  'kernel-api': (root = REPO_ROOT) => kernelApiDbPart({ root }),
  'module-db': (root = REPO_ROOT) => moduleDbPart({ root }),
}
