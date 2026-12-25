// `init` compares every database role name of the state server before it
// connects: the settings it can see and the names that are fixed. Two settings
// may share a name only when init makes and changes neither role.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ProvisioningError } from '@gremion/provisioning'
import { describe, expect, it } from 'vitest'
import { assertRoleNames, roleNameRefusal, stateServerRoleNames } from '../../../../../scripts/tenant-provision-role-names'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..')
const read = (path: string) => readFileSync(join(REPO, path), 'utf8')

const PASSWORD = 'example-url-password'
const url = (user: string, db: string) => `postgres://${user}:${PASSWORD}@postgres-unitstack:5432/${db}`

interface Names {
  admin: string
  gremion: string
  control: string
  platform: string
  panel: string
  kernelApi: string
  enablement: string
}

/** The names a new installation ships with. */
const SHIPPED: Names = {
  admin: 'postgres',
  gremion: 'gremion',
  control: 'control',
  platform: 'gremion_platform',
  panel: 'gremion_panel',
  kernelApi: 'gremion_kernel_api',
  enablement: 'gremion_ui_enablement',
}

const refusalFor = (over: Partial<Names>) => {
  const n = { ...SHIPPED, ...over }
  return roleNameRefusal(
    stateServerRoleNames(
      {
        DATABASE_URL: url(n.gremion, 'gremion'),
        CONTROL_DATABASE_URL: url(n.control, 'control'),
        PLATFORM_DATABASE_URL: url(n.platform, 'gremion_platform'),
        PANEL_DB_USER: n.panel,
        KERNEL_API_DB_USER: n.kernelApi,
        UI_ENABLEMENT_DB_USER: n.enablement,
      },
      url(n.admin, 'postgres'),
    ),
  )
}

const SETTING: Record<keyof Names, string> = {
  admin: 'POSTGRES_USER',
  gremion: 'GREMION_DB_USER',
  control: 'CONTROL_DB_USER',
  platform: 'PLATFORM_DB_USER',
  panel: 'PANEL_DB_USER',
  kernelApi: 'KERNEL_API_DB_USER',
  enablement: 'UI_ENABLEMENT_DB_USER',
}

/** The settings whose role init makes or changes, and those it only knows about. */
const CHANGED = ['platform', 'panel', 'kernelApi', 'enablement'] as const
const KNOWN_ONLY = ['admin', 'gremion', 'control'] as const
const OTHERS = [...CHANGED, ...KNOWN_ONLY]

const FIXED_CHANGED = [
  'gremion_ui_oac',
  'gremion_ui_modules',
  'gremion_executor',
  'plt_panel_requester',
  'plt_executor',
  'plt_council_requester',
  'oac_owner',
]
const FIXED_KNOWN_ONLY = ['gremion_public_reader', 'pgbouncer_auth', 'gremion_export_reader']

describe('two settings with one role name', () => {
  it('accepts the shipped names', () => {
    expect(refusalFor({})).toBeNull()
  })

  it.each(CHANGED.flatMap((a) => OTHERS.filter((b) => b !== a).map((b) => [a, b] as const)))(
    '%s and %s: refused, both settings named, no password',
    (a, b) => {
      const refusal = refusalFor({ [a]: 'shared_name', [b]: 'shared_name' })
      expect(refusal).toContain(SETTING[a])
      expect(refusal).toContain(SETTING[b])
      expect(refusal).toContain('shared_name')
      expect(refusal).not.toContain(PASSWORD)
    },
  )

  it.each([
    ['admin', 'gremion'],
    ['admin', 'control'],
    ['gremion', 'control'],
  ] as const)('%s and %s: accepted, init changes neither role', (a, b) => {
    expect(refusalFor({ [a]: 'shared_name', [b]: 'shared_name' })).toBeNull()
  })

  it.each([...CHANGED, ...KNOWN_ONLY].flatMap((setting) => FIXED_CHANGED.map((role) => [setting, role] as const)))(
    '%s holding %s: refused, the setting and the fixed role named',
    (setting, role) => {
      const refusal = refusalFor({ [setting]: role })
      expect(refusal).toContain(SETTING[setting])
      expect(refusal).toContain(`fixed role ${role}`)
    },
  )

  it.each(CHANGED.flatMap((setting) => FIXED_KNOWN_ONLY.map((role) => [setting, role] as const)))(
    '%s holding %s: refused',
    (setting, role) => {
      expect(refusalFor({ [setting]: role })).toContain(`fixed role ${role}`)
    },
  )

  it.each(['owner', 'app', 'purger'])('a setting init changes may not hold the name of a customer\'s %s role', (kind) => {
    const role = `k_${'0'.repeat(32)}_${kind}`
    expect(refusalFor({ kernelApi: role })).toContain('KERNEL_API_DB_USER')
  })

  it('compares exactly, as PostgreSQL does with a quoted name', () => {
    expect(refusalFor({ panel: 'Gremion_Kernel_Api' })).toBeNull()
  })

  it('reads a percent-encoded user out of a URL', () => {
    const names = stateServerRoleNames({ DATABASE_URL: url('gremion%5Fpanel', 'gremion'), PANEL_DB_USER: 'gremion_panel' }, url('postgres', 'postgres'))
    expect(roleNameRefusal(names)).toContain('GREMION_DB_USER')
  })

  it('takes an unset, empty or unreadable setting as naming no role', () => {
    const names = stateServerRoleNames({ DATABASE_URL: 'not a url', CONTROL_DATABASE_URL: 'postgres://postgres-unitstack:5432/control', PANEL_DB_USER: '' }, '')
    expect(names.filter((n) => !n.fixed)).toEqual([])
    expect(roleNameRefusal(names)).toBeNull()
  })

  it('says which address could not be read, without its content, and goes on', () => {
    const said: string[] = []
    assertRoleNames({ DATABASE_URL: 'postgres://gremion:made/up@db:5432/x', CONTROL_DATABASE_URL: '', PANEL_DB_USER: 'gremion_panel' }, url('postgres', 'postgres'), (line) => said.push(line))
    expect(said).toEqual(['init: DATABASE_URL cannot be read as an address, so its user is not compared with the other role names'])
    assertRoleNames({ DATABASE_URL: url('gremion', 'gremion') }, url('postgres', 'postgres'), (line) => said.push(line))
    expect(said).toHaveLength(1)
  })

  it('stops init with PRECONDITION', () => {
    const env = { PANEL_DB_USER: 'shared_name', KERNEL_API_DB_USER: 'shared_name' }
    let thrown: unknown
    try {
      assertRoleNames(env, url('postgres', 'postgres'))
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(ProvisioningError)
    expect((thrown as ProvisioningError).code).toBe('PRECONDITION')
  })
})

/** KEY=value lines of an env file or template; comments and empty lines are not settings. */
function envFile(path: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of read(path).split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
    if (m) out[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, '$2')
  }
  return out
}

