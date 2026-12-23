// Issue 225: `make lint-unused` is a RATCHET over unused files, exports and
// dependencies. Contract of scripts/check-unused.mjs:
//
//   judge({ findings, baseline, scanned }) -> { ok, message }
//     findings and baseline are arrays of { kind, file, name }; scanned is the
//     number of files the tool looked at, taken from its own run and not from a
//     separate file listing. kind is 'files', 'exports',
//     'dependencies' and so on; file is relative to the root.
//   checkUnused({ root, bin }) -> { ok, message, findings } (may be async)
//     runs the tool in `root` and judges it against
//     <root>/scripts/unused-baseline.json, shaped { "findings": [...] }.
//     `bin` is a JavaScript file run with node; it defaults to the installed
//     tool. A tool failure is a result with ok false, not an exception.
//   node scripts/check-unused.mjs [--root <dir>] [--lower-baseline]
//     --lower-baseline only removes baseline entries that no longer occur.
//
// A message that reports a count says "scanned <n> files".
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { checkUnused, judge } from './check-unused.mjs'
import { CARVE_LINT_TARGETS } from './verify/suites/carve-lint.mjs'

const REPO_ROOT = path.join(import.meta.dirname, '..')
const SCRIPT = path.join(import.meta.dirname, 'check-unused.mjs')
const LOWER = /check-unused\.mjs\b.*--lower-baseline/
const TOOL_FAILED = /did not run|no report/i
const SLOW = { timeout: 60_000 }

const read = (file) => readFileSync(path.join(REPO_ROOT, file), 'utf8')
const json = (value) => `${JSON.stringify(value, null, 2)}\n`
const key = (f) => [f.kind, f.file, f.name].join('\0')
const byKey = (a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)

function write(root, files) {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

// Fixtures are git repositories, so that ignore rules apply exactly as in a real
// checkout. Inherited GIT_* variables would point git at another repository.
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name]

const git = (root, ...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
const stage = (root) => git(root, 'add', '-A')

function tempDir(t) {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'check-unused-')))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

function workspace(t, files) {
  const root = tempDir(t)
  write(root, {
    'package.json': json({ name: 'fx', private: true, type: 'module' }),
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - 'gremion-ui'\n",
    'scripts/unused-baseline.json': json({ findings: [] }),
    ...files,
  })
  git(root, 'init', '-q')
  stage(root)
  return root
}

const manifest = (name, extra = {}) => json({ name, private: true, type: 'module', main: 'src/index.js', ...extra })

const CLEAN = {
  'packages/a/package.json': manifest('@fx/a'),
  'packages/a/src/index.js': "import { used } from './deep/lib.js'\nconsole.log(used)\n",
  'packages/a/src/deep/lib.js': 'export const used = 1\n',
}

const DIRTY = {
  ...CLEAN,
  'packages/a/package.json': manifest('@fx/a', { dependencies: { 'fx-unused-dep': '1.0.0' } }),
  'packages/a/src/deep/lib.js': 'export const used = 1\nexport const orphanExport = 2\n',
  'packages/a/src/orphan-file.js': 'export const lonely = 1\n',
}

const scannedIn = (message) => {
  const m = message.match(/scanned (\d+) files?/i)
  assert.ok(m, `the message does not state the number of files scanned: ${message}`)
  return Number(m[1])
}

const has = (findings, kind, file, name) =>
  findings.some((f) => f.kind === kind && f.file === file && (name === undefined || f.name === name))

const cli = (root, ...args) => {
  const res = spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8', timeout: 60_000 })
  return { status: res.status, out: `${res.stdout}${res.stderr}` }
}

const baselineOf = (root) => JSON.parse(readFileSync(path.join(root, 'scripts', 'unused-baseline.json'), 'utf8')).findings

const EXPORT = { kind: 'exports', file: 'packages/a/src/deep/lib.js', name: 'orphanExport' }
const DEP = { kind: 'dependencies', file: 'packages/a/package.json', name: 'fx-unused-dep' }

test('judge fails on every finding outside the baseline, naming file and symbol', () => {
  const r = judge({ findings: [EXPORT, DEP], baseline: [], scanned: 3 })
  assert.equal(r.ok, false)
  for (const part of [EXPORT.file, EXPORT.name, DEP.file, DEP.name]) assert.ok(r.message.includes(part), part)
})

test('judge passes when every finding is in the baseline, and states the files scanned', () => {
  const r = judge({ findings: [EXPORT, DEP], baseline: [DEP, EXPORT], scanned: 3 })
  assert.equal(r.ok, true, r.message)
  assert.equal(scannedIn(r.message), 3)
})

