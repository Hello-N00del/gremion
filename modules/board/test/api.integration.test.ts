// modules/board/test/api.integration.test.ts
//
// Integration tests for src/http/routes.ts. Each test drives the leaf built by
// the shipped factory buildApp(env), backed by a REAL (tenant, board) database
// t_<hex32>__board of fixture tenant A on an EPHEMERAL, isolated Postgres
// (BOARD_TEST_PG_URL), migrated with the one runner. A fail-closed guard refuses
// to run unless the host is localhost/127.0.0.1 on a non-5432 port — a test run
// can NEVER touch the live staging stack.
import http from 'node:http'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { buildApp, type BoardApp } from '../src/app.ts'
import { createBoard, createCard, createStack, type Sql } from '../src/store/index.ts'
import { connectAdmin, dropScratchDb, provisionDb, scratchServerUrl, tenantBoardDb, type ScratchSql } from './support/scratch-pg.ts'
import { TENANT_A, TENANT_B } from './support/tenants.ts'

const TEST_SECRET = 'test-board-secret-123'

// -- HTTP helpers -------------------------------------------------------------

// A fixed canonical UUIDv7 fixture tenant: the guard refuses any other id shape.
const TENANT = TENANT_A

// org_unit_id / stack_id columns are UUID (mirrors the kernel 034 schema), so
// fixtures MUST use real UUIDs, not readable slugs.
const OU1 = '11111111-1111-1111-1111-111111111111'
const OU2 = '22222222-2222-2222-2222-222222222222'
const MISSING_UUID = '00000000-0000-0000-0000-000000000000'

function guardHeaders(): Record<string, string> {
  return {
    'x-internal-auth': TEST_SECRET,
    'x-tenant-id': TENANT.id,
    'x-tenant-slug': TENANT.slug,
    'content-type': 'application/json',
  }
}

interface FetchResult {
  status: number
  body: unknown
}

async function callServer(
  srv: http.Server,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<FetchResult> {
  const addr = srv.address()
  if (!addr || typeof addr === 'string') throw new Error('server not listening')
  const port = addr.port
  return new Promise<FetchResult>((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          ...headers,
          ...(payload !== undefined ? { 'content-length': Buffer.byteLength(payload).toString() } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf-8')
          let parsed: unknown
          try {
            parsed = JSON.parse(raw)
          } catch {
            parsed = raw
          }
          resolve({ status: res.statusCode ?? 0, body: parsed })
        })
      },
    )
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

// -- setup --------------------------------------------------------------------

let admin: ScratchSql
let sql: Sql
let server: http.Server
let app: BoardApp

beforeAll(async () => {
  admin = connectAdmin()
  await provisionDb(admin, tenantBoardDb(TENANT.id))

  // The leaf is built ONLY through the shipped factory; the suite seeds
  // through the exact store function buildApp hands to the routes.
  app = buildApp({ GREMION_BOARD_PG_URL: scratchServerUrl(), INTERNAL_BOARD_SECRET: TEST_SECRET })
  const r = await app.storeFor(TENANT)
  if (typeof r !== 'function') throw new Error(`[api] app.storeFor(A) refused: ${JSON.stringify(r)}`)
  sql = r
  server = app.server
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
})

afterAll(async () => {
  await app?.close()
  if (admin) {
    await dropScratchDb(admin, tenantBoardDb(TENANT.id))
    await admin.end({ timeout: 5 })
  }
})

beforeEach(async () => {
  await sql`DELETE FROM card`
  await sql`DELETE FROM stack`
  await sql`DELETE FROM board`
})

// -- /healthz (guard-exempt) --------------------------------------------------

describe('GET /healthz', () => {
  it('returns 200 without any auth headers', async () => {
    const r = await callServer(server, 'GET', '/healthz', {})
    expect(r.status).toBe(200)
    expect((r.body as Record<string, unknown>)['status']).toBe('ok')
  })
})

// -- guard --------------------------------------------------------------------

describe('guard', () => {
  it('returns 403 without x-internal-auth', async () => {
    const r = await callServer(server, 'GET', '/api/v1/boards', { 'x-tenant-id': TENANT.id, 'x-tenant-slug': TENANT.slug })
    expect(r.status).toBe(403)
  })
  it('returns 400 with missing x-tenant-id', async () => {
    const r = await callServer(server, 'GET', '/api/v1/boards', { 'x-internal-auth': TEST_SECRET, 'x-tenant-slug': TENANT.slug })
    expect(r.status).toBe(400)
  })
})

// -- boards -------------------------------------------------------------------

describe('GET /api/v1/boards', () => {
  it('returns only boards in the requested org-unit scope', async () => {
    await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    await createBoard(sql, { orgUnitId: OU2, name: 'Other' })
    const r = await callServer(server, 'GET', `/api/v1/boards?orgUnitId=${OU1}`, guardHeaders())
    expect(r.status).toBe(200)
    const data = (r.body as { data: { org_unit_id: string }[] }).data
    expect(data).toHaveLength(1)
    expect(data[0]!.org_unit_id).toBe(OU1)
  })

  it('returns [] when no org-unit scope is passed', async () => {
    await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const r = await callServer(server, 'GET', '/api/v1/boards', guardHeaders())
    expect(r.status).toBe(200)
    expect((r.body as { data: unknown[] }).data).toEqual([])
  })
})

describe('GET /api/v1/boards/:id', () => {
  it('returns a board by id', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const r = await callServer(server, 'GET', `/api/v1/boards/${b.id}`, guardHeaders())
    expect(r.status).toBe(200)
    expect((r.body as { id: string }).id).toBe(b.id)
  })
  it('returns 404 for an unknown board', async () => {
    const r = await callServer(server, 'GET', '/api/v1/boards/00000000-0000-0000-0000-000000000000', guardHeaders())
    expect(r.status).toBe(404)
  })
})

