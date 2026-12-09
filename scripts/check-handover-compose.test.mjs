// The handover leaf in the app compose (docker-compose.app.yml `handover-service`): how it reaches its database.
//
// A customer's handover is t_<tenant>__handover, created, migrated, exported and blocked by the module lifecycle. The leaf
// only opens it, so what the render must say is pinned here as post-conditions of a real `docker compose config`:
//   1. GREMION_HANDOVER_PG_URL names handover-postgres and the module APP role m_handover_app, never the server admin (the
//      Karenz block revokes CONNECT from that role; a superuser would ignore the revoke and keep serving a switched-off
//      customer), and carries the password the module role is set from; the service holds no admin login at all;
//   2. both HANDOVER_APP_PASSWORD and INTERNAL_HANDOVER_SECRET are required: unset or empty they fail the render by variable
//      NAME, with or without the profile (a recreate without the env must not start a leaf whose every connection is refused
//      with 28P01 or whose every call answers 403 while /healthz is green);
//   3. the `handover` profile covers the server (handover-postgres, the state project) and the leaf (handover-service, the
//      app project): one profile name, two services;
//   4. no leak: the password and the guard secret reach handover-service only (gremion-ui carries the secret as the client
//      side of the same guard), and a refusal names the variable, never a value.
// The password's single source (the file the module lifecycle sets the role from) is test/host/handover-compose.bats.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderState } from './compose-edge.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const APP_ENV = 'test/host/fixtures/pooled-stack/app-blue.env'
const STATE_ENV = 'test/host/fixtures/edge-render/state.env'
// distinctive values (fresh per run), so a leak is a plain substring search (the fixture's own values are not unique)
const PASSWORD = `hndpw${randomBytes(8).toString('hex')}`
const SECRET = `hndsec${randomBytes(8).toString('hex')}`

const render = (profiles, env = {}) =>
  renderState({
    envFile: APP_ENV,
    env: { COMPOSE_PROFILES: profiles, HANDOVER_APP_PASSWORD: PASSWORD, INTERNAL_HANDOVER_SECRET: SECRET, ...env },
  })
const renderStateProject = (profiles) =>
  renderState({ envFile: STATE_ENV, env: { COMPOSE_PROFILES: profiles, HANDOVER_PG_PASSWORD: 'fixture-not-a-secret' } })

test('GREMION_HANDOVER_PG_URL names handover-postgres and the module APP role, never the server admin', () => {
  const svc = render('handover').services['handover-service']
  assert.ok(svc, 'the handover profile renders handover-service')
  const appUrl = new URL(svc.environment.GREMION_HANDOVER_PG_URL)
  assert.equal(appUrl.hostname, 'handover-postgres')
  assert.equal(appUrl.port, '5432')
  assert.equal(appUrl.pathname, '/postgres', 'the leaf replaces the database name per customer')
  // the role is the lifecycle's: m_<module>_app (packages/tenant-store/src/lifecycle/guards.ts moduleRoles)
  assert.match(readFileSync(join(ROOT, 'packages/tenant-store/src/lifecycle/guards.ts'), 'utf8'), /app: `m_\$\{moduleId\}_app`/)
  assert.equal(decodeURIComponent(appUrl.username), 'm_handover_app')
  assert.equal(decodeURIComponent(appUrl.password), PASSWORD)
  // no second URL, no admin variable: the leaf has no catalogue database and never holds the server admin login
  assert.ok(!/HANDOVER_PG_USER|HANDOVER_PG_PASSWORD|MODULE_PG_ADMIN/.test(JSON.stringify(svc.environment)), 'handover-service carries an admin login')
  assert.deepEqual(Object.keys(svc.environment).filter((k) => k.endsWith('_PG_URL')), ['GREMION_HANDOVER_PG_URL'])
  assert.equal(svc.environment.INTERNAL_HANDOVER_SECRET, SECRET)
})

test('an unset or empty HANDOVER_APP_PASSWORD or INTERNAL_HANDOVER_SECRET fails the render by variable name, with or without the profile, naming no value', () => {
  for (const profiles of ['handover', 'production']) {
    for (const name of ['HANDOVER_APP_PASSWORD', 'INTERNAL_HANDOVER_SECRET']) {
      const env = { [name]: '' }
      assert.throws(
        () => render(profiles, env),
        (err) => {
          assert.match(String(err.message), new RegExp(`required variable ${name} is missing a value`), `${profiles} ${name}`)
          assert.ok(!String(err.message).includes(PASSWORD) && !String(err.message).includes(SECRET), 'the refusal carries a secret value')
          return true
        },
      )
    }
  }
})

test('the handover profile covers both services: the server in the state project and the leaf in the app project', () => {
  const state = renderStateProject('handover')
  assert.ok(state.services['handover-postgres'], 'handover-postgres is rendered by the handover profile')
  assert.ok(!state.services['handover-service'], 'the leaf is not part of the state project')
  const app = render('handover')
  assert.ok(app.services['handover-service'])
  assert.ok(!app.services['handover-postgres'], 'the server is not part of the app project')
  assert.deepEqual(app.services['handover-service'].profiles, ['handover'])
  // without the profile neither renders
  assert.ok(!render('production').services['handover-service'])
  assert.ok(!renderStateProject('production').services['handover-postgres'])
})

test('the app role password and the guard secret reach handover-service only; gremion-ui carries the secret and the URL', () => {
  const r = render('handover')
  for (const [name, svc] of Object.entries(r.services)) {
    const text = JSON.stringify(svc.environment ?? {})
    if (name === 'handover-service') {
      assert.ok(text.includes(encodeURIComponent(PASSWORD)) || text.includes(PASSWORD), 'handover-service lacks its password')
      assert.ok(text.includes(SECRET), 'handover-service lacks its secret')
    } else {
      assert.ok(!text.includes(PASSWORD), `${name} carries the handover app role password`)
      if (name !== 'gremion-ui') assert.ok(!text.includes(SECRET), `${name} carries the handover guard secret`)
    }
  }
  const ui = r.services['gremion-ui'].environment
  assert.equal(ui.INTERNAL_HANDOVER_SECRET, SECRET)
  assert.match(ui.HANDOVER_SERVICE_URL, /^http:\/\/handover-service-[a-z]+:8080$/)
  const leafAliases = Object.values(r.services['handover-service'].networks).flatMap((n) => n?.aliases ?? [])
  assert.ok(leafAliases.includes(new URL(ui.HANDOVER_SERVICE_URL).hostname), 'the URL names the leaf by its colour alias')
})
