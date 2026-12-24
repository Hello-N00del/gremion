// `gremion-tenant init` brings an admin realm that an earlier release's template made up to the present
// template (ops-realm-repair.ts). The admin API here is a model held in memory: it holds the logic of the
// repair. How a real Keycloak answers is held by ops-realm-repair.integration.test.ts.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KcProvisionApi, type KcTransport } from './kc-admin-api'
import { formerOpsTemplates, KEPT_FORMER_SETTINGS, opsRealmDrift, opsRealmForeign, repairOpsRealm, wantedOpsRealm } from './ops-realm-repair'

const REPO = resolve(__dirname, '../../../../../..')
const TEMPLATE = readFileSync(resolve(REPO, 'docker/keycloak/realm-export.ops.json'), 'utf8')
const FORMER = formerOpsTemplates().map((t) => t.name)
const former = (name: string): string => formerOpsTemplates().find((t) => t.name === name)!.text
/** sha256 of the bytes of every template this release knows, oldest first; the last one is the present template. */
const KNOWN_TEMPLATES = [
  '8fddbc117bc86ae2e4589b4e328c5ec7d2568547fe5c334343076096ff501720',
  '58f9a77a9940b75b09ed71f74d0adcff9063d9260d49cc880f4b980bb90cead9',
  '3be49743ad23f9c447cb6032658134f92de1551fb7054ef34eb83846bdbf71bd',
  '36cf63081a57c12253bc06df96cc0abcdb7074fe3fa874a00765693644497c7d',
  '1feb9f58c0f84ccf475be768e3a8e49d80c152218a1babeae3e2d84987091501',
]
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')

const ORIGIN = 'http://127.0.0.1:3043'
const PLACEHOLDER = '__CONTROL_PANEL_OIDC_CLIENT_SECRET__'
const LIVE_SECRET = 'live-secret-value-that-must-stay'
const STAMP = { 'gremion.ops-realm.sha256': 'f'.repeat(64), frontendUrl: 'https://platform.example/auth' }
const BUILTIN = ['account', 'account-console', 'admin-cli', 'broker', 'realm-management', 'security-admin-console']
const OPTIONAL = ['address', 'phone', 'offline_access']

// ── the model of the admin API ──────────────────────────────────────────────

// The model holds the server's loose JSON, so its values are untyped on purpose.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Obj = Record<string, any>

interface Model {
  rep: Obj
  requiredActions: Obj[]
  roles: Obj[]
  defaultComposites: Obj[]
  /** What each composite role below the default role holds, by role id. */
  composites: Record<string, Obj[]>
  idps: Obj[]
  defaultGroups: Obj[]
  federation: Obj[]
  clientScopes: { id: string; name: string }[]
  clients: Obj[]
  flows: Record<string, Obj[]>
  configs: Record<string, Obj>
  seq: number
}

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const nextId = (m: Model, p: string): string => `${p}-${String(++m.seq)}`
/** Keycloak fills one config key of these two mappers on every write that leaves it out. */
const FILLED: Record<string, string> = { 'oidc-acr-mapper': 'true', 'oidc-audience-mapper': 'false' }
const asServer = (p: Obj): Obj => (p.protocolMapper in FILLED ? { ...p, config: { 'userinfo.token.claim': FILLED[p.protocolMapper], ...p.config } } : p)

function addClient(m: Model, doc: Obj): Obj {
  const { protocolMappers = [], defaultClientScopes = [], optionalClientScopes = [], secret, ...rest } = doc
  const c: Obj = {
    ...copy(rest),
    id: nextId(m, 'client'),
    secret: secret ?? 'generated-secret',
    authenticationFlowBindingOverrides: {},
    mappers: copy(protocolMappers).map((p: Obj) => asServer({ consentRequired: false, ...p, id: nextId(m, 'mapper') })),
    defaultScopes: copy(defaultClientScopes),
    optionalScopes: copy(optionalClientScopes),
    scopeRealm: [],
    scopeClient: {},
  }
  m.clients.push(c)
  return c
}

/** The model as an import of `templateText` for `origin` leaves it. */
function imported(templateText: string, origin = ORIGIN): Model {
  const doc = JSON.parse(templateText.split(PLACEHOLDER).join(LIVE_SECRET)) as Obj
  const { requiredActions, roles, clients, scopeMappings, users: _users, attributes, authenticationFlows, authenticatorConfig, ...scalars } = doc
  const m: Model = {
    rep: { ...copy(scalars), id: 'realm-id', attributes: { ...copy(attributes), cibaInterval: '5' }, defaultRole: { name: 'default-roles-platform' } },
    requiredActions: [],
    roles: [],
    defaultComposites: [],
    composites: {},
    idps: [],
    defaultGroups: [],
    federation: [],
    clientScopes: ['profile', 'email', 'roles', 'web-origins', ...OPTIONAL].map((name) => ({ id: `scope-${name}`, name })),
    clients: [],
    flows: {},
    configs: {},
    seq: 0,
  }
  // A template without required actions gets Keycloak's own registrations.
  const actions: Obj[] = requiredActions ?? (JSON.parse(TEMPLATE) as Obj).requiredActions.map((a: Obj) => ({ ...a, enabled: a.alias !== 'TERMS_AND_CONDITIONS' && a.alias !== 'delete_account' && a.alias !== 'UPDATE_EMAIL' }))
  m.requiredActions = copy(actions)
  m.roles = [...copy(roles.realm as Obj[]), { name: 'offline_access' }, { name: 'uma_authorization' }, { name: 'default-roles-platform' }].map((r) => ({ composite: false, ...r, id: `role-${String(r.name)}` }))
  for (const c of clients as Obj[]) {
    const stamped = copy(c)
    if (stamped.clientId === 'control-panel') {
      stamped.redirectUris = [`${origin}/*`]
      stamped.webOrigins = [origin]
      stamped.attributes['post.logout.redirect.uris'] = `${origin}/*`
    }
    addClient(m, stamped)
  }
  for (const clientId of BUILTIN) addClient(m, { clientId })
  const account = m.clients.find((c) => c.clientId === 'account')!
  m.defaultComposites = [
    { name: 'offline_access', clientRole: false },
    { name: 'uma_authorization', clientRole: false },
    { name: 'view-profile', clientRole: true, containerId: account.id },
  ]
  for (const s of scopeMappings as Obj[]) {
    m.clients.find((c) => c.clientId === s.client)!.scopeRealm = (s.roles as string[]).map((name) => ({ id: `role-${name}`, name }))
  }
  const configByAlias = new Map((authenticatorConfig as Obj[]).map((c) => [c.alias, c]))
  for (const f of authenticationFlows as Obj[]) {
    m.flows[f.alias] = (f.authenticationExecutions as Obj[]).map((e) => {
      const row: Obj = { ...e, id: nextId(m, 'exec') }
      if (e.authenticatorConfig) {
        const id = nextId(m, 'config')
        m.configs[id] = copy(configByAlias.get(e.authenticatorConfig)!)
        row.authenticationConfig = id
      }
      return row
    })
  }
  return m
}