describe('GET /api/v1/boards/:id/deck', () => {
  it('returns board + stacks + cards', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), { stackId: s.id, title: 'Card A', createdBy: 'u1' })
    const r = await callServer(server, 'GET', `/api/v1/boards/${b.id}/deck`, guardHeaders())
    expect(r.status).toBe(200)
    const deck = r.body as { board: { id: string }; stacks: unknown[]; cards: unknown[] }
    expect(deck.board.id).toBe(b.id)
    expect(deck.stacks).toHaveLength(1)
    expect(deck.cards).toHaveLength(1)
  })
  it('returns 404 for an unknown board deck', async () => {
    const r = await callServer(server, 'GET', '/api/v1/boards/00000000-0000-0000-0000-000000000000/deck', guardHeaders())
    expect(r.status).toBe(404)
  })
})

// -- cards --------------------------------------------------------------------

describe('POST /api/v1/cards', () => {
  it('creates a card and returns 201', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const r = await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), { stackId: s.id, title: 'Neu', createdBy: 'u1' })
    expect(r.status).toBe(201)
    expect((r.body as { title: string }).title).toBe('Neu')
  })
  it('returns 400 on a missing title', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const r = await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), { stackId: s.id })
    expect(r.status).toBe(400)
  })
})

describe('where a new card lands in its stack', () => {
  const post = (body: Record<string, unknown>) =>
    callServer(server, 'POST', '/api/v1/cards', guardHeaders(), { createdBy: 'u1', ...body })
  const deckTitles = async (boardId: string, stackId: string): Promise<string[]> => {
    const r = await callServer(server, 'GET', `/api/v1/boards/${boardId}/deck`, guardHeaders())
    const cards = (r.body as { cards: { title: string; stack_id: string }[] }).cards
    return cards.filter((c) => c.stack_id === stackId).map((c) => c.title)
  }

  it('puts a card created without an order after the cards already there, and leaves theirs alone', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    await createCard(sql, { stackId: s.id, title: 'A', order: 0 })
    await createCard(sql, { stackId: s.id, title: 'B', order: 1 })
    await createCard(sql, { stackId: s.id, title: 'C', order: 5 })
    const r = await post({ stackId: s.id, title: 'Neu' })
    expect(r.status).toBe(201)
    expect((r.body as { sort_order: number }).sort_order).toBe(6)
    expect(await deckTitles(b.id, s.id)).toEqual(['A', 'B', 'C', 'Neu'])
    const old = await sql<{ title: string; sort_order: number }[]>`SELECT title, sort_order FROM card WHERE title <> 'Neu' ORDER BY title`
    expect(old.map((c) => c.sort_order)).toEqual([0, 1, 5])
  })

  it('keeps adding at the end card after card, and counts each stack on its own', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s1 = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const s2 = await createStack(sql, { boardId: b.id, name: 'Done', order: 1 })
    for (const title of ['1', '2', '3']) await post({ stackId: s1.id, title })
    const first = await post({ stackId: s2.id, title: 'x' })
    expect((first.body as { sort_order: number }).sort_order).toBe(0)
    expect(await deckTitles(b.id, s1.id)).toEqual(['1', '2', '3'])
  })

  it('still honours an order the caller names', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    await createCard(sql, { stackId: s.id, title: 'A', order: 3 })
    const r = await post({ stackId: s.id, title: 'Vorn', order: 0 })
    expect((r.body as { sort_order: number }).sort_order).toBe(0)
  })
})

