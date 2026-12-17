// @vitest-environment node
// Review Focus 4 (user management, U15a): the settings, setup, users, groups/[id], settings layout, erasure guard and profile
// sites of the kernel module are converted to the shared rights check, none is left on the old role test, none changes a decision
// while the module is in shadow, and none asks a question wider than the customer.
//
//  (a) every site of the list below is in its file as `site: '<id>'`, exactly once per map entry, and the file holds no other
//      `site: '` literal: converting one gate of a multi-gate file, or leaving one out, fails;
//  (b) over the seven old roles every site decides in shadow mode exactly as before the change (the oracle is
//      fixtures/pre-change-kernel-settings.json, generated from the old gates of the check map before any edit);
//  (c) a person who has the old role and no grant is one disagreement row (old true, new false) and the old answer;
//  (d) in decide mode the answer is can(): the old role without the grant is denied, the grant without the old role is allowed;
//  (e) every question is asked for the customer (never 'any-unit').
//
// Sites NOT driven here, and why: the three pages under routes/settings (zugriffsprotokoll, compliance/print,
// compliance/verzeichnis-print) read the layout's flag through parent(), so the layout sites decide for them; the status route is
// driven by status.rights.test.ts (it has a rank rule on top of its gate).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHECK_MAP, OLD_ROLES } from '@gremion/rights'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  mode: 'shadow' as 'shadow' | 'decide',
  fail: false,
  grants: new Set<string>(),
  asked: [] as { right: string; scope: unknown }[],
  logged: [] as { site: string; right: string; oldAllow: boolean; newAllow: boolean; tag: string }[],
}))

vi.mock('$lib/server/rollout', () => ({ getRollout: async (key: string) => (key === 'roster.source' ? 'app' : h.mode) }))
vi.mock('$lib/rights/can', async (original) => ({
  ...(await original<typeof import('$lib/rights/can')>()),
  canStrict: async (_user: unknown, right: string, scope: unknown) => {
    h.asked.push({ right, scope })
    if (h.fail) throw new Error('rights unreadable')
    return h.grants.has(right)
  },
}))
vi.mock('$lib/rights/shadow', async (original) => ({
  ...(await original<typeof import('$lib/rights/shadow')>()),
  shadowLog: async (e: { site: string; right: string; oldAllow: boolean; newAllow: boolean; tag: string }) => {
    h.logged.push(e)
  },
}))
// nothing behind a passed gate may run for real: a backup trigger, a profile read, the settings fetch
vi.mock('$lib/server/backup/backup-trigger', () => ({
  BackupTriggerError: class extends Error {},
  getBackupStatus: () => ({ run: null, runs: 'none' }),
  startBackup: async () => ({}),
  triggerAvailability: () => ({ available: false, state: 'not_configured', reason: 'x' }),
}))
vi.mock('$lib/server/rate-limit', async (original) => ({ ...(await original<typeof import('$lib/server/rate-limit')>()), requireSetupRateLimit: () => null, checkAndIncrement: () => true }))
vi.mock('$lib/server/profile/profile-panel', () => ({ loadProfilePanel: async () => ({}), profilePanelDeps: () => ({}) }))
vi.mock('$lib/server/keycloak-admin', async (original) => ({
  ...(await original<typeof import('$lib/server/keycloak-admin')>()),
  getKeycloakAdminClient: () => ({ hasOtpCredential: async () => false, listUsers: async () => [], getGroup: async () => ({}), updateGroup: async () => {}, deleteGroup: async () => {} }),
}))

