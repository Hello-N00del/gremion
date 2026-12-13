// The connection badge of the room list reads in German: an open stream says "verbunden", never the
// English "live". Same hermetic harness as messages-page-counts.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
import { tick } from 'svelte'
import { readable } from 'svelte/store'
import { Role } from '$lib/auth/types'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'

vi.mock('$app/stores', () => ({
  page: readable({ data: { session: { user: { id: 'u-1', roles: [Role.Member] } }, brand: null } }),
}))
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/messages'), data: { brand: null } },
}))
vi.mock('$app/navigation', () => ({ invalidate: () => Promise.resolve() }))

class FakeEventSource {
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  addEventListener() {}
  close() {}
}

import Page from './+page.svelte'

afterEach(() => {
  vi.unstubAllGlobals()
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
})

describe('/messages connection badge', () => {
  it('reads "verbunden" while the stream is open', async () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [] }) })),
    )
    const { container } = render(Page)
    syncStatus.set('live')
    await tick()
    const badge = container.querySelector('.sync-state')
    expect(badge?.querySelector('.sync-dot.live')).not.toBeNull()
    expect(badge?.textContent?.trim()).toBe('verbunden')
  })
})
