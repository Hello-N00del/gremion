// TASK-045: unit suite (brief S5). Five sub-checks, each counted a different
// way because each tool lies about "nothing ran" differently:
//   - gremion-ui / gremion-public / @gremion/ports: vitest JSON reporter plus
//     the exit code (lib/vitest.mjs).
//   - scripts/**/*.test.mjs: node --test TAP summary per file, cross-checked
//     against the declared `test(` count (see lib/parsers.mjs's
//     countDeclaredNodeTests doc comment for why the raw TAP summary alone is
//     not enough).
//   - test/*.bats + test/host/*.bats: bats' own TAP output plus its exit code.
// The parts are combined with lib/guard.mjs#combineParts, so one sub-check
// that collected nothing fails the suite by name instead of hiding inside
// the others' total.
//
// Each part can also be run on its own as `verify --only unit:<part>` (see
// UNIT_PARTS / verify.mjs's registry) -- gremion-ui's vitest alone takes
// about three minutes, so the whole suite does not fit a single 4-minute
// time budget. A part run is always a partial record; only a full
// `verify` (every required suite, `unit` whole) satisfies check-record.
import { existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { headSha } from '../lib/git.mjs'
import { combineParts } from '../lib/guard.mjs'
import { countDeclaredNodeTests, parseBatsTap, parseNodeTapSummary, tapFailureBlocks } from '../lib/parsers.mjs'
import { run, tail, toolAvailable } from '../lib/proc.mjs'
import { REPO_ROOT, runVitestJson } from '../lib/vitest.mjs'

/** One package's own test script, run with the JSON reporter. */
export function vitestSubcheck({ cwd, testScript = 'test:unit', root = REPO_ROOT, label = `${path.basename(cwd)} vitest (${testScript})`, extraArgs = [] }) {
  // Runs the package's OWN script (`pnpm run <testScript>`), not a
  // hand-assembled `vitest run`, so a flag or config a package adds to its
  // script is what verify runs too. `extraArgs` reach vitest through the
  // script (the modules part's --coupled-excludes arguments).
  return runVitestJson({ label, cwd, cmd: 'pnpm', args: ['run', testScript, ...extraArgs], root })
}

// A failing TAP run's detail: the failing tests first (every `not ok` with its diagnostics), then the
// tail of the output. The tail alone is what a long run ends with -- passing tests and warnings -- and
// named nothing (CI run 4: bats "1 of 1668 failed").
function failureDetail(out, tailChars) {
  const failures = tapFailureBlocks(out)
  return failures ? `failing tests:\n${failures}\n--- tail of the output ---\n${tail(out, tailChars)}` : tail(out, tailChars)
}

// Runs node --test PER FILE, one process per file, exactly like the
// Makefile's lint-extraction-source / lint-toolchain targets do -- so the
// same declared-`test(`-count-vs-TAP-plan check applies file by file, and a
// file with 0 declared tests is its own empty part (combineParts names it)
// rather than one synthetic "file itself" entry lost in an aggregate.
export function nodeTestParts({ cwd, files }) {
  if (files.length === 0) {
    return [{ label: 'node --test (no *.test.mjs files found)', collected: 0, passed: 0, failed: 0, skipped: 0 }]
  }
  return files.map((file) => {
    const label = `node --test ${file.split(path.sep).join('/')}`
    const declared = countDeclaredNodeTests([readFileSync(path.join(cwd, file), 'utf8')])
    // NODE_TEST_CONTEXT is stripped: when verify itself runs under node --test
    // (its own tests do), an inherited NODE_TEST_CONTEXT=child-v8 makes the
    // child report to that parent in node's internal v8 stream instead of
    // printing TAP, and the summary is unparseable.
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const res = run(process.execPath, ['--test', '--test-reporter=tap', file], { cwd, env })
    const out = res.stdout + res.stderr
    const summary = parseNodeTapSummary(out)
    if (!summary) {
      return { label, unparseable: true, detail: `no parseable TAP summary (exit ${res.code})\n${tail(out)}` }
    }
    if (declared === 0 && summary.failed === 0) {
      return {
        label,
        collected: 0,
        passed: 0,
        failed: 0,
        skipped: 0,
        detail: `declares no test() -- node --test counted ${summary.collected}, the file itself as a synthetic passing test`,
      }
    }
    if (summary.failed > 0) {
      return { label, ...summary, detail: failureDetail(out, 500) }
    }
    if (summary.collected !== declared) {
      return {
        label,
        unparseable: true,
        detail: `declares ${declared} test(s) but node --test collected ${summary.collected} -- tests stopped registering, or the file uses t.test()/it() forms this count does not see`,
      }
    }
    if (res.code !== 0) {
      return { label, unparseable: true, detail: `node --test exited ${res.code ?? `on signal ${res.signal}`} with no failed test in its summary -- untrusted\n${tail(out)}` }
    }
    // One process per file, so every skip node reports belongs to THIS file:
    // attribute it, or lib/skips.mjs would judge it with a zero budget under an
    // unattributed key and no allowed-skips.json entry could ever cover it.
    return { label, ...summary, ...(summary.skipped > 0 ? { skipsByFile: { [file.split(path.sep).join('/')]: summary.skipped } } : {}) }
  })
}

// TASK-045 (round 2 LOW): worktree/run-unique image tags and clone
// directory, computed as a pure function so it is testable without invoking
// docker. The old shared ":local" tags and os.tmpdir() clone meant two
// worktrees (or two verify runs on the same worktree) building/cloning at
// once could clobber each other's image or race each other's cleanup -- this
// repo's own docker rules (brief S9) already require worktree-unique names
// for the exact same reason the test DB container is named
// verify-<sha8>-<pid>-db.
export function batsWindowsRunId(cwd, pid = process.pid) {
  return `${headSha(cwd).slice(0, 8)}-${pid}`
}

export function batsWindowsTags(cwd, pid = process.pid) {
  const runId = batsWindowsRunId(cwd, pid)
  return { runnerTag: `gremion-bats:verify-${runId}`, pyTag: `gremion-bats-py:verify-${runId}` }
}

// On win32 the npm bats shim rejects the C:/ path the recipe's own shell
// reports as its cwd (Makefile test-host-docker comment), and native bats
// runs ~200x slower even when it does start. Route through the same
// container image `make test-host-docker` builds (plus python3, for
// test/configure-keycloak.bats's `python3 -m json.tool` -- see
// bats-runner/Dockerfile), against a REAL CLONE: a linked worktree's `.git`
// is a file whose gitdir line is a host-absolute path the container cannot
// resolve.
function batsPartWindows({ label, cwd, patterns, select, noneDetail }) {
  if (!toolAvailable('docker')) {
    return { label, toolMissing: 'docker' }
  }
  const runnerDir = path.join(cwd, 'test', 'host', 'runner')
  const batsRunnerDockerfile = path.join(cwd, 'scripts', 'verify', 'bats-runner')
  const { runnerTag, pyTag } = batsWindowsTags(cwd)
  try {
    const baseBuild = run('docker', ['build', '-q', '-t', runnerTag, runnerDir])
    if (baseBuild.code !== 0) {
      return { label, unparseable: true, detail: `docker build ${runnerTag} failed:\n${tail(baseBuild.stdout + baseBuild.stderr)}` }
    }
    const pyBuild = run('docker', ['build', '-q', '-t', pyTag, batsRunnerDockerfile])
    if (pyBuild.code !== 0) {
      return { label, unparseable: true, detail: `docker build ${pyTag} failed:\n${tail(pyBuild.stdout + pyBuild.stderr)}` }
    }

    // Under scripts/verify/out/ (gitignored), never the shared OS tmpdir,
    // which every worktree and every verify run on the machine shares with
    // nothing to stop two runs' clone directories or cleanups colliding.
    const cloneParent = path.join(cwd, 'scripts', 'verify', 'out', `bats-clone-${batsWindowsRunId(cwd)}`)
    mkdirSync(cloneParent, { recursive: true })
    const cloneDir = mkdtempSync(path.join(cloneParent, 'clone-'))
    try {
      const clone = run('git', ['clone', '--no-hardlinks', cwd, cloneDir])
      if (clone.code !== 0) {
        return { label, unparseable: true, detail: `git clone into scratch failed:\n${tail(clone.stdout + clone.stderr)}` }
      }
      const files = select(patterns.flatMap((p) => globSync(p, { cwd: cloneDir })))
      if (files.length === 0) {
        return { label, collected: 0, passed: 0, failed: 0, skipped: 0, detail: noneDetail }
      }
      const res = run('docker', ['run', '--rm', '-v', `${cloneDir}:/wt`, '-w', '/wt', pyTag, '--tap', ...files], {
        env: { ...process.env, MSYS_NO_PATHCONV: '1' },
      })
      return judgeBats(label, res, 'bats (container)')
    } finally {
      rmSync(cloneDir, { recursive: true, force: true })
    }
  } finally {
    // Tolerant, same pattern as suites/integration.mjs#stopTestDb: never
    // masks the real result, and must run even when the caller above is
    // already unwinding from a build/run failure.
    run('docker', ['rmi', '-f', runnerTag])
    run('docker', ['rmi', '-f', pyTag])
  }
}

// A TAP stream can look complete (plan matches ok+not-ok count) while the
// runner itself still exited non-zero for a reason the TAP never recorded
// as a `not ok` -- e.g. it crashed AFTER printing its last result line.
// `failed > 0` already explains a non-zero exit; a non-zero exit with no
// reported failure is not explained by anything the parser saw, so it is
// untrusted, not clean.
export function judgeBats(label, res, what) {
  const out = res.stdout + res.stderr
  const parsed = parseBatsTap(out)
  if (!parsed) {
    return { label, unparseable: true, detail: `${what} produced no parseable or complete TAP plan (exit ${res.code})\n${tail(out)}` }
  }
  if (res.code !== 0 && parsed.failed === 0) {
    return { label, unparseable: true, detail: `${what} exited ${res.code ?? `on signal ${res.signal}`} but its TAP output reported no failures -- untrusted\n${tail(out)}` }
  }
  return { label, ...parsed, detail: parsed.failed > 0 ? failureDetail(out, 1500) : '' }
}

// The bats files run as one part per shard plus one part of their own for the CD pipeline
// file: CI gives each part its own leg, because the whole set took 10-12 minutes in one and
// the pipeline file alone (65 end-to-end cases) is about as long as everything else together.
// A shard is every `of`-th file of the SORTED, '/'-separated match list WITHOUT the pipeline
// file, so the parts partition the glob: a new file lands in exactly one part with no list to
// edit, and a file is in the same part on every platform. An empty part is a part that
// collected nothing, which fails.
export const BATS_PATTERNS = ['test/*.bats', 'test/host/*.bats']
export const BATS_SHARDS = 2
/** The one bats file that gets a part to itself (its own CI leg), and so is in no shard. */
export const BATS_PIPELINE_FILES = ['test/host/cd-pipeline.bats']
/** The UNIT_PARTS key of that part. */
export const BATS_PIPELINE_PART = 'bats-cd-pipeline'

const posixSorted = (files) => files.map((f) => f.split(path.sep).join('/')).sort()

/** The files of shard `index` (1-based) of `of`, or the whole sorted list when `shard` is undefined. The
 * pipeline file is in the whole list and in no shard. */
export function batsShardFiles(files, shard) {
  const sorted = posixSorted(files)
  if (shard === undefined) return sorted
  const { index, of } = shard
  if (!Number.isInteger(of) || of < 1 || !Number.isInteger(index) || index < 1 || index > of) {
    throw new Error(`invalid bats shard ${index} of ${of}`)
  }
  return sorted.filter((f) => !BATS_PIPELINE_FILES.includes(f)).filter((_, i) => i % of === index - 1)
}

/** The files of the pipeline part: the pipeline file(s) found in `files`, sorted and '/'-separated. */
export function batsPipelineFiles(files) {
  return posixSorted(files).filter((f) => BATS_PIPELINE_FILES.includes(f))
}

function batsPart({ cwd, patterns, shard, pipeline }) {
  const where = pipeline ? ' (cd pipeline)' : shard ? ` (shard ${shard.index} of ${shard.of})` : ''
  const label = `bats ${patterns.join(' ')}${where}`
  const select = pipeline ? batsPipelineFiles : (files) => batsShardFiles(files, shard)
  const part = pipeline ? 'the cd pipeline part' : shard ? `shard ${shard.index} of ${shard.of}` : ''
  const noneDetail = `no files matched ${patterns.join(', ')}${part ? ` in ${part}` : ''}`
  if (process.platform === 'win32') {
    return batsPartWindows({ label, cwd, patterns, select, noneDetail })
  }
  if (!toolAvailable('bats')) {
    return { label, toolMissing: 'bats' }
  }
  const files = select(patterns.flatMap((p) => globSync(p, { cwd })))
  if (files.length === 0) {
    return { label, collected: 0, passed: 0, failed: 0, skipped: 0, detail: noneDetail }
  }
  return judgeBats(label, run('bats', ['--tap', ...files], { cwd }), 'bats')
}

function scriptTestFiles(root) {
  // __fixtures__/** is deliberately excluded: those files exist to be
  // seeded-bad (zero declared tests, all-skip) for verify's OWN guard tests
  // and must never be swept into the real suite they are fixtures for.
  // gremion-ui/scripts/*.test.mjs joins (TASK-205a): the interim module overlay's own guard lives beside the
  // script it guards, outside root scripts/, and a node:test file nobody collects passes vacuously.
  // docker/keycloak/*.test.mjs: the guard of the e-mail theme bundles lives beside the theme it guards, for the same reason.
  return [...globSync('scripts/**/*.test.mjs', { cwd: root }), ...globSync('gremion-ui/scripts/*.test.mjs', { cwd: root }), ...globSync('docker/keycloak/*.test.mjs', { cwd: root })]
    .filter((f) => !f.split(/[\\/]/).includes('__fixtures__'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * Every modules/<id> whose package.json defines a `test` script (TASK-205a, TASK-200 residual (b)). Each is a
 * workspace package with its own vitest suite (the leaf service's unit tests); none of them runs through
 * gremion-ui's vitest, so without this part a module's suite ran in NO verify suite. A module directory with
 * no package.json test script (the app-only ids elections and handover) is not a suite. Returns bare ids.
 */
export function moduleDirsWithTestScript(root = REPO_ROOT) {
  const modulesDir = path.join(root, 'modules')
  return readdirSync(modulesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((id) => {
      const pj = path.join(modulesDir, id, 'package.json')
      if (!existsSync(pj)) return false
      return typeof JSON.parse(readFileSync(pj, 'utf8')).scripts?.test === 'string'
    })
    .sort()
}

/** Part name -> the combineParts parts it produces. Order is run order. */
export const UNIT_PARTS = {
  ui: (root) => [vitestSubcheck({ cwd: path.join(root, 'gremion-ui'), testScript: 'test:unit', root, label: 'gremion-ui vitest (test:unit)' })],
  public: (root) => [vitestSubcheck({ cwd: path.join(root, 'gremion-public'), testScript: 'test', root, label: 'gremion-public vitest (test)' })],
  ports: (root) => [vitestSubcheck({ cwd: path.join(root, 'packages', 'ports'), testScript: 'test', root, label: '@gremion/ports vitest (test)' })],
  // Not covered by gremion-ui's own vitest include (packagesCoveredByUiInclude
  // below) -- without its own UNIT_PARTS key its 114 tests ran in NO verify
  // suite and no gate on main (round 2 MEDIUM).
  'generated-clients': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'generated-clients'), testScript: 'test', root, label: '@gremion/generated-clients vitest (test)' }),
  ],
  // TASK-076 merged packages/fastify-service-template (94 tests) after this list
  // was written; unit-packages.test.mjs caught it on main (R25).
  'fastify-service-template': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'fastify-service-template'), testScript: 'test', root, label: '@gremion/fastify-service-template vitest (test)' }),
  ],
  // TASK-124 merged packages/generated-clients-dart (unit tests + one real-toolchain
  // integration test through Docker) after this list was written (R25).
  'generated-clients-dart': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'generated-clients-dart'), testScript: 'test', root, label: '@gremion/generated-clients-dart vitest (test)' }),
  ],
  // TASK-020 (R25): the tenant-store unit suite (integration needs a scratch stack).
  'tenant-store': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'tenant-store'), testScript: 'test', root, label: '@gremion/tenant-store vitest (test)' }),
  ],
  // TASK-021 (R27): the one module.json validator and the catalogue-derived
  // ops facts, including the real-tree check over modules/*/module.json.
  'module-catalogue': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'module-catalogue'), testScript: 'test', root, label: '@gremion/module-catalogue vitest (test)' }),
  ],
  // TASK-082 (R26): @gremion/tokens is a node:test suite (DTCG schema, tier
  // lint, accent parity and the app.css fence-staleness sync test), so it runs
  // per file through nodeTestParts like scripts/**, not through vitest.
  tokens: (root) => {
    const cwd = path.join(root, 'packages', 'tokens')
    return nodeTestParts({ cwd, files: globSync('test/*.test.mjs', { cwd }).toSorted() })
  },
  // TASK-034 (R26): the edge-router emitter, fleet sync, DNS pre-flight and the
  // hygiene (j) plants; unit-packages.test.mjs caught it missing (intake r1/r2).
  'edge-routers': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'edge-routers'), testScript: 'test', root, label: '@gremion/edge-routers vitest (test)' }),
  ],
  // TASK-024: the NATS auth unit suite (matrix, permissions, render, ensure,
  // custody and wiring read out of compose renders and make -n). Its live
  // half is integration:nats-auth.
  'nats-auth': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'nats-auth'), testScript: 'test', root, label: '@gremion/nats-auth vitest (test)' }),
  ],
  // TASK-079 (G1): the events library's unit suite (plumbing lint, envelope, relay
  // limits, recovery, runbook drift). Its real-Postgres/NATS half is
  // `packages/events/scripts/proof.sh` (kernel-events-live).
  events: (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'events'), testScript: 'test', root, label: '@gremion/events vitest (test)' }),
  ],
  // TASK-043 (G7): the customer lifecycle's step machine, slug, interim gate,
  // phases over recording fakes and the router render. Its database half is
  // `test:integration` (one named scratch PostgreSQL), not a unit part.
  provisioning: (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'provisioning'), testScript: 'test', root, label: '@gremion/provisioning vitest (test)' }),
  ],
  // TASK-031: member list import + vertical loader (SvelteKit-free, ports faked).
  'member-import': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'member-import'), testScript: 'test', root, label: '@gremion/member-import vitest (test)' }),
  ],
  // TASK-033-a: the log retention registry, the rendered Loki config, the catalogue
  // parser, the actor scan and the generated Loeschkonzept. DB-free; the purge run
  // itself is packages/tenant-store.
  retention: (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'retention'), testScript: 'test', root, label: '@gremion/retention vitest (test)' }),
  ],
  // TASK-043 (G7): the ops control panel -- the TRD-048 gate through the real
  // hook, the config contract, "Neuer Mandant" and the standalone compose render.
  'control-panel': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'apps', 'control-panel'), testScript: 'test', root, label: 'control-panel vitest (test)' }),
  ],
  // TASK-077 (G4/G6): the kernel-portable tenancy primitives (host, reserved
  // hosts, tenant-domain resolver, the bounded rejection log). gremion-ui keeps
  // its own re-export suites; this is the package's own.
  'tenancy-core': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'tenancy-core'), testScript: 'test', root, label: '@gremion/tenancy-core vitest (test)' }),
  ],
  // What a service needs to check a request: secret refs, the access token check and
  // the customer registry reader, shared with the kernel API.
  'service-auth': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'service-auth'), testScript: 'test', root, label: '@gremion/service-auth vitest (test)' }),
  ],
  // TASK-077 (G4): the kernel API service (services/*, not packages/*). Its
  // database half is `test:integration` (one named scratch PostgreSQL 18), not a
  // unit part.
  // TASK-081 (G5): the PDP client's unit suite (HTTP only; server-only boundary scan).
  'authz-client': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'packages', 'authz-client'), testScript: 'test', root, label: '@gremion/authz-client vitest (test)' }),
  ],
  'kernel-api': (root) => [
    vitestSubcheck({ cwd: path.join(root, 'services', 'kernel-api'), testScript: 'test', root, label: '@gremion/kernel-api vitest (test)' }),
  ],
  // TASK-084-a: the governance chain's first migration (plumbing prefix, lint, chain class); its database half is
  // integration:governance-db (packages/tenant-store test:t084).
  governance: (root) => [
    vitestSubcheck({ cwd: path.join(root, 'services', 'governance'), testScript: 'test', root, label: '@gremion/governance vitest (test)' }),
  ],
  // TASK-205a: one vitest part per modules/<id> package with a test script. Zero such modules is itself a
  // failing part (an empty module set must not read as a pass). Brief §6.12: each run carries
  // `check-module-source-scan.mjs --coupled-excludes <id>` (a test modules/COUPLED-TESTS.json allows to reach
  // outside its module is excluded from the per-package run); an absent, invalid or stale list refuses the
  // part (unparseable, named) instead of running the module unexcluded.
  // The scan module lives outside scripts/verify/, so it is loaded lazily (synchronous require of ESM) only
  // when this part runs: the verify CLI must still start from a copy of scripts/verify/ alone (the space-path
  // tests in verify.test.mjs / check-record.test.mjs). A scan that cannot load refuses the part, named.
  modules: (root) => {
    const ids = moduleDirsWithTestScript(root)
    if (ids.length === 0) return [{ label: 'modules vitest (no modules/*/package.json defines a test script)', collected: 0, passed: 0, failed: 0, skipped: 0 }]
    let coupledExcludes
    try {
      ;({ coupledExcludes } = loadModuleSourceScan())
    } catch (err) {
      return ids.map((id) => ({ label: `module ${id} vitest (test)`, unparseable: true, detail: `--coupled-excludes ${id} refused: check-module-source-scan.mjs did not load: ${err.message}` }))
    }
    return ids.map((id) => {
      const label = `module ${id} vitest (test)`
      let excludes
      try {
        excludes = coupledExcludes(root, id)
      } catch (err) {
        return { label, unparseable: true, detail: `--coupled-excludes ${id} refused: ${err.message}` }
      }
      return vitestSubcheck({ cwd: path.join(root, 'modules', id), testScript: 'test', root, label, extraArgs: excludes })
    })
  },
  // TASK-205c (TASK-200 residual (a)): the unit tests of the DISABLED modules' app halves (content, vault). The
  // overlay never copies a disabled module into the build tree, so gremion-ui's own vitest never collects them;
  // gremion-ui/scripts/module-lane.mjs builds a scratch app, overlays every half into it and runs vitest's unit
  // project over exactly those files. A lane that collects nothing exits 1 and writes no report (unparseable).
  // runVitestJson appends --reporter=json --outputFile=<tmp>, which the lane forwards to vitest after its `--`.
  'module-lane': (root) => [
    runVitestJson({ label: 'disabled-module lane vitest (gremion-ui/scripts/module-lane.mjs)', cwd: path.join(root, 'gremion-ui'), cmd: process.execPath, args: ['scripts/module-lane.mjs', '--'], root }),
  ],
  node: (root) => nodeTestParts({ cwd: root, files: scriptTestFiles(root) }),
  // bats-1-of-2, bats-2-of-2, ... (see BATS_SHARDS above), and the CD pipeline file on its own.
  ...Object.fromEntries(
    Array.from({ length: BATS_SHARDS }, (_, i) => [
      `bats-${i + 1}-of-${BATS_SHARDS}`,
      (root) => [batsPart({ cwd: root, patterns: BATS_PATTERNS, shard: { index: i + 1, of: BATS_SHARDS } })],
    ]),
  ),
  [BATS_PIPELINE_PART]: (root) => [batsPart({ cwd: root, patterns: BATS_PATTERNS, pipeline: true })],
}

