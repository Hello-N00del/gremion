// node --test guard (TASK-044-b): the enablement reader's two keys are declared by the env templates, which an installed
// host never re-renders, so the upgrade runbook owes ONE idempotent operator step in step 2 that gives state.env and both
// colour files the SAME generated value, and a SECOND once-per-host step AFTER the deploy that runs `gremion-tenant init`
// (the launcher runs the ACTIVE colour: before the deploy that is the old image, which cannot make the role). Both blocks
// are EXTRACTED from the runbook and RUN here (with the host paths pointed at a scratch directory), so the guard fails
// on the text the operator would paste.
// Top-level test() declarations only (scripts/verify/suites/unit.mjs cross-checks the declared count).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n')
const runbook = read('docs/ops/runbook/upgrade.md')

/** The runbook text between the start of step 2 and the start of step 3. */
function stepTwo() {
  const from = runbook.indexOf('\n2. **Refresh the host programs')
  const to = runbook.indexOf('\n3. **', from)
  assert.ok(from > 0 && to > from, 'upgrade.md has a step 2 and a step 3')
  return runbook.slice(from, to)
}

/** The runbook text from the start of step 10 to the next heading (the init step that comes after the deploy). */
function stepTen() {
  const from = runbook.indexOf('\n10. **')
  const to = runbook.indexOf('\n## ', from)
  assert.ok(from > 0 && to > from, 'upgrade.md has a step 10')
  return runbook.slice(from, to)
}

