#!/usr/bin/env node
/**
 * docker/keycloak/parent-formal-keys.json against the pinned Keycloak's parent themes.
 *
 *   node scripts/check-parent-formal-keys.mjs [--require | --print]
 *
 * The gremion login and e-mail themes address people with "du". Keycloak's parent themes ship a
 * German bundle with "Sie", and every page or e-mail the gremion theme does not override falls back to
 * it, so the theme overrides every formal parent key (hygiene check t3c). That check reads
 * parent-formal-keys.json, which is pinned by hand. This script reads the real parent bundles out of the
 * pinned image's themes jar and compares: a formal key the list lacks (a Keycloak bump added it, or the
 * list was never complete) and a listed key that is no longer formal in the parent are both failures.
 *
 * It needs docker and the pinned image. Without them it prints one SKIP line and exits 0 (never an OK);
 * with --require (CI) the same absence is a failure. Exit codes: 0 ok or skipped, 1 mismatch or a
 * required run that could not happen.
 *
 * Environment (tests and the shared workstation): GREMION_DOCKER_BIN names the docker binary,
 * GREMION_THROWAWAY_PREFIX prefixes the throwaway container's name.
 *
 * --print writes the derived key lists as JSON (the format of parent-formal-keys.json, with the pinned
 * Keycloak version in its `keycloak` field) instead of comparing: the regeneration step of the Keycloak bump
 * checklist in wiki page Keycloak-realm-template <https://github.com/Hello-N00del/gremion/wiki/Keycloak-realm-template>. It does not compare the file's version with the compose version
 * (the file is out of date at that point by definition), and without docker or the image it fails rather
 * than skips, so its output is never a SKIP line.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The parent themes whose German bundles the gremion themes fall back to, per theme type. */
export const PARENT_BUNDLES = /** @type {const} */ ({
  login: ['base', 'keycloak', 'keycloak.v2'],
  email: ['base', 'keycloak'],
})

/** The polite address: Sie, Ihnen, Ihr and its inflections. Case-insensitive on purpose: Keycloak's own base
 *  bundle writes the polite form in lowercase in one string (confirmAccountLinkingBody on 26.6.1). A plain
 *  "sie" (they) is over-reported at the price of one more override; missing one leaves a page in Sie. */
const FORMAL = /\b(?:sie|ihnen|ihr(?:e|em|en|er|es)?)\b/i

/** Code-point order, so the lists are stable on every machine and locale.
 *  @param {string} a
 *  @param {string} b */
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** @param {string} value */
export function isFormal(value) {
  return FORMAL.test(value)
}

/**
 * A java .properties file: key, separator (= or : or blanks), value; # and ! comments; a trailing
 * backslash continues the value on the next line; \\uXXXX escapes.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseProperties(text) {
  /** @type {Map<string, string>} */
  const out = new Map()
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    let line = (lines[i] ?? '').replace(/^\s+/, '')
    if (line === '' || line.startsWith('#') || line.startsWith('!')) continue
    while (/(?:^|[^\\])(?:\\\\)*\\$/.test(line) && i + 1 < lines.length) {
      i++
      line = line.slice(0, -1) + (lines[i] ?? '').replace(/^\s+/, '')
    }
    const m = /^((?:\\.|[^=:\s\\])+)\s*[=:]?\s*(.*)$/s.exec(line)
    if (!m) continue
    const unescape = (/** @type {string} */ s) =>
      s.replace(/\\u([0-9a-fA-F]{4})/g, (_all, h) => String.fromCharCode(Number.parseInt(h, 16))).replace(/\\(.)/g, '$1')
    out.set(unescape(m[1] ?? ''), unescape(m[2] ?? ''))
  }
  return out
}

/**
 * The entries of a zip (stored and deflated), by name. A jar is a zip; no dependency is needed for a
 * read this small, and none is allowed in a root script.
 * @param {Buffer} buf
 * @returns {Map<string, Buffer>}
 */
