#!/usr/bin/env node
// node --test suite for the outside-address guard (scripts/check-outside-addresses.mjs).
//
// The checker is proven on synthetic files first (a planted address must be reported), then
// run over the tracked tree against scripts/outside-addresses.json.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CATEGORIES, SCOPES, checkFiles, checkTree, findAddresses, selectFiles, trackedFiles,
} from './check-outside-addresses.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'scripts', 'check-outside-addresses.mjs')

/** @param {string} text @param {string} [file] */
const hostsIn = (text, file = 'a.ts') => findAddresses(text, file).map((a) => a.host)

/** A register with one entry of each kind the cases below need. */
const register = (hosts) => ({ hosts })
const call = (host, files) => ({ host, category: 'server-call', reason: 'the server asks it', files })
const link = (host) => ({ host, category: 'click-link', reason: 'a person may open it' })

test('every address form is found: http, https, ws, wss, stun, turn, turns and protocol-relative', () => {
  const text = [
    "const a = 'http://one.vendor.dev/x'",
    "const b = 'https://two.vendor.dev:8443/x'",
    "const c = 'ws://three.vendor.dev'",
    "const d = 'wss://four.vendor.dev/socket'",
    'stun_servers: [stun:five.vendor.dev:3478]',
    'const e = "turn:six.vendor.dev:3478?transport=udp"',
    'const f = `turns:seven.vendor.dev:5349`',
    "const g = '//eight.vendor.dev/lib.js'",
    'body { background: url(//nine.vendor.dev/a.png) }',
    "const h = 'https://someone:secret@ten.vendor.dev/x'",
  ].join('\n')
  assert.deepEqual(hostsIn(text), [
    'one.vendor.dev', 'two.vendor.dev', 'three.vendor.dev', 'four.vendor.dev', 'five.vendor.dev',
    'six.vendor.dev', 'seven.vendor.dev', 'eight.vendor.dev', 'nine.vendor.dev', 'ten.vendor.dev',
  ])
  assert.equal(findAddresses(text, 'a.ts')[1].line, 2)
})

test('reserved names, service names inside the stack and local address literals need no entry', () => {
  const text = [
    "'https://council.example/x'", "'https://api.gov.example/x'", "'https://leaf.invalid'", "'http://app.localhost:3000'",
    "'https://host.test'", "'https://example.com/a'", "'https://sub.example.org'", "'http://host.docker.internal:80'",
    "'http://nextcloud:80'", "'http://localhost:8080'", "'http://127.0.0.1:3000/'",
    "'http://[::1]:8080'", "'http://[2001:db8::1]/x'", "'tcp://docker-socket-proxy:2375'",
  ].join('\n')
  assert.deepEqual(hostsIn(text), [])
})

test('a host that is filled in at run time is not an address; a full host name before a placeholder is', () => {
  const dynamic = [
    '"https://${PLATFORM_DOMAIN}/auth"', '"https://cloud.${DOMAIN}/x"', '`https://${host}:${port}`', '"wss://@ACME_CA_HOST@"',
    "'http://' + host", '"https://<customer host>/x"', '"https://%s/x"', '"stun:${LIVEKIT_TURN_DOMAIN}:3478"', '"https://.../x"',
  ].join('\n')
  assert.deepEqual(hostsIn(dynamic), [])
  assert.deepEqual(hostsIn('`https://api.vendor.dev${path}`'), ['api.vendor.dev'])
  assert.deepEqual(hostsIn('"https://api.vendor.dev:${PORT}/x"'), ['api.vendor.dev'])
})

test('a whole-line comment loads nothing; code with a comment behind it is still read', () => {
  assert.deepEqual(hostsIn('// see https://docs.vendor.dev\n * and https://two.vendor.dev\n<!-- https://three.vendor.dev -->', 'a.svelte'), [])
  assert.deepEqual(hostsIn('  # see https://docs.vendor.dev', 'docker-compose.yml'), [])
  assert.deepEqual(hostsIn('x = 1 // see https://docs.vendor.dev'), ['docs.vendor.dev'])
  assert.deepEqual(hostsIn('* { background: url(https://img.vendor.dev/a.png) }', 'a.css'), ['img.vendor.dev'])
  assert.deepEqual(hostsIn('#main { background: url(https://img.vendor.dev/a.png) }', 'a.css'), ['img.vendor.dev'])
})

