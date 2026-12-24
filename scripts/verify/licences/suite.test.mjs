// The dependency licence check (public issue 224). Every case builds a small
// project of its own (a lockfile plus the pnpm store layout) and hands the suite
// an injected policy; the last case reads this repository. The `allowed` list in
// those fixtures is the shipped one, so the refusals below pin it.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { evaluateSuite } from '../lib/guard.mjs'
import { runLicencesSuite } from './suite.mjs'

const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..')
const SHIPPED = JSON.parse(readFileSync(path.join(import.meta.dirname, 'policy.json'), 'utf8'))
const tmp = mkdtempSync(path.join(tmpdir(), 'licences-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0

const policy = ({ notInstalled = [], exceptions = [] } = {}) => ({ allowed: SHIPPED.allowed, notInstalled, exceptions })
const exception = (fields) => ({ reason: 'fixture', date: '2026-12-24', ...fields })

/**
 * `packages`: { 'name@version': spec }. spec.json is merged into the installed
 * package.json; spec.absent leaves the package out of the store; spec.optional
 * marks its snapshot optional; spec.snapshots replaces the snapshots outright.
 */
function project(packages) {
  n += 1
  const root = path.join(tmp, `p${n}`)
  const lock = { lockfileVersion: '9.0', packages: {}, snapshots: {} }
  mkdirSync(root, { recursive: true })
  for (const [key, spec] of Object.entries(packages)) {
    const at = key.lastIndexOf('@')
    const name = key.slice(0, at)
    const version = key.slice(at + 1)
    lock.packages[key] = { resolution: { integrity: 'sha512-fixture' } }
    Object.assign(lock.snapshots, spec.snapshots ?? { [key]: spec.optional ? { optional: true } : {} })
    if (spec.absent) continue
    const dir = path.join(root, 'node_modules', '.pnpm', `${name.replace('/', '+')}@${version}`, 'node_modules', ...name.split('/'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, ...spec.json }))
  }
  // JSON is YAML.
  writeFileSync(path.join(root, 'pnpm-lock.yaml'), JSON.stringify(lock))
  return root
}

const licensed = (license) => ({ json: { license } })

function judge(packages, rules) {
  const raw = runLicencesSuite({ root: project(packages), policy: policy(rules) })
  return { ...raw, status: evaluateSuite(raw).status }
}

/** Red, and the detail names what was refused. */
function assertRed(result, ...needles) {
  assert.equal(result.status, 'fail', `expected red, got a pass: ${result.detail}`)
  for (const needle of needles) assert.ok(result.detail.includes(needle), `detail does not say "${needle}":\n${result.detail}`)
}

function assertGreen(result) {
  assert.equal(result.status, 'pass', result.detail)
}

test('listed ids and OR / AND expressions pass', () => {
  const expressions = [
    'MIT',
    'MIT-0',
    '0BSD',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'ISC',
    'Apache-2.0',
    'Zlib',
    'Unlicense',
    'CC0-1.0',
    'BlueOak-1.0.0',
    'Python-2.0',
    'MPL-2.0',
    'OFL-1.1',
    'LGPL-2.1-only',
    'LGPL-3.0-or-later',
    'GPL-3.0',
    'GPL-3.0-or-later',
    'AGPL-3.0-only',
    '(MIT OR GPL-2.0-only)',
    '(MIT AND Zlib)',
    '(BSD-2-Clause OR MIT OR Apache-2.0)',
    '((MIT OR SSPL-1.0) AND (BUSL-1.1 OR ISC))',
    'MIT OR SSPL-1.0 AND BUSL-1.1',
    'Apache-2.0 WITH LLVM-exception OR MIT',
  ]
  const result = judge(Object.fromEntries(expressions.map((e, i) => [`ok-${i}@1.0.0`, licensed(e)])))
  assertGreen(result)
  assert.equal(result.collected, expressions.length)
  assert.equal(result.passed, expressions.length)
})

test('every refused kind is red and named', () => {
  const refused = {
    'sspl@1.0.0': licensed('SSPL-1.0'),
    'busl@1.0.0': licensed('BUSL-1.1'),
    'gpl2@1.0.0': licensed('GPL-2.0-only'),
    'gpl2plus@1.0.0': licensed('GPL-2.0+'),
    'noncommercial@1.0.0': licensed('CC-BY-NC-4.0'),
    'silent@1.0.0': { json: {} },
    'blank@1.0.0': licensed('  '),
    'closed@1.0.0': licensed('UNLICENSED'),
    'pointer@1.0.0': licensed('SEE LICENSE IN LICENSE.txt'),
    'withx@1.0.0': licensed('Apache-2.0 WITH LLVM-exception'),
    'both@1.0.0': licensed('MIT AND SSPL-1.0'),
    'precedence@1.0.0': licensed('MIT AND SSPL-1.0 OR BUSL-1.1'),
    'lowercase@1.0.0': licensed('MIT or ISC'),
    'dangling@1.0.0': licensed('MIT OR'),
    'unclosed@1.0.0': licensed('(MIT OR ISC'),
    '@scope/sspl@1.0.0': licensed('SSPL-1.0'),
  }
  const result = judge({ ...refused, 'fine@1.0.0': licensed('MIT') })
  assertRed(result, ...Object.keys(refused), 'SSPL-1.0', 'policy.json')
  assert.equal(result.failed, Object.keys(refused).length)
  assert.equal(result.passed, 1)
  assert.ok(!result.detail.includes('fine@1.0.0'), result.detail)
})

test('the legacy licenses array and the { type } object are read; an array needs every entry', () => {
  assertGreen(
    judge({
      'array@1.0.0': { json: { licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] } },
      'object@1.0.0': { json: { license: { type: 'ISC' } } },
    }),
  )
  assertRed(judge({ 'array@1.0.0': { json: { licenses: [{ type: 'MIT' }, { type: 'SSPL-1.0' }] } } }), 'array@1.0.0', 'SSPL-1.0')
  assertRed(judge({ 'odd@1.0.0': { json: { licenses: [{ url: 'x' }] } } }), 'odd@1.0.0')
  assertRed(judge({ 'odd@1.0.0': { json: { license: 7 } } }), 'odd@1.0.0')
})