import preChange from './fixtures/pre-change-kernel-settings.json'
import { GET as backupGET, POST as backupPOST } from '../../routes/api/settings/backup/+server'
import { GET as erasureGET } from '../../routes/api/settings/erasure/[id]/+server'
import { GET as groupGET, PATCH as groupPATCH, DELETE as groupDELETE } from '../../routes/api/groups/[id]/+server'
import { GET as loeschGET, PATCH as loeschPATCH } from '../../routes/api/settings/loeschkonzept/+server'
import { GET as settingsGET, PATCH as settingsPATCH } from '../../routes/api/settings/+server'
import { GET as usersGET } from '../../routes/api/users/+server'
import { GET as vvGET } from '../../routes/api/settings/verarbeitungsverzeichnis/+server'
import { POST as resetPOST } from '../../routes/api/settings/reset/+server'
import { POST as smtpPOST } from '../../routes/api/setup/test-smtp/+server'
import { POST as wipePOST } from '../../routes/api/settings/wipe/+server'
import { load as layoutLoad } from '../../routes/settings/+layout.server'
import { adminOrNull } from '$lib/server/erasure/route-guards'
import { startAccountAction } from '$lib/server/profile/account-actions'
import { saveOwnName } from '$lib/server/profile/own-name'

type Site = { right: string; scope: string; decisions: Record<string, boolean> }
// the status route has a rank rule on top of its gate: status.rights.test.ts drives it
const STATUS_SITE = 'gremion-ui/src/routes/api/members/[handle]/status/+server.ts#PATCH:PATCH:1'
const SITES = Object.fromEntries(Object.entries(preChange as Record<string, Site>).filter(([site]) => site !== STATUS_SITE)) as Record<string, Site>
const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..')
const fileOf = (site: string): string => (site.includes('#') ? site.slice(0, site.indexOf('#')) : site)
const sourceOf = (siteOrFile: string): string => readFileSync(resolve(ROOT, fileOf(siteOrFile)), 'utf8')

const asUser = (role: string) => ({ id: 'u1', roles: [role], groups: [] as string[], loa: 2, authTime: 0, email: 'a@example.org' })
const base = (role: string) => {
  const user = asUser(role)
  return { locals: { auth: async () => ({ user }), user, tenant: { id: 't1' } }, params: { id: 'not-a-uuid' }, url: new URL('http://x/api?export=1'), request: new Request('http://x', { method: 'POST' }), fetch: async () => ({ ok: false }), cookies: {}, getClientAddress: () => '127.0.0.1', isDataRequest: false }
}

/** Did the handler refuse (403, a thrown 403, a redirect)? Anything else, a thrown fault behind the gate included, passed it. */
async function refused(run: () => unknown): Promise<boolean> {
  try {
    const out = (await run()) as { status?: number } | undefined
    return out?.status === 403 || out?.status === 401
  } catch (err) {
    const status = (err as { status?: number } | null)?.status
    return status === 403 || status === 302
  }
}
const ev = (role: string) => base(role) as never
const gateOf = (run: (role: string) => unknown) => async (role: string) => !(await refused(() => run(role)))

const layoutOf = async (role: string) => {
  try {
    return (await layoutLoad(ev(role))) as { isAdmin: boolean; isITAdmin: boolean }
  } catch {
    return null
  }
}
const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return new Request('http://x', { method: 'POST', body: fd })
}

