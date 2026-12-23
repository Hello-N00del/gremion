// @vitest-environment node
// Review Focus 4 (user management, U12a): the handover module's gates are converted to the shared rights check, none is
// left on the old role test, none changes a decision while the module is in shadow, and none asks a question wider than
// the customer.
//
//  (a) every handover site of the check map (the gates in server code; a page and a nav item are declarations) is in its
//      file as `site: '<id>'`, exactly once per map entry of that file and function: converting one gate of a function that
//      holds several, or leaving one out, fails;
//  (b) over the seven old roles every site decides in shadow mode exactly as before the change (the oracle is
//      fixtures/pre-change.json, generated from the old gates of the check map before any edit);
//  (c) a person who has the old role and no grant is one disagreement row (old true, new false) and the old answer;
//  (d) in decide mode the answer is can(): a council admin without a grant is denied, and handover.admin needs the grant;
//  (e) every question is asked for the customer (never 'any-unit': that scope decides what is shown, not a write).
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHECK_MAP, OLD_ROLES } from '@gremion/rights'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  mode: 'shadow' as 'shadow' | 'decide',
  grants: new Set<string>(),
  asked: [] as { right: string; scope: unknown }[],
  logged: [] as { site: string; right: string; oldAllow: boolean; newAllow: boolean; tag: string }[],
}))

vi.mock('$lib/server/rollout', () => ({ getRollout: async (key: string) => (key === 'roster.source' ? 'app' : h.mode) }))
vi.mock('$lib/rights/can', async (original) => ({
  ...(await original<typeof import('$lib/rights/can')>()),
  canStrict: async (_user: unknown, right: string, scope: unknown) => {
    h.asked.push({ right, scope })
    return h.grants.has(right)
  },
}))
vi.mock('$lib/rights/shadow', async (original) => ({
  ...(await original<typeof import('$lib/rights/shadow')>()),
  shadowLog: async (e: { site: string; right: string; oldAllow: boolean; newAllow: boolean; tag: string }) => {
    h.logged.push(e)
  },
}))

import preChange from './fixtures/pre-change.json'
import { createHandoverAccess } from './access'
import { sessionOf } from './screen-actions'
import { screenLoad } from './track-screens'
import { tracksRoute } from './tracks-route'

type Site = { right: string; scope: string; decisions: Record<string, boolean> }
// the sources sit beside this test, in the module and in the copy the app build runs from
const HERE = fileURLToPath(new URL('.', import.meta.url))
const sourceOf = (file: string): string => readFileSync(resolve(HERE, basename(file)), 'utf8')
const SITES = preChange as Record<string, Site>

