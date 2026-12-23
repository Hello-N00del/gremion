// The wiring of the names on the unplaced card: the load asks for them only for a person without a committee, and the page
// hands them to the card.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { Role } from '$lib/auth'
import { m } from '$lib/i18n/paraglide/messages.js'

const h = vi.hoisted(() => ({ units: [] as string[], names: vi.fn<() => Promise<string[] | null>>() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnitIdsWithOfficesForUser: async () => h.units }))
vi.mock('./unplaced.server', () => ({ councilAdminNames: h.names }))
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/'), data: { brand: { domain: '' } } } }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return { page: readable({ url: new URL('http://localhost/'), data: {} }) }
})

import { load } from './+page.server'
import Page from './+page.svelte'

const user = { id: 'u-1', name: 'Ada Example', email: 'ada@example.org', roles: [Role.Guest], groups: [] as string[] }
const run = async () =>
  (await load({
    locals: { auth: async () => ({ user }), user },
    fetch: async () => new Response(JSON.stringify({ data: [] })),
    parent: async () => ({}),
  } as unknown as Parameters<typeof load>[0])) as { unplaced?: boolean; councilAdmins?: string[] | null }

beforeEach(() => {
  h.units = []
  h.names.mockReset()
  h.names.mockResolvedValue(['Grace Hopper'])
})
afterEach(() => cleanup())

describe('dashboard: the names on the unplaced card', () => {
  it('are loaded for a person without a committee', async () => {
    expect(await run()).toMatchObject({ unplaced: true, councilAdmins: ['Grace Hopper'] })
  })

  it('are not asked for a person who is placed', async () => {
    h.units = ['u']
    expect((await run()).councilAdmins).toBeUndefined()
    expect(h.names).not.toHaveBeenCalled()
  })

  it('reach the card', async () => {
    const data = { ...(await run()), session: { user }, counts: {} }
    const { container } = render(Page, { props: { data } as never })
    expect(container.textContent).toContain(m['invite.unplaced.contacts']({ names: 'Grace Hopper' }))
  })
})
