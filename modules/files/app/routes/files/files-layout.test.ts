// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { crumbsFor } from '$lib/components/layout/crumbs'

// Every page under /files shows a unit's folder by the unit's plain name. The address carries the unit id,
// not the mount point, so it holds no customer key: the layout names the unit once, for the top bar and for
// the breadcrumb of the file browser.
const h = vi.hoisted(() => ({
  units: new Map<string, { id: string; name: string; wants_nextcloud_folder: boolean; visibility: 'all_members' | 'committee_only' }>(),
  fails: false,
  memberFails: false,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: vi.fn(async (id: string) => {
    if (h.fails) throw new Error('database down')
    return h.units.get(id) ?? null
  }),
  isMemberOf: vi.fn(async () => {
    if (h.memberFails) throw new TypeError('rows is not iterable')
    return false
  }),
}))

import { load } from './+layout.server'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'
import { tenantKey, unitFragment } from '$lib/server/files/namespace'

const UNIT = '0192f0c4-1111-7000-8000-000000000001'
type Out = { crumbOverrides: Record<string, string | null>; unitNames: Record<string, string> }
// a signed-in member: the names of the units they may be told of are the layout's business (files-concealment.test.ts walks the rule)
const locals = { auth: async () => ({ user: { id: 'u1', roles: ['member'] } }) }
const run = (path = '/files') => (load as unknown as (e: { url: URL; locals: typeof locals }) => Promise<Out>)({ url: new URL(`http://localhost${path}`), locals })

describe('LOAD /files layout: the top bar names a unit folder by the unit name', () => {
  beforeEach(() => {
    h.units = new Map([[UNIT, { id: UNIT, name: 'Vorstand', wants_nextcloud_folder: true, visibility: 'all_members' }]])
    h.fails = false
    h.memberFails = false
  })
  const crumbs = async (path: string) =>
    crumbsFor({ pathname: path, routeId: '/files/[...path]', overrides: (await run(path)).crumbOverrides }).map((crumb) => crumb.name)

  it('shows the unit name for the id in the address and keeps the names below it', async () => {
    expect(await crumbs(`/files/${UNIT}/Protokolle`)).toEqual(['Dokumente', 'Vorstand', 'Protokolle'])
  })

  it('does the same in the editor route, where the unit is the second segment', async () => {
    expect(await crumbs(`/files/edit/${UNIT}/Protokolle/Sitzung.odt`)).toEqual(['Dokumente', 'Bearbeiten', 'Vorstand', 'Protokolle', 'Sitzung.odt'])
  })

  it('follows a rename: the address is the same, the name is the unit\'s current one', async () => {
    h.units.set(UNIT, { id: UNIT, name: 'Präsidium', wants_nextcloud_folder: true, visibility: 'all_members' })
    expect(await crumbs(`/files/${UNIT}`)).toEqual(['Dokumente', 'Präsidium'])
    expect((await run(`/files/${UNIT}`)).unitNames).toEqual({ [UNIT]: 'Präsidium' })
  })

  it('shows a folder no unit names (its ledger row is lost) without the customer suffix, and keeps another customer\'s as it is', async () => {
    const tenant = { id: 'tenant-a', slug: 'tenant-a' } as unknown as TenantContext
    const mine = `Altlast (${tenantKey('tenant-a')}-${unitFragment(UNIT)})`
    const theirs = `Altlast (${tenantKey('tenant-b')}-${unitFragment(UNIT)})`
    const out = await runWithTenant(tenant, () => run(`/files/${encodeURIComponent(mine)}/x`))
    expect(out.crumbOverrides[encodeURIComponent(mine)]).toBe('Altlast')
    expect(out.unitNames[mine]).toBe('Altlast')
    const other = await runWithTenant(tenant, () => run(`/files/${encodeURIComponent(theirs)}/x`))
    expect(other).toEqual({ crumbOverrides: {}, unitNames: {} })
  })

  it('names no unit that keeps no folder: an id alone does not give a name', async () => {
    h.units.set(UNIT, { id: UNIT, name: 'Geheimes Gremium', wants_nextcloud_folder: false, visibility: 'all_members' })
    expect(await run(`/files/${UNIT}`)).toEqual({ crumbOverrides: {}, unitNames: {} })
  })

  it('names nothing for the root, the member\'s own folders, an unknown id or a lookup that fails', async () => {
    expect((await run('/files')).unitNames).toEqual({})
    expect(await crumbs('/files/Persönlich/x')).toEqual(['Dokumente', 'Persönlich', 'x'])
    expect(await crumbs('/files/0192f0c4-9999-7000-8000-000000000009')).toEqual(['Dokumente', '0192f0c4-9999-7000-8000-000000000009'])
    h.fails = true
    expect(await run(`/files/${UNIT}`)).toEqual({ crumbOverrides: {}, unitNames: {} })
  })

  it('a unit name that cannot be looked up is logged once, with the unit id and neither a name nor the error text', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    h.fails = true
    await run(`/files/${UNIT}/Protokolle`)
    expect(log).toHaveBeenCalledTimes(1)
    const line = JSON.stringify(log.mock.calls[0])
    expect(line).toContain(UNIT)
    expect(line).not.toContain('database down')
    log.mockRestore()
  })

  it('a unit whose visibility cannot be decided is not named (fail closed), and the log names the unit and the kind of error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    h.units.set(UNIT, { id: UNIT, name: 'Vorstand', wants_nextcloud_folder: true, visibility: 'committee_only' })
    h.memberFails = true
    expect(await run(`/files/${UNIT}/Protokolle`)).toEqual({ crumbOverrides: {}, unitNames: {} })
    expect(log).toHaveBeenCalledTimes(1)
    const line = JSON.stringify(log.mock.calls[0])
    expect(line).toContain(UNIT)
    expect(line).toContain('TypeError')
    expect(line).not.toContain('Vorstand')
    log.mockRestore()
  })
})
