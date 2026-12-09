// @vitest-environment node
// The typed calls to the leaf's event routes: the right method, path and body for every call, and the actor.
import { describe, expect, it, vi } from 'vitest'
import { createEventsClient } from './events-client'

const ACTOR = 'user-alice-example-org'
const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const SIGNATORY = '0192f0c4-0000-7000-8000-0000000000c1'
const SNAPSHOT = '0192f0c4-0000-7000-8000-0000000000d1'

function setup(answer: unknown = {}) {
  const fetchLeaf = vi.fn(async (_path: string, _init: { method?: string; body?: unknown }, _actor: string) => answer)
  return { fetchLeaf, client: createEventsClient(fetchLeaf as never) }
}

describe('events client', () => {
  it('lists with the filter in the query, and without a query when there is none', async () => {
    const { client, fetchLeaf } = setup([])
    await client.list(ACTOR)
    await client.list(ACTOR, { trackId: EVENT, state: 'HANDOFF', userId: 'user-bob' })
    expect(fetchLeaf).toHaveBeenNthCalledWith(1, '/events', { method: 'GET' }, ACTOR)
    expect(fetchLeaf).toHaveBeenNthCalledWith(2, `/events?trackId=${EVENT}&state=HANDOFF&userId=user-bob`, { method: 'GET' }, ACTOR)
  })

  it('every call uses the leaf method and path and carries the actor', async () => {
    const { client, fetchLeaf } = setup()
    await client.create(ACTOR, { trackId: EVENT, outgoingUserId: 'a', outgoingName: 'Alice Example' })
    await client.get(ACTOR, EVENT)
    await client.transition(ACTOR, EVENT, 'READY')
    await client.designate(ACTOR, EVENT, [{ partyKind: 'outgoing', userId: 'a', displayName: 'Alice Example' }])
    await client.sign(ACTOR, EVENT, SIGNATORY, { stepUpAt: '2027-03-01T10:00:00.000Z', capacity: 'Referentin' })
    await client.addGap(ACTOR, EVENT, { code: 'later', note: 'folgt' })
    await client.completeStep(ACTOR, EVENT, 'board:archive_cards')
    await client.addQuestion(ACTOR, EVENT, 'Wo liegt der Ordner?')
    await client.answerQuestion(ACTOR, SIGNATORY, 'Im Schrank')
    await client.freeze(ACTOR, EVENT)
    await client.finalize(ACTOR, EVENT, { auditLogId: 7, auditRowHash: 'abc' })
    await client.putContributions(ACTOR, EVENT, 'board', { status: 'inactive', sections: [{ sectionType: 'open_cards' }] })
    await client.getSnapshot(ACTOR, SNAPSHOT)
    await client.erasePerson(ACTOR, 'user-bob', ['Bob Example'])
    const calls = fetchLeaf.mock.calls.map(([path, init, actor]) => [init.method, path, init.body, actor])
    expect(calls).toEqual([
      ['POST', '/events', { trackId: EVENT, outgoingUserId: 'a', outgoingName: 'Alice Example' }, ACTOR],
      ['GET', `/events/${EVENT}`, undefined, ACTOR],
      ['POST', `/events/${EVENT}/transition`, { to: 'READY' }, ACTOR],
      ['PUT', `/events/${EVENT}/signatories`, { signatories: [{ partyKind: 'outgoing', userId: 'a', displayName: 'Alice Example' }] }, ACTOR],
      ['POST', `/events/${EVENT}/signatories/${SIGNATORY}/sign`, { stepUpAt: '2027-03-01T10:00:00.000Z', capacity: 'Referentin' }, ACTOR],
      ['POST', `/events/${EVENT}/gaps`, { code: 'later', note: 'folgt' }, ACTOR],
      ['POST', `/events/${EVENT}/steps/board%3Aarchive_cards/complete`, {}, ACTOR],
      ['POST', `/events/${EVENT}/questions`, { question: 'Wo liegt der Ordner?' }, ACTOR],
      ['POST', `/questions/${SIGNATORY}/answer`, { answer: 'Im Schrank' }, ACTOR],
      ['POST', `/events/${EVENT}/freeze`, {}, ACTOR],
      ['POST', `/events/${EVENT}/finalize`, { auditLogId: 7, auditRowHash: 'abc' }, ACTOR],
      ['PUT', `/events/${EVENT}/contributions/board`, { status: 'inactive', sections: [{ sectionType: 'open_cards' }] }, ACTOR],
      ['GET', `/snapshots/${SNAPSHOT}`, undefined, ACTOR],
      ['POST', '/people/user-bob/erase', { names: ['Bob Example'] }, ACTOR],
    ])
  })

  it('returns what the leaf answered', async () => {
    const { client } = setup({ id: EVENT, state: 'PREPARING' })
    expect(await client.get(ACTOR, EVENT)).toEqual({ id: EVENT, state: 'PREPARING' })
  })
})
