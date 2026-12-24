#!/usr/bin/env node
// Third-party font/icon CDN guard — TASK-007, TRD-337.
//
// TRD-337: no web or mobile surface may request a font or icon from a
// third-party host. gremion-ui's fonts and icons were already self-hosted
// (#177: @fontsource + hand-rolled inline-SVG Icon.svelte); gremion-public's
// fonts were not (fixed alongside this guard). Neither app has ever used an
// icon *package* — a future one (an icon-font kit, an SVG-sprite CDN, a
// Google Fonts Material Symbols link, etc.) would land as exactly the shape
// this checks for: an absolute-URL <link href="..."> tag.
//
// Pure function over file TEXT, not a live network trace — see
// tests/e2e/support/no-third-party-network.ts in each app for the runtime
// proof. This one exists so the RED proof does not depend on mutating a real
// file (same idiom as scripts/check-postgres-major.mjs / .test.mjs, B37).
//
// The Keycloak themes are checked too, by file extension: CSS (url(), @import,
// image-set()), FreeMarker templates (every attribute that fetches, <style>,
// <script>) and scripts. An address counts when it names another host
// (http://, https:// or //host). A clicked link (<a href>) and a comment are
// not fetches. A script is judged by its string literals: any outside address in
// one is flagged, whatever it is used for (the XML namespaces excepted). An
// address that is only put together at run time is out of reach of a text check.
//
// Run:  node scripts/check-no-third-party-asset-links.mjs <file> [<file> ...]
// Test: node --test scripts/check-no-third-party-asset-links.test.mjs

import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const LINK_RE = /<link\b[^>]*\bhref\s*=\s*"([^"]+)"[^>]*>/gi

/**
 * @param {string} text HTML (or Svelte template) source text.
 * @param {string} [label] identifies the source in problem messages.
 * @returns {string[]} one problem string per third-party <link href="..."> found; [] if none.
 */
export function findThirdPartyAssetLinks(text, label = '<input>') {
  const problems = []
  let m
  LINK_RE.lastIndex = 0
  while ((m = LINK_RE.exec(text))) {
    const href = m[1]
    if (/^https?:\/\//i.test(href)) {
      problems.push(
        `${label}: third-party <link href="${href}"> — fonts and icons must be ` +
          `self-hosted (TASK-007 / TRD-337), found no allowlist entry for this host`
      )
    }
  }
  return problems
}

const OUTSIDE_RE = /^\s*(?:https?:)?\/\//i

// A string (kept, group 1) or a comment (dropped). Strings are matched so that "//host" inside one is
// not read as a comment; in scripts an escaped character is consumed too, so that /\// is none.
const CSS_COMMENT_RE = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\*[\s\S]*?\*\//g
const JS_STRING = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\`(?:\\[\s\S]|[^\`\\])*\``
const JS_COMMENT_RE = new RegExp(String.raw`(\\.|${JS_STRING})|\/\*[\s\S]*?\*\/|\/\/[^\n]*`, 'g')

const CSS_URL_RE = /\burl\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^'")\s]*))\s*\)/gi
const CSS_IMPORT_RE = /@import\s*(?:"([^"]*)"|'([^']*)')/gi
const CSS_IMAGE_SET_RE = /\bimage-set\(((?:[^()]|\([^()]*\))*)\)/gi

function cssAddresses(css) {
  const rules = css.replace(CSS_COMMENT_RE, (_, string) => string ?? ' ')
  const found = []
  for (const re of [CSS_URL_RE, CSS_IMPORT_RE]) {
    for (const m of rules.matchAll(re)) found.push(m[1] ?? m[2] ?? m[3])
  }
  for (const [, list] of rules.matchAll(CSS_IMAGE_SET_RE)) {
    for (const m of list.matchAll(/"([^"]*)"|'([^']*)'/g)) found.push(m[1] ?? m[2])
  }
  return found.filter((address) => OUTSIDE_RE.test(address))
}

// Inside a string: a scheme anywhere, or //host at the start or after a quote, bracket or "=".
const JS_ADDRESS_RE = /(?:https?:\/\/|(?<=^.|[("'=]\s*)\/\/(?=[\w[$]))[^\s"'`()<>]*/gi
const NAMESPACE_RE = /^http:\/\/www\.w3\.org\//i

function scriptAddresses(script) {
  const code = script.replace(JS_COMMENT_RE, (_, kept) => kept ?? ' ')
  const strings = [...code.matchAll(new RegExp(`\\\\.|(${JS_STRING})`, 'g'))].flatMap((m) => m[1] ?? [])
  return strings
    .flatMap((string) => string.match(JS_ADDRESS_RE) ?? [])
    .filter((address) => !NAMESPACE_RE.test(address))
}

const TAG_RE = /<([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi
const ATTRIBUTE_RE = /([^\s"'=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g
const FETCHING = new Set(['src', 'srcset', 'imagesrcset', 'poster', 'background', 'data', 'href', 'xlink:href'])

/** The addresses one attribute makes the browser fetch. */
function attributeAddresses(tag, name, value) {
  if (name === 'style') return cssAddresses(value)
  if (name.startsWith('on')) return scriptAddresses(value)
  if (!FETCHING.has(name)) return []
  if ((tag === 'a' || tag === 'area') && name.endsWith('href')) return []
  const candidates = name.endsWith('srcset') ? value.split(',') : [value]
  // ${x!'https://...'} is a fallback the template may render.
  if (value.includes('${')) candidates.push(...[...value.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2]))
  return candidates.filter((address) => OUTSIDE_RE.test(address))
}

function templateAddresses(template) {
  const markup = template
    .replace(/<#--[\s\S]*?-->|<!--[\s\S]*?-->/g, ' ')
    // FreeMarker tags go first: their ">" would otherwise end the HTML tag around them.
    .replace(/<\/?[#@](?:"[^"]*"|'[^']*'|[^'">])*>/g, ' ')
  const found = []
  for (const [, css] of markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) found.push(...cssAddresses(css))
  for (const [, js] of markup.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) found.push(...scriptAddresses(js))
  for (const [, tag, attributes] of markup.matchAll(TAG_RE)) {
    for (const m of attributes.matchAll(ATTRIBUTE_RE)) {
      found.push(...attributeAddresses(tag.toLowerCase(), m[1].toLowerCase(), m[2] ?? m[3] ?? m[4]))
    }
  }
  return found
}

const THEME_SCANNERS = { '.css': cssAddresses, '.ftl': templateAddresses, '.js': scriptAddresses }

/** @param {string} filePath a theme stylesheet, template or script; anything else is read as HTML. */
export function checkFile(filePath) {
  const text = readFileSync(filePath, 'utf8')
  const scan = THEME_SCANNERS[extname(filePath).toLowerCase()]
  if (!scan) return findThirdPartyAssetLinks(text, filePath)
  return scan(text).map(
    (address) => `${filePath}: third-party address "${address}" — the platform serves its own fonts, styles, scripts and images`
  )
}

// House idiom (check-postgres-major.mjs) — a raw `file://${process.argv[1]}`
// string concat never round-trips on Windows (drive-letter + backslash paths)
// nor on POSIX when the path needs percent-encoding, so it silently never
// matched and the CLI exited 0 with no output regardless of input (TASK-007
// review r1, MEDIUM — proven by scripts/check-no-third-party-asset-links.test.mjs's
// spawned-CLI cases).
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    console.error('usage: check-no-third-party-asset-links.mjs <file> [<file> ...]')
    process.exit(2)
  }
  const problems = files.flatMap(checkFile)
  if (problems.length > 0) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`OK — no third-party asset address in ${files.length} file(s)`)
}
