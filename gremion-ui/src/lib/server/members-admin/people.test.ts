// The handles of a list (user management): each account is looked up once, a bounded number per request; what could not be named is counted, logged
// once and told as a warning of the answer.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { personMark } from '$lib/server/members/person-mark'
import { handleWarnings, handlesOfSubjects, noGaps, peopleDeps, peopleOf } from './people'

const lookup = peopleDeps.usernameOf
const persons = peopleDeps.readPersons
afterEach(() => {
  peopleDeps.usernameOf = lookup
  peopleDeps.readPersons = persons
  vi.restoreAllMocks()
})

const subjects = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`)

describe('handles that are missing', () => {
  it('a failing directory: every failed lookup is counted, the answer has one warning and the log one line without any id', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    peopleDeps.usernameOf = async () => {
      throw new Error('directory down')
    }
    const gaps = noGaps()
    const handles = await handlesOfSubjects(subjects(3), gaps)
    expect([...handles.values()]).toEqual([null, null, null])
    expect(gaps).toEqual({ failed: 3, cut: 0 })
    expect(handleWarnings(gaps).map((w) => w.code)).toEqual(['handles_incomplete'])
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0])).toContain('handles_incomplete')
    expect(String(log.mock.calls[0])).not.toContain('00000000-')
  })

  it('past the lookup limit the rest is not looked up, and that is counted and told as well', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const asked = vi.fn(async () => 'name')
    peopleDeps.usernameOf = asked
    const gaps = noGaps()
    const handles = await handlesOfSubjects(subjects(203), gaps)
    expect(asked).toHaveBeenCalledTimes(200)
    expect(handles.size).toBe(203)
    expect(gaps).toEqual({ failed: 0, cut: 3 })
    expect(handleWarnings(gaps).map((w) => w.code)).toEqual(['handles_incomplete'])
  })

  it('an account the directory does not know, or with an address as its name, is no gap', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    peopleDeps.usernameOf = async (s) => (s.endsWith('0') ? null : 'anna@example.org')
    const gaps = noGaps()
    await handlesOfSubjects(subjects(2), gaps)
    expect(handleWarnings(gaps)).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })
})

describe('two people with the same name', () => {
  const person = (n: number, display_name: string | null, bound = true) => ({ person_id: `person-${n}`, idp_subject: bound ? `subject-${n}` : null, display_name })

  it('get a mark from their account, or from the person where no account is bound; the others stay as they are', async () => {
    peopleDeps.usernameOf = async (s) => `user-of-${s}`
    peopleDeps.readPersons = async () => [person(1, 'Ada Example'), person(2, 'Ada Example', false), person(3, 'Grace Sample'), person(4, null), person(5, null)]
    const out = await peopleOf(['person-1', 'person-2', 'person-3', 'person-4', 'person-5'])
    expect([...out.values()].map((p) => p.displayName)).toEqual([`Ada Example (${personMark('subject-1')})`, `Ada Example (${personMark('person-2')})`, 'Grace Sample', null, null])
    expect(out.get('person-1')!.handle).toBe('user-of-subject-1')
  })

  it('one person asked for twice is nobody\'s namesake', async () => {
    peopleDeps.usernameOf = async () => 'ada'
    peopleDeps.readPersons = async () => [person(1, 'Ada Example')]
    expect((await peopleOf(['person-1', 'person-1'])).get('person-1')!.displayName).toBe('Ada Example')
  })
})