test('license and licenses that differ are refused by name', () => {
  const both = (license, licenses) => ({ json: { license, licenses } })
  assertGreen(judge({ 'same@1.0.0': both('MIT', [{ type: 'MIT', url: 'x' }]) }))
  // Two allowed licences that differ are refused too: which one holds is not stated.
  for (const other of ['SSPL-1.0', 'ISC']) {
    assertRed(judge({ 'two@1.0.0': both('MIT', [{ type: other }]) }), `two@1.0.0: license and licenses differ: MIT / ${other}`)
  }
  assertRed(judge({ 'two@1.0.0': both('MIT', [{ url: 'x' }]) }), 'two@1.0.0: license and licenses differ')

  // An exception for one side does not cover the pair; a reviewed one quotes the conflict and names the version.
  const packages = { 'two@1.0.0': both('MIT', [{ type: 'ISC' }]) }
  assertRed(judge(packages, { exceptions: [exception({ name: 'two', declared: 'MIT' })] }), 'license and licenses differ')
  const declared = 'license and licenses differ: MIT / ISC'
  assertRed(judge(packages, { exceptions: [exception({ name: 'two', declared })] }), '"version"')
  assertGreen(judge(packages, { exceptions: [exception({ name: 'two', declared, version: '1.0.0' })] }))
})

test('an absent package counts only when every lockfile snapshot of it is optional', () => {
  const rules = { notInstalled: [{ name: '@plat/*', licence: 'MIT', versions: ['1.0.0'] }] }
  assertGreen(judge({ '@plat/a@1.0.0': { absent: true, optional: true }, 'here@1.0.0': licensed('MIT') }, rules))
  assertRed(judge({ '@plat/a@1.0.0': { absent: true }, 'here@1.0.0': licensed('MIT') }, rules), '@plat/a@1.0.0', 'pnpm install')
  const peers = { '@plat/a@1.0.0(x@1.0.0)': { optional: true }, '@plat/a@1.0.0(x@2.0.0)': {} }
  assertRed(judge({ '@plat/a@1.0.0': { absent: true, snapshots: peers }, 'here@1.0.0': licensed('MIT') }, rules), '@plat/a@1.0.0', 'pnpm install')
})

test('an absent package with no record is red, and a record of null is not the same as no record', () => {
  const absent = { absent: true, optional: true }
  const packages = { 'native-linux@1.0.0': absent, 'here@1.0.0': licensed('MIT') }
  assertRed(judge(packages), 'native-linux@1.0.0', 'no record')

  const recorded = { notInstalled: [{ name: 'native-*', licence: null, versions: ['1.0.0'] }] }
  const bare = judge(packages, recorded)
  assertRed(bare, 'native-linux@1.0.0', 'none stated')
  assert.ok(!bare.detail.includes('no record'), bare.detail)

  assertGreen(judge(packages, { ...recorded, exceptions: [exception({ name: 'native-*', declared: null, version: '1.0.0' })] }))

  // An exception for null does not stand in for the missing record.
  assertRed(judge(packages, { exceptions: [exception({ name: 'native-*', declared: null, version: '1.0.0' })] }), 'no record')
})

