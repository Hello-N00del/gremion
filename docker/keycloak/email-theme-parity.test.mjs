// The Keycloak e-mail theme carries its texts in German and in English, key for key.
//
// A theme bundle wins over the parent's, key by key. A language file that lacked a key would fall back to another language for that key only
// (an English subject over a German body), so the two files hold exactly the same keys, and there is no default `messages.properties`
// (it would answer for every language that has no file of its own). The German keys are the du overrides of the formal parent texts
// (parent-formal-keys.json). Values are MessageFormat patterns: the placeholders match key for key and an apostrophe is written twice.
//
// Run:  node --test docker/keycloak/email-theme-parity.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const byText = (a, b) => a.localeCompare(b)
const HERE = dirname(fileURLToPath(import.meta.url))
const EMAIL = join(HERE, 'themes', 'gremion', 'email')
const MESSAGES = join(EMAIL, 'messages')

function bundle(name) {
  const out = new Map()
  const lines = readFileSync(join(MESSAGES, name), 'utf8').split(/\r?\n/)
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

const placeholders = (v) => [...new Set(v.match(/\{\d+\}/g) ?? [])].sort(byText).join(' ')

test('the English e-mail bundle has exactly the key set of the German one', () => {
  const de = [...bundle('messages_de.properties').keys()].sort(byText)
  const en = [...bundle('messages_en.properties').keys()].sort(byText)
  assert.ok(de.length > 30, 'the German bundle was read')
  assert.deepEqual(en, de)
})

test('the pinned list of formal parent keys is covered by both bundles', () => {
  const pinned = JSON.parse(readFileSync(join(HERE, 'parent-formal-keys.json'), 'utf8')).email
  assert.ok(pinned.length > 30, 'the pinned key list was read')
  for (const name of ['messages_de.properties', 'messages_en.properties']) {
    const map = bundle(name)
    assert.deepEqual(pinned.filter((k) => !map.get(k)?.trim()), [], `${name} misses a text`)
  }
})

test('there is no default e-mail bundle', () => {
  assert.equal(existsSync(join(MESSAGES, 'messages.properties')), false)
})

test('every key carries the same placeholders in both languages, and no apostrophe stands alone', () => {
  const de = bundle('messages_de.properties')
  const en = bundle('messages_en.properties')
  for (const [key, value] of en) {
    assert.equal(placeholders(value), placeholders(de.get(key) ?? ''), `placeholders of ${key}`)
    assert.ok(!value.replaceAll("''", '').includes("'"), `${key} holds a single apostrophe`)
  }
})