describe('PATCH /api/v1/cards/:id (the card edit)', () => {
  async function seedCard(): Promise<string> {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const created = await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), {
      stackId: s.id,
      title: 'Alt',
      description: 'Beschreibung',
      dueDate: '2026-12-01',
      createdBy: 'u1',
    })
    return (created.body as { id: string }).id
  }

  it('changes only the fields the patch names and answers the card', async () => {
    const cardId = await seedCard()
    const r = await callServer(server, 'PATCH', `/api/v1/cards/${cardId}`, guardHeaders(), { title: 'Neu', dueDate: null })
    expect(r.status).toBe(200)
    const card = r.body as { title: string; description: string | null; due_date: string | null }
    expect(card.title).toBe('Neu')
    expect(card.description).toBe('Beschreibung')
    expect(card.due_date).toBeNull()
  })

  it('returns 404 for an unknown card', async () => {
    const r = await callServer(server, 'PATCH', `/api/v1/cards/${MISSING_UUID}`, guardHeaders(), { title: 'x' })
    expect(r.status).toBe(404)
  })

  it('returns 400 for an empty title', async () => {
    const cardId = await seedCard()
    const r = await callServer(server, 'PATCH', `/api/v1/cards/${cardId}`, guardHeaders(), { title: '' })
    expect(r.status).toBe(400)
  })
})

describe('DELETE /api/v1/cards/:id (the card delete)', () => {
  async function seedCards(): Promise<{ keep: string; drop: string; boardId: string }> {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const keep = await createCard(sql, { stackId: s.id, title: 'Bleibt', createdBy: 'u1' })
    const drop = await createCard(sql, { stackId: s.id, title: 'Weg', createdBy: 'u1' })
    return { keep: keep.id, drop: drop.id, boardId: b.id }
  }

  it('deletes exactly the named card and answers 200', async () => {
    const { keep, drop, boardId } = await seedCards()
    const r = await callServer(server, 'DELETE', `/api/v1/cards/${drop}`, guardHeaders())
    expect(r.status).toBe(200)
    const deck = await callServer(server, 'GET', `/api/v1/boards/${boardId}/deck`, guardHeaders())
    expect((deck.body as { cards: { id: string }[] }).cards.map((c) => c.id)).toEqual([keep])
  })

  it('returns 404 for an unknown card, and a second delete of the same card is 404 too', async () => {
    const { drop } = await seedCards()
    expect((await callServer(server, 'DELETE', `/api/v1/cards/${MISSING_UUID}`, guardHeaders())).status).toBe(404)
    expect((await callServer(server, 'DELETE', `/api/v1/cards/${drop}`, guardHeaders())).status).toBe(200)
    expect((await callServer(server, 'DELETE', `/api/v1/cards/${drop}`, guardHeaders())).status).toBe(404)
  })

  it('returns 404 for an id that is not a uuid', async () => {
    expect((await callServer(server, 'DELETE', '/api/v1/cards/not-a-uuid', guardHeaders())).status).toBe(404)
  })
})

describe('PATCH /api/v1/cards/:id/move', () => {
  it('moves a card to another stack', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s1 = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const s2 = await createStack(sql, { boardId: b.id, name: 'Done', order: 1 })
    const created = await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), { stackId: s1.id, title: 'X', createdBy: 'u1' })
    const cardId = (created.body as { id: string }).id
    const r = await callServer(server, 'PATCH', `/api/v1/cards/${cardId}/move`, guardHeaders(), { stackId: s2.id, order: 0 })
    expect(r.status).toBe(200)
    expect((r.body as { stack_id: string }).stack_id).toBe(s2.id)
  })
  it('returns 404 moving an unknown card', async () => {
    const r = await callServer(server, 'PATCH', `/api/v1/cards/${MISSING_UUID}/move`, guardHeaders(), { stackId: OU1, order: 0 })
    expect(r.status).toBe(404)
  })
})

// -- promote ------------------------------------------------------------------

