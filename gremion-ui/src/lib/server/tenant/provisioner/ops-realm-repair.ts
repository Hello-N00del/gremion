// Brings an existing admin realm (`platform`) that an earlier release's template made up to the present
// realm-export.ops.json, for `gremion-tenant init` on the pooled stack (tenant-provision.ts, ensureOpsRealm).
//
// Order of work:
//   1. read-only: what the realm holds that the template does not describe (another client or realm role,
//      an identity provider, ...), and what differs in the sign-in flow that the step-up setup does not set.
//      The repair names these and changes nothing.
//   2. read-only: what differs from the template, by name. Every name is logged here, before the first
//      write: a run that stops half way has said what it was about to overwrite.
//   3. write what the template says: required actions, realm roles, the step-up flow, the realm settings,
//      the template's clients. Users, credentials and client secrets are not written.
//   4. read everything again. The realm is stamped with the template's fingerprint only when nothing differs.
//
// Every key of the template is one this file knows; an unknown one stops the repair, so that a later
// template cannot be reported as applied while a part of it was never looked at.
//
// Only a realm that an earlier template made is brought up to date (formerOpsTemplates): a realm stamped by
// a template this release does not know may be a newer one, which this release would set back.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ProvisioningError } from '@gremion/provisioning'
import { stepup2faGateProblem, type FlowExecRep, type KcProvisionApi, type KcTransport } from './kc-admin-api'

/**
 * Realm settings the template may state and the repair sets. The OTP policy, and the levels and ages of the
 * sign-in flow's two level conditions, are also written by configureStepupFlow (kc-admin-api.ts) on every
 * init: a template that changes one of them needs the same change there.
 */
const SETTINGS = [
  'displayName', 'enabled', 'sslRequired', 'registrationAllowed', 'rememberMe', 'loginWithEmailAllowed', 'duplicateEmailsAllowed',
  'resetPasswordAllowed', 'editUsernameAllowed', 'verifyEmail', 'bruteForceProtected', 'permanentLockout', 'maxFailureWaitSeconds',
  'minimumQuickLoginWaitSeconds', 'waitIncrementSeconds', 'quickLoginCheckMilliSeconds', 'maxDeltaTimeSeconds', 'failureFactor',
  'defaultSignatureAlgorithm', 'accessTokenLifespan', 'ssoSessionIdleTimeout', 'ssoSessionMaxLifespan', 'internationalizationEnabled',
  'supportedLocales', 'defaultLocale', 'eventsEnabled', 'eventsExpiration', 'adminEventsEnabled', 'adminEventsDetailsEnabled',
  'otpPolicyType', 'otpPolicyAlgorithm', 'otpPolicyDigits', 'otpPolicyPeriod', 'otpPolicyLookAheadWindow', 'otpPolicyInitialCounter',
  'passwordPolicy', 'browserFlow',
]
/** The template's other top-level keys: `realm` is the realm's name, the rest are read section by section. */
const SECTIONS = ['realm', 'requiredActions', 'roles', 'clients', 'scopeMappings', 'users', 'attributes', 'authenticationFlows', 'authenticatorConfig']

const CLIENT_FIELDS = ['name', 'description', 'enabled', 'protocol', 'publicClient', 'standardFlowEnabled', 'implicitFlowEnabled', 'directAccessGrantsEnabled', 'serviceAccountsEnabled', 'redirectUris', 'webOrigins', 'fullScopeAllowed']
/** `secret` belongs to the install: it is never read into the wanted realm and never sent. */
const CLIENT_KEYS = [...CLIENT_FIELDS, 'clientId', 'secret', 'attributes', 'defaultClientScopes', 'protocolMappers']
/** Client switches the template leaves off by not naming them. */
const CLIENT_OFF = ['bearerOnly', 'authorizationServicesEnabled']
/** Client attributes the template leaves at Keycloak's default by not naming them: '' removes an override. */
const CLIENT_UNSET_ATTRIBUTES: Readonly<Record<string, string>> = {
  'oauth2.device.authorization.grant.enabled': 'false',
  'oidc.ciba.grant.enabled': 'false',
  'standard.token.exchange.enabled': 'false',
  'access.token.lifespan': '',
  'client.session.idle.timeout': '',
  'client.session.max.lifespan': '',
  // A client's own map is read instead of the realm's: the template states the realm's only.
  'acr.loa.map': '',
}
/** The clients Keycloak itself puts into every realm but `master`. */
const BUILTIN_CLIENTS = ['account', 'account-console', 'admin-cli', 'broker', 'realm-management', 'security-admin-console']
const BUILTIN_ROLES = ['offline_access', 'uma_authorization']

/**
 * Settings an earlier template stated and the present one does not. The repair leaves them as the realm
 * has them; a new entry here needs a reason (ops-realm-repair.test.ts compares this list with the fixtures).
 */
