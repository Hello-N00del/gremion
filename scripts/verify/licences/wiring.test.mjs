// The licence check must actually run: both halves are pinned here, the
// required-suites.txt line and the SUITE_REGISTRY entry, as for census and
// boundary-lint.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadRequiredSuites, SUITE_REGISTRY } from '../verify.mjs'

test('required-suites.txt names licences', () => {
  assert.ok(loadRequiredSuites().includes('licences'), 'required-suites.txt dropped "licences"')
})

test('SUITE_REGISTRY.licences runs runLicencesSuite, synchronously', () => {
  const runner = SUITE_REGISTRY.licences
  assert.equal(typeof runner, 'function', 'SUITE_REGISTRY has no runner for "licences"')
  assert.notEqual(runner.constructor.name, 'AsyncFunction', 'runAll() does not await its runners')
  assert.match(String(runner), /runLicencesSuite/)
})
