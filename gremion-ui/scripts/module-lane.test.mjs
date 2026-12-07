#!/usr/bin/env node
// node --test gremion-ui/scripts/module-lane.test.mjs
// TASK-205 TDD 11 (TASK-200 residual (a)): the test-only lane for the DISABLED modules' app halves. The
// helpers are proved on a fixture tree; the real tree must name at least one disabled module with unit tests,
// so a lane over nothing (which would let the residual pass vacuously) is refused by name.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { DEFAULT_ROOT } from './interim-module-overlay.mjs'
import { LANE_DIR, LANE_STAND_INS, buildLane, checkLane, isCheckedFile, laneModules, laneTestFiles, parseSvelteCheckMachine, runLane, writeStandIns } from './module-lane.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'module-lane.mjs')

function put(root, rel, text = 'x\n') {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 't205-lane-'))
  put(root, 'modules/disabled.json', JSON.stringify({ disabled: [{ id: 'finance', reason: 'x' }, { id: 'vault', reason: 'x' }] }))
  put(root, 'modules/finance/app/lib/server/finance/a.test.ts')
  put(root, 'modules/finance/app/lib/server/finance/a.integration.test.ts') // needs Postgres: not a lane test
  put(root, 'modules/finance/app/routes/finance/p.browser.test.ts') // needs Chromium: not a lane test
  put(root, 'modules/finance/app/routes/finance/+page.svelte')
  put(root, 'modules/finance/app/migrations/013_x.test.ts') // migrations/ is never overlaid
  put(root, 'modules/vault/app/lib/server/vault/b.test.ts')
  put(root, 'modules/board/app/lib/server/board/c.test.ts') // enabled: the real gremion-ui project runs it
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('laneModules returns exactly the DISABLED modules that have an app/ half, narrowed on request', () => {
  const f = fixture()
  try {
    assert.deepEqual(laneModules(f.root), ['finance', 'vault'])
    assert.deepEqual(laneModules(f.root, ['vault']), ['vault'])
    assert.deepEqual(laneModules(f.root, ['board']), [], 'an enabled module is not the lane\'s')
  } finally {
    f.cleanup()
  }
})

test('laneTestFiles lists unit tests only: no integration, no browser, nothing under migrations/, paths relative to src/', () => {
  const f = fixture()
  try {
    assert.deepEqual(laneTestFiles(f.root, ['finance']), ['src/lib/server/finance/a.test.ts'])
    assert.deepEqual(laneTestFiles(f.root, ['finance', 'vault']), ['src/lib/server/finance/a.test.ts', 'src/lib/server/vault/b.test.ts'])
  } finally {
    f.cleanup()
  }
})

test('the real tree has at least one disabled module with unit tests (vault), so the lane collects something', () => {
  const ids = laneModules(DEFAULT_ROOT)
  assert.ok(ids.includes('vault'), `disabled modules with an app/ half: ${ids.join(', ')}`)
  const files = laneTestFiles(DEFAULT_ROOT, ['vault'])
  assert.ok(files.length > 0, 'vault has app/ unit tests that no other lane collects')
  assert.ok(files.every((p) => p.startsWith('src/') && /\.test\.[cm]?[jt]s$/.test(p)))
})

