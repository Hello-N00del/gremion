#!/usr/bin/env node
// node --test suite for the pilot module defaults check (TASK-058-A; pilot wave 2 task 3 widened the set to
// votes, calendar, content, publishing, files, messaging; the board wave of 2026-11-11 added board). Each RED case mutates a throwaway tree and asserts
// on the report text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { ROOT, REQUEST_PATH, PANEL_FORM, ENV_DIR, PROFILES_PATH, PILOT_IDS, OPT_IN_IDS, FORBIDDEN_IDS, runChecks } from './check-pilot-module-defaults.mjs'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 't058-'))
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  put(REQUEST_PATH, JSON.stringify({ enable: [...PILOT_IDS] }))
  put(PROFILES_PATH, JSON.stringify({ modules: { handover: { pilot: true, profiles: ['handover'] } } }))
  for (const id of [...PILOT_IDS, ...OPT_IN_IDS, 'elections', 'finance', 'board']) put(`modules/${id}/module.json`, JSON.stringify({ id, runtime: { version: '1.0.0' } }))
  put(`${ENV_DIR}/app.env.tmpl`, 'STACK=x\nCOMPOSE_PROFILES=production\n')
  put(`${ENV_DIR}/mail.env.tmpl`, 'COMPOSE_PROFILES=mail\n')
  put(PANEL_FORM, readFileSync(join(ROOT, PANEL_FORM), 'utf8'))
  return { root, put, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}
const failures = (root) => runChecks(root).failures

test('the real tree passes all five checks', () => {
  assert.deepEqual(runChecks(ROOT).failures, [])
})

test('baseline fixture is green', () => {
  const f = fixture()
  try { assert.deepEqual(failures(f.root), []) } finally { f.cleanup() }
})

test('RED (a): elections in the pilot request', () => {
  const f = fixture()
  try {
    f.put(REQUEST_PATH, JSON.stringify({ enable: ['votes', 'elections'] }))
    assert.match(failures(f.root).join('\n'), /\(a\) the pilot request enables "elections"/)
  } finally { f.cleanup() }
})

test('the pilot set is votes, calendar, content, publishing, files, messaging, board', () => {
  assert.deepEqual([...PILOT_IDS].sort(), ['board', 'calendar', 'content', 'files', 'messaging', 'publishing', 'votes'])
})

test('GREEN (a): content, publishing and board are part of the pilot request', () => {
  const f = fixture()
  try {
    const enable = JSON.parse(readFileSync(join(f.root, REQUEST_PATH), 'utf8')).enable.sort()
    assert.deepEqual(enable, ['board', 'calendar', 'content', 'files', 'messaging', 'publishing', 'votes'])
    assert.deepEqual(failures(f.root), [])
  } finally { f.cleanup() }
})

test('RED (a): each pilot module missing from the request is named', () => {
  const f = fixture()
  try {
    for (const id of PILOT_IDS) {
      f.put(REQUEST_PATH, JSON.stringify({ enable: PILOT_IDS.filter((x) => x !== id) }))
      assert.match(failures(f.root).join('\n'), new RegExp(`\\(a\\) the pilot request does not enable ${id}`), id)
    }
  } finally { f.cleanup() }
})

test('RED (a): finance and vault stay out of the request', () => {
  const f = fixture()
  try {
    for (const id of ['finance', 'vault']) {
      f.put(`modules/${id}/module.json`, JSON.stringify({ id }))
      f.put(REQUEST_PATH, JSON.stringify({ enable: [...PILOT_IDS, id] }))
      assert.match(failures(f.root).join('\n'), new RegExp(`\\(a\\) the pilot request enables "${id}"`), id)
    }
  } finally { f.cleanup() }
})

test('handover is an opt-in module: deployed, never in the create request, never forbidden by name', () => {
  assert.deepEqual([...OPT_IN_IDS], ['handover'])
  assert.deepEqual([...FORBIDDEN_IDS].sort(), ['elections', 'finance', 'vault'])
  for (const id of OPT_IN_IDS) assert.ok(!FORBIDDEN_IDS.includes(id) && !PILOT_IDS.includes(id), id)
})

test('RED (a): an opt-in module in the create request is named, with the reason', () => {
  const f = fixture()
  try {
    f.put(REQUEST_PATH, JSON.stringify({ enable: [...PILOT_IDS, 'handover'] }))
    assert.match(failures(f.root).join('\n'), /\(a\) the pilot request enables "handover": it is switched on per customer after creation/)
  } finally { f.cleanup() }
})

