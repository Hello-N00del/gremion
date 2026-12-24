// TASK-075 TDD 3: the expand-contract suite collects its canaries even with
// nothing to lint, and fails on a canary that stops failing, a
// chain-runners.json gap/extra/unknown class, an edited baseline entry, a
// re-hashed locked file, a missing phase marker and a missing manual-dump
// marker. Plus the wiring: verify registers it and requires it.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { loadRequiredSuites, SUITE_REGISTRY } from '../../verify/verify.mjs'
import { baselineDigest, PINNED_FILE, renderPinned } from './baseline.mjs'
import { CLASSES, loadCanaries, MANUAL_DUMP_CLASSES, runExpandContractSuite } from './suite.mjs'

const TMP_ROOT = process.env.GREMION_TEST_TMPDIR || tmpdir()
const roots = []
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

const LEGACY = 'CREATE TABLE a (id int);\n'
const sha = (s) => createHash('sha256').update(s).digest('hex')
const HEADERED = "-- gremion:phase expand\nSET LOCAL lock_timeout = '5s';\nCREATE TABLE b (id int);\n"

function fixture({ runners = { alpha: 'tenant-store', beta: 'unadopted' }, baseline = { alpha: { '001_a.sql': 'expand' } }, files = {} } = {}) {
  mkdirSync(TMP_ROOT, { recursive: true })
  const root = mkdtempSync(join(TMP_ROOT, 't075-suite-'))
  roots.push(root)
  const w = (rel, text) => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  w('scripts/migrations/ranges.json', JSON.stringify({ chains: [{ id: 'alpha', dirs: ['db/alpha'] }, { id: 'beta', dirs: ['db/beta'] }], nonMigration: [] }))
  const lock = { chains: { alpha: { files: { '001_a.sql': sha(LEGACY) } }, beta: { files: {} } } }
  w('scripts/migrations/applied.lock.json', JSON.stringify(lock))
  w('scripts/migrations/runner/chain-runners.json', JSON.stringify({ chains: runners }))
  const b = { chains: baseline }
  w('scripts/migrations/runner/expand-contract-baseline.json', JSON.stringify(b))
  w(PINNED_FILE, renderPinned(b, lock))
  w('db/alpha/001_a.sql', LEGACY)
  mkdirSync(join(root, 'db', 'beta'), { recursive: true })
  for (const [rel, text] of Object.entries(files)) w(rel, text)
  return { root, pinnedDigest: baselineDigest(b) }
}

const run = (f, extra = {}) => runExpandContractSuite({ root: f.root, pinnedDigest: f.pinnedDigest, ...extra })

