// @vitest-environment node
//
// When the committee page offers a files folder.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  files: { served: true } as { served: boolean; reason?: string },
  wired: true,
  source: 'app' as 'app' | 'kernel',
  state: 'active',
  broken: false,
}))

vi.mock('$lib/server/module-gate', () => ({
  moduleStateForCurrentTenant: vi.fn(async () => {
    if (h.broken) throw new Error('database away')
    return h.files
  }),
}))
vi.mock('./provisioning/orchestrator', () => ({ defaultAdapters: () => ({ keycloak: {}, ...(h.wired ? { nextcloud: {} } : {}) }) }))
vi.mock('./committee-route', () => ({ rosterIsKernel: vi.fn(async () => h.source === 'kernel') }))
vi.mock('$lib/server/members-admin/scope', () => ({ locateUnit: vi.fn(async () => ({ row: { state: h.state } })) }))

import { folderOffer } from './committee-folder'

const unit = { id: '00000000-0000-7000-8000-0000000000c1', wants_nextcloud_folder: false }
type Row = { subsystem: 'keycloak' | 'nextcloud'; status: 'pending' | 'ok' | 'failed'; external_id: string | null; last_error?: string | null }
const offer = (over: { may?: boolean; wants?: boolean; resources?: Row[] } = {}) =>
  folderOffer({}, { ...unit, wants_nextcloud_folder: over.wants ?? false }, over.resources ?? [], over.may ?? true)
/** The ledger row of a committee whose folder exists. */
const folderRow = (status: Row['status'], last_error: string | null = null): Row => ({ subsystem: 'nextcloud', status, external_id: '7:ou-x', last_error })

beforeEach(() => {
  h.files = { served: true }
  h.wired = true
  h.source = 'app'
  h.state = 'active'
  h.broken = false
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('folderOffer', () => {
  it('offers a folder to a committee that has none', async () => {
    expect(await offer()).toBe('offer')
    expect(await offer({ resources: [{ subsystem: 'keycloak', status: 'ok', external_id: 'kc1' }] })).toBe('offer')
  })

  it('says pending where a folder was asked for and is not made', async () => {
    expect(await offer({ wants: true, resources: [{ subsystem: 'nextcloud', status: 'failed', external_id: null }] })).toBe('pending')
  })

  it.each([
    ['its access was not granted', folderRow('failed', 'ensure: add group refused')],
    ['its members are not all in', folderRow('failed', 'member sync: account not made')],
    ['it is due again', folderRow('pending')],
  ])('says pending where the folder is there and %s', async (_why, row) => {
    expect(await offer({ wants: true, resources: [row] })).toBe('pending')
  })

  it('offers nothing to a committee that has its folder', async () => {
    expect(await offer({ wants: true, resources: [folderRow('ok')] })).toBeUndefined()
  })

  it('offers nothing where the folder is usable and only one step, such as a refused rename, is left', async () => {
    expect(await offer({ wants: true, resources: [folderRow('failed', 'unfinished: the folder could not be renamed')] })).toBeUndefined()
  })

  it('offers nothing to a person who does not manage the structure', async () => {
    expect(await offer({ may: false })).toBeUndefined()
  })

  it('offers nothing with the files module off, unreadable or not wired', async () => {
    h.files = { served: false, reason: 'level2-off' }
    expect(await offer()).toBeUndefined()
    h.files = { served: false, reason: 'unavailable' }
    expect(await offer()).toBeUndefined()
    h.files = { served: true }
    h.wired = false
    expect(await offer()).toBeUndefined()
  })

  it('offers nothing to an archived committee', async () => {
    h.source = 'kernel'
    h.state = 'archived'
    expect(await offer()).toBeUndefined()
  })

  it('hides the button, and never fails the page, when something cannot be read', async () => {
    h.broken = true
    await expect(offer()).resolves.toBeUndefined()
  })
})