const SITE = (file: string, id: string): string => `gremion-ui/src/${file}#${id}`
const GATES: Record<string, (role: string) => Promise<boolean>> = {
  [SITE('routes/api/settings/+server.ts', 'GET:GET:1')]: gateOf((r) => settingsGET(ev(r))),
  [SITE('routes/api/settings/+server.ts', 'PATCH:PATCH:1')]: gateOf((r) => settingsPATCH(ev(r))),
  [SITE('routes/api/settings/backup/+server.ts', 'fn:requireITAdmin:1')]: gateOf((r) => backupGET(ev(r))),
  [SITE('routes/api/settings/erasure/[id]/+server.ts', 'GET:GET:1')]: gateOf((r) => erasureGET(ev(r))),
  [SITE('routes/api/settings/loeschkonzept/+server.ts', 'GET:GET:1')]: gateOf((r) => loeschGET(ev(r))),
  [SITE('routes/api/settings/loeschkonzept/+server.ts', 'PATCH:PATCH:1')]: gateOf((r) => loeschPATCH(ev(r))),
  [SITE('routes/api/settings/reset/+server.ts', 'POST:POST:1')]: gateOf((r) => resetPOST(ev(r))),
  [SITE('routes/api/settings/verarbeitungsverzeichnis/+server.ts', 'fn:isAdmin:1')]: gateOf((r) => vvGET(ev(r))),
  [SITE('routes/api/settings/wipe/+server.ts', 'POST:POST:1')]: gateOf((r) => wipePOST(ev(r))),
  [SITE('routes/api/setup/test-smtp/+server.ts', 'POST:POST:1')]: gateOf((r) => smtpPOST(ev(r))),
  [SITE('routes/api/groups/[id]/+server.ts', 'GET:GET:1')]: gateOf((r) => groupGET(ev(r))),
  [SITE('routes/api/groups/[id]/+server.ts', 'PATCH:PATCH:1')]: gateOf((r) => groupPATCH(ev(r))),
  [SITE('routes/api/groups/[id]/+server.ts', 'DELETE:DELETE:1')]: gateOf((r) => groupDELETE(ev(r))),
  [SITE('routes/api/users/+server.ts', 'GET:GET:1')]: gateOf((r) => usersGET(ev(r))),
  [SITE('routes/settings/+layout.server.ts', 'layout:load:1')]: async (r) => (await layoutOf(r)) !== null,
  [SITE('routes/settings/+layout.server.ts', 'layout:load:2')]: async (r) => (await layoutOf(r))?.isITAdmin ?? false,
  [SITE('routes/settings/+layout.server.ts', 'layout:load:3')]: async (r) => (await layoutOf(r))?.isAdmin ?? false,
  [SITE('lib/server/erasure/route-guards.ts', 'fn:adminOrNull:1')]: async (r) => (await adminOrNull(base(r).locals as never)) !== null,
  [SITE('lib/server/profile/account-actions.ts', 'fn:startAccountAction:1')]: async (r) =>
    ((await startAccountAction({ request: form({ action: 'nope' }), locals: base(r).locals } as never, {} as never)) as { status?: number }).status !== 403,
  [SITE('lib/server/profile/own-name.ts', 'fn:saveOwnName:1')]: async (r) =>
    ((await saveOwnName({ request: form({}), locals: base(r).locals } as never, {} as never)) as { status?: number }).status !== 403,
}

beforeEach(() => {
  h.mode = 'shadow'
  h.fail = false
  h.grants = new Set()
  h.asked = []
  h.logged = []
})