export const KEPT_FORMER_SETTINGS: Readonly<Record<string, string>> = {
  revokeRefreshToken: 'a realm that has it on hands out each refresh token once, which is the stricter value',
  refreshTokenMaxReuse: 'belongs to revokeRefreshToken; 0 is its strictest value',
}

/** The folder beside this file that holds every template this release knows as earlier than its own. */
const FORMER_DIR = join(dirname(fileURLToPath(import.meta.url)), 'ops-realm-former')

/**
 * Those templates, byte for byte: the fingerprint a realm carries is taken over a template and its panel
 * origin, so the text is needed and not a hash of it. A release that changes realm-export.ops.json adds the
 * one it replaces here (ops-realm-repair.test.ts fails until it does).
 */
export function formerOpsTemplates(): { name: string; text: string }[] {
  return readdirSync(FORMER_DIR)
    .toSorted()
    .map((file) => ({ name: file.replace(/^realm-export\.ops\./, '').replace(/\.json$/, ''), text: readFileSync(join(FORMER_DIR, file), 'utf-8') }))
}

type Rep = Record<string, unknown>

/** One difference from the template: its name, and both values for a test failure. Never a secret. */
interface Drift {
  name: string
  have?: unknown
  want?: unknown
}

interface Mapper {
  name: string
  protocol: string
  protocolMapper: string
  consentRequired: boolean
  config: Record<string, string>
}

interface WantedClient {
  clientId: string
  fields: Rep
  attributes: Record<string, string>
  mappers: Mapper[]
  defaultScopes: string[]
  roles: string[]
}

interface FlowNode {
  key: string
  isFlow: boolean
  requirement: string
  priority: number
  config?: Record<string, string> | undefined
  children: FlowNode[]
}

interface WantedRealm {
  realm: string
  settings: Rep
  attributes: Record<string, string>
  actions: { alias: string; enabled: boolean; defaultAction: boolean }[]
  roles: { name: string; description: string }[]
  clients: WantedClient[]
  flow: FlowNode[]
  providers: string[]
  subflows: string[]
}

const refuse = (message: string): ProvisioningError => new ProvisioningError('PRECONDITION', message)
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
const object = (v: unknown): Rep => (v !== null && typeof v === 'object' ? (v as Rep) : {})
const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const seg = encodeURIComponent

function known(what: string, value: unknown, keys: readonly string[]): Rep {
  const rep = object(value)
  const unknown = Object.keys(rep).filter((k) => !keys.includes(k))
  if (unknown.length > 0) throw refuse(`the admin realm repair does not know the ${what} key(s) ${unknown.join(', ')} of realm-export.ops.json`)
  return rep
}

