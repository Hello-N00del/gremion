// The backfill mapping rules, one by one (user management, U7). Pure: no database, no clock (`today` is passed in).
import { describe, expect, it } from 'vitest'
import {
  bodyKindOf,
  clampName,
  derivedRoleOf,
  displayNameOf,
  fillModeOf,
  graceDaysOf,
  noEmailAddress,
  officeRoleKeyOf,
  participationKindOf,
  planHistoryTenure,
  planLiveTenure,
  planMembership,
  shiftSuccessions,
  unitKindOf,
  usableEmail,
  UNKNOWN_MEMBER,
  type LegacyAssignment,
  type LegacyHistory,
  type LegacyMember,
  type TenurePlan,
} from './mapping'

const TODAY = '2026-12-16'
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe('structure', () => {
  it('maps the root kind to a body kind and the committee kind to a unit kind (any other kind is committee-like)', () => {
    expect([bodyKindOf('council'), bodyKindOf('committee'), bodyKindOf('group'), bodyKindOf('whatever')]).toEqual(['stura', 'referat', 'initiative', 'referat'])
    expect([unitKindOf('council'), unitKindOf('committee'), unitKindOf('group'), unitKindOf('whatever')]).toEqual(['council', 'committee', 'group'].concat('committee'))
  })

  it('maps the election method: helios and poll are direct elections, manual is an appointment', () => {
    expect([fillModeOf('helios'), fillModeOf('poll'), fillModeOf('manual')]).toEqual(['direct_election', 'direct_election', 'appointment'])
  })

  it('keeps grace days inside 0..90 and says when it had to move them', () => {
    expect(graceDaysOf(14)).toEqual({ value: 14, clamped: false })
    expect(graceDaysOf(400)).toEqual({ value: 90, clamped: true })
    expect(graceDaysOf(-3)).toEqual({ value: 0, clamped: true })
  })

  it('names the office bundle role from the LEGACY seat id, which is stable and known before the seat is written', () => {
    expect(officeRoleKeyOf('4f9d2a1c-77b3-4e0a-9c1d-0123456789ab')).toBe('ofc_4f9d2a1c77b3')
    expect(officeRoleKeyOf('4F9D2A1C-77B3-4E0A-9C1D-0123456789AB')).toBe('ofc_4f9d2a1c77b3')
    expect(officeRoleKeyOf(ID(1))).toMatch(/^ofc_[0-9a-f]{12}$/)
  })

  it('clamps a name to 1..200 characters', () => {
    expect(clampName('   ')).toBe('-')
    expect(clampName('x'.repeat(300))).toHaveLength(200)
  })
})

describe('people', () => {
  it('builds the no-address form from the first 8 characters of the subject, and takes a usable address as it is', () => {
    expect(noEmailAddress('a1b2c3d4-e5f6-7890-abcd-ef0123456789')).toBe('noemail+a1b2c3d4@invalid.example')
    expect(usableEmail(' Ada@Example.org ')).toBe('Ada@Example.org')
    expect([usableEmail(null), usableEmail(''), usableEmail('no-at-sign'), usableEmail('a@b@c'), usableEmail('x y@example.org')]).toEqual([null, null, null, null, null])
  })

  it('takes the display name from the first and last name, then the username, then the code constant', () => {
    expect(displayNameOf({ firstName: 'Ada', lastName: 'Lovelace', username: 'ada' })).toBe('Ada Lovelace')
    expect(displayNameOf({ firstName: '', lastName: '', username: 'ada' })).toBe('ada')
    expect(displayNameOf({})).toBe(UNKNOWN_MEMBER)
  })
})

