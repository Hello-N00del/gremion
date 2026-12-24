#!/usr/bin/env node
// Outside-address guard.
//
// Every address of an outside host that the product's own files hold has to be named in
// scripts/outside-addresses.json, with what it is used for. A new host fails. So does a known
// host in a new file, when the entry is one that loads or calls something, and so does an entry
// that nothing uses any more. An entry with a `path` covers only that path of its host, so that
// free links to one project do not free the whole host.
//
// What is read: tracked files under SCOPES. Left out: tests, fixtures, test support, documents,
// licence texts, schema files, binaries, and docker/keycloak/themes (the sign-in theme has its
// own guard, check-no-third-party-asset-links.mjs). A whole-line comment is not read.
//
// What needs no entry: reserved names (.example, .test, .invalid, .localhost, example.com, .org
// and .net), names without a dot (services inside the stack), loopback and private address
// literals, and a host that is only filled in at run time.
//
// This reads TEXT. It does not show what a running system connects to: an address built from
// parts, a host name written without a scheme, one set in an environment file on the host or
// compiled into a vendor image is not seen.
//
// Run:  node scripts/check-outside-addresses.mjs
// Test: node --test scripts/check-outside-addresses.test.mjs

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REGISTER_PATH = 'scripts/outside-addresses.json'

/** true: the entry names its files. false: the host may appear anywhere. */
export const CATEGORIES = {
  'server-call': true, // a server of the stack sends a request to it
  'operator-tool': true, // a tool the operator runs on the host asks it
  'build-fetch': true, // a build or a bootstrap downloads from it
  'certificate-authority': true,
  'off-unless-configured': true, // used only when an operator sets the feature up
  'click-link': false, // a person may open it; nothing loads it
  'identifier-only': false, // a namespace or type name; nothing connects to it
}

export const SCOPES = [
  /^gremion-ui\/(src|static)\//,
  /^gremion-ui\/svelte\.config\.js$/,
  /^gremion-public\/(src|static)\//,
  /^apps\/[^/]+\/src\//,
  /^modules\/[^/]+\/app\//,
  /^modules\/[^/]+\/src\//,
  /^packages\/[^/]+\/src\//,
  /^services\/[^/]+\/src\//,
  /^docker\//,
  /^compose\//,
  /^docker-compose[^/]*\.yml$/,
  /^infra\//,
  /^modules\/[^/]+\/synapse\//,
  /^verticals\//,
  /^ops\//,
  /^k8s\//,
]

const SKIP = [
  /\.(test|spec)\.[^/]+$/,
  /(^|\/)(test|tests|__tests__|testing|testkit|fixtures|__fixtures__|__mocks__)\//,
  /(^|\/)test-[^/]*\.sh$/,
  /\.(md|xsd|snap|bats)$/i,
  /(^|\/)LICEN[CS]E[^/]*$/i,
  /\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|eot|otf|pdf|zip|gz|jar|p12|pfx|mp3|mp4|wav)$/i,
  /^docker\/keycloak\/themes\//,
]

/** The files of `files` that are read. */
export function selectFiles(files) {
  return files.filter((f) => SCOPES.some((s) => s.test(f)) && !SKIP.some((s) => s.test(f)))
}

/** @param {string} root */
export function trackedFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean)
}

const HASH_COMMENT = /(\.(sh|bash|ya?ml|toml|py|conf|cfg|ini|env|example|tmpl|service|timer|php|cnf)$)|(^|\/)(Dockerfile|Makefile)[^/]*$/i
const SLASH_COMMENT = /\.(ts|js|mjs|cjs|svelte|css|scss|php)$/i
const MARKUP_COMMENT = /\.(svelte|html|xml|svg)$/i

/** Is nothing behind the first place a comment closes in `t`, looking from `from`? True too when it does not close. */
function endsWhereItCloses(t, marker, from) {
  const at = t.indexOf(marker, from)
  return at < 0 || at === t.trimEnd().length - marker.length
}