describe('expand-contract suite (TDD 3)', () => {
  test('zero linted files still collects every canary, and passes', () => {
    const r = run(fixture())
    const canaries = loadCanaries().length
    assert.equal(r.unparseable, false)
    assert.equal(r.failed, 0, r.detail)
    // chain-runners.json + the baseline + its packaged copy + the waivers + the required-canary set + each canary
    assert.equal(r.collected, 5 + canaries)
    assert.match(r.detail, /^linted 0 file\(s\) outside the baseline/)
  })

  test('a required canary deleted from canaries.json fails the suite (guard drill, R28)', () => {
    const f = fixture()
    const kept = loadCanaries().filter((c) => c.name !== 'expand-drop-column')
    const dir = join(f.root, 'canaries')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'canaries.json'), JSON.stringify({ canaries: kept }))
    const r = run(f, { canariesPath: join(dir, 'canaries.json') })
    assert.equal(r.failed, 1, r.detail)
    assert.match(r.detail, /fixtures\/canaries\.json: required canary expand-drop-column is missing/)
  })

  test('a canary that stops failing fails the suite', () => {
    const r = run(fixture(), { canaries: [{ name: 'drop-that-passes', expect: 'drop', sql: HEADERED }] })
    assert.equal(r.failed, 1)
    assert.match(r.detail, /canary drop-that-passes stopped failing with drop \(got no problem at all\)/)
  })

  test('a pass canary that starts failing fails the suite', () => {
    const r = run(fixture(), { canaries: [{ name: 'ok', expect: null, sql: '-- gremion:phase expand\nDROP TABLE x;\n' }] })
    assert.equal(r.failed, 1)
    assert.match(r.detail, /canary ok should pass but fails with no-lock-timeout, drop/)
  })

  test('chain-runners.json: a gap, an extra chain and an unknown class each fail', () => {
    const gap = run(fixture({ runners: { alpha: 'tenant-store' } }))
    assert.match(gap.detail, /chain beta has no runner class \(gap\)/)
    const extra = run(fixture({ runners: { alpha: 'tenant-store', beta: 'unadopted', gamma: 'unadopted' } }))
    assert.match(extra.detail, /chain gamma is not in ranges\.json \(extra\)/)
    const unknown = run(fixture({ runners: { alpha: 'tenant-store', beta: 'boot' } }))
    assert.match(unknown.detail, /chain beta has unknown class "boot"/)
    for (const r of [gap, extra, unknown]) assert.equal(r.failed, 1)
  })

  test('an edited baseline entry fails against the pinned digest', () => {
    const f = fixture()
    const r = runExpandContractSuite({ root: f.root, pinnedDigest: baselineDigest({ chains: { alpha: { '001_a.sql': 'contract' } } }) })
    assert.equal(r.failed, 1)
    assert.match(r.detail, /is not the pinned .*written once and never edited/)
  })

  test('a locked baseline file that was re-hashed (e.g. a header added) is LOCKED_FILE_CHANGED', () => {
    const f = fixture({ files: { 'db/alpha/001_a.sql': `-- gremion:phase expand\n${LEGACY}` } })
    const r = run(f)
    assert.equal(r.failed, 1)
    assert.match(r.detail, /LOCKED_FILE_CHANGED db\/alpha\/001_a\.sql/)
  })

  // TASK-075 r2: the tenant-create image phases its files from the copy that
  // ships in packages/tenant-store; it must never drift from the two files.
  test('the packaged baseline copy: drifted or absent fails naming the regeneration command', () => {
    const drifted = fixture()
    writeFileSync(join(drifted.root, PINNED_FILE), renderPinned({ chains: { alpha: { '001_a.sql': 'contract' } } }, { chains: { alpha: { files: { '001_a.sql': sha(LEGACY) } } } }))
    const r = run(drifted)
    assert.equal(r.failed, 1, r.detail)
    assert.match(r.detail, /packages\/tenant-store\/src\/phase-baseline\.ts: differs from its rendering .*--write-pinned/)
    const absent = fixture()
    rmSync(join(absent.root, PINNED_FILE))
    const a = run(absent)
    assert.equal(a.failed, 1, a.detail)
    assert.match(a.detail, /phase-baseline\.ts: is absent/)
  })

  test('an absent baseline is unparseable, never an empty map', () => {
    const f = fixture()
    rmSync(join(f.root, 'scripts', 'migrations', 'runner', 'expand-contract-baseline.json'))
    const r = run(f)
    assert.equal(r.unparseable, true)
    assert.match(r.detail, /cannot read its inputs/)
  })

  test('a new file without the phase marker fails naming file, statement and rule; with it, it passes', () => {
    const bad = run(fixture({ files: { 'db/alpha/002_b.sql': "SET LOCAL lock_timeout = '5s';\nCREATE TABLE b (id int);\n" } }))
    assert.equal(bad.failed, 1)
    assert.match(bad.detail, /db\/alpha\/002_b\.sql: statement 0: phase-header-missing/)
    const good = run(fixture({ files: { 'db/alpha/002_b.sql': HEADERED } }))
    assert.equal(good.failed, 0, good.detail)
    assert.match(good.detail, /^linted 1 file/)
  })

  test('a non-additive new file fails with file, statement number and rule', () => {
    const r = run(fixture({ files: { 'db/alpha/002_drop.sql': "-- gremion:phase expand\nSET LOCAL lock_timeout = '5s';\nALTER TABLE a DROP COLUMN id;\n" } }))
    assert.equal(r.failed, 1)
    assert.match(r.detail, /db\/alpha\/002_drop\.sql: statement 2: drop: ALTER TABLE a DROP COLUMN id/)
  })

  test('an unadopted chain needs the manual-dump marker on a new file', () => {
    const bad = run(fixture({ files: { 'db/beta/001_b.sql': HEADERED } }))
    assert.match(bad.detail, /db\/beta\/001_b\.sql: statement 0: manual-dump-marker-missing/)
    const good = run(fixture({ files: { 'db/beta/001_b.sql': HEADERED.replace('\n', '\n-- gremion:manual-dump runbook upgrade.md step 3\n') } }))
    assert.equal(good.failed, 0, good.detail)
  })

  // U6d: the module chains are applied by the module-upgrade step of a release, but a hand upgrade, the
  // deploy script and a hold of the classifier never run it, so the marker is still the runbook step for those paths.
  test('a module-upgrade chain still needs the manual-dump marker on a new file (guard)', () => {
    const runners = { alpha: 'tenant-store', beta: 'module-upgrade' }
    const bad = run(fixture({ runners, files: { 'db/beta/001_b.sql': HEADERED } }))
    assert.equal(bad.failed, 1, bad.detail)
    assert.match(bad.detail, /db\/beta\/001_b\.sql: statement 0: manual-dump-marker-missing/)
    const good = run(fixture({ runners, files: { 'db/beta/001_b.sql': HEADERED.replace('\n', '\n-- gremion:manual-dump runbook upgrade.md step 3\n') } }))
    assert.equal(good.failed, 0, good.detail)
  })

  test('the marker rule is keyed on exactly the unadopted and module-upgrade classes', () => {
    assert.deepEqual([...MANUAL_DUMP_CLASSES].sort(), ['module-upgrade', 'unadopted'])
    for (const c of MANUAL_DUMP_CLASSES) assert.ok(CLASSES.includes(c), `${c} is not a known class`)
  })

  test('a fresh-only chain needs no manual-dump marker on a new file; an unknown class is still refused', () => {
    const f = fixture({ runners: { alpha: 'tenant-store', beta: 'fresh-only' }, files: { 'db/beta/001_b.sql': HEADERED } })
    const good = run(f)
    assert.equal(good.failed, 0, good.detail)
    const bad = run(fixture({ runners: { alpha: 'tenant-store', beta: 'fresh-onlyy' }, files: { 'db/beta/001_b.sql': HEADERED } }))
    assert.ok(bad.failed > 0, bad.detail)
    assert.match(bad.detail, /fresh-onlyy/)
  })

  // TASK-084-a verify finding (MEDIUM): the class is only sound while the chain has ONE file, applied
  // to a database created in the same step. A second file would never reach existing customers.
  test('a fresh-only chain refuses a second file until it flips class (guard)', () => {
    const second = HEADERED.replace('CREATE TABLE b', 'CREATE TABLE b2')
    const one = run(fixture({ runners: { alpha: 'tenant-store', beta: 'fresh-only' }, files: { 'db/beta/001_b.sql': HEADERED } }))
    assert.equal(one.failed, 0, one.detail)
    const two = run(fixture({ runners: { alpha: 'tenant-store', beta: 'fresh-only' }, files: { 'db/beta/001_b.sql': HEADERED, 'db/beta/002_b.sql': second } }))
    assert.ok(two.failed > 0, two.detail)
    assert.match(two.detail, /chain beta is fresh-only but has 2 files.*flip/)
    const flipped = run(fixture({ runners: { alpha: 'tenant-store', beta: 'tenant-store' }, files: { 'db/beta/001_b.sql': HEADERED, 'db/beta/002_b.sql': second } }))
    assert.doesNotMatch(flipped.detail, /fresh-only/)
  })

  // Waivers (lint-waivers.json): sha256-pinned, rule-bounded, stale-checked.
  describe('lint waivers', () => {
    const BAD = '-- gremion:phase expand\nCREATE TABLE c (id int);\nREVOKE ALL ON TABLE c FROM PUBLIC;\n'
    const REASON = 'a reason that is long enough to be a real justification for the waiver'
    function waived({ text = BAD, waiver = {}, locked = true } = {}) {
      const f = fixture({ files: { 'db/alpha/002_c.sql': text } })
      const lockPath = join(f.root, 'scripts', 'migrations', 'applied.lock.json')
      if (locked) writeFileSync(lockPath, JSON.stringify({ chains: { alpha: { files: { '001_a.sql': sha(LEGACY), '002_c.sql': sha(text) } }, beta: { files: {} } } }))
      const w = { chain: 'alpha', file: '002_c.sql', sha256: sha(text), rules: ['no-lock-timeout', 'revoke'], reason: REASON, ...waiver }
      writeFileSync(join(f.root, 'scripts', 'migrations', 'runner', 'lint-waivers.json'), JSON.stringify({ waivers: [w] }))
      return f
    }
    test('without a waiver the file fails; with a matching one it passes', () => {
      const none = run(fixture({ files: { 'db/alpha/002_c.sql': BAD } }))
      assert.match(none.detail, /002_c\.sql: statement \d+: revoke/)
      assert.match(none.detail, /no-lock-timeout/)
      const ok = run(waived())
      assert.equal(ok.failed, 0, ok.detail)
    })
    test('a waiver does not cover other rules in the same file', () => {
      const r = run(waived({ text: BAD + 'DROP TABLE c;\n' }))
      assert.match(r.detail, /statement 3: drop/)
    })
    test('a stale waiver (rule no longer fires) fails', () => {
      const r = run(waived({ waiver: { rules: ['no-lock-timeout', 'revoke', 'or-replace'] } }))
      assert.match(r.detail, /waives or-replace but the file no longer trips it/)
    })
    test('an edited file voids the waiver', () => {
      const f = waived()
      writeFileSync(join(f.root, 'db', 'alpha', '002_c.sql'), BAD + '-- edited\n')
      assert.match(run(f).detail, /no longer hash to the lock/)
    })
    test('set-expression is waivable; alter-column, truncate and mixed lists are not', () => {
      const SE = "-- gremion:phase expand\nSET LOCAL lock_timeout = '5s';\nALTER TABLE a ALTER COLUMN id SET EXPRESSION AS (1);\n"
      const ok = run(waived({ text: SE, waiver: { rules: ['set-expression'] } }))
      assert.equal(ok.failed, 0, ok.detail)
      assert.match(run(waived({ text: SE, waiver: { rules: ['alter-column'] } })).detail, /rules must be a non-empty subset/)
      assert.match(run(waived({ text: SE, waiver: { rules: ['truncate'] } })).detail, /rules must be a non-empty subset/)
      assert.match(run(waived({ text: SE, waiver: { rules: ['set-expression', 'alter-column'] } })).detail, /rules must be a non-empty subset/)
    })
    test('a trigger and an index on an existing table are waivable per file; an unwaived file with either is still refused', () => {
      const TI = "-- gremion:phase expand\nSET LOCAL lock_timeout = '5s';\nCREATE INDEX a_idx ON a (id);\nCREATE TRIGGER a_trg BEFORE UPDATE ON a FOR EACH ROW EXECUTE FUNCTION f();\n"
      const both = ['index-on-existing-table', 'trigger-on-existing-table']
      const ok = run(waived({ text: TI, waiver: { rules: both } }))
      assert.equal(ok.failed, 0, ok.detail)
      assert.match(run(waived({ text: TI, waiver: { rules: [both[0]] } })).detail, /statement 3: trigger-on-existing-table/)
      assert.match(run(waived({ text: TI, waiver: { rules: [both[1]] } })).detail, /statement 2: index-on-existing-table/)
      const none = run(fixture({ files: { 'db/alpha/002_c.sql': TI } }))
      assert.match(none.detail, /index-on-existing-table/)
      assert.match(none.detail, /trigger-on-existing-table/)
      assert.match(run(waived({ text: TI, waiver: { rules: [...both, 'foreign-key'] } })).detail, /rules must be a non-empty subset/)
    })
    test('row security and a policy on an existing table are waivable per file; an unwaived file with either is still refused', () => {
      const RP = "-- gremion:phase expand\nSET LOCAL lock_timeout = '5s';\nALTER TABLE a ENABLE ROW LEVEL SECURITY;\nCREATE POLICY a_read ON a FOR SELECT TO PUBLIC USING (id > 0);\n"
      const both = ['rls-on-existing-table', 'policy-on-existing-table']
      const ok = run(waived({ text: RP, waiver: { rules: both } }))
      assert.equal(ok.failed, 0, ok.detail)
      assert.match(run(waived({ text: RP, waiver: { rules: [both[0]] } })).detail, /statement 3: policy-on-existing-table/)
      assert.match(run(waived({ text: RP, waiver: { rules: [both[1]] } })).detail, /statement 2: rls-on-existing-table/)
      const none = run(fixture({ files: { 'db/alpha/002_c.sql': RP } }))
      assert.match(none.detail, /statement 2: rls-on-existing-table/)
      assert.match(none.detail, /statement 3: policy-on-existing-table/)
    })
    test('an unlocked file, a wrong sha, a short reason and an unwaivable rule are each refused', () => {
      assert.match(run(waived({ locked: false })).detail, /not in applied\.lock\.json: only a locked file/)
      assert.match(run(waived({ waiver: { sha256: 'x' } })).detail, /sha256 is not the one applied\.lock\.json pins/)
      assert.match(run(waived({ waiver: { reason: 'short' } })).detail, /reason of at least 40/)
      assert.match(run(waived({ waiver: { rules: ['phase-header-missing'] } })).detail, /rules must be a non-empty subset/)
    })
  })
})