describe('memberships', () => {
  const m = (o: Partial<LegacyMember>): LegacyMember => ({ org_unit_id: ID(1), user_keycloak_id: 'u', membership_type: 'elected', voting: true, term_start: null, term_end: null, joined_on: '2026-01-10', ...o })

  it('maps the participation kind: elected, employee, unelected+voting is the legacy default row, unelected+non-voting is a helper', () => {
    expect(participationKindOf('elected', true)).toEqual({ kind: 'elected_member', remapped: false })
    expect(participationKindOf('employee', false)).toEqual({ kind: 'employee', remapped: false })
    expect(participationKindOf('unelected', true)).toEqual({ kind: 'initiative_member', remapped: true })
    expect(participationKindOf('unelected', false)).toEqual({ kind: 'non_voting_helper', remapped: true })
    expect([derivedRoleOf('initiative_member'), derivedRoleOf('elected_member'), derivedRoleOf('employee'), derivedRoleOf('non_voting_helper')]).toEqual(['member', 'member', 'member', 'helper'])
  })

  it('opens from the legacy term_start, else the join day; a future term_start is capped to today and kept as a note', () => {
    expect(planMembership(m({ term_start: '2026-03-01' }), TODAY)).toMatchObject({ validFrom: '2026-03-01', validUntil: null, keptTermDates: null })
    expect(planMembership(m({}), TODAY)).toMatchObject({ validFrom: '2026-01-10', keptTermDates: null })
    expect(planMembership(m({ term_start: '2027-02-01' }), TODAY)).toMatchObject({ validFrom: TODAY, keptTermDates: { termStart: '2027-02-01', termEnd: null } })
  })

  it('never applies a legacy term_end, past or future: the membership is open and the dates are kept', () => {
    for (const end of ['2026-06-01', '2027-06-01']) {
      expect(planMembership(m({ term_start: '2026-01-01', term_end: end }), TODAY)).toMatchObject({ validUntil: null, keptTermDates: { termStart: '2026-01-01', termEnd: end } })
    }
  })
})

describe('offices: live assignments', () => {
  const a = (o: Partial<LegacyAssignment>): LegacyAssignment => ({ id: ID(10), role_id: ID(2), user_keycloak_id: 'u', start_date: '2026-06-01', end_date: '2027-06-01', status: 'active', helios_election_id: null, created_at: '2026-06-01 10:00:00+00', created_on: '2026-06-01', ...o })

  it('active and grace are open tenures that keep the end as the planned end (grace is derived, never stored)', () => {
    for (const status of ['active', 'grace']) {
      expect(planLiveTenure(a({ status }), TODAY)).toMatchObject({ endedOn: null, endReason: null, endedAt: null, plannedEndOn: '2027-06-01', source: 'appointment' })
    }
  })

  it('a NULL start date takes the day the row was made', () => {
    expect(planLiveTenure(a({ start_date: null }), TODAY).startsOn).toBe('2026-06-01')
  })

  it('expired and vacated are closed with their reasons', () => {
    expect(planLiveTenure(a({ status: 'expired', end_date: '2026-11-01' }), TODAY)).toMatchObject({ endedOn: '2026-11-01', endReason: 'term_end', endedAt: null })
    expect(planLiveTenure(a({ status: 'vacated', end_date: '2026-11-01' }), TODAY)).toMatchObject({ endedOn: '2026-11-01', endReason: 'removed', endedAt: null })
  })

  it('a vacated row whose end lies in the future closes today, at the backfill: the holder must not keep the office until then', () => {
    const p = planLiveTenure(a({ status: 'vacated', end_date: '2027-03-01' }), TODAY)
    expect(p).toMatchObject({ endedOn: TODAY, endedAt: 'now', endReason: 'removed', plannedEndOn: '2027-03-01', cutShort: true })
  })

  it('a helios election id that is a uuid is the mandate reference, any other text is not (it becomes a note)', () => {
    const uuid = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'
    expect(planLiveTenure(a({ helios_election_id: uuid }), TODAY)).toMatchObject({ source: 'election', electionRef: uuid })
    expect(planLiveTenure(a({ helios_election_id: 'helios-2026-ref' }), TODAY)).toMatchObject({ source: 'election', electionRef: null })
  })
})

