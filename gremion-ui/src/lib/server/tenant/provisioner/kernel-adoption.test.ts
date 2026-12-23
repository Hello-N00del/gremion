// The log line of the `adopt-kernel-roster` verb (user management): a projection that did not reach every administrator is named in it.
import { describe, expect, it } from 'vitest'
import { adoptionLine } from './kernel-adoption'

describe('the line of the adopt-kernel-roster verb', () => {
  const adopted = (failed: number) => ({ status: 'adopted', runId: 'r', admins: { council_admin: 1 }, projection: { projected: 2 - failed, failed, totpRequired: 0 } }) as const

  it('names the failed projections and the command that makes up for them, after the move and on a repeat', () => {
    const note = '; the realm roles of 1 administrator(s) could not be brought in line: run adopt-kernel-roster musterstadt again'
    expect(adoptionLine('musterstadt', adopted(1))).toBe(`adopt-kernel-roster musterstadt: adopted${note}`)
    expect(adoptionLine('musterstadt', { status: 'already_kernel', projection: { projected: 1, failed: 1, totpRequired: 0 } })).toBe(`adopt-kernel-roster musterstadt: already_kernel${note}`)
  })

  it('says the status, with the code where there is one, and nothing more otherwise', () => {
    expect(adoptionLine('musterstadt', adopted(0))).toBe('adopt-kernel-roster musterstadt: adopted')
    expect(adoptionLine('musterstadt', { status: 'already_kernel' })).toBe('adopt-kernel-roster musterstadt: already_kernel')
    expect(adoptionLine('musterstadt', { status: 'refused', code: 'no_council_admin', quarantined: 0 })).toBe('adopt-kernel-roster musterstadt: refused (no_council_admin)')
  })
})
