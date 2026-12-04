// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextcloudResponseError } from './nextcloud-client'

// The catch paths of folder-access.ts decide "no" on a failure (no folder access, may not learn of the unit). They
// must not be silent, and what they log must be safe to keep: the error name, the status when there is one, the
// unit id. Never a person id, a DAV path or Nextcloud's body.
const h = vi.hoisted(() => ({ getOrgUnit: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: h.getOrgUnit,
  isMemberOf: async () => false,
  getOrgUnitIdsForUser: async () => [],
}))

import { lacksFolderAccess, mayLearnOfUnit } from './folder-access'

const UID = '3f0c9c1e-6a53-4f6e-9a3b-2f4a1c7d8e90'
const UNIT = '0192f0c4-1111-7000-8000-000000000001'
const MOUNT = 'Vorstand (80a707af7d-67ef440a)'
const unit = { unitId: UNIT, name: 'Vorstand', mountPoint: MOUNT }
const viewer = { id: UID, roles: ['member'] as never }

let logged: unknown[][]
beforeEach(() => {
  h.getOrgUnit.mockReset()
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...a) => {
    logged.push(a)
  })
})

const line = () => JSON.stringify(logged)

describe('lacksFolderAccess: a probe that fails for another reason than "not there for you" is no verdict, and says why', () => {
  it('a TypeError in the probe is logged by its name, with the unit id and nothing of the person', async () => {
    const backend = { propfind: vi.fn().mockRejectedValue(new TypeError('x is not a function')) }
    expect(await lacksFolderAccess(backend, UID, unit, `${MOUNT}/Protokolle`)).toBe(false)
    expect(logged).toHaveLength(1)
    expect(line()).toContain('TypeError')
    expect(line()).toContain(UNIT)
    expect(line()).not.toContain(UID)
    expect(line()).not.toContain('Vorstand')
  })

  it('a Nextcloud answer is logged by its name and status, without its text', async () => {
    const dav = `/remote.php/dav/files/${UID}/${MOUNT}`
    const backend = { propfind: vi.fn().mockRejectedValue(new NextcloudResponseError({ method: 'PROPFIND', path: dav, status: 500, contentType: null, bodySnippet: 'internal body' })) }
    expect(await lacksFolderAccess(backend, UID, unit, `${MOUNT}/Protokolle`)).toBe(false)
    expect(line()).toContain('NextcloudResponseError')
    expect(line()).toContain('500')
    for (const leaked of [UID, 'remote.php', 'internal body', 'Vorstand']) expect(line()).not.toContain(leaked)
  })

  it('"not there for you" (404 or 403) is the verdict and logs nothing', async () => {
    const answer = (status: number) => new NextcloudResponseError({ method: 'PROPFIND', path: '/x', status, contentType: null, bodySnippet: '' })
    expect(await lacksFolderAccess({ propfind: vi.fn().mockRejectedValue(answer(404)) }, UID, unit, `${MOUNT}/x`)).toBe(true)
    expect(await lacksFolderAccess({ propfind: vi.fn().mockRejectedValue(answer(403)) }, UID, unit, `${MOUNT}/x`)).toBe(true)
    expect(logged).toEqual([])
  })
})

describe('mayLearnOfUnit: a unit that cannot be read is answered "no", and says why', () => {
  it('a TypeError is logged by its name with the unit id, and the answer is no', async () => {
    h.getOrgUnit.mockRejectedValue(new TypeError('row.visibility of undefined'))
    expect(await mayLearnOfUnit(viewer, UNIT)).toBe(false)
    expect(logged).toHaveLength(1)
    expect(line()).toContain('TypeError')
    expect(line()).toContain(UNIT)
    expect(line()).not.toContain(UID)
  })

  it('a unit that is not there is no error: no, and nothing logged', async () => {
    h.getOrgUnit.mockResolvedValue(null)
    expect(await mayLearnOfUnit(viewer, UNIT)).toBe(false)
    expect(logged).toEqual([])
  })
})