describe('offices: history rows', () => {
  const h = (o: Partial<LegacyHistory>): LegacyHistory => ({ id: ID(20), role_id: ID(2), user_keycloak_id: 'u', start_date: '2026-01-01', end_date: '2026-06-30', ended_reason: 'expired', created_at: '2026-07-01 08:00:00+00', created_on: '2026-07-01', ...o })

  it('maps the end reason; a recall is `removed` plus the recall flag', () => {
    expect(planHistoryTenure(h({ ended_reason: 'expired' })).endReason).toBe('term_end')
    expect(planHistoryTenure(h({ ended_reason: 'resigned' })).endReason).toBe('resigned')
    expect(planHistoryTenure(h({ ended_reason: 'removed' }))).toMatchObject({ endReason: 'removed', recalled: false })
    expect(planHistoryTenure(h({ ended_reason: 'recalled' }))).toMatchObject({ endReason: 'removed', recalled: true })
  })

  it('a normal row ends on its end date and is closed at the moment it was archived', () => {
    expect(planHistoryTenure(h({}))).toMatchObject({ endedOn: '2026-06-30', endedAt: 'archive', archivedAt: '2026-07-01 08:00:00+00', cutShort: false })
  })

  it('a recalled or replaced holder (planned end in the FUTURE, archived before it): the tenure closes at the archive day, never later', () => {
    const p = planHistoryTenure(h({ ended_reason: 'recalled', start_date: '2026-09-01', end_date: '2027-09-01', created_at: '2026-12-10 09:00:00+00', created_on: '2026-12-10' }))
    expect(p).toMatchObject({ endedOn: '2026-12-10', endedAt: 'archive', plannedEndOn: '2027-09-01', cutShort: true, recalled: true })
  })

  it('an end before the start (bad data) is raised to the start, so the row stays writable', () => {
    expect(planHistoryTenure(h({ start_date: '2026-05-01', end_date: '2026-04-01', created_on: '2026-04-02' }))).toMatchObject({ endedOn: '2026-05-01', plannedEndOn: null })
  })

  it('an erased holder has no subject', () => {
    expect(planHistoryTenure(h({ user_keycloak_id: null })).subject).toBeNull()
  })
})

