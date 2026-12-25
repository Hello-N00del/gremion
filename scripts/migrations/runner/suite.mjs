// scripts/migrations/runner/suite.mjs -- TASK-075: the `expand-contract`
// verify suite (TRD-361, TASK-045 shape). Required: scripts/verify/
// required-suites.txt names it and scripts/verify/verify.mjs registers it.
//
// One run checks, and counts as collected:
//   1. chain-runners.json covers scripts/migrations/ranges.json exactly, every
//      chain with a known class (tenant-store | legacy-boot | module-upgrade |
//      unadopted | fresh-only),
//      and a fresh-only chain holds at most one file (a second never reaches
//      existing databases: flip the class first);
//   2. expand-contract-baseline.json is the one written at the merge: its
//      digest equals BASELINE_DIGEST, every entry is a locked file (applied.
//      lock.json) whose bytes still hash to the lock (LOCKED_FILE_CHANGED);
//      and its runtime copy packages/tenant-store/src/phase-baseline.ts is
//      byte-equal to renderPinned(baseline, lock) (TASK-075 r2);
//   3. every canary (fixtures/canaries.json) still fails with its rule, or
//      still passes -- so a run that lints no real file still collects > 0
//      and a lint that stopped refusing is caught;
//   4. every file of every chain's dirs[] that the baseline does not map is
//      linted by its declared phase (lint.mjs), contract files also against
//      git (checkContract), and a new file in an unadopted or module-upgrade
//      chain must carry -- gremion:manual-dump <runbook step>.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chainFileNames } from '../pre-apply.mjs'
import { BASELINE_FILE, baselineDigest, fileDir, PINNED_FILE, renderPinned } from './baseline.mjs'
import { checkContract, createdRoutineNames, formatProblem, lintSql, RULES } from './lint.mjs'

export const WAIVERS_FILE = 'lint-waivers.json'

/**
 * The only rules a waiver may name. Header, contract and parse failures are
 * never waivable: a file that cannot be classified or parsed is not reviewed.
 */
export const WAIVABLE_RULES = [RULES.noLockTimeout, RULES.revoke, RULES.drop, RULES.orReplace, RULES.checkNotValid, RULES.setExpression, RULES.triggerExisting, RULES.indexExisting, RULES.rlsExisting, RULES.policyExisting]

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..')

/** The digest of the baseline written at the TASK-075 merge. Never edited. */
export const BASELINE_DIGEST = '11464e9ccab82f662db062c0be334aabf15e71c7c7465cae035b0682e6779341'

export const CLASSES = ['tenant-store', 'legacy-boot', 'module-upgrade', 'unadopted', 'fresh-only']

/**
 * The classes whose new files must carry `-- gremion:manual-dump <runbook step>`. `unadopted`: no
 * runner dumps the chain. `module-upgrade`: a release applies the chain after a host dump set, but
 * gremion-deploy, upgrade.sh and a hand upgrade after a classifier hold never run that step or take
 * a module dump, so the marker is the runbook step for those paths. CD takes its own dump as well.
 */
export const MANUAL_DUMP_CLASSES = ['unadopted', 'module-upgrade']

/**
 * The canaries fixtures/canaries.json must keep (by name). A canary deleted to
 * quiet the suite is caught here: each one pins a refusal the lint must keep
 * making (or, for the last, a form it must keep allowing).
 */
export const REQUIRED_CANARIES = [
  'expand-drop-column',
  'expand-unknown-statement',
  'expand-index-on-existing-table',
  'expand-no-lock-timeout',
  'no-phase-header',
  'migrate-dml-before-tenant-context',
  'expand-uuidv7-default',
  'contract-without-contract-after',
  'expand-same-file-table',
  'expand-set-expression-existing-table',
]

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))

export function loadCanaries(path = join(import.meta.dirname, 'fixtures', 'canaries.json')) {
  const c = readJson(path).canaries
  if (!Array.isArray(c) || c.length === 0) throw new Error(`${path}: no canaries`)
  return c
}

/**
 * Lints one file: its statements (lintSql) and, for a contract, the git rule.
 * Returns the problems, each {statement, rule, message}.
 */
export function lintFile({ root, relPath, text, priorRoutines, chainClass, excludeDirs }) {
  const r = lintSql(text, { priorRoutines })
  const problems = [...r.problems]
  if (r.phase === 'contract') {
    for (const p of checkContract({ cwd: root, file: relPath, contractAfter: r.contractAfter, dropped: r.dropped, excludeDirs })) problems.push({ statement: 0, ...p })
  }
  if (MANUAL_DUMP_CLASSES.includes(chainClass) && r.manualDump === null) {
    problems.push({ statement: 0, rule: RULES.manualDumpMissing, message: 'a hand upgrade runs no dump step for this chain: name the runbook step that takes the pre-migration dump (-- gremion:manual-dump <step>)' })
  }
  return problems
}