test('a recorded licence is judged like a declared one', () => {
  const rules = { notInstalled: [{ name: 'native-*', licence: 'SSPL-1.0', versions: ['1.0.0'] }] }
  assertRed(judge({ 'native-linux@1.0.0': { absent: true, optional: true }, 'here@1.0.0': licensed('MIT') }, rules), 'native-linux@1.0.0', 'SSPL-1.0')
})

test('a record that disagrees with the installed package is red', () => {
  const rules = { notInstalled: [{ name: 'native-*', licence: 'MIT' }] }
  assertRed(judge({ 'native-win@1.0.0': licensed('ISC') }, rules), 'native-win@1.0.0', 'ISC', 'MIT')
})

const notHere = { absent: true, optional: true }
const family = (versions, licence = 'MIT') => ({ name: '@plat/*', licence, ...(versions && { versions }) })

test('a record with nothing installed to compare with must list the version', () => {
  const at = (version) => ({ [`@plat/a@${version}`]: notHere, 'here@1.0.0': licensed('MIT') })
  assertRed(judge(at('1.0.0'), { notInstalled: [family()] }), '@plat/a@1.0.0', '"versions"', 'pnpm view @plat/a@1.0.0 license')
  assertGreen(judge(at('1.0.0'), { notInstalled: [family(['1.0.0'])] }))
  assertRed(judge(at('1.0.1'), { notInstalled: [family(['1.0.0'])] }), '@plat/a@1.0.1', 'reviewed for version 1.0.0', 'pnpm view @plat/a@1.0.1 license')
})

test('a family member installed at the same version is compared in place of a version list', () => {
  const rules = { notInstalled: [family()] }
  assertGreen(judge({ '@plat/a@1.0.0': notHere, '@plat/here@1.0.0': licensed('MIT') }, rules))
  assertRed(judge({ '@plat/a@2.0.0': notHere, '@plat/here@1.0.0': licensed('MIT') }, rules), '@plat/a@2.0.0', '"versions"')
})

test('a version list holds for an installed package too, so every machine answers alike', () => {
  const rules = { notInstalled: [family(['1.0.0'])] }
  assertRed(judge({ '@plat/a@1.0.0': notHere, '@plat/here@1.0.1': licensed('MIT') }, rules), '@plat/here@1.0.1', 'reviewed for version 1.0.0')
})

test('a listed version that no lockfile package has is red', () => {
  const packages = { '@plat/a@1.0.0': notHere, 'here@1.0.0': licensed('MIT') }
  assertRed(judge(packages, { notInstalled: [family(['1.0.0', '0.9.0'])] }), '@plat/*', '0.9.0', 'remove it')
})

test('records of one family for different versions may state different licences', () => {
  const packages = { '@plat/a@1.0.0': notHere, '@plat/a@2.0.0': notHere, 'here@1.0.0': licensed('MIT') }
  assertGreen(judge(packages, { notInstalled: [family(['1.0.0']), family(['2.0.0'], 'ISC')] }))
  // A first record without a list still matches every version, the new one too.
  assertRed(judge(packages, { notInstalled: [family(), family(['2.0.0'], 'ISC')] }), '@plat/a@2.0.0: two notInstalled entries')
})

test('two entries with different values for one package are an error, whatever their order', () => {
  const absent = { 'native-linux@1.0.0': { absent: true, optional: true }, 'here@1.0.0': licensed('MIT') }
  const records = [
    { name: 'native-*', licence: 'MIT' },
    { name: 'native-linux', licence: 'ISC' },
  ]
  for (const notInstalled of [records, records.toReversed()]) assertRed(judge(absent, { notInstalled }), 'native-linux@1.0.0', 'two')

  const silent = { 'silent@1.0.0': { json: {} } }
  const exceptions = [exception({ name: 'silent', declared: null, version: '1.0.0' }), exception({ name: 'sil*', declared: 'MIT' })]
  for (const list of [exceptions, exceptions.toReversed()]) assertRed(judge(silent, { exceptions: list }), 'silent@1.0.0', 'two')
})

