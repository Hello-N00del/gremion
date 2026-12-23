// @vitest-environment node
// Review Focus 4 (user management, U12b): the elections module's gates are converted to the shared rights check, none is
// left on the old role test, and none changes a decision while the module is in shadow.
//
//  (a) every elections site of the check map (the gates in server code; the page is a declaration) is in its file as
//      `site: '<id>'`, exactly once per map entry, and the file holds no other `site: '` literal and no role test;
//  (b) over the seven old roles every site decides in shadow mode exactly as before the change (the oracle is
//      fixtures/pre-change.json, generated from the old gates of the check map before any edit);
//  (c) a person who has the old role and no grant is one disagreement row (old true, new false) and the old answer;
//  (d) in decide mode the answer is can(): the old role without the grant is denied, and a right held in one committee
//      reaches the elections of that committee and no other;
//  (e) each question is asked in its scope: the election's own committee where there is one, the whole customer for the
//      list of everything and the settings page, any committee for the empty creation form.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHECK_MAP, OLD_ROLES } from '@gremion/rights'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const UNIT_A = '00000000-0000-7000-8000-00000000000a'
const UNIT_B = '00000000-0000-7000-8000-00000000000b'

const h = vi.hoisted(() => ({
  mode: 'shadow' as 'shadow' | 'decide',
  grants: new Set<string>(),
  asked: [] as { right: string; scope: unknown }[],
  logged: [] as { site: string; right: string; oldAllow: boolean; newAllow: boolean; tag: string }[],
  answers: [] as { site: string; allowed: boolean }[],
  findAll: 0,
  findVisible: 0,
  rowUnit: '' as string,
  created: 0,
  frozen: 0,
  readFails: false,
}))

vi.mock('$lib/server/rollout', () => ({ getRollout: async (key: string) => (key === 'roster.source' ? 'app' : h.mode) }))
vi.mock('$lib/rights/can', async (original) => ({
  ...(await original<typeof import('$lib/rights/can')>()),
  // a grant is `<right>` (the whole customer) or `<right>@<committee>`
  canStrict: async (_user: unknown, right: string, scope: unknown) => {
    h.asked.push({ right, scope })
    if (h.grants.has(right)) return true
    if (scope === 'any-unit') return [...h.grants].some((g) => g.startsWith(`${right}@`))
    return typeof scope === 'object' && h.grants.has(`${right}@${(scope as { unit: string }).unit}`)
  },
}))
vi.mock('$lib/rights/shadow', async (original) => ({
  ...(await original<typeof import('$lib/rights/shadow')>()),
  shadowLog: async (e: { site: string; right: string; oldAllow: boolean; newAllow: boolean; tag: string }) => {
    h.logged.push(e)
  },
}))
// the answer each site got, whatever the page or handler does with it afterwards
vi.mock('$lib/rights/check', async (original) => {
  const actual = await original<typeof import('$lib/rights/check')>()
  return {
    ...actual,
    checkRight: async (event: never, user: never, spec: Parameters<typeof actual.checkRight>[2]) => {
      const allowed = await actual.checkRight(event, user, spec)
      h.answers.push({ site: spec.site, allowed })
      return allowed
    },
  }
})
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/elections/election-db', () => {
  const row = () => ({ helios_uuid: 'uuid-1', org_unit_id: h.rowUnit, calendar_linked: false })
  return {
    ElectionDb: {
      findAll: async () => (h.findAll++, []),
      findVisibleToUser: async () => {
        if (h.readFails) throw new TypeError('the roster is not answered from nothing')
        h.findVisible++
        return []
      },
      findByHeliosUuid: async () => row(),
      insert: async () => (h.created++, row()),
      markCalendarLinked: async () => {},
    },
  }
})
vi.mock('$lib/server/elections/helios-client', async (original) => ({
  ...(await original<typeof import('$lib/server/elections/helios-client')>()),
  heliosBase: () => 'http://helios.example.org',
  deriveLifecycle: () => 'draft',
  HeliosClient: {
    getElection: async () => ({ uuid: 'uuid-1' }),
    createElection: async () => ({ uuid: 'uuid-1', name: 'n' }),
    setQuestions: async () => {},
    bulkUploadVoters: async () => {},
    listVoters: async () => [],
    freeze: async () => {
      h.frozen++
    },
  },
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: async () => [],
  listOrgUnitMembers: async () => [],
  isMemberOf: async () => true,
}))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => ({ getUser: async () => ({}) }) }))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({}) }))
vi.mock('$lib/server/module-karenz/retained/views', () => ({ retainedViewsForPage: async () => [] }))