/** The realm `templateText` describes for this panel origin: the same document init creates it from. */
export function wantedOpsRealm(templateText: string, origin: string): WantedRealm {
  const doc = known('top-level', JSON.parse(templateText), [...SETTINGS, ...SECTIONS])
  if (list(doc.users).length > 0) throw refuse('the admin realm repair does not know how to apply users from realm-export.ops.json')

  const scopeRoles = new Map<string, string[]>()
  for (const raw of list(doc.scopeMappings)) {
    const m = known('scope mapping', raw, ['client', 'roles'])
    scopeRoles.set(String(m.client), list<string>(m.roles))
  }

  const clients = list(doc.clients).map((raw): WantedClient => {
    const c = known('client', raw, CLIENT_KEYS)
    const clientId = String(c.clientId)
    const fields: Rep = {}
    for (const k of CLIENT_FIELDS) if (k in c) fields[k] = c[k]
    const attributes = { ...(c.attributes as Record<string, string> | undefined) }
    if (clientId === 'control-panel') {
      fields.redirectUris = [`${origin}/*`]
      fields.webOrigins = [origin]
      attributes['post.logout.redirect.uris'] = `${origin}/*`
    }
    const mappers = list(c.protocolMappers).map((p): Mapper => {
      const m = known('protocol mapper', p, ['name', 'protocol', 'protocolMapper', 'consentRequired', 'config'])
      return { name: String(m.name), protocol: String(m.protocol), protocolMapper: String(m.protocolMapper), consentRequired: m.consentRequired === true, config: { ...(m.config as Record<string, string>) } }
    })
    return { clientId, fields, attributes, mappers, defaultScopes: list<string>(c.defaultClientScopes), roles: scopeRoles.get(clientId) ?? [] }
  })
  const strays = [...scopeRoles.keys()].filter((id) => !clients.some((c) => c.clientId === id))
  if (strays.length > 0) throw refuse(`the admin realm repair does not know the scope mapping(s) for ${strays.join(', ')}: no such client in realm-export.ops.json`)

  const roles = list(known('role section', doc.roles, ['realm']).realm).map((raw) => {
    const r = known('realm role', raw, ['name', 'description'])
    return { name: String(r.name), description: text(r.description) }
  })
  const actions = list(doc.requiredActions).map((raw) => {
    const a = known('required action', raw, ['alias', 'name', 'providerId', 'enabled', 'defaultAction', 'priority', 'config'])
    // name, providerId, priority and config are Keycloak's registration details: not set by the repair.
    return { alias: String(a.alias), enabled: a.enabled === true, defaultAction: a.defaultAction === true }
  })

  const configs = new Map(
    list(doc.authenticatorConfig).map((raw) => {
      const c = known('authenticator config', raw, ['alias', 'config'])
      return [String(c.alias), c.config as Record<string, string>] as const
    }),
  )
  const flows = new Map(
    list(doc.authenticationFlows).map((raw) => {
      const f = known('authentication flow', raw, ['alias', 'description', 'providerId', 'topLevel', 'builtIn', 'authenticationExecutions'])
      return [String(f.alias), list(f.authenticationExecutions)] as const
    }),
  )
  const providers = new Set<string>()
  const subflows = new Set<string>()
  const usedConfigs = new Set<string>()
  const tree = (alias: string): FlowNode[] =>
    (flows.get(alias) ?? []).map((raw): FlowNode => {
      // `autheticatorFlow` is Keycloak's own misspelling in its exports.
      const e = known('flow execution', raw, ['authenticator', 'authenticatorFlow', 'autheticatorFlow', 'requirement', 'priority', 'userSetupAllowed', 'flowAlias', 'authenticatorConfig'])
      const isFlow = e.authenticatorFlow === true
      const key = String(isFlow ? e.flowAlias : e.authenticator)
      ;(isFlow ? subflows : providers).add(key)
      if (typeof e.authenticatorConfig === 'string') usedConfigs.add(e.authenticatorConfig)
      const config = typeof e.authenticatorConfig === 'string' ? configs.get(e.authenticatorConfig) : undefined
      return { key, isFlow, requirement: String(e.requirement), priority: Number(e.priority), config, children: isFlow ? tree(key) : [] }
    })

  // The flows compared are the ones the sign-in flow reaches: anything else would go unlooked at.
  if (doc.browserFlow !== 'browser-stepup') throw refuse(`the admin realm repair does not know a sign-in flow other than browser-stepup, and realm-export.ops.json names ${text(doc.browserFlow) || 'none'}`)
  const flow = tree('browser-stepup')
  const unread = [...[...flows.keys()].filter((a) => a !== 'browser-stepup' && !subflows.has(a)), ...[...configs.keys()].filter((a) => !usedConfigs.has(a))]
  if (unread.length > 0) throw refuse(`the admin realm repair does not know what ${unread.join(', ')} of realm-export.ops.json is for: the sign-in flow never reaches it`)

  const settings: Rep = {}
  for (const k of SETTINGS) if (k in doc) settings[k] = doc[k]
  return { realm: String(doc.realm), settings, attributes: { ...(doc.attributes as Record<string, string>) }, actions, roles, clients, flow, providers: [...providers], subflows: [...subflows] }
}

// ── comparing ───────────────────────────────────────────────────────────────