test('an exception holds for the exact declared string only', () => {
  const exceptions = [exception({ name: '@wasm/*', declared: '(Apache-2.0 WITH LLVM-exception)' })]
  assertGreen(judge({ '@wasm/a@1.0.0': licensed('(Apache-2.0 WITH LLVM-exception)'), '@wasm/a@2.0.0': licensed('(Apache-2.0 WITH LLVM-exception)') }, { exceptions }))
  assertRed(judge({ '@wasm/a@1.0.0': licensed('SSPL-1.0') }, { exceptions }), '@wasm/a@1.0.0', 'SSPL-1.0')
  assertRed(judge({ '@wasm/a@1.0.0': { json: {} } }, { exceptions }), '@wasm/a@1.0.0', 'none stated')
})

test('an entry that lacks a reason, a date or a value is red', () => {
  const packages = { 'x@1.0.0': licensed('SSPL-1.0') }
  const full = exception({ name: 'x', declared: 'SSPL-1.0' })
  assertGreen(judge(packages, { exceptions: [full] }))
  for (const broken of [{ reason: undefined }, { reason: ' ' }, { date: undefined }, { date: 'yesterday' }, { declared: undefined }, { name: 'x*y' }]) {
    const exceptions = [JSON.parse(JSON.stringify({ ...full, ...broken }))]
    assertRed(judge(packages, { exceptions }), 'policy.json')
  }
  assertRed(judge({ 'y@1.0.0': licensed('MIT') }, { notInstalled: [{ name: 'y' }] }), 'policy.json')
  for (const versions of ['1.0.0', [], [''], [1]]) {
    assertRed(judge({ 'y@1.0.0': licensed('MIT') }, { notInstalled: [{ name: 'y', licence: 'MIT', versions }] }), 'policy.json', 'versions')
  }
})

test('an exception for "none stated" must name an exact version', () => {
  const exceptions = [exception({ name: 'silent', declared: null })]
  assertRed(judge({ 'silent@1.0.0': { json: {} } }, { exceptions }), 'silent', 'version')
})

test('an exception for "none stated" goes red when the version moves', () => {
  const exceptions = [exception({ name: 'silent', declared: null, version: '1.0.0' })]
  assertGreen(judge({ 'silent@1.0.0': { json: {} } }, { exceptions }))
  assertRed(judge({ 'silent@1.0.1': { json: {} } }, { exceptions }), 'silent@1.0.1', 'read the licence of the new version and update the entry')
})

test('an exception for text that is no SPDX expression must name an exact version', () => {
  for (const declared of ['SEE LICENSE IN LICENSE', 'Apache 2.0', 'UNLICENSED']) {
    const bare = { exceptions: [exception({ name: 'x', declared })] }
    assertRed(judge({ 'x@1.0.0': licensed(declared) }, bare), 'policy.json', '"version"')

    const pinned = { exceptions: [exception({ name: 'x', declared, version: '1.0.0' })] }
    assertGreen(judge({ 'x@1.0.0': licensed(declared) }, pinned))
    assertRed(judge({ 'x@1.0.1': licensed(declared) }, pinned), 'x@1.0.1', 'read the licence of the new version and update the entry')
  }
})

test('a package from a git, tarball or file source is refused with a sentence of its own', () => {
  // An install does not help with these, so the line must not ask for one.
  const keys = ['g@https://example.invalid/g.tgz', 'f@file:f.tgz', 'h@git+ssh://git@example.invalid/h.git#abc']
  for (const optional of [false, true]) {
    const result = judge({ ...Object.fromEntries(keys.map((k) => [k, { absent: true, optional }])), 'here@1.0.0': licensed('MIT') })
    assertRed(result, ...keys.map((k) => `${k}: comes from a git, tarball or file source`))
    assert.equal(result.failed, keys.length)
    assert.ok(!result.detail.includes('pnpm install'), result.detail)
  }
})

test('an entry that matches no lockfile package is red', () => {
  const packages = { 'here@1.0.0': licensed('MIT') }
  assertRed(judge(packages, { notInstalled: [{ name: 'gone-*', licence: 'MIT' }] }), 'notInstalled entry "gone-*" matches no lockfile package')
  assertRed(judge(packages, { exceptions: [exception({ name: 'gone', declared: 'SSPL-1.0' })] }), 'exceptions entry "gone" matches no lockfile package')
  assertRed(judge(packages, { exceptions: [exception({ name: 'here', declared: null, version: '0.9.0' })] }), 'here', '0.9.0')
})

