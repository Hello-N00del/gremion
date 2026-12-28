// A call that runs in a room is announced there and in the top bar, with a button that joins it; nobody is
// put into a call by the announcement itself.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/svelte'
import { readable } from 'svelte/store'
import { Role } from '$lib/auth/types'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
import { callStore, endCall } from '$lib/stores/call-store.svelte'

vi.mock('$app/stores', () => ({ page: readable({ data: { session: { user: { id: 'u-1', roles: [Role.Guest] } }, brand: null } }) }))
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/messages'), data: { brand: null } } }))
vi.mock('$app/navigation', () => ({ invalidate: () => Promise.resolve() }))

import Page from '../../../routes/messages/+page.svelte'
import CallLiveChip from './CallLiveChip.svelte'

const ROOM = '!finance:m'
let running: boolean

beforeEach(() => {
  running = true
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      new Response(
        JSON.stringify(
          url === '/api/video/running-calls'
            ? { rooms: running ? [{ roomId: ROOM, name: 'Finance', members: [{ key: 'k', sender: '@a:m', ts: 1, until: Date.now() + 3_600_000 }] }] : [] }
            : { success: true, data: [{ roomId: ROOM, name: 'Finance', unreadCount: 0, lastMessageTs: 0 }] },
        ),
      ),
    ),
  )
})
afterEach(() => {
  cleanup()
  endCall()
  vi.unstubAllGlobals()
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
})

const button = (root: ParentNode, selector: string) =>
  waitFor(() => {
    const el = root.querySelector<HTMLButtonElement>(selector)
    if (!el) throw new Error(`no ${selector}`)
    return el
  })

describe('the announcement of a running call', () => {
  it('stands in its room with a button that joins that room, also for a guest', async () => {
    const { container } = render(Page)
    const notice = await button(container, '.call-notice')
    expect(notice.textContent).toContain('In diesem Raum läuft ein Anruf.')
    expect(callStore.status).toBe('idle')
    ;(await button(container, '.call-notice button')).click()
    expect(callStore.matrixRoomId).toBe(ROOM)
    expect(callStore.status).toBe('active')
    await waitFor(() => expect(container.querySelector('.call-notice')).toBeNull())
  })

  it('stands in the top bar with the room in its name, and joins it from there', async () => {
    const { container } = render(CallLiveChip)
    const join = await button(container, 'button.call-live')
    expect(join.textContent).toContain('Anruf läuft')
    expect(join.getAttribute('aria-label')).toBe('Anruf in Finance beitreten')
    join.click()
    expect([callStore.matrixRoomId, callStore.roomDisplayName]).toEqual([ROOM, 'Finance'])
    await waitFor(() => expect(container.querySelector('button.call-live')).toBeNull())
  })

  it('is not there where no call runs', async () => {
    running = false
    const { container } = render(CallLiveChip)
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled())
    await Promise.resolve()
    expect(container.querySelector('.call-live')).toBeNull()
  })
})