describe('POST /api/v1/boards/:id/promote', () => {
  it('promotes a resolved action item into the first stack as a "Sitzung" card (201) and is idempotent', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const item = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', text: 'Do the thing', assigneeKeycloakId: null, dueDate: null }
    const r1 = await callServer(server, 'POST', `/api/v1/boards/${b.id}/promote`, guardHeaders(), { item, createdBy: 'u1' })
    expect(r1.status).toBe(201)
    expect((r1.body as { label: string }).label).toBe('Sitzung')
    // idempotent — the partial unique index means a second promote does not duplicate.
    const r2 = await callServer(server, 'POST', `/api/v1/boards/${b.id}/promote`, guardHeaders(), { item, createdBy: 'u1' })
    expect(r2.status).toBe(201)
    const count = await sql<{ c: string }[]>`SELECT COUNT(*) AS c FROM card WHERE protocol_action_item_id = ${item.id}`
    expect(Number(count[0]!.c)).toBe(1)
  })

  it('puts the promoted card after the cards already in the first stack', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    await createCard(sql, { stackId: s.id, title: 'A', order: 0 })
    await createCard(sql, { stackId: s.id, title: 'B', order: 1 })
    const item = { id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', text: 'Aus dem Protokoll', assigneeKeycloakId: null, dueDate: null }
    const r = await callServer(server, 'POST', `/api/v1/boards/${b.id}/promote`, guardHeaders(), { item, createdBy: 'u1' })
    expect(r.status).toBe(201)
    expect((r.body as { sort_order: number }).sort_order).toBe(2)
  })

  it('returns 409 when the board has no stacks', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const item = { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', text: 'x', assigneeKeycloakId: null, dueDate: null }
    const r = await callServer(server, 'POST', `/api/v1/boards/${b.id}/promote`, guardHeaders(), { item, createdBy: 'u1' })
    expect(r.status).toBe(409)
  })
})

// -- promoted id-set (#384, #387) -----------------------------------------------

describe('POST /api/v1/cards/promoted', () => {
  const AI_PROMOTED = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
  const AI_OPEN = 'dddddddd-dddd-dddd-dddd-dddddddddddd'

  it('returns exactly the subset of the supplied action-item ids that have a card', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const item = { id: AI_PROMOTED, text: 'Promoted', assigneeKeycloakId: null, dueDate: null }
    await callServer(server, 'POST', `/api/v1/boards/${b.id}/promote`, guardHeaders(), { item, createdBy: 'u1' })

    const r = await callServer(
      server,
      'POST',
      '/api/v1/cards/promoted',
      guardHeaders(),
      { candidateIds: [AI_PROMOTED, AI_OPEN] },
    )
    expect(r.status).toBe(200)
    expect((r.body as { data: string[] }).data).toEqual([AI_PROMOTED])
  })

  it('returns an empty set for an empty candidate list', async () => {
    const r = await callServer(server, 'POST', '/api/v1/cards/promoted', guardHeaders(), {
      candidateIds: [],
    })
    expect(r.status).toBe(200)
    expect((r.body as { data: string[] }).data).toEqual([])
  })

  it('400s when candidateIds is missing or not an array of strings', async () => {
    const missing = await callServer(server, 'POST', '/api/v1/cards/promoted', guardHeaders(), {})
    expect(missing.status).toBe(400)
    const wrongType = await callServer(server, 'POST', '/api/v1/cards/promoted', guardHeaders(), {
      candidateIds: 'not-an-array',
    })
    expect(wrongType.status).toBe(400)
  })

  it('is guarded like every other route (403 without the secret)', async () => {
    const r = await callServer(
      server,
      'POST',
      '/api/v1/cards/promoted',
      { 'x-tenant-id': TENANT.id, 'x-tenant-slug': TENANT.slug, 'content-type': 'application/json' },
      { candidateIds: [] },
    )
    expect(r.status).toBe(403)
  })
})

// -- foreign and malformed ids are 404, never 500 (R29-BOARD-STORE-K A6) ----------

