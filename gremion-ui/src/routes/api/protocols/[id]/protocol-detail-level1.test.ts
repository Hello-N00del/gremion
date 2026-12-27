import { describe, it, expect, vi, beforeEach } from 'vitest'

// TASK-044-b: GET /api/protocols/[id] tells the page whether the minutes live in an ODT draft (the page then does
// not offer the in-app editor). With level 1 (the platform enablement) unreadable it is unknown whether the files
// module is served; an ODT that exists stays the text, so the answer is still "has a draft document". A draft
// without an ODT is not reported as "document missing" for the same reason (that notice is for a readable state).
const privateEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>)
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 'cust-1' }) }))
vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))

const h = vi.hoisted(() => ({ getProtocol: vi.fn() }))
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: h.getProtocol, updateProtocol: vi.fn(), upsertAttendance: vi.fn(),
  listAttendance: vi.fn(async () => []), listResolutions: vi.fn(async () => []), listActionItems: vi.fn(async () => []),
  deleteProtocol: vi.fn(),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: vi.fn() }))
vi.mock('$lib/server/governance/visibility', () => ({
  seesAllGovernance: () => true, viewerCanSeeProtocol: vi.fn(), viewerCanReadInternalPart: async () => false,
}))
vi.mock('$lib/auth', () => ({ hasRole: () => true, Role: { CouncilAdmin: 'council-admin' } }))

import { GET } from './+server'
import { registerProtocolDocumentPort, _resetRuntimeRegistryForTests } from '$lib/server/modules/runtime-registry'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'
import { _setLevel1ReaderForTests } from '$lib/server/module-level1'

const base = {
  id: 'p1', committee_id: 'c1', title: 'VV', meeting_date: '2026-04-16', status: 'draft',
  nextcloud_draft_path: '/protocols/drafts/p1.odt', body_html: null, created_by: 'u1', submitted_by: null,
}
const ev = () => ({
  locals: { user: { id: 'u1', roles: [] } },
  params: { id: '123e4567-e89b-12d3-a456-426614174001' },
}) as unknown as Parameters<typeof GET>[0]

function enforce(read: () => Promise<ReadonlySet<string>>) {
  privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
  _setLevel1ReaderForTests(read)
}
const down = async (): Promise<ReadonlySet<string>> => {
  throw new Error('down')
}

async function protocolOf(): Promise<{ hasDraftDocument: boolean; draftDocumentMissing: boolean }> {
  return ((await (await GET(ev())).json()) as { protocol: { hasDraftDocument: boolean; draftDocumentMissing: boolean } }).protocol
}

beforeEach(() => {
  _resetRuntimeRegistryForTests()
  registerProtocolDocumentPort({} as unknown as ProtocolDocumentPort)
  delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
  _setLevel1ReaderForTests(null)
  h.getProtocol.mockReset().mockResolvedValue(base)
})

describe('GET /api/protocols/[id] and level 1', () => {
  it('level 1 unreadable, ODT draft: still a draft document (no in-app editor over it)', async () => {
    enforce(down)
    expect((await protocolOf()).hasDraftDocument).toBe(true)
  })

  it('level 1 unreadable, no ODT: no draft document and no "document missing" notice', async () => {
    enforce(down)
    h.getProtocol.mockResolvedValue({ ...base, nextcloud_draft_path: null })
    expect(await protocolOf()).toMatchObject({ hasDraftDocument: false, draftDocumentMissing: false })
  })

  it('level 1 says off: no draft document, the page edits in-app', async () => {
    enforce(async () => new Set(['calendar']))
    expect((await protocolOf()).hasDraftDocument).toBe(false)
  })

  it('level 1 on: a draft document', async () => {
    enforce(async () => new Set(['files']))
    expect((await protocolOf()).hasDraftDocument).toBe(true)
  })
})