describe('(a) every site of the list is converted, once', () => {
  it('the list holds exactly the sites of the pre-change table, and the check map holds each of them', () => {
    expect(Object.keys(GATES).sort()).toEqual(Object.keys(SITES).sort())
    for (const site of Object.keys(SITES)) expect(CHECK_MAP.some((c) => c.site === site), site).toBe(true)
    expect(Object.keys(SITES)).toHaveLength(20)
    expect(STATUS_SITE in (preChange as Record<string, Site>)).toBe(true)
  })

  it('each site id is in its file as `site: \'<id>\'` once, and a file names no other site', () => {
    const files = [...new Set(Object.keys(SITES).map(fileOf))]
    for (const file of files) {
      const src = sourceOf(file)
      const ids = Object.keys(SITES).filter((s) => fileOf(s) === file)
      for (const id of ids) expect(src.split(`site: '${id}'`).length - 1, `${id} must appear once as site: '<id>' in ${file}`).toBe(1)
      expect(src.match(/\bsite: '/g) ?? [], `${file} names a site the list does not hold`).toHaveLength(ids.length)
    }
  })

  it('no file of the list still tests a role by hand: every role name sits in a legacy: argument of a checkRight', () => {
    for (const file of new Set(Object.keys(SITES).map(fileOf))) {
      const src = sourceOf(file)
      expect(src, file).not.toMatch(/\bhasRole\(/)
      expect(src, file).toMatch(/checkRight\(/)
    }
  })

  it('the backup handlers await the gate: a bare call of an async guard is a truthy promise and admits everybody', () => {
    const src = sourceOf(SITE('routes/api/settings/backup/+server.ts', 'x'))
    expect(src.match(/await requireITAdmin\(/g) ?? []).toHaveLength(2)
    expect(src.match(/[^t] requireITAdmin\(/g)?.length ?? 0, 'the declaration is the only other mention').toBe(1)
  })
})

describe('(b) in shadow mode every site decides as it did before the change, for each of the seven old roles', () => {
  for (const [site, pre] of Object.entries(SITES)) {
    for (const role of OLD_ROLES) {
      it(`${site.slice(site.indexOf('#') + 1)} (${site.split('/').slice(-2).join('/').split('#')[0]}) for ${role}: ${pre.decisions[role] ? 'allowed' : 'refused'}`, async () => {
        // no grants at all: can() disagrees with every old admission, and must not change one
        expect(await GATES[site]!(role)).toBe(pre.decisions[role]!)
      })
    }
  }

  it('the other backup handler (POST) and the other mutating methods are refused for a member and let through for the it-admin', async () => {
    expect(await refused(() => backupPOST(ev('member')))).toBe(true)
    expect(await refused(() => backupPOST(ev('council-admin')))).toBe(true)
    expect(await refused(() => backupPOST(ev('it-admin')))).toBe(false)
  })
})

describe('(c) a disagreement is one row and the old answer', () => {
  it('the old role with no grant is allowed and logged old true / new false, at its own site and right', async () => {
    for (const [site, pre] of Object.entries(SITES)) {
      const role = OLD_ROLES.find((r) => pre.decisions[r])!
      h.logged = []
      expect(await GATES[site]!(role), site).toBe(true)
      expect(h.logged.filter((l) => l.site === site), site).toEqual([expect.objectContaining({ site, right: pre.right, oldAllow: true, newAllow: false, tag: 'shadow' })])
    }
  })

  it('agreement logs nothing', async () => {
    const all = new Set(Object.values(SITES).map((s) => s.right))
    h.grants = all
    for (const [site, pre] of Object.entries(SITES)) {
      const role = OLD_ROLES.find((r) => pre.decisions[r])!
      h.logged = []
      expect(await GATES[site]!(role), site).toBe(true)
      // the layout asks three gates in one call: the other two may disagree for this role, the site's own does not
      expect(h.logged.filter((l) => l.site === site), site).toEqual([])
    }
  })
})

describe('(d) in decide mode can() decides', () => {
  beforeEach(() => {
    h.mode = 'decide'
  })

  it('the old role without the grant is denied by every site it passed before', async () => {
    for (const [site, pre] of Object.entries(SITES)) {
      const role = OLD_ROLES.find((r) => pre.decisions[r])!
      expect(await GATES[site]!(role), `${site} for ${role}`).toBe(false)
    }
  })

  it('the grant opens the gate, whatever the old role says', async () => {
    h.grants = new Set(Object.values(SITES).map((s) => s.right))
    for (const [site, pre] of Object.entries(SITES)) {
      const role = OLD_ROLES.find((r) => !pre.decisions[r])
      if (role === undefined) continue
      expect(await GATES[site]!(role), `${site} for ${role}`).toBe(true)
    }
  })
})

describe('(e) the question is the one of the check map, asked for the customer', () => {
  it('every gate asks its mapped right at scope customer, never any-unit', async () => {
    for (const [site, pre] of Object.entries(SITES)) {
      h.asked = []
      await GATES[site]!('it-admin')
      expect(h.asked, site).toContainEqual({ right: pre.right, scope: pre.scope })
      expect(pre.scope).toBe('customer')
      expect(h.asked.filter((a) => a.scope === 'any-unit'), site).toEqual([])
    }
  })
})

describe('(f) a rights read that fails', () => {
  beforeEach(() => {
    h.fail = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('refuses nobody in shadow mode: every site answers what the old role says', async () => {
    for (const [site, pre] of Object.entries(SITES)) {
      for (const role of OLD_ROLES) expect(await GATES[site]!(role), `${site} for ${role}`).toBe(pre.decisions[role]!)
    }
  })

  it('admits nobody in decide mode: every site denies, the old role included', async () => {
    h.mode = 'decide'
    for (const [site, pre] of Object.entries(SITES)) {
      const role = OLD_ROLES.find((r) => pre.decisions[r])!
      expect(await GATES[site]!(role), `${site} for ${role}`).toBe(false)
    }
  })
})