import preChange from './fixtures/pre-change.json'
import { electionsManifest } from '../../modules/manifests/elections'
import { GET, POST } from '../../../routes/api/elections/+server'
import { load as listLoad } from '../../../routes/elections/+page.server'
import { load as settingsLoad } from '../../../routes/elections/manage/+page.server'
import { load as newLoad } from '../../../routes/elections/new/+page.server'
import { load as detailLoad } from '../../../routes/elections/[id]/+page.server'
import { actions as manageActions, load as manageLoad } from '../../../routes/elections/[id]/manage/+page.server'

type Site = { right: string; scope: string; decisions: Record<string, boolean> }
const SITES = preChange as Record<string, Site>
const APP = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..')
const PREFIX = 'modules/elections/app/'
const sourceOf = (file: string): string => readFileSync(resolve(APP, file.slice(PREFIX.length)), 'utf8')
const mapSites = CHECK_MAP.filter((c) => c.module === 'elections' && !/#(page|nav):/.test(c.site))
const SITE = (file: string, id: string): string => `${PREFIX}routes/${file}#${id}`

const event = (role: string, committeeId = UNIT_A) =>
  ({
    locals: { auth: async () => ({ user: { id: 'u1', roles: [role], groups: [] as string[] } }), tenant: { id: 't1' } },
    params: { id: 'uuid-1' },
    request: new Request('http://x/api/elections', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ committeeId, questions: [], removedVoterEmails: [] }) }),
    fetch: async () => ({ ok: false }),
  }) as never

/** Run a handler; a refusal or redirect is an answer, not a test failure. Returns the status. */
async function status(run: () => unknown): Promise<number> {
  try {
    const out = (await run()) as { status?: number } | undefined
    return out?.status ?? 200
  } catch (err) {
    const s = (err as { status?: number } | null)?.status
    if (s === undefined) throw err
    return s
  }
}