describe('foreign ids', () => {
  it("POST /api/v1/cards with a stackId that is not in this tenant: 404 'stack not found' (FK 23503), nothing written", async () => {
    const r = await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), { stackId: MISSING_UUID, title: 'x', createdBy: 'u1' })
    expect(r.status).toBe(404)
    expect(r.body).toEqual({ success: false, error: 'stack not found' })
    const [n] = await sql<{ c: string }[]>`SELECT count(*) AS c FROM card`
    expect(Number(n!.c)).toBe(0)
  })

  it("POST /api/v1/cards with a stackId that is not a uuid: 404 'stack not found' (22P02)", async () => {
    const r = await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), { stackId: 'not-a-uuid', title: 'x', createdBy: 'u1' })
    expect(r.status).toBe(404)
    expect(r.body).toEqual({ success: false, error: 'stack not found' })
  })

  it("POST /api/v1/cards with a real stack but a malformed protocolActionItemId: 400, never 404 'stack not found', nothing written", async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s1 = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const r = await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), {
      stackId: s1.id,
      title: 'x',
      protocolActionItemId: 'not-a-uuid',
      createdBy: 'u1',
    })
    expect({ status: r.status, body: r.body }).toEqual({
      status: 400,
      body: { success: false, error: 'protocolActionItemId must be a uuid' },
    })
    const [n] = await sql<{ c: string }[]>`SELECT count(*) AS c FROM card`
    expect(Number(n!.c)).toBe(0)
  })

  it("PATCH /api/v1/cards/:id/move into a stack that is not in this tenant (or not a uuid): 404 'stack not found', card unmoved", async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s1 = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const created = await callServer(server, 'POST', '/api/v1/cards', guardHeaders(), { stackId: s1.id, title: 'X', createdBy: 'u1' })
    const cardId = (created.body as { id: string }).id
    for (const stackId of [MISSING_UUID, 'not-a-uuid']) {
      const r = await callServer(server, 'PATCH', `/api/v1/cards/${cardId}/move`, guardHeaders(), { stackId, order: 0 })
      expect(r.status, stackId).toBe(404)
      expect(r.body, stackId).toEqual({ success: false, error: 'stack not found' })
    }
    const [row] = await sql<{ stack_id: string }[]>`SELECT stack_id FROM card WHERE id = ${cardId}`
    expect(row!.stack_id).toBe(s1.id)
  })

  it('a malformed :id is a 404 on every id route, never a 500', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const s = await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const item = { id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', text: 'x', assigneeKeycloakId: null, dueDate: null }
    const cases: [string, string, unknown?][] = [
      ['GET', '/api/v1/boards/b-42'],
      ['GET', '/api/v1/boards/b-42/deck'],
      ['PATCH', '/api/v1/cards/c-9/move', { stackId: s.id, order: 0 }],
      ['POST', '/api/v1/boards/b-3/promote', { item, createdBy: 'u1' }],
    ]
    for (const [method, path, body] of cases) {
      const r = await callServer(server, method, path, guardHeaders(), body)
      expect(r.status, `${method} ${path}`).toBe(404)
    }
  })

  it("POST /api/v1/boards/:id/promote on a board that is not in this tenant: 404 'board not found', nothing written", async () => {
    const item = { id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', text: 'x', assigneeKeycloakId: null, dueDate: null }
    const r = await callServer(server, 'POST', `/api/v1/boards/${MISSING_UUID}/promote`, guardHeaders(), { item, createdBy: 'u1' })
    expect(r.status).toBe(404)
    expect(r.body).toEqual({ success: false, error: 'board not found' })
  })

  it('action-item ids must be uuids: promote and promoted answer 400, never 500', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    await createStack(sql, { boardId: b.id, name: 'To Do', order: 0 })
    const promote = await callServer(server, 'POST', `/api/v1/boards/${b.id}/promote`, guardHeaders(), {
      item: { id: 'not-a-uuid', text: 'x', assigneeKeycloakId: null, dueDate: null },
      createdBy: 'u1',
    })
    expect(promote.status).toBe(400)
    const promoted = await callServer(server, 'POST', '/api/v1/cards/promoted', guardHeaders(), { candidateIds: ['not-a-uuid'] })
    expect(promoted.status).toBe(400)
  })
})

// -- create routes (R29-BOARD-STORE-K A5) ----------------------------------------