/** A value in a form that compares: lists as sets, object keys sorted. */
function comparable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(comparable).toSorted().join(',')}]`
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v as Rep).toSorted().map((k) => `${JSON.stringify(k)}:${comparable((v as Rep)[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'absent'
}

/** A password policy is a conjunction: the clauses in any order, and `x(undefined)` is how the console writes `x`. */
const policyClauses = (v: unknown): string[] => text(v).split(' and ').map((c) => c.trim().replace('(undefined)', ''))

const sameSetting = (key: string, have: unknown, want: unknown): boolean =>
  key === 'passwordPolicy' ? comparable(policyClauses(have)) === comparable(policyClauses(want)) : comparable(have) === comparable(want)

interface Api {
  get<T>(path: string): Promise<T>
  send(method: string, path: string, body?: unknown): Promise<unknown>
}

function api(raw: KcTransport, realm: string): Api {
  const base = `/admin/realms/${seg(realm)}`
  return {
    get: async <T>(path: string) => (await raw('GET', `${base}${path}`)) as T,
    send: (method, path, body) => raw(method, `${base}${path}`, body),
  }
}

const readList = async (kc: Api, path: string): Promise<Rep[]> => list<Rep>(await kc.get(path))

/** What the realm holds that the template does not describe, or lacks and the repair cannot make. Reads only. */
export async function opsRealmForeign(raw: KcTransport, want: WantedRealm): Promise<Drift[]> {
  const kc = api(raw, want.realm)
  const out: Drift[] = []
  const add = (name: string): void => void out.push({ name })

  const clients = await readList(kc, '/clients')
  const wanted = want.clients.map((c) => c.clientId)
  for (const c of clients) if (![...wanted, ...BUILTIN_CLIENTS].includes(String(c.clientId))) add(`client ${String(c.clientId)}`)
  // Without it the panel's secret file would no longer match: the repair cannot make this client again.
  if (!clients.some((c) => c.clientId === 'control-panel')) add('client control-panel is missing')

  const rep = object(await kc.get(''))
  const defaultRole = text(object(rep.defaultRole).name) || `default-roles-${want.realm}`
  const templateRoles = want.roles.map((r) => r.name)
  for (const r of await readList(kc, '/roles')) {
    const name = String(r.name)
    if (templateRoles.includes(name)) {
      if (r.composite === true) add(`role ${name} is composite`)
    } else if (BUILTIN_ROLES.includes(name)) {
      if (r.composite === true) add(`role ${name} is composite`)
    } else if (name !== defaultRole) add(`realm role ${name}`)
  }
  // Every user holds the default role and, through it, whatever its members hold in turn. The realm's own
  // two roles are checked above; a composite account role (manage-account is one) is followed.
  const account = clients.find((c) => c.clientId === 'account')?.id
  const held = await readList(kc, `/roles/${seg(defaultRole)}/composites`)
  const followed = new Set<unknown>()
  for (let i = 0; i < held.length; i++) {
    const r = held[i]!
    const builtin = r.clientRole === true ? r.containerId === account : BUILTIN_ROLES.includes(String(r.name))
    if (!builtin) add(`default role holds ${String(r.name)}`)
    else if (r.clientRole === true && r.composite === true && !followed.has(r.id)) {
      followed.add(r.id)
      held.push(...(await readList(kc, `/roles-by-id/${seg(String(r.id))}/composites`)))
    }
  }

  for (const p of await readList(kc, '/identity-provider/instances')) add(`identity provider ${String(p.alias)}`)
  for (const g of await readList(kc, '/default-groups')) add(`default group ${String(g.name)}`)
  for (const f of await readList(kc, '/components?type=org.keycloak.storage.UserStorageProvider')) add(`user federation ${String(f.name)}`)

  const scopes = (await readList(kc, '/client-scopes')).map((s) => String(s.name))
  for (const name of new Set(want.clients.flatMap((c) => c.defaultScopes))) if (!scopes.includes(name)) add(`client scope ${name} is missing`)

  const actions = (await readList(kc, '/authentication/required-actions')).map((a) => String(a.alias))
  for (const a of want.actions) if (a.enabled && !actions.includes(a.alias)) add(`required action ${a.alias} is not registered`)

  if ((await readList(kc, '/authentication/flows')).some((f) => f.alias === 'browser-stepup')) {
    for (const row of await readList(kc, '/authentication/flows/browser-stepup/executions')) {
      if (row.authenticationFlow === true) {
        if (!want.subflows.includes(String(row.displayName))) add(`flow subflow ${String(row.displayName)}`)
      } else if (!want.providers.includes(String(row.providerId))) add(`flow execution ${String(row.providerId)}`)
    }
  }
  return out
}

interface LiveNode {
  key: string
  isFlow: boolean
  requirement: string
  configId?: string | undefined
  children: LiveNode[]
}

/** The tree behind Keycloak's flattened execution list (`level` is the depth). */
function liveTree(rows: Rep[]): LiveNode[] {
  const top: LiveNode[] = []
  const parents: LiveNode[][] = [top]
  for (const row of rows) {
    const level = Number(row.level ?? 0)
    const isFlow = row.authenticationFlow === true
    const node: LiveNode = {
      key: String(isFlow ? row.displayName : row.providerId),
      isFlow,
      requirement: String(row.requirement),
      configId: typeof row.authenticationConfig === 'string' ? row.authenticationConfig : undefined,
      children: [],
    }
    parents[level]?.push(node)
    parents[level + 1] = node.children
  }
  return top
}

async function compareFlow(kc: Api, alias: string, want: FlowNode[], live: LiveNode[], out: Drift[]): Promise<void> {
  const unused = new Set(live)
  const matched: { priority: number; at: number }[] = []
  for (const w of want) {
    const l = live.find((x) => unused.has(x) && x.key === w.key && x.isFlow === w.isFlow)
    if (!l) {
      out.push({ name: `flow ${alias}/${w.key}: missing`, want: w.requirement })
      continue
    }
    unused.delete(l)
    matched.push({ priority: w.priority, at: live.indexOf(l) })
    if (l.requirement !== w.requirement) out.push({ name: `flow ${alias}/${w.key}: requirement`, have: l.requirement, want: w.requirement })
    const config = l.configId ? object((await kc.get<Rep>(`/authentication/config/${seg(l.configId)}`)).config) : undefined
    if (comparable(config) !== comparable(w.config)) out.push({ name: `flow ${alias}/${w.key}: config`, have: config, want: w.config })
    if (w.isFlow) await compareFlow(kc, w.key, w.children, l.children, out)
  }
  for (const l of unused) out.push({ name: `flow ${alias}/${l.key}: not in the template`, have: l.requirement })
  // Two executions of one priority have no order the template states.
  if (matched.some((a) => matched.some((b) => a.priority < b.priority && a.at > b.at))) out.push({ name: `flow ${alias}: order` })
}

/** What Keycloak 26.6 adds to the config of a mapper that leaves it out (measured on a created realm). Any other value there is a difference. */
const MAPPER_DEFAULTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'oidc-acr-mapper': { 'userinfo.token.claim': 'true' },
  'oidc-audience-mapper': { 'userinfo.token.claim': 'false' },
}

const sameMapper = (have: Rep, want: Mapper): boolean =>
  have.protocol === want.protocol && have.protocolMapper === want.protocolMapper && (have.consentRequired === true) === want.consentRequired &&
  comparable({ ...MAPPER_DEFAULTS[want.protocolMapper], ...object(have.config) }) === comparable({ ...MAPPER_DEFAULTS[want.protocolMapper], ...want.config })

/** The client attributes to write: the template's, and an override the template leaves unset. */
function attributeDrift(have: Rep, want: WantedClient): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(want.attributes)) if (have[k] !== v) out[k] = v
  for (const [k, v] of Object.entries(CLIENT_UNSET_ATTRIBUTES)) {
    if (!(k in want.attributes) && have[k] !== undefined && have[k] !== '' && have[k] !== v) out[k] = v
  }
  return out
}

