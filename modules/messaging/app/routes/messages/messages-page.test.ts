// src/routes/messages/messages-page.test.ts
//
// TASK-009 lane B (row 15, FLOW-MSG-001): component coverage for the
// /messages page's admin surface — the create-room dialog, the
// Einstellungen panel's rename/archive/delete calls, the ITAdmin-only
// delete gate (R23-4), and the read-only Archiv section (R23-5). Round-2
// item C of the fix-round-2 task: none of this had a component test before.
//
// The page reads `page` via BOTH `$app/stores` (its own $page.data.session
// / $page.data.brand) and `$app/state` (PageTitle's tab-title brand lookup)
// — both are stubbed so the render is hermetic. `$app/navigation`'s
// `invalidate` is a no-op (the unread-badge revalidation is not this
// test's concern). `EventSource` is not implemented in jsdom, so a minimal
// fake stands in for the SSE connection the page opens on mount; this test
// exercises the admin surface, not the live-sync stream.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, fireEvent, within } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { readable, get } from 'svelte/store'
import { tick } from 'svelte'
import { toast } from 'svelte-sonner'
import { Role } from '$lib/auth/types'
import { REMOVED_SENDER, UNKNOWN_SENDER } from '$lib/components/messaging/sender-label'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'

let sessionUser: { id: string; roles: Role[] } | undefined

vi.mock('$app/stores', () => ({
  page: readable({ data: { get session() { return sessionUser ? { user: sessionUser } : null }, brand: null } }),
}))
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/messages'), data: { brand: null } },
}))
vi.mock('$app/navigation', () => ({ invalidate: () => Promise.resolve() }))
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

class FakeEventSource {
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  addEventListener() {}
  close() {}
}

import Page from './+page.svelte'

const ACTIVE_ROOM = {
  roomId: '!vorstand:matrix.test',
  name: 'Vorstand',
  unreadCount: 0,
  lastMessageTs: 0,
  archived: false,
}
const ARCHIVED_ROOM = {
  roomId: '!altbau:matrix.test',
  name: 'Altbau-Initiative',
  unreadCount: 0,
  lastMessageTs: 0,
  archived: true,
}

/** Routes a mocked fetch by method + URL substring, matching the
 *  {ok, json} shape the page's own fetch call sites read (never a real
 *  Response — same pattern as vault-page.test.ts / lists-page.test.ts). */
function makeFetchMock(rooms: Array<typeof ACTIVE_ROOM | typeof ARCHIVED_ROOM>) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET' && url === '/api/messages/rooms') {
      return { ok: true, json: async () => ({ success: true, data: rooms }) }
    }
    if (method === 'GET' && url === '/api/governance/committees') {
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: [{ id: 'ou-9', name: 'AK Finanzen', wants_matrix_room: false }],
        }),
      }
    }
    if (method === 'GET' && /\/unit$/.test(url)) {
      return { ok: true, json: async () => ({ success: true, data: { orgUnitId: 'ou-1' } }) }
    }
    if (method === 'POST' && url === '/api/messages/rooms') {
      return { ok: true, json: async () => ({ success: true, data: { roomId: '!new:matrix.test' } }) }
    }
    if (method === 'PATCH') {
      return { ok: true, json: async () => ({ success: true }) }
    }
    if (method === 'POST' && /\/archive$/.test(url)) {
      return { ok: true, json: async () => ({ success: true, data: '!vorstand:matrix.test' }) }
    }
    if (method === 'DELETE') {
      return { ok: true, json: async () => ({ success: true }) }
    }
    // /read (openRoom) and anything else — best-effort no-op ack.
    return { ok: true, json: async () => ({ success: true }) }
  })
}

function renderAs(role: Role, rooms: Array<typeof ACTIVE_ROOM | typeof ARCHIVED_ROOM>) {
  sessionUser = { id: 'admin-1', roles: [role] }
  const fetchMock = makeFetchMock(rooms)
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('EventSource', FakeEventSource)
  const utils = render(Page)
  return { ...utils, fetchMock }
}

