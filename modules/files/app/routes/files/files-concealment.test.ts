// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextcloudResponseError } from '$lib/server/files/nextcloud-client'

// ONE concealment rule for a unit that is visible to its own committee only (org_units.visibility = committee_only):
// somebody who is not in it is not told the unit exists, on any surface of the files module. The walk below takes
// the surfaces in the order a person meets them (sidebar, address bar name, page, API) and asks each as a
// non-member and as a member. Only the database reads and the files backend are stubbed: the visibility rule, the
// unit folder look-up and the three route handlers are the real ones, so the surfaces cannot drift apart unseen.
const UNIT = '0192f0c4-1111-7000-8000-000000000001'
const OPEN_UNIT = '0192f0c4-2222-7000-8000-000000000002'
const UNKNOWN = '0192f0c4-9999-7000-8000-000000000009'
const MOUNT = 'Vorstand (80a707af7d-67ef440a)'
const OPEN_MOUNT = 'Fachschaft (80a707af7d-91c2d3e4)'
const MEMBER = 'u-member'
const OUTSIDER = 'u-outsider'
const GUEST_MEMBER = 'u-guest-member'

const h = vi.hoisted(() => ({
  propfind: vi.fn(),
  units: [] as Array<Record<string, unknown>>,
  memberOf: new Map<string, string[]>(),
}))

vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: async () => h.units,
  getOrgUnit: async (id: string) => h.units.find((u) => u.id === id) ?? null,
  isMemberOf: async (unitId: string, userId: string) => (h.memberOf.get(userId) ?? []).includes(unitId),
  getOrgUnitIdsForUser: async (userId: string) => h.memberOf.get(userId) ?? [],
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({
  getResource: async (unitId: string) => ({ external_id: unitId === UNIT ? '7:ou-k-a' : '8:ou-k-b' }),
}))
vi.mock('$lib/server/files/nextcloud-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/nextcloud-client')>()),
  createNextcloudClient: () => ({
    listGroupFolders: async () => [
      { id: 7, mountPoint: MOUNT, groups: ['ou-k-a'] },
      { id: 8, mountPoint: OPEN_MOUNT, groups: ['ou-k-b'] },
    ],
  }),
}))
vi.mock('$lib/server/files/backend/resolve', () => ({
  resolveFilesBackendOr503: () => ({ propfind: h.propfind }),
}))
vi.mock('$lib/server/files/stale-address', () => ({ lookupCurrentAddress: async () => null }))
// the sidebar loads the page as an administrator too; the storage figure has its own tests
vi.mock('$lib/server/files/storage-limit', () => ({ assertRoomFor: async () => () => undefined, incomingBytes: () => 0, storageOverview: async () => null }))

import { load as sidebarLoad } from './+page.server'
import { load as layoutLoad } from './+layout.server'
import { load as pageLoad } from './[...path]/+page.server'
import { GET } from '../api/files/[...path]/+server'

type User = { id: string; roles: string[] }
const unit = (id: string, name: string, visibility: 'all_members' | 'committee_only') => ({
  id, name, visibility, wants_nextcloud_folder: true, wants_matrix_room: false,
})
const member: User = { id: MEMBER, roles: ['member'] }
const outsider: User = { id: OUTSIDER, roles: ['member'] }
const admin: User = { id: 'u-admin', roles: ['council-admin'] }
// in a unit, but without the Member role: the list and the single answers must agree about such a person
const guestMember: User = { id: GUEST_MEMBER, roles: ['guest'] }

const locals = (user: User) => ({ auth: async () => ({ user }), user, accessToken: 'tok', accessTokenExpires: null })
const nc = (status: number) =>
  new NextcloudResponseError({ method: 'PROPFIND', path: '/x', status, contentType: 'application/xml', bodySnippet: '' })

/** What Nextcloud shows each person: the folder of a unit they are not in is a 404, their own folders answer. */
function nextcloudAnswers() {
  h.propfind.mockImplementation(async (webdavPath: string, uname: string, depth?: string) => {
    const inUnit = (h.memberOf.get(uname) ?? []).includes(UNIT)
    const plain = decodeURIComponent(webdavPath)
    if (plain.includes(MOUNT) && !inUnit && uname !== 'u-admin') throw nc(404)
    if (webdavPath.includes(UNKNOWN)) throw nc(404)
    // Depth 0 answers with the entry that was asked about: every path here is a folder
    return depth === '0' ? [{ isCollection: true }] : []
  })
}