interface ScopeRef {
  id: string
  name: string
}

interface LiveClient {
  id: string
  rep: Rep
  mappers: Rep[]
  defaultScopes: ScopeRef[]
  optionalScopes: ScopeRef[]
  realmRoles: Rep[]
  clientRoles: { client: string; id: string; mappings: Rep[] }[]
}

async function readClient(kc: Api, clientId: string): Promise<LiveClient | undefined> {
  const rep = (await readList(kc, `/clients?clientId=${seg(clientId)}`)).find((c) => c.clientId === clientId)
  if (!rep) return undefined
  const at = `/clients/${seg(String(rep.id))}`
  const mappings = object(await kc.get(`${at}/scope-mappings`))
  return {
    id: String(rep.id),
    rep,
    mappers: await readList(kc, `${at}/protocol-mappers/models`),
    defaultScopes: list<ScopeRef>(await kc.get(`${at}/default-client-scopes`)),
    optionalScopes: list<ScopeRef>(await kc.get(`${at}/optional-client-scopes`)),
    realmRoles: list<Rep>(mappings.realmMappings),
    clientRoles: Object.values(object(mappings.clientMappings)) as LiveClient['clientRoles'],
  }
}

/** The optional scopes a client may hold: the ones the realm gives every new client, minus its default ones. */
const strayOptional = (live: LiveClient, want: WantedClient, realmOptional: readonly string[]): ScopeRef[] =>
  live.optionalScopes.filter((s) => !realmOptional.includes(s.name) || want.defaultScopes.includes(s.name))

const realmOptionalScopes = async (kc: Api): Promise<string[]> => (await readList(kc, '/default-optional-client-scopes')).map((s) => String(s.name))

function compareClient(live: LiveClient, want: WantedClient, realmOptional: readonly string[], out: Drift[]): void {
  const id = `client ${want.clientId}`
  for (const [k, v] of Object.entries(want.fields)) if (comparable(live.rep[k]) !== comparable(v)) out.push({ name: `${id} ${k}`, have: live.rep[k], want: v })
  for (const k of CLIENT_OFF) if (live.rep[k] === true && want.fields[k] !== true) out.push({ name: `${id} ${k}`, have: true, want: false })
  const attributes = object(live.rep.attributes)
  for (const [k, v] of Object.entries(attributeDrift(attributes, want))) out.push({ name: `${id} attribute ${k}`, have: attributes[k], want: v })
  for (const k of Object.keys(object(live.rep.authenticationFlowBindingOverrides))) out.push({ name: `${id} flow override ${k}` })

  for (const m of want.mappers) {
    const have = live.mappers.find((x) => x.name === m.name)
    if (!have || !sameMapper(have, m)) out.push({ name: `${id} mapper ${m.name}`, have: have && { ...have, id: undefined }, want: m })
  }
  for (const have of live.mappers) if (!want.mappers.some((m) => m.name === have.name)) out.push({ name: `${id} mapper ${String(have.name)}`, have: have.protocolMapper })

  const defaults = live.defaultScopes.map((s) => s.name)
  for (const s of want.defaultScopes) if (!defaults.includes(s)) out.push({ name: `${id} default scope ${s}`, have: defaults, want: want.defaultScopes })
  for (const s of defaults) if (!want.defaultScopes.includes(s)) out.push({ name: `${id} default scope ${s}`, have: defaults, want: want.defaultScopes })
  for (const s of strayOptional(live, want, realmOptional)) out.push({ name: `${id} optional scope ${s.name}`, want: realmOptional })

  const roles = live.realmRoles.map((r) => String(r.name))
  for (const r of want.roles) if (!roles.includes(r)) out.push({ name: `${id} scope mapping ${r}`, have: roles, want: want.roles })
  for (const r of roles) if (!want.roles.includes(r)) out.push({ name: `${id} scope mapping ${r}`, have: roles, want: want.roles })
  for (const c of live.clientRoles) out.push({ name: `${id} scope mapping of client ${c.client}`, have: c.mappings.map((r) => r.name) })
}

