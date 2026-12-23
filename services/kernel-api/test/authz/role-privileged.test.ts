// One rule decides whether a role is privileged (it then asks for a fresh step-up): the catalogue for a built-in role, for a role the
// database holds its row's flag or a privileged right among its keys. The answers for the built-in roles are written out here.
import { describe, expect, it } from 'vitest'
import { privilegedRole, ROLES } from '../../src/authz/catalogue.ts'

const BUILT_IN: Readonly<Record<string, boolean>> = {
  member: false,
  helper: false,
  chair: false,
  protocol_taker: false,
  body_admin: true,
  council_admin: true,
  it_admin: true,
  marketing: false,
  finance: true,
  initiative_lead: false,
  initiative_member: false,
  auditor: true,
  vorstand: true,
}

describe('privilegedRole', () => {
  it('answers for every built-in role as written here, whatever a row says', () => {
    expect(Object.keys(BUILT_IN).sort()).toEqual(ROLES.map((r) => r.key).sort())
    for (const [key, expected] of Object.entries(BUILT_IN)) {
      for (const row of [undefined, null, { privileged: !expected, capability_keys: expected ? [] : ['idt.membership.manage'] }]) {
        expect([key, row, privilegedRole(key, row)]).toEqual([key, row, expected])
      }
    }
  })
  it('a role the database holds is privileged by its flag or by a privileged right among its keys, each on its own', () => {
    const key = 'cr_000000000001'
    expect(privilegedRole(key, { privileged: true, capability_keys: [] })).toBe(true)
    expect(privilegedRole(key, { privileged: false, capability_keys: ['gov.meeting.chair', 'idt.membership.manage'] })).toBe(true)
    expect(privilegedRole(key, { privileged: false, capability_keys: ['gov.meeting.chair'] })).toBe(false)
    expect(privilegedRole(key, null)).toBe(false)
    expect(privilegedRole(key)).toBe(false)
  })
})