/** Which handler holds each site. */
const HANDLERS: Record<string, (role: string, committeeId?: string) => Promise<number>> = {
  'api/elections/+server.ts#GET': (r) => status(() => GET(event(r))),
  'api/elections/+server.ts#POST': (r, c) => status(() => POST(event(r, c))),
  'elections/+page.server.ts#load': (r) => status(() => listLoad(event(r))),
  'elections/manage/+page.server.ts#load': (r) => status(() => settingsLoad(event(r))),
  'elections/new/+page.server.ts#load': (r) => status(() => newLoad(event(r))),
  'elections/[id]/+page.server.ts#load': (r) => status(() => detailLoad(event(r))),
  'elections/[id]/manage/+page.server.ts#load': (r) => status(() => manageLoad(event(r))),
  'elections/[id]/manage/+page.server.ts#action': (r) => status(() => manageActions.freeze!(event(r))),
}
const handlerOf = (site: string) => HANDLERS[site.slice(`${PREFIX}routes/`.length).replace(/:[^#]*:\d+$/, '')]!

async function decide(site: string, role: string): Promise<boolean> {
  h.answers = []
  await handlerOf(site)(role)
  return h.answers.find((a) => a.site === site)?.allowed ?? false
}

beforeEach(() => {
  Object.assign(h, { mode: 'shadow', grants: new Set<string>(), asked: [], logged: [], answers: [], findAll: 0, findVisible: 0, rowUnit: UNIT_A, created: 0, frozen: 0, readFails: false })
})

describe('(a) every elections site of the check map is converted, once', () => {
  it('the fixture holds exactly the gates of this module', () => {
    expect(mapSites.map((c) => c.site).sort()).toEqual(Object.keys(SITES).sort())
    expect(mapSites).toHaveLength(14)
  })

  it('each site id is in its file as `site: \'<id>\'` once, the file holds no other site and no role test', () => {
    const files = new Set<string>(mapSites.map((c) => String(c.site).slice(0, String(c.site).indexOf('#'))))
    for (const file of files) {
      const src = sourceOf(file)
      const ids: string[] = mapSites.filter((c) => String(c.site).startsWith(`${file}#`)).map((c) => String(c.site))
      for (const id of ids) expect(src.split(`site: '${id}'`).length - 1, `${id} in ${file}`).toBe(1)
      expect(src.match(/\bsite: '/g) ?? [], `${file} names a site the check map does not hold`).toHaveLength(ids.length)
      expect(src, `${file} still tests a role by hand`).not.toMatch(/hasRole\(/)
    }
  })

  it('the page declares the right of the check map', () => {
    expect(electionsManifest.pages).toEqual([expect.objectContaining({ segment: 'elections', right: 'elections.view' })])
  })
})

describe('(b) in shadow mode every site decides as it did before the change, for each of the seven old roles', () => {
  for (const [site, pre] of Object.entries(SITES)) {
    for (const role of OLD_ROLES) {
      it(`${site.slice(`${PREFIX}routes/`.length)} for ${role}: ${pre.decisions[role] ? 'allowed' : 'refused'}`, async () => {
        // no grants at all: can() disagrees with every old admission, and must not change one
        expect(await decide(site, role)).toBe(pre.decisions[role]!)
      })
    }
  }

  it('the answer is what the handler does: the list of everything, the creation and the freeze', async () => {
    await HANDLERS['api/elections/+server.ts#GET']!('member')
    expect([h.findAll, h.findVisible]).toEqual([0, 1])
    await HANDLERS['api/elections/+server.ts#GET']!('council-admin')
    expect([h.findAll, h.findVisible]).toEqual([1, 1])
    expect(await HANDLERS['api/elections/+server.ts#POST']!('it-admin')).toBe(201)
    expect(await HANDLERS['api/elections/+server.ts#POST']!('member')).toBe(403)
    expect(h.created).toBe(1)
    expect(await HANDLERS['elections/[id]/manage/+page.server.ts#action']!('member')).toBe(403)
    expect(await HANDLERS['elections/[id]/manage/+page.server.ts#action']!('council-admin')).toBe(302)
    expect(h.frozen).toBe(1)
  })
})

describe('(c) a disagreement is one row and the old answer', () => {
  it.each(Object.entries(SITES))('%s: the it-admin with no grant is allowed (old) and logged old true / new false', async (site, pre) => {
    expect(await decide(site, 'it-admin')).toBe(pre.decisions['it-admin']!)
    expect(h.logged.filter((l) => l.site === site)).toEqual([expect.objectContaining({ right: pre.right, oldAllow: true, newAllow: false, tag: 'shadow' })])
  })

  it('agreement logs nothing', async () => {
    h.grants = new Set(['elections.view', 'elections.create', 'elections.manage'])
    for (const site of Object.keys(SITES)) await decide(site, 'it-admin')
    expect(h.logged).toEqual([])
  })
})

describe('(d) in decide mode can() decides', () => {
  beforeEach(() => {
    h.mode = 'decide'
  })

  it('a council admin who may only look reaches every gate, and every other one refuses', async () => {
    h.grants = new Set(['elections.view'])
    for (const [site, pre] of Object.entries(SITES)) {
      h.answers = []
      await handlerOf(site)('council-admin')
      const answer = h.answers.find((a) => a.site === site)
      expect(answer, `${site} was not asked`).toBeDefined()
      expect(answer!.allowed, site).toBe(pre.right === 'elections.view')
    }
  })

  it('a person who may create in one committee only gets the button for a new election in the list, not the list of everything', async () => {
    h.grants = new Set(['elections.view', `elections.create@${UNIT_A}`])
    const data = (await listLoad(event('member'))) as { isAdmin: boolean; canCreate: boolean }
    expect(data).toMatchObject({ isAdmin: false, canCreate: true })
    expect([h.findAll, h.findVisible]).toEqual([0, 1])
    h.grants = new Set(['elections.view'])
    expect(await listLoad(event('council-admin'))).toMatchObject({ canCreate: false })
  })

  it('a right held in one committee reaches the elections of that committee only', async () => {
    h.grants = new Set(['elections.view', `elections.manage@${UNIT_A}`, `elections.create@${UNIT_A}`])
    const manage = 'elections/[id]/manage/+page.server.ts'
    expect(await HANDLERS[`${manage}#load`]!('member')).toBe(200)
    expect(await HANDLERS['api/elections/+server.ts#POST']!('member', UNIT_A)).toBe(201)
    expect(await HANDLERS['api/elections/+server.ts#POST']!('member', UNIT_B)).toBe(403)
    h.rowUnit = UNIT_B
    expect(await HANDLERS[`${manage}#load`]!('member')).toBe(403)
    expect(await HANDLERS[`${manage}#action`]!('member')).toBe(403)
    expect([h.created, h.frozen]).toEqual([1, 0])
  })

  it('the empty creation form opens for a person who may create in some committee, the list of everything does not', async () => {
    h.grants = new Set(['elections.view', `elections.create@${UNIT_A}`, `elections.manage@${UNIT_A}`])
    expect(await HANDLERS['elections/new/+page.server.ts#load']!('member')).toBe(200)
    expect(await HANDLERS['elections/manage/+page.server.ts#load']!('member')).toBe(403)
    await HANDLERS['api/elections/+server.ts#GET']!('member')
    expect([h.findAll, h.findVisible]).toEqual([0, 1])
  })
})

describe('(e) each question is the one of the check map, in its scope', () => {
  const SCOPES: Record<string, unknown> = {
    [SITE('api/elections/+server.ts', 'GET:GET:2')]: 'customer',
    [SITE('api/elections/+server.ts', 'POST:POST:2')]: { unit: UNIT_A },
    [SITE('elections/+page.server.ts', 'load:load:2')]: 'customer',
    [SITE('elections/+page.server.ts', 'load:load:3')]: 'any-unit',
    [SITE('elections/manage/+page.server.ts', 'load:load:1')]: 'customer',
    [SITE('elections/new/+page.server.ts', 'load:load:2')]: 'any-unit',
    [SITE('elections/[id]/+page.server.ts', 'load:load:2')]: { unit: UNIT_A },
    [SITE('elections/[id]/manage/+page.server.ts', 'load:load:1')]: { unit: UNIT_A },
    [SITE('elections/[id]/manage/+page.server.ts', 'action:freeze:1')]: { unit: UNIT_A },
  }

  it.each(Object.entries(SITES))('%s asks its mapped right', async (site, pre) => {
    const asked: { right: string; scope: unknown }[] = []
    h.answers = []
    const before = h.asked.length
    await handlerOf(site)('it-admin')
    const at = h.answers.findIndex((a) => a.site === site)
    asked.push(h.asked[before + at]!)
    expect(asked).toEqual([{ right: pre.right, scope: SCOPES[site] ?? 'customer' }])
  })
})

describe('the create request reads its body for the second gate without changing who is told what', () => {
  const plainText = (role: string) =>
    ({ ...(event(role) as object), request: new Request('http://x/api/elections', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }) }) as never

  it('a refused caller gets the 403 whatever the body is declared as', async () => {
    expect(await status(() => POST(plainText('member')))).toBe(403)
  })

  it('an admitted caller still gets the 415 for a body that is not declared as JSON', async () => {
    expect(await status(() => POST(plainText('council-admin')))).toBe(415)
    expect(h.created).toBe(0)
  })
})

describe('a read of the elections that fails', () => {
  it('is told to the page and logged by its class, not shown as an empty list', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.readFails = true
    expect(await listLoad(event('member'))).toMatchObject({ elections: [], loadFailed: true })
    const said = logged.mock.calls.flat().join(' ')
    expect(said).toContain('TypeError')
    expect(said).not.toContain('nothing')
    expect(said).not.toContain('u1')
    logged.mockRestore()
  })

  it('a read that works says nothing', async () => {
    expect(await listLoad(event('member'))).toMatchObject({ loadFailed: false })
  })
})
