// The body of a failed roster write (user management, U10b item 1): every field the port always had, plus `outcomeUnknown: true` exactly when the
// write may have been done. The step-up body stays exactly what the settings routes answer.
import { describe, expect, it } from 'vitest'
import { KernelWriteError } from './kernel-writes'
import { RosterLockError } from './cutover-lock'
import { reportRosterWarning, RosterPortError, rosterWriteFailure, takeRosterWarnings } from './write-fence'
import { runWithRequestStore } from '$lib/rights/request-store'

describe('rosterWriteFailure', () => {
  it('a kernel failure that may have been done carries outcomeUnknown: true, one that was refused does not carry the key at all', () => {
    expect(rosterWriteFailure(new KernelWriteError('kernel_timeout', 502, { outcomeUnknown: true }))).toEqual({
      status: 502,
      body: { success: false, code: 'kernel_timeout', error: 'kernel_timeout', outcomeUnknown: true },
    })
    const refused = rosterWriteFailure(new KernelWriteError('same_day_restart', 409, { problem: 'same-day-restart' }))!
    expect(refused).toEqual({ status: 409, body: { success: false, code: 'same_day_restart', error: 'same_day_restart' } })
    expect('outcomeUnknown' in refused.body).toBe(false)
  })

  it('the step-up is exactly { error, requiredLoa } with status 401, never an outcomeUnknown', () => {
    expect(rosterWriteFailure(new KernelWriteError('STEP_UP_REQUIRED', 401, { problem: 'insufficient-user-authentication', outcomeUnknown: true }))).toEqual({
      status: 401,
      body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 },
    })
  })

  it('a port error keeps every field; outcome_unknown names the committee and says outcomeUnknown', () => {
    expect(rosterWriteFailure(new RosterPortError('outcome_unknown', { committeeId: '00000000-0000-7000-8000-000000000001' }))).toEqual({
      status: 502,
      body: { success: false, code: 'outcome_unknown', error: 'outcome_unknown', retryable: true, outcomeUnknown: true, committeeId: '00000000-0000-7000-8000-000000000001' },
    })
    expect(rosterWriteFailure(new RosterPortError('unit_not_in_kernel'))).toEqual({ status: 409, body: { success: false, code: 'unit_not_in_kernel', error: 'unit_not_in_kernel', retryable: false } })
  })

  it('a running cutover is retryable 503; an error nobody maps is null (a 500 stays a 500)', () => {
    expect(rosterWriteFailure(new RosterLockError('cutover_running', 'x'))).toMatchObject({ status: 503, body: { code: 'cutover_running', retryable: true } })
    expect(rosterWriteFailure(new Error('boom'))).toBeNull()
  })
})

describe('warnings', () => {
  it('term_end_kept is a warning code beside projection_failed, and is taken once', async () => {
    await runWithRequestStore({ accessToken: 'x' }, async () => {
      reportRosterWarning({ code: 'term_end_kept', detail: 'membership', personId: 'p-1' })
      expect(takeRosterWarnings()).toEqual([{ code: 'term_end_kept', detail: 'membership', personId: 'p-1' }])
      expect(takeRosterWarnings()).toEqual([])
    })
  })
})
