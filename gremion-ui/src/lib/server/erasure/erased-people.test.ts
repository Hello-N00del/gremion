import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { erasedSubjects } from './erased-people'
import { subjectRef } from './orchestrator'

const TENANT = 'tid-a'

/** A database that holds these report references and notes what it was asked. */
function reports(stored: () => string[]) {
  const asked: { text: string; values: unknown[] }[] = []
  const sql = (first: unknown, ...values: unknown[]) => {
    // sql(list) is the helper of an IN list; a template call carries the raw strings.
    if (!Array.isArray(first) || !('raw' in first)) return { list: first as string[] }
    asked.push({ text: first.join('?'), values })
    const list = (values[1] as { list: string[] }).list
    return Promise.resolve(stored().filter((ref) => list.includes(ref)).map((subject_ref) => ({ subject_ref })))
  }
  return { db: sql as never, asked }
}

describe('erasedSubjects', () => {
  beforeEach(() => vi.stubEnv('AUTH_SECRET', 'test-secret'))
  afterEach(() => vi.unstubAllEnvs())

  it('answers the ids that have an erasure report of this customer', async () => {
    const { db } = reports(() => [subjectRef(TENANT, 'kc-erased'), subjectRef('tid-b', 'kc-other')])

    expect(await erasedSubjects(db, TENANT, ['kc-erased', 'kc-stays', 'kc-other'])).toEqual(new Set(['kc-erased']))
  })

  it('asks the reports of this customer by keyed reference, never by id', async () => {
    const { db, asked } = reports(() => [])

    await erasedSubjects(db, TENANT, ['kc-erased'])

    expect(asked).toHaveLength(1)
    expect(asked[0]!.text).toContain('FROM erasure_report')
    expect(asked[0]!.values[0]).toBe(TENANT)
    expect(asked[0]!.values[1]).toEqual({ list: [subjectRef(TENANT, 'kc-erased')] })
    expect(JSON.stringify(asked)).not.toContain('kc-erased')
  })

  it('asks nothing for no ids', async () => {
    const { db, asked } = reports(() => [])

    expect(await erasedSubjects(db, TENANT, [])).toEqual(new Set())
    expect(asked).toHaveLength(0)
  })
})
