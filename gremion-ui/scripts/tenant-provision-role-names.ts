// Every database role name of the state server that `init` knows, in one list
// with the setting that holds it, and the comparison init runs over it before
// its first connection.
//
// Two settings may hold one name only when init makes and changes neither role
// (the server admin, GREMION_DB_USER and CONTROL_DB_USER). The names compare
// exactly: every maker quotes them, so PostgreSQL does not fold their case. An
// unset or empty setting names no role. KEYCLOAK_DB_USER does not reach this
// container. The module, governance and messaging servers are separate
// servers, so their role names are not listed.
import {
  ACCESS_OWNER_ROLE,
  ACCESS_READER_ROLE,
  COUNCIL_REQUESTER_MARKER,
  COUNCIL_REQUESTER_ROLE,
  EXECUTOR_MARKER,
  EXECUTOR_ROLE,
  PANEL_REQUESTER_MARKER,
  ProvisioningError,
} from '@gremion/provisioning'
import { EXPORT_READER_ROLE } from '@gremion/tenant-store/export'

export interface RoleName {
  /** The variable that holds the name; for a fixed name, the name itself. */
  setting: string
  name: string
  /** No setting carries this name. */
  fixed: boolean
  /** init creates or alters the role. */
  initChanges: boolean
}

/** Fixed names of roles init creates or alters. */
const CHANGED_BY_INIT = [
  ACCESS_READER_ROLE,
  COUNCIL_REQUESTER_ROLE,
  EXECUTOR_ROLE,
  PANEL_REQUESTER_MARKER,
  EXECUTOR_MARKER,
  COUNCIL_REQUESTER_MARKER,
  ACCESS_OWNER_ROLE,
]
/** Fixed names of roles made elsewhere in the stack: the server's init script, PgBouncer's setup, an export. */
const MADE_ELSEWHERE = ['gremion_public_reader', 'pgbouncer_auth', EXPORT_READER_ROLE]
/** A customer's own roles on this server (@gremion/tenant-store, lifecycle/kernel.ts). */
const CUSTOMER_ROLE = /^k_[0-9a-f]{32}_(?:owner|app|purger)$/

function urlUser(value: string | undefined): string {
  try {
    return decodeURIComponent(new URL(value ?? '').username)
  } catch {
    return ''
  }
}

export function stateServerRoleNames(env: Record<string, string | undefined>, adminUrl: string): RoleName[] {
  const set = (setting: string, name: string | undefined, initChanges: boolean): RoleName => ({ setting, name: name ?? '', fixed: false, initChanges })
  const settings = [
    set('KERNEL_PG_ADMIN_FILE (POSTGRES_USER)', urlUser(adminUrl), false),
    set('DATABASE_URL (GREMION_DB_USER)', urlUser(env.DATABASE_URL), false),
    set('CONTROL_DATABASE_URL (CONTROL_DB_USER)', urlUser(env.CONTROL_DATABASE_URL), false),
    set('PLATFORM_DATABASE_URL (PLATFORM_DB_USER)', urlUser(env.PLATFORM_DATABASE_URL), true),
    set('PANEL_DB_USER', env.PANEL_DB_USER, true),
    set('KERNEL_API_DB_USER', env.KERNEL_API_DB_USER, true),
    set('UI_ENABLEMENT_DB_USER', env.UI_ENABLEMENT_DB_USER, true),
  ]
  const fixed = (name: string, initChanges: boolean): RoleName => ({ setting: name, name, fixed: true, initChanges })
  return [...settings.filter((s) => s.name !== ''), ...CHANGED_BY_INIT.map((n) => fixed(n, true)), ...MADE_ELSEWHERE.map((n) => fixed(n, false))]
}

/** Why init must not run with these names, or null. It names settings and role names only. */
export function roleNameRefusal(names: readonly RoleName[]): string | null {
  const problems: string[] = []
  names.forEach((a, i) => {
    if (!a.fixed && a.initChanges && CUSTOMER_ROLE.test(a.name)) problems.push(`${a.setting} holds ${a.name}, the name of a customer's role`)
    for (const b of names.slice(i + 1)) {
      if (a.name !== b.name || (!a.initChanges && !b.initChanges)) continue
      problems.push(b.fixed ? `${a.setting} holds the name of the fixed role ${b.name}` : `${a.setting} and ${b.setting} both name the role ${a.name}`)
    }
  })
  if (problems.length === 0) return null
  return `${problems.join('; ')}. Each role init makes or changes needs a name of its own. No database role was changed (docs/ops/pooled-stack-layout.md)`
}

export function assertRoleNames(env: Record<string, string | undefined>, adminUrl: string, warn: (line: string) => void = (line) => console.warn(line)): void {
  // no refusal: an address only the app reads may hold a character that no URL allows
  for (const setting of ['DATABASE_URL', 'CONTROL_DATABASE_URL', 'PLATFORM_DATABASE_URL']) {
    const value = env[setting]
    if (value && !URL.canParse(value)) warn(`init: ${setting} cannot be read as an address, so its user is not compared with the other role names`)
  }
  const refusal = roleNameRefusal(stateServerRoleNames(env, adminUrl))
  if (refusal) throw new ProvisioningError('PRECONDITION', refusal)
}
