// @vitest-environment node
// The running-polls count behind the shell's "N Abstimmungen laufen": the right polls, one read per window,
// and a Nextcloud that is slow or down never stalls or breaks the shell.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  listVotes: vi.fn(),
  tenant: { id: 't-1' } as { id: string } | null,
}))
vi.mock('$lib/server/elections/backend', () => ({ getVotesBackend: () => ({ listVotes: h.listVotes }) }))
vi.mock('$lib/server/tenant/context', () => ({ getTenantOrNull: () => h.tenant }))

const { countRunningPolls, forgetRunningPolls, _resetRunningPollsForTests, RUNNING_POLLS_TTL_MS, RUNNING_POLLS_CAP_MS } = await import('./running-count')

const item = (kind: 'poll' | 'helios', lifecycle: 'open' | 'planned' | 'closed') => ({ kind, lifecycle })
const answer = (votes: unknown[], pollError: string | null = null) => ({ votes, degradedUuids: [], pollError })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  h.listVotes.mockReset()
  h.tenant = { id: 't-1' }
  _resetRunningPollsForTests()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('countRunningPolls', () => {
  it('counts the open polls only: not closed ones, not planned ones, not elections', async () => {
    h.listVotes.mockResolvedValue(
      answer([item('poll', 'open'), item('poll', 'open'), item('poll', 'closed'), item('poll', 'planned'), item('helios', 'open')]),
    )
    expect(await countRunningPolls()).toBe(2)
  })

  it('is 0 when the tenant has no poll', async () => {
    h.listVotes.mockResolvedValue(answer([]))
    expect(await countRunningPolls()).toBe(0)
  })

  it('asks the list once per window, then again after it', async () => {
    h.listVotes.mockResolvedValue(answer([item('poll', 'open')]))
    await countRunningPolls()
    await countRunningPolls()
    expect(h.listVotes).toHaveBeenCalledTimes(1)
    h.listVotes.mockResolvedValue(answer([item('poll', 'open'), item('poll', 'open')]))
    vi.advanceTimersByTime(RUNNING_POLLS_TTL_MS + 1)
    expect(await countRunningPolls()).toBe(2)
    expect(h.listVotes).toHaveBeenCalledTimes(2)
  })

  it('two readers at the same moment share one read', async () => {
    h.listVotes.mockResolvedValue(answer([item('poll', 'open')]))
    expect(await Promise.all([countRunningPolls(), countRunningPolls()])).toEqual([1, 1])
    expect(h.listVotes).toHaveBeenCalledTimes(1)
  })

  it('keeps each tenant apart', async () => {
    h.listVotes.mockResolvedValueOnce(answer([item('poll', 'open')])).mockResolvedValueOnce(answer([]))
    expect(await countRunningPolls()).toBe(1)
    h.tenant = { id: 't-2' }
    expect(await countRunningPolls()).toBe(0)
    expect(h.listVotes).toHaveBeenCalledTimes(2)
  })

  it('is 0 without a tenant context and reads nothing', async () => {
    h.tenant = null
    expect(await countRunningPolls()).toBe(0)
    expect(h.listVotes).not.toHaveBeenCalled()
  })

  describe('when Nextcloud cannot be read', () => {
    it('a poll list that came back with an error is 0, not "no polls" cached for the window', async () => {
      h.listVotes.mockResolvedValueOnce(answer([], 'Nextcloud Polls /polls -> 503'))
      expect(await countRunningPolls()).toBe(0)
      // retried soon (not after the full window): the next read succeeds and is used
      h.listVotes.mockResolvedValueOnce(answer([item('poll', 'open')]))
      vi.advanceTimersByTime(6_000)
      expect(await countRunningPolls()).toBe(1)
    })

    it('a rejected read keeps the last known number', async () => {
      h.listVotes.mockResolvedValueOnce(answer([item('poll', 'open'), item('poll', 'open'), item('poll', 'open')]))
      expect(await countRunningPolls()).toBe(3)
      vi.advanceTimersByTime(RUNNING_POLLS_TTL_MS + 1)
      h.listVotes.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
      expect(await countRunningPolls()).toBe(3)
    })

    it('a failing Nextcloud is not asked again on every navigation', async () => {
      h.listVotes.mockRejectedValue(new Error('connect ECONNREFUSED'))
      await countRunningPolls()
      await countRunningPolls()
      await countRunningPolls()
      expect(h.listVotes).toHaveBeenCalledTimes(1)
    })

    it('a slow read is not waited for beyond the cap, and its answer still fills the cache', async () => {
      let finish: (v: unknown) => void = () => {}
      h.listVotes.mockReturnValueOnce(new Promise((r) => (finish = r)))
      const first = countRunningPolls()
      await vi.advanceTimersByTimeAsync(RUNNING_POLLS_CAP_MS + 1)
      expect(await first).toBe(0)
      finish(answer([item('poll', 'open')]))
      await vi.advanceTimersByTimeAsync(0)
      expect(await countRunningPolls()).toBe(1)
      expect(h.listVotes).toHaveBeenCalledTimes(1)
    })
  })
})