describe('POST /api/v1/boards', () => {
  it('creates a board and its stacks in order: 201 { board, stacks }', async () => {
    const r = await callServer(server, 'POST', '/api/v1/boards', guardHeaders(), {
      orgUnitId: OU1,
      name: 'Vorstand',
      stacks: ['To Do', 'Doing', 'Done'],
    })
    expect(r.status).toBe(201)
    const body = r.body as { board: { id: string; org_unit_id: string; name: string; archived: boolean }; stacks: { board_id: string; name: string; sort_order: number }[] }
    expect(body.board).toMatchObject({ org_unit_id: OU1, name: 'Vorstand', archived: false })
    expect(body.stacks.map((s) => [s.name, s.sort_order, s.board_id])).toEqual([
      ['To Do', 0, body.board.id],
      ['Doing', 1, body.board.id],
      ['Done', 2, body.board.id],
    ])
    const deck = await callServer(server, 'GET', `/api/v1/boards/${body.board.id}/deck`, guardHeaders())
    expect(deck.status).toBe(200)
    expect((deck.body as { stacks: unknown[] }).stacks).toHaveLength(3)
  })

  it('creates an archived board with no stacks when stacks is omitted', async () => {
    const r = await callServer(server, 'POST', '/api/v1/boards', guardHeaders(), { orgUnitId: OU2, name: 'Alt', archived: true })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ board: { org_unit_id: OU2, name: 'Alt', archived: true }, stacks: [] })
  })

  it('400s on bad input (Q10 caps) and writes nothing', async () => {
    const bad: unknown[] = [
      {},
      { orgUnitId: 'not-a-uuid', name: 'x' },
      { orgUnitId: OU1, name: '' },
      { orgUnitId: OU1, name: 'x'.repeat(121) },
      { orgUnitId: OU1, name: 'x', archived: 'yes' },
      { orgUnitId: OU1, name: 'x', stacks: Array.from({ length: 21 }, (_, i) => `s${i}`) },
      { orgUnitId: OU1, name: 'x', stacks: ['ok', ''] },
      { orgUnitId: OU1, name: 'x', stacks: ['ok', 'y'.repeat(61)] },
    ]
    for (const body of bad) {
      const r = await callServer(server, 'POST', '/api/v1/boards', guardHeaders(), body)
      expect(r.status, JSON.stringify(body).slice(0, 80)).toBe(400)
    }
    const [n] = await sql<{ c: string }[]>`SELECT count(*) AS c FROM board`
    expect(Number(n!.c)).toBe(0)
  })

  it('accepts exactly the caps: name 120, 20 stacks of 60', async () => {
    const r = await callServer(server, 'POST', '/api/v1/boards', guardHeaders(), {
      orgUnitId: OU1,
      name: 'n'.repeat(120),
      stacks: Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(60, 's')),
    })
    expect(r.status).toBe(201)
    expect((r.body as { stacks: unknown[] }).stacks).toHaveLength(20)
  })

  it('writes the board and its stacks in ONE transaction: a failing second stack leaves no board', async () => {
    // Postgres refuses a NUL byte in text (22021) — past validation, on the second
    // stack insert, after the board row was inserted in the same transaction.
    const r = await callServer(server, 'POST', '/api/v1/boards', guardHeaders(), {
      orgUnitId: OU1,
      name: 'Rollback',
      stacks: ['To Do', 'bad\u0000stack'],
    })
    expect(r.status).toBe(400)
    expect(r.body).toEqual({ success: false, error: 'invalid text' })
    const boards = await sql<{ c: string }[]>`SELECT count(*) AS c FROM board`
    const stacks = await sql<{ c: string }[]>`SELECT count(*) AS c FROM stack`
    expect([Number(boards[0]!.c), Number(stacks[0]!.c)]).toEqual([0, 0])
  })
})

describe('POST /api/v1/boards/:id/stacks', () => {
  it('adds a stack to a board of this tenant: 201 Stack', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    const r = await callServer(server, 'POST', `/api/v1/boards/${b.id}/stacks`, guardHeaders(), { name: 'Review', order: 3 })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ board_id: b.id, name: 'Review', sort_order: 3 })
  })

  it("404 'board not found' for a board that is not in this tenant (unknown uuid, or not a uuid)", async () => {
    for (const id of [MISSING_UUID, 'b-42']) {
      const r = await callServer(server, 'POST', `/api/v1/boards/${id}/stacks`, guardHeaders(), { name: 'X', order: 0 })
      expect(r.status, id).toBe(404)
      expect(r.body, id).toEqual({ success: false, error: 'board not found' })
    }
    const [n] = await sql<{ c: string }[]>`SELECT count(*) AS c FROM stack`
    expect(Number(n!.c)).toBe(0)
  })

  it('400s on bad input', async () => {
    const b = await createBoard(sql, { orgUnitId: OU1, name: 'StuRa' })
    for (const body of [{}, { name: '', order: 0 }, { name: 'x'.repeat(61), order: 0 }, { name: 'x', order: -1 }, { name: 'x', order: 1.5 }, { name: 'x' }]) {
      const r = await callServer(server, 'POST', `/api/v1/boards/${b.id}/stacks`, guardHeaders(), body)
      expect(r.status, JSON.stringify(body)).toBe(400)
    }
  })
})

// -- erasure routes (the kernel's erasure hook and org-unit delete call these) ---

const SUBJECT = 'kc-subject-erase'
const OTHER_SUBJECT = 'kc-other-person'

