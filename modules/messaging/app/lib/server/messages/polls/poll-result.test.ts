// The result a member gets: the counts, whether the room's archive makes a hidden poll visible, and the
// names of voters where the poll shows them. The name resolver runs for real; the identity data, the chat
// admin client, the tenant and the archive marker are replaced.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PollData, PollInfo } from './poll-events'

const h = vi.hoisted(() => ({
  listUsers: vi.fn(),
  isAccountActive: vi.fn(),
  getRoomArchiveMarker: vi.fn(),
}))

vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => 'tenant-a',
  getTenant: () => ({ id: 'tenant-a', slug: 'a' }),
}))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({ listUsers: h.listUsers }),
}))
vi.mock('../synapse-admin', () => ({
  getSynapseAdmin: () => ({ isAccountActive: h.isAccountActive }),
}))
vi.mock('../admin/room-admin', () => ({ getRoomArchiveMarker: h.getRoomArchiveMarker }))
vi.mock('../matrix-client', () => ({ getMatrixClient: vi.fn() }))
// none of these polls has an action
vi.mock('../poll-actions/store', () => ({ stateOf: async () => null, wake: vi.fn() }))
vi.mock('$lib/server/db', () => ({ getDb: vi.fn() }))
vi.mock('$lib/server/erasure/erased-people', () => ({ erasedSubjects: async () => new Set() }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn() }))

const { buildPollResult } = await import('./poll-result')
const { __resetSenderNamesForTests } = await import('../sender-names')

const ROOM = '!room1:matrix.test'
const id = (who: string) => `@${who}:matrix.test`
const PEOPLE: Record<string, { firstName: string; lastName: string }> = {
  zoe: { firstName: 'Zoe', lastName: 'Adler' },
  arne: { firstName: 'Ärne', lastName: 'Berg' },
  bert: { firstName: 'Bert', lastName: 'Cramer' },
  erik: { firstName: 'Erik', lastName: 'Ebert' },
  twin1: { firstName: 'Toni', lastName: 'Same' },
  twin2: { firstName: 'Toni', lastName: 'Same' },
}

const POLL: PollInfo = {
  question: 'Which day?',
  answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }],
  maxSelections: 1,
  hidden: false,
  showVoters: true,
}

/** A poll with one vote of each given person, all for the first answer, in the order given. */
function data(voters: string[], poll: Partial<PollInfo> = {}, endedAt: number | null = null): PollData {
  return {
    poll: { ...POLL, ...poll },
    sender: id('creator'),
    endedAt,
    votes: voters.map((who, i) => ({ eventId: `$vote-${who}`, sender: id(who), ts: 10 + i, answers: ['1'] })),
  }
}

const withoutChoice = (voters: string[]) => data(voters, { showVoters: undefined as never })
const build = (d: PollData, viewer = 'zoe') => buildPollResult(d, id(viewer), ROOM, '$poll:matrix.test')
const first = async (d: PollData) => (await build(d)).answers[0]

const marker = { org_unit_id: 'u1', archived_at: '2026-09-01T00:00:00Z' }
const refused = new Error('Matrix GET rooms/x/state/y?format=event → 403: not in room')

beforeEach(() => {
  __resetSenderNamesForTests()
  h.listUsers.mockReset().mockImplementation(async ({ username }: { username: string }) =>
    PEOPLE[username] ? [{ id: username, username, ...PEOPLE[username] }] : [],
  )
  h.isAccountActive.mockReset().mockResolvedValue(true)
  h.getRoomArchiveMarker.mockReset().mockResolvedValue(null)
  vi.restoreAllMocks()
})

describe('buildPollResult: the archive of the room', () => {
  const hidden = (endedAt: number | null = null) => data(['zoe', 'bert'], { hidden: true }, endedAt)

  it('is asked for a hidden poll without an end, and a marker shows its counts', async () => {
    h.getRoomArchiveMarker.mockResolvedValue(marker)

    const result = await build(hidden())

    expect(h.getRoomArchiveMarker).toHaveBeenCalledWith(ROOM)
    expect(result).toMatchObject({ hidden: false, ended: false, voters: 2 })
    expect(result.answers[0]).toEqual({ id: '1', votes: 2, names: ['Bert Cramer', 'Zoe Adler'], unnamed: 0 })
  })

  it.each([
    ['an open poll that was never hidden', data(['zoe'])],
    ['an ended hidden poll', hidden(99)],
    ['an ended poll', data(['zoe'], {}, 99)],
  ])('is not asked for %s', async (_name, d) => {
    await build(d)

    expect(h.getRoomArchiveMarker).not.toHaveBeenCalled()
  })

  it('keeps the counts hidden without a marker', async () => {
    const result = await build(hidden())

    expect(result).toMatchObject({ hidden: true, voters: 2 })
    expect(result.answers).toStrictEqual([{ id: '1', votes: null }, { id: '2', votes: null }])
  })

  it('keeps them hidden when the read is refused, without a log line', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.getRoomArchiveMarker.mockRejectedValue(refused)

    expect((await build(hidden())).hidden).toBe(true)
    expect([error.mock.calls, warn.mock.calls]).toEqual([[], []])
  })

  it('keeps them hidden when the read fails, with a log line without ids of people', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.getRoomArchiveMarker.mockRejectedValue(new Error('Matrix GET rooms/x/state/y → 500: boom'))

    expect((await build(hidden())).hidden).toBe(true)
    expect(error).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/zoe|bert|creator/)
  })
})

