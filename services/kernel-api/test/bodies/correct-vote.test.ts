// A correction of the dates that makes an ended voting membership run again, today or from a later day on, gives the vote: it names a
// basis and writes the roster_change row, like voting: true. Without a database: a stand-in answers the reads of correctMembership and
// records its writes; its current_date is TODAY. The same on a real database is in test/authz/roster.int.test.ts.
import { describe, expect, it } from 'vitest'
import { GrantError } from '../../src/authz/errors.ts'
import { peopleOps } from '../../src/bodies/people.ts'

const TODAY = '2030-06-15'
const YESTERDAY = '2030-06-14'
const TOMORROW = '2030-06-16'
const NEXT_YEAR = '2031-06-15'
const BASIS = { kind: 'decision' as const, note: 'n' }

interface Stored {
  voting: boolean
  valid_from: string
  valid_until: string | null
  dead: boolean
}
const ENDED: Stored = { voting: true, valid_from: '2030-01-01', valid_until: YESTERDAY, dead: false }

/** Corrects the stored row with `input`: the refusal or 'passes', the changed columns, the ledger rows and the answered changeId. */
const correct = async (stored: Stored, input: Record<string, unknown>) => {
  let updates = 0
  const ledger: unknown[][] = []
  const row = { ...stored, body_id: 'b', org_unit_id: 'u', person_id: 'subject', participation_kind: 'elected_member', wahlperiode_id: null, row_version: 1, over: stored.valid_until !== null && stored.valid_until < TODAY }
  const tx = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = strings.join('?').trim()
    if (q.startsWith('SELECT org_unit_id::text FROM idt.membership')) return [{ org_unit_id: row.org_unit_id }]
    if (q.startsWith('SELECT state FROM idt.org_unit')) return [{ state: 'active' }]
    if (q.startsWith('SELECT current_date')) return [{ d: TODAY }]
    if (q.includes('FROM idt.membership') && q.endsWith('FOR UPDATE')) return [row]
    if (q.startsWith('INSERT INTO idt.roster_change')) {
      ledger.push(values)
      return [{ change_id: 'change-1' }]
    }
    throw new Error(`unexpected query: ${q}`)
  }) as unknown as Record<string, unknown>
  tx.unsafe = async () => {
    updates++
    return [{ row_version: 2 }]
  }
  tx.json = (v: unknown) => v
  const core = { run: (_ctx: unknown, fn: (t: unknown) => unknown) => fn(tx), allow: async () => {}, emit: async () => {} }
  const ctx = { customerId: 'c', actor: { kind: 'person', id: 'admin' } }
  let changeId: string | null = null
  const outcome = await peopleOps(core as never).correctMembership(ctx as never, 'm', input).then(
    (r) => {
      changeId = r.changeId
      return 'passes'
    },
    (e: unknown) => (e instanceof GrantError ? e.code : `unexpected: ${(e as Error).message}`),
  )
  return { outcome, updates, ledger, changeId: changeId as string | null }
}

describe('correctMembership: dates that make an ended voting membership run again', () => {
  for (const [name, input] of [['a later end', { validUntil: NEXT_YEAR }], ['no end', { validUntil: null }], ['an end today', { validUntil: TODAY }], ['a window that starts tomorrow', { validFrom: TOMORROW, validUntil: NEXT_YEAR }]] as const) {
    it(`${name}: without a basis it is basis_required and nothing is written`, async () => {
      const r = await correct(ENDED, input)
      expect([r.outcome, r.updates, r.ledger.length]).toEqual(['basis_required', 0, 0])
    })
    it(`${name}: with a basis it writes the row and one ledger entry that gives the vote`, async () => {
      const r = await correct(ENDED, { ...input, basis: BASIS })
      expect([r.outcome, r.updates, r.ledger.length, r.changeId]).toEqual(['passes', 1, 1, 'change-1'])
      expect(r.ledger[0]).toEqual(expect.arrayContaining(['voting', 'm', 'decision', { voting: false, participation_kind: 'elected_member' }, { voting: true, participation_kind: 'elected_member' }]))
    })
  }
})

describe('correctMembership: dates that do not give the vote again ask for no basis', () => {
  const cases: [string, Stored, Record<string, unknown>][] = [
    ['an ended term corrected to another past end', ENDED, { validUntil: '2030-05-01' }],
    ['an ended term with another start', ENDED, { validFrom: '2030-02-01' }],
    ['a live term made longer', { ...ENDED, valid_until: TODAY }, { validUntil: NEXT_YEAR }],
    ['a membership ended at once, which the dates do not revive', { ...ENDED, dead: true }, { validUntil: NEXT_YEAR }],
    ['a membership without the vote made live again', { ...ENDED, voting: false }, { validUntil: NEXT_YEAR }],
    ['a term not yet started, brought to today', { ...ENDED, valid_from: NEXT_YEAR, valid_until: null }, { validFrom: TODAY }],
  ]
  for (const [name, stored, input] of cases) {
    it(`${name}: written without a basis, no ledger row`, async () => {
      const r = await correct(stored, input)
      expect([r.outcome, r.updates, r.ledger.length, r.changeId]).toEqual(['passes', 1, 0, null])
    })
  }
})
