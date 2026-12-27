// A call runs in a window of its own (Element Call), which learns of the room only through the chat page. The
// page learns of new events from the chat stream, one sync batch after another: a batch names, per room, the
// events a running call window may be told about.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) => ({ MATRIX_URL: 'http://matrix.test:8008', SYNAPSE_ADMIN_TOKEN: 't', SYNAPSE_ADMIN_BOT_USER_ID: '@bot:matrix.test' })[name],
}))
vi.mock('$lib/server/tenant/context', () => ({
  getTenant: () => ({ id: 'default', slug: 'default' }),
  currentTenantId: () => 'default',
}))

import { getMatrixClient } from './matrix-client'

const ROOM = '!committee:matrix.test'
const event = (id: string, type: string, extra: Record<string, unknown> = {}) => ({
  event_id: id, type, sender: '@anna:matrix.test', origin_server_ts: 1, content: {}, ...extra,
})

function syncAnswers(join: Record<string, unknown>, leave?: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      new Response(JSON.stringify(url.includes('/sync?') ? { next_batch: 's2', rooms: { join, leave } } : { notifications: [] })),
    ),
  )
}
afterEach(() => vi.unstubAllGlobals())

describe('the call events of a sync batch', () => {
  it('names the membership, keys, reactions, redactions and member changes of each room, with the room', async () => {
    syncAnswers({
      [ROOM]: {
        // a batch the server cut off carries the state changes of the gap here
        state: { events: [event('$gap', 'org.matrix.msc3401.call.member', { state_key: '_@ben:matrix.test_ECPIP_m.call' })] },
        timeline: {
          events: [
            event('$join', 'org.matrix.msc3401.call.member', { state_key: '_@anna:matrix.test_ECPIP_m.call', content: { device_id: 'ECPIP' } }),
            event('$key', 'io.element.call.encryption_keys'),
            event('$hand', 'm.reaction'),
            event('$emoji', 'io.element.call.reaction'),
            event('$redact', 'm.room.redaction', { redacts: '$hand' }),
            event('$member', 'm.room.member', { state_key: '@cara:matrix.test', content: { membership: 'join' } }),
            event('$text', 'm.room.message', { content: { msgtype: 'm.text', body: 'hello' } }),
            event('$levels', 'm.room.power_levels', { state_key: '' }),
          ],
        },
      },
    })
    const batch = await getMatrixClient().sync('token', 's1')
    const room = batch.rooms[0]!
    expect(room.callEvents?.map((e) => e.event_id)).toEqual(['$gap', '$join', '$key', '$hand', '$emoji', '$redact', '$member'])
    expect(room.callEvents?.every((e) => e.room_id === ROOM)).toBe(true)
    expect(room.callEvents?.find((e) => e.event_id === '$redact')?.redacts).toBe('$hand')
    // the conversation is what it was
    expect(room.events.map((m) => m.eventId)).toEqual(['$text'])
  })

  it('hands on nothing from the first batch of a stream: the window reads the state of that moment itself', async () => {
    syncAnswers({ [ROOM]: { state: { events: [event('$old', 'org.matrix.msc3401.call.member', { state_key: 'k' })] } } })
    const batch = await getMatrixClient().sync('token')
    expect(batch.rooms[0]).not.toHaveProperty('callEvents')
  })

  it('names the rooms the person left, so that a notice of a call there goes away', async () => {
    syncAnswers({}, { [ROOM]: {} })
    expect((await getMatrixClient().sync('token', 's1')).leftRooms).toEqual([ROOM])
  })
})
