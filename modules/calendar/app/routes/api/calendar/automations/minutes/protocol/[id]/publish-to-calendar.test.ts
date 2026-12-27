// Publishing minutes offers the dates in them; confirmed dates reach the calendar
// of the body (issue 232). The whole path with the real publish handler and the
// real calendar route: only the protocol database and the calendar backend are
// fakes, and both keep state.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const UNIT = '123e4567-e89b-12d3-a456-4266141740aa'
const ID = '123e4567-e89b-12d3-a456-426614174001'

type Protocol = Record<string, unknown> & { status: string; body_html: string; committee_id: string }
type Event = Record<string, unknown> & { id: string; source: string; externalId: string | null }

const h = vi.hoisted(() => ({
  protocols: new Map<string, unknown>(),
  actionItems: [] as unknown[],
  voters: new Set<string>(),
  events: [] as unknown[],
  calls: [] as string[],
  backendBroken: false,
  failCreate: null as null | ((n: number) => 'before' | 'after' | null),
  failFind: false,
  creates: 0,
}))

// The protocol routes read the current tenant's files switch; no document port is registered.
vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))

vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: async (id: string) => h.protocols.get(id) ?? null,
  updateProtocol: async (id: string, patch: { bodyHtml?: string }) => {
    const p = h.protocols.get(id) as Protocol
    if (patch.bodyHtml !== undefined) p.body_html = patch.bodyHtml
    return p
  },
  setProtocolStatus: async (id: string, status: string) => {
    const p = h.protocols.get(id) as Protocol
    p.status = status
    return p
  },
  listResolutions: async () => [],
  assignGlobalNrs: async () => [],
  recordResolutionAdoptions: async () => 0,
  listActionItems: async () => h.actionItems,
  isVotingMemberOfBody: async (committeeId: string, userId: string) => committeeId === UNIT && h.voters.has(userId),
}))
// These minutes have no internal part; preview and publish both ask.
vi.mock('$lib/server/protocols/protocol-internal-db', () => ({
  readInternalPart: async () => null,
  internalPartDigest: async () => null,
}))
vi.mock('$lib/server/db', () => ({
  getDb: () => ({ begin: async (cb: (tx: unknown) => unknown) => cb({ __tx: true }) }),
}))
vi.mock('$lib/server/governance/quorum', () => ({ getQuorumContext: vi.fn() }))
// The preview before publishing says whether the portal shows the minutes of this body.
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: async () => ({ name: 'Finanzausschuss', visibility: 'all_members' }),
}))
vi.mock('$lib/server/documents/collabora-convert', () => ({ convertOdtToHtml: vi.fn(), convertOdtToPdf: vi.fn() }))

vi.mock('$lib/server/calendar/backend', () => {
  // A round trip: two requests can interleave here, as they would against a service.
  const tick = () => new Promise((r) => setTimeout(r, 0))
  const events = () => h.events as Event[]
  return {
    getCalendarBackend: () => {
      h.calls.push('resolve')
      if (h.backendBroken) throw new Error('calendar is down')
      return {
        listEventTypes: async () => [
          { id: 'type-treffen', name: 'Treffen' },
          { id: 'type-frist', name: 'Frist' },
        ],
        findEventByExternalId: async (source: string, externalId: string) => {
          h.calls.push('find')
          await tick()
          if (h.failFind) throw new Error('timeout')
          return events().find((e) => e.source === source && e.externalId === externalId) ?? null
        },
        createEvent: async (input: Record<string, unknown>) => {
          h.calls.push('create')
          await tick()
          const failure = h.failCreate?.(++h.creates) ?? null
          if (failure === 'before') throw new Error('refused')
          const event = { ...input, id: `evt-${events().length + 1}` } as Event
          events().push(event)
          if (failure === 'after') throw new Error('timeout after the write')
          return event
        },
        deleteEventsByExternalId: async (source: string, externalId: string) => {
          h.calls.push('delete')
          const keep = events().filter((e) => !(e.source === source && e.externalId === externalId))
          const removed = events().length - keep.length
          h.events.splice(0, h.events.length, ...keep)
          return removed
        },
      }
    },
  }
})

