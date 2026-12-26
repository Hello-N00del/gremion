// The kernel step of an erasure over a fake database.
//
// The kernel model can be in the database before the app role is granted access to it. A statement on it then fails
// and takes its whole transaction with it, so the erasure asks the catalogue first: with the roster in the app tables
// it leaves the model alone and says so in the report; with the roster in the kernel model the request stops at the
// question asked before anything is done. And the invitations made from inside the app lose the person.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ source: 'app' as 'app' | 'kernel' }))

vi.mock('$lib/server/rollout', () => ({ getRolloutFresh: async () => h.source }))
vi.mock('$lib/server/roster/cutover-lock', () => ({
  withRosterWriteLock: async (_tx: unknown, fn: (source: string) => unknown) => fn(h.source),
  setRosterWriter: async () => {},
  assertNoCutoverRunning: async () => {},
}))

import type { Sql } from '@gremion/db'
import type { PgTransaction } from '$lib/server/db/tx'
import { createKernelErasureHook } from './kernel-hook'
import { kernelPersonOf, refuseErasure } from './kernel-person'
import { tenantHoldsSubjectData } from './service'

// the subject lookup derives the pseudonym of the erasure reports
process.env.AUTH_SECRET ??= 'unit-test-auth-secret'

const CUSTOMER = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
const SUBJECT = '0b5f0e9c-3a56-4f3a-9a7a-1d8f0a2b7caa'
const PERSON = '0190a000-0000-7000-8000-00000000000a'

/** A database that holds the kernel model. `closed`: the app role has no grant on it, so a statement on it fails as Postgres does. */
function database(opts: { closed: boolean; lastAdmin?: boolean; invites?: boolean; polls?: boolean; waiting?: boolean }) {
  const onModel: string[] = []
  const statements: string[] = []
  const answer = (text: string, values: unknown[]): unknown[] | Error => {
    statements.push(text)
    if (text.includes('has_table_privilege')) return opts.closed ? [{ closed: 1 }] : []
    if (text.includes('pg_catalog.pg_class')) return values[0] === 'idt' || (opts.invites === true && values[1] === 'member_invite') || (opts.polls === true && values[1] === 'poll_action') ? [{ found: 1 }] : []
    if (/\b(FROM|UPDATE|INTO|JOIN)\s+idt\./.test(text)) {
      onModel.push(text)
      if (opts.closed) return Object.assign(new Error('permission denied for schema idt'), { code: '42501' })
      if (text.includes('AS last')) return [{ last: opts.lastAdmin === true }]
      if (text.includes('idp_subject =')) return [{ person_id: PERSON }]
      return []
    }
    // the two questions of the subject lookup: the roster tables, and the polls
    if (text.includes('AS found')) return [{ found: opts.waiting === true && text.includes('FROM poll_action') }]
    return text.includes('count(*)::int AS n') ? [{ n: 0 }] : []
  }
  const tx = ((first: unknown, ...values: unknown[]) => {
    // called with a name or a list (an identifier or an IN list), not as a template
    if (!Array.isArray(first) || !('raw' in first)) return first
    const out = answer((first as unknown as string[]).join('?'), values)
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(Object.assign(out, { count: 0 }))
  }) as unknown as PgTransaction
  Object.assign(tx, { savepoint: async (fn: (sp: PgTransaction) => unknown) => fn(tx) })
  const db = { begin: async (fn: (t: PgTransaction) => unknown) => fn(tx) } as unknown as Sql
  return { db, tx, onModel, statements }
}

const erase = (db: Sql) =>
  createKernelErasureHook({ republish: async () => ({ published: 0, unreachable: [], failed: [] }) }).erase({
    db,
    tenantId: CUSTOMER,
    subjectId: SUBJECT,
    subject: { id: SUBJECT, username: 'sample', email: 'sample@example.org' },
  })

beforeEach(() => {
  h.source = 'app'
})

