// The handles of a list (user management): each account is looked up once, a bounded number per request; what could not be named is counted, logged
// once and told as a warning of the answer.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleWarnings, handlesOfSubjects, noGaps, peopleDeps } from './people'

const lookup = peopleDeps.usernameOf
afterEach(() => {
  peopleDeps.usernameOf = lookup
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