/** Runs one canary; returns null when it behaves, else what went wrong. */
export function runCanary(c) {
  const r = lintSql(c.sql)
  const got = r.problems.map((p) => p.rule)
  if (r.phase === 'contract') got.push(...checkContract({ cwd: REPO_ROOT, file: `canary/${c.name}.sql`, contractAfter: r.contractAfter, dropped: r.dropped }).map((p) => p.rule))
  if (c.expect === null) return got.length === 0 ? null : `canary ${c.name} should pass but fails with ${got.join(', ')}`
  return got.includes(c.expect) ? null : `canary ${c.name} stopped failing with ${c.expect} (got ${got.length ? got.join(', ') : 'no problem at all'})`
}

export function runExpandContractSuite({ root = REPO_ROOT, canaries, canariesPath, pinnedDigest = BASELINE_DIGEST } = {}) {
  const base = { toolMissing: null, skipped: 0 }
  let register
  let lock
  let runners
  let baseline
  let waivers
  // Only the checked-in set is held to REQUIRED_CANARIES; a spec may inject its own.
  const fromFile = canaries === undefined
  try {
    register = readJson(join(root, 'scripts', 'migrations', 'ranges.json'))
    lock = readJson(join(root, 'scripts', 'migrations', 'applied.lock.json'))
    runners = readJson(join(root, 'scripts', 'migrations', 'runner', 'chain-runners.json'))
    baseline = readJson(join(root, 'scripts', 'migrations', 'runner', BASELINE_FILE))
    try {
      waivers = readJson(join(root, 'scripts', 'migrations', 'runner', WAIVERS_FILE)).waivers
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
      waivers = []
    }
    if (!Array.isArray(waivers)) throw new Error(`${WAIVERS_FILE} has no waivers array`)
    canaries ??= loadCanaries(canariesPath)
    if (!Array.isArray(register.chains) || !register.chains.length) throw new Error('ranges.json declares no chain')
    if (!baseline || typeof baseline.chains !== 'object' || baseline.chains === null) throw new Error(`${BASELINE_FILE} has no chains map`)
    if (!runners || typeof runners.chains !== 'object' || runners.chains === null) throw new Error('chain-runners.json has no chains map')
  } catch (err) {
    return { ...base, unparseable: true, collected: 0, passed: 0, failed: 0, detail: `expand-contract: cannot read its inputs: ${err.message}` }
  }

  let collected = 0
  let failed = 0
  const details = []
  const check = (label, problems) => {
    collected++
    if (problems.length) {
      failed++
      details.push(...problems.map((p) => `${label}: ${p}`))
    }
  }

  // 1. chain-runners.json covers ranges.json exactly
  const ids = register.chains.map((c) => c.id)
  const coverage = []
  for (const id of ids) if (!(id in runners.chains)) coverage.push(`chain ${id} has no runner class (gap)`)
  for (const [id, cls] of Object.entries(runners.chains)) {
    if (!ids.includes(id)) coverage.push(`chain ${id} is not in ranges.json (extra)`)
    if (!CLASSES.includes(cls)) coverage.push(`chain ${id} has unknown class ${JSON.stringify(cls)}`)
  }
  // A fresh-only chain is applied only to a database created in the same step, so it is sound only
  // while it holds ONE file: a second would never reach a customer created before it. Refuse it
  // until the chain flips to a runner that upgrades existing databases (TASK-084-a).
  for (const chain of register.chains) {
    if (runners.chains[chain.id] !== 'fresh-only') continue
    const n = chainFileNames(chain.id, { root, register }).length
    if (n > 1) coverage.push(`chain ${chain.id} is fresh-only but has ${n} files: a second file never reaches existing databases; flip the chain to tenant-store together with its upgrade runner first`)
  }
  check('chain-runners.json', coverage)

  // 2. the baseline is the one written once, and every entry still locked
  const bproblems = []
  const digest = baselineDigest(baseline)
  if (digest !== pinnedDigest) bproblems.push(`digest ${digest} is not the pinned ${pinnedDigest}: the baseline is written once and never edited`)
  for (const [chainId, files] of Object.entries(baseline.chains)) {
    const chain = register.chains.find((c) => c.id === chainId)
    if (!chain) {
      bproblems.push(`chain ${chainId} is not in ranges.json`)
      continue
    }
    for (const [file, phase] of Object.entries(files)) {
      if (!['expand', 'migrate', 'contract'].includes(phase)) bproblems.push(`${chainId}/${file}: phase ${JSON.stringify(phase)}`)
      const pinned = lock.chains?.[chainId]?.files?.[file]
      if (pinned === undefined) {
        bproblems.push(`${chainId}/${file}: not in applied.lock.json`)
        continue
      }
      const dir = fileDir(root, chain, file)
      if (dir === null) {
        bproblems.push(`${chainId}/${file}: in the baseline but not on disk`)
        continue
      }
      const sha = createHash('sha256').update(readFileSync(join(root, dir, file))).digest('hex')
      if (sha !== pinned) bproblems.push(`LOCKED_FILE_CHANGED ${dir}/${file}: its bytes no longer hash to the lock; a locked file is never re-hashed (not even to add a header)`)
    }
  }
  check(BASELINE_FILE, bproblems)

  // 2b. the runtime copy tenant-store ships (the tenant-create image has no
  // scripts/): byte-equal to its rendering from the baseline and the lock
  let want
  try {
    want = renderPinned(baseline, lock)
  } catch (err) {
    want = null
    check(PINNED_FILE, [`cannot be derived: ${err.message}`])
  }
  if (want !== null) {
    let have = null
    try {
      have = readFileSync(join(root, PINNED_FILE), 'utf8').replace(/\r\n/g, '\n')
    } catch {
      /* absent: reported below */
    }
    check(PINNED_FILE, have === want ? [] : [`${have === null ? 'is absent' : 'differs from'} its rendering from ${BASELINE_FILE} and applied.lock.json: run node scripts/migrations/runner/baseline.mjs --write-pinned`])
  }

  // 2c. waivers: a locked, headered file the lint refuses for a stated, bounded
  // reason. Pinned to the file's sha256 (the lock's), so an edit voids it.
  const wproblems = []
  const waiverFor = new Map()
  for (const w of waivers) {
    const id = `${w?.chain}/${w?.file}`
    const chain = register.chains.find((c) => c.id === w?.chain)
    const pinned = lock.chains?.[w?.chain]?.files?.[w?.file]
    const bad = (m) => wproblems.push(`${id}: ${m}`)
    if (!chain || typeof w.file !== 'string') {
      bad('names a chain that is not in ranges.json, or no file')
      continue
    }
    if (typeof w.reason !== 'string' || w.reason.trim().length < 40) bad('needs a reason of at least 40 characters')
    if (!Array.isArray(w.rules) || w.rules.length === 0 || w.rules.some((r) => !WAIVABLE_RULES.includes(r))) bad(`rules must be a non-empty subset of ${WAIVABLE_RULES.join(', ')}`)
    if (pinned === undefined) bad('is not in applied.lock.json: only a locked file can be waived (an unlocked one is still editable)')
    else if (w.sha256 !== pinned) bad('sha256 is not the one applied.lock.json pins')
    const dir = fileDir(root, chain, w.file)
    if (dir === null) bad('is not on disk')
    else if (pinned !== undefined && createHash('sha256').update(readFileSync(join(root, dir, w.file))).digest('hex') !== pinned) bad('bytes no longer hash to the lock (LOCKED_FILE_CHANGED)')
    if (w.file in (baseline.chains[w.chain] ?? {})) bad('is in the baseline already: waive only files the baseline does not map')
    if (waiverFor.has(id)) bad('is waived twice')
    waiverFor.set(id, w)
  }
  check(WAIVERS_FILE, wproblems)

  // 3. canaries: the checked-in set keeps every required one, and each behaves
  if (fromFile) {
    const names = new Set(canaries.map((c) => c.name))
    check('fixtures/canaries.json', REQUIRED_CANARIES.filter((n) => !names.has(n)).map((n) => `required canary ${n} is missing`))
  }
  for (const c of canaries) {
    const bad = runCanary(c)
    check(`canary ${c.name}`, bad ? [bad] : [])
  }

  // 4. every file the baseline does not map
  const excludeDirs = register.chains.flatMap((c) => c.dirs)
  let linted = 0
  for (const chain of register.chains) {
    const mapped = baseline.chains[chain.id] ?? {}
    const prior = new Set()
    for (const file of chainFileNames(chain.id, { root, register })) {
      const dir = fileDir(root, chain, file)
      const relPath = `${dir}/${file}`
      const text = readFileSync(join(root, dir, file), 'utf8')
      if (!(file in mapped)) {
        linted++
        let problems = lintFile({ root, relPath, text, priorRoutines: prior, chainClass: runners.chains[chain.id], excludeDirs })
        const waiver = waiverFor.get(`${chain.id}/${file}`)
        if (waiver) {
          const kept = problems.filter((p) => !waiver.rules.includes(p.rule))
          const stale = waiver.rules.filter((r) => !problems.some((p) => p.rule === r))
          problems = [...kept, ...stale.map((r) => ({ statement: 0, rule: 'stale-waiver', message: `${WAIVERS_FILE} waives ${r} but the file no longer trips it: remove it from the waiver` }))]
        }
        check(relPath, problems.map((p) => formatProblem(relPath, p).slice(relPath.length + 2)))
      }
      for (const n of createdRoutineNames(text)) prior.add(n)
    }
  }
  details.unshift(`linted ${linted} file(s) outside the baseline, ${canaries.length} canary(ies)`)
  return { ...base, unparseable: false, collected, passed: collected - failed, failed, detail: details.join('\n') }
}