describe('after this module changed a poll', () => {
  it('forgetRunningPolls makes the next shell load count again (create a poll, open the overview)', async () => {
    h.listVotes.mockResolvedValueOnce(answer([])).mockResolvedValueOnce(answer([item('poll', 'open')]))
    expect(await countRunningPolls()).toBe(0)
    forgetRunningPolls()
    expect(await countRunningPolls()).toBe(1)
    expect(h.listVotes).toHaveBeenCalledTimes(2)
  })

  it('forgets only the calling tenant', async () => {
    h.listVotes.mockResolvedValue(answer([item('poll', 'open')]))
    await countRunningPolls()
    forgetRunningPolls('t-2')
    await countRunningPolls()
    expect(h.listVotes).toHaveBeenCalledTimes(1)
  })

  it('a read that was already running when the change happened does not put its older answer back', async () => {
    let finish: (v: unknown) => void = () => {}
    h.listVotes.mockReturnValueOnce(new Promise((r) => (finish = r)))
    const stale = countRunningPolls()
    forgetRunningPolls()
    h.listVotes.mockResolvedValueOnce(answer([item('poll', 'open'), item('poll', 'open')]))
    expect(await countRunningPolls()).toBe(2)
    finish(answer([]))
    await stale
    expect(await countRunningPolls()).toBe(2)
  })
})

describe('a Nextcloud that hangs', () => {
  it('only the first reader waits the cap; the next navigations get the last number at once', async () => {
    h.listVotes.mockResolvedValueOnce(answer([item('poll', 'open'), item('poll', 'open')]))
    expect(await countRunningPolls()).toBe(2)
    vi.advanceTimersByTime(RUNNING_POLLS_TTL_MS + 1)
    h.listVotes.mockReturnValueOnce(new Promise(() => {}))
    const first = countRunningPolls()
    await vi.advanceTimersByTimeAsync(RUNNING_POLLS_CAP_MS + 1)
    expect(await first).toBe(2)
    // No timer is advanced from here: a second reader that had to wait would never come back.
    expect(await countRunningPolls()).toBe(2)
    expect(await countRunningPolls()).toBe(2)
    expect(h.listVotes).toHaveBeenCalledTimes(2)
  })

  it('a read that never comes back is given up on after a whole window, and a new one starts', async () => {
    h.listVotes.mockReturnValueOnce(new Promise(() => {}))
    const first = countRunningPolls()
    await vi.advanceTimersByTimeAsync(RUNNING_POLLS_CAP_MS + 1)
    expect(await first).toBe(0)
    await vi.advanceTimersByTimeAsync(RUNNING_POLLS_TTL_MS)
    h.listVotes.mockResolvedValueOnce(answer([item('poll', 'open')]))
    expect(await countRunningPolls()).toBe(1)
    expect(h.listVotes).toHaveBeenCalledTimes(2)
  })
})
