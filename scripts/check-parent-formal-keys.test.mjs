/**
 * docker/keycloak/parent-formal-keys.json against the Keycloak parent themes.
 *
 *   node --test scripts/check-parent-formal-keys.test.mjs
 *
 * The list names every key whose German text in the pinned Keycloak's parent themes addresses the
 * reader with Sie/Ihr; the gremion theme must override each (hygiene check t3c). It was pinned by
 * hand, so a Keycloak bump could add formal keys the list never learned of and the du pages and
 * e-mails would fall back to Sie for them without any check going red. The script under test reads
 * the real bundles out of the pinned image's themes jar and compares.
 *
 * These tests are hermetic: the jar is built in memory, and the CLI is run with a docker binary that
 * does not exist. The run against the real image is the CI step and `node scripts/check-parent-formal-keys.mjs`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { deflateRawSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import {
  parseProperties,
  isFormal,
  readZip,
  deriveFormalKeys,
  compareFormalKeys,
  pinnedKeycloakImage,
  themesJarPath,
  main,
  USAGE,
} from './check-parent-formal-keys.mjs'

const SCRIPT = fileURLToPath(new URL('./check-parent-formal-keys.mjs', import.meta.url))

const crc32 = (buf) => {
  let c
  let crc = 0xffffffff
  for (const b of buf) {
    c = (crc ^ b) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** A minimal zip writer: entries are [name, text, 'deflate' | 'store']. */
function makeZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, text, method] of entries) {
    const raw = Buffer.from(text, 'utf8')
    const data = method === 'store' ? raw : deflateRawSync(raw)
    const nameBuf = Buffer.from(name, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(method === 'store' ? 0 : 8, 8)
    local.writeUInt32LE(crc32(raw), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(method === 'store' ? 0 : 8, 10)
    central.writeUInt32LE(crc32(raw), 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, end])
}

test('parseProperties reads keys, comments, continuations, : separators and unicode escapes', () => {
  const m = parseProperties(
    [
      '# a comment',
      '! another comment',
      '',
      'plain=Hallo Welt',
      'spaced = Wert mit Leerzeichen',
      'colon: Doppelpunkt',
      'multi=erste Zeile \\',
      '    zweite Zeile',
      'uni=Gr\\u00fc\\u00dfe',
      'empty=',
    ].join('\r\n'),
  )
  assert.equal(m.get('plain'), 'Hallo Welt')
  assert.equal(m.get('spaced'), 'Wert mit Leerzeichen')
  assert.equal(m.get('colon'), 'Doppelpunkt')
  assert.equal(m.get('multi'), 'erste Zeile zweite Zeile')
  assert.equal(m.get('uni'), 'Grüße')
  assert.equal(m.get('empty'), '')
  assert.equal(m.size, 6)
})

test('isFormal matches the polite address and nothing that merely contains the letters', () => {
  for (const s of ['Bitte geben Sie Ihr Passwort ein.', 'Sie wurden abgemeldet', 'Wir senden Ihnen eine E-Mail', 'Ihre Sitzung', 'Mit Ihrem Konto']) {
    assert.equal(isFormal(s), true, s)
  }
  for (const s of ['Gib dein Passwort ein.', 'Siehe unten', 'Siegel', 'Eigentum', 'Siedlung', 'Ihrig', '']) {
    assert.equal(isFormal(s), false, s)
  }
})

test('isFormal also matches the polite address Keycloak writes in lowercase', () => {
  // Measured on 26.6.1: base/login confirmAccountLinkingBody addresses the reader as "sie" throughout. Matching
  // case-insensitively over-reports a plain "sie" (they) with one more override; matching case-sensitively would
  // leave this page formal.
  assert.equal(isFormal('Wenn sie das Konto verknüpfen, dann können sie sich auch anmelden.'), true)
  assert.equal(isFormal('Fahren sie nicht fort'), true)
})

test('readZip returns stored and deflated entries by name', () => {
  const zip = makeZip([
    ['a/stored.txt', 'stored text', 'store'],
    ['b/deflated.txt', 'deflated text '.repeat(40), 'deflate'],
  ])
  const files = readZip(zip)
  assert.equal(files.get('a/stored.txt').toString('utf8'), 'stored text')
  assert.equal(files.get('b/deflated.txt').toString('utf8'), 'deflated text '.repeat(40))
  assert.throws(() => readZip(Buffer.from('not a zip at all')), /zip/i)
})

const T = 'theme'
const bundle = (rows) => rows.join('\n')
const FAKE_JAR = () =>
  makeZip([
    [`${T}/base/login/messages/messages_de.properties`, bundle(['loginA=Geben Sie ein', 'loginOk=Gib ein', 'loginShared=Ihr Konto']), 'deflate'],
    [`${T}/keycloak/login/messages/messages_de.properties`, bundle(['loginB=Ihnen wurde etwas gesendet', 'loginShared=Ihr Konto']), 'deflate'],
    [`${T}/keycloak.v2/login/messages/messages_de.properties`, bundle(['loginC=Sie sind angemeldet']), 'store'],
    [`${T}/base/email/messages/messages_de.properties`, bundle(['mailA=Wir senden Ihnen etwas', 'mailOk=Wir senden dir etwas']), 'deflate'],
    [`${T}/keycloak/email/messages/messages_de.properties`, bundle(['mailB=Ihre Adresse']), 'deflate'],
    // bundles of the themes the gremion theme does not extend are not part of the check
    [`${T}/base/account/messages/messages_de.properties`, 'accountOnly=Ihr Konto', 'deflate'],
    [`${T}/base/admin/messages/messages_de.properties`, 'adminOnly=Ihr Realm', 'deflate'],
    [`${T}/keycloak/welcome/messages/messages_de.properties`, 'welcomeOnly=Sie', 'deflate'],
    // other locales are not part of it either
    [`${T}/base/login/messages/messages_en.properties`, 'loginEn=Your account', 'deflate'],
  ])

test('deriveFormalKeys unions the login bundles of base, keycloak and keycloak.v2 and the e-mail bundles of base and keycloak', () => {
  const k = deriveFormalKeys(FAKE_JAR())
  assert.deepEqual(k.login, ['loginA', 'loginB', 'loginC', 'loginShared'])
  assert.deepEqual(k.email, ['mailA', 'mailB'])
})

test('deriveFormalKeys refuses a jar that carries none of the expected bundles (a vacuous pass)', () => {
  assert.throws(() => deriveFormalKeys(makeZip([['x/y.txt', 'z', 'store']])), /messages_de/)
})

test('compareFormalKeys names the keys the pinned list lacks and the ones it carries without cause', () => {
  const derived = { login: ['a', 'b', 'c'], email: ['m1', 'm2'] }
  assert.deepEqual(compareFormalKeys({ login: ['a', 'b', 'c'], email: ['m1', 'm2'] }, derived), [])
  const problems = compareFormalKeys({ login: ['a', 'b', 'stale'], email: ['m1'] }, derived)
  assert.equal(problems.length, 3)
  assert.ok(problems.some((p) => /login/.test(p) && /\bc\b/.test(p) && /missing/i.test(p)), problems.join('\n'))
  assert.ok(problems.some((p) => /login/.test(p) && /stale/.test(p)), problems.join('\n'))
  assert.ok(problems.some((p) => /email/.test(p) && /\bm2\b/.test(p) && /missing/i.test(p)), problems.join('\n'))
})

test('pinnedKeycloakImage reads the reference and version out of the compose file', () => {
  const compose = [
    'services:',
    '  keycloak:',
    '    image: quay.io/keycloak/keycloak:26.6.1@sha256:' + 'a'.repeat(64),
    '    command: start',
  ].join('\n')
  const img = pinnedKeycloakImage(compose)
  assert.equal(img.version, '26.6.1')
  assert.equal(img.ref, 'quay.io/keycloak/keycloak:26.6.1@sha256:' + 'a'.repeat(64))
  assert.throws(() => pinnedKeycloakImage('services: {}'), /keycloak image/i)
  assert.equal(themesJarPath('26.6.1'), '/opt/keycloak/lib/lib/main/org.keycloak.keycloak-themes-26.6.1.jar')
})

const run = (args, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 60000,
  })