function flatten(m: Model, alias: string, level = 0): Obj[] {
  const rows = [...(m.flows[alias] ?? [])].sort((a, b) => a.priority - b.priority)
  return rows.flatMap((e, index) => {
    const row: Obj = { id: e.id, requirement: e.requirement, level, index, authenticationFlow: e.authenticatorFlow === true, authenticationConfig: e.authenticationConfig }
    if (e.authenticatorFlow) return [{ ...row, displayName: e.flowAlias }, ...flatten(m, e.flowAlias as string, level + 1)]
    return [{ ...row, providerId: e.authenticator, displayName: e.authenticator }]
  })
}

/** A copy of Keycloak's own browser flow under the name `browser-stepup`, as far as the step-up setup reads it. */
function copyBrowserFlow(m: Model): void {
  const template = imported(TEMPLATE).flows
  for (const [alias, rows] of Object.entries(template)) {
    if (!alias.startsWith('stepup-')) m.flows[alias] = rows.map((e) => ({ ...copy(e), id: nextId(m, 'exec') }))
  }
  m.flows['browser-stepup forms'] = [
    { id: nextId(m, 'exec'), authenticatorFlow: false, authenticator: 'auth-username-password-form', requirement: 'REQUIRED', priority: 10 },
    { id: nextId(m, 'exec'), authenticatorFlow: true, flowAlias: 'browser-stepup Browser - Conditional 2FA', requirement: 'CONDITIONAL', priority: 20 },
  ]
  m.flows['browser-stepup Browser - Conditional 2FA'] = []
}

const findExec = (m: Model, id: string): { rows: Obj[]; row: Obj } => {
  for (const rows of Object.values(m.flows)) {
    const row = rows.find((e) => e.id === id)
    if (row) return { rows, row }
  }
  throw new Error(`Keycloak Admin API error: 404 on execution ${id}`)
}

interface Fake {
  raw: KcTransport
  writes: { method: string; path: string; body: unknown }[]
}

interface Faults {
  /** A write the server answers but does not keep. */
  ignore?: (method: string, path: string, body: unknown) => boolean
  /** A write the server answers with an error. */
  fail?: (method: string, path: string) => boolean
}

