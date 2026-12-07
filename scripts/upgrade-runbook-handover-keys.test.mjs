// node --test guard: a module database server that state.env.tmpl declares but an installed host's state.env
// lacks (the template is applied to new installs only) must have an once-per-host step in the upgrade runbook.
// Top-level test() declarations only (scripts/verify/suites/unit.mjs cross-checks the declared count).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n')
const runbook = read('docs/ops/runbook/upgrade.md')
const stateTemplate = read('infra/host/templates/env/state.env.tmpl')

/** The runbook text between the start of step 2 and the start of step 3. */
function stepTwo() {
  const from = runbook.indexOf('\n2. **Refresh the host programs')
  const to = runbook.indexOf('\n3. **', from)
  assert.ok(from > 0 && to > from, 'upgrade.md has a step 2 and a step 3')
  return runbook.slice(from, to)
}

test('the state.env template declares both handover server keys', () => {
  assert.match(stateTemplate, /^HANDOVER_PG_USER=/m)
  assert.match(stateTemplate, /^HANDOVER_PG_PASSWORD=/m)
})

test('upgrade.md step 2 appends both handover keys without a re-render and runs gremion-tenant init', () => {
  const step = stepTwo()
  assert.ok(step.includes('HANDOVER_PG_USER'), 'step 2 names HANDOVER_PG_USER')
  assert.ok(step.includes('HANDOVER_PG_PASSWORD'), 'step 2 names HANDOVER_PG_PASSWORD')
  assert.match(step, />> \/opt\/gremion\/etc\/env\/state\.env/, 'the keys are appended to state.env, not re-rendered')
  assert.ok(step.indexOf('HANDOVER_PG_PASSWORD') < step.indexOf('Then validate:'), 'the keys come before the env validation that fails on them')
  assert.match(step.slice(step.indexOf('HANDOVER_PG_PASSWORD=%s')), /gremion-tenant init/, 'the block ends with gremion-tenant init')
})

test('upgrade.md header version equals its newest changelog entry', () => {
  const header = /^- Version: (\S+)$/m.exec(runbook)
  const newest = /^## Changelog\n\n- (\d+\.\d+\.\d+) /m.exec(runbook)
  assert.ok(header && newest)
  assert.equal(header[1], newest[1])
})