describe('buildPollResult: the names of voters', () => {
  it('sorts them by name in German order, not in the order of the votes', async () => {
    expect((await first(data(['zoe', 'bert', 'arne'])))?.names).toEqual(['Ärne Berg', 'Bert Cramer', 'Zoe Adler'])
  })

  it('counts an unknown account without a name, and holds neither its id nor a name made from it', async () => {
    const result = await build(data(['zoe', 'max.mustermann']))

    expect(result.answers[0]).toEqual({ id: '1', votes: 2, names: ['Zoe Adler'], unnamed: 1 })
    expect(JSON.stringify(result)).not.toMatch(/mustermann|Mustermann|matrix\.test/)
  })

  it('adds names and unnamed to an answer nobody chose as well', async () => {
    expect((await build(data(['zoe']))).answers[1]).toEqual({ id: '2', votes: 0, names: [], unnamed: 0 })
  })

  it('lists two people with one name as two entries', async () => {
    expect(await first(data(['twin1', 'twin2']))).toEqual({ id: '1', votes: 2, names: ['Toni Same', 'Toni Same'], unnamed: 0 })
  })

  it('counts everybody without a name when the lookup is down', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.listUsers.mockRejectedValue(new Error('identity data down'))

    expect(await first(data(['zoe', 'bert']))).toEqual({ id: '1', votes: 2, names: [], unnamed: 2 })
  })

  it('does not name a person with first and last name whose chat account is deactivated', async () => {
    h.isAccountActive.mockImplementation(async (userId: string) => userId !== id('erik'))

    const result = await build(data(['erik', 'zoe']))

    expect(result.answers[0]).toEqual({ id: '1', votes: 2, names: ['Zoe Adler'], unnamed: 1 })
    expect(result.voters).toBe(2)
    expect(JSON.stringify(result)).not.toMatch(/Erik|Ebert/)
  })

  it('does not name a person whose account cannot be read, beside an active one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.isAccountActive.mockImplementation(async (userId: string) => {
      if (userId === id('erik')) throw new Error('chat server down')
      return true
    })

    const result = await build(data(['erik', 'zoe']))

    expect(result.answers[0]).toEqual({ id: '1', votes: 2, names: ['Zoe Adler'], unnamed: 1 })
    expect(JSON.stringify(result)).not.toMatch(/Erik|Ebert/)
  })

  it('names nobody for 30 seconds after a failed account read, without reading again, and names them then', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.isAccountActive.mockRejectedValueOnce(new Error('chat server down'))

    expect(await first(data(['zoe']))).toEqual({ id: '1', votes: 1, names: [], unnamed: 1 })

    vi.advanceTimersByTime(29_999)
    expect(await first(data(['zoe']))).toEqual({ id: '1', votes: 1, names: [], unnamed: 1 })
    expect(h.isAccountActive).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)
    expect(await first(data(['zoe']))).toEqual({ id: '1', votes: 1, names: ['Zoe Adler'], unnamed: 0 })
    expect(h.isAccountActive).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it.each([
    ['a poll without the choice', withoutChoice(['zoe', 'bert'])],
    ['a hidden result', data(['zoe', 'bert'], { hidden: true })],
  ])('looks nobody up for %s', async (_name, d) => {
    const result = await build(d)

    expect(h.listUsers).not.toHaveBeenCalled()
    expect(h.isAccountActive).not.toHaveBeenCalled()
    for (const answer of result.answers) {
      expect(answer).not.toHaveProperty('names')
      expect(answer).not.toHaveProperty('unnamed')
    }
  })
})

describe('buildPollResult: a poll with an end date', () => {
  const DUE = 2_000_000_000_000
  const dated = (endedAt: number | null = null, endsAt: number | undefined = DUE) => data(['zoe'], { endsAt }, endedAt)

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(DUE - 90_000)
  })

  it('says how long it runs by the clock of the server while it is open', async () => {
    const result = await build(dated())

    expect(result.endsIn).toBe(90_000)
    expect(result).not.toHaveProperty('endedAt')
  })

  it('never says a time below zero', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(DUE + 5)

    expect((await build(dated())).endsIn).toBe(0)
  })

  it('says when it ended, also when that was before the date', async () => {
    const result = await build(dated(DUE - 200_000))

    expect(result.endedAt).toBe(DUE - 200_000)
    expect(result).not.toHaveProperty('endsIn')
  })

  it.each([['open', null], ['ended', 5]])('says neither for an %s poll without a date', async (_name, endedAt) => {
    const result = await build(data(['zoe'], {}, endedAt))

    expect(result).not.toHaveProperty('endsIn')
    expect(result).not.toHaveProperty('endedAt')
  })
})