import { GET, POST } from './+server'
import { POST as publish } from '../../../../../protocols/[id]/publish/+server'
import { GET as preview } from '../../../../../protocols/[id]/public-preview/+server'
import { _resetRuntimeRegistryForTests } from '$lib/server/modules/runtime-registry'

const admin = { id: 'u-admin', roles: ['council-admin'] }
const voter = { id: 'u-voter', roles: ['member'] }
const helper = { id: 'u-helper', roles: ['member'] }
type User = typeof admin

function event(user: User | null, body?: unknown, id = ID) {
  return {
    locals: { user, auth: async () => (user ? { user } : null) },
    params: { id },
    request: new Request('http://localhost/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  } as never
}

interface Offered {
  key: string
  kind: string
  startAt: string
  allDay: boolean
  location: string | null
  context: string
  added: boolean
}
const offer = async (user: User = admin): Promise<Offered[]> =>
  (await (await GET(event(user))).json()).data.candidates
const stored = () => h.events as Event[]
const choose = (list: Offered[]) => ({
  events: list.map((c) => ({ key: c.key, title: `Titel ${c.kind}`, location: c.location })),
})
const confirm = async (body: unknown, user: User = admin) => (await POST(event(user, body))).json()

const BODY =
  '<p>Nächstes Treffen: 16.06.2026 18:00 Raum 2</p><p>Abgabe bis 20.06.2026.</p>'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-06-10T10:00:00Z'))
  _resetRuntimeRegistryForTests()
  h.protocols.clear()
  h.protocols.set(ID, {
    id: ID, committee_id: UNIT, title: 'Sitzung', meeting_date: '2026-06-09', status: 'submitted',
    nextcloud_draft_path: null, body_html: BODY, approval_poll_id: null,
    created_by: 'u-author', submitted_by: 'u-author', submitted_at: '2026-06-09T20:00:00Z',
  })
  h.actionItems = [{ id: 'i1', text: 'Kasse prüfen', due_date: '2026-06-18', completed: false }]
  h.voters = new Set(['u-voter'])
  h.events.length = 0
  h.calls.length = 0
  h.creates = 0
  h.backendBroken = false
  h.failCreate = null
  h.failFind = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// As the protocol page does it: the preview first, then the publish with its hash.
const published = async () => {
  const { hash } = await (await preview(event(admin))).json()
  expect((await publish(event(admin, { previewHash: hash }))).status).toBe(200)
}

describe('publish to calendar, the whole path', () => {
  it('publishing writes nothing; the offered dates are written only on confirmation', async () => {
    await published()
    expect(h.calls).toEqual([])

    const offered = await offer()
    expect(offered.map((c) => [c.kind, c.startAt, c.allDay, c.location, c.added])).toEqual([
      ['meeting', '2026-06-16T16:00:00.000Z', false, 'Raum 2', false],
      ['deadline', '2026-06-18T00:00:00.000Z', true, null, false],
      ['date', '2026-06-20T00:00:00.000Z', true, null, false],
    ])
    expect(stored()).toEqual([])

    const answer = await confirm(choose(offered))
    expect(answer.data).toEqual({ created: 3, skipped: 0 })
    expect(stored().map((e) => [e.title, e.externalId, e.source, e.committeeIds, e.eventTypeId, e.createdBy])).toEqual([
      ['Titel meeting', `${ID}:${offered[0]!.key}`, 'minutes', [UNIT], 'type-treffen', 'u-admin'],
      ['Titel deadline', `${ID}:ai1`, 'minutes', [UNIT], 'type-frist', 'u-admin'],
      ['Titel date', `${ID}:${offered[2]!.key}`, 'minutes', [UNIT], 'type-treffen', 'u-admin'],
    ])
    expect(stored().map((e) => [(e.startAt as Date).toISOString(), (e.endAt as Date).toISOString(), e.allDay])).toEqual([
      ['2026-06-16T16:00:00.000Z', '2026-06-16T17:00:00.000Z', false],
      ['2026-06-18T00:00:00.000Z', '2026-06-18T00:00:00.000Z', true],
      ['2026-06-20T00:00:00.000Z', '2026-06-20T00:00:00.000Z', true],
    ])
    expect(stored().every((e) => e.description === null && e.isPublic === undefined)).toBe(true)
    expect((await offer()).map((c) => c.added)).toEqual([true, true, true])
  })

  // Only the election automation enters a date with the source 'helios'.
  it('takes no source from the body', async () => {
    await published()
    const chosen = choose(await offer()) as { events: object[] }
    await confirm({ source: 'helios', events: chosen.events.map((e) => ({ ...e, source: 'helios' })) })
    expect(stored().length).toBeGreaterThan(0)
    expect(stored().filter((e) => e.source !== 'minutes')).toEqual([])
  })

  it('publishing succeeds while the calendar is down', async () => {
    h.backendBroken = true
    await published()
    expect((h.protocols.get(ID) as Protocol).status).toBe('published')
  })

  it('writes the end the minutes name, and says which rows need a look', async () => {
    ;(h.protocols.get(ID) as Protocol).body_html =
      '<p>Nächstes Treffen: 16.06.2026 18-20 Uhr, Raum 2</p><p>Abgabe bis 20.06.2026, Beginn: 9 Uhr.</p>'
    h.actionItems = []
    await published()
    const offered = (await offer()) as Array<Offered & { endAt: string | null; doubt: string | null }>
    expect(offered.map((c) => [c.startAt, c.endAt, c.location, c.doubt])).toEqual([
      ['2026-06-16T16:00:00.000Z', '2026-06-16T18:00:00.000Z', 'Raum 2', null],
      ['2026-06-20T00:00:00.000Z', null, null, 'time'],
    ])

    await confirm(choose(offered.slice(0, 1)))
    expect(stored().map((e) => [(e.startAt as Date).toISOString(), (e.endAt as Date).toISOString(), e.location])).toEqual([
      ['2026-06-16T16:00:00.000Z', '2026-06-16T18:00:00.000Z', 'Raum 2'],
    ])
  })

  it('says when there are more dates than it offers', async () => {
    await published()
    const more = async () => (await (await GET(event(admin))).json()).data.more
    expect(await more()).toBe(false)
    h.actionItems = Array.from({ length: 60 }, (_, i) => ({
      id: `i${i}`, text: 'x', due_date: new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10), completed: false,
    }))
    expect(await more()).toBe(true)
    expect(await offer()).toHaveLength(50)
  })

  it('confirming twice creates nothing twice and changes nothing', async () => {
    await published()
    const body = choose(await offer())
    await confirm(body)
    stored()[0]!.title = 'Von Hand geändert'
    const again = await confirm(body)
    expect(again.data).toEqual({ created: 0, skipped: 3 })
    expect(stored()).toHaveLength(3)
    expect(stored()[0]!.title).toBe('Von Hand geändert')
    expect(h.calls).not.toContain('delete')
  })

  it('a date left unchecked can be added later', async () => {
    await published()
    const offered = await offer()
    await confirm(choose(offered.slice(0, 1)))
    expect((await offer()).map((c) => c.added)).toEqual([true, false, false])
    await confirm(choose(offered.slice(1)))
    expect(stored()).toHaveLength(3)
  })

  it('stores the location the person left, and none when it was cleared', async () => {
    await published()
    const [meeting, deadline, date] = await offer()
    await confirm({
      events: [
        { key: meeting!.key, title: 'a', location: '   ' },
        { key: deadline!.key, title: 'b', location: ' Raum 9 ' },
        { key: date!.key, title: 'c' },
      ],
    })
    expect(stored().map((e) => e.location)).toEqual([null, 'Raum 9', null])
  })

  it('a create that fails leaves a retry to finish the chosen set', async () => {
    await published()
    const body = choose(await offer())
    h.failCreate = (n) => (n === 2 ? 'before' : null)
    await expect(POST(event(admin, body))).rejects.toMatchObject({ status: 503 })
    expect(stored()).toHaveLength(1)

    const retry = await confirm(body)
    expect(retry.data).toEqual({ created: 2, skipped: 1 })
    expect(new Set(stored().map((e) => e.externalId)).size).toBe(3)
    expect(stored()).toHaveLength(3)
  })

  it('a create that is stored but reports a timeout is not created again', async () => {
    await published()
    const body = choose(await offer())
    h.failCreate = (n) => (n === 2 ? 'after' : null)
    await expect(POST(event(admin, body))).rejects.toMatchObject({ status: 503 })
    expect(stored()).toHaveLength(2)

    await confirm(body)
    expect(stored()).toHaveLength(3)
    expect(new Set(stored().map((e) => e.externalId)).size).toBe(3)
  })

  it('two confirmations at the same moment create each date once', async () => {
    await published()
    const body = choose(await offer())
    const results = await Promise.allSettled([POST(event(admin, body)), POST(event(voter, body))])
    expect(results.map((r) => r.status).toSorted()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
    expect(stored()).toHaveLength(3)
    // The claim is released: a later request is served again.
    expect((await confirm(body)).data).toEqual({ created: 0, skipped: 3 })
  })

  it('answers 503 when the calendar cannot be read', async () => {
    await published()
    h.failFind = true
    await expect(GET(event(admin))).rejects.toMatchObject({ status: 503 })
  })
})

describe('publish to calendar, who and when', () => {
  it('a voting member of the body may read the offer and confirm it', async () => {
    await published()
    const offered = await offer(voter)
    await confirm(choose(offered), voter)
    expect(stored().map((e) => e.createdBy)).toEqual(['u-voter', 'u-voter', 'u-voter'])
  })

  it('a member without a vote gets the same refusal for a known and an unknown protocol', async () => {
    await published()
    const unknown = '123e4567-e89b-12d3-a456-4266141740ff'
    const refusal = async (id: string) => {
      try {
        await GET(event(helper, undefined, id))
        return null
      } catch (e) {
        const { status, body } = e as { status: number; body: unknown }
        return { status, body }
      }
    }
    const known = await refusal(ID)
    expect(known?.status).toBe(403)
    expect(await refusal(unknown)).toEqual(known)
    await expect(POST(event(helper, { events: [{ key: 'ai1', title: 'x' }] }))).rejects.toMatchObject({ status: 403 })
    expect(stored()).toEqual([])
    await expect(GET(event(admin, undefined, unknown))).rejects.toMatchObject({ status: 404 })
  })

  it('refuses without a session and for a malformed id', async () => {
    await expect(GET(event(null))).rejects.toMatchObject({ status: 401 })
    await expect(GET(event(admin, undefined, 'protokolle'))).rejects.toMatchObject({ status: 400 })
  })

  it('offers nothing before the minutes are published', async () => {
    await expect(GET(event(admin))).rejects.toMatchObject({ status: 409 })
    await expect(POST(event(admin, { events: [{ key: 'ai1', title: 'x' }] }))).rejects.toMatchObject({ status: 409 })
    expect(h.calls).toEqual([])
  })

  it('writes nothing for a date the protocol does not offer, or for a malformed request', async () => {
    await published()
    const [meeting] = await offer()
    const good = { key: meeting!.key, title: 'x' }
    for (const body of [
      { events: [good, { key: 't0', title: 'y' }] },
      { events: [good, good] },
      { events: [{ key: meeting!.key, title: '   ' }] },
      { events: [] },
      {},
    ]) {
      await expect(POST(event(admin, body))).rejects.toMatchObject({ status: 400 })
    }
    expect(stored()).toEqual([])
  })
})
