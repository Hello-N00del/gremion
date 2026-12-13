// A published record whose public PDF cannot be served (the files module is not served to this customer,
// so the download route answers 404) used to read just "Veröffentlicht" in the committee's list. The list
// now says that the public copy is not delivered; a customer whose files module is served, or whose state
// could not be read (nothing is known to be missing), sees no such note.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { readable } from 'svelte/store'

const { resolvePort } = vi.hoisted(() => ({ resolvePort: vi.fn() }))
vi.mock('$lib/server/protocols/document-port', () => ({ resolveTenantProtocolDocumentPort: resolvePort }))
vi.mock('$app/stores', () => ({
  page: readable({ data: { user: { id: 'admin', roles: ['council-admin'] } } }),
}))

import { load } from './+page.server'
import Page from './+page.svelte'

const COMMITTEE = '11111111-1111-4111-8111-111111111111'
const NOTE = 'Die öffentliche Kopie (PDF) wird derzeit nicht ausgeliefert.'

function event() {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ protocols: [] }), { status: 200 }))
  return { params: { id: COMMITTEE }, fetch, locals: { user: { id: 'u1', roles: [] } } } as unknown as Parameters<typeof load>[0]
}

const protocol = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  title: 'Sitzung vom 26.11.',
  meeting_date: '2026-11-26',
  location: null,
  status: 'published',
  ...over,
})

function mount(protocols: unknown[], publicCopyServed: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return render(Page, { props: { data: { committee: { name: 'Fachschaftsrat' }, protocols, committeeId: COMMITTEE, publicCopyServed } as any } })
}

beforeEach(() => resolvePort.mockReset())
afterEach(() => cleanup())

describe('committee minutes list: load', () => {
  it('reports the public copy as not served when the files module is off for this customer', async () => {
    resolvePort.mockResolvedValue({ kind: 'off' })
    const data = (await load(event())) as { publicCopyServed: boolean }
    expect(data.publicCopyServed).toBe(false)
  })

  it('reports it as served when the port is available', async () => {
    resolvePort.mockResolvedValue({ kind: 'port', port: {} })
    expect(((await load(event())) as { publicCopyServed: boolean }).publicCopyServed).toBe(true)
  })

  it('claims nothing when the module state could not be read', async () => {
    resolvePort.mockResolvedValue({ kind: 'unavailable' })
    expect(((await load(event())) as { publicCopyServed: boolean }).publicCopyServed).toBe(true)
  })
})

describe('committee minutes list: page', () => {
  it('says on a published row that the public copy is not delivered', () => {
    const { getAllByText } = mount([protocol()], false)
    expect(getAllByText(NOTE)).toHaveLength(1)
  })

  it('says nothing on a draft row, nor when the public copy is served', () => {
    const draft = mount([protocol({ status: 'draft' })], false)
    expect(draft.queryByText(NOTE)).toBeNull()
    cleanup()
    const served = mount([protocol()], true)
    expect(served.queryByText(NOTE)).toBeNull()
  })
})