function fake(m: Model, opts: Faults = {}): Fake {
  const writes: Fake['writes'] = []
  const view = (c: Obj): Obj => {
    const { mappers: _m, defaultScopes, optionalScopes, scopeRealm: _r, scopeClient: _c, ...rest } = c
    return { ...copy(rest), protocolMappers: copy(c.mappers), defaultClientScopes: [...defaultScopes], optionalClientScopes: [...optionalScopes] }
  }
  const notFound = (path: string): never => {
    throw new Error(`Keycloak Admin API error: 404 on ${path}`)
  }
  const handle = (method: string, path: string, body: any): unknown => {
    const [route = '', query = ''] = path.replace('/admin/realms/platform', '').split('?')
    const seg = route.split('/').filter(Boolean).map(decodeURIComponent)
    const on = (verb: string, ...shape: string[]): boolean => method === verb && seg.length === shape.length && shape.every((s, i) => s === '*' || s === seg[i])
    if (on('GET')) return copy(m.rep)
    if (on('PUT')) {
      const { attributes, ...rest } = body as Obj
      // As Keycloak does: OTP policy fields count only in a request that names the policy's type.
      if (rest.otpPolicyType === undefined) for (const k of Object.keys(rest)) if (k.startsWith('otpPolicy')) delete rest[k]
      Object.assign(m.rep, copy(rest))
      // As Keycloak does: attributes that are sent replace the stored ones.
      if (attributes) m.rep.attributes = copy(attributes)
      return undefined
    }
    if (on('GET', 'authentication', 'required-actions')) return copy(m.requiredActions)
    if (seg[0] === 'authentication' && seg[1] === 'required-actions') {
      const at = m.requiredActions.findIndex((a) => a.alias === seg[2])
      if (at < 0) return notFound(path)
      if (method === 'GET') return copy(m.requiredActions[at])
      m.requiredActions[at] = copy(body as Obj)
      return undefined
    }
    if (on('GET', 'roles')) return copy(m.roles)
    if (on('GET', 'roles', '*')) return copy(m.roles.find((r) => r.name === seg[1]) ?? notFound(path))
    if (on('GET', 'roles', '*', 'composites')) return copy(seg[1] === 'default-roles-platform' ? m.defaultComposites : [])
    if (on('POST', 'roles')) {
      m.roles.push({ composite: false, ...copy(body as Obj), id: `role-${String(body.name)}` })
      return undefined
    }
    if (on('PUT', 'roles', '*')) {
      Object.assign(m.roles.find((r) => r.name === seg[1]) ?? notFound(path), body)
      return undefined
    }
    if (on('GET', 'roles-by-id', '*', 'composites')) return copy(m.composites[seg[1]!] ?? [])
    if (on('GET', 'identity-provider', 'instances')) return copy(m.idps)
    if (on('GET', 'default-groups')) return copy(m.defaultGroups)
    if (on('GET', 'components')) return copy(m.federation)
    if (on('GET', 'client-scopes')) return copy(m.clientScopes)
    if (on('GET', 'default-optional-client-scopes')) return m.clientScopes.filter((s) => OPTIONAL.includes(s.name))
    if (on('GET', 'clients')) {
      const wanted = new URLSearchParams(query).get('clientId')
      return m.clients.filter((c) => wanted === null || c.clientId === wanted).map(view)
    }
    if (on('POST', 'clients')) {
      addClient(m, body as Obj)
      return undefined
    }
    if (seg[0] === 'clients') {
      const c = m.clients.find((x) => x.id === seg[1]) ?? notFound(path)
      const rest = seg.slice(2)
      if (rest.length === 0 && method === 'PUT') {
        const { attributes, authenticationFlowBindingOverrides: overrides, ...fields } = body as Obj
        Object.assign(c, copy(fields))
        for (const [k, v] of Object.entries((attributes ?? {}) as Obj)) {
          if (v === '') delete c.attributes[k]
          else (c.attributes ??= {})[k] = v
        }
        for (const [k, v] of Object.entries((overrides ?? {}) as Obj)) {
          if (v === '') delete c.authenticationFlowBindingOverrides[k]
          else c.authenticationFlowBindingOverrides[k] = v
        }
        return undefined
      }
      if (rest[0] === 'protocol-mappers') {
        if (method === 'GET') return copy(c.mappers)
        if (method === 'POST') c.mappers.push(asServer({ consentRequired: false, ...copy(body as Obj), id: nextId(m, 'mapper') }))
        else if (method === 'PUT') c.mappers = c.mappers.map((p: Obj) => (p.id === rest[2] ? asServer(copy(body as Obj)) : p))
        else c.mappers = c.mappers.filter((p: Obj) => p.id !== rest[2])
        return undefined
      }
      if (rest[0] === 'default-client-scopes' || rest[0] === 'optional-client-scopes') {
        const key = rest[0] === 'default-client-scopes' ? 'defaultScopes' : 'optionalScopes'
        if (method === 'GET') return m.clientScopes.filter((s) => c[key].includes(s.name))
        const name = m.clientScopes.find((s) => s.id === rest[1])?.name ?? notFound(path)
        if (method === 'PUT') {
          // Keycloak keeps one assignment per scope: an assigned scope is not moved by a second PUT.
          if (!c.defaultScopes.includes(name) && !c.optionalScopes.includes(name)) c[key].push(name)
        } else c[key] = c[key].filter((n: string) => n !== name)
        return undefined
      }
      if (rest[0] === 'scope-mappings') {
        if (method === 'GET') {
          const clientMappings = Object.fromEntries(
            Object.entries(c.scopeClient as Record<string, Obj[]>).map(([name, roles]) => [name, { client: name, id: m.clients.find((x) => x.clientId === name)!.id, mappings: copy(roles) }]),
          )
          return { realmMappings: copy(c.scopeRealm), clientMappings }
        }
        const names = new Set((body as Obj[]).map((r) => r.name))
        if (rest[1] === 'realm') {
          if (method === 'POST') c.scopeRealm.push(...copy(body as Obj[]))
          else c.scopeRealm = c.scopeRealm.filter((r: Obj) => !names.has(r.name))
          return undefined
        }
        const owner = m.clients.find((x) => x.id === rest[2])!.clientId as string
        delete c.scopeClient[owner]
        return undefined
      }
    }
    if (on('GET', 'authentication', 'flows')) return Object.keys(m.flows).map((alias) => ({ alias }))
    if (on('GET', 'authentication', 'flows', '*', 'executions')) return flatten(m, seg[2]!)
    if (on('PUT', 'authentication', 'flows', '*', 'executions')) {
      findExec(m, body.id).row.requirement = body.requirement
      return undefined
    }
    if (on('POST', 'authentication', 'flows', '*', 'executions', '*')) {
      const rows = (m.flows[seg[2]!] ??= [])
      const priority = Math.max(-1, ...rows.map((e) => e.priority as number)) + 1
      if (seg[4] === 'flow') {
        rows.push({ id: nextId(m, 'exec'), authenticatorFlow: true, flowAlias: body.alias, requirement: 'DISABLED', priority })
        m.flows[body.alias] = []
      } else rows.push({ id: nextId(m, 'exec'), authenticatorFlow: false, authenticator: body.provider, requirement: 'DISABLED', priority })
      return undefined
    }
    if (on('DELETE', 'authentication', 'executions', '*')) {
      const { rows, row } = findExec(m, seg[2]!)
      rows.splice(rows.indexOf(row), 1)
      return undefined
    }
    if (on('POST', 'authentication', 'flows', 'browser', 'copy')) {
      copyBrowserFlow(m)
      return undefined
    }
    if (on('POST', 'authentication', 'executions', '*', 'raise-priority')) {
      const { rows, row } = findExec(m, seg[2]!)
      const above = rows.filter((e) => e.priority < row.priority).sort((a, b) => b.priority - a.priority)[0]
      if (above) [above.priority, row.priority] = [row.priority, above.priority]
      return undefined
    }
    if (on('POST', 'authentication', 'executions', '*', 'config')) {
      const id = nextId(m, 'config')
      m.configs[id] = copy(body as Obj)
      findExec(m, seg[2]!).row.authenticationConfig = id
      return undefined
    }
    if (seg[0] === 'authentication' && seg[1] === 'config') {
      if (method === 'GET') return copy(m.configs[seg[2]!] ?? notFound(path))
      m.configs[seg[2]!] = copy(body as Obj)
      return undefined
    }
    throw new Error(`the model has no route ${method} ${path}`)
  }
  return {
    writes,
    raw: async (method, path, body) => {
      if (method !== 'GET') {
        writes.push({ method, path, body })
        if (opts.fail?.(method, path)) throw new Error(`Keycloak Admin API error: 500 on ${method} ${path}`)
        if (opts.ignore?.(method, path, body)) return undefined
      }
      return handle(method, path, body === undefined ? undefined : copy(body))
    },
  }
}

