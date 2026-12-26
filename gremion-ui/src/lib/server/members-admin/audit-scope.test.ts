// @vitest-environment node
// The read of the customer level's scope: a caller that has to answer in time gives its statements time limits,
// set inside the read's own transaction before anything is read.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const statements = vi.hoisted(() => [] as { query: string; values: unknown[] }[])
vi.mock('$lib/server/roster/kernel-read', () => ({
  kernelRead: async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      statements.push({ query: strings.join('?').replace(/\s+/g, ' ').trim(), values })
      return []
    }),
}))

const { customerScopeId } = await import('./audit')
const { NIL_UUID } = await import('$lib/server/roster/cutover')

beforeEach(() => {
  statements.length = 0
})

describe('customerScopeId', () => {
  it('sets the given limits for its transaction before it reads', async () => {
    expect(await customerScopeId({ lock: '500ms', statement: '1000ms' })).toBe(NIL_UUID)

    expect(statements).toHaveLength(2)
    expect(statements[0]).toEqual({
      query: "SELECT set_config('lock_timeout', ?, true), set_config('statement_timeout', ?, true)",
      values: ['500ms', '1000ms'],
    })
    expect(statements[1]!.query).toContain('FROM idt.body')
  })

  it('only reads for a caller that gives none', async () => {
    await customerScopeId()

    expect(statements).toHaveLength(1)
    expect(statements[0]!.query).toContain('FROM idt.body')
  })
})