test('RED (e): an opt-in module that is not deployed is named (no entry, pilot false, no profile)', () => {
  const f = fixture()
  try {
    f.put(PROFILES_PATH, JSON.stringify({ modules: { handover: { pilot: false, profiles: [] } } }))
    assert.match(failures(f.root).join('\n'), /\(e\) handover is not deployed/)
    f.put(PROFILES_PATH, JSON.stringify({ modules: { handover: { pilot: true, profiles: [] } } }))
    assert.match(failures(f.root).join('\n'), /\(e\) handover is not deployed/)
    f.put(PROFILES_PATH, JSON.stringify({ modules: {} }))
    assert.match(failures(f.root).join('\n'), /\(e\) handover is not deployed/)
    f.put(PROFILES_PATH, 'not json')
    assert.match(failures(f.root).join('\n'), /\(e\) .*unreadable/)
  } finally { f.cleanup() }
})

test('RED (b): the handover profile is rendered from the profile map, never written into a template', () => {
  const f = fixture()
  try {
    f.put(`${ENV_DIR}/app.env.tmpl`, 'COMPOSE_PROFILES=production,handover\n')
    assert.match(failures(f.root).join('\n'), /\(b\) app.env.tmpl:1 COMPOSE_PROFILES names "handover"/)
  } finally { f.cleanup() }
})

test('RED (d): a preselected handover checkbox is named like any other', () => {
  const f = fixture()
  try {
    const src = readFileSync(join(ROOT, PANEL_FORM), 'utf8')
    f.put(PANEL_FORM, src.replace('checked={checkedModules.includes(m.id)}', 'checked={m.id === "handover"}'))
    assert.match(failures(f.root).join('\n'), /\(d\) a module checkbox is preselected/)
  } finally { f.cleanup() }
})

test('RED (a): board missing from the request is named like any other pilot module', () => {
  const f = fixture()
  try {
    f.put(REQUEST_PATH, JSON.stringify({ enable: PILOT_IDS.filter((x) => x !== 'board') }))
    assert.match(failures(f.root).join('\n'), /\(a\) the pilot request does not enable board/)
  } finally { f.cleanup() }
})

test('RED (a): votes missing, and an id without a module.json', () => {
  const f = fixture()
  try {
    f.put(REQUEST_PATH, JSON.stringify({ enable: ['polls'] }))
    const r = failures(f.root).join('\n')
    assert.match(r, /does not enable votes/)
    assert.match(r, /"polls" has no modules\/polls\/module.json/)
  } finally { f.cleanup() }
})

test('RED (b): finance on a COMPOSE_PROFILES line; zero lines is also a failure', () => {
  const f = fixture()
  try {
    f.put(`${ENV_DIR}/app.env.tmpl`, 'COMPOSE_PROFILES=production,finance\n')
    assert.match(failures(f.root).join('\n'), /\(b\) app.env.tmpl:1 COMPOSE_PROFILES names "finance"/)
    f.put(`${ENV_DIR}/app.env.tmpl`, 'X=1\n')
    f.put(`${ENV_DIR}/mail.env.tmpl`, 'X=1\n')
    assert.match(failures(f.root).join('\n'), /no COMPOSE_PROFILES line found/)
  } finally { f.cleanup() }
})

test('RED (b): vault and board stay off a COMPOSE_PROFILES line, content may be on one (the content leaf is a pilot service)', () => {
  const f = fixture()
  try {
    f.put(`${ENV_DIR}/app.env.tmpl`, 'COMPOSE_PROFILES=production,content\n')
    assert.deepEqual(failures(f.root), [])
    for (const p of ['vault', 'board', 'vaultwarden']) {
      f.put(`${ENV_DIR}/app.env.tmpl`, `COMPOSE_PROFILES=production,${p}\n`)
      assert.match(failures(f.root).join('\n'), new RegExp(`\\(b\\) app.env.tmpl:1 COMPOSE_PROFILES names "${p}"`), p)
    }
  } finally { f.cleanup() }
})

test('RED (c): a default-enable key in a module.json, nested too', () => {
  const f = fixture()
  try {
    f.put('modules/elections/module.json', JSON.stringify({ id: 'elections', runtime: { defaultEnabled: true } }))
    assert.match(failures(f.root).join('\n'), /\(c\) modules\/elections\/module.json.runtime.defaultEnabled/)
  } finally { f.cleanup() }
})

test('RED (d): a preselected checkbox, bare or literal', () => {
  const f = fixture()
  try {
    const src = readFileSync(join(ROOT, PANEL_FORM), 'utf8')
    f.put(PANEL_FORM, src.replace('checked={checkedModules.includes(m.id)}', 'checked'))
    assert.match(failures(f.root).join('\n'), /\(d\) a module checkbox is preselected: checked/)
    f.put(PANEL_FORM, src.replace('checked={checkedModules.includes(m.id)}', 'checked={m.id === "calendar"}'))
    assert.match(failures(f.root).join('\n'), /\(d\) a module checkbox is preselected/)
    f.put(PANEL_FORM, src.replace(/: \[\]\)/, ': ["calendar"])'))
    assert.match(failures(f.root).join('\n'), /checkedModules is not/)
  } finally { f.cleanup() }
})

test('the CLI exits 0 on the real tree', async () => {
  const { spawnSync } = await import('node:child_process')
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/check-pilot-module-defaults.mjs')], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /OK/)
})