/** Round-2 (fu1) item 2: same render, but the caller supplies its own fetch
 *  mock outright, so a test can control the `/unit` lookup's timing/outcome
 *  precisely (a pending promise, or a failure) instead of the fixed
 *  always-succeeds-immediately shape makeFetchMock gives every call. */
function renderWithFetch(
  role: Role, fetchMock: ReturnType<typeof vi.fn>
) {
  sessionUser = { id: 'admin-1', roles: [role] }
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('EventSource', FakeEventSource)
  const utils = render(Page)
  return { ...utils, fetchMock }
}

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  sessionUser = undefined
})

describe('/messages — create-room dialog (row 15)', () => {
  it('submits POST /api/messages/rooms with the selected org unit', async () => {
    const { getByText, fetchMock } = renderAs(Role.CouncilAdmin, [])
    await fireEvent.click(await within(document.body).findByText('Raum erstellen'))
    const select = (await within(document.body).findByLabelText('Gremium oder Initiative')) as HTMLSelectElement
    await fireEvent.change(select, { target: { value: 'ou-9' } })
    await fireEvent.click(getByText('Erstellen'))

    const createCall = fetchMock.mock.calls.find(
      (c) => c[0] === '/api/messages/rooms' && (c[1] as RequestInit)?.method === 'POST'
    )
    expect(createCall).toBeTruthy()
    const body = JSON.parse((createCall![1] as RequestInit).body as string)
    expect(body.orgUnitId).toBe('ou-9')
  })
})

// A sender whose name is unknown or removed comes with an id that names nobody: it is not one person, and
// its avatar must not read as the initials of one.
describe('/messages — senders without a name', () => {
  it('shows no initials for them, and initials for everybody else', async () => {
    const sources: FakeEventSource[] = []
    class Stream extends FakeEventSource {
      constructor() {
        super()
        sources.push(this)
      }
    }
    const { fetchMock } = renderAs(Role.Member, [ACTIVE_ROOM])
    vi.stubGlobal('EventSource', Stream)
    await vi.waitFor(() => expect(sources[0]?.onmessage).toBeTruthy())
    const event = (n: number, sender: string, senderDisplayName: string) => ({
      eventId: `$m${n}:matrix.test`, sender, senderDisplayName, type: 'm.text', body: `Beitrag ${n}`, ts: 1_750_000_000_000 + n,
    })
    const events = [
      event(1, UNKNOWN_SENDER, 'Unbekannt'),
      event(2, UNKNOWN_SENDER, 'Unbekannt'),
      event(3, REMOVED_SENDER, 'Gelöschtes Mitglied'),
      event(4, '@zwei:matrix.test', 'Testperson Zwei'),
    ]

    sources[0]!.onmessage!({ data: JSON.stringify({ nextBatch: 's1', rooms: [{ roomId: ACTIVE_ROOM.roomId, events, unreadCount: 0 }] }) } as MessageEvent)
    await tick()

    await vi.waitFor(() =>
      expect([...document.querySelectorAll('.msg .mav')].map((el) => el.textContent)).toEqual(['?', '?', '?', 'TZ'])
    )
    expect(fetchMock).toHaveBeenCalled()
  })
})