const mapSites = CHECK_MAP.filter((c) => c.module === 'handover' && !/#(page|nav):/.test(c.site))
const SITE = (fn: string) => mapSites.find((c) => c.site.includes(`#fn:${fn}:`))!.site

const asUser = (role: string) => ({ id: 'u1', roles: [role], groups: [] as string[], loa: 2, authTime: 0 })
const locals = (role: string) => ({ auth: async () => ({ user: asUser(role) }) }) as never

/** The four gates, each as "may this role pass": the way the product asks. */
const GATES: Record<string, (role: string) => Promise<boolean>> = {
  [SITE('createHandoverAccess')]: async (role) =>
    (await createHandoverAccess({ orgUnitIdsForUser: async () => [] }).visibleUnitIds({ id: 'u1', roles: [role] })).admin,
  [SITE('sessionOf')]: async (role) => sessionOf(locals(role)).then(() => true, (e: { status?: number }) => (e.status === 403 ? false : Promise.reject(e))),
  [SITE('screenLoad')]: async (role) => screenLoad(locals(role), async () => 'ran').then(() => true, (e: { status?: number }) => (e.status === 403 ? false : Promise.reject(e))),
  [SITE('guarded')]: async (role) => (await tracksRoute(locals(role), async () => new Response('{}', { status: 200 }))).status === 200,
}

beforeEach(() => {
  h.mode = 'shadow'
  h.grants = new Set()
  h.asked = []
  h.logged = []
})

describe('(a) every handover site of the check map is converted, once', () => {
  it('the map holds the four gates of this module', () => {
    expect(mapSites.map((c) => c.site).sort()).toEqual(Object.keys(SITES).sort())
    expect(mapSites).toHaveLength(4)
  })

  it('each site id is in its file as `site: \'<id>\'`, as often as the map holds that id, and the file holds no other site of this module', () => {
    const files = new Set<string>(mapSites.map((c) => String(c.site).slice(0, String(c.site).indexOf('#'))))
    for (const file of files) {
      const src = sourceOf(file)
      const ids: string[] = mapSites.filter((c) => String(c.site).startsWith(`${file}#`)).map((c) => String(c.site))
      for (const id of ids) {
        const n = src.split(`site: '${id}'`).length - 1
        expect(n, `${id} must appear once as site: '<id>' in ${file}`).toBe(ids.filter((x) => x === id).length)
      }
      expect(src.match(/\bsite: '/g) ?? [], `${file} names a site the check map does not hold`).toHaveLength(ids.length)
    }
  })

  it('no gate of this module still tests a role by hand: the one literal that names the admin role is the gate line of access.ts, beside its checkRight', () => {
    for (const file of ['screen-actions.ts', 'track-screens.ts', 'tracks-route.ts']) {
      const src = sourceOf(file)
      expect(src, file).not.toMatch(/hasRole\(user\.roles, Role\.Member\)\)\s*(throw|return)/)
      expect(src, file).toMatch(/checkRight\(/)
    }
  })
})

describe('(b) in shadow mode every site decides as it did before the change, for each of the seven old roles', () => {
  for (const [site, pre] of Object.entries(SITES)) {
    for (const role of OLD_ROLES) {
      it(`${site.slice(site.indexOf('#') + 1)} for ${role}: ${pre.decisions[role] ? 'allowed' : 'refused'}`, async () => {
        // no grants at all: can() disagrees with every old admission, and must not change one
        expect(await GATES[site]!(role)).toBe(pre.decisions[role]!)
      })
    }
  }
})

describe('(c) a disagreement is one row and the old answer', () => {
  it.each([
    ['createHandoverAccess', 'it-admin', 'handover.admin'],
    ['sessionOf', 'member', 'handover.use'],
    ['screenLoad', 'member', 'handover.use'],
    ['guarded', 'member', 'handover.use'],
  ])('%s: the %s role with no grant is allowed (old), and logged old true / new false', async (fn, role, right) => {
    expect(await GATES[SITE(fn)]!(role)).toBe(true)
    expect(h.logged).toEqual([expect.objectContaining({ site: SITE(fn), right, oldAllow: true, newAllow: false, tag: 'shadow' })])
  })

  it('agreement logs nothing', async () => {
    h.grants = new Set(['handover.use', 'handover.admin'])
    for (const fn of ['createHandoverAccess', 'sessionOf', 'screenLoad', 'guarded']) expect(await GATES[SITE(fn)]!('it-admin')).toBe(true)
    expect(h.logged).toEqual([])
  })
})

describe('(d) in decide mode can() decides', () => {
  beforeEach(() => {
    h.mode = 'decide'
  })

  it('a council admin without the grant is denied by every gate it passed before, and the admin gate stays closed to them', async () => {
    for (const fn of ['sessionOf', 'screenLoad', 'guarded']) expect(await GATES[SITE(fn)]!('council-admin'), fn).toBe(false)
    expect(await GATES[SITE('createHandoverAccess')]!('council-admin')).toBe(false)
  })

  it('a grant opens the gate, whatever the old role says: handover.admin makes the admin flag, handover.use the member gates', async () => {
    h.grants = new Set(['handover.use', 'handover.admin'])
    expect(await GATES[SITE('createHandoverAccess')]!('member')).toBe(true)
    for (const fn of ['sessionOf', 'screenLoad', 'guarded']) expect(await GATES[SITE(fn)]!('guest'), fn).toBe(true)
  })

  it('it-admin without the grant is not an admin of handover any more (handover.admin replaces the role name)', async () => {
    expect(await GATES[SITE('createHandoverAccess')]!('it-admin')).toBe(false)
  })
})

describe('(e) the question is the one of the check map, asked for the customer', () => {
  it('every gate asks its mapped right at scope customer, never any-unit', async () => {
    for (const [site, pre] of Object.entries(SITES)) {
      h.asked = []
      await GATES[site]!('member')
      expect(h.asked, site).toEqual([{ right: pre.right, scope: pre.scope }])
      expect(pre.scope).toBe('customer')
    }
  })
})
