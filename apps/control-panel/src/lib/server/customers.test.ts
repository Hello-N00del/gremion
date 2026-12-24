// TASK-084-a: the panel's copy of the provisioning step kinds. It stays a copy
// (the panel imports no workspace package); this test pins nine kinds and makes
// the next drift against @gremion/provisioning fail instead of showing 8/9.
import { describe, expect, it } from 'vitest'
import { EXECUTION_ORDER as PROVISIONING_ORDER } from '../../../../../packages/provisioning/src/steps'
import { LEDGER_STEP_LABEL } from '../request-state'
import { EXECUTION_ORDER, userManagementState } from './customers'

describe('the panel copy of the ledger step kinds', () => {
  it('holds the nine kinds, governance_database_created second after database_created', () => {
    expect(EXECUTION_ORDER).toHaveLength(9)
    expect(EXECUTION_ORDER.indexOf('governance_database_created')).toBe(EXECUTION_ORDER.indexOf('database_created') + 1)
    expect(EXECUTION_ORDER[2]).toBe('governance_database_created')
  })

  it('equals the EXECUTION_ORDER of @gremion/provisioning', () => {
    expect([...EXECUTION_ORDER]).toEqual([...PROVISIONING_ORDER])
  })

  it('labels every kind, governance in words', () => {
    expect(LEDGER_STEP_LABEL.governance_database_created).toBe('Governance-Datenbank angelegt und migriert')
    expect(Object.keys(LEDGER_STEP_LABEL).sort()).toEqual([...EXECUTION_ORDER].sort())
  })
})

describe('the setup line of the new user management (from the events of a create request)', () => {
  const e = (step: string, level = 'info') => ({ step, level })
  const all = [e('claim'), e('kernel-migrate'), e('catalogue-sync'), e('roster')]
  it('no event of the three steps (an older customer): no line', () => {
    expect(userManagementState([])).toBeNull()
    expect(userManagementState([e('claim')])).toBeNull()
  })
  it('all three steps and no error: done', () => {
    expect(userManagementState(all)).toBe('done')
  })
  it('an error at any of the three: open', () => {
    expect(userManagementState([e('claim'), e('kernel-migrate'), e('kernel-migrate', 'error')])).toBe('open')
    expect(userManagementState([...all, e('roster', 'error')])).toBe('open')
    expect(userManagementState([e('claim'), e('roster', 'error')])).toBe('open')
  })
  it('not all three yet: pending', () => {
    expect(userManagementState([e('claim'), e('kernel-migrate')])).toBe('pending')
  })
  it('the newest claim that ran a step decides: a repeat that went through replaces the error before it', () => {
    expect(userManagementState([e('claim'), e('roster', 'error'), ...all])).toBe('done')
    // a later claim that ran none of the steps (the customer was active by then) leaves what the earlier one said
    expect(userManagementState([e('claim'), e('roster', 'error'), e('claim')])).toBe('open')
  })
})