function repair(m: Model, opts: Parameters<typeof fake>[1] = {}, templateText = TEMPLATE) {
  const f = fake(m, opts)
  const logs: string[] = []
  const run = repairOpsRealm({ raw: f.raw, kc: new KcProvisionApi(f.raw), templateText, origin: ORIGIN, stamp: STAMP, log: (l) => logs.push(l) })
  return { ...f, logs, run }
}

const drift = async (m: Model): Promise<string[]> => (await opsRealmDrift(fake(m).raw, wantedOpsRealm(TEMPLATE, ORIGIN))).map((d) => d.name)
const foreign = async (m: Model): Promise<string[]> => (await opsRealmForeign(fake(m).raw, wantedOpsRealm(TEMPLATE, ORIGIN))).map((d) => d.name)
const client = (m: Model, clientId: string): Obj => m.clients.find((c) => c.clientId === clientId)!
const flowRow = (m: Model, alias: string, provider: string): Obj => m.flows[alias]!.find((e) => e.authenticator === provider)!
const stamped = (m: Model): boolean => m.rep.attributes['gremion.ops-realm.sha256'] === STAMP['gremion.ops-realm.sha256']
const SECOND = 'stepup-2fa second factor'
const subflowRow = (m: Model, alias: string, child: string): Obj => m.flows[alias]!.find((e) => e.flowAlias === child)!
const dropRow = (m: Model, alias: string, provider: string): void => void (m.flows[alias] = m.flows[alias]!.filter((e) => e.authenticator !== provider))

// ── what the template holds ─────────────────────────────────────────────────

describe('the admin realm template and the repair', () => {
  it('every setting of the present template is one the repair knows', () => {
    expect(() => wantedOpsRealm(TEMPLATE, ORIGIN)).not.toThrow()
  })

  it.each([
    ['a top-level key', (d: Obj) => (d.webAuthnPolicyRpId = 'x')],
    ['a client key', (d: Obj) => (d.clients[0].consentRequired = true)],
    ['a mapper key', (d: Obj) => (d.clients[0].protocolMappers[0].extra = 1)],
    ['a realm role key', (d: Obj) => (d.roles.realm[0].composite = true)],
    ['a role section', (d: Obj) => (d.roles.client = {})],
    ['a required action key', (d: Obj) => (d.requiredActions[0].extra = 1)],
    ['a flow execution key', (d: Obj) => (d.authenticationFlows[0].authenticationExecutions[0].extra = 1)],
    ['a scope mapping of a client scope', (d: Obj) => (d.scopeMappings[0].clientScope = 'roles')],
    ['a user', (d: Obj) => d.users.push({ username: 'x' })],
    ['a flow the sign-in flow never reaches', (d: Obj) => d.authenticationFlows.push({ alias: 'other-grant', authenticationExecutions: [] })],
    ['an authenticator config nothing uses', (d: Obj) => d.authenticatorConfig.push({ alias: 'other', config: {} })],
    ['another sign-in flow', (d: Obj) => (d.browserFlow = 'browser')],
  ])('refuses a template with %s it does not know', (_label, change) => {
    const doc = JSON.parse(TEMPLATE) as Obj
    change(doc)
    expect(() => wantedOpsRealm(JSON.stringify(doc), ORIGIN)).toThrow(/does not know/)
  })

  it('stamps the control panel with the panel origin and carries no client secret', () => {
    const want = wantedOpsRealm(TEMPLATE, 'https://panel.example.com')
    const panel = want.clients.find((c) => c.clientId === 'control-panel')!
    expect(panel.fields.redirectUris).toEqual(['https://panel.example.com/*'])
    expect(panel.fields.webOrigins).toEqual(['https://panel.example.com'])
    expect(panel.attributes['post.logout.redirect.uris']).toBe('https://panel.example.com/*')
    expect(JSON.stringify(want)).not.toContain(PLACEHOLDER)
    expect(JSON.stringify(want)).not.toContain('"secret"')
  })

  // Over the bytes, as the realm's fingerprint is: a change of spacing makes another template too.
  it('the present template is the last one listed here', () => {
    expect(
      sha256(TEMPLATE),
      'realm-export.ops.json changed: copy the version it replaces into ops-realm-former/, APPEND the new hash to KNOWN_TEMPLATES, and see that the repair reaches the new one. A changed OTP policy or level age must be changed in configureStepupFlow (kc-admin-api.ts) as well',
    ).toBe(KNOWN_TEMPLATES.at(-1))
  })

  it('every earlier one is kept beside the repair, where init reads it on the host', () => {
    expect(formerOpsTemplates().map((t) => sha256(t.text)).toSorted()).toEqual(KNOWN_TEMPLATES.slice(0, -1).toSorted())
  })

  it('every setting an earlier template had and the present one does not has a recorded decision', () => {
    const now = new Set(keyPaths(JSON.parse(TEMPLATE) as Obj))
    const gone = new Set(FORMER.flatMap((f) => keyPaths(JSON.parse(former(f)) as Obj)).filter((k) => !now.has(k)))
    expect([...gone].sort()).toEqual(Object.keys(KEPT_FORMER_SETTINGS).sort())
    expect([...gone].sort()).toEqual(['refreshTokenMaxReuse', 'revokeRefreshToken'])
  })
})

/** The setting names a template holds: top-level keys, then each named entry's keys. */
function keyPaths(doc: Obj): string[] {
  const out = Object.keys(doc)
  for (const c of doc.clients as Obj[]) {
    for (const k of Object.keys(c)) out.push(`clients.${String(c.clientId)}.${k}`)
    for (const k of Object.keys(c.attributes ?? {})) out.push(`clients.${String(c.clientId)}.attributes.${k}`)
    for (const p of (c.protocolMappers ?? []) as Obj[]) for (const k of Object.keys(p.config)) out.push(`clients.${String(c.clientId)}.mappers.${String(p.name)}.${k}`)
  }
  for (const k of Object.keys(doc.attributes ?? {})) out.push(`attributes.${k}`)
  for (const r of doc.roles.realm as Obj[]) out.push(`roles.${String(r.name)}`)
  return out
}