function headersFor(tenant: { id: string; slug: string }): Record<string, string> {
  return { ...guardHeaders(), 'x-tenant-id': tenant.id, 'x-tenant-slug': tenant.slug }
}

/** One board with one stack and the five cards the erasure cases need. */
async function seedErasureCards(handle: Sql, orgUnitId = OU1): Promise<void> {
  const b = await createBoard(handle, { orgUnitId, name: 'Erasure' })
  const s = await createStack(handle, { boardId: b.id, name: 'To Do', order: 0 })
  const card = (title: string, assignee: string | null, createdBy: string | null) =>
    createCard(handle, { stackId: s.id, title, assigneeKeycloakId: assignee, createdBy })
  await card('assigned to subject, made by other', SUBJECT, OTHER_SUBJECT)
  await card('made by subject, assigned to other', OTHER_SUBJECT, SUBJECT)
  await card('both subject', SUBJECT, SUBJECT)
  await card('unrelated', OTHER_SUBJECT, OTHER_SUBJECT)
  await card('unowned', null, null)
}

const cardPeople = async (handle: Sql) =>
  Object.fromEntries(
    (
      await handle<{ title: string; assignee_keycloak_id: string | null; created_by: string | null }[]>`
      SELECT title, assignee_keycloak_id, created_by FROM card`
    ).map((r) => [r.title, [r.assignee_keycloak_id, r.created_by]]),
  )

describe('POST /api/v1/erase-subject', () => {
  it('unassigns the subject, pseudonymises authorship, keeps every card, and returns both counts', async () => {
    await seedErasureCards(sql)
    const r = await callServer(server, 'POST', '/api/v1/erase-subject', guardHeaders(), { subjectId: SUBJECT })
    expect(r).toEqual({ status: 200, body: { counts: { card_assignee: 2, card_created_by: 2 } } })
    expect(await cardPeople(sql)).toEqual({
      'assigned to subject, made by other': [null, OTHER_SUBJECT],
      'made by subject, assigned to other': [OTHER_SUBJECT, 'erased'],
      'both subject': [null, 'erased'],
      unrelated: [OTHER_SUBJECT, OTHER_SUBJECT],
      unowned: [null, null],
    })
  })

  it('an unknown subject answers zero counts and changes nothing; a repeat answers zero counts', async () => {
    await seedErasureCards(sql)
    const before = await cardPeople(sql)
    const none = await callServer(server, 'POST', '/api/v1/erase-subject', guardHeaders(), { subjectId: 'kc-nobody' })
    expect(none).toEqual({ status: 200, body: { counts: { card_assignee: 0, card_created_by: 0 } } })
    expect(await cardPeople(sql)).toEqual(before)
    await callServer(server, 'POST', '/api/v1/erase-subject', guardHeaders(), { subjectId: SUBJECT })
    const again = await callServer(server, 'POST', '/api/v1/erase-subject', guardHeaders(), { subjectId: SUBJECT })
    expect(again.body).toEqual({ counts: { card_assignee: 0, card_created_by: 0 } })
  })

  it('answers 403 without x-internal-auth and with a wrong secret, and changes nothing', async () => {
    await seedErasureCards(sql)
    const before = await cardPeople(sql)
    const { 'x-internal-auth': _omit, ...noAuth } = guardHeaders()
    expect((await callServer(server, 'POST', '/api/v1/erase-subject', noAuth, { subjectId: SUBJECT })).status).toBe(403)
    expect((await callServer(server, 'POST', '/api/v1/erase-subject', { ...guardHeaders(), 'x-internal-auth': 'nope' }, { subjectId: SUBJECT })).status).toBe(403)
    expect(await cardPeople(sql)).toEqual(before)
  })

  it('refuses a body with extra fields, a non-string id, an empty id and no id (400), and changes nothing', async () => {
    await seedErasureCards(sql)
    const before = await cardPeople(sql)
    for (const body of [{ subjectId: SUBJECT, extra: true }, { subjectId: 7 }, { subjectId: ['a'] }, { subjectId: '' }, {}]) {
      const r = await callServer(server, 'POST', '/api/v1/erase-subject', guardHeaders(), body)
      expect(r.status, JSON.stringify(body)).toBe(400)
    }
    expect(await cardPeople(sql)).toEqual(before)
  })

  it("touches only the calling tenant's database: tenant B's rows are unchanged", async () => {
    const dbB = tenantBoardDb(TENANT_B.id)
    await provisionDb(admin, dbB)
    const rb = await app.storeFor(TENANT_B)
    if (typeof rb !== 'function') throw new Error(`[api] app.storeFor(B) refused: ${JSON.stringify(rb)}`)
    try {
      await rb`DELETE FROM card`
      await rb`DELETE FROM stack`
      await rb`DELETE FROM board`
      await seedErasureCards(sql)
      await seedErasureCards(rb)
      const beforeB = await cardPeople(rb)
      const r = await callServer(server, 'POST', '/api/v1/erase-subject', guardHeaders(), { subjectId: SUBJECT })
      expect(r.body).toEqual({ counts: { card_assignee: 2, card_created_by: 2 } })
      expect(await cardPeople(rb)).toEqual(beforeB)
      expect(Object.values(await cardPeople(rb)).flat()).toContain(SUBJECT)
      // and the other way round: B's call erases B's rows, A keeps what A has
      const afterA = await cardPeople(sql)
      const rB = await callServer(server, 'POST', '/api/v1/erase-subject', headersFor(TENANT_B), { subjectId: SUBJECT })
      expect(rB.body).toEqual({ counts: { card_assignee: 2, card_created_by: 2 } })
      expect(await cardPeople(sql)).toEqual(afterA)
    } finally {
      await dropScratchDb(admin, dbB)
    }
  })
})

