// The admin realm repair (ops-realm-repair.ts) against a REAL Keycloak 26.6.1. The realm is created the way
// `gremion-tenant init` creates it, by the provisioner service account from the template document, and the
// repair runs with that same account. Scratch container ops-repair-kc-*, 127.0.0.1 only, removed by name.
// Needs Docker.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { opsRealmFingerprint } from '../../../../../scripts/ops-realm-refusal'
import { KcProvisionApi, type KcTransport } from './kc-admin-api'
import { formerOpsTemplates, opsRealmDrift, opsRealmForeign, repairOpsRealm, wantedOpsRealm } from './ops-realm-repair'

const TEMPLATE = readFileSync(fileURLToPath(new URL('../../../../../../docker/keycloak/realm-export.ops.json', import.meta.url)), 'utf8')
const former = (name: string): string => formerOpsTemplates().find((t) => t.name === name)!.text
const IMAGE = 'quay.io/keycloak/keycloak:26.6.1'
const NAME = `ops-repair-kc-${String(process.pid)}-${randomBytes(3).toString('hex')}`
// A run killed before afterAll leaves a container a later run finds by this label.
const LABEL = 'ops-realm-repair-test'
const STALE_MS = 60 * 60 * 1000
const ORIGIN = 'http://127.0.0.1:3043'
const FINGERPRINT = 'gremion.ops-realm.sha256'
const FRONTEND = 'https://platform.example.org/auth'
const REALM = '/admin/realms/platform'
const PROVISIONER = 'tenant-provisioner'
const ADMIN_PASSWORD = randomBytes(18).toString('hex')

let base = ''
let admin: KcTransport
let provisionerSecret = ''

function docker(args: string[], allowFail = false): string {
  const env = { ...process.env, MSYS_NO_PATHCONV: '1', KC_BOOTSTRAP_ADMIN_USERNAME: 'admin', KC_BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASSWORD }
  const r = spawnSync('docker', args, { encoding: 'utf8', env })
  if (r.status !== 0 && !allowFail) throw new Error(`docker ${args[0]} (status ${String(r.status)}): ${r.error?.message ?? ''} ${(r.stderr || '').slice(-400)}`)
  return (r.stdout || '').trim()
}

/** Remove labelled containers older than STALE_MS: leftovers of killed runs. A concurrent run's is young. */
function sweepStale(): void {
  const ids = docker(['ps', '-aq', '--filter', `label=${LABEL}`], true).split(/\r?\n/).filter(Boolean)
  if (ids.length === 0) return
  for (const line of docker(['inspect', '-f', '{{.Id}} {{.Created}}', ...ids], true).split(/\r?\n/)) {
    const [id, created] = line.split(' ')
    const at = Date.parse(created ?? '')
    if (id && Number.isFinite(at) && Date.now() - at > STALE_MS) docker(['rm', '-f', '-v', id], true)
  }
}