/** The fenced bash block of step 10 that creates the role. */
function initBlock() {
  const blocks = [...stepTen().matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  const hit = blocks.filter((b) => b.includes('gremion-tenant init'))
  assert.equal(hit.length, 1, 'exactly one bash block of step 10 runs gremion-tenant init')
  return hit[0]
}

/** The fenced bash block of step 2 that carries the enablement keys. */
function enablementBlock() {
  const blocks = [...stepTwo().matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  const hit = blocks.filter((b) => b.includes('UI_ENABLEMENT_DB_PASSWORD'))
  assert.equal(hit.length, 1, 'exactly one bash block of step 2 names UI_ENABLEMENT_DB_PASSWORD')
  return hit[0]
}

const ENV_FILES = ['state.env', 'app-blue.env', 'app-green.env']

/** Run the extracted block against a scratch env directory; returns what the operator would see and what is on disk. */
function runBlock(envDir, log, block = enablementBlock()) {
  const posix = (p) => p.replaceAll('\\', '/') // a Windows scratch path inside a bash script
  const script = [
    'set -u',
    `sudo() { shift 2; "$@"; }`, // `sudo -u gremion <cmd>` runs <cmd>
    `gremion-tenant() { echo "gremion-tenant $*" >> '${posix(log)}'; }`,
    block.replaceAll('/opt/gremion/etc/env', posix(envDir)),
  ].join('\n')
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8' })
  const files = Object.fromEntries(ENV_FILES.map((f) => [f, readFileSync(join(envDir, f), 'utf8')]))
  return { r, files }
}

function scratch(initial) {
  const dir = mkdtempSync(join(tmpdir(), 'enablement-keys-'))
  const envDir = join(dir, 'env')
  mkdirSync(envDir)
  for (const f of ENV_FILES) writeFileSync(join(envDir, f), initial[f] ?? 'EXISTING=1')
  const log = join(dir, 'init.log')
  writeFileSync(log, '')
  return { dir, envDir, log }
}

const keyOf = (text, key) => [...text.matchAll(new RegExp(`^${key}=(.*)$`, 'gm'))].map((m) => m[1])

test('both env templates declare the two keys, one generated sentinel group for the password', () => {
  for (const t of ['app', 'state']) {
    const text = read(`infra/host/templates/env/${t}.env.tmpl`)
    assert.match(text, /^UI_ENABLEMENT_DB_USER=gremion_ui_enablement$/m, t)
    assert.match(text, /^UI_ENABLEMENT_DB_PASSWORD=CHANGE_ME_GEN_alnum32_ui_enablement_db$/m, t)
  }
})

test('the app compose never requires the new keys (:?), so an installed host without them still renders and starts', () => {
  const compose = read('docker-compose.app.yml')
  assert.doesNotMatch(compose, /UI_ENABLEMENT_DB_(USER|PASSWORD):\?/)
  assert.match(compose, /^\s+UI_ENABLEMENT_DB_PASSWORD: \$\{UI_ENABLEMENT_DB_PASSWORD:-\}\s*$/m)
  assert.match(compose, /^\s+PLATFORM_ENABLEMENT_DATABASE_URL: \$\{UI_ENABLEMENT_DB_USER:\+\$\{UI_ENABLEMENT_DB_PASSWORD:\+postgresql:\/\/\$\{UI_ENABLEMENT_DB_USER\}:\$\{UI_ENABLEMENT_DB_PASSWORD\}@/m)
})

test('upgrade.md step 2 gives all three env files one value, appends without a re-render, never runs gremion-tenant init, and comes before the validation that fails on the keys', () => {
  const step = stepTwo()
  const block = enablementBlock()
  assert.match(block, /state\s+app-blue\s+app-green/, 'the block reaches state.env and both colour files')
  assert.doesNotMatch(block, /--force/, 'no re-render')
  assert.match(block, /tee -a/, 'the keys are appended')
  assert.doesNotMatch(block, /gremion-tenant init/, 'init before the deploy runs the OLD image and makes no role: it belongs after the deploy')
  assert.ok(step.indexOf('UI_ENABLEMENT_DB_PASSWORD') < step.indexOf('Then validate:'), 'the keys come before the env validation')
})

test('an init that makes gremion_ui_enablement comes AFTER the deploy (step 4) and has its post-condition line', () => {
  const deploy = runbook.indexOf('\n4. **Deploy.**')
  const ten = runbook.indexOf('\n10. **')
  assert.ok(deploy > 0 && ten > deploy, 'step 10 follows step 4')
  const block = initBlock()
  assert.match(block, /^gremion-tenant init\b/m)
  assert.match(block, /enablement reader/, 'the expected "init: enablement reader ... created|present" line is named')
  assert.match(stepTen(), /current-tag/, 'step 10 is run once the deploy recorded the release')
  assert.match(stepTen(), /app-<colour>\.env/, 'step 10 names the file init reads: the env file of the live colour (customer-ops.sh tc), not state.env')
  assert.doesNotMatch(stepTen(), /set from `state\.env`|keys from step 2\s+in `state\.env`/, 'init does not read state.env')
  const before = runbook.slice(0, deploy)
  assert.doesNotMatch(before, /gremion-tenant init\s+#[^\n]*gremion_ui_enablement/, 'no pre-deploy init line for this role')
  assert.match(runbook.slice(runbook.indexOf('## Post-condition'), runbook.indexOf('## Failure path')), /gremion_ui_enablement/, 'the post-condition observes the role on the running database')
})

test('step 10 runs init once, and a rerun is the same command (init is idempotent)', () => {
  const { dir, envDir, log } = scratch({})
  try {
    const run = runBlock(envDir, log, initBlock())
    assert.equal(run.r.status, 0, run.r.stderr)
    assert.equal(readFileSync(log, 'utf8'), 'gremion-tenant init\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the runbook block, run on three env files without the keys, writes ONE 32-hex value and the user into each, runs no init, and a rerun changes nothing', () => {
  const { dir, envDir, log } = scratch({})
  try {
    const first = runBlock(envDir, log)
    assert.equal(first.r.status, 0, first.r.stderr)
    const values = ENV_FILES.map((f) => keyOf(first.files[f], 'UI_ENABLEMENT_DB_PASSWORD'))
    for (const v of values) assert.equal(v.length, 1)
    assert.match(values[0][0], /^[0-9a-f]{32}$/)
    assert.equal(new Set(values.map((v) => v[0])).size, 1, 'one value across the three files')
    for (const f of ENV_FILES) {
      assert.deepEqual(keyOf(first.files[f], 'UI_ENABLEMENT_DB_USER'), ['gremion_ui_enablement'], f)
      assert.ok(first.files[f].startsWith('EXISTING=1\n'), `${f}: the line the file had stays whole (the append starts on its own line)`)
    }
    assert.ok(!first.r.stdout.includes(values[0][0]) && !first.r.stderr.includes(values[0][0]), 'the password is never printed')
    assert.equal(readFileSync(log, 'utf8'), '', 'step 2 runs no init: the old image would make no role')
    const second = runBlock(envDir, log)
    assert.equal(second.r.status, 0, second.r.stderr)
    assert.deepEqual(second.files, first.files, 'a rerun changes no file')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the runbook block after a partial run (one colour already has the keys) copies that value into the other files instead of minting a second', () => {
  const have = 'EXISTING=1\nUI_ENABLEMENT_DB_USER=gremion_ui_enablement\nUI_ENABLEMENT_DB_PASSWORD=' + 'ab'.repeat(16) + '\n'
  const { dir, envDir, log } = scratch({ 'app-green.env': have })
  try {
    const run = runBlock(envDir, log)
    assert.equal(run.r.status, 0, run.r.stderr)
    for (const f of ENV_FILES) {
      assert.deepEqual(keyOf(run.files[f], 'UI_ENABLEMENT_DB_PASSWORD'), ['ab'.repeat(16)], f)
      assert.equal(keyOf(run.files[f], 'UI_ENABLEMENT_DB_USER').length, 1, f)
    }
    assert.equal(run.files['app-green.env'], have, 'the file that had the keys is untouched')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the runbook block on a file with EMPTY UI_ENABLEMENT_DB_* lines leaves exactly one non-empty line per key (load_env refuses a duplicate key)', () => {
  const { dir, envDir, log } = scratch({
    'state.env': 'EXISTING=1\nUI_ENABLEMENT_DB_USER=\nUI_ENABLEMENT_DB_PASSWORD=\n',
    'app-blue.env': 'EXISTING=1\nUI_ENABLEMENT_DB_PASSWORD=\nOTHER=2\n',
  })
  try {
    const run = runBlock(envDir, log)
    assert.equal(run.r.status, 0, run.r.stderr)
    for (const f of ENV_FILES) {
      for (const k of ['UI_ENABLEMENT_DB_USER', 'UI_ENABLEMENT_DB_PASSWORD']) {
        const lines = keyOf(run.files[f], k)
        assert.equal(lines.length, 1, `${f}: one ${k} line (got ${JSON.stringify(lines)})`)
        assert.notEqual(lines[0], '', `${f}: ${k} is filled`)
      }
    }
    assert.match(run.files['app-blue.env'], /^OTHER=2$/m, 'neighbouring lines stay')
    const pw = ENV_FILES.map((f) => keyOf(run.files[f], 'UI_ENABLEMENT_DB_PASSWORD')[0])
    assert.equal(new Set(pw).size, 1, 'one value across the three files')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the dev stack carries the keys too: .env.example declares them and scripts/setup.sh mints the placeholder (init exits 2 without them)', () => {
  const example = read('.env.example')
  assert.match(example, /^UI_ENABLEMENT_DB_USER=gremion_ui_enablement$/m)
  const m = /^UI_ENABLEMENT_DB_PASSWORD=(CHANGE_ME\w+)$/m.exec(example)
  assert.ok(m, 'UI_ENABLEMENT_DB_PASSWORD missing from .env.example')
  assert.ok(read('scripts/setup.sh').includes(m[1]), `${m[1]} is not replaced by scripts/setup.sh`)
  assert.match(read('test/host/integration/pooled-stack-proof.sh'), /^UI_ENABLEMENT_DB_PASSWORD=/m, 'the pooled-stack proof renders the password into the app env')
})

test('upgrade.md has a changelog entry for the keys and its header version equals the newest entry', () => {
  const header = /^- Version: (\S+)$/m.exec(runbook)
  const newest = /^## Changelog\n\n- (\d+\.\d+\.\d+) [^\n]*/m.exec(runbook)
  assert.ok(header && newest)
  assert.equal(header[1], newest[1])
  // the entry of the release that introduced the keys, not the newest one: a later release adds its own entry above it
  const entry = /^- 9\.4\.0 [^\n]*/m.exec(runbook)
  assert.ok(entry && entry[0].includes('UI_ENABLEMENT_DB_USER'), 'the 9.4.0 changelog entry names the new key')
})

test('step 10 says what the consumer does: 503 on every toggleable module of every customer while the role is missing, and the order (role first, then the gremion-ui that reads level 1)', () => {
  const ten = stepTen()
  assert.match(ten, /503/, 'the refusal is named')
  assert.match(ten, /every toggleable module of every customer/, 'its scope is named')
  assert.match(ten, /Hold the release of the gremion-ui that reads level 1/, 'the order is written down as a hold')
  assert.match(ten, /pages and `\/api`/, 'pages and the API both answer it')
  assert.match(ten, /does not read it/, 'this release alone changes nothing for users')
  assert.doesNotMatch(ten, /never an error page/, 'the old, wrong promise is gone')
})

test('step 10 owes the enablement-row check BEFORE the gremion-ui that reads level 1 is released: a module without an enabled row goes off', () => {
  const ten = stepTen()
  const blocks = [...ten.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  const hit = blocks.filter((b) => b.includes('plt.module_enablement') && b.includes("e.state = 'enabled'"))
  assert.equal(hit.length, 1, 'one block lists the enabled rows per customer')
  assert.match(hit[0], /JOIN plt\.module m ON m\.module_id = e\.module_id/)
  assert.match(ten, /without an enabled row/, 'the consequence is named')
  assert.match(ten, /has_column_privilege/, 'the role is observed on the running database, column by column')
})

test('an EMPTY URL means level 1 is not enforced in every text that says anything about it (the consumer: level1Enforced() is false, config.modules alone decides) -- none says unavailable', () => {
  for (const f of ['docker-compose.app.yml', '.env.example', 'docs/ENVIRONMENT.md', 'docs/ops/pooled-stack-layout.md', 'infra/host/templates/env/app.env.tmpl', 'scripts/check-pooled-stack.mjs', 'scripts/check-pooled-stack.test.mjs', 'docs/ops/runbook/upgrade.md']) {
    assert.doesNotMatch(read(f), /unavailable/i, `${f}: an empty URL is "not enforced", never "unavailable"`)
  }
  assert.match(stepTwo(), /not enforced/, 'step 2 says what the empty URL means')
  assert.match(read('docker-compose.app.yml'), /EMPTY URL means level 1\s+# is NOT ENFORCED/)
})

test('the 9.4.0 changelog entry names the 503, the order and the row check', () => {
  const entry = /^- 9\.4\.0 [^\n]*/m.exec(runbook)
  assert.ok(entry, 'a 9.4.0 entry exists')
  assert.match(entry[0], /503/)
  assert.match(entry[0], /before the gremion-ui that reads level 1/)
  assert.match(entry[0], /enabled row/)
})
