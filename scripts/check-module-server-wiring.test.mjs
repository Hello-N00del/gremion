// A module that declares a database (modules/<id>/module.json, runtime.database.postgresService) makes
// the tenant-create one-shot demand two credential files for that server, whichever modules a customer
// enables (gremion-ui/scripts/tenant-provision.ts assertCreateEnv). The declaration, the compose
// environment that hands the files in, the host tool that writes them and the env template that holds
// the server's login are four places that must name the same set of servers. This test derives the set
// from the module files themselves, so adding a database to a module and forgetting one of the four
// goes RED here and not as `required env MODULE_PG_ADMIN_<ID>_FILE is not set` on a host.
//
// Run: node --test scripts/check-module-server-wiring.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const envId = (id) => id.toUpperCase().replace(/-/g, '_')

/** The server ids the catalogue declares, the way tenant-provision.ts derives them. */
export function declaredServers(root = ROOT) {
  const ids = new Set()
  for (const e of readdirSync(join(root, 'modules'), { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    let json
    try {
      json = JSON.parse(readFileSync(join(root, 'modules', e.name, 'module.json'), 'utf8'))
    } catch {
      continue
    }
    const svc = json?.runtime?.database?.postgresService
    if (typeof svc === 'string' && svc !== '') ids.add(svc.replace(/-postgres$/, ''))
  }
  return [...ids].sort((a, b) => a.localeCompare(b))
}

const SERVERS = declaredServers()

/** A parsed YAML scalar as text; anything else is the empty string, so a non-string value fails the match. */
const asText = (v) => (typeof v === 'string' ? v : '')

test('the catalogue declares module database servers (the check is not vacuous)', () => {
  assert.ok(SERVERS.length >= 7, `only ${SERVERS.length} declared: ${SERVERS.join(', ')}`)
  assert.ok(SERVERS.includes('handover'), 'handover declares its database')
})

test('tenant-create receives an admin file and an app-password file for every declared server', () => {
  const doc = parse(read('docker-compose.app.yml'), { merge: true, logLevel: 'error' })
  const env = doc?.services?.['tenant-create']?.environment ?? {}
  const keys = Array.isArray(env) ? env.map((l) => (typeof l === 'string' ? l.split('=')[0] : '')) : Object.keys(env)
  const missing = []
  for (const id of SERVERS) {
    for (const k of [`MODULE_PG_ADMIN_${envId(id)}_FILE`, `MODULE_APP_PASSWORD_${envId(id)}_FILE`]) if (!keys.includes(k)) missing.push(k)
  }
  assert.deepEqual(missing, [], `docker-compose.app.yml tenant-create lacks: ${missing.join(', ')}`)
  const surplus = keys
    .filter((k) => /^MODULE_(PG_ADMIN|APP_PASSWORD)_.+_FILE$/.test(k))
    .filter((k) => !SERVERS.some((id) => k === `MODULE_PG_ADMIN_${envId(id)}_FILE` || k === `MODULE_APP_PASSWORD_${envId(id)}_FILE`))
  assert.deepEqual(surplus, [], `tenant-create names a server no module declares: ${surplus.join(', ')}`)
})

test('gremion-tenant writes the credential files of exactly the declared servers', () => {
  const m = /^MODULE_SERVERS="([^"]*)"/m.exec(read('infra/host/bin/gremion-tenant'))
  assert.ok(m, 'MODULE_SERVERS is not declared in gremion-tenant')
  assert.deepEqual(m[1].split(/\s+/).filter(Boolean).sort((a, b) => a.localeCompare(b)), SERVERS)
})

test('state.env.tmpl holds a login (user and generated password) for every declared server', () => {
  const tmpl = read('infra/host/templates/env/state.env.tmpl')
  for (const id of SERVERS) {
    const up = envId(id)
    assert.match(tmpl, new RegExp(`^${up}_PG_USER=${id}$`, 'm'), `${up}_PG_USER`)
    assert.match(tmpl, new RegExp(`^${up}_PG_PASSWORD=CHANGE_ME_GEN_alnum32_\\w+$`, 'm'), `${up}_PG_PASSWORD`)
  }
})

test('docker-compose.yml runs a <id>-postgres service for every declared server, fed by those variables', () => {
  const doc = parse(read('docker-compose.yml'), { merge: true, logLevel: 'error' })
  for (const id of SERVERS) {
    const svc = doc?.services?.[`${id}-postgres`]
    assert.ok(svc, `${id}-postgres is not a compose service`)
    const env = svc.environment ?? {}
    assert.match(asText(env.POSTGRES_USER), new RegExp(`\\$\\{${envId(id)}_PG_USER`), `${id}-postgres POSTGRES_USER`)
    assert.match(asText(env.POSTGRES_PASSWORD), new RegExp(`\\$\\{${envId(id)}_PG_PASSWORD`), `${id}-postgres POSTGRES_PASSWORD`)
  }
})
