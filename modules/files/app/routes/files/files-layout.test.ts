// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { crumbsFor } from '$lib/components/layout/crumbs'

// Every page under /files shows a unit's folder by the unit's plain name. The address carries the unit id,
// not the mount point, so it holds no customer key: the layout names the unit once, for the top bar and for
// the breadcrumb of the file browser.
const h = vi.hoisted(() => ({ units: new Map<string, { id: string; name: string }>(), fails: false }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: vi.fn(async (id: string) => {
    if (h.fails) throw new Error('database down')
    return h.units.get(id) ?? null
  }),
}))

import { load } from './+layout.server'

const UNIT = '0192f0c4-1111-7000-8000-000000000001'
type Out = { crumbOverrides: Record<string, string | null>; unitNames: Record<string, string> }
const run = (path = '/files') => (load as unknown as (e: { url: URL }) => Promise<Out>)({ url: new URL(`http://localhost${path}`) })

describe('LOAD /files layout: the top bar names a unit folder by the unit name', () => {
  beforeEach(() => {
    h.units = new Map([[UNIT, { id: UNIT, name: 'Vorstand' }]])
    h.fails = false
  })
  const crumbs = async (path: string) => crumbsFor({ pathname: path, routeId: '/files/[...path]', overrides: (await run(path)).crumbOverrides })

  it('shows the unit name for the id in the address and keeps the names below it', async () => {
    expect(await crumbs(`/files/${UNIT}/Protokolle`)).toEqual(['Dokumente', 'Vorstand', 'Protokolle'])
  })

  it('does the same in the editor route, where the unit is the second segment', async () => {
    expect(await crumbs(`/files/edit/${UNIT}/Protokolle/Sitzung.odt`)).toEqual(['Dokumente', 'Bearbeiten', 'Vorstand', 'Protokolle', 'Sitzung.odt'])
  })

  it('follows a rename: the address is the same, the name is the unit\'s current one', async () => {
    h.units.set(UNIT, { id: UNIT, name: 'Präsidium' })
    expect(await crumbs(`/files/${UNIT}`)).toEqual(['Dokumente', 'Präsidium'])
    expect((await run(`/files/${UNIT}`)).unitNames).toEqual({ [UNIT]: 'Präsidium' })
  })

  it('names nothing for the root, the member\'s own folders, an unknown id or a lookup that fails', async () => {
    expect((await run('/files')).unitNames).toEqual({})
    expect(await crumbs('/files/Persönlich/x')).toEqual(['Dokumente', 'Persönlich', 'x'])
    expect(await crumbs('/files/0192f0c4-9999-7000-8000-000000000009')).toEqual(['Dokumente', '0192f0c4-9999-7000-8000-000000000009'])
    h.fails = true
    expect(await run(`/files/${UNIT}`)).toEqual({ crumbOverrides: {}, unitNames: {} })
  })
})