/** scripts/check-module-source-scan.mjs, loaded on first use by the `modules` part only (never at import
 * time of this suite). Exported so the lazy-load guard can assert the module surface it relies on. */
export function loadModuleSourceScan() {
  return createRequire(import.meta.url)('../../check-module-source-scan.mjs')
}

/** Every packages/* directory whose package.json defines a `test` script --
 * mirrors suites/typecheck.mjs#typecheckPackageDirs so a new package with
 * tests is discoverable the same way a new package with a typecheck script
 * already is. Returns bare directory NAMES (not paths), which is what
 * UNIT_PARTS keys packages/* entries by and what
 * packagesCoveredByUiInclude's set below compares against. */
export function packageDirsWithTestScript(root = REPO_ROOT) {
  const pkgsDir = path.join(root, 'packages')
  return readdirSync(pkgsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => {
      const pj = path.join(pkgsDir, name, 'package.json')
      if (!existsSync(pj)) return false
      return typeof JSON.parse(readFileSync(pj, 'utf8')).scripts?.test === 'string'
    })
    .sort()
}

/** Which packages/* names gremion-ui's OWN vitest run already exercises via
 * its `test.include` glob (vite.config.ts), so a package covered only that
 * way does not also need its own UNIT_PARTS key to be "in the gate" -- parsed
 * out of the config file itself (a `../packages/<name>/` include segment),
 * never a hand-kept list that can drift from what the glob actually says. */
export function packagesCoveredByUiInclude(root = REPO_ROOT) {
  const viteConfig = readFileSync(path.join(root, 'gremion-ui', 'vite.config.ts'), 'utf8')
  return new Set([...viteConfig.matchAll(/\.\.\/packages\/([^/'"]+)\//g)].map((m) => m[1]))
}

/**
 * @param {{root?: string, only?: string[]}} [opts] `only` restricts the run
 *   to named UNIT_PARTS (used by the `unit:<part>` registry entries); an
 *   unknown part name throws, which runAll reports as a FAIL.
 */
export function runUnitSuite({ root = REPO_ROOT, only } = {}) {
  const names = only ?? Object.keys(UNIT_PARTS)
  for (const n of names) {
    if (!UNIT_PARTS[n]) throw new Error(`unknown unit part: ${n} (known: ${Object.keys(UNIT_PARTS).join(', ')})`)
  }
  return combineParts(names.flatMap((n) => UNIT_PARTS[n](root)))
}
