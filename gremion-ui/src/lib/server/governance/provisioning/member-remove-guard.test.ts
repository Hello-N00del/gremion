// Which errors prove that a removal ended nothing, so that its dormant rows may be dropped (user management, U10b). Everything else keeps them.
import { describe, expect, it } from 'vitest'
import { KernelWriteError } from '../../roster/kernel-writes'
import { RosterPortError } from '../../roster/write-fence'
import { isProvenRefusal } from './member-remove-guard'

describe('isProvenRefusal', () => {
  it('the kernel\'s own 4xx answer is a refusal, a fresh-login demand included', () => {
    expect(isProvenRefusal(new KernelWriteError('unit_scope', 403))).toBe(true)
    expect(isProvenRefusal(new KernelWriteError('same_day_restart', 409))).toBe(true)
    expect(isProvenRefusal(new KernelWriteError('STEP_UP_REQUIRED', 401))).toBe(true)
  })

  it('a 5xx is no proof: a 503 is also what a connection lost at the commit looks like', () => {
    expect(isProvenRefusal(new KernelWriteError('kernel_unavailable', 503))).toBe(false)
    expect(isProvenRefusal(new KernelWriteError('kernel_internal', 500, { outcomeUnknown: true }))).toBe(false)
    expect(isProvenRefusal(new KernelWriteError('no_request_context', 500))).toBe(false)
  })

  it('an unknown outcome is no proof, whatever its status', () => {
    expect(isProvenRefusal(new KernelWriteError('kernel_bad_response', 502, { outcomeUnknown: true }))).toBe(false)
    expect(isProvenRefusal(new KernelWriteError('kernel_problem', 400, { outcomeUnknown: true }))).toBe(false)
  })

  it('a refusal of the port is one when it was raised before the kernel was asked, not when it follows a kernel write', () => {
    expect(isProvenRefusal(new RosterPortError('unit_not_in_kernel'))).toBe(true)
    expect(isProvenRefusal(new RosterPortError('cutover_running'))).toBe(true)
    expect(isProvenRefusal(new RosterPortError('outcome_unknown'))).toBe(false)
    expect(isProvenRefusal(new RosterPortError('mirror_write_failed'))).toBe(false)
  })

  it('an error nobody recognises (the commit of the fence\'s own transaction after the kernel answered) is no proof', () => {
    expect(isProvenRefusal(new Error('connection terminated'))).toBe(false)
    expect(isProvenRefusal('x')).toBe(false)
    expect(isProvenRefusal(undefined)).toBe(false)
  })
})