// ── drift and repair ────────────────────────────────────────────────────────

describe('a realm the present template made', () => {
  it('differs in nothing', async () => {
    const m = imported(TEMPLATE)
    expect(await drift(m)).toEqual([])
    expect(await foreign(m)).toEqual([])
  })

  it('the order of two executions with one priority in the template is not a difference', async () => {
    const m = imported(TEMPLATE)
    flowRow(m, 'stepup-1fa', 'auth-username-password-form').priority = -1
    expect(await drift(m)).toEqual([])
  })

  it('the order of two executions with different priorities is', async () => {
    const m = imported(TEMPLATE)
    flowRow(m, 'browser-stepup', 'auth-cookie').priority = 100
    expect(await drift(m)).toEqual(['flow browser-stepup: order'])
  })

  it('a password policy is compared clause by clause', async () => {
    const m = imported(TEMPLATE)
    m.rep.passwordPolicy = 'passwordHistory(3) and notEmail(undefined) and length(12) and notUsername(undefined)'
    expect(await drift(m)).toEqual([])
    m.rep.passwordPolicy = 'length(8) and notUsername and notEmail and passwordHistory(3)'
    expect(await drift(m)).toEqual(['realm setting passwordPolicy'])
  })
})

/** [what was changed, the change, the name the repair gives it] */
const CHANGES: [string, (m: Model) => void, string][] = [
  ['a number', (m) => (m.rep.accessTokenLifespan = 3600), 'realm setting accessTokenLifespan'],
  ['a switch', (m) => (m.rep.resetPasswordAllowed = true), 'realm setting resetPasswordAllowed'],
  ['a list', (m) => (m.rep.supportedLocales = ['en']), 'realm setting supportedLocales'],
  ['the sign-in flow', (m) => (m.rep.browserFlow = 'browser'), 'realm setting browserFlow'],
  ['a template attribute', (m) => (m.rep.attributes['acr.loa.map'] = '{}'), 'realm attribute acr.loa.map'],
  ['an action switched on', (m) => (m.requiredActions.find((a) => a.alias === 'webauthn-register')!.enabled = true), 'required action webauthn-register'],
  ['a default action', (m) => (m.requiredActions.find((a) => a.alias === 'UPDATE_PROFILE')!.defaultAction = true), 'required action UPDATE_PROFILE'],
  ['an action the template does not list', (m) => m.requiredActions.push({ alias: 'extra-action', enabled: true, defaultAction: false }), 'required action extra-action'],
  ['the role missing', (m) => (m.roles = m.roles.filter((r) => r.name !== 'operator')), 'role operator'],
  ['the role description', (m) => (m.roles.find((r) => r.name === 'operator')!.description = 'other'), 'role operator description'],
  ['a client switched off', (m) => (client(m, 'control-panel').enabled = false), 'client control-panel enabled'],
  ['direct grants switched on', (m) => (client(m, 'grafana').directAccessGrantsEnabled = true), 'client grafana directAccessGrantsEnabled'],
  ['a redirect added', (m) => client(m, 'control-panel').redirectUris.push('https://other.example/*'), 'client control-panel redirectUris'],
  ['the minimum level lowered', (m) => (client(m, 'control-panel').attributes['minimum.acr.value'] = 'loa1'), 'client control-panel attribute minimum.acr.value'],
  ['PKCE removed', (m) => delete client(m, 'grafana').attributes['pkce.code.challenge.method'], 'client grafana attribute pkce.code.challenge.method'],
  ['a mapper changed', (m) => (client(m, 'grafana').mappers[1].config['claim.name'] = 'roles'), 'client grafana mapper realm-roles'],
  ['a value of its own where the template names none', (m) => (client(m, 'control-panel').mappers[0].config['userinfo.token.claim'] = 'false'), 'client control-panel mapper acr'],
  ['a mapper added', (m) => client(m, 'control-panel').mappers.push({ id: 'x', name: 'extra', protocol: 'openid-connect', protocolMapper: 'oidc-hardcoded-claim-mapper', config: {} }), 'client control-panel mapper extra'],
  ['a mapper removed', (m) => client(m, 'control-panel').mappers.shift(), 'client control-panel mapper acr'],
  ['a default scope removed', (m) => (client(m, 'control-panel').defaultScopes = ['profile', 'roles']), 'client control-panel default scope email'],
  ['a default scope added', (m) => client(m, 'grafana').defaultScopes.push('roles'), 'client grafana default scope roles'],
  ['a default scope held as optional', (m) => {
    client(m, 'control-panel').defaultScopes = ['profile', 'roles']
    client(m, 'control-panel').optionalScopes = ['email']
  }, 'client control-panel default scope email'],
  ['a scope mapping removed', (m) => (client(m, 'control-panel').scopeRealm = []), 'client control-panel scope mapping operator'],
  ['a scope mapping added', (m) => client(m, 'grafana').scopeRealm.push({ id: 'role-offline_access', name: 'offline_access' }), 'client grafana scope mapping offline_access'],
  ['the LoA level age', (m) => (m.configs[flowRow(m, 'stepup-2fa', 'conditional-level-of-authentication').authenticationConfig]!.config['loa-max-age'] = '36000'), 'flow stepup-2fa/conditional-level-of-authentication: config'],
  ['the grafana client deleted', (m) => (m.clients = m.clients.filter((c) => c.clientId !== 'grafana')), 'client grafana'],
  ['the second factor form made required', (m) => (flowRow(m, 'stepup-2fa second factor', 'auth-otp-form').requirement = 'REQUIRED'), 'flow stepup-2fa: second factor gate'],
  ['the first level age', (m) => (m.configs[flowRow(m, 'stepup-1fa', 'conditional-level-of-authentication').authenticationConfig]!.config['loa-max-age'] = '60'), 'flow stepup-1fa/conditional-level-of-authentication: config'],
  ['the second factor subflow made alternative', (m) => (subflowRow(m, 'stepup-2fa', SECOND).requirement = 'ALTERNATIVE'), 'flow stepup-2fa/stepup-2fa second factor: requirement'],
  ['the second factor form removed', (m) => dropRow(m, SECOND, 'auth-otp-form'), 'flow stepup-2fa second factor/auth-otp-form: missing'],
  ['the deny step switched off', (m) => (flowRow(m, SECOND, 'deny-access-authenticator').requirement = 'DISABLED'), 'flow stepup-2fa second factor/deny-access-authenticator: requirement'],
  ['the deny step removed', (m) => dropRow(m, SECOND, 'deny-access-authenticator'), 'flow stepup-2fa second factor/deny-access-authenticator: missing'],
  ['the deny step ordered before the form', (m) => (flowRow(m, SECOND, 'deny-access-authenticator').priority = 5), 'flow stepup-2fa second factor: order'],
  ['the whole sign-in flow gone', (m) => {
    m.flows = {}
    m.rep.browserFlow = 'browser'
  }, 'flow browser-stepup: missing'],
  // what the template says by leaving it out
  ['a flow override', (m) => (client(m, 'control-panel').authenticationFlowBindingOverrides = { browser: 'some-flow-id' }), 'client control-panel flow override browser'],
  ['an optional scope outside the realm defaults', (m) => client(m, 'grafana').optionalScopes.push('web-origins'), 'client grafana optional scope web-origins'],
  ['a client scope mapping', (m) => (client(m, 'control-panel').scopeClient = { 'realm-management': [{ id: 'r', name: 'manage-users' }] }), 'client control-panel scope mapping of client realm-management'],
  ['the device grant', (m) => (client(m, 'control-panel').attributes['oauth2.device.authorization.grant.enabled'] = 'true'), 'client control-panel attribute oauth2.device.authorization.grant.enabled'],
  ['a token lifetime of its own', (m) => (client(m, 'grafana').attributes['access.token.lifespan'] = '86400'), 'client grafana attribute access.token.lifespan'],
  ['authorization services', (m) => (client(m, 'grafana').bearerOnly = true), 'client grafana bearerOnly'],
  ['a level map of its own', (m) => (client(m, 'control-panel').attributes['acr.loa.map'] = '{"loa1":1,"loa2":1}'), 'client control-panel attribute acr.loa.map'],
]