test('after a version moved, no line says that the entry matches nothing', () => {
  const packages = { '@plat/a@1.0.1': { absent: true, optional: true }, 'silent@2.0.0': { json: {} } }
  const result = judge(packages, {
    notInstalled: [{ name: '@plat/*', licence: 'MIT', versions: ['1.0.0'] }],
    exceptions: [exception({ name: 'silent', declared: null, version: '1.0.0' })],
  })
  assertRed(
    result,
    'notInstalled entry "@plat/*" lists version 1.0.0, which the lockfile does not have: replace or remove it',
    'exceptions entry "silent" is for version 1.0.0, which the lockfile does not have: update or remove it',
  )
  assert.ok(!result.detail.includes('matches no lockfile package'), result.detail)
})

test('an empty lockfile collects nothing and the gate fails it', () => {
  const result = judge({})
  assert.equal(result.collected, 0)
  assert.equal(evaluateSuite(result).reason, 'collected 0 tests')
})

test('a project with no installed package is red, even when every package is optional and recorded', () => {
  const rules = { notInstalled: [{ name: 'native-*', licence: 'MIT', versions: ['1.0.0'] }] }
  assertRed(judge({ 'native-linux@1.0.0': { absent: true, optional: true } }, rules), 'pnpm install')
})

test('an unreadable lockfile, package.json, policy or yaml is never a pass', () => {
  const good = project({ 'here@1.0.0': licensed('MIT') })
  const bad = (opts) => {
    const raw = runLicencesSuite({ root: good, policy: policy(), ...opts })
    assert.equal(raw.unparseable, true, raw.detail)
    assert.equal(evaluateSuite(raw).status, 'fail')
    return raw.detail
  }
  assert.match(bad({ root: path.join(tmp, 'nowhere') }), /pnpm-lock\.yaml/)
  assert.match(bad({ policy: undefined, policyPath: path.join(tmp, 'no-policy.json') }), /no-policy\.json/)
  assert.match(bad({ policy: { allowed: [] } }), /policy\.json/)
  assert.match(
    bad({
      loadYaml: () => {
        throw new Error('Cannot find module yaml')
      },
    }),
    /yaml/,
  )

  const old = project({ 'here@1.0.0': licensed('MIT') })
  writeFileSync(path.join(old, 'pnpm-lock.yaml'), JSON.stringify({ lockfileVersion: '99.0', packages: {} }))
  assert.match(bad({ root: old }), /lockfileVersion/)

  const torn = project({ 'here@1.0.0': licensed('MIT') })
  writeFileSync(path.join(torn, 'node_modules', '.pnpm', 'here@1.0.0', 'node_modules', 'here', 'package.json'), '{')
  assert.match(bad({ root: torn }), /package\.json/)
})

test('this repository passes with the shipped policy', () => {
  const raw = runLicencesSuite({ root: REPO_ROOT })
  assert.equal(evaluateSuite(raw).status, 'pass', raw.detail)
  assert.ok(raw.collected > 500, `collected ${raw.collected}`)
})

// The test above sees this machine only. docs/DEVELOPMENT.md names macOS, Linux
// and Windows, and a native package need not be built for every one of them.
test('a record without versions has a package to compare with on every supported platform', () => {
  const lock = createRequire(import.meta.url)('yaml').parse(readFileSync(path.join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8'))
  const takes = (list, value) => !list || (!list.includes(`!${value}`) && (list.every((v) => v.startsWith('!')) || list.includes(value)))
  const platforms = ['darwin', 'win32', 'linux-glibc', 'linux-musl'].flatMap((system) => {
    const [os, libc] = system.split('-')
    return ['x64', 'arm64'].map((cpu) => ({ os, cpu, libc }))
  })
  const missing = []
  for (const record of SHIPPED.notInstalled.filter((r) => !r.versions)) {
    const prefix = record.name.replace(/\*$/, '')
    const members = Object.entries(lock.packages)
      .map(([key, meta]) => ({ name: key.slice(0, key.lastIndexOf('@')), version: key.slice(key.lastIndexOf('@') + 1), ...meta }))
      .filter((p) => (record.name.endsWith('*') ? p.name.startsWith(prefix) : p.name === prefix))
    for (const version of new Set(members.map((p) => p.version))) {
      for (const { os, cpu, libc } of platforms) {
        if (!members.some((p) => p.version === version && takes(p.os, os) && takes(p.cpu, cpu) && (!libc || takes(p.libc, libc)))) {
          missing.push(`${record.name}@${version} on ${os}-${cpu}${libc ? `-${libc}` : ''}`)
        }
      }
    }
  }
  assert.deepEqual(missing, [], 'these records need "versions"')
})