/** The environment of the tenant-create container, as docker-compose.app.yml builds it from `vars`. */
function containerEnv(vars: Record<string, string>): Record<string, string> {
  const block = /^ {2}tenant-create:\n([\s\S]*?)(?=^ {2}[a-z])/m.exec(read('docker-compose.app.yml').replace(/\r/g, ''))?.[1] ?? ''
  const env: Record<string, string> = {}
  for (const key of ['DATABASE_URL', 'CONTROL_DATABASE_URL', 'PLATFORM_DATABASE_URL', 'PANEL_DB_USER', 'KERNEL_API_DB_USER', 'UI_ENABLEMENT_DB_USER']) {
    const value = new RegExp(`^ {6}${key}: (.+)$`, 'm').exec(block)?.[1]
    if (value === undefined) throw new Error(`docker-compose.app.yml: tenant-create has no ${key}`)
    env[key] = value.replace(/\$\{([A-Z0-9_]+)(?:(:?[-?])([^}]*))?\}/g, (_all, name: string, op: string | undefined, word: string) =>
      vars[name] || (op?.endsWith('-') ? word : 'unit'),
    )
  }
  return env
}

describe('the shipped settings pass', () => {
  const template = (file: string) => envFile(`infra/host/templates/env/${file}`)
  const fixtures = (dir: string) =>
    ['app-blue.env', 'app-green.env'].map((app) => [`${dir}/${app}`, envFile(`${dir}/state.env`), envFile(`${dir}/${app}`)] as const)
  const sets: (readonly [string, Record<string, string>, Record<string, string>])[] = [
    ['the host templates', template('state.env.tmpl'), template('app.env.tmpl')],
    ['.env.example', envFile('.env.example'), envFile('.env.example')],
    // a host installed before a key existed: compose's own defaults stand in
    ['the compose defaults', {}, { UI_ENABLEMENT_DB_USER: 'gremion_ui_enablement' }],
    ...fixtures('test/host/fixtures/pooled-stack'),
    ...fixtures('ops/vendor-mail/__fixtures__/env'),
  ]

  it.each(sets)('%s: every name is found and none is refused', (_what, state, app) => {
    // gremion-tenant writes the admin URL from state.env's POSTGRES_USER
    const names = stateServerRoleNames(containerEnv(app), url(state.POSTGRES_USER || 'postgres', 'postgres'))
    expect(Object.fromEntries(names.filter((n) => !n.fixed).map((n) => [n.setting.split(' ')[0], n.name]))).toEqual({
      KERNEL_PG_ADMIN_FILE: SHIPPED.admin,
      DATABASE_URL: SHIPPED.gremion,
      CONTROL_DATABASE_URL: SHIPPED.control,
      PLATFORM_DATABASE_URL: SHIPPED.platform,
      PANEL_DB_USER: SHIPPED.panel,
      KERNEL_API_DB_USER: SHIPPED.kernelApi,
      UI_ENABLEMENT_DB_USER: SHIPPED.enablement,
    })
    expect(roleNameRefusal(names)).toBeNull()
  })
})
