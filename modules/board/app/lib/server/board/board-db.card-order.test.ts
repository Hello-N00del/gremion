// @vitest-environment node
//
// Where a new card lands: at the END of its stack. The column used to default to 0, so a card made
// with the "Karte" button took the first place (and tied with the cards already at 0). Both write
// paths - this in-process repository and the leaf's store (modules/board/src/store) - now take the
// next free place of the stack. The leaf's side runs against a real Postgres in
// modules/board/test/api.integration.test.ts; here the in-process side is held to the same rule by
// the statement it sends, since this suite has no database.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Call = { text: string; values: unknown[] }
const h = vi.hoisted(() => ({ calls: [] as { text: string; values: unknown[] }[] }))

// A tagged-template stand-in for the driver: records every statement (a nested fragment included)
// and answers an awaitable that holds one row, whatever the statement.
vi.mock('../db', () => ({
  getDb: () => {
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const call: Call = { text: strings.join('?'), values }
      h.calls.push(call)
      return Object.assign(Promise.resolve([{ id: 'c1', stack_id: 's1', sort_order: 0 }]), call)
    }
    return sql
  },
}))

import { boardDb } from './board-db'

const insertOf = (): Call => {
  const call = h.calls.find((c) => /INSERT INTO card/.test(c.text))
  if (!call) throw new Error('no INSERT INTO card was sent')
  return call
}
const nextFreePlace = (c: Call): Call | undefined =>
  c.values.find((v): v is Call => typeof v === 'object' && v !== null && 'text' in v && /MAX\(sort_order\)/.test((v as Call).text))

beforeEach(() => {
  h.calls.length = 0
})

describe('createCard without an order', () => {
  it('asks the stack for its next free place instead of writing 0', async () => {
    await boardDb.createCard({ stackId: 's1', title: 'Neu' })
    const insert = insertOf()
    expect(insert.values).not.toContain(0)
    const place = nextFreePlace(insert)
    expect(place).toBeDefined()
    expect(place!.text).toMatch(/FROM card WHERE stack_id = \?/)
    expect(place!.values).toEqual(['s1'])
  })

  it('keeps an order the caller names', async () => {
    await boardDb.createCard({ stackId: 's1', title: 'Vorn', order: 0 })
    const insert = insertOf()
    expect(insert.values).toContain(0)
    expect(nextFreePlace(insert)).toBeUndefined()
  })
})

describe('promoteActionItem', () => {
  it('also puts the promoted card after the cards in the first stack', async () => {
    await boardDb.promoteActionItem('b1', { id: 'a1', text: 'x', assigneeKeycloakId: null, dueDate: null }, 'u1')
    const insert = insertOf()
    expect(insert.text).toMatch(/sort_order/)
    expect(insert.text).toMatch(/MAX\(sort_order\)/)
  })
})
