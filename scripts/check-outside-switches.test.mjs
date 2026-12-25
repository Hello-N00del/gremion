#!/usr/bin/env node
// The switches that keep the services of the stack from asking outside hosts on their own:
// update checks, usage reports, third-party helpers. Each one is read from the file that sets
// it. This proves the setting is written, not what a running service does with it: the pinned
// images ignore a key they do not know.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(join(ROOT, file), 'utf8').replace(/\r\n/g, '\n')

/** The lines of one service of a compose file, without its comments. */
function service(file, name) {
  const lines = read(file).split('\n')
  const start = lines.indexOf(`  ${name}:`)
  assert.ok(start >= 0, `${file} has no service ${name}`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^ {0,2}[^\s#]/.test(l))
  return rest.slice(0, end < 0 ? undefined : end).filter((l) => !l.trimStart().startsWith('#')).join('\n')
}

/** `KEY: "value"` in the environment of a service. */
const env = (block, key) => new RegExp(`^ +${key}: "([^"]*)"$`, 'm').exec(block)?.[1]

test('the editor starts with its update fetch, update popup and Zotero switched off', () => {
  const params = /^ +- extra_params=(.*)$/m.exec(service('docker-compose.yml', 'collabora'))?.[1].split(' ') ?? []
  for (const off of ['--o:fetch_update_check=0', '--o:allow_update_popup=false', '--o:zotero.enable=false']) {
    assert.ok(params.includes(off), `collabora extra_params lacks ${off}`)
  }
})

test('the development mail catcher does not look for a newer version', () => {
  assert.equal(env(service('docker-compose.yml', 'mailpit'), 'MP_DISABLE_VERSION_CHECK'), 'true')
})

test('the dashboard service reports nothing, checks nothing and fetches nothing from its vendor', () => {
  const block = service('compose/observability/docker-compose.yml', 'grafana')
  const wanted = {
    GF_ANALYTICS_REPORTING_ENABLED: 'false',
    GF_ANALYTICS_CHECK_FOR_UPDATES: 'false',
    GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES: 'false',
    GF_NEWS_NEWS_FEED_ENABLED: 'false',
    GF_PLUGINS_PREINSTALL_DISABLED: 'true',
    GF_PLUGINS_PLUGIN_ADMIN_ENABLED: 'false',
    GF_PLUGINS_PUBLIC_KEY_RETRIEVAL_DISABLED: 'true',
    GF_SECURITY_DISABLE_GRAVATAR: 'true',
    GF_SNAPSHOTS_EXTERNAL_ENABLED: 'false',
  }
  assert.deepEqual(Object.fromEntries(Object.keys(wanted).map((k) => [k, env(block, k)])), wanted)
})

test('the files service has no lookup server and no outside connectivity check in its shipped settings', () => {
  const config = read('docker/nextcloud/config/custom.config.php')
  assert.match(config, /^\s*'lookup_server'\s*=> '',$/m)
  assert.match(config, /^\s*'connectivity_check_domains'\s*=> \[\],$/m)
})

test('the call server names the one relay entry, which keeps its built-in public list away', () => {
  const lines = read('docker/livekit/livekit.yaml.tmpl').split('\n').filter((l) => !l.trimStart().startsWith('#'))
  const start = lines.indexOf('  stun_servers:')
  assert.ok(start >= 0, 'livekit.yaml.tmpl has no rtc.stun_servers')
  const entries = []
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('    ')) break
    entries.push(line.trim())
  }
  assert.deepEqual(entries, ['- ${LIVEKIT_TURN_DOMAIN}:3478'])
})

test('the chat server sends no usage report, asks no key server, federates with nobody and builds no link preview', () => {
  const config = read('modules/messaging/synapse/homeserver.yaml')
  assert.match(config, /^report_stats: false$/m)
  assert.match(config, /^trusted_key_servers: \[\]$/m)
  assert.match(config, /^federation_domain_whitelist: \[\]$/m)
  assert.doesNotMatch(config, /^\s*url_preview_enabled:\s*true/m)
})

test('the log, trace and collector services send no usage report', () => {
  assert.match(read('docker/loki/loki.yaml'), /^analytics:\n(?: +.*\n)*? +reporting_enabled: false$/m)
  assert.match(read('docker/tempo/tempo.yaml'), /^usage_report:\n(?: +.*\n)*? +reporting_enabled: false$/m)
  assert.match(service('compose/observability/docker-compose.yml', 'alloy'), /^ +- "--disable-reporting"$/m)
})