/** The CLI's transport: the token is fetched again on 401/403 (a realm creator gains its rights after the create). */
function transport(form: () => Record<string, string>): KcTransport {
  let cached: string | null = null
  const token = async (): Promise<string> => {
    const res = await fetch(`${base}/realms/master/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams(form()) })
    if (!res.ok) throw new Error(`Keycloak token fetch failed: ${String(res.status)}`)
    return ((await res.json()) as { access_token: string }).access_token
  }
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${cached ?? ''}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return async (method, path, body) => {
    cached ??= await token()
    let res = await send(method, path, body)
    if (res.status === 401 || res.status === 403) {
      cached = await token()
      res = await send(method, path, body)
    }
    if (!res.ok) throw new Error(`Keycloak Admin API error: ${String(res.status)} on ${method} ${path}: ${await res.text()}`)
    if (res.status === 204) return undefined
    const text = await res.text()
    return text ? (JSON.parse(text) as unknown) : undefined
  }
}

const get = async <T>(raw: KcTransport, path: string): Promise<T> => (await raw('GET', path)) as T

interface Realm {
  raw: KcTransport
  kc: KcProvisionApi
}

/** A new realm `platform` from `templateText`, as init's create branch builds the document. */
async function create(templateText: string): Promise<Realm> {
  await admin('DELETE', REALM).catch((e: unknown) => {
    if (!String(e).includes(' 404 ')) throw e
  })
  const raw = transport(() => ({ grant_type: 'client_credentials', client_id: PROVISIONER, client_secret: provisionerSecret }))
  const kc = new KcProvisionApi(raw)
  const doc = JSON.parse(templateText.split('__CONTROL_PANEL_OIDC_CLIENT_SECRET__').join(randomBytes(32).toString('hex'))) as {
    clients: Array<Record<string, unknown>>
    attributes?: Record<string, string>
  }
  const panel = doc.clients.find((c) => c.clientId === 'control-panel')!
  panel.redirectUris = [`${ORIGIN}/*`]
  panel.webOrigins = [ORIGIN]
  panel.attributes = { ...(panel.attributes as Record<string, string>), 'post.logout.redirect.uris': `${ORIGIN}/*` }
  doc.attributes = { ...doc.attributes, [FINGERPRINT]: opsRealmFingerprint(templateText, ORIGIN), frontendUrl: FRONTEND }
  expect(await kc.createRealm(doc as unknown as Record<string, unknown>)).toEqual({ alreadyExisted: false })
  return { raw, kc }
}

const repair = (r: Realm) =>
  repairOpsRealm({
    raw: r.raw,
    kc: r.kc,
    templateText: TEMPLATE,
    origin: ORIGIN,
    stamp: { [FINGERPRINT]: opsRealmFingerprint(TEMPLATE, ORIGIN), frontendUrl: FRONTEND },
    log: () => {},
  })

const want = wantedOpsRealm(TEMPLATE, ORIGIN)
/** Everything that keeps the realm from being equal, with both values, so a failure says why. */
const differences = async (r: Realm) => [...(await opsRealmForeign(r.raw, want)), ...(await opsRealmDrift(r.raw, want))]
/** A repair that is expected to succeed: its refusal carries the names only, so the values are added here. */
const repaired = (r: Realm) =>
  repair(r).catch(async (e: unknown) => {
    throw new Error(`${String(e)}\n${JSON.stringify(await differences(r), null, 2)}`)
  })
const optionalScopes = async (r: Realm) => {
  const of = async (clientId: string) => (await get<{ name: string }[]>(r.raw, `${REALM}/clients/${(await clientOf(r, clientId))!.id}/optional-client-scopes`)).map((s) => s.name).toSorted((a, b) => a.localeCompare(b))
  return { 'control-panel': await of('control-panel'), grafana: await of('grafana') }
}
/** What an import of the present template gives its clients as optional scopes: measured, not assumed. */
let freshOptional: Awaited<ReturnType<typeof optionalScopes>> | undefined
const flowId = async (r: Realm, alias: string): Promise<string> => (await get<{ id: string; alias: string }[]>(r.raw, `${REALM}/authentication/flows`)).find((f) => f.alias === alias)!.id
const executions = (r: Realm, alias: string) =>
  get<{ id: string; providerId?: string; requirement: string }[]>(r.raw, `${REALM}/authentication/flows/${encodeURIComponent(alias)}/executions`)
const setRequirement = async (r: Realm, alias: string, provider: string, requirement: string): Promise<void> => {
  const id = (await executions(r, alias)).find((e) => e.providerId === provider)!.id
  await r.raw('PUT', `${REALM}/authentication/flows/${encodeURIComponent(alias)}/executions`, { id, requirement })
}
const fingerprintOf = async (r: Realm): Promise<string | undefined> => (await get<{ attributes?: Record<string, string> }>(r.raw, REALM)).attributes?.[FINGERPRINT]

const clientOf = async (r: Realm, clientId: string): Promise<{ id: string } | undefined> =>
  (await get<{ id: string; clientId: string }[]>(r.raw, `${REALM}/clients?clientId=${clientId}`)).find((c) => c.clientId === clientId)
const secretOf = async (r: Realm, clientId: string): Promise<string | undefined> =>
  (await get<{ value?: string }>(r.raw, `${REALM}/clients/${(await clientOf(r, clientId))!.id}/client-secret`)).value

beforeAll(async () => {
  sweepStale()
  docker(['run', '-d', '--name', NAME, '--label', LABEL, '-p', '127.0.0.1::8080', '-e', 'KC_BOOTSTRAP_ADMIN_USERNAME', '-e', 'KC_BOOTSTRAP_ADMIN_PASSWORD', IMAGE, 'start-dev'])
  base = `http://127.0.0.1:${docker(['port', NAME, '8080/tcp']).split('\n')[0]!.split(':').pop()!}`
  const deadline = Date.now() + 150_000
  let up = false
  while (!up && Date.now() < deadline) {
    up = await fetch(`${base}/realms/master/.well-known/openid-configuration`).then((r) => r.ok, () => false)
    if (!up) await new Promise((r) => setTimeout(r, 2000))
  }
  if (!up) throw new Error(`Keycloak never answered\n${docker(['logs', '--tail', '25', NAME], true)}`)
  admin = transport(() => ({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: ADMIN_PASSWORD }))
  provisionerSecret = (await new KcProvisionApi(admin).createProvisionerServiceAccount('master', PROVISIONER, ['create-realm'])).clientSecret
}, 300_000)

afterAll(() => {
  docker(['rm', '-f', '-v', NAME], true)
})

/** The names and values of what differs, for the message of a failed case (a realm of this test, no secret in it). */
const named = (all: Awaited<ReturnType<typeof differences>>) => all.map((d) => (typeof d === 'string' ? d : `${d.name}: have ${JSON.stringify(d.have)} want ${JSON.stringify(d.want)}`)).join(' | ')

describe('a realm the present template made', () => {
  it('differs in nothing, after the create and after the second run of init', async () => {
    const r = await create(TEMPLATE)
    await r.kc.configureStepupFlow('platform')
    const left = await differences(r)
    expect(left, named(left)).toEqual([])
    await r.kc.configureStepupFlow('platform')
    const again = await differences(r)
    expect(again, named(again)).toEqual([])
    freshOptional = await optionalScopes(r)
    console.info(`optional client scopes after a create from the template: ${JSON.stringify(freshOptional)}`)
  }, 120_000)
})

describe.each(formerOpsTemplates().map((t) => t.name))('a realm the template %s made', (name) => {
  it('is brought to the present template; the client secret and a user with its password stay; a second run changes nothing', async () => {
    const r = await create(former(name))
    await r.raw('POST', `${REALM}/users`, { username: 'kept-user', enabled: true, credentials: [{ type: 'password', value: randomBytes(24).toString('base64url'), temporary: false }] })
    const userId = (await get<{ id: string }[]>(r.raw, `${REALM}/users?username=kept-user&exact=true`))[0]!.id
    const credentials = async () => (await get<{ id: string; type: string }[]>(r.raw, `${REALM}/users/${userId}/credentials`)).map((c) => `${c.type}:${c.id}`)
    const before = { credentials: await credentials(), secret: await secretOf(r, 'control-panel') }
    expect(before.credentials).toHaveLength(1)
    expect(before.secret).toBeTruthy()

    await expect(repaired(r)).resolves.toMatchObject({ changed: expect.arrayContaining(['realm setting resetPasswordAllowed']) as unknown })
    const left = await differences(r)
    expect(left, named(left)).toEqual([])
    // the two clients hold the optional scopes a create from the present template gives them
    expect(await optionalScopes(r)).toEqual(freshOptional)
    expect(await fingerprintOf(r)).toBe(opsRealmFingerprint(TEMPLATE, ORIGIN))
    expect(await credentials()).toEqual(before.credentials)
    expect(await secretOf(r, 'control-panel')).toBe(before.secret)
    await expect(repaired(r)).resolves.toEqual({ changed: [] })
  }, 120_000)
})

describe('a later template change', () => {
  it('one difference of every kind the repair sets is named and then set back', async () => {
    const r = await create(TEMPLATE)
    await r.kc.configureStepupFlow('platform')
    const secret = await secretOf(r, 'control-panel')
    const panelId = (await clientOf(r, 'control-panel'))!.id
    const panel = `${REALM}/clients/${panelId}`
    const scopes = await get<{ id: string; name: string }[]>(r.raw, `${REALM}/client-scopes`)
    const scope = (name: string): string => scopes.find((s) => s.name === name)!.id
    const mappers = await get<{ id: string; name: string; config: Record<string, string> }[]>(r.raw, `${panel}/protocol-mappers/models`)
    const audience = mappers.find((m) => m.name === 'audience-control-panel')!
    const browser = (await get<{ id: string; alias: string }[]>(r.raw, `${REALM}/authentication/flows`)).find((f) => f.alias === 'browser')!.id
    const loa = (await get<{ providerId?: string; authenticationConfig?: string }[]>(r.raw, `${REALM}/authentication/flows/stepup-2fa/executions`)).find((e) => e.providerId === 'conditional-level-of-authentication')!
    const totp = await get<Record<string, unknown>>(r.raw, `${REALM}/authentication/required-actions/webauthn-register`)

    await r.raw('PUT', REALM, { realm: 'platform', accessTokenLifespan: 3600 })
    await r.raw('PUT', `${REALM}/authentication/required-actions/webauthn-register`, { ...totp, enabled: true })
    await r.raw('PUT', `${REALM}/roles/operator`, { name: 'operator', description: 'changed' })
    await r.raw('PUT', panel, {
      id: panelId,
      clientId: 'control-panel',
      description: 'changed',
      attributes: { 'minimum.acr.value': 'loa1', 'access.token.lifespan': '86400', 'acr.loa.map': '{"loa1":1,"loa2":1}' },
      authenticationFlowBindingOverrides: { browser },
    })
    await r.raw('PUT', `${panel}/protocol-mappers/models/${audience.id}`, { ...audience, config: { ...audience.config, 'id.token.claim': 'true' } })
    await r.raw('DELETE', `${panel}/protocol-mappers/models/${mappers.find((m) => m.name === 'acr')!.id}`)
    await r.raw('POST', `${panel}/protocol-mappers/models`, { name: 'extra', protocol: 'openid-connect', protocolMapper: 'oidc-hardcoded-claim-mapper', config: { 'claim.name': 'extra', 'claim.value': 'x', 'access.token.claim': 'true' } })
    await r.raw('DELETE', `${panel}/default-client-scopes/${scope('email')}`)
    await r.raw('PUT', `${panel}/optional-client-scopes/${scope('web-origins')}`)
    await r.raw('DELETE', `${panel}/scope-mappings/realm`, [await get(r.raw, `${REALM}/roles/operator`)])
    await r.raw('PUT', `${REALM}/authentication/config/${loa.authenticationConfig!}`, { alias: 'stepup-loa2', config: { 'loa-condition-level': '2', 'loa-max-age': '36000' } })
    await r.raw('DELETE', `${REALM}/clients/${(await clientOf(r, 'grafana'))!.id}`)
    await setRequirement(r, 'stepup-2fa second factor', 'auth-otp-form', 'REQUIRED')

    const changed = [
      'realm setting accessTokenLifespan',
      'required action webauthn-register',
      'role operator description',
      'client control-panel description',
      'client control-panel attribute minimum.acr.value',
      'client control-panel attribute access.token.lifespan',
      'client control-panel attribute acr.loa.map',
      'client control-panel flow override browser',
      'client control-panel mapper audience-control-panel',
      'client control-panel mapper acr',
      'client control-panel mapper extra',
      'client control-panel default scope email',
      'client control-panel optional scope web-origins',
      'client control-panel scope mapping operator',
      'flow stepup-2fa/conditional-level-of-authentication: config',
      'flow stepup-2fa second factor/auth-otp-form: requirement',
      'flow stepup-2fa: second factor gate',
      'client grafana',
    ]
    await expect(repaired(r)).resolves.toMatchObject({ changed: expect.arrayContaining(changed) as unknown })
    const left = await differences(r)
    expect(left, named(left)).toEqual([])
    expect(await secretOf(r, 'control-panel')).toBe(secret)
    expect(await secretOf(r, 'grafana')).toBeTruthy()
  }, 120_000)
})

describe('the sign-in flow', () => {
  it('that is missing as a whole is built again, equal to the template', async () => {
    const r = await create(TEMPLATE)
    await r.kc.configureStepupFlow('platform')
    // Keycloak does not delete the flow a realm signs in with.
    await r.raw('PUT', REALM, { realm: 'platform', browserFlow: 'browser' })
    await r.raw('DELETE', `${REALM}/authentication/flows/${await flowId(r, 'browser-stepup')}`)
    await expect(repaired(r)).resolves.toMatchObject({ changed: expect.arrayContaining(['flow browser-stepup: missing']) as unknown })
    const left = await differences(r)
    expect(left, named(left)).toEqual([])
  }, 120_000)

  it('with a difference the repair does not set is refused by name with the settings as they were', async () => {
    const r = await create(TEMPLATE)
    await r.kc.configureStepupFlow('platform')
    await r.raw('PUT', REALM, { realm: 'platform', accessTokenLifespan: 3600 })
    await setRequirement(r, 'browser-stepup', 'auth-cookie', 'REQUIRED')
    const snapshot = async () => ({ realm: await get(r.raw, REALM), flow: await executions(r, 'browser-stepup') })
    const before = await snapshot()
    await expect(repair(r)).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringContaining('flow browser-stepup/auth-cookie: requirement') as unknown })
    expect(await snapshot()).toEqual(before)
  }, 120_000)
})

describe('a role of Keycloak made composite', () => {
  it('is refused by name', async () => {
    const r = await create(TEMPLATE)
    await r.kc.configureStepupFlow('platform')
    const operator = await get(r.raw, `${REALM}/roles/operator`)
    await r.raw('POST', `${REALM}/roles/offline_access/composites`, [operator])
    await r.raw('PUT', REALM, { realm: 'platform', accessTokenLifespan: 3600 })
    await expect(repair(r)).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringContaining('role offline_access is composite') as unknown })
  }, 120_000)
})

describe('a realm that holds a client the template does not describe', () => {
  it('is refused by name with its settings, clients and fingerprint as they were', async () => {
    const r = await create(TEMPLATE)
    await r.kc.configureStepupFlow('platform')
    await r.raw('PUT', REALM, { realm: 'platform', accessTokenLifespan: 3600 })
    await r.raw('POST', `${REALM}/clients`, { clientId: 'other-app' })
    const snapshot = async () => ({ realm: await get(r.raw, REALM), clients: await get(r.raw, `${REALM}/clients`) })
    const before = await snapshot()
    await expect(repair(r)).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringContaining('client other-app') as unknown })
    expect(await snapshot()).toEqual(before)
  }, 120_000)
})
