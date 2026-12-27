import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'

// A card request that takes over a second leaves ONE line with the time of each stage (gate, deckFor,
// write), so a slow card write can be explained from the log. The line carries board and card ids
// only: no person id, no card content.
vi.stubEnv('BOARD_BACKEND', 'inprocess')
afterAll(() => vi.unstubAllEnvs())

// Each test says how long the next call of a stage takes (fake clock; 0 = instant).
const clock = vi.hoisted(() => ({ delay: { getBoard: 0, deckFor: 0, write: 0 } }))
const takes = async (stage: 'getBoard' | 'deckFor' | 'write') => {
  if (clock.delay[stage] > 0) vi.advanceTimersByTime(clock.delay[stage])
}

vi.mock('$lib/server/board/scope', () => ({ resolveBoardOrgUnitScope: vi.fn(async () => ['ou-1']) }))
vi.mock('$lib/server/board/board-db', () => ({
  boardDb: {
    getBoard: vi.fn(async () => {
      await takes('getBoard')
      return { id: 'b1', org_unit_id: 'ou-1', name: 'StuRa', archived: false }
    }),
    deckFor: vi.fn(async () => {
      await takes('deckFor')
      return {
        board: { id: 'b1', org_unit_id: 'ou-1', name: 'StuRa', archived: false },
        stacks: [{ id: 's1', board_id: 'b1', name: 'To Do', sort_order: 0 }],
        cards: [{ id: 'c1', stack_id: 's1' }],
      }
    }),
    createCard: vi.fn(async (d: object) => {
      await takes('write')
      return { id: 'c9', ...d }
    }),
    moveCard: vi.fn(async (id: string, to: { stackId: string; order: number }) => {
      await takes('write')
      return { id, stack_id: to.stackId, sort_order: to.order }
    }),
    updateCard: vi.fn(async (id: string) => {
      await takes('write')
      return { id }
    }),
    deleteCard: vi.fn(async () => {
      await takes('write')
      return true
    }),
  },
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ isMemberOf: vi.fn(async () => true) }))

import { POST, PATCH, DELETE } from './[id]/cards/+server'

const signedIn = { id: 'person-id-private', roles: ['member'], signInAt: Math.floor(Date.now() / 1000) }
const member = { user: signedIn, auth: async () => ({ user: signedIn }) } as never
let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  clock.delay = { getBoard: 0, deckFor: 0, write: 0 }
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  warn.mockRestore()
})

const text = (arg: unknown): string => (typeof arg === 'string' ? arg : JSON.stringify(arg))
const lines = (): string[] => (warn.mock.calls as unknown[][]).map((c) => c.map(text).join(' '))

describe('card requests: slow-request log line', () => {
  it('a slow move logs one line with the stage durations, board and method', async () => {
    clock.delay = { getBoard: 200, deckFor: 300, write: 900 }
    const req = new Request('http://x', { method: 'PATCH', body: JSON.stringify({ cardId: 'c1', stackId: 's1', order: 0 }) })
    const res = await PATCH({ params: { id: 'b1' }, request: req, locals: member, url: new URL('http://x') } as never)
    expect(res.status).toBe(200)
    const out = lines().filter((l) => /slow/i.test(l))
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/method=PATCH/)
    expect(out[0]).toMatch(/board=b1/)
    expect(out[0]).toMatch(/gate=200ms/)
    expect(out[0]).toMatch(/deckFor=300ms/)
    expect(out[0]).toMatch(/write=900ms/)
    expect(out[0]).toMatch(/total=1400ms/)
  })

  it('a slow delete logs one line with the write time', async () => {
    clock.delay = { getBoard: 0, deckFor: 0, write: 1500 }
    const url = new URL('http://x/api/board/b1/cards?cardId=c1')
    const res = await DELETE({ params: { id: 'b1' }, request: new Request(url), locals: member, url } as never)
    expect(res.status).toBe(200)
    const out = lines().filter((l) => /slow/i.test(l))
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/method=DELETE/)
    expect(out[0]).toMatch(/write=1500ms/)
  })

  it('a slow create names no person and no card content', async () => {
    clock.delay = { getBoard: 0, deckFor: 1200, write: 0 }
    const req = new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({ stackId: 's1', title: 'Geheimer Kartentitel', description: 'Geheime Beschreibung' }),
    })
    const res = await POST({ params: { id: 'b1' }, request: req, locals: member, url: new URL('http://x') } as never)
    expect(res.status).toBe(201)
    const joined = lines().join('\n')
    expect(joined).toMatch(/slow/i)
    expect(joined).not.toContain('Geheimer Kartentitel')
    expect(joined).not.toContain('Geheime Beschreibung')
    expect(joined).not.toContain('person-id-private')
  })

  it('a path id that is not an id never reaches the line as written: one line, no injected text', async () => {
    clock.delay = { getBoard: 1500, deckFor: 0, write: 0 }
    const hostile = 'b1\nforged line=1 %0a<script>'
    const req = new Request('http://x', { method: 'PATCH', body: JSON.stringify({ cardId: 'c1', stackId: 's1', order: 0 }) })
    await PATCH({ params: { id: hostile }, request: req, locals: member, url: new URL('http://x') } as never)
    const out = lines()
    expect(out).toHaveLength(1)
    expect(out[0]).not.toContain('forged')
    expect(out[0]).not.toContain('\n')
    expect(out[0]).toMatch(/board=invalid/)
  })

  it('a request under a second logs nothing', async () => {
    clock.delay = { getBoard: 100, deckFor: 100, write: 300 }
    const req = new Request('http://x', { method: 'PATCH', body: JSON.stringify({ cardId: 'c1', stackId: 's1', order: 0 }) })
    await PATCH({ params: { id: 'b1' }, request: req, locals: member, url: new URL('http://x') } as never)
    expect(warn).not.toHaveBeenCalled()
  })

  it('a slow request that is refused is logged too, with the stages it got through', async () => {
    clock.delay = { getBoard: 1500, deckFor: 0, write: 0 }
    const req = new Request('http://x', { method: 'PATCH', body: JSON.stringify({ cardId: 'missing', stackId: 's1', order: 0 }) })
    await expect(
      PATCH({ params: { id: 'b1' }, request: req, locals: member, url: new URL('http://x') } as never),
    ).rejects.toMatchObject({ status: 404 })
    const out = lines().filter((l) => /slow/i.test(l))
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/gate=1500ms/)
  })
})