describe('DELETE /api/v1/org-units/:id/boards', () => {
  it('deletes the boards, stacks and cards of that org unit only and returns the number of boards', async () => {
    await seedErasureCards(sql, OU1)
    await seedErasureCards(sql, OU1)
    await seedErasureCards(sql, OU2)
    const r = await callServer(server, 'DELETE', `/api/v1/org-units/${OU1}/boards`, guardHeaders())
    expect(r).toEqual({ status: 200, body: { deleted: 2 } })
    const left = await sql<{ org_unit_id: string }[]>`SELECT org_unit_id FROM board`
    expect(left.map((b) => b.org_unit_id)).toEqual([OU2])
    const [n] = await sql<{ stacks: string; cards: string }[]>`SELECT (SELECT count(*) FROM stack) AS stacks, (SELECT count(*) FROM card) AS cards`
    expect([Number(n!.stacks), Number(n!.cards)]).toEqual([1, 5])
  })

  it('an org unit with no board answers deleted 0', async () => {
    await seedErasureCards(sql, OU2)
    const r = await callServer(server, 'DELETE', `/api/v1/org-units/${OU1}/boards`, guardHeaders())
    expect(r).toEqual({ status: 200, body: { deleted: 0 } })
    expect(await sql`SELECT 1 FROM board`).toHaveLength(1)
  })

  it('answers 403 without the secret, 400 for a malformed id, and deletes nothing', async () => {
    await seedErasureCards(sql, OU1)
    const { 'x-internal-auth': _omit, ...noAuth } = guardHeaders()
    expect((await callServer(server, 'DELETE', `/api/v1/org-units/${OU1}/boards`, noAuth)).status).toBe(403)
    expect((await callServer(server, 'DELETE', '/api/v1/org-units/not-a-uuid/boards', guardHeaders())).status).toBe(400)
    expect(await sql`SELECT 1 FROM board`).toHaveLength(1)
  })

  it("never deletes another tenant's boards of the same org unit id", async () => {
    const dbB = tenantBoardDb(TENANT_B.id)
    await provisionDb(admin, dbB)
    const rb = await app.storeFor(TENANT_B)
    if (typeof rb !== 'function') throw new Error(`[api] app.storeFor(B) refused: ${JSON.stringify(rb)}`)
    try {
      await rb`DELETE FROM card`
      await rb`DELETE FROM stack`
      await rb`DELETE FROM board`
      await seedErasureCards(sql, OU1)
      await seedErasureCards(rb, OU1)
      const r = await callServer(server, 'DELETE', `/api/v1/org-units/${OU1}/boards`, guardHeaders())
      expect(r.body).toEqual({ deleted: 1 })
      expect(await rb`SELECT 1 FROM board`).toHaveLength(1)
      expect(await rb`SELECT 1 FROM card`).toHaveLength(5)
      // and the other way round: B's call deletes B's boards and leaves A's alone
      await seedErasureCards(sql, OU1)
      const rB = await callServer(server, 'DELETE', `/api/v1/org-units/${OU1}/boards`, headersFor(TENANT_B))
      expect(rB.body).toEqual({ deleted: 1 })
      expect(await rb`SELECT 1 FROM board`).toHaveLength(0)
      expect(await sql`SELECT 1 FROM board`).toHaveLength(1)
    } finally {
      await dropScratchDb(admin, dbB)
    }
  })
})
