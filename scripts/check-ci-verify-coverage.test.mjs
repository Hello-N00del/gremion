#!/usr/bin/env node
// node --test suite for scripts/check-ci-verify-coverage.mjs.
//
// Same idiom as scripts/check-ci-docker-filter.test.mjs: the guard is shown
// passing on the REAL .github/workflows/ci.yml and then FAILING on a copy of it
// with one violation planted, one planted violation per test. A guard that was
// never seen failing is not a guard, and a plant that edits nothing proves
// nothing, so every plant asserts that its replacement applied.
//
// Every test is its own `test(` declaration: scripts/verify/suites/unit.mjs
// cross-checks node's collected count against the declared one, and a `test(`
// inside a loop reads as "declares 1, collected N" and is judged unparseable.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { checkCiText, loadRegistry, MIN_VERIFY_INVOCATIONS, parseWorkflow, recordUploaders, verifyInvocations, yamlUnavailableReason } from './check-ci-verify-coverage.mjs'
import { INTEGRATION_PARTS } from './verify/suites/integration.mjs'
import { UNIT_PARTS } from './verify/suites/unit.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const GUARD = join(ROOT, 'scripts', 'check-ci-verify-coverage.mjs')
const CI = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
const REGISTRY = await loadRegistry()

/** ci.yml with `from` replaced by `to`, asserting the plant applied exactly once. */
function plant(from, to, ci = CI) {
  const n = ci.split(from).length - 1
  assert.equal(n, 1, `the plant target must occur exactly once in ci.yml, found ${n}: ${from.slice(0, 80)}`)
  return ci.replace(from, to)
}

const problemsOf = (ci) => checkCiText(ci, REGISTRY).problems
const joined = (ci) => problemsOf(ci).join('\n')

// Strings the plants edit; asserted to exist by plant() itself.
const STRICT_RUN = 'run: node scripts/verify/check-record.mjs "$SHA"\n'
const ALLOW_IF = "        if: ${{ github.event_name == 'pull_request' && needs.verify-census.result == 'skipped' }}\n"

test('the real ci.yml passes: every required suite is run by exactly one leg', () => {
  assert.equal(yamlUnavailableReason(), undefined, 'this suite needs the yaml package (pnpm install)')
  const r = checkCiText(CI, REGISTRY)
  assert.deepEqual(r.problems, [])
  assert.ok(r.invocations >= MIN_VERIFY_INVOCATIONS, `only ${r.invocations} verify invocations`)
})

test('the registry the guard checks against is read from the code, not copied', () => {
  assert.deepEqual(REGISTRY.unitParts, Object.keys(UNIT_PARTS))
  assert.deepEqual(REGISTRY.integrationParts, Object.keys(INTEGRATION_PARTS))
  assert.ok(REGISTRY.requiredSuites.includes('unit') && REGISTRY.requiredSuites.includes('integration') && REGISTRY.requiredSuites.includes('census'))
})

test('composite suites are covered by the real part keys: every unit:<part> and integration:<part> is named in ci.yml', () => {
  const names = new Set(verifyInvocations(parseWorkflow(CI)).flatMap((i) => i.names))
  for (const p of Object.keys(UNIT_PARTS)) assert.ok(names.has(`unit:${p}`), `ci.yml names no unit:${p}`)
  for (const p of Object.keys(INTEGRATION_PARTS)) assert.ok(names.has(`integration:${p}`), `ci.yml names no integration:${p}`)
})

test('a unit part that no leg runs is reported by name', () => {
  const p = joined(plant(',unit:kernel-api', ''))
  assert.match(p, /required suite "unit" is not covered: no leg runs unit:kernel-api/)
})

test('an integration part that no leg runs is reported by name', () => {
  const p = joined(plant(',integration:events-live', ''))
  assert.match(p, /required suite "integration" is not covered: no leg runs integration:events-live/)
})

test('a plain required suite that no leg runs is reported', () => {
  const p = joined(plant('run: node scripts/verify/verify.mjs --only census', 'run: node scripts/verify/verify.mjs --only render-guards'))
  assert.match(p, /required suite "census" is run by no leg/)
})

test('a suite run by two legs is reported, naming both', () => {
  const p = joined(plant('--only integration:vitest,integration:fresh-init', '--only integration:vitest,integration:fresh-init,isolation'))
  assert.match(p, /"isolation" is run 2 times \(verify-unit-packages, verify-integration-db\)/)
})

// The live Keycloak step-up deny proof is its own integration part, run by exactly one leg.
test('the keycloak step-up part is run by exactly one leg, and that leg is the database integration one', () => {
  const where = verifyInvocations(parseWorkflow(CI)).filter((i) => i.names.includes('integration:keycloak-stepup')).map((i) => i.jobId)
  assert.deepEqual(where, ['verify-integration-db'])
})

test('the keycloak step-up part dropped from its leg is reported by name', () => {
  const p = joined(plant(',integration:keycloak-stepup', ''))
  assert.match(p, /required suite "integration" is not covered: no leg runs integration:keycloak-stepup/)
})

test('the keycloak step-up part listed in a second leg is reported, naming both', () => {
  const p = joined(plant('--only integration:nats,integration:nats-auth,integration:events-live', '--only integration:nats,integration:nats-auth,integration:events-live,integration:keycloak-stepup'))
  assert.match(p, /"integration:keycloak-stepup" is run 2 times \(verify-integration-db, verify-integration-brokers\)/)
})