/** The rows under the `stepup-2fa` subflow in Keycloak's flattened list. */
function secondFactorRows(rows: Rep[]): FlowExecRep[] {
  const at = rows.findIndex((r) => r.authenticationFlow === true && r.displayName === 'stepup-2fa')
  if (at < 0) return []
  const rest = rows.slice(at + 1)
  const end = rest.findIndex((r) => Number(r.level ?? 0) <= Number(rows[at]!.level ?? 0))
  return (end < 0 ? rest : rest.slice(0, end)) as FlowExecRep[]
}

/** How the realm differs from the template, in what the repair sets. Reads only. */
export async function opsRealmDrift(raw: KcTransport, want: WantedRealm): Promise<Drift[]> {
  const kc = api(raw, want.realm)
  const out: Drift[] = []

  const rep = object(await kc.get(''))
  for (const [k, v] of Object.entries(want.settings)) if (!sameSetting(k, rep[k], v)) out.push({ name: `realm setting ${k}`, have: rep[k], want: v })
  const attributes = object(rep.attributes)
  for (const [k, v] of Object.entries(want.attributes)) if (attributes[k] !== v) out.push({ name: `realm attribute ${k}`, have: attributes[k], want: v })

  for (const a of await readList(kc, '/authentication/required-actions')) {
    const w = want.actions.find((x) => x.alias === a.alias) ?? { enabled: false, defaultAction: false }
    if ((a.enabled === true) !== w.enabled || (a.defaultAction === true) !== w.defaultAction) {
      out.push({ name: `required action ${String(a.alias)}`, have: { enabled: a.enabled, defaultAction: a.defaultAction }, want: { enabled: w.enabled, defaultAction: w.defaultAction } })
    }
  }

  const roles = await readList(kc, '/roles')
  for (const w of want.roles) {
    const have = roles.find((r) => r.name === w.name)
    if (!have) out.push({ name: `role ${w.name}` })
    else if (text(have.description) !== w.description) out.push({ name: `role ${w.name} description`, have: have.description, want: w.description })
  }

  const realmOptional = await realmOptionalScopes(kc)
  for (const w of want.clients) {
    const live = await readClient(kc, w.clientId)
    if (live) compareClient(live, w, realmOptional, out)
    else out.push({ name: `client ${w.clientId}` })
  }

  if ((await readList(kc, '/authentication/flows')).some((f) => f.alias === 'browser-stepup')) {
    const rows = await readList(kc, '/authentication/flows/browser-stepup/executions')
    await compareFlow(kc, 'browser-stepup', want.flow, liveTree(rows), out)
    // The same rule reconcile holds every realm to, on top of the comparison with the template.
    const gate = stepup2faGateProblem(secondFactorRows(rows))
    if (gate) out.push({ name: 'flow stepup-2fa: second factor gate', have: gate })
  } else out.push({ name: 'flow browser-stepup: missing' })
  return out
}

// The step-up setup (configureStepupFlow) is the only writer of the sign-in flow. It builds a flow that is
// missing as a whole, writes the two level settings and brings the second factor step to its shape.
const OLD_OTP_FORM = 'flow stepup-2fa/auth-otp-form: not in the template'
const NO_SECOND_FACTOR = 'flow stepup-2fa/stepup-2fa second factor: missing'
const FLOW_DIFFERENCES_SET: readonly string[] = [
  'flow browser-stepup: missing',
  'flow stepup-1fa/conditional-level-of-authentication: config',
  'flow stepup-2fa/conditional-level-of-authentication: config',
  'flow stepup-2fa: second factor gate',
  'flow stepup-2fa/stepup-2fa second factor: requirement',
  NO_SECOND_FACTOR,
  OLD_OTP_FORM,
  'flow stepup-2fa second factor: order',
  ...['auth-otp-form', 'deny-access-authenticator'].flatMap((p) => [`flow stepup-2fa second factor/${p}: requirement`, `flow stepup-2fa second factor/${p}: missing`]),
]

