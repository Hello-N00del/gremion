// Deleting a message in the /messages timeline (issue 208): who gets "Nachricht löschen", the confirm
// step, the DELETE call and its failures, and the "Nachricht gelöscht" line, live and after a reload.
// The sync stream is a fake EventSource that the test feeds by hand.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, fireEvent, within, waitFor } from '@testing-library/svelte'
import { readable, get } from 'svelte/store'
import { tick } from 'svelte'
import { toast } from 'svelte-sonner'
import { Role } from '$lib/auth/types'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'

let sessionUser: { id: string; roles: Role[] } | undefined

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/stores', () => ({
  page: readable({ data: { get session() { return sessionUser ? { user: sessionUser } : null }, brand: null } }),
}))
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/messages'), data: { brand: null } },
}))
vi.mock('$app/navigation', () => ({ invalidate: () => Promise.resolve() }))
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

class FakeEventSource {
  static instances: FakeEventSource[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  constructor() { FakeEventSource.instances.push(this) }
  addEventListener() {}
  close() {}
}

import Page from './+page.svelte'

const ROOM = { roomId: '!vorstand:matrix.test', name: 'Vorstand', unreadCount: 0, lastMessageTs: 0, archived: false }
const OLD_ROOM = { roomId: '!altbau:matrix.test', name: 'Altbau-Initiative', unreadCount: 0, lastMessageTs: 0, archived: true }

const DELETE_ACTION = /^Nachricht löschen: /
const DELETED_LINE = 'Nachricht gelöscht'
const CONFIRM = /^(Nachricht löschen|Löschen|Bestätigen)$/

interface Msg {
  eventId: string
  sender: string
  senderDisplayName: string
  type: string
  body: string
  url?: string
  ts: number
  own?: boolean
  deleted?: boolean
}

const MINE: Msg = {
  eventId: '$mine:matrix.test',
  sender: '@eins:matrix.test',
  senderDisplayName: 'Testperson Eins',
  type: 'm.text',
  body: 'Mein eigener Beitrag',
  ts: Date.UTC(2026, 0, 15, 10, 0),
  own: true,
}
const THEIRS: Msg = {
  eventId: '$theirs:matrix.test',
  sender: '@zwei:matrix.test',
  senderDisplayName: 'Testperson Zwei',
  type: 'm.text',
  body: 'Beitrag einer anderen Person',
  ts: Date.UTC(2026, 0, 15, 10, 5),
}

type DeleteAnswer = (init: RequestInit) => Promise<unknown>

const ok: DeleteAnswer = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: null }) })
const refused = (status: number, code: string): DeleteAnswer => async () => ({
  ok: false,
  status,
  json: async () => ({ success: false, error: code }),
})

function sync(events: Msg[], redactions: string[] = [], roomId = ROOM.roomId) {
  return { nextBatch: 's1', rooms: [{ roomId, events, unreadCount: 0, redactions }] }
}

async function deliver(payload: unknown) {
  const source = FakeEventSource.instances.at(-1)!
  source.onmessage!({ data: JSON.stringify(payload) } as MessageEvent)
  await tick()
}

/** Renders the page for one role, opens the room and delivers the first sync. */
async function open(
  role: Role,
  { events = [MINE, THEIRS], room = ROOM, onDelete = ok }: { events?: Msg[]; room?: typeof ROOM; onDelete?: DeleteAnswer } = {}
) {
  sessionUser = { id: 'user-1', roles: [role] }
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/messages/rooms' && !init?.method) {
      return { ok: true, json: async () => ({ success: true, data: [room] }) }
    }
    if (init?.method === 'DELETE') return onDelete(init)
    if (url.endsWith('/messages') && !init?.method) {
      return { ok: true, json: async () => ({ success: true, data: { messages: [] } }) }
    }
    return { ok: true, json: async () => ({ success: true }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('EventSource', FakeEventSource)
  const utils = render(Page)
  await waitFor(() => expect(FakeEventSource.instances.at(-1)?.onmessage).toBeTruthy())
  if (room.archived) {
    await fireEvent.click(await within(document.body).findByRole('button', { name: new RegExp(room.name) }))
  }
  await deliver(sync(events, [], room.roomId))
  await waitFor(() => expect(rows().length).toBeGreaterThan(0))
  return { ...utils, fetchMock }
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.msg'))
function rowOf(senderName: string): HTMLElement {
  const row = rows().find((r) => within(r).queryByText(senderName))
  if (!row) throw new Error(`no message row of ${senderName}`)
  return row
}
const actionIn = (row: HTMLElement) => within(row).queryByRole('button', { name: DELETE_ACTION })
const confirmStep = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]')
const deleteCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'DELETE')
const urlOf = (roomId: string, eventId: string) =>
  `/api/messages/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(eventId)}`