export function readZip(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('not a zip file: no end-of-central-directory record')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  /** @type {Map<string, Buffer>} */
  const files = new Map()
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip: damaged central directory')
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip: damaged local header of ${name}`)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + size)
    if (method === 0) files.set(name, data)
    else if (method === 8) files.set(name, inflateRawSync(data))
    else throw new Error(`zip: ${name} uses compression method ${method}`)
  }
  return files
}

/**
 * The formal keys of the parent German bundles, per theme type.
 * @param {Buffer} jar the keycloak-themes jar
 * @returns {{ login: string[], email: string[] }}
 */
export function deriveFormalKeys(jar) {
  const files = readZip(jar)
  /** @type {{ login: string[], email: string[] }} */
  const out = { login: [], email: [] }
  for (const kind of /** @type {const} */ (['login', 'email'])) {
    const keys = new Set()
    let found = 0
    for (const theme of PARENT_BUNDLES[kind]) {
      const entry = files.get(`theme/${theme}/${kind}/messages/messages_de.properties`)
      if (!entry) continue
      found++
      for (const [k, v] of parseProperties(entry.toString('utf8'))) if (isFormal(v)) keys.add(k)
    }
    if (found === 0) throw new Error(`the jar carries no theme/*/${kind}/messages/messages_de.properties: the layout changed, the check would vacuously pass`)
    out[kind] = [...keys].sort(byCode)
  }
  return out
}

/**
 * @param {{ login: string[], email: string[] }} pinned
 * @param {{ login: string[], email: string[] }} derived
 * @returns {string[]} one problem per theme type and direction; empty when equal
 */
export function compareFormalKeys(pinned, derived) {
  /** @type {string[]} */
  const problems = []
  for (const kind of /** @type {const} */ (['login', 'email'])) {
    const have = new Set(pinned[kind])
    const want = new Set(derived[kind])
    const missing = [...want].filter((k) => !have.has(k)).sort(byCode)
    const stale = [...have].filter((k) => !want.has(k)).sort(byCode)
    if (missing.length > 0) problems.push(`${kind}: ${missing.length} formal parent key(s) missing from parent-formal-keys.json (override them in the gremion theme, then list them): ${missing.join(', ')}`)
    if (stale.length > 0) problems.push(`${kind}: ${stale.length} stale key(s) in parent-formal-keys.json, not formal in the parent any more: ${stale.join(', ')}`)
  }
  return problems
}

/**
 * The Keycloak image the compose file pins.
 * @param {string} composeText
 * @returns {{ ref: string, version: string }}
 */
export function pinnedKeycloakImage(composeText) {
  const m = /^\s*image:\s*(quay\.io\/keycloak\/keycloak:([0-9][0-9A-Za-z.-]*)(?:@sha256:[0-9a-f]{64})?)\s*$/m.exec(composeText)
  if (!m) throw new Error('docker-compose.yml pins no quay.io/keycloak/keycloak image')
  return { ref: m[1] ?? '', version: m[2] ?? '' }
}

/** @param {string} version */
export function themesJarPath(version) {
  return `/opt/keycloak/lib/lib/main/org.keycloak.keycloak-themes-${version}.jar`
}

/** The usage line, printed with an unknown argument. */
export const USAGE = 'usage: node scripts/check-parent-formal-keys.mjs [--require | --print]'

/** @param {string} line */
const sayStdout = (line) => process.stdout.write(`${line}\n`)

/**
 * @typedef {{
 *   read: (rel: string) => string,
 *   spawn: typeof spawnSync,
 *   env: NodeJS.ProcessEnv,
 *   say: (line: string) => unknown,
 * }} Io
 */

/**
 * The CLI. Reading, running docker, the environment and the output are injectable so a test can drive
 * every branch without docker.
 * @param {string[]} args
 * @param {Partial<Io>} [io]
 * @returns {number} the exit code
 */
export function main(args, io = {}) {
  const read = io.read ?? ((/** @type {string} */ rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'))
  const spawn = io.spawn ?? spawnSync
  const env = io.env ?? process.env
  const say = io.say ?? sayStdout
  const require = args.includes('--require')
  const print = args.includes('--print')
  const unknown = args.filter((a) => a !== '--require' && a !== '--print')
  if (unknown.length > 0) {
    say(`FAIL: unknown argument(s) ${unknown.join(' ')}`)
    say(USAGE)
    return 2
  }
  const image = pinnedKeycloakImage(read('docker-compose.yml'))

  // --print is the regeneration step of a Keycloak bump: it runs right after the tag changed, while
  // parent-formal-keys.json still names the old version, so it must not stop on that mismatch.
  /** @type {{ keycloak?: string, login: string[], email: string[] }} */
  let pinnedFile = { login: [], email: [] }
  if (!print) {
    pinnedFile = JSON.parse(read('docker/keycloak/parent-formal-keys.json'))
    if (pinnedFile.keycloak !== image.version) {
      say(`FAIL: parent-formal-keys.json is for Keycloak ${pinnedFile.keycloak} but docker-compose.yml pins ${image.version}: regenerate it (wiki page Keycloak-realm-template <https://github.com/Hello-N00del/gremion/wiki/Keycloak-realm-template>)`)
      return 1
    }
  }

  /** @param {string} why */
  const unavailable = (why) => {
    // --print has nothing to print without the image: a SKIP line on stdout would be taken for the lists.
    if (require || print) {
      say(`FAIL: parent-formal-keys could not be ${print ? 'derived' : 'checked'} (${why})${print ? '' : ' and --require is set'}`)
      return 1
    }
    say(`SKIP: parent-formal-keys not checked (${why}); run it where docker and ${image.ref} are available`)
    return 0
  }

  const bin = env.GREMION_DOCKER_BIN || 'docker'
  const name = `${env.GREMION_THROWAWAY_PREFIX || 'gremion-'}pfk-${process.pid}-${Date.now()}`
  const run = spawn(bin, ['run', '--rm', '--name', name, '--entrypoint', 'cat', image.ref, themesJarPath(image.version)], {
    maxBuffer: 256 * 1024 * 1024,
    timeout: 200000,
    env: { ...env, MSYS_NO_PATHCONV: '1' },
  })
  if (run.error) return unavailable(/** @type {NodeJS.ErrnoException} */ (run.error).code === 'ENOENT' ? `${bin} is not installed` : `${bin} did not run: ${run.error.message}`)
  const stderr = run.stderr ? run.stderr.toString('utf8') : ''
  if (run.status !== 0) {
    if (/No such file or directory/.test(stderr)) {
      say(`FAIL: the pinned image has no ${themesJarPath(image.version)}: the jar moved, fix themesJarPath in this script`)
      return 1
    }
    const first = stderr.split(/\r?\n/).find((l) => l.trim() !== '') ?? `exit ${run.status}`
    return unavailable(`the image could not be run: ${first.slice(0, 160)}`)
  }

  const derived = deriveFormalKeys(run.stdout)
  if (print) {
    say(JSON.stringify({ keycloak: image.version, ...derived }, null, 2))
    return 0
  }
  const problems = compareFormalKeys(pinnedFile, derived)
  if (problems.length > 0) {
    for (const p of problems) say(`FAIL: parent-formal-keys: ${p}`)
    return 1
  }
  say(`OK: parent-formal-keys.json equals the formal keys of Keycloak ${image.version}'s parent bundles (login ${derived.login.length}, email ${derived.email.length})`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
