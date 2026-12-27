// DELETE /api/messages/rooms/[roomId]/messages/[eventId] (issue 208): a caller deletes their own message with
// their own token; a council or IT admin deletes any message in a room of their customer, as the service
// account, with an audit entry. The route, its helpers and room-admin run for real; only the chat clients, the
// database layer and the audit trail are replaced. No database, no chat server.
import { error } from '@sveltejs/kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'

const h = vi.hoisted(() => ({
  resolveMatrixCreds: vi.fn(),
  getEvent: vi.fn(),
  redactEvent: vi.fn(),
  getEventAsAdmin: vi.fn(),
  redactEventAsAdmin: vi.fn(),
  getPollEndIds: vi.fn(),
  getPollEndIdsAsAdmin: vi.fn(),
  getRoomStateEvent: vi.fn(),
  makeRoomAdmin: vi.fn(),
  removeFilesOf: vi.fn(),
  listOrgUnits: vi.fn(),
  getResource: vi.fn(),
  writeAuditEntry: vi.fn(),
  auditEntryExists: vi.fn(),
  removeAction: vi.fn(),
}))

vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) => (name === 'SYNAPSE_SERVER_NAME' ? 'matrix.test' : undefined),
}))
vi.mock('$lib/server/tenant/context', () => ({
  getTenant: () => ({ id: 'default', slug: 'default' }),
  currentTenantId: () => 'default',
}))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    resolveMatrixCreds: h.resolveMatrixCreds,
    matrix: () => ({
      getMatrixToken: vi.fn(), getEvent: h.getEvent, redactEvent: h.redactEvent, getPollEndIds: h.getPollEndIds,
    }),
  }),
}))
vi.mock('$lib/server/messages/matrix-client', () => ({
  getMatrixClient: () => ({
    getAdminBotUserId: () => '@bot:matrix.test',
    getEventAsAdmin: h.getEventAsAdmin,
    redactEventAsAdmin: h.redactEventAsAdmin,
    getPollEndIdsAsAdmin: h.getPollEndIdsAsAdmin,
    getRoomStateEvent: h.getRoomStateEvent,
  }),
}))
vi.mock('$lib/server/messages/synapse-admin', () => ({
  getSynapseAdmin: () => ({ makeRoomAdmin: h.makeRoomAdmin, removeFilesOf: h.removeFilesOf }),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: vi.fn(), listOrgUnits: h.listOrgUnits, setSubsystemWanted: vi.fn(),
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({
  getResource: h.getResource, enqueueResources: vi.fn(), markResourceOk: vi.fn(),
}))
vi.mock('$lib/server/governance/provisioning/orchestrator', () => ({
  attachSubsystem: vi.fn(), releaseSubsystem: vi.fn(),
}))
vi.mock('$lib/server/db', () => ({ getDb: vi.fn() }))
vi.mock('$lib/server/messages/poll-actions/store', () => ({ remove: h.removeAction }))
vi.mock('$lib/server/audit-db', () => ({
  writeAuditEntry: h.writeAuditEntry, auditEntryExists: h.auditEntryExists,
}))

const { DELETE } = await import('./[roomId]/messages/[eventId]/+server')

const ROOM = '!room1:matrix.test'
// A room no unit of this customer names.
const FOREIGN_ROOM = '!elsewhere:matrix.test'
const EVENT = '$event1:matrix.test'
const BOT = '@bot:matrix.test'
const ME = '@me_40example.org:matrix.test'
const OTHER = '@other_40example.org:matrix.test'
const TOKEN = 'token-of-the-caller'

const MEMBER = { id: 'm-1', roles: [Role.Member], groups: [], email: 'm@example.org', name: 'm' }
const COUNCIL_ADMIN = { id: 'ca-1', roles: [Role.CouncilAdmin], groups: [], email: 'ca@example.org', name: 'ca', signInAt: Math.floor(Date.now() / 1000) }
const IT_ADMIN = { id: 'it-1', roles: [Role.ITAdmin], groups: [], email: 'it@example.org', name: 'it', signInAt: Math.floor(Date.now() / 1000) }

const eventBy = (sender: string, type = 'm.room.message') => ({ sender, type, deleted: false })

// The two shapes a refused chat-server call has in the web app.
const inProcess = (status: number) => new Error(`Matrix GET /_matrix/client/v3/rooms/x → ${status}: refused`)
const fromService = (status: number) =>
  Object.assign(new Error(`[messages-service-client] Leaf returned ${status}: refused`), { status })

/** Marks a room archived by `tenant`, the way getRoomArchiveMarker trusts a marker. */
function archived(roomId: string, tenant = 'default'): void {
  h.getRoomStateEvent.mockImplementation(async (room: string, type: string) => {
    if (room !== roomId) return null
    if (type === 'org.gremion.room.archived') {
      return { sender: BOT, content: { org_unit_id: 'u1', tenant_id: tenant, archived_at: '2026-09-01T00:00:00Z' } }
    }
    return type === 'm.room.create' ? { sender: BOT, content: {} } : null
  })
}

interface Call { user?: unknown; roomId?: string; body?: unknown }

/** Runs the route; a returned Response and a thrown HttpError both become { status, code }. */
async function remove({ user, roomId = ROOM, body }: Call): Promise<{ status: number; code: unknown }> {
  const url = new URL('http://localhost/api/messages/rooms/r/messages/e')
  const request = new Request(url, {
    method: 'DELETE',
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  try {
    const res = await DELETE({
      locals: { user, auth: async () => ({ user, accessToken: 'kc-jwt' }) },
      params: { roomId, eventId: EVENT },
      request,
      url,
    } as never)
    const text = await res.text()
    const parsed = (text ? JSON.parse(text) : {}) as { error?: unknown; message?: unknown }
    return { status: res.status, code: parsed.error ?? parsed.message }
  } catch (e) {
    const err = e as { status?: unknown; body?: { message?: unknown } }
    if (typeof err.status !== 'number') throw e
    return { status: err.status, code: err.body?.message }
  }
}

function expectDeleted(result: { status: number }): void {
  expect(result.status).toBeGreaterThanOrEqual(200)
  expect(result.status).toBeLessThan(300)
}

function expectNothingRedacted(): void {
  expect(h.redactEvent).not.toHaveBeenCalled()
  expect(h.redactEventAsAdmin).not.toHaveBeenCalled()
}

function expectNoServiceAccountUse(): void {
  expect(h.getEventAsAdmin).not.toHaveBeenCalled()
  expect(h.redactEventAsAdmin).not.toHaveBeenCalled()
  expect(h.makeRoomAdmin).not.toHaveBeenCalled()
}

/** Exactly one audit entry, for this caller, naming unit, room, event and outcome, and no text. */
function expectAudit(userId: string, outcome: 'ok' | 'ok-already-gone' | 'failed'): void {
  expect(h.writeAuditEntry).toHaveBeenCalledTimes(1)
  expect(h.writeAuditEntry).toHaveBeenCalledWith(expect.objectContaining({
    userId, field: 'messages.message.delete', newValue: `u1:${ROOM}:${EVENT}:${outcome}`,
  }))
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset()
  h.resolveMatrixCreds.mockResolvedValue({ userId: ME, accessToken: TOKEN })
  h.getEvent.mockResolvedValue(eventBy(OTHER))
  h.redactEvent.mockResolvedValue(undefined)
  h.getEventAsAdmin.mockResolvedValue(eventBy(OTHER))
  h.redactEventAsAdmin.mockResolvedValue(undefined)
  h.getPollEndIds.mockResolvedValue([])
  h.getPollEndIdsAsAdmin.mockResolvedValue([])
  h.getRoomStateEvent.mockResolvedValue(null)
  h.makeRoomAdmin.mockResolvedValue(undefined)
  h.removeFilesOf.mockResolvedValue(0)
  h.listOrgUnits.mockResolvedValue([{ id: 'u1', name: 'Board' }])
  h.getResource.mockImplementation(async (unitId: string) =>
    unitId === 'u1' ? { status: 'ok', external_id: ROOM } : null)
  h.auditEntryExists.mockResolvedValue(false)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('DELETE message: sign-in and chat identity', () => {
  it('401 unauthenticated, nothing is read or redacted', async () => {
    const result = await remove({ user: undefined })

    expect(result.status).toBe(401)
    expect(h.getEvent).not.toHaveBeenCalled()
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })

  it.each([
    ['member', MEMBER, { userId: '', accessToken: '' }],
    ['admin', COUNCIL_ADMIN, { userId: '', accessToken: '' }],
    ['admin without a token', COUNCIL_ADMIN, { userId: ME, accessToken: '' }],
  ])('chat_unavailable for a %s without a chat id and token', async (_name, user, creds) => {
    h.resolveMatrixCreds.mockResolvedValue(creds)

    const result = await remove({ user })

    expect(result.code).toBe('chat_unavailable')
    expect(result.status).toBeGreaterThanOrEqual(500)
    expect(h.getEvent).not.toHaveBeenCalled()
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })
})

describe('DELETE message: a refused chat sign-in', () => {
  // resolveMatrixCreds throws a deliberate refusal (an HttpError) on instead of answering with empty creds.
  const refusal = (status: number): unknown => {
    try {
      error(status, 'a sentence for the user')
    } catch (e) {
      return e
    }
  }

  it.each([503, 403, 401])('chat_unavailable, not the sentence of a %i refusal', async (status) => {
    h.resolveMatrixCreds.mockRejectedValue(refusal(status))

    for (const user of [MEMBER, COUNCIL_ADMIN]) {
      expect(await remove({ user })).toEqual({ status: 503, code: 'chat_unavailable' })
    }
    expect(h.getEvent).not.toHaveBeenCalled()
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })
})

describe('DELETE message: the caller\'s own message', () => {
  it.each(['m.room.message', 'm.room.encrypted'])(
    'is redacted with the caller\'s own token, without an audit entry (%s)',
    async (type) => {
      h.getEvent.mockResolvedValue(eventBy(ME, type))

      expectDeleted(await remove({ user: MEMBER }))

      expect(h.getEvent).toHaveBeenCalledWith(TOKEN, ROOM, EVENT)
      expect(h.redactEvent).toHaveBeenCalledTimes(1)
      expect(h.redactEvent.mock.calls[0]!.slice(0, 3)).toEqual([TOKEN, ROOM, EVENT])
      expectNoServiceAccountUse()
      expect(h.writeAuditEntry).not.toHaveBeenCalled()
    },
  )

  it('takes the reason along with the redaction', async () => {
    h.getEvent.mockResolvedValue(eventBy(ME))

    expectDeleted(await remove({ user: MEMBER, body: { reason: 'typo' } }))

    expect(h.redactEvent).toHaveBeenCalledWith(TOKEN, ROOM, EVENT, 'typo')
  })

  it('takes the same path for an admin: own token, no audit entry', async () => {
    h.getEvent.mockResolvedValue(eventBy(ME))

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.redactEvent).toHaveBeenCalledTimes(1)
    expectNoServiceAccountUse()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it.each(['m.room.member', 'm.reaction', 'm.room.name'])(
    '404 and never redacted when it is not a message (%s)',
    async (type) => {
      h.getEvent.mockResolvedValue(eventBy(ME, type))
      h.getEventAsAdmin.mockResolvedValue(eventBy(ME, type))

      for (const user of [MEMBER, COUNCIL_ADMIN]) {
        expect(await remove({ user })).toEqual({ status: 404, code: 'not_found' })
      }
      expectNothingRedacted()
    },
  )

  it.each([
    [403, 'forbidden', 403, 403],
    [500, 'chat_unavailable', 500, 599],
  ])('a redaction the chat server answers with %i is not a success (%s)', async (status, code, lowest, highest) => {
    h.getEvent.mockResolvedValue(eventBy(ME))

    for (const failure of [inProcess(status), fromService(status)]) {
      h.redactEvent.mockRejectedValueOnce(failure)
      const result = await remove({ user: MEMBER })
      expect(result.code).toBe(code)
      expect(result.status).toBeGreaterThanOrEqual(lowest)
      expect(result.status).toBeLessThanOrEqual(highest)
    }
  })

  it('is deleted in a room whose state the service account may not read (a direct chat)', async () => {
    h.getEvent.mockResolvedValue(eventBy(ME))
    h.getRoomStateEvent.mockRejectedValue(inProcess(403))

    expectDeleted(await remove({ user: MEMBER }))

    expect(h.redactEvent).toHaveBeenCalledTimes(1)
    expectNoServiceAccountUse()
  })

  it('chat_unavailable and nothing redacted when the archive marker cannot be read', async () => {
    h.getEvent.mockResolvedValue(eventBy(ME))
    h.getRoomStateEvent.mockRejectedValue(inProcess(500))

    expect(await remove({ user: MEMBER })).toEqual({ status: 503, code: 'chat_unavailable' })
    expectNothingRedacted()
  })

  it('403 room_archived in an archived room, nothing redacted', async () => {
    h.getEvent.mockResolvedValue(eventBy(ME))
    archived(ROOM)

    expect(await remove({ user: MEMBER })).toEqual({ status: 403, code: 'room_archived' })
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })
})

describe('DELETE message: a caller who is not an admin', () => {
  it('403 forbidden for another person\'s message, nothing redacted', async () => {
    expect(await remove({ user: MEMBER })).toEqual({ status: 403, code: 'forbidden' })
    expectNothingRedacted()
    expectNoServiceAccountUse()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('403 forbidden for another person\'s message in an archived room', async () => {
    archived(ROOM)

    expect(await remove({ user: MEMBER })).toEqual({ status: 403, code: 'forbidden' })
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })

  it.each([
    ['there is no such event', () => h.getEvent.mockResolvedValue(null)],
    ['the read is refused in process', () => h.getEvent.mockRejectedValue(inProcess(403))],
    ['the read is refused by the service', () => h.getEvent.mockRejectedValue(fromService(403))],
  ])('404 when %s', async (_name, arrange) => {
    arrange()

    expect(await remove({ user: MEMBER })).toEqual({ status: 404, code: 'not_found' })
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })

  it('chat_unavailable when the read fails for another reason', async () => {
    h.getEvent.mockRejectedValue(inProcess(500))

    for (const user of [MEMBER, COUNCIL_ADMIN]) {
      const result = await remove({ user })
      expect(result.code).toBe('chat_unavailable')
      expect(result.status).toBeGreaterThanOrEqual(500)
    }
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })
})

describe('DELETE message: moderation by an admin', () => {
  it.each([
    ['council admin', COUNCIL_ADMIN],
    ['IT admin', IT_ADMIN],
  ])('a %s deletes another person\'s message as the service account, audited', async (_name, user) => {
    h.getEvent.mockResolvedValue({ ...eventBy(OTHER), body: 'words of the message' })

    expectDeleted(await remove({ user, body: { reason: 'off topic' } }))

    expect(h.redactEvent).not.toHaveBeenCalled()
    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(1)
    expect(h.redactEventAsAdmin).toHaveBeenCalledWith(ROOM, EVENT, 'off topic')
    expectAudit(user.id, 'ok')
    const entry = JSON.stringify(h.writeAuditEntry.mock.calls)
    expect(entry).not.toContain('off topic')
    expect(entry).not.toContain('words of the message')
  })

  it('deletes an encrypted message too', async () => {
    h.getEvent.mockResolvedValue(eventBy(OTHER, 'm.room.encrypted'))

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(1)
    expectAudit('ca-1', 'ok')
  })

  it.each([
    ['sees nothing', () => h.getEvent.mockResolvedValue(null)],
    ['is refused the read in process', () => h.getEvent.mockRejectedValue(inProcess(403))],
    ['is refused the read by the service', () => h.getEvent.mockRejectedValue(fromService(403))],
  ])('an admin who is not in the room and %s still deletes, audited', async (_name, arrange) => {
    arrange()

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.getEventAsAdmin).toHaveBeenCalledWith(ROOM, EVENT)
    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(1)
    expect(h.redactEventAsAdmin.mock.calls[0]!.slice(0, 2)).toEqual([ROOM, EVENT])
    expect(h.redactEvent).not.toHaveBeenCalled()
    expectAudit('ca-1', 'ok')
  })

  it.each([
    ['another person\'s message', () => h.getEvent.mockResolvedValue(eventBy(OTHER))],
    ['nothing', () => h.getEvent.mockResolvedValue(null)],
    ['a refused read', () => h.getEvent.mockRejectedValue(inProcess(403))],
  ])('404 for a room of another customer (the caller sees %s): the service account is not used', async (_name, arrange) => {
    arrange()

    for (const user of [COUNCIL_ADMIN, IT_ADMIN]) {
      expect(await remove({ user, roomId: FOREIGN_ROOM })).toEqual({ status: 404, code: 'not_found' })
    }
    expectNothingRedacted()
    expectNoServiceAccountUse()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('404 for a room another customer archived', async () => {
    h.getResource.mockResolvedValue(null)
    archived(ROOM, 'someone-else')

    expect(await remove({ user: COUNCIL_ADMIN })).toEqual({ status: 404, code: 'not_found' })
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })

  it.each([
    ['another person\'s', OTHER],
    ['their own', ME],
  ])('in an archived room deletes %s message as the service account, audited', async (_name, sender) => {
    h.getEvent.mockResolvedValue(eventBy(sender))
    h.getResource.mockResolvedValue(null) // the archive detached the room; its marker names the unit
    archived(ROOM)

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.redactEvent).not.toHaveBeenCalled()
    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(1)
    expectAudit('ca-1', 'ok')
  })

  it.each([
    ['is unknown', () => h.getEventAsAdmin.mockResolvedValue(null)],
    ['stays refused to the service account', () => h.getEventAsAdmin.mockRejectedValue(inProcess(403))],
  ])('404 when the event %s', async (_name, arrange) => {
    h.getEvent.mockResolvedValue(null)
    arrange()

    expect(await remove({ user: COUNCIL_ADMIN })).toEqual({ status: 404, code: 'not_found' })
    expect(h.getEventAsAdmin).toHaveBeenCalled()
    expectNothingRedacted()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('404 for an event that is not a message, however it was read, and never redacted', async () => {
    h.getEvent.mockResolvedValueOnce(eventBy(OTHER, 'm.room.member'))
    expect(await remove({ user: COUNCIL_ADMIN })).toEqual({ status: 404, code: 'not_found' })

    h.getEvent.mockResolvedValueOnce(null)
    h.getEventAsAdmin.mockResolvedValueOnce(eventBy(OTHER, 'm.room.power_levels'))
    expect(await remove({ user: COUNCIL_ADMIN })).toEqual({ status: 404, code: 'not_found' })

    expectNothingRedacted()
  })

  it('chat_unavailable when the service account cannot read for another reason', async () => {
    h.getEvent.mockResolvedValue(null)
    h.getEventAsAdmin.mockRejectedValue(inProcess(500))

    const result = await remove({ user: COUNCIL_ADMIN })

    expect(result.code).toBe('chat_unavailable')
    expect(result.status).toBeGreaterThanOrEqual(500)
    expectNothingRedacted()
  })
})

describe('DELETE message: an audit entry that cannot be written', () => {
  it('answers deleted_audit_owed: the message is deleted, and one log line names what the entry needs', async () => {
    h.writeAuditEntry.mockRejectedValue(new Error('no database'))

    const result = await remove({ user: COUNCIL_ADMIN, body: { reason: 'off topic' } })

    expect(result).toEqual({ status: 500, code: 'deleted_audit_owed' })
    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(1)
    expect(vi.mocked(console.error).mock.calls).toHaveLength(1)
    const line = JSON.stringify(vi.mocked(console.error).mock.calls)
    for (const part of ['u1', ROOM, EVENT, 'ca-1']) expect(line).toContain(part)
    expect(line).not.toContain('off topic')
  })
})

describe('DELETE message: a message that is deleted already', () => {
  const gone = { ...eventBy(OTHER), deleted: true }

  it.each([
    ['the caller\'s own read', () => h.getEvent.mockResolvedValue(gone)],
    ['the service account\'s read', () => {
      h.getEvent.mockResolvedValue(null)
      h.getEventAsAdmin.mockResolvedValue(gone)
    }],
  ])('is answered as deleted without a second redaction or audit entry (%s)', async (_name, arrange) => {
    arrange()
    h.auditEntryExists.mockResolvedValue(true)

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.auditEntryExists).toHaveBeenCalledWith('messages.message.delete', `u1:${ROOM}:${EVENT}:ok`)
    expectNothingRedacted()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it.each<[what: string, redactedBy: Record<string, unknown>]>([
    ['the service account deleted it', { redactedBy: BOT }],
    ['the chat server does not say who deleted it', {}],
  ])('gets the audit entry that is missing when %s', async (_what, redactedBy) => {
    h.getEvent.mockResolvedValue({ ...gone, ...redactedBy })

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.redactEventAsAdmin).not.toHaveBeenCalled()
    expectAudit('ca-1', 'ok')
  })

  it.each([
    ['the caller\'s own read', () => h.getEvent.mockResolvedValue({ ...gone, redactedBy: OTHER })],
    ['the service account\'s read', () => {
      h.getEvent.mockResolvedValue(null)
      h.getEventAsAdmin.mockResolvedValue({ ...gone, redactedBy: OTHER })
    }],
  ])('has an outcome of its own when its author deleted it (%s)', async (_name, arrange) => {
    arrange()

    const result = await remove({ user: COUNCIL_ADMIN })

    expect(result.status).toBe(200)
    expectNothingRedacted()
    expectAudit('ca-1', 'ok-already-gone')
  })

  it('writes that entry once', async () => {
    h.getEvent.mockResolvedValue({ ...gone, redactedBy: OTHER })
    h.auditEntryExists.mockResolvedValue(true)

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.auditEntryExists).toHaveBeenCalledWith('messages.message.delete', `u1:${ROOM}:${EVENT}:ok-already-gone`)
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('answers deleted_audit_owed when the audit trail cannot be read', async () => {
    h.getEvent.mockResolvedValue(gone)
    h.auditEntryExists.mockRejectedValue(new Error('no database'))

    expect(await remove({ user: COUNCIL_ADMIN })).toEqual({ status: 500, code: 'deleted_audit_owed' })
    expectNothingRedacted()
  })
})

describe('DELETE message: a room whose unit cannot be read', () => {
  const down = () => new Error('no database')

  it.each([
    ['the units', () => h.listOrgUnits.mockRejectedValue(down())],
    ['the ledger', () => h.getResource.mockRejectedValue(down())],
    ['the archive marker', () => {
      h.getResource.mockResolvedValue(null)
      h.getRoomStateEvent.mockRejectedValue(inProcess(500))
    }],
  ])('503 and one log line that names the room, not 404, when %s cannot be read', async (_name, arrange) => {
    arrange()

    expect(await remove({ user: COUNCIL_ADMIN })).toEqual({ status: 503, code: 'chat_unavailable' })
    expect(vi.mocked(console.error).mock.calls).toHaveLength(1)
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain(ROOM)
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })

  it('503, not 404, when the records behind an unstamped archive marker cannot be read', async () => {
    h.getResource.mockResolvedValue(null)
    h.getRoomStateEvent.mockImplementation(async (_room: string, type: string) => ({
      sender: BOT, content: type === 'm.room.create' ? {} : { org_unit_id: 'u1', archived_at: '2026-09-01T00:00:00Z' },
    }))
    h.auditEntryExists.mockRejectedValue(down())

    expect(await remove({ user: COUNCIL_ADMIN })).toEqual({ status: 503, code: 'chat_unavailable' })
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain(ROOM)
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })

  it('404 when the marker read is refused: the service account is not in the room, so no unit has it', async () => {
    h.getRoomStateEvent.mockRejectedValue(inProcess(403))

    expect(await remove({ user: COUNCIL_ADMIN, roomId: FOREIGN_ROOM })).toEqual({ status: 404, code: 'not_found' })
    expectNothingRedacted()
    expectNoServiceAccountUse()
  })

  it('deletes where one unit matches, whatever another unit\'s ledger read did', async () => {
    h.listOrgUnits.mockResolvedValue([{ id: 'u0', name: 'Other' }, { id: 'u1', name: 'Board' }])
    h.getResource.mockImplementation(async (unitId: string) => {
      if (unitId === 'u0') throw down()
      return { status: 'ok', external_id: ROOM }
    })

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(1)
    expectAudit('ca-1', 'ok')
  })
})

describe('DELETE message: a poll', () => {
  const START = 'org.matrix.msc3381.poll.start'

  it('an own poll is deleted with the caller\'s own token', async () => {
    h.getEvent.mockResolvedValue(eventBy(ME, START))

    const result = await remove({ user: MEMBER })

    expect(result.status).toBeLessThan(300)
    expect(h.redactEvent).toHaveBeenCalledTimes(1)
    expect(h.redactEvent.mock.calls[0]!.slice(0, 3)).toEqual([TOKEN, ROOM, EVENT])
    expectNoServiceAccountUse()
  })

  it('an admin deletes another person\'s poll as the service account, audited', async () => {
    h.getEvent.mockResolvedValue(eventBy(OTHER, START))

    const result = await remove({ user: COUNCIL_ADMIN })

    expect(result.status).toBeLessThan(300)
    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(1)
    expectAudit('ca-1', 'ok')
  })

  it.each(['org.matrix.msc3381.poll.response', 'org.matrix.msc3381.poll.end'])(
    '404 and never redacted for a vote or an end (%s)',
    async (type) => {
      h.getEvent.mockResolvedValue(eventBy(ME, type))
      h.getEventAsAdmin.mockResolvedValue(eventBy(ME, type))

      for (const user of [MEMBER, COUNCIL_ADMIN]) {
        expect(await remove({ user })).toEqual({ status: 404, code: 'not_found' })
      }
      expectNothingRedacted()
    },
  )
})

describe('DELETE message: the service account takes the power it needs, once', () => {
  it('for the redaction', async () => {
    h.redactEventAsAdmin.mockRejectedValueOnce(inProcess(403))

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.makeRoomAdmin).toHaveBeenCalledTimes(1)
    expect(h.makeRoomAdmin).toHaveBeenCalledWith(ROOM, BOT)
    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(2)
    expectAudit('ca-1', 'ok')
  })

  it('for the read', async () => {
    h.getEvent.mockResolvedValue(null)
    h.getEventAsAdmin.mockRejectedValueOnce(inProcess(403))

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.makeRoomAdmin).toHaveBeenCalledTimes(1)
    expect(h.getEventAsAdmin).toHaveBeenCalledTimes(2)
    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(1)
    expectAudit('ca-1', 'ok')
  })

  it('a second refusal is not a success and is audited as failed', async () => {
    h.redactEventAsAdmin.mockRejectedValue(inProcess(403))

    const result = await remove({ user: COUNCIL_ADMIN })

    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(h.makeRoomAdmin).toHaveBeenCalledTimes(1)
    expect(h.redactEventAsAdmin).toHaveBeenCalledTimes(2)
    expectAudit('ca-1', 'failed')
  })

  it('a chat-server failure is chat_unavailable and audited as failed', async () => {
    h.redactEventAsAdmin.mockRejectedValue(inProcess(500))

    const result = await remove({ user: COUNCIL_ADMIN })

    expect(result.code).toBe('chat_unavailable')
    expect(result.status).toBeGreaterThanOrEqual(500)
    expect(h.makeRoomAdmin).not.toHaveBeenCalled()
    expectAudit('ca-1', 'failed')
  })
})

describe('DELETE message: the reason', () => {
  it('accepts 200 characters', async () => {
    h.getEvent.mockResolvedValue(eventBy(ME))
    const reason = 'r'.repeat(200)

    expectDeleted(await remove({ user: MEMBER, body: { reason } }))

    expect(h.redactEvent).toHaveBeenCalledWith(TOKEN, ROOM, EVENT, reason)
  })

  it.each([
    ['own message', MEMBER, ME],
    ['moderation', COUNCIL_ADMIN, OTHER],
  ])('refuses 201 characters and redacts nothing (%s)', async (_name, user, sender) => {
    h.getEvent.mockResolvedValue(eventBy(sender))

    const result = await remove({ user, body: { reason: 'r'.repeat(201) } })

    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(result.status).toBeLessThan(500)
    expectNothingRedacted()
  })
})

describe('DELETE message: the files of the message', () => {
  const file = (id: string) => ({ mxc: `mxc://matrix.test/${id}`, name: `${id}.png`, type: 'image/png', view: 'image' })
  const withFiles = (sender: string, ...ids: string[]) => ({ ...eventBy(sender), files: ids.map(file) })
  const mxc = (id: string) => `mxc://matrix.test/${id}`

  /** The chat server's files by id and uploader; the fake removes a file only for the one who uploaded it, as the
   *  admin client does. */
  function stored(uploaders: Record<string, string>): Map<string, string> {
    const files = new Map(Object.entries(uploaders).map(([id, user]) => [mxc(id), user]))
    h.removeFilesOf.mockImplementation(async (sender: string, mxcs: string[]) => {
      for (const address of mxcs) if (files.get(address) === sender) files.delete(address)
      return 0
    })
    return files
  }

  const after = (later: ReturnType<typeof vi.fn>, earlier: ReturnType<typeof vi.fn>) =>
    expect(later.mock.invocationCallOrder[0]!).toBeGreaterThan(earlier.mock.invocationCallOrder[0]!)

  it('of an own photo go after it is redacted', async () => {
    h.getEvent.mockResolvedValue(withFiles(ME, 'photo'))
    const files = stored({ photo: ME })

    expectDeleted(await remove({ user: MEMBER }))

    expect(h.removeFilesOf.mock.calls).toEqual([[ME, [mxc('photo')], expect.any(Function)]])
    after(h.removeFilesOf, h.redactEvent)
    expect(files.size).toBe(0)
  })

  it('of a group deleted by an admin go for the sender of the message, not for the admin', async () => {
    h.getEvent.mockResolvedValue(withFiles(OTHER, 'a', 'b', 'c'))
    const files = stored({ a: OTHER, b: OTHER, c: OTHER })

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.removeFilesOf.mock.calls).toEqual([[OTHER, [mxc('a'), mxc('b'), mxc('c')], expect.any(Function)]])
    after(h.removeFilesOf, h.redactEventAsAdmin)
    expect(files.size).toBe(0)
    expectAudit('ca-1', 'ok')
  })

  it('are read as the service account when the admin is not in the room', async () => {
    h.getEvent.mockResolvedValue(null)
    h.getEventAsAdmin.mockResolvedValue(withFiles(OTHER, 'a'))

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.removeFilesOf.mock.calls).toEqual([[OTHER, [mxc('a')], expect.any(Function)]])
    after(h.removeFilesOf, h.redactEventAsAdmin)
  })

  it('go with an own message in an archived room, deleted by an admin', async () => {
    h.getEvent.mockResolvedValue(withFiles(ME, 'a'))
    h.getResource.mockResolvedValue(null)
    archived(ROOM)

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.removeFilesOf.mock.calls).toEqual([[ME, [mxc('a')], expect.any(Function)]])
  })

  it('stays when another person uploaded it; the message goes', async () => {
    h.getEvent.mockResolvedValue(withFiles(ME, 'theirs'))
    const files = stored({ theirs: OTHER })

    expectDeleted(await remove({ user: MEMBER }))

    expect(h.redactEvent).toHaveBeenCalledTimes(1)
    expect(h.removeFilesOf.mock.calls).toEqual([[ME, [mxc('theirs')], expect.any(Function)]])
    expect(files.size).toBe(1)
  })

  it.each([
    ['their own message', MEMBER, ME],
    ['moderation', COUNCIL_ADMIN, OTHER],
  ])('that cannot be removed leave the message deleted, with one log line (%s)', async (_name, user, sender) => {
    const stays = async (_sender: string, mxcs: string[], onFailure: (error: unknown, mxc: string) => void) => {
      for (const address of mxcs) onFailure(new Error('down'), address)
      return mxcs.length
    }
    for (const fail of [() => h.removeFilesOf.mockImplementation(stays), () => h.removeFilesOf.mockRejectedValue(new Error('down'))]) {
      fail()
      vi.mocked(console.error).mockClear()
      h.getEvent.mockResolvedValue(withFiles(sender, 'a'))

      // The pauses between the tries are skipped.
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      let answered = false
      const answer = remove({ user }).finally(() => (answered = true))
      while (!answered) await vi.advanceTimersByTimeAsync(100)
      vi.useRealTimers()
      expectDeleted(await answer)

      const lines = vi.mocked(console.error).mock.calls.map((args) => args.map(String).join(' '))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(ROOM)
      expect(lines[0]).toMatch(/media ids: a$/)
      expect(lines[0]).not.toMatch(/mxc|example\.org|a\.png/)
    }
  })

  it.each([
    ['their own message', MEMBER, ME],
    ['moderation', COUNCIL_ADMIN, OTHER],
  ])('are not touched when the redaction fails (%s)', async (_name, user, sender) => {
    h.getEvent.mockResolvedValue(withFiles(sender, 'a'))
    h.redactEvent.mockRejectedValue(inProcess(500))
    h.redactEventAsAdmin.mockRejectedValue(inProcess(500))

    expect((await remove({ user })).status).toBe(503)
    expect(h.removeFilesOf).not.toHaveBeenCalled()
  })

  it('go also when the audit entry cannot be written', async () => {
    h.getEvent.mockResolvedValue(withFiles(OTHER, 'a'))
    h.writeAuditEntry.mockRejectedValue(new Error('no database'))

    await remove({ user: COUNCIL_ADMIN })

    expect(h.removeFilesOf.mock.calls).toEqual([[OTHER, [mxc('a')], expect.any(Function)]])
  })

  it.each([
    ['their own message', MEMBER, ME],
    ['moderation', COUNCIL_ADMIN, OTHER],
  ])('cause no request for a message without files (%s)', async (_name, user, sender) => {
    h.getEvent.mockResolvedValue(eventBy(sender))

    expectDeleted(await remove({ user }))

    expect(h.removeFilesOf).not.toHaveBeenCalled()
  })

  it('are not touched for a caller who may not delete the message', async () => {
    h.getEvent.mockResolvedValue(withFiles(OTHER, 'a'))

    expect((await remove({ user: MEMBER })).status).toBe(403)
    expect(h.removeFilesOf).not.toHaveBeenCalled()
  })
})

describe('DELETE message: the ends of a poll', () => {
  const START = 'org.matrix.msc3381.poll.start'
  const FIRST_END = '$end1:matrix.test'
  const SECOND_END = '$end2:matrix.test'
  const pollBy = (sender: string) => ({ ...eventBy(sender), type: START })
  /** The redacted ids in the order of the calls. */
  const own = () => h.redactEvent.mock.calls.map((call) => call[2] as string)
  const moderated = () => h.redactEventAsAdmin.mock.calls.map((call) => call[1] as string)
  const lines = () => vi.mocked(console.error).mock.calls.map((args) => args.map(String).join(' '))

  beforeEach(() => {
    h.getPollEndIds.mockResolvedValue([FIRST_END, SECOND_END])
    h.getPollEndIdsAsAdmin.mockResolvedValue([FIRST_END, SECOND_END])
  })

  it('are redacted after the start of an own poll, with the caller\'s own token', async () => {
    h.getEvent.mockResolvedValue(pollBy(ME))

    expectDeleted(await remove({ user: MEMBER }))

    expect(h.getPollEndIds).toHaveBeenCalledWith(TOKEN, ROOM, EVENT)
    expect(own()).toEqual([EVENT, FIRST_END, SECOND_END])
    expect(h.redactEvent.mock.calls.map((call) => call[0])).toEqual([TOKEN, TOKEN, TOKEN])
    expectNoServiceAccountUse()
    expect(h.getPollEndIdsAsAdmin).not.toHaveBeenCalled()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('are redacted as the service account for an admin\'s deletion, which stays one audit entry', async () => {
    h.getEvent.mockResolvedValue(pollBy(OTHER))

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.getPollEndIdsAsAdmin).toHaveBeenCalledWith(ROOM, EVENT)
    expect(moderated()).toEqual([EVENT, FIRST_END, SECOND_END])
    expect(h.redactEvent).not.toHaveBeenCalled()
    expect(h.getPollEndIds).not.toHaveBeenCalled()
    expectAudit('ca-1', 'ok')
  })

  it.each([
    ['the caller\'s own', MEMBER, ME, h.redactEvent],
    ['an admin\'s', COUNCIL_ADMIN, OTHER, h.redactEventAsAdmin],
  ])('are not touched when the start cannot be redacted (%s deletion)', async (_name, user, sender, redact) => {
    h.getEvent.mockResolvedValue(pollBy(sender))
    redact.mockRejectedValue(inProcess(500))

    expect((await remove({ user })).status).toBe(503)

    expect(redact).toHaveBeenCalledTimes(1)
    expect(h.getPollEndIds).not.toHaveBeenCalled()
    expect(h.getPollEndIdsAsAdmin).not.toHaveBeenCalled()
  })

  it.each([
    ['the caller\'s own', MEMBER, ME, h.redactEvent, h.getPollEndIds],
    ['an admin\'s', COUNCIL_ADMIN, OTHER, h.redactEventAsAdmin, h.getPollEndIdsAsAdmin],
  ])('that cannot be redacted leave the poll deleted, with one log line (%s deletion)', async (_name, user, sender, redact, read) => {
    h.getEvent.mockResolvedValue(pollBy(sender))
    const failing: [() => void, string][] = [
      [() => redact.mockImplementation(async (...args: unknown[]) => {
        if (args.includes(FIRST_END) || args.includes(SECOND_END)) throw inProcess(403)
      }), '2 end(s) could not be redacted (403)'],
      [() => read.mockRejectedValue(new Error(`no ${EVENT} of ${sender}`)), 'the ends could not be read (Error)'],
    ]
    for (const [fail, said] of failing) {
      fail()
      vi.mocked(console.error).mockClear()
      redact.mockClear()

      expectDeleted(await remove({ user }))

      expect(lines()).toHaveLength(1)
      expect(lines()[0]).toContain(ROOM)
      expect(lines()[0]).toContain(said)
      expect(lines()[0]).not.toMatch(/\$|example\.org|ca-1|m-1/)
    }
  })

  it('are all tried when one of them fails', async () => {
    h.getEvent.mockResolvedValue(pollBy(ME))
    h.redactEvent.mockImplementation(async (_token: string, _room: string, id: string) => {
      if (id === FIRST_END) throw inProcess(500)
    })

    expectDeleted(await remove({ user: MEMBER }))

    expect(own()).toEqual([EVENT, FIRST_END, SECOND_END])
  })

  it('that are left go with a repeated deletion, without a second audit entry', async () => {
    h.getEvent.mockResolvedValue({ ...pollBy(OTHER), deleted: true, redactedBy: BOT })
    h.auditEntryExists.mockResolvedValue(true)

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(moderated()).toEqual([FIRST_END, SECOND_END])
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('that are left go when the creator sends the deletion again, without a second redaction of the start', async () => {
    h.getEvent.mockResolvedValue({ ...pollBy(ME), deleted: true, redactedBy: ME })

    expectDeleted(await remove({ user: MEMBER }))

    expect(own()).toEqual([FIRST_END, SECOND_END])
    expectNoServiceAccountUse()
  })

  it('go also when the audit entry cannot be written', async () => {
    h.getEvent.mockResolvedValue(pollBy(OTHER))
    h.writeAuditEntry.mockRejectedValue(new Error('no database'))

    expect(await remove({ user: COUNCIL_ADMIN })).toEqual({ status: 500, code: 'deleted_audit_owed' })

    expect(moderated()).toEqual([EVENT, FIRST_END, SECOND_END])
  })

  it('are read and redacted after the service account takes the power a refusal asks for', async () => {
    h.getEvent.mockResolvedValue({ ...pollBy(OTHER), deleted: true, redactedBy: BOT })
    h.getPollEndIdsAsAdmin.mockRejectedValueOnce(inProcess(403))
    h.redactEventAsAdmin.mockRejectedValueOnce(inProcess(403))

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.makeRoomAdmin).toHaveBeenCalledTimes(2)
    expect(moderated()).toEqual([FIRST_END, FIRST_END, SECOND_END])
  })

  it.each([
    ['their own message', MEMBER, ME],
    ['moderation', COUNCIL_ADMIN, OTHER],
  ])('are not asked for when a message is deleted that is no poll (%s)', async (_name, user, sender) => {
    h.getEvent.mockResolvedValue(eventBy(sender))

    expectDeleted(await remove({ user }))

    expect(h.getPollEndIds).not.toHaveBeenCalled()
    expect(h.getPollEndIdsAsAdmin).not.toHaveBeenCalled()
  })
})

// A poll whose result does something has a row that waits for the job; a deleted poll must lose it.
describe('DELETE message: the waiting row of a poll', () => {
  const pollBy = (sender: string) => ({ ...eventBy(sender), type: 'org.matrix.msc3381.poll.start' })

  it.each([
    ['an own poll', MEMBER, ME],
    ['a poll deleted by an admin', COUNCIL_ADMIN, OTHER],
  ])('goes with %s', async (_name, user, sender) => {
    h.getEvent.mockResolvedValue(pollBy(sender))
    h.getEventAsAdmin.mockResolvedValue(pollBy(sender))

    expectDeleted(await remove({ user }))

    expect(h.removeAction.mock.calls).toEqual([[ROOM, EVENT]])
  })

  // the admin does not see into the room with their own token, so what was deleted is not known here
  it('is looked for when an admin deletes what they cannot read themselves', async () => {
    h.getEvent.mockResolvedValue(null)
    h.getEventAsAdmin.mockResolvedValue(pollBy(OTHER))

    expectDeleted(await remove({ user: COUNCIL_ADMIN }))

    expect(h.removeAction.mock.calls).toEqual([[ROOM, EVENT]])
  })

  it.each([
    ['their own message', MEMBER, ME],
    ['moderation', COUNCIL_ADMIN, OTHER],
  ])('is not looked for when a message is deleted that is no poll (%s)', async (_name, user, sender) => {
    h.getEvent.mockResolvedValue(eventBy(sender))

    expectDeleted(await remove({ user }))

    expect(h.removeAction).not.toHaveBeenCalled()
  })

  it('stays when the poll is not deleted', async () => {
    h.getEvent.mockResolvedValue(pollBy(ME))
    h.redactEvent.mockRejectedValue(new Error('down'))

    await remove({ user: MEMBER })

    expect(h.removeAction).not.toHaveBeenCalled()
  })

  it('that cannot be removed leaves the poll deleted', async () => {
    h.getEvent.mockResolvedValue(pollBy(ME))
    h.removeAction.mockRejectedValue(new Error('no table'))

    const result = await remove({ user: MEMBER })

    expect(result.status).toBe(200)
    expect(h.removeAction).toHaveBeenCalledTimes(1)
  })
})