describe('same-day succession', () => {
  const plan = (o: Partial<TenurePlan>): TenurePlan => ({ table: 'role_assignment_history', id: ID(30), roleId: ID(2), subject: 'u', startsOn: '2026-01-01', plannedEndOn: null, endedOn: null, endReason: null, endedAt: null, archivedAt: null, createdAt: 'x', electionRef: null, source: 'appointment', recalled: false, cutShort: false, shifted: false, late: false, shiftedFrom: null, refused: null, superseded: null, ...o })

  it('the predecessor ends the day before when its end equals the successor start', () => {
    const prev = plan({ id: ID(31), startsOn: '2026-01-01', endedOn: '2026-06-01', endReason: 'term_end' })
    const next = plan({ id: ID(32), startsOn: '2026-06-01' })
    shiftSuccessions([next, prev])
    expect(prev).toMatchObject({ endedOn: '2026-05-31', shifted: true, refused: null })
    expect(next.shifted).toBe(false)
  })

  it('an archived predecessor that started that same day would end before it began: it is a superseded record (same_day_restart), not a refusal', () => {
    const prev = plan({ id: ID(33), startsOn: '2026-06-01', endedOn: '2026-06-01', endReason: 'removed' })
    const next = plan({ id: ID(34), startsOn: '2026-06-01' })
    shiftSuccessions([prev, next])
    expect(prev).toMatchObject({ superseded: 'same_day_restart', refused: null, shifted: false, endedOn: '2026-06-01' })
    expect(next).toMatchObject({ superseded: null, refused: null })
  })

  it('a row of the live table is never superseded: the same conflict refuses it', () => {
    const prev = plan({ id: ID(35), table: 'role_assignments', startsOn: '2026-06-01', endedOn: '2026-06-01', endReason: 'removed' })
    const next = plan({ id: ID(36), table: 'role_assignments', startsOn: '2026-06-01' })
    shiftSuccessions([prev, next])
    expect([prev.refused, prev.superseded, next.superseded]).toEqual(['same_day_restart', null, null])
  })

  it('a superseded record takes no days: it neither moves nor supersedes the records around it', () => {
    const earlier = plan({ id: ID(37), startsOn: '2026-01-01', endedOn: '2026-06-01', endReason: 'term_end' })
    const mistake = plan({ id: ID(38), startsOn: '2026-06-01', endedOn: '2026-06-03', endReason: 'removed' })
    const corrected = plan({ id: ID(39), table: 'role_assignments', startsOn: '2026-06-01' })
    shiftSuccessions([earlier, mistake, corrected])
    expect(mistake.superseded).toBe('same_day_restart')
    expect(earlier).toMatchObject({ superseded: null, refused: null, endedOn: '2026-05-31', shifted: true })
    expect(corrected).toMatchObject({ superseded: null, refused: null, endedOn: null })
  })

  it('a successor recorded late (it starts before the day the predecessor was archived): the predecessor ends the day before that start, marked as late', () => {
    const prev = plan({ id: ID(41), startsOn: '2026-01-01', endedOn: '2026-06-10', endReason: 'removed' })
    const next = plan({ id: ID(42), table: 'role_assignments', startsOn: '2026-06-07' })
    shiftSuccessions([prev, next])
    expect(prev).toMatchObject({ endedOn: '2026-06-06', shifted: true, late: true, refused: null })
    expect(next).toMatchObject({ endedOn: null, shifted: false, late: false, refused: null })
  })

  it('a chain of late successors: each one ends before the next one that was recorded, whatever the order of the start days', () => {
    const a = plan({ id: ID(43), startsOn: '2026-01-01', endedOn: '2026-06-10', endReason: 'removed' })
    const b = plan({ id: ID(44), startsOn: '2026-06-05', endedOn: '2026-07-10', endReason: 'removed' })
    const c = plan({ id: ID(45), table: 'role_assignments', startsOn: '2026-07-01' })
    shiftSuccessions([a, b, c])
    expect([a.endedOn, b.endedOn, c.endedOn]).toEqual(['2026-06-04', '2026-06-30', null])
    expect([a.refused, b.refused, c.refused]).toEqual([null, null, null])
  })

  it('a successor that starts before the predecessor did: the predecessor cannot end before it began, it is superseded with a code of its own', () => {
    const prev = plan({ id: ID(46), startsOn: '2026-06-01', endedOn: '2026-06-10', endReason: 'removed' })
    const next = plan({ id: ID(47), table: 'role_assignments', startsOn: '2026-05-20' })
    shiftSuccessions([prev, next])
    expect(prev).toMatchObject({ superseded: 'successor_starts_first', refused: null, endedOn: '2026-06-10', shifted: false })
    expect([next.refused, next.superseded]).toEqual([null, null])
  })

  it('a row that was archived BEFORE the other one is never its successor: an earlier holder inside a later, backdated term is refused, the later term keeps its end', () => {
    const first = plan({ id: ID(48), startsOn: '2026-03-01', endedOn: '2026-03-20', endReason: 'removed' })
    const backdated = plan({ id: ID(49), startsOn: '2026-01-01', endedOn: '2026-06-30', endReason: 'term_end' })
    shiftSuccessions([first, backdated])
    expect(first.superseded).toBe('successor_starts_first')
    expect(backdated).toMatchObject({ endedOn: '2026-06-30', shifted: false, refused: null })
  })

  it('two live rows that overlap are not a succession: neither is changed, the database refuses them', () => {
    const a = plan({ id: ID(50), table: 'role_assignments', startsOn: '2026-01-01' })
    const b = plan({ id: ID(51), table: 'role_assignments', startsOn: '2026-02-01' })
    shiftSuccessions([a, b])
    expect([a, b].map((p) => [p.endedOn, p.refused])).toEqual([[null, null], [null, null]])
  })

  it('two rows with the same person and the same start day (revoked and assigned again) are never written as one: an archived earlier one is superseded, a live one refused', () => {
    const live = (id: number) => plan({ id: ID(id), table: 'role_assignments', startsOn: '2026-01-01' })
    const past = (id: number, endedOn: string) => plan({ id: ID(id), startsOn: '2026-01-01', endedOn, endReason: 'removed' })
    for (const [earlier, later] of [[past(52, '2026-06-10'), live(53)], [past(54, '2026-06-10'), past(55, '2026-08-10')], [live(56), live(57)], [past(58, '2026-06-10'), past(59, '2026-06-10')]] as const) {
      shiftSuccessions([earlier, later])
      const code = earlier.table === 'role_assignment_history' ? earlier.superseded : earlier.refused
      expect([code, later.refused, later.superseded]).toEqual(['same_day_restart', null, null])
    }
    const erased = [past(60, '2026-06-10'), past(61, '2026-08-10')].map((p) => ({ ...p, subject: null }))
    shiftSuccessions(erased)
    expect(erased.map((p) => [p.superseded, p.refused])).toEqual([['same_day_restart', null], [null, null]])
  })

  it('tenures that do not touch are left alone (a genuine overlap is the database\'s to refuse)', () => {
    const a = plan({ id: ID(35), startsOn: '2026-01-01', endedOn: '2026-02-01', endReason: 'term_end' })
    const b = plan({ id: ID(36), startsOn: '2026-03-01' })
    shiftSuccessions([a, b])
    expect([a.shifted, b.shifted, a.endedOn]).toEqual([false, false, '2026-02-01'])
  })
})