async function startDelete(senderName: string): Promise<HTMLElement> {
  const button = actionIn(rowOf(senderName))
  expect(button, `"${DELETE_ACTION}" on the message of ${senderName}`).toBeTruthy()
  await fireEvent.click(button!)
  await waitFor(() => expect(confirmStep()).toBeTruthy())
  return confirmStep()!
}

async function confirm(step: HTMLElement) {
  await fireEvent.click(within(step).getByRole('button', { name: CONFIRM }))
}

function sentReason(call: unknown[]): string | undefined {
  const body = (call[1] as RequestInit).body
  return body ? (JSON.parse(body as string) as { reason?: string }).reason : undefined
}

function expectDeletedRow(senderName: string, formerText: string) {
  const row = rowOf(senderName)
  expect(within(row).getByText(DELETED_LINE)).toBeTruthy()
  expect(within(row).queryByText(formerText)).toBeNull()
  expect(row.querySelector('.mtime')?.textContent?.trim()).toBeTruthy()
  expect(actionIn(row)).toBeNull()
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(toast.error).mockClear()
  vi.mocked(toast.success).mockClear()
  FakeEventSource.instances = []
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  sessionUser = undefined
  document.documentElement.lang = ''
})

describe('/messages — who can delete a message', () => {
  it('offers a member the action on their own message only, as a keyboard-reachable button', async () => {
    await open(Role.Member)

    const button = actionIn(rowOf('Testperson Eins'))
    expect(button).toBeTruthy()
    expect(button!.tagName).toBe('BUTTON')
    expect(button!.getAttribute('type')).toBe('button')
    expect(button!.getAttribute('tabindex')).not.toBe('-1')
    expect(actionIn(rowOf('Testperson Zwei'))).toBeNull()
  })

  for (const role of [Role.CouncilAdmin, Role.ITAdmin]) {
    it(`offers ${role} the action on every message, with an optional reason`, async () => {
      await open(role)

      expect(actionIn(rowOf('Testperson Eins'))).toBeTruthy()
      const step = await startDelete('Testperson Zwei')
      expect(within(step).getByRole('textbox', { name: /Grund|Begründung/ })).toBeTruthy()
    })
  }

  it('offers a member no action in an archived room', async () => {
    await open(Role.Member, { room: OLD_ROOM, events: [MINE, { ...THEIRS, deleted: true, body: '' }] })

    expect(within(rowOf('Testperson Eins')).getByText(MINE.body)).toBeTruthy()
    expect(actionIn(rowOf('Testperson Eins'))).toBeNull()
    // The deleted line shows in an archived room too.
    expectDeletedRow('Testperson Zwei', THEIRS.body)
  })

  it('names sender and time in each delete button', async () => {
    await open(Role.ITAdmin)

    const names = rows().map((row) => actionIn(row)!.getAttribute('aria-label'))

    expect(names).toEqual([
      expect.stringMatching(/^Nachricht löschen: Testperson Eins, 15\.01\., \d\d:00$/),
      expect.stringMatching(/^Nachricht löschen: Testperson Zwei, 15\.01\., \d\d:05$/),
    ])
  })

  it('lets a room admin delete in an archived room, with a reason', async () => {
    const { fetchMock } = await open(Role.CouncilAdmin, { room: OLD_ROOM })

    expect(actionIn(rowOf('Testperson Eins'))).toBeTruthy()
    const step = await startDelete('Testperson Zwei')
    await fireEvent.input(within(step).getByRole('textbox', { name: /Grund|Begründung/ }), {
      target: { value: 'Testgrund' },
    })
    await confirm(step)

    await waitFor(() => expect(deleteCalls(fetchMock)).toHaveLength(1))
    const call = deleteCalls(fetchMock)[0]!
    expect(call[0]).toBe(urlOf(OLD_ROOM.roomId, THEIRS.eventId))
    expect(sentReason(call)).toBe('Testgrund')
  })
})