/** Is the whole line a comment in a file of this kind? A file without an extension is a shell script here. */
function isComment(line, file) {
  const t = line.trimStart()
  if (t.startsWith('#') && (HASH_COMMENT.test(file) || !basename(file).includes('.'))) return true
  if (SLASH_COMMENT.test(file)) {
    // `/*/` does not close the comment it opens
    if (t.startsWith('//') || t.startsWith('/*')) return endsWhereItCloses(t, '*/', t.startsWith('/*') ? 2 : 0)
    if (/^\*(\s|\/|$)/.test(t) && !t.includes('{')) return endsWhereItCloses(t, '*/', 0)
  }
  return MARKUP_COMMENT.test(file) && t.startsWith('<!--') && endsWhereItCloses(t, '-->', 4)
}

const AUTHORITY = String.raw`[^\s"'\`/\\?#,;)|]+`
const PATTERNS = [
  new RegExp(String.raw`\b(?:https?|wss?):\/\/(${AUTHORITY})`, 'gi'),
  new RegExp(String.raw`\b(?:stuns?|turns?):(?:\/\/)?(?!\/)(${AUTHORITY})`, 'gi'),
  // protocol-relative: quoted, in url(...), or as an unquoted attribute. It needs a top-level
  // domain, so that a quoted comment marker is not one.
  /(?:["'`]|url\(\s*|\b(?:src|href)=)\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})(?=[/:"'`?)\s]|$)/gi,
]

const NAME = /^[\p{L}\p{N}_-]+(\.[\p{L}\p{N}_-]+)*$/u
const FULL_HOST = /^([a-z0-9-]+\.)+[a-z]{2,}$/i
const PLACEHOLDER = /[${}<>%*+@[\]]/

/** The host an authority names, or null when it names none that could be an outside one. */
function hostOf(authority) {
  // a start-up marker (@NAME@) is a placeholder like any other; what is left before an '@' is userinfo
  let a = authority.replace(/@[A-Z0-9_]+@/g, '${marker}')
  a = a.slice(a.lastIndexOf('@') + 1)
  if (!a.startsWith('[')) a = a.replace(/\]+$/, '')
  const bracket = /^\[([0-9a-f:.]+)\]/i.exec(a)
  if (bracket) {
    const v6 = bracket[1].toLowerCase()
    return v6 === '::1' || v6 === '::' || v6.startsWith('2001:db8:') ? null : `[${v6}]`
  }
  a = a.replace(/:(\d+|\$.*)?$/, '')
  const cut = a.search(PLACEHOLDER)
  if (cut >= 0) {
    // `api.vendor.dev${path}` names a host; `cloud.${DOMAIN}` and `${HOST}` do not.
    const head = a.slice(0, cut)
    return FULL_HOST.test(head) ? head.toLowerCase() : null
  }
  a = a.replace(/[.:!]+$/, '').toLowerCase()
  return NAME.test(a) ? a : null
}

const RESERVED = /(^|\.)(example|test|invalid|localhost)$|(^|\.)example\.(com|org|net)$|^host\.docker\.internal$/
const LOCAL_V4 = /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0$)/

/** Does this host need an entry? */
function isOutside(host) {
  if (host.startsWith('[')) return true
  return host.includes('.') && !RESERVED.test(host) && !LOCAL_V4.test(host)
}

/**
 * The outside addresses a file holds.
 * @param {string} text
 * @param {string} file repository path, which decides what a comment is
 * @returns {{ host: string, path: string, line: number }[]}
 */
export function findAddresses(text, file) {
  const found = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.includes('//') && !/(?:stuns?|turns?):/i.test(line)) continue
    if (isComment(line, file)) continue
    const inLine = []
    for (const pattern of PATTERNS) {
      pattern.lastIndex = 0
      for (let m = pattern.exec(line); m; m = pattern.exec(line)) {
        const host = hostOf(m[1])
        if (!host || !isOutside(host)) continue
        const path = /^[^\s"'`<>)}\\]*/.exec(line.slice(m.index + m[0].length))[0]
        inLine.push({ host, path, at: m.index })
      }
    }
    for (const a of inLine.sort((x, y) => x.at - y.at)) found.push({ host: a.host, path: a.path, line: i + 1 })
  }
  return found
}