describe.each(CHANGES)('%s', (_label, change, name) => {
  const changed = (): Model => {
    const m = imported(TEMPLATE)
    change(m)
    return m
  }

  it('is named as a difference', async () => {
    expect(await drift(changed())).toContain(name)
  })

  it('is set to what the template says, logged by name, and the realm is then stamped', async () => {
    const m = changed()
    const r = repair(m)
    await expect(r.run).resolves.toMatchObject({ changed: expect.arrayContaining([name]) })
    expect(await drift(m)).toEqual([])
    expect(stamped(m)).toBe(true)
    expect(m.rep.attributes.frontendUrl).toBe(STAMP.frontendUrl)
    expect(r.logs.join('\n')).toContain(name)
  })
})

describe.each(FORMER)('a realm the template %s made', (name) => {
  it('is brought to the present template, with its client secret untouched, and a second run changes nothing', async () => {
    const m = imported(former(name))
    expect(await drift(m)).not.toEqual([])
    const r = repair(m)
    await r.run
    expect(await drift(m)).toEqual([])
    expect(await foreign(m)).toEqual([])
    expect(stamped(m)).toBe(true)
    expect(client(m, 'control-panel').secret).toBe(LIVE_SECRET)
    await expect(repair(m).run).resolves.toEqual({ changed: [] })
  })
})

describe('what the repair sends', () => {
  it('never a client secret, and never the placeholder', async () => {
    const m = imported(TEMPLATE)
    m.clients = m.clients.filter((c) => c.clientId !== 'grafana')
    client(m, 'control-panel').enabled = false
    client(m, 'control-panel').attributes['minimum.acr.value'] = 'loa1'
    const r = repair(m)
    await r.run
    expect(r.writes.length).toBeGreaterThan(0)
    const sent = JSON.stringify(r.writes)
    expect(sent).not.toContain('"secret"')
    expect(sent).not.toContain(LIVE_SECRET)
    expect(sent).not.toContain(PLACEHOLDER)
    expect(client(m, 'control-panel').secret).toBe(LIVE_SECRET)
    expect(r.logs.join('\n')).not.toContain(LIVE_SECRET)
  })

  it('writes the stamp last', async () => {
    const m = imported(TEMPLATE)
    m.rep.accessTokenLifespan = 3600
    const r = repair(m)
    await r.run
    expect(r.writes.at(-1)).toMatchObject({ method: 'PUT', path: '/admin/realms/platform', body: { attributes: STAMP } })
    expect(r.writes.filter((w) => JSON.stringify(w.body ?? null).includes(STAMP['gremion.ops-realm.sha256']))).toHaveLength(1)
  })

  it('keeps the settings earlier templates had and the present one does not mention', async () => {
    const m = imported(former('before-104e57c1'))
    await repair(m).run
    expect(m.rep.revokeRefreshToken).toBe(true)
    expect(m.rep.refreshTokenMaxReuse).toBe(0)
  })
})

describe('what a write keeps of what it does not set', () => {
  it('the realm attributes the template does not name stay, through the settings and through the stamp', async () => {
    const m = imported(TEMPLATE)
    // A later template with a second realm attribute: the step-up setup writes only acr.loa.map itself.
    const later = JSON.parse(TEMPLATE) as Obj
    later.attributes['gremion.later'] = 'yes'
    await repair(m, {}, JSON.stringify(later)).run
    expect(m.rep.attributes.cibaInterval).toBe('5')
    expect(m.rep.attributes['gremion.later']).toBe('yes')
    expect(stamped(m)).toBe(true)
  })

  it('a stamp the server does not keep is refused', async () => {
    const m = imported(TEMPLATE)
    const r = repair(m, { ignore: (_method, _path, body) => JSON.stringify(body ?? null).includes(STAMP['gremion.ops-realm.sha256']) })
    await expect(r.run).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringContaining('gremion.ops-realm.sha256, frontendUrl did not persist') })
    expect(stamped(m)).toBe(false)
  })

  it('a client attribute filed under a secret is not sent back', async () => {
    const m = imported(TEMPLATE)
    client(m, 'control-panel').attributes['client.secret.creation.time'] = '1700000000'
    client(m, 'control-panel').attributes['minimum.acr.value'] = 'loa1'
    const r = repair(m)
    await r.run
    expect(JSON.stringify(r.writes)).not.toContain('client.secret.creation.time')
    expect(client(m, 'control-panel').attributes['client.secret.creation.time']).toBe('1700000000')
  })
})