// The route answers codes; the person reads words. A server error, or no answer, does not say whether the
// room is there: the chat server can have made it before the request failed.
describe('/messages — a room that could not be created', () => {
  const UNCLEAR = 'Ob der Raum angelegt wurde, ist unklar. Lade die Seite neu, bevor du es erneut versuchst.'

  it.each([
    ['503 MATRIX_UNAVAILABLE', 503, 'MATRIX_UNAVAILABLE', 'Der Chat ist gerade nicht erreichbar. Vielleicht wurde der Raum trotzdem angelegt: Lade die Seite neu, bevor du es erneut versuchst.'],
    ['502 MATRIX_UPSTREAM_ERROR', 502, 'MATRIX_UPSTREAM_ERROR', UNCLEAR],
    ['504 without a code', 504, undefined, UNCLEAR],
    ['no answer at all', null, undefined, UNCLEAR],
    ['403 without a code', 403, undefined, 'Raum konnte nicht erstellt werden'],
    ['409 for a unit that has a room', 409, 'room already exists', 'Für dieses Gremium oder diese Initiative gibt es schon einen Raum.'],
    ['404', 404, 'org unit not found: ou-9', 'Das Gremium, die Initiative oder der Raum wurde nicht gefunden. Lade die Seite neu, bevor du es erneut versuchst.'],
    ['400 with the text of the input check', 400, 'Too big: expected string to have <=200 characters', 'Raum konnte nicht erstellt werden'],
    ['401 with a text', 401, 'Unauthenticated', 'Raum konnte nicht erstellt werden'],
    ['403 with a text', 403, 'Forbidden', 'Raum konnte nicht erstellt werden'],
  ])('says it in words for %s', async (_name, status, code, words) => {
    vi.mocked(toast.error).mockClear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const rest = makeFetchMock([])
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === 'POST' && url === '/api/messages/rooms'
        ? status === null
          ? Promise.reject(new TypeError('Failed to fetch'))
          : { ok: false, status, json: async () => ({ success: false, error: code }) }
        : rest(url, init)
    )
    const { getByText } = renderWithFetch(Role.CouncilAdmin, fetchMock as ReturnType<typeof vi.fn>)
    await fireEvent.click(await within(document.body).findByText('Raum erstellen'))
    const select = (await within(document.body).findByLabelText('Gremium oder Initiative')) as HTMLSelectElement
    await within(select).findByText('AK Finanzen')
    await fireEvent.change(select, { target: { value: 'ou-9' } })

    await fireEvent.click(getByText('Erstellen'))

    await vi.waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([[words]]))
    expect(select.isConnected).toBe(true)
  })
})