test('a planted new host is reported with its file and line', () => {
  const problems = checkFiles([{ file: 'gremion-ui/src/a.ts', text: "\nfetch('https://tracker.vendor.dev/p')" }], register([]))
  assert.equal(problems.length, 1)
  assert.match(problems[0], /gremion-ui\/src\/a\.ts:2: tracker\.vendor\.dev/)
  assert.match(problems[0], /outside-addresses\.json/)
})

test('a host that is loaded or called is bound to its files: a new file is reported', () => {
  const files = [
    { file: 'a.ts', text: "fetch('https://api.vendor.dev')" },
    { file: 'b.ts', text: "fetch('https://api.vendor.dev')" },
  ]
  assert.deepEqual(checkFiles([files[0]], register([call('api.vendor.dev', ['a.ts'])])), [])
  const problems = checkFiles(files, register([call('api.vendor.dev', ['a.ts'])]))
  assert.equal(problems.length, 1)
  assert.match(problems[0], /b\.ts:1: api\.vendor\.dev/)
})

test('a click link or an identifier may appear in any file', () => {
  const files = [{ file: 'a.ts', text: "href: 'https://help.vendor.dev'" }, { file: 'b.ts', text: "href: 'https://help.vendor.dev'" }]
  assert.deepEqual(checkFiles(files, register([link('help.vendor.dev')])), [])
})

test('an entry with a path covers only that path: the free link to one project does not free its whole host', () => {
  const entries = [{ ...link('code.vendor.dev'), path: '/us/project' }, call('code.vendor.dev', ['build.sh'])]
  const files = [
    { file: 'a.ts', text: "href: 'https://code.vendor.dev/us/project/wiki' // and https://code.vendor.dev/us/project.git" },
    { file: 'build.sh', text: 'curl https://code.vendor.dev/them/tool' },
  ]
  assert.deepEqual(checkFiles(files, register(entries)), [])
  const problems = checkFiles([...files, { file: 'b.ts', text: "fetch('https://code.vendor.dev/us/project-two/x')" }], register(entries))
  assert.equal(problems.length, 1)
  assert.match(problems[0], /b\.ts:1: code\.vendor\.dev/)
  assert.match(checkFiles(files, register([...entries, entries[0]])).join('\n'), /twice/)
  // the path ends where a shell default does, so the longer entry of a checkout address is the one that covers it
  const clone = [{ file: 'deploy', text: 'URL="${URL:-https://code.vendor.dev/us/project.git}"' }]
  assert.deepEqual(checkFiles(clone, register([{ ...call('code.vendor.dev', ['deploy']), path: '/us/project.git' }])), [])
})

test('a stale entry is reported: a host that is gone, and a listed file that no longer holds it', () => {
  const files = [{ file: 'a.ts', text: "fetch('https://api.vendor.dev')" }]
  const gone = checkFiles(files, register([call('api.vendor.dev', ['a.ts']), link('old.vendor.dev')]))
  assert.equal(gone.length, 1)
  assert.match(gone[0], /old\.vendor\.dev.*no file/)
  const moved = checkFiles(files, register([call('api.vendor.dev', ['a.ts', 'z.ts'])]))
  assert.equal(moved.length, 1)
  assert.match(moved[0], /z\.ts/)
})

test('the register itself is checked: category, reason, files and duplicates', () => {
  const files = [{ file: 'a.ts', text: "'https://api.vendor.dev'" }]
  const bad = (entry) => checkFiles(files, register([entry])).join('\n')
  assert.match(bad({ host: 'api.vendor.dev', category: 'whatever', reason: 'x', files: ['a.ts'] }), /category/)
  assert.match(bad({ host: 'api.vendor.dev', category: 'server-call', reason: '', files: ['a.ts'] }), /reason/)
  assert.match(bad({ host: 'api.vendor.dev', category: 'server-call', reason: 'x' }), /files/)
  assert.match(bad({ host: 'api.vendor.dev', category: 'click-link', reason: 'x', files: ['a.ts'] }), /files/)
  assert.match(checkFiles(files, register([link('api.vendor.dev'), link('api.vendor.dev')])).join('\n'), /twice/)
  assert.deepEqual(Object.keys(CATEGORIES).sort(), [
    'build-fetch', 'certificate-authority', 'click-link', 'identifier-only', 'off-unless-configured', 'operator-tool', 'server-call',
  ])
})