test('judge treats the same name in another file as a new finding', () => {
  const moved = { ...EXPORT, file: 'packages/a/src/other.js' }
  const r = judge({ findings: [EXPORT, moved], baseline: [EXPORT], scanned: 4 })
  assert.equal(r.ok, false)
  assert.ok(r.message.includes(moved.file), r.message)
})

test('judge fails on a stale baseline entry and gives the command that lowers the baseline', () => {
  const r = judge({ findings: [], baseline: [EXPORT], scanned: 3 })
  assert.equal(r.ok, false)
  assert.ok(r.message.includes(EXPORT.file) && r.message.includes(EXPORT.name), r.message)
  assert.match(r.message, LOWER)
})

test('judge matches a Windows-style path against the baseline', () => {
  const windows = { ...EXPORT, file: EXPORT.file.replaceAll('/', '\\') }
  const r = judge({ findings: [windows], baseline: [EXPORT], scanned: 3 })
  assert.equal(r.ok, true, r.message)
})

test('judge refuses zero or unknown files scanned', () => {
  const zero = judge({ findings: [], baseline: [], scanned: 0 })
  assert.equal(zero.ok, false)
  assert.match(zero.message, /\b0 files|zero files|no files/i)
  let ok
  try {
    ok = judge({ findings: [], baseline: [], scanned: undefined }).ok
  } catch {
    ok = false
  }
  assert.equal(ok, false)
})

test('a clean workspace is green and the file count follows the files', SLOW, async (t) => {
  const root = workspace(t, CLEAN)
  const before = await checkUnused({ root })
  assert.equal(before.ok, true, before.message)
  assert.deepEqual(before.findings, [])
  write(root, {
    'packages/a/src/index.js': "import './one.js'\nimport './two.js'\nimport './three.js'\nimport { used } from './deep/lib.js'\nconsole.log(used)\n",
    'packages/a/src/one.js': 'console.log(1)\n',
    'packages/a/src/two.js': 'console.log(2)\n',
    'packages/a/src/three.js': 'console.log(3)\n',
  })
  stage(root)
  const after = await checkUnused({ root })
  assert.equal(after.ok, true, after.message)
  assert.ok(scannedIn(after.message) > scannedIn(before.message), `${before.message} -> ${after.message}`)
})

test('an unused export, dependency and file are red by name, and green once in the baseline', SLOW, async (t) => {
  const root = workspace(t, DIRTY)
  const red = await checkUnused({ root })
  assert.equal(red.ok, false)
  for (const part of [EXPORT.file, EXPORT.name, DEP.file, DEP.name, 'packages/a/src/orphan-file.js']) {
    assert.ok(red.message.includes(part), `${part} missing from: ${red.message}`)
  }
  assert.ok(has(red.findings, 'exports', EXPORT.file, EXPORT.name), json(red.findings))
  assert.ok(has(red.findings, 'dependencies', DEP.file, DEP.name), json(red.findings))
  assert.ok(has(red.findings, 'files', 'packages/a/src/orphan-file.js'), json(red.findings))
  for (const f of red.findings) assert.deepEqual(Object.keys(f).sort(), ['file', 'kind', 'name'])
  assert.deepEqual(red.findings, [...red.findings].sort(byKey))

  write(root, { 'scripts/unused-baseline.json': json({ findings: red.findings }) })
  const green = await checkUnused({ root })
  assert.equal(green.ok, true, green.message)

  write(root, { 'packages/a/src/deep/lib.js': `\n\n\n${DIRTY['packages/a/src/deep/lib.js']}` })
  const shifted = await checkUnused({ root })
  assert.equal(shifted.ok, true, shifted.message)
})

test('a workspace with no source files is red', SLOW, async (t) => {
  const root = workspace(t, { 'packages/a/package.json': json({ name: '@fx/a', private: true }) })
  const r = await checkUnused({ root })
  assert.equal(r.ok, false, r.message)
  assert.match(r.message, /\b0 files|zero files|no files/i)
})

test('a tool that fails to start or prints no report is red and says so', SLOW, async (t) => {
  const root = workspace(t, CLEAN)
  const fakes = tempDir(t)
  write(fakes, {
    'silent.mjs': 'process.exit(0)\n',
    'garbage.mjs': "process.stdout.write('not a report')\n",
    'empty-object.mjs': "process.stdout.write('{}')\n",
    'crash.mjs': "process.stderr.write('boom')\nprocess.exit(2)\n",
  })
  for (const fake of ['missing.mjs', 'silent.mjs', 'garbage.mjs', 'empty-object.mjs', 'crash.mjs']) {
    const r = await checkUnused({ root, bin: path.join(fakes, fake) })
    assert.equal(r.ok, false, fake)
    assert.match(r.message, TOOL_FAILED, fake)
  }
})