// A space and Enter belong to the field they are typed in: neither closes a dialog.
describe('/messages — typing in the room dialogs', () => {
  it('keeps the create-room dialog open for a name with a space and for Enter in a field', async () => {
    renderAs(Role.CouncilAdmin, [])
    await fireEvent.click(await within(document.body).findByText('Raum erstellen'))
    const name = (await within(document.body).findByLabelText('Raumname (optional)')) as HTMLInputElement

    await userEvent.type(name, 'AK Finanzen{Enter}')

    expect([name.isConnected, name.value]).toEqual([true, 'AK Finanzen'])
  })

  it('keeps the settings dialog open for a name with a space and for Enter in the field', async () => {
    const { getByText, findByTitle, fetchMock } = renderAs(Role.CouncilAdmin, [ACTIVE_ROOM])
    await findByTitle('Einstellungen')
    await fireEvent.click(getByText('Einstellungen'))
    const name = (await within(document.body).findByDisplayValue('Vorstand')) as HTMLInputElement

    await userEvent.type(name, ' neu{Enter}')

    expect([name.isConnected, name.value]).toEqual([true, 'Vorstand neu'])
    expect(fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')).toEqual([])
  })
})

describe('/messages — Einstellungen panel (row 15)', () => {
  it('rename (Speichern) PATCHes the resolved orgUnitId + new name', async () => {
    const { getByText, findByTitle, fetchMock } = renderAs(Role.CouncilAdmin, [ACTIVE_ROOM])
    await findByTitle('Einstellungen')
    await fireEvent.click(getByText('Einstellungen'))
    const nameInput = await within(document.body).findByDisplayValue('Vorstand')
    await fireEvent.input(nameInput, { target: { value: 'Vorstand (neu)' } })
    await fireEvent.click(getByText('Speichern'))

    const patchCall = fetchMock.mock.calls.find((c) => (c[1] as RequestInit)?.method === 'PATCH')
    expect(patchCall?.[0]).toBe(`/api/messages/rooms/${encodeURIComponent(ACTIVE_ROOM.roomId)}`)
    const body = JSON.parse((patchCall![1] as RequestInit).body as string)
    expect(body).toEqual({ orgUnitId: 'ou-1', name: 'Vorstand (neu)' })
  })

  it('archive (Archivieren -> Bestätigen) POSTs to the archive endpoint', async () => {
    const { getByText, findByTitle, fetchMock } = renderAs(Role.CouncilAdmin, [ACTIVE_ROOM])
    await findByTitle('Einstellungen')
    await fireEvent.click(getByText('Einstellungen'))
    await fireEvent.click(getByText('Archivieren'))
    await fireEvent.click(getByText('Bestätigen'))

    const archiveCall = fetchMock.mock.calls.find((c) => /\/archive$/.test(c[0] as string))
    expect(archiveCall?.[0]).toBe(`/api/messages/rooms/${encodeURIComponent(ACTIVE_ROOM.roomId)}/archive`)
    const body = JSON.parse((archiveCall![1] as RequestInit).body as string)
    expect(body).toEqual({ orgUnitId: 'ou-1' })
  })

  it('delete is absent for a CouncilAdmin who is not also ITAdmin', async () => {
    const { getByText, findByTitle, queryByText } = renderAs(Role.CouncilAdmin, [ACTIVE_ROOM])
    await findByTitle('Einstellungen')
    await fireEvent.click(getByText('Einstellungen'))
    expect(queryByText('Löschen')).toBeNull()
  })

  it('delete (Löschen -> Bestätigen) DELETEs with orgUnitId as a query param, for an ITAdmin', async () => {
    const { getByText, findByTitle, fetchMock } = renderAs(Role.ITAdmin, [ACTIVE_ROOM])
    await findByTitle('Einstellungen')
    await fireEvent.click(getByText('Einstellungen'))
    await fireEvent.click(getByText('Löschen'))
    await fireEvent.click(getByText('Bestätigen'))

    const deleteCall = fetchMock.mock.calls.find((c) => (c[1] as RequestInit)?.method === 'DELETE')
    expect(deleteCall?.[0]).toBe(
      `/api/messages/rooms/${encodeURIComponent(ACTIVE_ROOM.roomId)}?orgUnitId=ou-1`
    )
  })

  // TASK-009 fu1 DEFECT 2 (live e2e, UX race): openSettings() resolves the
  // owning org unit asynchronously (GET .../unit, O(units) sequential ledger
  // reads on the server). Before this fix, Speichern/Archivieren/Löschen
  // were enabled the instant the panel opened; a click before the lookup
  // resolved hit the "Raum-Zuordnung nicht gefunden" toast-and-noop path,
  // and a 404 from the lookup was indistinguishable from "still loading".
  it('DEFECT 2 RED->GREEN: Speichern/Archivieren/Löschen are disabled with a loading hint while the unit lookup is pending', async () => {
    let resolveUnit: (v: unknown) => void = () => {}
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET' && url === '/api/messages/rooms') {
        return { ok: true, json: async () => ({ success: true, data: [ACTIVE_ROOM] }) }
      }
      if (method === 'GET' && /\/unit$/.test(url)) {
        return new Promise((resolve) => { resolveUnit = resolve })
      }
      return { ok: true, json: async () => ({ success: true }) }
    })
    const { getByText, findByTitle } = renderWithFetch(Role.ITAdmin, fetchMock)
    await findByTitle('Einstellungen')
    await fireEvent.click(getByText('Einstellungen'))
    await within(document.body).findByDisplayValue('Vorstand')

    expect((getByText('Speichern') as HTMLButtonElement).disabled).toBe(true)
    expect((getByText('Archivieren') as HTMLButtonElement).disabled).toBe(true)
    expect((getByText('Löschen') as HTMLButtonElement).disabled).toBe(true)
    expect(within(document.body).getByText(/Raum-Zuordnung wird geladen/)).toBeTruthy()

    resolveUnit({ ok: true, json: async () => ({ success: true, data: { orgUnitId: 'ou-1' } }) })
    // Flush the chained microtask awaits inside openSettings (the fetch
    // promise itself, then res.json(), then the finally block), then let
    // Svelte re-render.
    await new Promise((r) => setTimeout(r, 0))
    await tick()

    expect((getByText('Speichern') as HTMLButtonElement).disabled).toBe(false)
    expect((getByText('Archivieren') as HTMLButtonElement).disabled).toBe(false)
  })

  it('DEFECT 2 RED->GREEN: a failed unit lookup (non-2xx) shows an explicit inline error and keeps actions disabled, not enabled', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET' && url === '/api/messages/rooms') {
        return { ok: true, json: async () => ({ success: true, data: [ACTIVE_ROOM] }) }
      }
      if (method === 'GET' && /\/unit$/.test(url)) {
        return { ok: false, status: 404, json: async () => ({ success: false }) }
      }
      return { ok: true, json: async () => ({ success: true }) }
    })
    const { getByText, findByTitle } = renderWithFetch(Role.ITAdmin, fetchMock)
    await findByTitle('Einstellungen')
    await fireEvent.click(getByText('Einstellungen'))

    await within(document.body).findByText('Raum-Zuordnung konnte nicht geladen werden')
    expect((getByText('Speichern') as HTMLButtonElement).disabled).toBe(true)
    expect((getByText('Archivieren') as HTMLButtonElement).disabled).toBe(true)
    expect((getByText('Löschen') as HTMLButtonElement).disabled).toBe(true)
  })

  it('DEFECT 2 RED->GREEN: a thrown unit lookup (network error) shows the same inline error, not silence', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET' && url === '/api/messages/rooms') {
        return { ok: true, json: async () => ({ success: true, data: [ACTIVE_ROOM] }) }
      }
      if (method === 'GET' && /\/unit$/.test(url)) {
        throw new Error('network down')
      }
      return { ok: true, json: async () => ({ success: true }) }
    })
    const { getByText, findByTitle } = renderWithFetch(Role.ITAdmin, fetchMock)
    await findByTitle('Einstellungen')
    await fireEvent.click(getByText('Einstellungen'))

    await within(document.body).findByText('Raum-Zuordnung konnte nicht geladen werden')
    expect((getByText('Speichern') as HTMLButtonElement).disabled).toBe(true)
  })

  // LOW (TASK-009 fu1 round 2 verifier, downgraded from the house review's
  // HIGH #1): the OLD stale-response guard compared only roomId, so a rapid
  // close/reopen of the SAME room — open A, close, reopen A while the first
  // /unit lookup is still in flight, then the first lookup fails and the
  // second succeeds — left settingsLoadError stuck at true forever even
  // though the SECOND, MORE RECENT call already resolved a good
  // settingsOrgUnitId. A per-call request token (bumped on every
  // openSettings(), not the room id) fixes this: only the most recent call's
  // outcome is ever applied.
  it('RED->GREEN: reopening the same room while a first (later-failing) lookup is in flight is not left stuck on the error state', async () => {
    const unitResolvers: Array<(v: unknown) => void> = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET' && url === '/api/messages/rooms') {
        return { ok: true, json: async () => ({ success: true, data: [ACTIVE_ROOM] }) }
      }
      if (method === 'GET' && /\/unit$/.test(url)) {
        return new Promise((resolve) => { unitResolvers.push(resolve) })
      }
      return { ok: true, json: async () => ({ success: true }) }
    })
    const { getByText, getByLabelText, findByTitle } = renderWithFetch(Role.ITAdmin, fetchMock)
    await findByTitle('Einstellungen')

    // Open A (call #1 starts, still pending), close, reopen A (call #2 starts).
    await fireEvent.click(getByText('Einstellungen'))
    await fireEvent.click(getByLabelText('Schließen'))
    await fireEvent.click(getByText('Einstellungen'))
    await within(document.body).findByDisplayValue('Vorstand')
    expect(unitResolvers.length).toBe(2)

    // Call #1 (the stale one) fails AFTER call #2 (the current one) already
    // started — this ordering is the whole point of the race.
    unitResolvers[0]({ ok: false, status: 404, json: async () => ({ success: false }) })
    await new Promise((r) => setTimeout(r, 0))
    await tick()
    // Call #2 (current) succeeds.
    unitResolvers[1]({ ok: true, json: async () => ({ success: true, data: { orgUnitId: 'ou-1' } }) })
    await new Promise((r) => setTimeout(r, 0))
    await tick()

    expect(within(document.body).queryByText('Raum-Zuordnung konnte nicht geladen werden')).toBeNull()
    expect((getByText('Speichern') as HTMLButtonElement).disabled).toBe(false)
    expect((getByText('Archivieren') as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('/messages — empty room list', () => {
  // A first administrator is created in the identity provider only and belongs to no body yet.
  // Rooms are joined through body membership, so an empty list has to say that and where to
  // change it, instead of reading like a broken product.
  it('tells a user without rooms that they belong to no body yet and where to change that', async () => {
    renderAs(Role.CouncilAdmin, [])
    const hint = await within(document.body).findByText(/noch keinem Gremium zugeordnet/)
    // The path has to be the real one: Mitglieder (/members) is a read-only list and cannot assign a body.
    expect(hint.textContent).toContain('Gremien & Referate')
    expect(hint.textContent).toContain('Mitglied hinzufügen')
    expect(hint.textContent).not.toContain('unter Mitglieder')
  })

  it('does not show the no-body hint while rooms exist', async () => {
    const { findByTitle } = renderAs(Role.CouncilAdmin, [ACTIVE_ROOM])
    await findByTitle('Einstellungen')
    expect(within(document.body).queryByText(/noch keinem Gremium zugeordnet/)).toBeNull()
  })

  // The list is empty until /api/messages/rooms answers (it reads Matrix state, so it can be slow).
  // An empty store is not "no body": nothing may be claimed before the first answer.
  it('says nothing about membership while the room list is still loading', async () => {
    renderWithFetch(Role.CouncilAdmin, vi.fn(() => new Promise(() => {})))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(within(document.body).queryByText(/noch keinem Gremium zugeordnet/)).toBeNull()
    expect(within(document.body).queryByText(/Keine Räume gefunden/)).toBeNull()
  })

  it('does not claim a missing membership when only archived rooms exist', async () => {
    renderAs(Role.CouncilAdmin, [ARCHIVED_ROOM])
    await within(document.body).findByText('Altbau-Initiative')
    expect(within(document.body).queryByText(/noch keinem Gremium zugeordnet/)).toBeNull()
  })

  it('does not claim a missing membership when loading the list failed', async () => {
    renderWithFetch(Role.CouncilAdmin, vi.fn(async () => { throw new Error('offline') }))
    await within(document.body).findByText(/Räume konnten nicht geladen werden/)
    expect(within(document.body).queryByText(/noch keinem Gremium zugeordnet/)).toBeNull()
  })
})

describe('/messages — Archiv section (R23-5: read-only, no Einstellungen)', () => {
  it('lists an archived room separately and renders it read-only when opened', async () => {
    const { getByText, findByText } = renderAs(Role.CouncilAdmin, [ACTIVE_ROOM, ARCHIVED_ROOM])
    await findByText('Archiv')
    expect(getByText('Altbau-Initiative')).toBeTruthy()

    await fireEvent.click(getByText('Altbau-Initiative'))
    expect(await findByText('Dieser Raum ist archiviert und schreibgeschützt.')).toBeTruthy()
    // No Einstellungen for an archived room (create/rename/archive/delete
    // all operate on the active room only — R23-5 says archived rooms stay
    // read-only, members kept, no further mutation surface).
    expect(document.querySelector('button[title="Einstellungen"]')).toBeNull()
  })
})

// An action belongs to the room it was started for, however long its answer takes.
describe('/messages — a room action whose answer comes after its dialog', () => {
  const OTHER = { ...ACTIVE_ROOM, roomId: '!plenum:matrix.test', name: 'Plenum' }
  const ACTIONS = [
    {
      action: 'rename',
      start: async () => {
        await fireEvent.input(await within(document.body).findByDisplayValue('Vorstand'), { target: { value: 'Vorstand (neu)' } })
        await fireEvent.click(within(document.body).getByText('Speichern'))
      },
      applied: { name: 'Vorstand (neu)', archived: false },
    },
    {
      action: 'archive',
      start: async () => {
        await fireEvent.click(within(document.body).getByText('Archivieren'))
        await fireEvent.click(await within(document.body).findByText('Bestätigen'))
      },
      applied: { name: 'Vorstand', archived: true },
    },
    {
      action: 'delete',
      start: async () => {
        await fireEvent.click(within(document.body).getByText('Löschen'))
        await fireEvent.click(await within(document.body).findByText('Bestätigen'))
      },
      applied: undefined,
    },
  ]

  /** Starts the action for the first room, closes its dialog and, with then, opens that dialog again or the one of
   *  the other room. */
  async function startThenLeave(start: () => Promise<void>, then?: 'reopen' | 'move on') {
    let answer!: () => void
    const answered = new Promise<void>((resolve) => (answer = resolve))
    const rest = makeFetchMock([ACTIVE_ROOM, OTHER])
    renderWithFetch(
      Role.ITAdmin,
      vi.fn(async (url: string, init?: RequestInit) => {
        const action = init?.method === 'PATCH' || init?.method === 'DELETE' || /\/archive$/.test(url)
        if (action) await answered
        return rest(url, init)
      })
    )
    await fireEvent.click(await within(document.body).findByTitle('Einstellungen'))
    await within(document.body).findByDisplayValue('Vorstand')
    await vi.waitFor(() => expect(within(document.body).getByText('Speichern')).toBeEnabled())
    await start()
    await fireEvent.click(document.querySelector('.dlg-close')!)
    if (then === 'reopen') {
      await fireEvent.click(within(document.body).getByTitle('Einstellungen'))
      await within(document.body).findByDisplayValue('Vorstand')
    }
    if (then === 'move on') {
      await fireEvent.click(within(document.querySelector<HTMLElement>('.room-list')!).getByRole('button', { name: /Plenum/ }))
      await fireEvent.click(within(document.body).getByTitle('Einstellungen'))
      await within(document.body).findByDisplayValue('Plenum')
    }
    answer()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await tick()
  }

  const held = (room: typeof ACTIVE_ROOM) => {
    const kept = get(roomStore)[room.roomId]
    return kept && { name: kept.name, archived: kept.archived }
  }

  it.each(ACTIONS)('$action: changes its own room when the dialog was closed', async ({ start, applied }) => {
    await startThenLeave(start)

    expect(held(ACTIVE_ROOM)).toEqual(applied)
    expect(held(OTHER)).toEqual({ name: 'Plenum', archived: false })
  })

  it.each(ACTIONS)('$action: changes its own room and leaves the dialog of another one open', async ({ start, applied }) => {
    await startThenLeave(start, 'move on')

    expect(held(ACTIVE_ROOM)).toEqual(applied)
    expect(held(OTHER)).toEqual({ name: 'Plenum', archived: false })
    expect(within(document.body).getByDisplayValue('Plenum')).toBeInTheDocument()
    expect(get(selectedRoomId)).toBe(OTHER.roomId)
  })

  // What that dialog shows is from before the action: saving from it would take a new name back.
  it.each(ACTIONS)('$action: closes the dialog of its room that was opened again', async ({ start, applied }) => {
    await startThenLeave(start, 'reopen')

    expect(held(ACTIVE_ROOM)).toEqual(applied)
    expect(document.querySelector('.dlg-close')).toBeNull()
  })
})

describe('/messages: a room action that asks to sign in again', () => {
  async function withLocation(run: (assign: ReturnType<typeof vi.fn>) => Promise<void>) {
    const real = window.location
    const assign = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { assign, pathname: '/messages', search: '', origin: real.origin, href: real.href } })
    try {
      await run(assign)
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: real })
    }
  }

  it.each(['Archivieren', 'Löschen'])('%s leaves for /auth/confirm', async (action) => {
    await withLocation(async (assign) => {
      const base = makeFetchMock([ACTIVE_ROOM])
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
        init?.method === 'DELETE' || /\/archive$/.test(url)
          ? new Response(JSON.stringify({ code: 'SIGN_IN_AGAIN' }), { status: 403 })
          : base(url, init))
      const { getByText, findByTitle } = renderWithFetch(Role.ITAdmin, fetchMock)
      await findByTitle('Einstellungen')
      await fireEvent.click(getByText('Einstellungen'))
      await vi.waitFor(() => expect((getByText(action) as HTMLButtonElement).disabled).toBe(false))
      await fireEvent.click(getByText(action))
      await fireEvent.click(getByText('Bestätigen'))
      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fmessages'))
    })
  })
})