// The governance database suite (packages/tenant-store test:t084) is its own integration part, run by exactly one leg.
test('the governance database part is run by exactly one leg, and that leg is the database integration one', () => {
  const where = verifyInvocations(parseWorkflow(CI)).filter((i) => i.names.includes('integration:governance-db')).map((i) => i.jobId)
  assert.deepEqual(where, ['verify-integration-db'])
})

test('the governance database part dropped from its leg is reported by name', () => {
  const p = joined(plant(',integration:governance-db', ''))
  assert.match(p, /required suite "integration" is not covered: no leg runs integration:governance-db/)
})

test('the governance database part listed in a second leg is reported, naming both', () => {
  const p = joined(plant('--only integration:nats,integration:nats-auth,integration:events-live', '--only integration:nats,integration:nats-auth,integration:events-live,integration:governance-db'))
  assert.match(p, /"integration:governance-db" is run 2 times \(verify-integration-db, verify-integration-brokers\)/)
})

// The kernel API authorisation database suites (services/kernel-api test:authz-int) are their own integration part, run by exactly one leg.
test('the kernel authorisation database part is run by exactly one leg, and that leg is the database integration one', () => {
  const where = verifyInvocations(parseWorkflow(CI)).filter((i) => i.names.includes('integration:kernel-authz-db')).map((i) => i.jobId)
  assert.deepEqual(where, ['verify-integration-db'])
})

test('the kernel authorisation database part dropped from its leg is reported by name', () => {
  const p = joined(plant(',integration:kernel-authz-db', ''))
  assert.match(p, /required suite "integration" is not covered: no leg runs integration:kernel-authz-db/)
})

test('the kernel authorisation database part listed in a second leg is reported, naming both', () => {
  const p = joined(plant('--only integration:nats,integration:nats-auth,integration:events-live', '--only integration:nats,integration:nats-auth,integration:events-live,integration:kernel-authz-db'))
  assert.match(p, /"integration:kernel-authz-db" is run 2 times \(verify-integration-db, verify-integration-brokers\)/)
})

test('the provisioning database part is run by exactly one leg, and that leg is the database integration one', () => {
  const where = verifyInvocations(parseWorkflow(CI)).filter((i) => i.names.includes('integration:provisioning-db')).map((i) => i.jobId)
  assert.deepEqual(where, ['verify-integration-db'])
})

test('the provisioning database part dropped from its leg is reported by name', () => {
  const p = joined(plant(',integration:provisioning-db', ''))
  assert.match(p, /required suite "integration" is not covered: no leg runs integration:provisioning-db/)
})

test('the provisioning database part listed in a second leg is reported, naming both', () => {
  const p = joined(plant('--only integration:nats,integration:nats-auth,integration:events-live', '--only integration:nats,integration:nats-auth,integration:events-live,integration:provisioning-db'))
  assert.match(p, /"integration:provisioning-db" is run 2 times \(verify-integration-db, verify-integration-brokers\)/)
})

test('a name that is no suite and no part is reported (a typo would be "dropped from the registry" only at run time)', () => {
  const p = joined(plant('--only unit:ui,unit:module-lane', '--only unit:ui,unit:module-laen'))
  assert.match(p, /names "unit:module-laen"/)
  assert.match(p, /required suite "unit" is not covered: no leg runs unit:module-lane/)
})

test('the whole unit suite plus one of its parts is reported as ambiguous', () => {
  const p = joined(plant('--only unit:modules,unit:node', '--only unit,unit:modules,unit:node'))
  assert.match(p, /"unit" is run whole AND as part\(s\)/)
})

test('a leg that uploads a record but is missing from the gate needs is reported', () => {
  const p = joined(plant('      - verify-integration-brokers\n', ''))
  assert.match(p, /verify-integration-brokers uploads a record-\* artifact but verify-gate does not need it/)
})

test('a leg that runs verify but uploads no record is reported', () => {
  const p = joined(plant('name: record-verify-census', 'name: census-output'))
  assert.match(p, /verify-census runs verify but uploads no record-\* artifact/)
})

test('--allow-missing in a step whose if is not pull-request-only is reported', () => {
  const p = joined(plant(ALLOW_IF, ''))
  assert.match(p, /--allow-missing appears in a step whose `if` does not require github\.event_name == 'pull_request'/)
})

test('--allow-missing added to the strict step is reported', () => {
  const p = joined(plant(STRICT_RUN, 'run: node scripts/verify/check-record.mjs "$SHA" --allow-missing census\n'))
  assert.match(p, /--allow-missing appears in a step whose `if` does not require github\.event_name == 'pull_request'/)
})

test('any other flag on check-record.mjs is reported', () => {
  const p = joined(plant(STRICT_RUN, 'run: node scripts/verify/check-record.mjs "$SHA" --ignore-failures\n'))
  assert.match(p, /check-record\.mjs is called with --ignore-failures/)
})

test('losing the strict check-record call altogether is reported', () => {
  const p = joined(plant(STRICT_RUN, 'run: echo skipped "$SHA"\n'))
  assert.match(p, /no step calls `check-record\.mjs <sha>` without a flag/)
})

test('a strict call that only runs on pull requests is reported', () => {
  const p = joined(
    plant("        if: ${{ github.event_name != 'pull_request' || needs.verify-census.result == 'success' }}\n", "        if: ${{ github.event_name == 'pull_request' }}\n"),
  )
  assert.match(p, /the strict check-record\.mjs call has an `if` that does not run it on pushes and manual runs/)
})