test('generated overlay and i18n folders do not change the result', SLOW, async (t) => {
  const root = workspace(t, {
    'gremion-ui/.gitignore': 'src/lib/i18n/paraglide/\n/src/lib/modules/slots/\n',
    'gremion-ui/package.json': manifest('@fx/ui', { dependencies: { 'fx-overlay-dep': '1.0.0' } }),
    'gremion-ui/src/index.js': "import { m } from './lib/i18n/paraglide/messages.js'\nimport { helper } from './lib/helper.js'\nconsole.log(m, helper)\n",
    'gremion-ui/src/lib/helper.js': 'export const helper = 1\nexport const forOverlay = 2\nexport const never = 3\n',
  })
  const without = await checkUnused({ root })
  write(root, {
    'gremion-ui/src/lib/i18n/paraglide/messages.js': 'export const m = 1\nexport const unusedMessage = 2\n',
    'gremion-ui/src/lib/modules/slots/slot.js': "import 'fx-overlay-dep'\nimport { forOverlay } from '../../helper.js'\nexport const slot = forOverlay\n",
  })
  const withGenerated = await checkUnused({ root })
  assert.ok(has(without.findings, 'exports', 'gremion-ui/src/lib/helper.js', 'never'), without.message)
  assert.deepEqual(withGenerated.findings, without.findings)
  assert.equal(withGenerated.ok, without.ok)
})

test('the command exits non-zero on findings and --lower-baseline only shrinks the baseline', SLOW, (t) => {
  const root = workspace(t, DIRTY)
  const stale = { kind: 'exports', file: 'packages/a/src/deep/lib.js', name: 'goneExport' }
  write(root, { 'scripts/unused-baseline.json': json({ findings: [EXPORT, stale] }) })
  const red = cli(root)
  assert.notEqual(red.status, 0, red.out)
  for (const part of [DEP.name, stale.name]) assert.ok(red.out.includes(part), `${part} missing from: ${red.out}`)
  assert.match(red.out, LOWER)

  cli(root, '--lower-baseline')
  assert.deepEqual(baselineOf(root), [EXPORT])
  const still = cli(root)
  assert.notEqual(still.status, 0, still.out)
  assert.ok(still.out.includes(DEP.name), still.out)

  write(root, {
    'packages/a/package.json': CLEAN['packages/a/package.json'],
    'packages/a/src/orphan-file.js': 'console.log(1)\n',
    'packages/a/src/index.js': `import './orphan-file.js'\n${CLEAN['packages/a/src/index.js']}`,
  })
  stage(root)
  const green = cli(root)
  assert.equal(green.status, 0, green.out)
})

test('make lint-unused exists, is part of make lint, and verify runs it', () => {
  const makefile = read('Makefile')
  const recipe = makefile.match(/^lint-unused:[^\n]*\n((?:\t[^\n]*\n)+)/m)
  assert.ok(recipe, 'the Makefile defines no lint-unused target')
  assert.match(recipe[1], /node --test[^\n]*scripts\/check-unused\.test\.mjs/)
  assert.match(recipe[1], /node scripts\/check-unused\.mjs/)
  const aggregate = makefile.match(/^lint:([^\n]*)$/m)
  assert.ok(aggregate[1].trim().split(/\s+/).includes('lint-unused'), 'lint-unused is not a prerequisite of make lint')
  const row = CARVE_LINT_TARGETS.find((t) => t.name === 'lint-unused')
  assert.deepEqual(row, { name: 'lint-unused', kind: 'make', target: 'lint-unused' })
})

test('the tool is a root devDependency pinned to an exact version', () => {
  assert.match(JSON.parse(read('package.json')).devDependencies?.knip ?? '', /^\d+\.\d+\.\d+$/)
})

test('CONTRIBUTING.md says what to do when the check is red', () => {
  assert.match(read('CONTRIBUTING.md'), /lint-unused/)
})

test('the committed baseline is sorted, has no line numbers and names no generated file', () => {
  const { findings } = JSON.parse(read('scripts/unused-baseline.json'))
  assert.ok(Array.isArray(findings), 'no findings array')
  for (const f of findings) {
    assert.deepEqual(Object.keys(f).sort(), ['file', 'kind', 'name'])
    assert.ok(!f.file.includes('\\'), `backslash in ${f.file}`)
  }
  assert.deepEqual(findings, [...findings].sort(byKey))
  const ignored = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
    cwd: REPO_ROOT, encoding: 'utf8', input: findings.map((f) => `${f.file}\n`).join(''),
  })
  assert.ok([0, 1].includes(ignored.status), `git check-ignore failed: ${ignored.stderr}`)
  assert.equal(ignored.stdout, '', 'the baseline names ignored files')
})
