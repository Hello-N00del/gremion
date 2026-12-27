// @vitest-environment node
// The kernel's `sign-in-again` problem (a deletion that needs a recent sign-in) reaches a page as the same SIGN_IN_AGAIN answer the app gives itself.
import { describe, expect, it } from 'vitest'
import { failedWrite } from '$lib/server/members-admin/errors'
import { KernelWriteError, kernelWriteErrorResponse } from './kernel-writes'
import { rosterWriteFailure } from './write-fence'

const refused = () => new KernelWriteError('sign_in_again', 403, { problem: 'sign-in-again' })

describe('a kernel refusal that asks to sign in again', () => {
  it('is answered 403 SIGN_IN_AGAIN by the committee routes', async () => {
    const res = kernelWriteErrorResponse(refused())
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'SIGN_IN_AGAIN' })
  })

  it('is answered the same by the member administration, and counts as interrupted, not as refused', async () => {
    const failed = failedWrite(refused())!
    expect(failed.stepUp).toBe(true)
    expect(failed.response.status).toBe(403)
    expect(await failed.response.json()).toMatchObject({ code: 'SIGN_IN_AGAIN' })
  })
})

describe('the same answer on a write that may already have been done in part', () => {
  const partly = () => new KernelWriteError('sign_in_again', 403, { problem: 'sign-in-again', outcomeUnknown: true })

  it('is told by the committee routes as outcome unknown, not as a request to sign in again', async () => {
    const res = kernelWriteErrorResponse(partly())
    // the committee routes send the error's own status for every answer; the page decides by `outcomeUnknown`
    expect(res.status).toBe(403)
    expect(rosterWriteFailure(partly())?.status).toBe(403)
    const body = await res.json()
    expect(body.outcomeUnknown).toBe(true)
    expect(body.code).not.toBe('SIGN_IN_AGAIN')
  })

  it('is told the same by the member administration, and is recorded', async () => {
    const failed = failedWrite(partly())!
    expect({ stepUp: failed.stepUp, outcomeUnknown: failed.outcomeUnknown, code: failed.code }).toEqual({ stepUp: false, outcomeUnknown: true, code: 'outcome_unknown' })
    expect(failed.response.status).toBe(502)
    expect(await failed.response.json()).toMatchObject({ code: 'outcome_unknown', outcomeUnknown: true })
  })
})
