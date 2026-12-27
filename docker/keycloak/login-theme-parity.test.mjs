// The Keycloak login theme carries its texts in German and in English, key for key.
//
// A theme bundle wins over the parent's, key by key, so a key the English file lacks would be answered from somewhere else for
// that key only. The German keys include the du overrides of the formal parent texts (parent-formal-keys.json); the English file
// words the same keys. messages.properties stays the German default. Values are MessageFormat patterns: the placeholders match
// key for key and an apostrophe is written twice.
//
// Run:  node --test docker/keycloak/login-theme-parity.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const byText = (a, b) => a.localeCompare(b)
const HERE = dirname(fileURLToPath(import.meta.url))
const LOGIN = join(HERE, 'themes', 'gremion', 'login')

function bundle(name) {
  const out = new Map()
  const lines = readFileSync(join(LOGIN, 'messages', name), 'utf8').split(/\r?\n/)
  for (const line of lines) {
    if (line.trim() === '' || line.startsWith('#')) continue
    const at = line.indexOf('=')
    assert.ok(at > 0, `${name}: not a key=value line: ${line.slice(0, 40)}`)
    const key = line.slice(0, at).trim()
    assert.ok(!out.has(key), `${name}: ${key} is given twice`)
    out.set(key, line.slice(at + 1))
  }
  return out
}

const de = bundle('messages_de.properties')
const en = bundle('messages_en.properties')
const fallback = bundle('messages.properties')

// The templates without their comments.
const templates = readdirSync(LOGIN)
  .filter((name) => name.endsWith('.ftl'))
  .map((name) => ({ name, source: readFileSync(join(LOGIN, name), 'utf8').replace(/<#--[\s\S]*?-->/g, '') }))

// What a template writes to the page itself: no FreeMarker directive, no ${...}, no drawing.
const DIRECTIVE = /<\/?#(?:"[^"]*"|'[^']*'|\((?:"[^"]*"|'[^']*'|\((?:"[^"]*"|'[^']*'|[^()"'])*\)|[^()"'])*\)|[^>"'()])*>/g
const written = (source) => source.replace(DIRECTIVE, '').replace(/\$\{[^}]*\}/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '')
const TAG = /<(?:"[^"]*"|[^>"])*>/g
const WORD = /\p{L}{2,}/u
const SHOWN_ATTRIBUTE = /\s(?:placeholder|title|alt|aria-label|data-label-[a-z]+)="([^"]*)"/g

test('every message key a template asks for is in all three bundles', () => {
  const asked = templates.flatMap(({ source }) => [...source.matchAll(/msg\(\s*"([^"]+)"/g)].map((m) => m[1]))
  assert.ok(asked.length > 20, 'the templates were read')
  const problems = []
  for (const [name, map] of [['messages.properties', fallback], ['messages_de.properties', de], ['messages_en.properties', en]]) {
    for (const key of new Set(asked)) if (!map.has(key)) problems.push(`${key} is not in ${name}`)
  }
  assert.deepEqual(problems, [])
})

test('no template writes a text of its own to the page', () => {
  assert.equal(templates.length, 6, 'the templates were found')
  const found = []
  for (const { name, source } of templates) {
    const page = written(source)
    for (const m of page.matchAll(SHOWN_ATTRIBUTE)) if (WORD.test(m[1])) found.push(`${name}: ${m[0].trim()}`)
    for (const text of page.replace(TAG, '\n').split('\n')) if (WORD.test(text)) found.push(`${name}: ${text.trim()}`)
    // A default after msg() would be text of the template too.
    for (const m of source.matchAll(/msg\([^)]*\)!\s*"[^"]*"/g)) found.push(`${name}: ${m[0]}`)
  }
  assert.deepEqual(found, [])
})
