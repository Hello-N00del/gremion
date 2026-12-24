// node --test guard: the handover leaf's two required keys (INTERNAL_HANDOVER_SECRET, HANDOVER_APP_PASSWORD) and its compose
// profile are declared by templates an installed host never re-renders, so the upgrade runbook owes ONE idempotent
// once-per-host block in step 2 (before the validation that fails on the keys and before the deploy that renders them) and a
// post-deploy step that creates the server container. The step 2 block and the step 11 block are EXTRACTED from the runbook and
// RUN here against a scratch host root, so the guard fails on the text the operator would paste. The profile order matters:
// the continuous deployment refuses a release while the state project is unhealthy (a service of the state.env profile set with
// no container counts), so state.env must never name the handover profile while the server container is absent across a deploy:
// step 2 writes the profile into the two colour files only, step 11 creates the container FIRST and only then writes state.env.
// Top-level test() declarations only (scripts/verify/suites/unit.mjs cross-checks the declared count).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n')
const runbook = read('docs/ops/runbook/upgrade.md')
const appTemplate = read('infra/host/templates/env/app.env.tmpl')

/** The runbook text between the start of step 2 and the start of step 3. */
function stepTwo() {
  const from = runbook.indexOf('\n2. **Refresh the host programs')
  const to = runbook.indexOf('\n3. **', from)
  assert.ok(from > 0 && to > from, 'upgrade.md has a step 2 and a step 3')
  return runbook.slice(from, to)
}

/** The runbook text from the start of step 11 to the next heading. */
function stepEleven() {
  const from = runbook.indexOf('\n11. **')
  const to = runbook.indexOf('\n## ', from)
  assert.ok(from > 0 && to > from, 'upgrade.md has a step 11')
  return runbook.slice(from, to)
}