test('without docker the CLI prints one SKIP line and exits 0, never a silent pass', () => {
  const r = run([], { GREMION_DOCKER_BIN: 'no-such-docker-binary-fu24' })
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.match(r.stdout + r.stderr, /^SKIP: .*parent-formal-keys/m)
  assert.doesNotMatch(r.stdout, /\bOK\b/)
})

test('with --require the same absence is a failure, so CI cannot skip it', () => {
  const r = run(['--require'], { GREMION_DOCKER_BIN: 'no-such-docker-binary-fu24' })
  assert.notEqual(r.status, 0)
  assert.match(r.stdout + r.stderr, /FAIL: .*parent-formal-keys/)
})

// The CLI with docker, the compose file and the pinned list injected, so the bump checklist can be
// walked without an image: the tag changes first, the list still names the old version.
const composeFor = (version) => `services:\n  keycloak:\n    image: quay.io/keycloak/keycloak:${version}\n`
const pinnedList = (version, login, email) => JSON.stringify({ keycloak: version, login, email })
const dockerReturning = (jar) => () => ({ status: 0, stdout: jar, stderr: Buffer.alloc(0) })
const cli = (args, { compose, pinned, spawn }) => {
  const lines = []
  const code = main(args, {
    read: (rel) => (rel === 'docker-compose.yml' ? compose : pinned),
    spawn,
    env: {},
    say: (l) => lines.push(l),
  })
  return { code, out: lines.join('\n'), lines }
}

test('--print works right after the image tag changed, while the pinned list still names the old version', () => {
  const r = cli(['--print'], {
    compose: composeFor('26.7.0'),
    pinned: pinnedList('26.6.1', ['stale'], ['stale']),
    spawn: dockerReturning(FAKE_JAR()),
  })
  assert.equal(r.code, 0, r.out)
  assert.doesNotMatch(r.out, /FAIL/)
  const printed = JSON.parse(r.out)
  assert.deepEqual(printed.login, ['loginA', 'loginB', 'loginC', 'loginShared'])
  assert.deepEqual(printed.email, ['mailA', 'mailB'])
  // it names the version it was derived for, so the output can be pasted into the pinned list as is
  assert.equal(printed.keycloak, '26.7.0')
})

test('the plain check still stops at once on the same version mismatch', () => {
  const r = cli([], {
    compose: composeFor('26.7.0'),
    pinned: pinnedList('26.6.1', [], []),
    spawn: dockerReturning(FAKE_JAR()),
  })
  assert.equal(r.code, 1)
  assert.match(r.out, /FAIL: parent-formal-keys\.json is for Keycloak 26\.6\.1 but docker-compose\.yml pins 26\.7\.0/)
})

test('the regenerated output passes the plain check (the checklist closes the loop)', () => {
  const printed = cli(['--print'], { compose: composeFor('26.7.0'), pinned: '{}', spawn: dockerReturning(FAKE_JAR()) })
  const r = cli([], { compose: composeFor('26.7.0'), pinned: printed.out, spawn: dockerReturning(FAKE_JAR()) })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /^OK: /m)
})

test('--print without docker fails: it never prints a SKIP line in place of the lists', () => {
  const r = cli(['--print'], {
    compose: composeFor('26.7.0'),
    pinned: '{}',
    spawn: () => ({ error: Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }) }),
  })
  assert.equal(r.code, 1)
  assert.match(r.out, /^FAIL: .*parent-formal-keys/m)
  assert.doesNotMatch(r.out, /SKIP/)
})

test('an unknown argument is refused with the usage line, and the usage line names both modes', () => {
  const r = cli(['--prnt'], { compose: composeFor('26.7.0'), pinned: '{}', spawn: dockerReturning(FAKE_JAR()) })
  assert.equal(r.code, 2)
  assert.match(r.out, /--prnt/)
  assert.match(r.out, /\[--require \| --print\]/)
  assert.match(USAGE, /--print/)
  assert.match(USAGE, /--require/)
})
