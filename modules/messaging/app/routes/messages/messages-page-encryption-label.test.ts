// The room header states how a room is really protected, from the room's own encryption state (the
// `encrypted` field of GET /api/messages/rooms), never from a constant. The rooms the platform creates
// are not end-to-end encrypted, so such a room must not carry an end-to-end claim.
// Same hermetic harness as messages-page-counts.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/svelte'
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

function room(encrypted: boolean | undefined) {
  return {
    roomId: 'a', name: 'Raum a', unreadCount: 0, lastMessageTs: 0, archived: false, encrypted, messages: [],
  }
}

function renderWith(encrypted: boolean | undefined) {
  const r = room(encrypted)
  roomStore.set({ a: r })
  selectedRoomId.set('a')
  const { messages: _m, ...row } = r
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({ success: true, data: url === '/api/messages/rooms' ? [row] : [] }),
    })),
  )
  return render(Page)
}

const header = (c: HTMLElement) => c.querySelector('.chat-head-sub')?.textContent ?? ''

afterEach(() => {
  vi.unstubAllGlobals()
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
})

describe('/messages: room header protection label', () => {
  it('an unencrypted room carries no end-to-end claim and says what is true', () => {
    const { container } = renderWith(false)
    expect(header(container)).not.toMatch(/Ende-zu-Ende/i)
    expect(header(container)).toContain('Transportverschlüsselt')
  })

  it('an encrypted room says end-to-end encrypted', () => {
    const { container } = renderWith(true)
    expect(header(container)).toContain('Ende-zu-Ende verschlüsselt')
    expect(header(container)).not.toContain('Transportverschlüsselt')
  })

  it('a room whose state is unknown makes no claim either way', () => {
    const { container } = renderWith(undefined)
    expect(header(container)).not.toMatch(/Ende-zu-Ende|verschlüsselt/i)
  })

  it('keeps the room name and the message count in the header', () => {
    const { container } = renderWith(false)
    expect(header(container)).toMatch(/0 Nachrichten/)
    expect(container.querySelector('.chat-head-name')?.textContent).toBe('Raum a')
  })
})