describe('the OTP policy and the level ages', () => {
  it('a later template that changes one OTP field is reached', async () => {
    const later = JSON.parse(TEMPLATE) as Obj
    later.otpPolicyDigits = 8
    const m = imported(TEMPLATE)
    const r = repair(m, {}, JSON.stringify(later))
    await expect(r.run).resolves.toEqual({ changed: ['realm setting otpPolicyDigits'] })
    expect(m.rep.otpPolicyDigits).toBe(8)
    expect(stamped(m)).toBe(true)
  })

  // The step-up setup writes its own values for these and runs on every init: a template that states
  // other ones would be overwritten again by the next run.
  it('the template states what the step-up setup writes', async () => {
    const m = imported(TEMPLATE)
    await new KcProvisionApi(fake(m).raw).configureStepupFlow('platform')
    expect(await drift(m)).toEqual([])
  })
})

describe('a run that writes and then stops', () => {
  const overwritten = 'ops realm platform: differs from the template, will be set: realm setting accessTokenLifespan'
  const keepsNoRole: Faults = { ignore: (method, path) => method === 'PUT' && path.endsWith('/roles/operator') }

  it('has logged what it was going to overwrite when something still differs', async () => {
    const m = imported(TEMPLATE)
    m.rep.accessTokenLifespan = 60
    m.roles.find((r) => r.name === 'operator')!.description = 'other'
    const r = repair(m, keepsNoRole)
    await expect(r.run).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringContaining('role operator description') })
    // the refusal names what is left, not what was set
    await expect(r.run).rejects.not.toMatchObject({ message: expect.stringContaining('accessTokenLifespan') })
    expect(m.rep.accessTokenLifespan).toBe(300)
    expect(r.logs).toContain(overwritten)
    expect(r.logs.join('\n')).not.toContain('brought to the template')
  })

  it('has logged it when the server answers a write with an error, and the later run does not name it', async () => {
    const m = imported(former('before-104e57c1'))
    m.rep.accessTokenLifespan = 60
    const r = repair(m, { fail: (method, path) => method === 'PUT' && /\/clients\/[^/]+$/.test(path) })
    await expect(r.run).rejects.toThrow(/500/)
    expect(m.rep.accessTokenLifespan).toBe(300)
    expect(r.logs).toContain(overwritten)
    expect(stamped(m)).toBe(false)
    const again = repair(m)
    await again.run
    expect(again.logs.join('\n')).not.toContain('accessTokenLifespan')
    expect(stamped(m)).toBe(true)
  })

  it('a public address the realm had is named before it is replaced, as set with the stamp', async () => {
    const m = imported(TEMPLATE)
    m.rep.attributes.frontendUrl = 'https://old.example/auth'
    const r = repair(m)
    await expect(r.run).resolves.toEqual({ changed: ['realm attribute frontendUrl'] })
    expect(r.logs).toContain('ops realm platform: differs from the template, will be set with the stamp: realm attribute frontendUrl')
    expect(m.rep.attributes.frontendUrl).toBe(STAMP.frontendUrl)
  })
})

describe('a realm that holds what the template does not describe', () => {
  const account = (m: Model): string => client(m, 'account').id as string
  it.each<[string, (m: Model) => void, string]>([
    ['another client', (m) => addClient(m, { clientId: 'other-app' }), 'client other-app'],
    ['the control panel client missing', (m) => (m.clients = m.clients.filter((c) => c.clientId !== 'control-panel')), 'client control-panel is missing'],
    ['another realm role', (m) => m.roles.push({ name: 'auditor', id: 'role-auditor', composite: false }), 'realm role auditor'],
    ['the operator role made composite', (m) => (m.roles.find((r) => r.name === 'operator')!.composite = true), 'role operator is composite'],
    ['a role of Keycloak made composite', (m) => (m.roles.find((r) => r.name === 'offline_access')!.composite = true), 'role offline_access is composite'],
    ['the other role of Keycloak made composite', (m) => (m.roles.find((r) => r.name === 'uma_authorization')!.composite = true), 'role uma_authorization is composite'],
    ['an account role in the default role that holds a role from elsewhere', (m) => {
      m.defaultComposites.push({ id: 'role-manage-account', name: 'manage-account', composite: true, clientRole: true, containerId: account(m) })
      m.composites['role-manage-account'] = [{ id: 'role-links', name: 'manage-account-links', composite: true, clientRole: true, containerId: account(m) }]
      m.composites['role-links'] = [{ id: 'role-operator', name: 'operator', composite: false, clientRole: false }]
    }, 'default role holds operator'],
    ['the operator role inside the default role', (m) => m.defaultComposites.push({ name: 'operator', clientRole: false }), 'default role holds operator'],
    ['a management role inside the default role', (m) => m.defaultComposites.push({ name: 'manage-users', clientRole: true, containerId: client(m, 'realm-management').id }), 'default role holds manage-users'],
    ['an identity provider', (m) => m.idps.push({ alias: 'other-idp' }), 'identity provider other-idp'],
    ['a default group', (m) => m.defaultGroups.push({ name: 'everyone' }), 'default group everyone'],
    ['a user federation', (m) => m.federation.push({ name: 'directory' }), 'user federation directory'],
    ['another subflow in the sign-in flow', (m) => m.flows['browser-stepup forms']!.push({ id: 'x', authenticatorFlow: true, flowAlias: 'other-subflow', requirement: 'ALTERNATIVE', priority: 99 }), 'flow subflow other-subflow'],
    ['another authenticator in the sign-in flow', (m) => m.flows['browser-stepup forms']!.push({ id: 'x', authenticator: 'allow-access-authenticator', requirement: 'ALTERNATIVE', priority: 99 }), 'flow execution allow-access-authenticator'],
    ['a missing client scope', (m) => (m.clientScopes = m.clientScopes.filter((s) => s.name !== 'email')), 'client scope email is missing'],
    ['a missing required action', (m) => (m.requiredActions = m.requiredActions.filter((a) => a.alias !== 'CONFIGURE_TOTP')), 'required action CONFIGURE_TOTP is not registered'],
  ])('%s: refused by name before anything is written', async (_label, change, name) => {
    const m = imported(TEMPLATE)
    m.rep.accessTokenLifespan = 3600
    change(m)
    expect(await foreign(m)).toContain(name)
    const r = repair(m)
    await expect(r.run).rejects.toMatchObject({ name: 'ProvisioningError', code: 'PRECONDITION', message: expect.stringContaining(name) })
    expect(r.writes).toEqual([])
    expect(m.rep.accessTokenLifespan).toBe(3600)
    expect(stamped(m)).toBe(false)
  })

  it("the account console's own roles in the default role are what Keycloak puts there", async () => {
    const m = imported(TEMPLATE)
    // manage-account is composite on a real server: it holds manage-account-links.
    m.defaultComposites.push({ id: 'role-manage-account', name: 'manage-account', composite: true, clientRole: true, containerId: account(m) })
    m.composites['role-manage-account'] = [{ id: 'role-links', name: 'manage-account-links', composite: false, clientRole: true, containerId: account(m) }]
    expect(await foreign(m)).toEqual([])
  })
})