describe('/messages — confirm step', () => {
  it('names what happens and sends nothing until confirmed', async () => {
    const { fetchMock } = await open(Role.Member)

    const step = await startDelete('Testperson Eins')
    expect(step.textContent).toMatch(/gelöscht|entfernt/)
    expect(within(step).queryByRole('textbox')).toBeNull()
    expect(deleteCalls(fetchMock)).toHaveLength(0)

    await confirm(step)

    await waitFor(() => expect(deleteCalls(fetchMock)).toHaveLength(1))
    const call = deleteCalls(fetchMock)[0]!
    expect(call[0]).toBe(urlOf(ROOM.roomId, MINE.eventId))
    expect(sentReason(call)).toBeUndefined()
    await waitFor(() => expect(confirmStep()).toBeNull())
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('shows the deleted line once the server confirms, without waiting for the sync', async () => {
    await open(Role.Member)

    await confirm(await startDelete('Testperson Eins'))

    await waitFor(() => expectDeletedRow('Testperson Eins', MINE.body))
    // A sync that still carries the old text does not bring it back.
    await deliver(sync([MINE, THEIRS]))
    expectDeletedRow('Testperson Eins', MINE.body)
    expect(get(roomStore)[ROOM.roomId]!.messages[0]!.body).toBe('')
  })

  it('cancel closes the step, sends nothing and keeps the message', async () => {
    const { fetchMock } = await open(Role.Member)

    const step = await startDelete('Testperson Eins')
    await fireEvent.click(within(step).getByRole('button', { name: 'Abbrechen' }))

    await waitFor(() => expect(confirmStep()).toBeNull())
    expect(deleteCalls(fetchMock)).toHaveLength(0)
    expect(within(rowOf('Testperson Eins')).getByText(MINE.body)).toBeTruthy()
    expect(actionIn(rowOf('Testperson Eins'))).toBeTruthy()
  })
})

describe('/messages — a refused or failed deletion', () => {
  it('shows a different toast per error code and keeps the message', async () => {
    const codes: Array<[number, string]> = [
      [403, 'forbidden'],
      [403, 'room_archived'],
      [404, 'not_found'],
      [503, 'chat_unavailable'],
    ]
    let next = 0
    await open(Role.Member, { onDelete: (init) => refused(...codes[next]!)(init) })

    const shown: string[] = []
    for (; next < codes.length; next++) {
      vi.mocked(toast.error).mockClear()
      await confirm(await startDelete('Testperson Eins'))
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
      const message = String(vi.mocked(toast.error).mock.calls[0]![0])
      expect(message).not.toBe('')
      expect(message).not.toContain(codes[next]![1])
      shown.push(message)
      // A step that stays open after a failure is closed before the next try.
      const step = confirmStep()
      if (step) await fireEvent.click(within(step).getByRole('button', { name: 'Abbrechen' }))
      await waitFor(() => expect(confirmStep()).toBeNull())
      expect(within(rowOf('Testperson Eins')).getByText(MINE.body)).toBeTruthy()
      expect(within(rowOf('Testperson Eins')).queryByText(DELETED_LINE)).toBeNull()
    }

    expect(new Set(shown).size).toBe(codes.length)
  })

  it('shows a toast when the request itself fails, and keeps the message', async () => {
    await open(Role.Member, { onDelete: async () => { throw new Error('offline') } })

    await confirm(await startDelete('Testperson Eins'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(within(rowOf('Testperson Eins')).getByText(MINE.body)).toBeTruthy()
    expect(within(rowOf('Testperson Eins')).queryByText(DELETED_LINE)).toBeNull()
  })
})

describe('/messages — the typed reason', () => {
  const reason = (step: HTMLElement) => within(step).getByRole('textbox', { name: /Grund|Begründung/ }) as HTMLInputElement

  it('is kept after a refused deletion, for that message only', async () => {
    await open(Role.ITAdmin, { onDelete: refused(503, 'chat_unavailable') })
    let step = await startDelete('Testperson Zwei')
    await fireEvent.input(reason(step), { target: { value: 'Testgrund' } })
    await confirm(step)
    await waitFor(() => expect(confirmStep()).toBeNull())

    step = await startDelete('Testperson Zwei')
    expect(reason(step).value).toBe('Testgrund')
    await fireEvent.click(within(step).getByRole('button', { name: 'Abbrechen' }))
    await waitFor(() => expect(confirmStep()).toBeNull())

    expect(reason(await startDelete('Testperson Eins')).value).toBe('')
  })
})

// What the page says when it cannot know whether the message is gone, or knows that it is.
describe('/messages — an unclear or partly done deletion', () => {
  const told = () => String(vi.mocked(toast.error).mock.calls[0]?.[0])

  it.each([
    ['the chat cannot be reached', refused(503, 'chat_unavailable')],
    ['something in between answers with a server error', refused(504, 'no code of ours')],
    ['no answer arrives', (async () => { throw new Error('offline') }) as DeleteAnswer],
  ])('does not claim that nothing was deleted when %s', async (_name, onDelete) => {
    await open(Role.Member, { onDelete })

    await confirm(await startDelete('Testperson Eins'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(told()).toContain('Prüfe, ob die Nachricht noch da ist')
    expect(told()).not.toContain('nicht gelöscht')
  })

  it('takes a deletion whose record entry is owed as done, and says what is missing', async () => {
    await open(Role.ITAdmin, { onDelete: refused(500, 'deleted_audit_owed') })
    actionIn(rowOf('Testperson Zwei'))!.focus()

    await confirm(await startDelete('Testperson Zwei'))

    await waitFor(() => expectDeletedRow('Testperson Zwei', THEIRS.body))
    await waitFor(() => expect(document.activeElement).toBe(rowOf('Testperson Zwei')))
    expect(confirmStep()).toBeNull()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(told()).toContain('Die Nachricht ist gelöscht, aber der Protokolleintrag dazu fehlt')
  })

  describe('without an answer', () => {
    afterEach(() => vi.useRealTimers())

    it('gives up after 30 s, so that the step is not stuck', async () => {
      const never: DeleteAnswer = (init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      await open(Role.Member, { onDelete: never })
      const step = await startDelete('Testperson Eins')
      vi.useFakeTimers()

      await confirm(step)
      await vi.advanceTimersByTimeAsync(29_999)
      expect([confirmStep() !== null, vi.mocked(toast.error).mock.calls.length]).toEqual([true, 0])
      await vi.advanceTimersByTimeAsync(1)
      await tick()

      expect(confirmStep()).toBeNull()
      expect(told()).toContain('Prüfe, ob die Nachricht noch da ist')
      expect(within(rowOf('Testperson Eins')).getByText(MINE.body)).toBeTruthy()
    })
  })
})

describe('/messages — deleted messages', () => {
  it('shows the deleted line for a message the first sync flags as deleted', async () => {
    await open(Role.ITAdmin, { events: [MINE, { ...THEIRS, body: '', deleted: true }] })

    expectDeletedRow('Testperson Zwei', THEIRS.body)
    expect(within(rowOf('Testperson Eins')).getByText(MINE.body)).toBeTruthy()
  })

  it('marks a message deleted when a live sync redacts it, and drops its text from the store', async () => {
    await open(Role.ITAdmin, { events: [MINE, { ...THEIRS, url: '/api/messages/media/testfile' }] })
    const timeBefore = rowOf('Testperson Zwei').querySelector('.mtime')?.textContent

    await deliver(sync([], [THEIRS.eventId]))

    await waitFor(() => expectDeletedRow('Testperson Zwei', THEIRS.body))
    expect(rowOf('Testperson Zwei').querySelector('.mtime')?.textContent).toBe(timeBefore)
    expect(within(rowOf('Testperson Eins')).getByText(MINE.body)).toBeTruthy()
    const stored = get(roomStore)[ROOM.roomId]!.messages.find((m) => m.eventId === THEIRS.eventId)!
    expect(stored.deleted).toBe(true)
    expect(stored.body).toBeFalsy()
    expect(stored.url).toBeFalsy()
  })

  it('ignores a redaction for a message that is not loaded', async () => {
    await open(Role.Member)

    await deliver(sync([], ['$unknown:matrix.test', MINE.eventId]))

    await waitFor(() => expectDeletedRow('Testperson Eins', MINE.body))
    expect(rows()).toHaveLength(2)
    expect(within(rowOf('Testperson Zwei')).getByText(THEIRS.body)).toBeTruthy()
    expect(get(roomStore)[ROOM.roomId]!.messages.map((m) => m.eventId)).toEqual([MINE.eventId, THEIRS.eventId])
  })

  it('shows each event once when the sync delivers it again', async () => {
    await open(Role.Member)

    // A reconnect starts the sync over and delivers the same events once more.
    await deliver(sync([MINE, THEIRS]))

    expect(get(roomStore)[ROOM.roomId]!.messages.map((m) => m.eventId)).toEqual([MINE.eventId, THEIRS.eventId])
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(within(rowOf('Testperson Eins')).getByText(MINE.body)).toBeTruthy()
    expect(within(rowOf('Testperson Zwei')).getByText(THEIRS.body)).toBeTruthy()
  })
})

// What the stream reported as deleted stays deleted, also for a message that only arrives afterwards.
describe('/messages — a deletion and the message itself', () => {
  const LATE: Msg = { ...THEIRS, eventId: '$late:matrix.test', body: 'Spät angekommen', ts: THEIRS.ts + 60_000 }
  const stored = () => get(roomStore)[ROOM.roomId]!.messages.find((m) => m.eventId === LATE.eventId)

  it('shows the deleted line for a message and its deletion that arrive in one batch', async () => {
    await open(Role.Member)

    await deliver(sync([LATE], [LATE.eventId]))

    expect([stored()?.deleted, stored()?.body]).toEqual([true, ''])
    expect(document.body.textContent).not.toContain(LATE.body)
  })

  it('keeps a message deleted whose deletion arrived before it', async () => {
    await open(Role.Member)
    await deliver(sync([], [LATE.eventId]))

    await deliver(sync([LATE]))

    expect([stored()?.deleted, stored()?.body]).toEqual([true, ''])
    expect(document.body.textContent).not.toContain(LATE.body)
  })

  it('keeps a deleted message deleted when it is delivered again', async () => {
    await open(Role.Member)
    await deliver(sync([LATE]))
    await deliver(sync([], [LATE.eventId]))

    await deliver(sync([LATE]))

    expect([stored()?.deleted, stored()?.body]).toEqual([true, ''])
    expect(document.body.textContent).not.toContain(LATE.body)
    expect(rows()).toHaveLength(3)
  })
})

// The delete button goes with the message; the focus must not fall to the page with it.
describe('/messages — the focus after a deletion', () => {
  it('stays at the row of a message that was deleted in the step', async () => {
    await open(Role.Member)
    actionIn(rowOf('Testperson Eins'))!.focus()

    await confirm(await startDelete('Testperson Eins'))

    await waitFor(() => expectDeletedRow('Testperson Eins', MINE.body))
    await waitFor(() => expect(document.activeElement).toBe(rowOf('Testperson Eins')))
  })

  it('stays at the row when the message is deleted elsewhere while its button has the focus', async () => {
    await open(Role.ITAdmin)
    actionIn(rowOf('Testperson Zwei'))!.focus()

    await deliver(sync([], [THEIRS.eventId]))

    await waitFor(() => expect(document.activeElement).toBe(rowOf('Testperson Zwei')))
  })

  it('stays at the row when the message went while the step was open, and the step is cancelled', async () => {
    await open(Role.ITAdmin)
    actionIn(rowOf('Testperson Zwei'))!.focus()
    const step = await startDelete('Testperson Zwei')
    await deliver(sync([], [THEIRS.eventId]))

    await fireEvent.click(within(step).getByRole('button', { name: 'Abbrechen' }))

    await waitFor(() => expect(document.activeElement).toBe(rowOf('Testperson Zwei')))
  })
})

describe('/messages — deleting in English', () => {
  it('uses "Delete message" and "Message deleted"', async () => {
    document.documentElement.lang = 'en'
    await open(Role.Member, { events: [MINE, { ...THEIRS, body: '', deleted: true }] })

    expect(within(rowOf('Testperson Eins')).getByRole('button', { name: /^Delete message: Testperson Eins, / })).toBeTruthy()
    expect(within(rowOf('Testperson Zwei')).getByText('Message deleted')).toBeTruthy()
  })
})

describe('deleting a message: sign in again', () => {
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

  it('leaves for /auth/confirm, shows no error and keeps the message', async () => {
    await withLocation(async (assign) => {
      vi.mocked(toast.error).mockClear()
      const askAgain: DeleteAnswer = async () => new Response(JSON.stringify({ code: 'SIGN_IN_AGAIN' }), { status: 403 })
      const view = await open(Role.CouncilAdmin, { events: [THEIRS], onDelete: askAgain })
      await fireEvent.click(view.getByRole('button', { name: DELETE_ACTION }))
      const dialog = await within(document.body).findByRole('dialog')
      await fireEvent.click(within(dialog).getByRole('button', { name: CONFIRM }))
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fmessages'))
      expect(toast.error).not.toHaveBeenCalled()
      expect(document.body.textContent).toContain(THEIRS.body)
    })
  })
})