/** The one fenced bash block of step 2 that carries the handover leaf keys. */
function leafBlock() {
  const blocks = [...stepTwo().matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  const hit = blocks.filter((b) => b.includes('INTERNAL_HANDOVER_SECRET'))
  assert.equal(hit.length, 1, 'exactly one bash block of step 2 names INTERNAL_HANDOVER_SECRET')
  return hit[0]
}

/** The one fenced bash block of step 11 (it creates the server container). */
function serverBlock() {
  const blocks = [...stepEleven().matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(blocks.length, 1, 'step 11 has exactly one bash block')
  return blocks[0]
}

const ENV_FILES = ['state.env', 'app-blue.env', 'app-green.env']
const FILE_VALUE = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12'

/** A scratch host root: etc/env with the three files, and the module password file when `pw` is given. */
function scratch({ pw = FILE_VALUE, profiles = 'production,board', extra = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'handover-leaf-'))
  const envDir = join(dir, 'etc', 'env')
  mkdirSync(envDir, { recursive: true })
  for (const f of ENV_FILES) writeFileSync(join(envDir, f), `EXISTING=1\nCOMPOSE_PROFILES=${profiles}\n${extra}`)
  const secDir = join(dir, 'etc', 'secrets', 'tenant-create')
  mkdirSync(secDir, { recursive: true })
  if (pw !== null) writeFileSync(join(secDir, 'module_app_password_handover'), `${pw}\n`)
  return { dir, envDir }
}

/** Run the extracted block with the host paths pointed at the scratch root. */
function runBlock(dir, block = leafBlock()) {
  const posix = (p) => p.replaceAll('\\', '/')
  const script = ['set -u', `sudo() { shift 2; "$@"; }`, block.replaceAll('/opt/gremion', posix(dir))].join('\n')
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8' })
  const files = Object.fromEntries(ENV_FILES.map((f) => [f, readFileSync(join(dir, 'etc', 'env', f), 'utf8')]))
  return { r, files }
}

/**
 * Run the step 11 block against a scratch root with a stub docker. The stub appends one line per call to a log: its arguments and
 * whether state.env already named the handover profile at that moment. `dockerRc` is the stub's exit status.
 */
function runServerBlock(dir, dockerRc) {
  const posix = (p) => p.replaceAll('\\', '/')
  mkdirSync(join(dir, 'current'), { recursive: true })
  const log = join(dir, 'docker.log')
  const stateEnv = posix(join(dir, 'etc', 'env', 'state.env'))
  const script = [
    'set -u',
    `sudo() { shift 2; "$@"; }`,
    `docker() { printf '%s|env-profiles=%s|profile-in-state=%s\\n' "$*" "\${COMPOSE_PROFILES:-}" "$(grep -cE '^COMPOSE_PROFILES=(.*,)?handover(,|$)' ${stateEnv})" >> ${posix(log)}; return ${dockerRc}; }`,
    serverBlock().replaceAll('/opt/gremion', posix(dir)),
  ].join('\n')
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8' })
  const calls = (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter(Boolean)
  return { r, calls, state: readFileSync(join(dir, 'etc', 'env', 'state.env'), 'utf8') }
}

const keyOf = (text, key) => [...text.matchAll(new RegExp(`^${key}=(.*)$`, 'gm'))].map((m) => m[1])

test('the app env template declares the leaf URL, the guard secret and the app role password, the latter two as generated sentinels', () => {
  assert.match(appTemplate, /^HANDOVER_SERVICE_URL=http:\/\/handover-service-\$\{COLOUR\}:8080$/m)
  assert.match(appTemplate, /^INTERNAL_HANDOVER_SECRET=CHANGE_ME_GEN_hex32_internal_handover$/m)
  assert.match(appTemplate, /^HANDOVER_APP_PASSWORD=CHANGE_ME_GEN_hex32_handover_app_password$/m)
})

test('upgrade.md step 2 adds the two keys without a re-render, after the server keys and before the validation; the block never runs gremion-tenant init', () => {
  const step = stepTwo()
  const block = leafBlock()
  assert.ok(step.indexOf('HANDOVER_PG_PASSWORD') < step.indexOf('INTERNAL_HANDOVER_SECRET'), 'the server keys and the password file come first')
  assert.ok(step.indexOf('INTERNAL_HANDOVER_SECRET') < step.indexOf('Then validate:'), 'the keys come before the validation that fails on them')
  assert.match(block, /module_app_password_handover/, 'the password is the content of the module password file')
  assert.match(block, /tee -a/, 'the keys are appended')
  assert.doesNotMatch(block, /--force|^\s*gremion-tenant init/m, 'no re-render and no init command in this block')
  assert.match(block, /COMPOSE_PROFILES/, 'the block adds the profile')
  assert.doesNotMatch(block, /state\.env/, 'the block never touches state.env: its profile set is written by step 11, after the container exists')
  assert.match(step, /not optional/, 'step 2 says the profile is mandatory')
  assert.doesNotMatch(step, /when the module is first enabled, not here/, 'the old promise that the server starts at first enable is gone')
})

test('the block adds one secret to both colours, the password equals the file, the profile reaches the two colour files and never state.env, and a printed value never carries the secret or the password', () => {
  const { dir } = scratch()
  try {
    const { r, files } = runBlock(dir)
    assert.equal(r.status, 0, r.stderr)
    const secrets = ['app-blue.env', 'app-green.env'].map((f) => keyOf(files[f], 'INTERNAL_HANDOVER_SECRET'))
    for (const s of secrets) assert.equal(s.length, 1, 'one INTERNAL_HANDOVER_SECRET line per colour file')
    assert.match(secrets[0][0], /^[0-9a-f]{64}$/)
    assert.equal(secrets[0][0], secrets[1][0], 'both colours hold the same guard secret')
    for (const f of ['app-blue.env', 'app-green.env']) assert.deepEqual(keyOf(files[f], 'HANDOVER_APP_PASSWORD'), [FILE_VALUE], f)
    // every handover key the app template declares is in both colour files afterwards: gremion-validate-env fails on a template key the file lacks
    const templateKeys = [...appTemplate.matchAll(/^((?:INTERNAL_)?HANDOVER_[A-Z0-9_]+)=/gm)].map((m) => m[1])
    assert.deepEqual(templateKeys.toSorted((a, b) => a.localeCompare(b)), ['HANDOVER_APP_PASSWORD', 'HANDOVER_SERVICE_URL', 'INTERNAL_HANDOVER_SECRET'], 'the template declares exactly these keys of the leaf (the module secret toward kernel-api is older and not part of this step)')
    for (const f of ['app-blue.env', 'app-green.env']) {
      for (const k of templateKeys) assert.equal(keyOf(files[f], k).length, 1, `${f} carries ${k} once`)
    }
    assert.deepEqual(keyOf(files['app-blue.env'], 'HANDOVER_SERVICE_URL'), ['http://handover-service-blue:8080'])
    assert.deepEqual(keyOf(files['app-green.env'], 'HANDOVER_SERVICE_URL'), ['http://handover-service-green:8080'])
    assert.deepEqual(keyOf(files['state.env'], 'INTERNAL_HANDOVER_SECRET'), [], 'the state tier gets neither key')
    assert.deepEqual(keyOf(files['state.env'], 'HANDOVER_APP_PASSWORD'), [])
    for (const f of ['app-blue.env', 'app-green.env']) assert.deepEqual(keyOf(files[f], 'COMPOSE_PROFILES'), ['production,board,handover'], f)
    assert.deepEqual(keyOf(files['state.env'], 'COMPOSE_PROFILES'), ['production,board'], 'state.env does not name the profile while the server container is absent')
    assert.ok(!r.stdout.includes(FILE_VALUE) && !r.stdout.includes(secrets[0][0]), 'the block prints no secret value')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a second run changes nothing (no doubled key, no doubled profile), and an empty key line is replaced, never doubled', () => {
  const { dir } = scratch({ extra: 'HANDOVER_APP_PASSWORD=\n' })
  try {
    const first = runBlock(dir)
    assert.equal(first.r.status, 0, first.r.stderr)
    const second = runBlock(dir)
    assert.equal(second.r.status, 0, second.r.stderr)
    assert.deepEqual(second.files, first.files, 'the rerun is a no-op')
    assert.deepEqual(keyOf(second.files['app-blue.env'], 'HANDOVER_APP_PASSWORD'), [FILE_VALUE])
    assert.deepEqual(keyOf(second.files['app-green.env'], 'COMPOSE_PROFILES'), ['production,board,handover'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('without the module password file the block appends no password and no secret (a missing file must not become an empty value), and says what to run first', () => {
  const { dir } = scratch({ pw: null })
  try {
    const { r, files } = runBlock(dir)
    assert.equal(r.status, 0, r.stderr)
    for (const f of ['app-blue.env', 'app-green.env']) {
      assert.deepEqual(keyOf(files[f], 'HANDOVER_APP_PASSWORD'), [], f)
      assert.deepEqual(keyOf(files[f], 'INTERNAL_HANDOVER_SECRET'), [], f)
    }
    assert.match(r.stdout, /gremion-tenant init/, 'it names the step that writes the file')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('step 11 creates the server container after the deploy, names no secret and runs no init; the 9.5.0 changelog entry names both keys and the order', () => {
  const step = stepEleven()
  assert.match(step, /up -d --wait --wait-timeout [0-9]+ --no-deps handover-postgres/, 'the profile is written only after the server is healthy, not merely started')
  assert.doesNotMatch(serverBlock(), /docker compose[^|#\n]*( -f | --profile | -p )/, 'runbook.bats allows only --env-file as a compose flag: the profile goes in as an environment prefix')
  assert.match(serverBlock(), /COMPOSE_PROFILES=handover docker compose /, 'the profile is an environment prefix on the compose call')
  assert.match(step, /after the deploy has recorded the release/)
  assert.doesNotMatch(step, /gremion-tenant init|--force/, 'step 11 runs no init and no re-render')
  const entry = /^(- 9\.5\.0 [^\n]*)$/m.exec(runbook)
  assert.ok(entry, 'the changelog keeps its 9.5.0 entry')
  for (const word of ['INTERNAL_HANDOVER_SECRET', 'HANDOVER_APP_PASSWORD', 'COMPOSE_PROFILES', 'step 11', 'gremion-validate-env']) assert.ok(entry[1].includes(word), word)
  const patch = /^(- 9\.5\.1 [^\n]*)$/m.exec(runbook)
  assert.ok(patch, 'the changelog keeps its 9.5.1 entry')
  for (const word of ['handover-postgres', 'BACKUP_POSTGRES_SERVICES', 'step 11']) assert.ok(patch[1].includes(word), word)
  const command = /^(- 9\.5\.2 [^\n]*)$/m.exec(runbook)
  assert.ok(command, 'the changelog keeps its 9.5.2 entry')
  for (const word of ['governance-ensure', '--check', 'step 9']) assert.ok(command[1].includes(word), word)
  // the header's version is the newest changelog entry, and the runbook index lists the same one
  const version = /^- Version: (\S+)$/m.exec(runbook)[1]
  assert.ok(runbook.includes(`## Changelog\n\n- ${version} (`), `the newest changelog entry is ${version}`)
  assert.ok(read('docs/ops/runbook/README.md').includes(`| ${version} (provisional) |`), `the runbook index lists ${version}`)
})

test('step 11 adds handover-postgres to BACKUP_POSTGRES_SERVICES once, only after the server was created, and keeps the quotes', () => {
  const cases = [
    ['BACKUP_POSTGRES_SERVICES=board-postgres postgres', 'board-postgres postgres handover-postgres'],
    ["BACKUP_POSTGRES_SERVICES='board-postgres postgres'", "'board-postgres postgres handover-postgres'"],
    ['BACKUP_POSTGRES_SERVICES="board-postgres postgres"', '"board-postgres postgres handover-postgres"'],
    ['BACKUP_POSTGRES_SERVICES=board-postgres handover-postgres postgres', 'board-postgres handover-postgres postgres'],
    ['BACKUP_POSTGRES_SERVICES=handover-postgresql postgres', 'handover-postgresql postgres handover-postgres'],
  ]
  for (const [line, want] of cases) {
    const { dir } = scratch({ extra: `${line}\n` })
    try {
      const first = runServerBlock(dir, 0)
      assert.equal(first.r.status, 0, first.r.stderr)
      assert.deepEqual(keyOf(first.state, 'BACKUP_POSTGRES_SERVICES'), [want], line)
      const again = runServerBlock(dir, 0)
      assert.deepEqual(keyOf(again.state, 'BACKUP_POSTGRES_SERVICES'), [want], `${line} (second run)`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const bad = scratch({ extra: 'BACKUP_POSTGRES_SERVICES=board-postgres postgres\n' })
  try {
    const { state } = runServerBlock(bad.dir, 1)
    assert.deepEqual(keyOf(state, 'BACKUP_POSTGRES_SERVICES'), ['board-postgres postgres'], 'a failed create does not list a server that does not run')
  } finally {
    rmSync(bad.dir, { recursive: true, force: true })
  }
  const none = scratch()
  try {
    const { r, state } = runServerBlock(none.dir, 0)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(keyOf(state, 'BACKUP_POSTGRES_SERVICES'), [], 'no list line is invented: install.md step 13 sets the full list')
  } finally {
    rmSync(none.dir, { recursive: true, force: true })
  }
  assert.match(stepEleven(), /install\.md` step 13/, 'step 11 points at the step that sets the full list')
})

test('step 11 creates the server container first and only then writes the profile into state.env; a failed create leaves state.env untouched', () => {
  const ok = scratch({ profiles: 'production,board' })
  try {
    const { r, calls, state } = runServerBlock(ok.dir, 0)
    assert.equal(r.status, 0, r.stderr)
    const up = calls.findIndex((c) => /up -d --wait --wait-timeout [0-9]+ --no-deps handover-postgres/.test(c))
    assert.ok(up >= 0, 'the block creates the server container')
    assert.match(calls[up], /profile-in-state=0$/, 'when the container is created state.env does not name the profile yet')
    assert.match(calls[up], /\|env-profiles=handover\|/, 'the compose call carries the profile as an environment variable')
    assert.deepEqual(keyOf(state, 'COMPOSE_PROFILES'), ['production,board,handover'], 'afterwards state.env carries the profile')
  } finally {
    rmSync(ok.dir, { recursive: true, force: true })
  }
  const bad = scratch({ profiles: 'production,board' })
  try {
    const { calls, state } = runServerBlock(bad.dir, 1)
    assert.ok(calls.some((c) => /up -d --wait --wait-timeout [0-9]+ --no-deps handover-postgres/.test(c)), 'the create was attempted')
    assert.deepEqual(keyOf(state, 'COMPOSE_PROFILES'), ['production,board'], 'a failed create does not leave a profile without a container')
  } finally {
    rmSync(bad.dir, { recursive: true, force: true })
  }
})

test('step 11 run twice leaves the profile once, and the runbook text no longer calls the order harmless or names this release the first with the service', () => {
  const { dir } = scratch({ profiles: 'production,board' })
  try {
    runServerBlock(dir, 0)
    const again = runServerBlock(dir, 0)
    assert.equal(again.r.status, 0, again.r.stderr)
    assert.deepEqual(keyOf(again.state, 'COMPOSE_PROFILES'), ['production,board,handover'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  assert.doesNotMatch(runbook, /which is\s+harmless/, 'the leaf running without the server is not called harmless')
  assert.doesNotMatch(runbook, /nothing else is affected/, 'step 11 no longer claims nothing else is affected')
  assert.doesNotMatch(runbook, /the first to carry the\s+service/, 'an earlier release already carries the service')
  assert.match(stepEleven(), /state project is not healthy|state_unhealthy/, 'step 11 names the refusal a profile without a container causes')
  // only the release precheck (prepare.sh) refuses with state_unhealthy; the watch marks shared.state_ok false and pauses
  assert.doesNotMatch(stepEleven(), /watch\s+refuses?/, 'step 11 does not say the watch refuses')
  assert.match(stepEleven(), /shared\.state_ok/, 'step 11 says what the watch really does')
  assert.match(/^- 9\.5\.0 .*$/m.exec(runbook)[0], /shared\.state_ok/, 'the changelog says what the watch really does')
})