describe('chain classes (U6d): the suite, chain-runners.json and the README agree', () => {
  const RUNNER_DIR = import.meta.dirname
  const runners = JSON.parse(readFileSync(join(RUNNER_DIR, 'chain-runners.json'), 'utf8'))
  const readme = readFileSync(join(RUNNER_DIR, 'README.md'), 'utf8').replace(/\r\n/g, '\n')

  /** The class column of the README table under "Which runner takes the dump". */
  function readmeClasses() {
    const section = readme.split(/^## Which runner takes the dump.*$/m)[1]?.split(/^## /m)[0] ?? ''
    return [...section.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1])
  }

  test('the class list of suite.mjs is the five classes, in the order the docs use', () => {
    assert.deepEqual(CLASSES, ['tenant-store', 'legacy-boot', 'module-upgrade', 'unadopted', 'fresh-only'])
  })

  test('the described classes of chain-runners.json are exactly the suite classes', () => {
    assert.deepEqual(Object.keys(runners.classes).sort(), [...CLASSES].sort())
    for (const [c, text] of Object.entries(runners.classes)) assert.ok(typeof text === 'string' && text.length > 20, `class ${c} has no description`)
  })

  test('the README table lists exactly the suite classes', () => {
    assert.deepEqual(readmeClasses().sort(), [...CLASSES].sort())
    assert.match(readme, /Five classes/)
  })

  test('every chain uses a described class, and the module chains map as decided', () => {
    for (const [chain, cls] of Object.entries(runners.chains)) assert.ok(CLASSES.includes(cls), `${chain}: ${cls}`)
    for (const m of ['calendar', 'content', 'finance', 'publishing', 'vault']) assert.equal(runners.chains[`module-${m}`], 'module-upgrade', `module-${m}`)
    assert.equal(runners.chains['module-board'], 'unadopted')
    assert.equal(runners.chains.mail, 'unadopted')
    assert.equal(runners.chains.governance, 'fresh-only')
    assert.equal(runners.chains.platform, 'tenant-store')
    assert.equal(runners.chains['kernel-api'], 'tenant-store')
    assert.equal(runners.chains.control, 'legacy-boot')
    assert.equal(runners.chains['kernel-data'], 'legacy-boot')
  })

  test('the description of module-upgrade names the verb, the dump set, the marker and the leaf caveat', () => {
    const d = runners.classes['module-upgrade']
    assert.match(d, /module-upgrade --all/)
    assert.match(d, /dump/)
    assert.match(d, /manual-dump/)
    assert.match(d, /leaf/)
  })
})

describe('wiring: verify runs the suite as required', () => {
  test('SUITE_REGISTRY has expand-contract and required-suites.txt names it', () => {
    assert.equal(typeof SUITE_REGISTRY['expand-contract'], 'function')
    assert.ok(loadRequiredSuites().includes('expand-contract'), 'required-suites.txt dropped expand-contract')
  })

  // verify must load from a copy of scripts/verify alone (its space-path CLI
  // tests copy only that directory): the suite runs as its own process
  // (suite-cli.mjs), never through a static import out of scripts/verify.
  test('the registry entry runs the suite through suite-cli.mjs and judges its result line', () => {
    const r = SUITE_REGISTRY['expand-contract']()
    assert.equal(r.unparseable, false, r.detail)
    assert.equal(r.failed, 0, r.detail)
    assert.ok(r.collected >= 2 + loadCanaries().length, `collected ${r.collected}`)
  })

  test('the real tree passes: every chain covered, the baseline intact, canaries behaving', () => {
    const r = runExpandContractSuite()
    assert.equal(r.unparseable, false, r.detail)
    assert.equal(r.failed, 0, r.detail)
    assert.ok(r.collected >= 2 + loadCanaries().length)
  })
})
