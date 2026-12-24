#!/usr/bin/env node
// node --test suite for the governance password mount rule of the pooled-stack guard.
//
//   node --test scripts/check-pooled-stack-governance-mount.test.mjs
//
// The contract, exported by check-pooled-stack.mjs and called by runAll:
//
//   governanceMountViolations(render, label = 'render') -> string[]
//
// Each entry starts with the label and the service name and speaks of the
// "governance credential directory"; runAll passes the project id as the label.
// tenant-create mounts that directory, and a
// render where it does not is itself a violation. One other service may mount
// it: governance-service, at /run/secrets/governance, from the same source,
// read-only. Every case below is a synthetic render one mutation away from that
// allowed one.

import { test } from 'node:test'
import assert from 'node:assert/strict'

// A namespace import: a missing export fails the tests that use it, and the
// runAll tests still run and report what the guard does.
import * as guard from './check-pooled-stack.mjs'

const GOV_PARENT = '/opt/gremion/etc/secrets'
const GOV_SOURCE = `${GOV_PARENT}/governance`
const GOV_TARGET = '/run/secrets/governance'

/** A bind mount as `docker compose config` renders it: a read-write one has no read_only key. */
const bind = (source, target, extra = {}) => ({ type: 'bind', source, target, ...extra })
const tenantCreateMount = () => bind(GOV_SOURCE, GOV_TARGET)
const allowedMount = () => bind(GOV_SOURCE, GOV_TARGET, { read_only: true })

/** An app render holding tenant-create and, per entry of `others`, a service with those mounts. */
function appRender(others = { 'governance-service': [allowedMount()] }) {
  const services = { 'tenant-create': { volumes: [tenantCreateMount()] } }
  for (const [name, volumes] of Object.entries(others)) services[name] = { volumes }
  return { services }
}

const violations = (others) => guard.governanceMountViolations(appRender(others), 'app-blue').join('\n')

test('governance-service may mount the governance directory read-only, beside the read-write mount of tenant-create', () => {
  assert.deepEqual(guard.governanceMountViolations(appRender(), 'app-blue'), [])
})

test('governance-service mounting the directory read-write is reported', () => {
  assert.match(violations({ 'governance-service': [tenantCreateMount()] }), /app-blue[:/] ?governance-service\b.*governance credential directory/)
  assert.match(
    violations({ 'governance-service': [bind(GOV_SOURCE, GOV_TARGET, { read_only: false })] }),
    /app-blue[:/] ?governance-service\b.*governance credential directory/,
  )
})

test('governance-service mounting the directory at another target is reported', () => {
  assert.match(
    violations({ 'governance-service': [bind(GOV_SOURCE, '/run/secrets/other', { read_only: true })] }),
    /app-blue[:/] ?governance-service\b.*governance credential directory/,
  )
})

test('governance-service mounting a parent of the directory at the governance target is reported', () => {
  assert.match(
    violations({ 'governance-service': [bind(GOV_PARENT, GOV_TARGET, { read_only: true })] }),
    /app-blue[:/] ?governance-service\b.*governance credential directory/,
  )
})

test('governance-service mounting the filesystem root, a parent of the directory, is reported', () => {
  assert.match(
    violations({ 'governance-service': [allowedMount(), bind('/', '/host', { read_only: true })] }),
    /app-blue[:/] ?governance-service\b.*governance credential directory/,
  )
})

test('the allowed mount does not excuse a second, read-write mount on governance-service', () => {
  assert.match(
    violations({ 'governance-service': [allowedMount(), bind(GOV_SOURCE, '/run/secrets/other')] }),
    /app-blue[:/] ?governance-service\b.*governance credential directory/,
  )
})

test('a service named governance is reported for the same read-only mount', () => {
  assert.match(violations({ governance: [allowedMount()] }), /app-blue[:/] ?governance(?![-\w]).*governance credential directory/)
})

test('any other app service is reported for the same read-only mount', () => {
  assert.match(violations({ 'gremion-ui': [allowedMount()] }), /app-blue[:/] ?gremion-ui(?![-\w]).*governance credential directory/)
})

test('a render where tenant-create mounts no governance directory is reported, not passed with nothing to compare', () => {
  const render = appRender()
  render.services['tenant-create'].volumes = []
  assert.notDeepEqual(guard.governanceMountViolations(render, 'app-blue'), [])
})

test('the tenants-mount rule still names governance-service when its tenants mount is the directory or a parent of it', () => {
  for (const source of [GOV_SOURCE, GOV_PARENT]) {
    const render = appRender({ 'governance-service': [bind(source, '/run/secrets/tenants', { read_only: true })] })
    assert.deepEqual(guard.tenantMountsExposeGovernance(render, GOV_SOURCE), ['governance-service'], source)
  }
})

// ── through runAll ─────────────────────────────────────────────────────────

/** runAll over synthetic renders: both colours get `app`, the other projects are empty. */
const runOver = (app) => guard.runAll({ render: (p) => (p.colour ? app : { services: {} }) })
/** The other rules have their own say on these minimal renders; keep the mount findings only. */
const mountProblems = (problems) => problems.filter((p) => p.includes('credential directory'))

test('runAll accepts the read-only mount of governance-service in both colours', () => {
  const { problems, counts } = runOver(appRender())
  assert.equal(counts['app-blue'], 2)
  assert.equal(counts['app-green'], 2)
  assert.deepEqual(mountProblems(problems), [])
})

test('runAll reports a read-write mount of governance-service in both colours', () => {
  const found = mountProblems(runOver(appRender({ 'governance-service': [tenantCreateMount()] })).problems).join('\n')
  assert.match(found, /app-blue[:/] ?governance-service\b/)
  assert.match(found, /app-green[:/] ?governance-service\b/)
})

test('runAll reports exactly what governanceMountViolations reports, for the allowed render and each refused one', () => {
  const cases = {
    allowed: { 'governance-service': [allowedMount()] },
    'read-write': { 'governance-service': [tenantCreateMount()] },
    'other target': { 'governance-service': [bind(GOV_SOURCE, '/run/secrets/other', { read_only: true })] },
    'parent directory': { 'governance-service': [bind(GOV_PARENT, GOV_TARGET, { read_only: true })] },
    'second mount': { 'governance-service': [allowedMount(), bind(GOV_SOURCE, '/run/secrets/other')] },
    'named governance': { governance: [allowedMount()] },
    'another service': { 'gremion-ui': [allowedMount()] },
  }
  assert.equal(Object.keys(cases).length, 7)
  for (const [label, others] of Object.entries(cases)) {
    const render = appRender(others)
    const fromRunAll = mountProblems(runOver(render).problems).filter((p) => p.startsWith('app-blue'))
    assert.deepEqual(fromRunAll, guard.governanceMountViolations(render, 'app-blue'), label)
  }
})
