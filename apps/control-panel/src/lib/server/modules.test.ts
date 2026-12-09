// requestEvents: the events shown on the customer page. A create writes many lines and the cause of a failure
// is at the tail, so the page needs the NEWEST `limit` lines, oldest of those first.
import { describe, expect, it } from 'vitest'
import { moduleUnavailability } from '../module-availability'
import { loadCustomerModules, requestEvents } from './modules'

describe('requestEvents', () => {
  it('takes the newest lines (descending read) and returns them oldest first', async () => {
    let sqlText = ''
    // what the database answers to "newest first, at most 3" over the lines 1..5
    const sql = (async (strings: TemplateStringsArray) => {
      sqlText = strings.join('?')
      return [5, 4, 3].map((n) => ({ level: 'info', step: 's', message: `line ${n}` }))
    }) as never
    const out = await requestEvents(sql, '0192f0c4-0000-7000-8000-0000000000aa', 3)
    expect(out.map((e) => e.message)).toEqual(['line 3', 'line 4', 'line 5'])
    expect(sqlText).toMatch(/ORDER BY at DESC, event_id DESC\s+LIMIT/)
  })
})

describe('loadCustomerModules: a module that cannot run on this install is marked with the reason', () => {
  const rows = ['board', 'calendar', 'elections', 'finance', 'handover', 'vault', 'votes'].map((module_key) => ({ module_key, name: module_key.toUpperCase(), enabled: module_key === 'calendar' }))
  const sql = (async () => rows) as never

  it.each(['elections', 'finance', 'vault'])('%s is listed with the reason of the one helper', async (id) => {
    const out = await loadCustomerModules(sql, 'c1')
    expect(out.available.find((m) => m.id === id)?.denied).toBe(moduleUnavailability(id)!.reason)
  })
  it('a customer on a secondary host: a module the install does not allow there is listed with the reason, the allowed ones are unaffected', async () => {
    const out = await loadCustomerModules(sql, 'c1', undefined, ['board', 'calendar'])
    expect(out.available.find((m) => m.id === 'votes')?.denied).toBe(moduleUnavailability('votes', ['board', 'calendar'])!.reason)
    expect(out.available.find((m) => m.id === 'board')?.denied).toBeNull()
    // the install-wide reason wins where both apply
    expect(out.available.find((m) => m.id === 'elections')?.denied).toBe(moduleUnavailability('elections')!.reason)
  })
  it('handover can be enabled for a customer on its page (the opt-in path), although the create form lists it as unavailable', async () => {
    const out = await loadCustomerModules(sql, 'c1')
    expect(out.available.find((m) => m.id === 'handover')?.denied).toBeNull()
  })
  it('a module that can run is unaffected: listed without a reason', async () => {
    const out = await loadCustomerModules(sql, 'c1')
    expect(out.available.filter((m) => m.denied === null).map((m) => m.id)).toEqual(['board', 'handover', 'votes'])
    expect(out.enabled.map((m) => m.id)).toEqual(['calendar'])
  })
})
