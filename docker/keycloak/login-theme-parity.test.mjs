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

// {0} is filled by Keycloak with a parameter, ${...} with a property of the request.
const placeholders = (v) => (v.match(/\$?\{[^{}]*\}/g) ?? []).sort(byText).join(' ')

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

test('the English sign-in bundle has exactly the key set of the German one', () => {
  assert.ok(de.size > 150, 'the German bundle was read')
  assert.deepEqual([...en.keys()].sort(byText), [...de.keys()].sort(byText))
})

test('the pinned list of formal parent keys is covered by both language bundles', () => {
  const pinned = JSON.parse(readFileSync(join(HERE, 'parent-formal-keys.json'), 'utf8')).login
  assert.ok(pinned.length > 100, 'the pinned key list was read')
  for (const [name, map] of Object.entries({ 'messages_de.properties': de, 'messages_en.properties': en })) {
    assert.deepEqual(pinned.filter((k) => !map.get(k)?.trim()), [], `${name} misses a text`)
  }
})

test('every key carries the same placeholders in both languages, and no English apostrophe stands alone', () => {
  const problems = []
  for (const [key, value] of en) {
    if (placeholders(value) !== placeholders(de.get(key) ?? '')) problems.push(`placeholders of ${key}`)
    if (value.replaceAll("''", '').includes("'")) problems.push(`${key} holds a single apostrophe`)
  }
  assert.deepEqual(problems, [])
})

test('the English sign-in bundle holds no German', () => {
  // The same in both languages on purpose.
  const same = new Set(['gremionLogoLetter'])
  const germanWord =
    /(?<!\p{L})(und|oder|nicht|du|dein\p{L}*|dich|dir|bitte|ist|wird|mit|von|für|eine[mnr]?|kein\p{L}*|konto|anmeld\p{L}*|passwort|kennwort|klick|zurück)(?!\p{L})/iu
  const problems = []
  for (const [key, value] of en) {
    if (value.trim() === '') problems.push(`${key} is empty`)
    if (/[äöüÄÖÜß„]/.test(value) || germanWord.test(value)) problems.push(`${key}: ${value}`)
    if (value === de.get(key) && !same.has(key)) problems.push(`${key} reads as in the German bundle`)
  }
  assert.deepEqual(problems, [])
})

test('texts that read the same in German read the same in English', () => {
  const english = new Map()
  const problems = []
  for (const [key, value] of de) {
    const first = english.get(value)
    if (first === undefined) english.set(value, { key, text: en.get(key) })
    else if (first.text !== en.get(key)) problems.push(`${first.key} and ${key}`)
  }
  assert.deepEqual(problems, [])
})

test('every message key a template asks for is in all three bundles', () => {
  const asked = templates.flatMap(({ source }) => [...source.matchAll(/msg\(\s*"([^"]+)"/g)].map((m) => m[1]))
  assert.ok(asked.length > 20, 'the templates were read')
  const problems = []
  const bundles = { 'messages.properties': fallback, 'messages_de.properties': de, 'messages_en.properties': en }
  for (const [name, map] of Object.entries(bundles)) {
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