test('continue-on-error on a job is reported', () => {
  const p = joined(plant('    name: "Verify: render and ops suites"\n', '    name: "Verify: render and ops suites"\n    continue-on-error: true\n'))
  assert.match(p, /verify-render-ops sets continue-on-error/)
})

test('continue-on-error on a step is reported', () => {
  const p = joined(plant('      - name: Combine the legs\' records\n', "      - name: Combine the legs' records\n        continue-on-error: true\n"))
  assert.match(p, /Combine the legs' records\) sets continue-on-error/)
})

test('`|| true` on a leg\'s verify call is reported (a red suite would read as green)', () => {
  const p = joined(plant('run: node scripts/verify/verify.mjs --only census', 'run: node scripts/verify/verify.mjs --only census || true'))
  assert.match(p, /verify-census step \d+ \(.*\): `node scripts\/verify\/verify\.mjs --only census \|\| true` swallows a failing exit status/)
})

test('`|| :` in the gate is reported', () => {
  // A block scalar: a plain `... || :` at end of line is not valid YAML (the colon reads as a mapping).
  const combine = 'run: node scripts/verify/combine-records.mjs --in-dir "$RUNNER_TEMP/verify-records" --sha "$SHA"'
  const p = joined(plant(combine, `run: |
          ${combine.slice(5)} || :`))
  assert.match(p, /verify-gate step \d+ \(Combine the legs' records\): `.*\|\| :` swallows a failing exit status/)
})

test('`set +e` in the gate is reported', () => {
  const p = joined(plant('          set -euo pipefail\n          # Vacuity floor', '          set +e\n          # Vacuity floor'))
  assert.match(p, /verify-gate step \d+ \(Every verify leg must have succeeded\): `set \+e` swallows a failing exit status/)
})

// ── `set +e` in every spelling that turns errexit off ───────────────────────
const GATE_SET = '          set -euo pipefail\n          # Vacuity floor'
const gateSet = (spelling) => plant(GATE_SET, `          ${spelling}\n          # Vacuity floor`)

test('`set +ex` in the gate is reported (errexit off, xtrace on)', () => {
  assert.match(joined(gateSet('set +ex')), /Every verify leg must have succeeded\): `set \+ex` swallows a failing exit status/)
})

test('`set +eu` in the gate is reported', () => {
  assert.match(joined(gateSet('set +eu')), /`set \+eu` swallows a failing exit status/)
})

test('`set +euo pipefail` in the gate is reported', () => {
  assert.match(joined(gateSet('set +euo pipefail')), /`set \+euo pipefail` swallows a failing exit status/)
})

test('`set +o errexit` in the gate is reported', () => {
  assert.match(joined(gateSet('set +o errexit')), /`set \+o errexit` swallows a failing exit status/)
})

test('`set +x` and `set +u` do not turn errexit off and are not reported', () => {
  assert.deepEqual(problemsOf(gateSet('set +x')), [])
  assert.deepEqual(problemsOf(gateSet('set +u')), [])
})

// ── a `shell:` that drops -e (GitHub's `bash {0}` is the documented fail-fast opt-out) ──
const COMBINE_NAME = "      - name: Combine the legs' records\n"
const CENSUS_JOB_NAME = '    name: "Verify: render and ops suites"\n'
const stepShell = (shell) => plant(COMBINE_NAME, `${COMBINE_NAME}        shell: ${shell}\n`)

test('a step-level `shell: bash {0}` in the gate is reported', () => {
  assert.match(joined(stepShell('bash {0}')), /Combine the legs' records\): `shell: bash \{0\}` drops -e/)
})

test('a step-level `shell: pwsh` in the gate is reported', () => {
  assert.match(joined(stepShell('pwsh')), /`shell: pwsh` drops -e/)
})

test('a step-level `shell: python` in a leg is reported', () => {
  const p = joined(plant('        run: node scripts/verify/verify.mjs --only census', '        shell: python\n        run: node scripts/verify/verify.mjs --only census'))
  assert.match(p, /verify-census step \d+ \(Run verify\): `shell: python` drops -e/)
})

test('a job-level `defaults.run.shell: bash {0}` on a record-producing leg is reported', () => {
  const p = joined(plant(CENSUS_JOB_NAME, `${CENSUS_JOB_NAME}    defaults:\n      run:\n        shell: bash {0}\n`))
  assert.match(p, /verify-render-ops sets defaults\.run\.shell: bash \{0\}, which drops -e/)
})

test('a job-level `defaults.run.shell` on the gate is reported', () => {
  const p = joined(plant('    name: Verify gate\n', '    name: Verify gate\n    defaults:\n      run:\n        shell: bash {0}\n'))
  assert.match(p, /verify-gate sets defaults\.run\.shell: bash \{0\}, which drops -e/)
})

test('a workflow-level `defaults.run.shell: bash {0}` is reported', () => {
  const p = joined(plant('\njobs:\n', '\ndefaults:\n  run:\n    shell: bash {0}\n\njobs:\n'))
  assert.match(p, /the workflow sets defaults\.run\.shell: bash \{0\}, which drops -e/)
})

test('a template that passes -e and then turns it off again (`bash -e +e {0}`) is reported', () => {
  assert.match(joined(stepShell('bash -e +e {0}')), /Combine the legs' records\): `shell: bash -e \+e \{0\}` drops -e/)
})

test('a template that turns errexit off by option cluster or by name (+ex, +o errexit) is reported', () => {
  assert.match(joined(stepShell('bash -e +ex {0}')), /`shell: bash -e \+ex \{0\}` drops -e/)
  assert.match(joined(stepShell('bash -eo pipefail +o errexit {0}')), /`shell: bash -eo pipefail \+o errexit \{0\}` drops -e/)
})

test('a `shell:` that keeps -e (bash, sh, or a template passing -e) is not reported', () => {
  assert.deepEqual(problemsOf(stepShell('bash')), [])
  assert.deepEqual(problemsOf(stepShell('sh')), [])
  assert.deepEqual(problemsOf(stepShell('bash --noprofile --norc -eo pipefail {0}')), [])
  assert.deepEqual(problemsOf(stepShell('bash -e {0}')), [])
})

// ── a verdict command followed by `||`, in a condition, or negated ──────────
const COMBINE_RUN = 'run: node scripts/verify/combine-records.mjs --in-dir "$RUNNER_TEMP/verify-records" --sha "$SHA"'
const COMBINE_CMD = COMBINE_RUN.slice('run: '.length)
const combineBlock = (...lines) => plant(COMBINE_RUN, `run: |\n${lines.map((l) => `          ${l}`).join('\n')}`)

test('a leg\'s verify call followed by `|| echo` is reported', () => {
  const p = joined(plant('run: node scripts/verify/verify.mjs --only census', 'run: node scripts/verify/verify.mjs --only census || echo "census failed"'))
  assert.match(p, /verify-census step \d+ \(.*\): `node scripts\/verify\/verify\.mjs --only census \|\| echo "census failed"` swallows a failing exit status/)
})

test('a verify call followed by `&& echo ok || echo bad` is reported', () => {
  const p = joined(plant('run: node scripts/verify/verify.mjs --only census', 'run: node scripts/verify/verify.mjs --only census && echo ok || echo bad'))
  assert.match(p, /swallows a failing exit status/)
})

test('a verify call piped through tee and then `||` is reported', () => {
  const p = joined(plant('run: node scripts/verify/verify.mjs --only census', 'run: node scripts/verify/verify.mjs --only census | tee census.log || echo bad'))
  assert.match(p, /swallows a failing exit status/)
})

test('the gate\'s combine call followed by `|| exit 0` is reported', () => {
  assert.match(joined(combineBlock(`${COMBINE_CMD} || exit 0`)), /combine-records\.mjs .* \|\| exit 0` swallows a failing exit status/)
})

test('a `||` on a backslash-continued verify call is reported (the line is judged whole)', () => {
  const p = joined(combineBlock(`${COMBINE_CMD} \\`, '  || echo failed'))
  assert.match(p, /swallows a failing exit status/)
})

test('the strict check-record call followed by `|| echo` is reported', () => {
  const p = joined(plant(STRICT_RUN, 'run: node scripts/verify/check-record.mjs "$SHA" || echo "not green"\n'))
  assert.match(p, /check-record\.mjs "\$SHA" \|\| echo "not green"` swallows a failing exit status/)
})

test('`|| true` inside backticks is reported', () => {
  assert.match(joined(combineBlock('x=`git rev-parse HEAD || true`', COMBINE_CMD)), /x=`git rev-parse HEAD \|\| true`` swallows a failing exit status/)
})

test('`|| true` inside `$( )` is reported', () => {
  assert.match(joined(combineBlock('x=$(git rev-parse HEAD || true)', COMBINE_CMD)), /x=\$\(git rev-parse HEAD \|\| true\)` swallows a failing exit status/)
})

test('a verdict call inside `$( )` followed by `|| true` is reported', () => {
  assert.match(joined(combineBlock(`x=$(${COMBINE_CMD} || true)`)), /swallows a failing exit status/)
})

test('`if ! <combine-records>; then` is reported', () => {
  const p = joined(combineBlock(`if ! ${COMBINE_CMD}; then`, '  exit 0', 'fi'))
  assert.match(p, /`if ! node scripts\/verify\/combine-records\.mjs .*; then` tests a verdict command in a condition/)
})

test('`if <verify>; then` is reported', () => {
  const p = joined(plant('run: node scripts/verify/verify.mjs --only census', 'run: |\n          if node scripts/verify/verify.mjs --only census; then echo ok; fi'))
  assert.match(p, /tests a verdict command in a condition/)
})

test('a bare negated `! <check-record>` is reported', () => {
  const p = joined(plant(STRICT_RUN, 'run: |\n          ! node scripts/verify/check-record.mjs "$SHA"\n'))
  assert.match(p, /`! node scripts\/verify\/check-record\.mjs "\$SHA"` tests a verdict command in a condition/)
})

test('an `if [ ... ]` test that merely precedes a verdict call on its own line is not reported', () => {
  assert.deepEqual(problemsOf(combineBlock('if [ -z "$SHA" ]; then exit 1; fi', COMBINE_CMD)), [])
})

// ── the gate step that checks every leg's result is always() ──
const LEGS_NAME = '      - name: Every verify leg must have succeeded\n'
const LEGS_IF = `${LEGS_NAME}        if: \${{ always() }}\n`
const legsIf = (cond) => plant(LEGS_IF, cond === undefined ? LEGS_NAME : `${LEGS_NAME}        if: ${cond}\n`)

test('an `if` narrowed onto the every-leg-succeeded step is reported (a skipped step checks nothing)', () => {
  const p = joined(legsIf("${{ github.event_name != 'pull_request' }}"))
  assert.match(p, /Every verify leg must have succeeded\) has `if: github\.event_name != 'pull_request'`; the step that checks every leg's result must have `if: always\(\)`/)
})

test('`if: false` on the every-leg-succeeded step is reported', () => {
  assert.match(joined(legsIf('false')), /has `if: false`; the step that checks every leg's result/)
})

// In a cancelled (fail-fast) run these are skipped, and so is everything after them: a green gate.
test('an every-leg-succeeded step with no `if`, success() or !cancelled() is reported', () => {
  for (const cond of [undefined, '${{ success() }}', '${{ !cancelled() }}']) {
    assert.match(joined(legsIf(cond)), /the step that checks every leg's result must have `if: always\(\)`/, String(cond))
  }
})

test('a renamed every-leg-succeeded step keeps its `if` pinned (it is found by toJSON(needs), not by name)', () => {
  const renamed = plant(LEGS_IF, "      - name: Look at the legs\n        if: ${{ false }}\n")
  assert.match(joined(renamed), /Look at the legs\) has `if: false`/)
})

test('a gate with no step reading toJSON(needs) is reported', () => {
  const p = joined(plant('NEEDS_JSON: ${{ toJSON(needs) }}', "NEEDS_JSON: '{}'"))
  assert.match(p, /verify-gate has no step that reads toJSON\(needs\)/)
})

test('an every-leg-succeeded step with always() is accepted', () => {
  assert.deepEqual(problemsOf(CI), [])
  assert.deepEqual(problemsOf(legsIf('always()')), [])
})

test('a docker diagnostic or cleanup with `|| true` is tolerated, but not when it carries the verify call', () => {
  assert.deepEqual(problemsOf(CI), [])
  const p = joined(plant('run: docker rm -f nats-js || true', 'run: docker rm -f nats-js; node scripts/verify/verify.mjs --only census || true'))
  assert.match(p, /swallows a failing exit status/)
})

const GATE_IF = '    if: ${{ always() }}\n    timeout-minutes: 15\n'

test('a verify-gate job `if` narrowed beyond always() is reported (a skipped required check reads as passing)', () => {
  const p = joined(plant(GATE_IF, "    if: ${{ always() && needs.verify-static.result == 'success' }}\n    timeout-minutes: 15\n"))
  assert.match(p, /verify-gate has `if: always\(\) && needs\.verify-static\.result == 'success'`; it must be `always\(\)`/)
})

test('a verify-gate job with no `if` is reported (a failed leg would skip it)', () => {
  const p = joined(plant(GATE_IF, '    timeout-minutes: 15\n'))
  assert.match(p, /verify-gate has `if: \(none\)`/)
})

// A failed leg cancels a pull-request run; !cancelled() would then skip the gate.
test('a verify-gate job with `if: !cancelled()` is reported (the fail-fast cancel would skip it)', () => {
  const p = joined(plant(GATE_IF, '    if: ${{ !cancelled() }}\n    timeout-minutes: 15\n'))
  assert.match(p, /verify-gate has `if: !cancelled\(\)`; it must be `always\(\)`/)
})

// ── fail fast: a code-free job per leg cancels a same-repo pull-request run, never a push ──
const FF_IF = "    if: ${{ failure() && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository }}\n"
const asArray = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v])
const FF_STATIC = '  fail-fast-verify-static:\n'
// Plant into the fail-fast-verify-static job only: its block up to the next job.
const plantFailFast = (from, to) => {
  const start = CI.indexOf(FF_STATIC)
  const end = CI.indexOf('\n  fail-fast-', start + 1)
  assert.ok(start !== -1 && end !== -1, 'fail-fast-verify-static not found')
  const block = CI.slice(start, end)
  assert.equal(block.split(from).length, 2, `plant target not unique in the fail-fast job: ${from.slice(0, 80)}`)
  return CI.slice(0, start) + block.replace(from, to) + CI.slice(end)
}

test('every verify leg has exactly one fail-fast job, and no leg holds a write token', () => {
  const doc = parseWorkflow(CI)
  const legs = [...recordUploaders(doc)]
  assert.ok(legs.length >= 11, `only ${legs.length} verify legs found`)
  for (const leg of legs) {
    const ff = Object.entries(doc.jobs).filter(([, j]) => asArray(j.needs).includes(leg) && /gh run cancel/.test(JSON.stringify(j.steps)))
    assert.equal(ff.length, 1, `${leg} has ${ff.length} fail-fast job(s)`)
    assert.equal(doc.jobs[leg].permissions, undefined, `${leg} sets its own permissions`)
  }
  assert.deepEqual(problemsOf(CI), [])
})

test('a fail-fast `if` that is not the pinned same-repo pull-request one is reported', () => {
  for (const cond of [
    "    if: ${{ failure() || github.event_name == 'pull_request' }}\n", // cancels a failing push run
    "    if: ${{ failure() && github.event_name == 'pull_request' }}\n", // a fork's read-only token: a second, misleading red
    "    if: ${{ always() && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository }}\n", // cancels a passing run
    '', // no `if` at all
  ]) {
    assert.match(joined(plantFailFast(FF_IF, cond)), /fail-fast-verify-static: cancels the run with `if: .*`; it must be exactly/, JSON.stringify(cond))
  }
})

test('a fail-fast job that also runs repository code, or holds more than actions: write, is reported', () => {
  const withCheckout = plantFailFast('    steps:\n', '    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1\n')
  assert.match(joined(withCheckout), /fail-fast-verify-static: cancels the run; it must be one step with no `uses:`/)
  const widened = plantFailFast('    permissions:\n      actions: write\n', '    permissions:\n      actions: write\n      contents: write\n')
  assert.match(joined(widened), /fail-fast-verify-static: cancels the run; its permissions must be exactly `actions: write`/)
})

test('a leg without its fail-fast job, or a leg that cancels or holds a write token itself, is reported', () => {
  const start = CI.indexOf(FF_STATIC)
  const end = CI.indexOf('\n  fail-fast-', start + 1) + 1
  assert.match(joined(CI.slice(0, start) + CI.slice(end)), /verify-static has 0 fail-fast job\(s\); it needs exactly one/)
  const legWrites = plant('    name: "Verify: static suites"\n', '    name: "Verify: static suites"\n    permissions:\n      contents: read\n      actions: write\n')
  assert.match(joined(legWrites), /verify-static runs repository code with a write token \(actions\)/)
  const legCancels = plant('        run: node scripts/verify/verify.mjs --only census\n', '        run: |\n          node scripts/verify/verify.mjs --only census\n          gh api -X POST "repos/$REPO/actions/runs/$RUN_ID/cancel"\n')
  assert.match(joined(legCancels), /verify-census: cancels the run, but it is a verify leg or the gate/)
})

// The legs do not wait for Lint, so the gate must, and a red Lint must cancel the legs on a pull request.
test('a gate that does not need lint is reported (the legs no longer wait for it)', () => {
  const p = joined(plant('    needs:\n      - lint\n      - verify-static\n', '    needs:\n      - verify-static\n'))
  assert.match(p, /verify-gate does not need lint/)
})

test('a renamed lint job fails closed instead of switching the lint rules off', () => {
  const renamed = CI.split('\n  lint:\n').join('\n  guards:\n').split('needs: lint\n').join('needs: guards\n').split('      - lint\n').join('      - guards\n')
  assert.notEqual(renamed, CI)
  assert.match(joined(renamed), /there is no `lint` job -- the gate-needs-lint and fail-fast-lint checks cannot run/)
})

test('lint without its fail-fast job is reported', () => {
  const start = CI.indexOf('  fail-fast-lint:\n')
  const end = CI.indexOf('\n  fail-fast-', start + 1) + 1
  assert.ok(start !== -1 && end > start, 'fail-fast-lint not found')
  assert.match(joined(CI.slice(0, start) + CI.slice(end)), /lint has 0 fail-fast job\(s\); it needs exactly one/)
})

test('a gate without its cancelled-run step is reported (every other step skips in a cancelled run)', () => {
  const p = joined(plant('        if: ${{ cancelled() }}\n', '        if: ${{ false }}\n'))
  assert.match(p, /verify-gate has no step with `if: cancelled\(\)` that exits 1/)
})

test('a weakening clause ANDed onto the strict check-record step\'s `if` is reported', () => {
  const p = joined(
    plant(
      "        if: ${{ github.event_name != 'pull_request' || needs.verify-census.result == 'success' }}\n",
      "        if: ${{ (github.event_name != 'pull_request' || needs.verify-census.result == 'success') && github.actor != 'renovate[bot]' }}\n",
    ),
  )
  assert.match(p, /the strict check-record\.mjs call has `if: .*renovate\[bot\]'`; it must be exactly/)
})

test('a weakening clause ORed into the strict check-record step\'s `if` is reported', () => {
  const p = joined(
    plant(
      "        if: ${{ github.event_name != 'pull_request' || needs.verify-census.result == 'success' }}\n",
      "        if: ${{ github.event_name != 'pull_request' || needs.verify-census.result == 'success' || github.event_name == 'workflow_call' && false }}\n",
    ),
  )
  assert.match(p, /the strict check-record\.mjs call has `if: .*workflow_call.*`; it must be exactly/)
})

test('a missing verify-gate job is reported', () => {
  const p = joined(plant('  verify-gate:\n', '  verify-gate-renamed:\n'))
  assert.match(p, /there is no verify-gate job/)
})

test('the vacuity floor: a workflow with too few verify invocations fails even with nothing else wrong', () => {
  const tiny = 'jobs:\n  verify-gate:\n    needs: []\n    steps:\n      - run: node scripts/verify/check-record.mjs "$SHA"\n'
  const p = joined(tiny)
  assert.match(p, new RegExp(`found 0 verify invocation\\(s\\), fewer than the floor of ${MIN_VERIFY_INVOCATIONS}`))
})

test('a workflow that does not parse is a reported failure, not a crash or a pass', () => {
  const p = joined('jobs: [unclosed\n')
  assert.match(p, /ci\.yml does not parse/)
})

test('the CLI exits 0 on the real ci.yml and prints what it checked', () => {
  const r = spawnSync(process.execPath, [GUARD], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\[ci-verify-coverage\] OK -- \d+ verify invocation\(s\)/)
})

test('the CLI exits 1 on a planted violation and names it on stderr', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-verify-coverage-'))
  try {
    const file = join(dir, 'ci.yml')
    writeFileSync(file, plant('run: node scripts/verify/verify.mjs --only census', 'run: node scripts/verify/verify.mjs --only render-guards'))
    const r = spawnSync(process.execPath, [GUARD, '--ci', file], { cwd: ROOT, encoding: 'utf8' })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /required suite "census" is run by no leg/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the CLI rejects an unknown argument', () => {
  const r = spawnSync(process.execPath, [GUARD, '--nope'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /unknown argument: --nope/)
})

/** ci.yml with the FIRST `from` replaced: for lines that repeat across the install steps. */
function plantFirst(from, to, ci = CI) {
  assert.ok(ci.includes(from), `the plant target must occur in ci.yml: ${from.slice(0, 80)}`)
  return ci.replace(from, to)
}

const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1\n'
const INTEGRATION_HEAD = 'name: Integration Tests\n    runs-on: ubuntu-latest\n    needs: lint\n    timeout-minutes: 30\n\n    steps:\n      - uses: '

test('a checkout that keeps its credentials is reported, naming the job', () => {
  const p = joined(plant(`${INTEGRATION_HEAD}${CHECKOUT}        with:\n          persist-credentials: false\n`, `${INTEGRATION_HEAD}${CHECKOUT}`))
  assert.match(p, /integration-test step 1: actions\/checkout does not set persist-credentials: false/)
})

test('a GitHub release download without retries is reported, naming the job', () => {
  const p = joined(plantFirst('curl --retry 5 --retry-all-errors -fsSLo', 'curl -fsSLo'))
  assert.match(p, /lint step \d+ \(Install shellcheck\): a GitHub release download has no retry/)
})

test('--retry without --retry-all-errors is reported: curl alone does not retry every 5xx', () => {
  const p = joined(plantFirst('curl --retry 5 --retry-all-errors -fsSLo', 'curl --retry 5 -fsSLo'))
  assert.match(p, /lint step \d+ \(Install shellcheck\): a GitHub release download has no retry/)
})

test('an unpinned yamllint install is reported', () => {
  const p = joined(plantFirst('pip install yamllint==1.38.0', 'pip install yamllint'))
  assert.match(p, /lint step \d+ \(Install yamllint\): pip package yamllint is not pinned/)
})

test('an unpinned bats install is reported', () => {
  const p = joined(plantFirst('npm install -g bats@1.13.0', 'npm install -g bats'))
  assert.match(p, /global npm package bats is not pinned/)
})

test('two pinned versions of one tool are reported', () => {
  const p = joined(plantFirst('pip install yamllint==1.38.0', 'pip install yamllint==1.37.0'))
  assert.match(p, /yamllint is installed at 2 versions/)
})

test('a repeated make fresh-init-proof is reported', () => {
  const start = '      - name: Start Keycloak\n'
  const p = joined(plant(start, `      - name: Proof again\n        run: make fresh-init-proof\n\n${start}`))
  assert.match(p, /runs make fresh-init-proof, which verify-integration-db already runs/)
})

test('a job without timeout-minutes is reported, naming the job', () => {
  const p = joined(plant('name: Docker inputs changed\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n', 'name: Docker inputs changed\n    runs-on: ubuntu-latest\n'))
  assert.match(p, /changes has no timeout-minutes/)
})

test('a scan that finds no release download fails closed rather than passing', () => {
  const p = joined(CI.replaceAll('/releases/download/', '/releases/fetch/'))
  assert.match(p, /no GitHub release download found/)
})

test('a scan that finds no pinned yamllint or bats fails closed rather than passing', () => {
  const p = joined(CI.replaceAll('pip install yamllint==1.38.0', 'true').replaceAll('npm install -g bats@1.13.0', 'true'))
  assert.match(p, /no pinned install of yamllint found/)
  assert.match(p, /no pinned install of bats found/)
})

// The image builds reach the verdict: run 42785784926 had a failed build and a green gate.
const DOCKER_BUILD_RUN = 'run: docker build -f ${{ matrix.dockerfile }} -t gremion-ci/${{ matrix.name }}:ci ${{ matrix.context }}'
const DOCKER_SKIP = '[ "$job" = "docker-build" ] && [ "$result" = "skipped" ] && [ "$EVENT_NAME" = "pull_request" ]'

test('a gate that does not wait for the image builds is reported', () => {
  assert.match(joined(plant('      - docker-build\n', '')), /verify-gate does not need docker-build/)
})

test('a renamed docker-build job fails closed rather than passing', () => {
  assert.match(joined(plant('  docker-build:\n', '  image-build:\n')), /there is no `docker-build` job/)
})

test('a docker-build step that swallows a failed build is reported', () => {
  const p = joined(plant(DOCKER_BUILD_RUN, `${DOCKER_BUILD_RUN} || true`))
  assert.match(p, /docker-build step \d+ \(.*\): `docker build .* \|\| true` swallows a failing exit status/)
})

test('a skipped image build accepted on a push is reported', () => {
  const p = joined(plant(DOCKER_SKIP, '[ "$job" = "docker-build" ] && [ "$result" = "skipped" ]'))
  assert.match(p, /accepts a skipped job; only verify-census and docker-build may be skipped/)
})

test('a skip accepted for any other job is reported', () => {
  const p = joined(plant(DOCKER_SKIP, DOCKER_SKIP.replace('docker-build', 'verify-static')))
  assert.match(p, /accepts a skipped job; only verify-census and docker-build may be skipped/)
})

test('a skip accepted under another spelling is still weighed', () => {
  const p = joined(plant(DOCKER_SKIP, '[ "$result" == skipped ]'))
  assert.match(p, /accepts a skipped job/)
})

// A pull-request skip is legitimate only when the `changes` filter ran and found no input.
// A cancelled or timed-out `changes` has no outputs, and docker-build and the census then
// skip exactly as if nothing had changed: the gate must not read that as "no input changed".
const CHANGES_OK = '[ "$changes_result" = "success" ]'
const DOCKER_UNCHANGED = '[ "$docker_changed" = "false" ]'
const CENSUS_UNCHANGED = '[ "$census_changed" = "false" ]'
const DOCKER_SKIP_LINE = `${DOCKER_SKIP} && ${CHANGES_OK} && ${DOCKER_UNCHANGED}`

test('a gate that does not wait for the changes filter is reported', () => {
  assert.match(joined(plant('      - changes\n', '')), /verify-gate does not need changes/)
})

test('a renamed changes job fails closed rather than passing', () => {
  assert.match(joined(plant('  changes:\n', '  diff-filter:\n')), /there is no `changes` job/)
})

test('an image-build skip accepted without checking that the changes filter succeeded is reported', () => {
  const p = joined(plant(DOCKER_SKIP_LINE, `${DOCKER_SKIP} && ${DOCKER_UNCHANGED}`))
  assert.match(p, /accepts a skipped docker-build without `"\$changes_result" = "success"`/)
})

test('an image-build skip accepted without checking the docker output is reported', () => {
  const p = joined(plant(DOCKER_SKIP_LINE, `${DOCKER_SKIP} && ${CHANGES_OK}`))
  assert.match(p, /accepts a skipped docker-build without `"\$docker_changed" = "false"`/)
})

test('an image-build skip that checks the census output instead of the docker output is reported', () => {
  const p = joined(plant(DOCKER_SKIP_LINE, `${DOCKER_SKIP} && ${CHANGES_OK} && ${CENSUS_UNCHANGED}`))
  assert.match(p, /accepts a skipped docker-build without `"\$docker_changed" = "false"`/)
})

test('a census skip accepted without checking the census output is reported', () => {
  const p = joined(plant(`&& ${CHANGES_OK} && ${CENSUS_UNCHANGED}`, `&& ${CHANGES_OK}`))
  assert.match(p, /accepts a skipped verify-census without `"\$census_changed" = "false"`/)
})

test('a docker_changed read from the census output is reported', () => {
  const p = joined(plant("docker_changed=$(jq -r '.changes.outputs.docker", "docker_changed=$(jq -r '.changes.outputs.census"))
  assert.match(p, /does not set docker_changed from the changes job's docker output/)
})

test('a changes_result that is not read from the changes job is reported', () => {
  const p = joined(plant("changes_result=$(jq -r '.changes.result'", "changes_result=$(jq -r '.lint.result'"))
  assert.match(p, /does not set changes_result from the changes job's result/)
})

// The runner-policy idiom (scripts/ci-local/yaml-unavailable.test.mjs): a child node whose
// resolver refuses `yaml`, which is exactly what a missing node_modules/yaml looks like.
test('with the yaml package unimportable the CLI fails closed, naming the cause', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-verify-coverage-yaml-'))
  try {
    const hook = join(dir, 'block-yaml.mjs')
    writeFileSync(
      hook,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'yaml' || specifier.startsWith('yaml/')) {
      const err = new Error("Cannot find package 'yaml' imported from " + context.parentURL + ' (blocked by the test hook)')
      err.code = 'ERR_MODULE_NOT_FOUND'
      throw err
    }
    return nextResolve(specifier, context)
  },
})
`,
    )
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, GUARD], { cwd: ROOT, encoding: 'utf8', env })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /the 'yaml' package could not be imported/)
    assert.doesNotMatch(r.stdout, /OK --/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── the bats legs: the CD pipeline file has a leg of its own, and the shard legs keep their old length ──
test('the bats shard legs keep a 75 minute limit and the CD pipeline leg, which holds the slow file alone, has 150', () => {
  const { jobs } = parseWorkflow(CI)
  assert.equal(jobs['verify-unit-bats-1']['timeout-minutes'], 75)
  assert.equal(jobs['verify-unit-bats-2']['timeout-minutes'], 75)
  assert.equal(jobs['verify-unit-bats-cd-pipeline']['timeout-minutes'], 150)
})

test('the CD pipeline bats leg is awaited by the verify gate', () => {
  const needs = parseWorkflow(CI).jobs['verify-gate'].needs
  assert.ok(needs.includes('verify-unit-bats-cd-pipeline'), 'verify-gate does not need verify-unit-bats-cd-pipeline')
  const p = joined(plant('      - verify-unit-bats-cd-pipeline\n', ''))
  assert.match(p, /verify-unit-bats-cd-pipeline uploads a record-\* artifact but verify-gate does not need it/)
})

test('a CI that stops running the CD pipeline bats part is reported by name', () => {
  const p = joined(plant('verify.mjs --only unit:bats-cd-pipeline\n', 'verify.mjs --only unit:bats-2-of-2\n'))
  assert.match(p, /required suite "unit" is not covered: no leg runs unit:bats-cd-pipeline/)
})
