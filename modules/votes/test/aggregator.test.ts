// modules/votes/test/aggregator.test.ts
//
// The leaf copy of the poll mapping must give the same participation as the in-process copy
// (modules/elections/app/lib/votes/aggregator.ts): the list shows the number Nextcloud reports.
import { describe, it, expect } from 'vitest'
import { mapPollToVoteItem } from '../src/aggregator/aggregator.ts'
import type { NcPoll } from '../src/polls/polls-client.ts'

function poll(status: Record<string, unknown>): NcPoll {
  return {
    id: 7,
    type: 'textPoll',
    configuration: { title: 'Sommerfest', description: '', allowComment: false, anonymous: false, expire: 0 },
    status: { expired: false, countOptions: 3, ...status },
    currentUserStatus: { userRole: '', isLocked: false, countVotes: 0 },
  } as NcPoll
}

describe('leaf mapPollToVoteItem', () => {
  it('shows the real participation of a poll in castVotes', () => {
    expect(mapPollToVoteItem(poll({ countParticipants: 4 })).castVotes).toBe(4)
  })

  it.each([undefined, null, -1, 'x', Number.NaN])('falls back to 0 participants when the count is %s', (bad) => {
    expect(mapPollToVoteItem(poll({ countParticipants: bad })).castVotes).toBe(0)
  })
})