/** The differences of the sign-in flow that the repair would write around: nothing sets them. */
function flowNotSet(drift: readonly Drift[]): Drift[] {
  // A second factor subflow that is gone is built only in place of an OTP form of the earlier shape.
  const oldForm = drift.some((d) => d.name === OLD_OTP_FORM)
  return drift.filter((d) => d.name.startsWith('flow ') && (!FLOW_DIFFERENCES_SET.includes(d.name) || (d.name === NO_SECOND_FACTOR && !oldForm)))
}

// ── writing ─────────────────────────────────────────────────────────────────

async function applyActions(kc: Api, want: WantedRealm): Promise<void> {
  // Keycloak's action PUT replaces the stored action, so the live one is sent back with the two switches set.
  for (const a of await readList(kc, '/authentication/required-actions')) {
    const w = want.actions.find((x) => x.alias === a.alias) ?? { enabled: false, defaultAction: false }
    if ((a.enabled === true) !== w.enabled || (a.defaultAction === true) !== w.defaultAction) {
      await kc.send('PUT', `/authentication/required-actions/${seg(String(a.alias))}`, { ...a, enabled: w.enabled, defaultAction: w.defaultAction })
    }
  }
}

async function applyRoles(kc: Api, want: WantedRealm): Promise<void> {
  const roles = await readList(kc, '/roles')
  for (const w of want.roles) {
    const have = roles.find((r) => r.name === w.name)
    if (!have) await kc.send('POST', '/roles', w)
    else if (text(have.description) !== w.description) await kc.send('PUT', `/roles/${seg(w.name)}`, w)
  }
}

async function applySettings(kc: Api, want: WantedRealm): Promise<void> {
  // A partial representation: a full one read back and sent again fails on Keycloak 26.
  const rep = object(await kc.get(''))
  const body: Rep = {}
  for (const [k, v] of Object.entries(want.settings)) if (!sameSetting(k, rep[k], v)) body[k] = v
  // Keycloak reads OTP policy fields only from a request that names the policy's type: one change sends all.
  if (Object.keys(body).some((k) => k.startsWith('otpPolicy'))) {
    for (const [k, v] of Object.entries(want.settings)) if (k.startsWith('otpPolicy')) body[k] = v
  }
  const attributes = object(rep.attributes)
  if (Object.entries(want.attributes).some(([k, v]) => attributes[k] !== v)) body.attributes = { ...attributes, ...want.attributes }
  if (Object.keys(body).length > 0) await kc.send('PUT', '', { realm: want.realm, ...body })
}

async function applyClient(kc: Api, want: WantedClient, realmOptional: readonly string[]): Promise<void> {
  let live = await readClient(kc, want.clientId)
  if (!live) {
    // Keycloak generates the secret, as it does when the realm is created from the template.
    await kc.send('POST', '/clients', { clientId: want.clientId, ...want.fields, attributes: want.attributes, protocolMappers: want.mappers, defaultClientScopes: want.defaultScopes })
    live = await readClient(kc, want.clientId)
    if (!live) throw refuse(`client ${want.clientId} is not there after it was created`)
  }
  const at = `/clients/${seg(live.id)}`

  const patch: Rep = {}
  for (const [k, v] of Object.entries(want.fields)) if (comparable(live.rep[k]) !== comparable(v)) patch[k] = v
  for (const k of CLIENT_OFF) if (live.rep[k] === true && want.fields[k] !== true) patch[k] = false
  const attributes = object(live.rep.attributes)
  const changed = attributeDrift(attributes, want)
  if (Object.keys(changed).length > 0) {
    // Merged over what is there, except anything Keycloak files under a secret.
    patch.attributes = { ...Object.fromEntries(Object.entries(attributes).filter(([k]) => !k.includes('secret'))), ...changed }
  }
  const overrides = Object.keys(object(live.rep.authenticationFlowBindingOverrides))
  if (overrides.length > 0) patch.authenticationFlowBindingOverrides = Object.fromEntries(overrides.map((k) => [k, '']))
  // A partial client representation: Keycloak leaves what is not sent, the secret included.
  if (Object.keys(patch).length > 0) await kc.send('PUT', at, { id: live.id, clientId: want.clientId, ...patch })

  for (const m of want.mappers) {
    const have = live.mappers.find((x) => x.name === m.name)
    if (!have) await kc.send('POST', `${at}/protocol-mappers/models`, m)
    else if (!sameMapper(have, m)) await kc.send('PUT', `${at}/protocol-mappers/models/${seg(String(have.id))}`, { id: have.id, ...m })
  }
  for (const have of live.mappers) {
    if (!want.mappers.some((m) => m.name === have.name)) await kc.send('DELETE', `${at}/protocol-mappers/models/${seg(String(have.id))}`)
  }

  // Optional first: Keycloak does not move an assigned scope from one kind to the other.
  for (const s of strayOptional(live, want, realmOptional)) await kc.send('DELETE', `${at}/optional-client-scopes/${seg(s.id)}`)
  for (const s of live.defaultScopes) if (!want.defaultScopes.includes(s.name)) await kc.send('DELETE', `${at}/default-client-scopes/${seg(s.id)}`)
  const scopes = list<ScopeRef>(await kc.get('/client-scopes'))
  for (const name of want.defaultScopes) {
    if (live.defaultScopes.some((s) => s.name === name)) continue
    const scope = scopes.find((s) => s.name === name)
    if (scope) await kc.send('PUT', `${at}/default-client-scopes/${seg(scope.id)}`)
  }

  const missing = want.roles.filter((r) => !live.realmRoles.some((x) => x.name === r))
  if (missing.length > 0) {
    const reps: unknown[] = []
    for (const name of missing) reps.push(await kc.get(`/roles/${seg(name)}`))
    await kc.send('POST', `${at}/scope-mappings/realm`, reps)
  }
  const extra = live.realmRoles.filter((r) => !want.roles.includes(String(r.name)))
  if (extra.length > 0) await kc.send('DELETE', `${at}/scope-mappings/realm`, extra)
  for (const c of live.clientRoles) await kc.send('DELETE', `${at}/scope-mappings/clients/${seg(c.id)}`, c.mappings)
}