// verifier r1 MEDIUM: a lane left on disk under gremion-ui/ is a full src copy every tree scanner reads
// (`make lint` lint-tenant-db-access flagged 6 problems in _module-lane/src/lib/server/**) and that rides into
// the Docker build context. runLane must remove it whatever vitest does, including when vitest cannot start.
function laneFixture() {
  const base = mkdtempSync(join(tmpdir(), 't205-lane-run-'))
  const laneDir = join(base, '_module-lane')
  const build = (_root, _ids, dir) => {
    put(dir, 'src/lib/server/db.ts', 'export {}\n')
    return { modules: ['content'], files: ['src/lib/server/db.ts'] }
  }
  return { base, laneDir, build, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

test('runLane removes the lane after vitest exits and returns vitest\'s status', () => {
  const f = laneFixture()
  try {
    let sawLane = false
    const spawn = (_exe, args, opts) => {
      sawLane = existsSync(join(opts.cwd, 'src/lib/server/db.ts'))
      assert.ok(args.includes('src/a.test.ts'), 'the lane runs exactly the files it was given')
      return { status: 3 }
    }
    const status = runLane({ root: f.base, ids: ['content'], files: ['src/a.test.ts'], laneDir: f.laneDir, build: f.build, spawn, log: () => {} })
    assert.equal(status, 3)
    assert.ok(sawLane, 'vitest ran inside a built lane')
    assert.equal(existsSync(f.laneDir), false, 'the lane is gone after the run')
  } finally {
    f.cleanup()
  }
})

test('runLane removes the lane when vitest cannot be spawned (throws), and a null status is a failure', () => {
  const f = laneFixture()
  try {
    const boom = () => {
      throw new Error('spawn failed')
    }
    assert.throws(() => runLane({ root: f.base, ids: ['content'], files: ['src/a.test.ts'], laneDir: f.laneDir, build: f.build, spawn: boom, log: () => {} }), /spawn failed/)
    assert.equal(existsSync(f.laneDir), false, 'the lane is gone after a failed spawn')
    const status = runLane({ root: f.base, ids: ['content'], files: ['src/a.test.ts'], laneDir: f.laneDir, build: f.build, spawn: () => ({ status: null }), log: () => {} })
    assert.equal(status, 1)
    assert.equal(existsSync(f.laneDir), false)
  } finally {
    f.cleanup()
  }
})

test('the default lane dir is excluded from the Docker build context (a lane a killed run left behind never ships)', () => {
  const ignore = readFileSync(join(DEFAULT_ROOT, '.dockerignore'), 'utf8').split(/\r?\n/).map((l) => l.trim())
  assert.ok(ignore.includes('gremion-ui/_module-lane/'), 'root .dockerignore lists gremion-ui/_module-lane/')
  assert.equal(LANE_DIR.split(/[\\/]/).at(-1), '_module-lane')
})

test('the CLI lists the lane without running it, and refuses an empty selection (exit 1) and bad arguments (exit 2)', () => {
  const list = spawnSync(process.execPath, [SCRIPT, '--list'], { encoding: 'utf8' })
  assert.equal(list.status, 0, list.stderr)
  assert.match(list.stdout + list.stderr, /\[module-lane\] .*vault.*unit test file/)
  const none = spawnSync(process.execPath, [SCRIPT, '--list', '--modules', 'board'], { encoding: 'utf8' })
  assert.equal(none.status, 1)
  assert.match(none.stderr, /a lane over nothing must not pass/)
  const bad = spawnSync(process.execPath, [SCRIPT, '--nope'], { encoding: 'utf8' })
  assert.equal(bad.status, 2)
})

// TASK-205c: the lane is self-contained. It overlays every module with an app/ half and regenerates the
// manifest barrel, so a disabled module's "is registered in MODULE_MANIFESTS" golden runs against a barrel
// that holds it; and a half that imports a module the kernel does not carry yet gets a stand-in until the real
// file lands.
test('buildLane on the real tree: the disabled manifests are in the lane barrel, the enabled halves are overlaid, the real barrel is untouched', () => {
  const base = mkdtempSync(join(tmpdir(), 't205c-lane-build-'))
  const laneDir = join(base, '_module-lane')
  try {
    const r = buildLane(DEFAULT_ROOT, ['vault'], laneDir)
    const barrel = readFileSync(join(laneDir, 'src/lib/modules/manifests/index.generated.ts'), 'utf8')
    for (const name of ['vaultManifest', 'newsletterManifest', 'boardManifest']) assert.match(barrel, new RegExp(name), `${name} is in the lane barrel`)
    const realBarrel = readFileSync(join(DEFAULT_ROOT, 'gremion-ui/src/lib/modules/manifests/index.generated.ts'), 'utf8')
    assert.doesNotMatch(realBarrel, /vaultManifest/, 'a disabled module never reaches the real barrel')
    assert.ok(r.modules.includes('vault') && r.modules.includes('publishing'), `overlaid: ${r.modules.join(', ')}`)
    assert.ok(existsSync(join(laneDir, 'src/lib/server/newsletter/collabora-convert.ts')), 'an enabled half a disabled one imports is overlaid')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('writeStandIns writes a missing path and leaves a present one alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 't205c-standin-'))
  try {
    put(dir, 'src/real.ts', 'real\n')
    const written = writeStandIns(dir, { 'src/real.ts': 'stand-in\n', 'src/missing/x.ts': 'stand-in\n' })
    assert.deepEqual(written, ['src/missing/x.ts'])
    assert.equal(readFileSync(join(dir, 'src/real.ts'), 'utf8'), 'real\n')
    assert.equal(readFileSync(join(dir, 'src/missing/x.ts'), 'utf8'), 'stand-in\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('no lane stand-in is stale: once a module half provides the file, the stand-in must go', () => {
  const modulesDir = join(DEFAULT_ROOT, 'modules')
  const apps = readdirSync(modulesDir).filter((id) => existsSync(join(modulesDir, id, 'app')))
  for (const rel of Object.keys(LANE_STAND_INS)) {
    assert.ok(rel.startsWith('src/'), `${rel} is a path under the lane's src/`)
    const owners = apps.filter((id) => existsSync(join(modulesDir, id, 'app', rel.slice('src/'.length))))
    assert.deepEqual(owners, [], `${rel} now exists in modules/${owners.join(', modules/')}/app: delete its LANE_STAND_INS entry`)
    assert.equal(existsSync(join(DEFAULT_ROOT, 'gremion-ui', rel)), false, `${rel} is a shell file: delete its LANE_STAND_INS entry`)
  }
})

// V2 (vault module): the handover half is no longer imported by any vault page, so the lane carries no
// handover stand-in for it. A stand-in that nothing imports would only hide a future missing file.
test('the lane has no handover stand-in for vault', () => {
  assert.equal(Object.hasOwn(LANE_STAND_INS, 'src/lib/server/handover/handover-vault-links.ts'), false)
  assert.deepEqual(Object.keys(LANE_STAND_INS).filter((rel) => /vault/.test(rel)), [])
})

// V2: `--check` type-checks the vault files of the lane. The lane is a scratch copy of the shell plus every
// overlaid module half, so a disabled module's files get a type check that the real tree never gives them.
test('parseSvelteCheckMachine reads ERROR lines of the machine format and ignores warnings and the summary', () => {
  const out = [
    '1796626765270 START "C:/x/_module-lane"',
    // the real machine format JSON-quotes the path (Windows: doubled backslashes) and the message
    `1796626765270 ERROR ${JSON.stringify('src\\lib\\vault\\a.ts')} 3:7 ${JSON.stringify('Type string is not assignable to type number.\nhttps://svelte.dev/e/x')}`,
    `1796626765271 WARNING ${JSON.stringify('src\\routes\\vault\\+page.svelte')} 1:1 "a warning"`,
    '1796626765272 COMPLETED 10 FILES 1 ERRORS 1 WARNINGS 2 FILES_WITH_PROBLEMS',
  ].join('\n')
  const r = parseSvelteCheckMachine(out)
  assert.equal(r.completed, true)
  assert.deepEqual(r.errors.map((e) => e.file), ['src/lib/vault/a.ts'])
  assert.equal(r.errors[0].line, 3)
  assert.match(r.errors[0].message, /not assignable/)
  assert.equal(parseSvelteCheckMachine('garbage').completed, false, 'no COMPLETED line: svelte-check did not run to the end')
})

test('isCheckedFile keeps the vault files only: a vault directory at any depth, or a vault.* file', () => {
  for (const f of ['src/lib/vault/a.ts', 'src/lib/server/vault/b.ts', 'src/routes/vault/+page.svelte', 'src/routes/api/vault/x/+server.ts', 'src/lib/modules/manifests/vault.ts', 'src/lib/modules/manifests/vault.manifest.test.ts'])
    assert.equal(isCheckedFile(f), true, f)
  for (const f of ['src/lib/server/board/a.ts', 'src/lib/modules/manifests/vaultwarden.ts', 'src/routes/vaultwarden/+page.svelte', 'src/lib/server/finance/vaulted.ts'])
    assert.equal(isCheckedFile(f), false, f)
})

test('`--check` builds the lane and runs svelte-check over it: a planted type error in src/lib/vault/ fails it, the clean lane passes', () => {
  const lines = []
  const log = (m) => lines.push(String(m))
  const planted = (r, i, d) => {
    const out = buildLane(r, i, d)
    put(d, 'src/lib/vault/planted-type-error.ts', "export const planted: number = 'not a number'\n")
    return out
  }
  const bad = checkLane({ root: DEFAULT_ROOT, ids: ['vault'], build: planted, log })
  assert.equal(bad, 1, lines.join('\n'))
  assert.match(lines.join('\n'), /planted-type-error\.ts/)
  assert.equal(existsSync(LANE_DIR), false, 'the lane is gone after the check')
  lines.length = 0
  const clean = checkLane({ root: DEFAULT_ROOT, ids: ['vault'], log })
  assert.equal(clean, 0, lines.join('\n'))
  assert.equal(existsSync(LANE_DIR), false)
})

test('`--check` and `--list` are separate modes: asking for both is a bad argument (exit 2)', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--check', '--list'], { encoding: 'utf8' })
  assert.equal(r.status, 2)
})