/** How an entry is named in a message. */
const nameOf = (e) => `${e.host}${e.path ?? ''}`

function registerProblems(entries) {
  const problems = []
  const seen = new Set()
  for (const e of entries) {
    const where = `${REGISTER_PATH}: ${nameOf(e)}`
    if (seen.has(nameOf(e))) problems.push(`${where} is entered twice`)
    seen.add(nameOf(e))
    if (!Object.hasOwn(CATEGORIES, e.category)) problems.push(`${where}: unknown category '${e.category}'`)
    if (typeof e.reason !== 'string' || e.reason.trim() === '') problems.push(`${where}: no reason`)
    const bound = CATEGORIES[e.category]
    if (bound === true && !(Array.isArray(e.files) && e.files.length > 0)) problems.push(`${where}: '${e.category}' names its files`)
    if (bound === false && e.files !== undefined) problems.push(`${where}: '${e.category}' takes no files`)
  }
  return problems
}

/** Is `path` the path `prefix` or something below it (`/us/project.git`, but not `/us/project-two`)? */
const isUnder = (path, prefix) => path.startsWith(prefix) && /^($|[/.#?:])/.test(path.slice(prefix.length))

/** The entry that covers an address: of those of its host, the one with the longest path that the address is under. */
function entryFor(entries, { host, path }) {
  return entries
    .filter((e) => e.host === host && (!e.path || isUnder(path, e.path)))
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0]
}

/**
 * @param {{ file: string, text: string }[]} files
 * @param {{ hosts: { host: string, path?: string, category: string, reason: string, files?: string[] }[] }} register
 * @returns {string[]} one line per problem; [] when the files and the register agree
 */
export function checkFiles(files, register) {
  const problems = registerProblems(register.hosts)
  const holders = new Map(register.hosts.map((e) => [e, new Set()]))
  for (const { file, text } of files) {
    for (const address of findAddresses(text, file)) {
      const { host, line } = address
      const entry = entryFor(register.hosts, address)
      if (!entry) {
        problems.push(`${file}:${line}: ${host} is not named in ${REGISTER_PATH}. Serve it locally or switch it off; if it has to stay, name it there.`)
        continue
      }
      holders.get(entry).add(file)
      if (CATEGORIES[entry.category] === true && !entry.files?.includes(file)) {
        problems.push(`${file}:${line}: ${host} ('${entry.category}') is not listed for this file in ${REGISTER_PATH}`)
      }
    }
  }
  for (const [e, held] of holders) {
    if (held.size === 0) {
      problems.push(`${REGISTER_PATH}: ${nameOf(e)} is named, but no file holds it: remove the entry`)
      continue
    }
    for (const f of e.files ?? []) {
      if (!held.has(f)) problems.push(`${REGISTER_PATH}: ${nameOf(e)} lists ${f}, which no longer holds it`)
    }
  }
  return problems
}

/** The problems of the tracked tree at `root`. */
export function checkTree(root) {
  const register = JSON.parse(readFileSync(join(root, REGISTER_PATH), 'utf8'))
  const files = selectFiles(trackedFiles(root))
    // a file removed in the working tree but still in the index holds nothing
    .filter((file) => existsSync(join(root, file)))
    .map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }))
    .filter(({ text }) => !text.includes('\0'))
  return checkFiles(files, register)
}

// Node loads the main module by its real path and leaves argv as typed: compare real paths, or a start through a link does nothing
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])
if (isMain) {
  const problems = checkTree(join(dirname(fileURLToPath(import.meta.url)), '..'))
  if (problems.length > 0) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log('OK: every outside address is named in scripts/outside-addresses.json')
}
