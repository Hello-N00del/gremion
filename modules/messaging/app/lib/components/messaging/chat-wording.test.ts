// Issue 214, point 5: vendor names belong on admin pages only. Member pages say chat / messages,
// in German and in English.
//
// The `$app/*` stubs, the FakeEventSource and the fetch shape follow routes/messages/messages-page.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { readable } from 'svelte/store'
import { Role } from '$lib/auth/types'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
import de from '$lib/i18n/messages/de.json'
import en from '$lib/i18n/messages/en.json'
import MatrixChip from './MatrixChip.svelte'
import Page from '../../../routes/messages/+page.svelte'

vi.mock('$app/stores', () => ({
  // A room admin, so that the page shows its most text. The getter reads Role after the hoisted mock ran.
  page: readable({ data: { get session() { return { user: { id: 'admin-1', roles: [Role.CouncilAdmin] } } }, brand: null } }),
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

const ROOM = {
  roomId: '!vorstand:matrix.test',
  name: 'Vorstand',
  unreadCount: 0,
  lastMessageTs: 0,
  archived: false,
}

const catalogues: Record<'de' | 'en', Record<string, string>> = { de, en }
const MEMBER_PREFIXES = ['dashboard.', 'nav.', 'messaging.', 'common.', 'messages.']
/** Shown on the room management page only, which is an admin page. */
const ADMIN_ONLY = new Set(['messages.matrixServiceUnreachableActions'])

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
})

describe('member wording says chat, not the server product name', () => {
  for (const locale of ['de', 'en'] as const) {
    it(`${locale}: no member-facing catalogue value names the product`, () => {
      const checked = Object.entries(catalogues[locale]).filter(
        ([key]) => MEMBER_PREFIXES.some((prefix) => key.startsWith(prefix)) && !ADMIN_ONLY.has(key)
      )
      expect(checked.length, 'the guard checked no key').toBeGreaterThan(0)
      expect(checked.filter(([, value]) => value.includes('Matrix')).map(([key]) => key)).toEqual([])
    })
  }

  it('the status chip says Chat', () => {
    const { container } = render(MatrixChip)
    expect(container.textContent?.trim()).toBe('Chat')
  })

  for (const locale of ['de', 'en'] as const) {
    it(`${locale}: the messages page shows a room without naming the product`, async () => {
      document.documentElement.lang = locale
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => ({
          ok: true,
          json: async () => ({ success: true, data: url === '/api/messages/rooms' ? [ROOM] : [] }),
        }))
      )
      vi.stubGlobal('EventSource', FakeEventSource)
      const { container } = render(Page)
      await vi.waitFor(() => expect(container.querySelector('.room-item')).not.toBeNull())

      // The requested language really is the one on screen.
      expect(container.textContent).toContain(catalogues[locale]['messages.createRoom'])
      expect(container.textContent).not.toContain('Matrix')
      expect(container.querySelector('.eyebrow')?.textContent?.trim()).toBe('Chat')
    })
  }
})

describe('catalogue keys for the calendar labels', () => {
  const LABELS = {
    'calendar.chipAll': { de: 'Alle', en: 'All' },
    'calendar.typeName.meeting': { de: 'Treffen', en: 'Meeting' },
    'calendar.typeName.deadline': { de: 'Frist', en: 'Deadline' },
    'calendar.typeName.election': { de: 'Wahl', en: 'Election' },
    'calendar.typeName.social': { de: 'Soziales', en: 'Social' },
    'calendar.typeName.holiday': { de: 'Feiertag', en: 'Holiday' },
  }

  it('carries the six labels in both languages', () => {
    const actual = Object.fromEntries(
      Object.keys(LABELS).map((key) => [key, { de: catalogues.de[key], en: catalogues.en[key] }])
    )
    expect(actual).toEqual(LABELS)
  })
})
