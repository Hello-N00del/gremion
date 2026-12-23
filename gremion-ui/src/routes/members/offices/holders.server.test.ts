// Who holds an office: the read of the grants behind the holder names. A person who may not read them sees filled or vacant; a read that fails, or a list
// that was cut, is told on the page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '$lib/i18n/paraglide/messages.js'

vi.mock('$lib/server/members-admin/scope', () => ({ reachFor: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: vi.fn() }))

import { load as listLoad } from './+page.server'
import { load as officeLoad } from './[id]/+page.server'
import { withHolders } from './holders.server'
import type { OfficeOut } from '$lib/server/members-admin/offices'

const UNIT = '00000000-0000-7000-8000-000000000001'
const office = { id: 'o1', title: 'Kasse', roleKey: 'ofc_1', holders: 1 } as OfficeOut
const grant = { derived: true, kind: 'role', key: 'ofc_1', validFrom: '2025-01-01T00:00:00.000Z', person: { displayName: 'Ada Lovelace' } }
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const fetching = (grants: () => Response) =>
  vi.fn(async (url: string) => (url.startsWith('/api/rights/grants') ? grants() : answer(200, { success: true, data: url.startsWith('/api/rights/offices') ? [office] : [] }))) as never

let logged: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => logged.mockRestore())

describe('the holders of an office', () => {
  it('are named from the grants of the office', async () => {
    const out = await withHolders(fetching(() => answer(200, { success: true, data: [grant] })), UNIT, [office])
    expect(out.offices[0]!.holderNames).toEqual(['Ada Lovelace'])
    expect(out.warnings).toEqual([])
  })

  it('stay unnamed and unmentioned for a person who may not read the grants', async () => {
    const out = await withHolders(fetching(() => answer(403, { success: false, code: 'forbidden', error: 'x' })), UNIT, [office])
    expect(out.offices[0]!.holderNames).toEqual([])
    expect(out.warnings).toEqual([])
    expect(logged).not.toHaveBeenCalled()
  })

  it.each([
    ['a directory that is down', () => answer(503, { success: false, code: 'roster_unreadable', error: 'x' }), 'status 503, code roster_unreadable'],
    ['an answer that is not the API\'s own', () => new Response('<html>', { status: 500 }), 'status 500, code none'],
  ])('a read that fails (%s) is told on the page and logged by status and code', async (_what, grants, line) => {
    const out = await withHolders(fetching(grants), UNIT, [office])
    expect(out.warnings).toEqual([{ code: 'holders_unread', error: m['members.admin.offices.holdersUnread']() }])
    expect(logged.mock.calls.flat().join(' ')).toContain(line)
    expect(logged.mock.calls.flat().join(' ')).not.toContain(UNIT)
  })

  it('a list that was cut says so', async () => {
    const out = await withHolders(fetching(() => answer(200, { success: true, data: [grant], warnings: [{ code: 'list_truncated', error: 'Gekürzt.' }] })), UNIT, [office])
    expect(out.warnings).toEqual([{ code: 'list_truncated', error: 'Gekürzt.' }])
  })

  it('both offices pages hand the warning to the page', async () => {
    const locals = { auth: async () => ({ user: { id: 'u1' } }) }
    const { reachFor } = await import('$lib/server/members-admin/scope')
    const { listOrgUnits } = await import('$lib/server/governance/org-units-db')
    vi.mocked(reachFor).mockResolvedValue({ customerWide: true, units: [] } as never)
    vi.mocked(listOrgUnits).mockResolvedValue([{ id: UNIT, name: 'Plenum' }] as never)
    const fetch = fetching(() => answer(500, {}))
    const url = new URL(`http://x/members/offices?unit=${UNIT}`)
    const list = (await listLoad({ locals, url, fetch } as never)) as { warnings: { code: string }[] }
    const one = (await officeLoad({ locals, url, fetch, params: { id: 'o1' } } as never)) as { warnings: { code: string }[] }
    expect(list.warnings.map((w) => w.code)).toEqual(['holders_unread'])
    expect(one.warnings.map((w) => w.code)).toEqual(['holders_unread'])
  })
})