describe('a kernel model the app role has no access to yet, roster in the app tables', () => {
  it('finds no person and runs no statement on the model', async () => {
    const { tx, onModel } = database({ closed: true })
    expect(await kernelPersonOf(tx, CUSTOMER, SUBJECT)).toBeNull()
    expect(onModel).toEqual([])
  })

  it('erases the legacy rows, leaves the model alone and names it as what stays', async () => {
    const { db, onModel } = database({ closed: true })
    const result = await erase(db)
    expect(onModel).toEqual([])
    expect(result).toMatchObject({ status: 'erased', counts: { idt_person_erased: 0 } })
    expect((result as unknown as { residuals: unknown[] }).residuals).toEqual([
      { table: 'idt.person', column: 'idp_subject', rows: null, reason: expect.stringContaining('run the erasure again') },
    ])
  })

  it('an open model is read and reports no such residual', async () => {
    const { db, onModel } = database({ closed: false })
    const result = await erase(db)
    expect(onModel.length).toBeGreaterThan(0)
    expect(result).toMatchObject({ status: 'erased', counts: { idt_person_erased: 1 }, residuals: [] })
  })
})

describe('the invitations made from inside the app', () => {
  it('the own ones are deleted; the ones the person made lose the inviter and the free text of the basis in one statement', async () => {
    const { db, statements } = database({ closed: false, invites: true })
    await erase(db)
    expect(statements.filter((s) => s.includes('DELETE FROM member_invite WHERE kc_user_id'))).toHaveLength(1)
    const made = statements.filter((s) => s.includes('UPDATE member_invite'))
    expect(made).toHaveLength(1)
    // afterwards the rows can no longer be found by the person
    expect(made[0]).toContain("SET invited_by = ?, basis = basis - 'note' WHERE invited_by::text = ?")
  })
})

describe('the chat polls that still wait to act', () => {
  const onPolls = (statements: string[]) => statements.filter((s) => s.includes('poll_action'))

  it('lose the creator and the text the creator typed, and keep their dates', async () => {
    const { db, statements } = database({ closed: false, polls: true })
    const result = await erase(db)
    expect(onPolls(statements)).toEqual([
      `UPDATE poll_action SET created_by = NULL, plan = plan || '{"title":"","place":""}'::jsonb WHERE created_by = ?`,
    ])
    expect(result).toMatchObject({ counts: { poll_action: 0 } })
  })

  it('are not touched in a database that has no such table yet', async () => {
    const { db, statements } = database({ closed: false })
    const result = await erase(db)
    expect(onPolls(statements)).toEqual([])
    expect(result).toMatchObject({ status: 'erased', counts: { poll_action: 0 } })
  })
})

describe('a person the realm no longer holds', () => {
  it('is still known to the customer while a chat poll of theirs waits to act', async () => {
    const { db } = database({ closed: true, polls: true, waiting: true })
    expect(await tenantHoldsSubjectData(db, CUSTOMER, SUBJECT)).toBe(true)
  })

  it('is not known without one, nor in a database that has no such table', async () => {
    expect(await tenantHoldsSubjectData(database({ closed: true, polls: true }).db, CUSTOMER, SUBJECT)).toBe(false)
    const { db, statements } = database({ closed: true, waiting: true })
    expect(await tenantHoldsSubjectData(db, CUSTOMER, SUBJECT)).toBe(false)
    expect(statements.filter((s) => s.includes('FROM poll_action'))).toEqual([])
  })
})

describe('the record of reminder mails', () => {
  it.each(['app', 'kernel'] as const)("loses the person's rows, roster in %s", async (source) => {
    h.source = source
    const { db, statements } = database({ closed: false })
    const result = await erase(db)
    expect(statements.filter((s) => s === 'DELETE FROM term_reminder_sent WHERE recipient_keycloak_id = ?')).toHaveLength(1)
    expect(result).toMatchObject({ status: 'erased', counts: { term_reminder_sent: 0 } })
  })
})

describe('the question asked before an erasure does anything, roster in the kernel model', () => {
  it('fails on a model the app role has no access to: nothing is started', async () => {
    h.source = 'kernel'
    const { db } = database({ closed: true })
    await expect(refuseErasure(db, CUSTOMER, SUBJECT)).rejects.toMatchObject({ code: '42501' })
  })

  it('refuses the only council admin with the code the route answers', async () => {
    h.source = 'kernel'
    const { db } = database({ closed: false, lastAdmin: true })
    await expect(refuseErasure(db, CUSTOMER, SUBJECT)).rejects.toMatchObject({ code: 'last_council_admin' })
  })
})