const names = (items: Drift[]): string => [...new Set(items.map((d) => d.name))].join('; ')
const STEP = 'docs/ops/runbook/upgrade.md, step 8a'

/**
 * Brings the realm to the template and then writes `stamp` (the realm attributes that say so). Refuses,
 * by name, before any write when the realm holds what the template does not describe or its sign-in flow
 * differs in what nothing sets, and without the stamp when something still differs afterwards. `changed`
 * names what differed; `log` gets each name before the first write and again once the realm is stamped.
 */
export async function repairOpsRealm(args: {
  raw: KcTransport
  kc: Pick<KcProvisionApi, 'configureStepupFlow'>
  templateText: string
  origin: string
  stamp: Readonly<Record<string, string>>
  log: (line: string) => void
}): Promise<{ changed: string[] }> {
  const want = wantedOpsRealm(args.templateText, args.origin)
  const kc = api(args.raw, want.realm)

  const foreign = await opsRealmForeign(args.raw, want)
  const drift = await opsRealmDrift(args.raw, want)
  const refused = [...foreign, ...flowNotSet(drift)]
  if (refused.length > 0) throw refuse(`realm ${want.realm} cannot be brought up to date by init, and nothing was changed: ${names(refused)} (${STEP})`)
  const differs = new Set(drift.map((d) => d.name))
  // The stamp also carries the realm's public address, which may have been set by hand.
  const address = object(object(await kc.get('')).attributes).frontendUrl
  const addressName = 'realm attribute frontendUrl'
  if (address !== undefined && args.stamp.frontendUrl !== undefined && address !== args.stamp.frontendUrl) differs.add(addressName)
  const changed = [...differs]
  // The address is written with the stamp, so a run refused after its writes leaves it as it was.
  for (const name of changed) args.log(`ops realm ${want.realm}: differs from the template, will be set${name === addressName ? ' with the stamp' : ''}: ${name}`)

  await applyActions(kc, want)
  await applyRoles(kc, want)
  await args.kc.configureStepupFlow(want.realm)
  await applySettings(kc, want)
  const realmOptional = await realmOptionalScopes(kc)
  for (const c of want.clients) await applyClient(kc, c, realmOptional)

  const left = [...(await opsRealmForeign(args.raw, want)), ...(await opsRealmDrift(args.raw, want))]
  if (left.length > 0) throw refuse(`realm ${want.realm} was not brought up to date, these still differ from realm-export.ops.json: ${names(left)} (${STEP})`)

  // Last, and only here: the stamp says the realm equals the template.
  const rep = object(await kc.get(''))
  await kc.send('PUT', '', { realm: want.realm, attributes: { ...object(rep.attributes), ...args.stamp } })
  const back = object(object(await kc.get('')).attributes)
  const lost = Object.keys(args.stamp).filter((k) => back[k] !== args.stamp[k])
  if (lost.length > 0) throw refuse(`realm ${want.realm}: ${lost.join(', ')} did not persist (${STEP})`)

  for (const name of changed) args.log(`ops realm ${want.realm}: brought to the template: ${name}`)
  return { changed }
}