test('every scope selects at least one tracked file, so an empty scope cannot pass', () => {
  const all = trackedFiles(ROOT)
  const empty = SCOPES.filter((scope) => selectFiles(all.filter((f) => scope.test(f))).length === 0)
  assert.deepEqual(empty.map(String), [])
})

test('tests, fixtures, documents and the sign-in theme are left out; product files are in', () => {
  const out = [
    'gremion-ui/src/lib/a.test.ts', 'gremion-ui/src/lib/test/b.ts', 'modules/x/app/lib/a.spec.ts', 'infra/host/test/a.bats',
    'gremion-ui/src/lib/server/governance/testing/a.ts', 'infra/host/README.md', 'docker/keycloak/themes/g/login/a.css',
    'docker/x/fixtures/a.json', 'gremion-ui/static/a.png', 'docs/a.yml', 'scripts/a.mjs', 'gremion-ui/src/schema/a.xsd',
  ]
  const inn = [
    'gremion-ui/src/lib/a.ts', 'gremion-ui/static/icon.svg', 'gremion-ui/svelte.config.js', 'gremion-public/src/app.html',
    'apps/control-panel/src/a.ts', 'modules/x/app/lib/a.svelte', 'modules/x/src/a.ts', 'packages/p/src/a.ts',
    'services/s/src/a.ts', 'docker/traefik/traefik.yml', 'compose/observability/docker-compose.yml', 'docker-compose.prod.yml',
    'infra/host/bin/gremion-render', 'infra/hardening/sshd.conf', 'modules/x/synapse/homeserver.yaml',
    'verticals/v/vertical.json', 'ops/scripts/a.mjs', 'k8s/base/a.yaml',
  ]
  assert.deepEqual(selectFiles([...out, ...inn]), inn)
})

test('code beside comments on one line is read', () => {
  assert.deepEqual(hostsIn("/* a */ fetch('https://one.vendor.dev/x') /* b */"), ['one.vendor.dev'])
  assert.deepEqual(hostsIn('<!-- a --> <img src="https://two.vendor.dev/x"> <!-- b -->', 'a.svelte'), ['two.vendor.dev'])
  assert.deepEqual(hostsIn("*/ @import 'https://three.vendor.dev/x.css';", 'a.css'), ['three.vendor.dev'])
  assert.deepEqual(hostsIn(" * the end */ fetch('https://four.vendor.dev') /* b */"), ['four.vendor.dev'])
  // a comment that closes only where the line ends, or not on this line, is still not read
  for (const line of ['/* https://c.vendor.dev */', ' * https://c.vendor.dev */', '/*/ https://c.vendor.dev', '// https://c.vendor.dev']) {
    assert.deepEqual(hostsIn(line), [], line)
  }
  assert.deepEqual(hostsIn('<!-- https://c.vendor.dev -->', 'a.svelte'), [])
})

test('the tracked tree holds no address that the register does not name', () => {
  assert.deepEqual(checkTree(ROOT), [])
  const cli = spawnSync(process.execPath, [CLI], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(cli.status, 0, cli.stderr)
  assert.match(cli.stdout, /^OK: every outside address is named/)
})

test('the command line reports a planted address and exits 1, also when started through a linked folder', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'outside-addresses-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const tree = join(tmp, 'tree')
  mkdirSync(join(tree, 'scripts'), { recursive: true })
  mkdirSync(join(tree, 'apps', 'x', 'src'), { recursive: true })
  copyFileSync(CLI, join(tree, 'scripts', 'check-outside-addresses.mjs'))
  writeFileSync(join(tree, 'scripts', 'outside-addresses.json'), JSON.stringify(register([])))
  writeFileSync(join(tree, 'apps', 'x', 'src', 'planted.ts'), "fetch('https://planted.vendor.dev')\n")
  for (const args of [['init', '-q'], ['add', '.']]) assert.equal(spawnSync('git', args, { cwd: tree }).status, 0, args[0])
  // a junction needs no rights on Windows and is a plain directory link elsewhere
  symlinkSync(tree, join(tmp, 'linked'), 'junction')

  for (const root of [tree, join(tmp, 'linked')]) {
    const cli = spawnSync(process.execPath, [join(root, 'scripts', 'check-outside-addresses.mjs')], { encoding: 'utf8' })
    assert.equal(cli.status, 1, `${root}: ${cli.stdout}${cli.stderr}`)
    assert.match(cli.stderr, /planted\.ts:1: planted\.vendor\.dev is not named/)
  }
})