async function sidebar(user: User, query = '') {
  return (sidebarLoad as unknown as (e: unknown) => Promise<{ workspaces: Array<{ id: string }>; initialWorkspace: string }>)({
    locals: locals(user),
    url: new URL(`http://localhost/files${query}`),
  })
}
async function layout(user: User, path: string) {
  return (layoutLoad as unknown as (e: unknown) => Promise<{ crumbOverrides: Record<string, string | null>; unitNames: Record<string, string> }>)({
    locals: locals(user),
    url: new URL(`http://localhost${path}`),
  })
}
async function page(user: User, path: string): Promise<{ status: number; message?: string }> {
  try {
    await (pageLoad as unknown as (e: unknown) => Promise<unknown>)({ locals: locals(user), params: { path }, url: new URL(`http://localhost/files/${path}`) })
    return { status: 200 }
  } catch (e) {
    const err = e as { status?: number; body?: { message?: string } }
    return { status: err.status ?? 500, message: err.body?.message }
  }
}
async function api(user: User, path: string): Promise<{ status: number; text: string }> {
  const event = {
    params: { path },
    locals: locals(user),
    url: new URL(`http://localhost/api/files/${path}`),
    request: new Request(`http://localhost/api/files/${path}`),
  }
  try {
    const res = await (GET as unknown as (e: unknown) => Promise<Response>)(event)
    return { status: res.status, text: await res.text() }
  } catch (e) {
    const err = e as { status?: number; body?: { message?: string } }
    return { status: err.status ?? 500, text: err.body?.message ?? '' }
  }
}

beforeEach(() => {
  h.units = [unit(UNIT, 'Vorstand', 'committee_only'), unit(OPEN_UNIT, 'Fachschaft', 'all_members')]
  h.memberOf = new Map([[MEMBER, [UNIT]], [GUEST_MEMBER, [OPEN_UNIT]]])
  h.propfind.mockReset()
  nextcloudAnswers()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('a committee_only unit, met as somebody who is not in it', () => {
  it('is not in the sidebar, and a deep link to it opens the root', async () => {
    const out = await sidebar(outsider, `?ou=${UNIT}`)
    expect(out.workspaces.map((w) => w.id)).toEqual([OPEN_UNIT])
    expect(out.initialWorkspace).toBe('')
  })

  it('is not named in the top bar or the breadcrumb: the address shows the id, nothing more', async () => {
    expect(await layout(outsider, `/files/${UNIT}/Protokolle`)).toEqual({ crumbOverrides: {}, unitNames: {} })
  })

  it('answers the page exactly like an id that is not there: the 404 page', async () => {
    const hidden = await page(outsider, `${UNIT}/Protokolle`)
    const unknown = await page(outsider, `${UNKNOWN}/Protokolle`)
    expect(hidden).toEqual({ status: 404, message: 'folder_gone' })
    expect(hidden).toEqual(unknown)
    expect(await page(outsider, UNIT)).toEqual(unknown)
  })

  it('answers the API like the page: a plain 404, the same as for an id that is not there', async () => {
    const hidden = await api(outsider, UNIT)
    const unknown = await api(outsider, UNKNOWN)
    expect(hidden.status).toBe(404)
    expect(hidden).toEqual(unknown)
  })

  it('still shows an all_members unit it is allowed to see, everywhere', async () => {
    expect((await sidebar(outsider)).workspaces.map((w) => w.id)).toEqual([OPEN_UNIT])
    expect((await layout(outsider, `/files/${OPEN_UNIT}`)).unitNames).toEqual({ [OPEN_UNIT]: 'Fachschaft' })
    expect((await page(outsider, OPEN_UNIT)).status).toBe(200)
  })
})

describe('the same unit, met as a member of it', () => {
  it('is listed, named and opens', async () => {
    expect((await sidebar(member, `?ou=${UNIT}`))).toMatchObject({ initialWorkspace: UNIT })
    expect((await sidebar(member)).workspaces.map((w) => w.id).sort()).toEqual([UNIT, OPEN_UNIT].sort())
    expect((await layout(member, `/files/${UNIT}/x`)).unitNames).toEqual({ [UNIT]: 'Vorstand' })
    expect((await page(member, `${UNIT}/Protokolle`)).status).toBe(200)
    expect((await api(member, UNIT)).status).toBe(200)
  })

  it('who has no folder rights (Nextcloud shows them nothing) keeps the no-access state, not a 404', async () => {
    h.propfind.mockRejectedValue(nc(404))
    expect((await page(member, UNIT)).status).toBe(200)
    const res = await api(member, UNIT)
    expect(res.status).toBe(403)
    expect(res.text).toContain('no_folder_access')
  })
})

describe('an administrator sees every unit', () => {
  it('lists, names and opens a committee_only unit it is not in', async () => {
    expect((await sidebar(admin)).workspaces.map((w) => w.id).sort()).toEqual([UNIT, OPEN_UNIT].sort())
    expect((await layout(admin, `/files/${UNIT}`)).unitNames).toEqual({ [UNIT]: 'Vorstand' })
  })
})

describe('a member of a unit who has no Member role', () => {
  it('is listed the unit in the sidebar and named it in the top bar: one answer on both surfaces, never listed but unnamed', async () => {
    expect((await sidebar(guestMember)).workspaces.map((w) => w.id)).toEqual([OPEN_UNIT])
    expect((await layout(guestMember, `/files/${OPEN_UNIT}`)).unitNames).toEqual({ [OPEN_UNIT]: 'Fachschaft' })
    expect((await layout(guestMember, `/files/${UNIT}`)).unitNames).toEqual({})
  })
})