// The step-up setup is the only writer of the sign-in flow. What it does not set is found before the first
// write, so that nothing is half written and nothing is logged as "will be set" that is not set.
describe('a difference of the sign-in flow the repair cannot set', () => {
  it.each<[string, (m: Model) => void, string]>([
    ['a requirement', (m) => (flowRow(m, 'browser-stepup', 'auth-cookie').requirement = 'REQUIRED'), 'flow browser-stepup/auth-cookie: requirement'],
    ['a level subflow switched off', (m) => (subflowRow(m, 'browser-stepup forms', 'stepup-1fa').requirement = 'DISABLED'), 'flow browser-stepup forms/stepup-1fa: requirement'],
    ['the password form switched off', (m) => (flowRow(m, 'stepup-1fa', 'auth-username-password-form').requirement = 'DISABLED'), 'flow stepup-1fa/auth-username-password-form: requirement'],
    ['an execution removed', (m) => dropRow(m, 'browser-stepup', 'auth-cookie'), 'flow browser-stepup/auth-cookie: missing'],
    ['a level condition removed', (m) => dropRow(m, 'stepup-2fa', 'conditional-level-of-authentication'), 'flow stepup-2fa/conditional-level-of-authentication: missing'],
    ['another order', (m) => (flowRow(m, 'browser-stepup', 'auth-cookie').priority = 100), 'flow browser-stepup: order'],
    ['a config on an execution the template gives none', (m) => {
      m.configs.stray = { alias: 'stray', config: { a: 'b' } }
      flowRow(m, 'browser-stepup', 'auth-cookie').authenticationConfig = 'stray'
    }, 'flow browser-stepup/auth-cookie: config'],
    ['a second OTP form inside the second factor step', (m) => m.flows[SECOND]!.push({ id: 'x', authenticator: 'auth-otp-form', requirement: 'ALTERNATIVE', priority: 30 }), 'flow stepup-2fa second factor/auth-otp-form: not in the template'],
    ['the second factor subflow gone with no OTP form to build it from', (m) => (m.flows['stepup-2fa'] = m.flows['stepup-2fa']!.filter((e) => e.flowAlias !== SECOND)), 'flow stepup-2fa/stepup-2fa second factor: missing'],
  ])('%s: refused by name before anything is written', async (_label, change, name) => {
    const m = imported(TEMPLATE)
    m.rep.accessTokenLifespan = 3600
    change(m)
    const r = repair(m)
    await expect(r.run).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringMatching(/cannot be brought up to date by init, and nothing was changed: /) })
    await expect(r.run).rejects.toMatchObject({ message: expect.stringContaining(name) })
    expect(r.writes).toEqual([])
    expect(r.logs.join('\n')).not.toContain('will be set')
    expect(stamped(m)).toBe(false)
  })

  it('is named together with what else init refuses, in one refusal', async () => {
    const m = imported(TEMPLATE)
    flowRow(m, 'browser-stepup', 'auth-cookie').requirement = 'REQUIRED'
    m.idps.push({ alias: 'other-idp' })
    await expect(repair(m).run).rejects.toMatchObject({ message: expect.stringMatching(/identity provider other-idp; flow browser-stepup\/auth-cookie: requirement/) })
  })
})

describe('a difference that stays after the repair', () => {
  it('that appears during the first write and is foreign to the template is refused by name, without the stamp', async () => {
    const m = imported(TEMPLATE)
    m.rep.accessTokenLifespan = 3600
    const r = repair(m, {
      ignore: () => {
        if (m.idps.length === 0) m.idps.push({ alias: 'late-idp' })
        return false
      },
    })
    await expect(r.run).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringMatching(/was not brought up to date.*identity provider late-idp/) })
    expect(r.writes.length).toBeGreaterThan(0)
    expect(stamped(m)).toBe(false)
  })

  it('a write the server does not keep is seen on read-back', async () => {
    const m = imported(TEMPLATE)
    m.rep.accessTokenLifespan = 3600
    const r = repair(m, { ignore: (method, path) => method === 'PUT' && path === '/admin/realms/platform' })
    await expect(r.run).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringContaining('realm setting accessTokenLifespan') })
    expect(stamped(m)).toBe(false)
  })
})
