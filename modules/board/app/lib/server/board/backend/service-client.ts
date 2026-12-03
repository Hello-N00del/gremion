// gremion-ui/src/lib/server/board/backend/service-client.ts
// T1 — HTTP ACL client: implements BoardBackendPort over the board leaf
// service (BOARD_SERVICE_URL). Mirrors the calendar/newsletter service clients.
//
// Retry policy: ONE retry on idempotent GET/HEAD requests only (never on
// POST/PATCH/DELETE). Retry only on network errors or 503. Timeout 5000ms/attempt.
// Every timeout and every retry leaves a console.warn line (method, path, attempt): a
// timed-out GET that is then repeated adds a whole timeout to the request, and without the
// line nothing explains a slow write afterwards.

import { getTenant } from '$lib/server/tenant/context'
import { noopTracer, type TracerPort } from '@gremion/ports/tracer'
import type {
  BoardBackendPort,
  Board,
  Card,
  CreateCardInput,
  MoveCardTarget,
  UpdateCardPatch,
  PromoteActionItemInput,
  Deck,
  CreateBoardInput,
  CreatedBoard,
  CreateStackInput,
  Stack,
} from './port'

// ── Error class ───────────────────────────────────────────────────────────────

/** Thrown when the board leaf returns a non-2xx response. `status` mirrors the
 *  HTTP status so callers can map it to SvelteKit errors / Responses. */
export class BoardServiceError extends Error {
  readonly status: number
  /** The leaf's own error text (`{ success:false, error }`), e.g. 'tenant_not_provisioned' for a blocked or
   *  dropped database; undefined when the body carried none. A 404 for an unknown route has another one. */
  readonly code: string | undefined
  constructor(status: number, message: string, code?: string) {
    super(`[board-service-client] Leaf returned ${status}: ${message}`)
    this.name = 'BoardServiceError'
    this.status = status
    this.code = code
  }
}

// ── Config ────────────────────────────────────────────────────────────────────

export interface ServiceBoardClientOptions {
  /** Optional correlation-id forwarded as x-correlation-id to the leaf. */
  correlationId?: string
  /** Optional TracerPort for span emission. Defaults to noopTracer. */
  tracer?: TracerPort
  /** Optional injectable fetch implementation (for testing). Defaults to globalThis.fetch. */
  fetchImpl?: typeof globalThis.fetch
}

const REQUEST_TIMEOUT_MS = 5000
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The path of a leaf call for a log line: no query string (it may carry unit ids from a filter). */
function logPath(path: string): string {
  const q = path.indexOf('?')
  return q === -1 ? path : path.slice(0, q)
}

function warnLeaf(what: string, method: string, path: string, attempt: number, extra = ''): void {
  console.warn(
    `[board-service-client] leaf request ${what} method=${method.toUpperCase()} path=${logPath(path)} attempt=${attempt}${extra}`,
  )
}

function resolveServiceUrl(): string {
  const url = process.env.BOARD_SERVICE_URL
  if (!url) {
    throw new Error(
      '[board-service-client] BOARD_SERVICE_URL is not set. ' +
        "Configure it to point to the board leaf service (e.g. 'http://board-service:8080').",
    )
  }
  return url.replace(/\/$/, '')
}

function resolveSecret(): string {
  const secret = process.env.INTERNAL_BOARD_SECRET
  if (!secret) {
    throw new Error(
      '[board-service-client] INTERNAL_BOARD_SECRET is not set. ' +
        'The board leaf requires this shared secret in x-internal-auth.',
    )
  }
  return secret
}

// ── Deserialization ──────────────────────────────────────────────────────────
// The leaf returns ISO strings for TIMESTAMPTZ columns; coerce them back to Date
// so callers get the same Board/Card shape as the inprocess client. due_date is
// a bare YYYY-MM-DD string (or null) on both sides — passed straight through.

function deserializeBoard(raw: Record<string, unknown>): Board {
  return {
    id: raw.id as string,
    org_unit_id: raw.org_unit_id as string,
    name: raw.name as string,
    archived: raw.archived as boolean,
    created_at: new Date(raw.created_at as string),
  }
}

/** Read the `{ data: [...] }` list envelope the leaf's list routes return.
 *  Throws on an unexpected shape instead of coercing a malformed 200 into an
 *  empty list. For listPromotedActionItemIds (a filter-OUT op) an empty coercion
 *  silently fails OPEN — already-promoted items would reappear as promotable and
 *  could be double-promoted — so a malformed leaf response must fail loud (#387).
 *  Kept identical for listBoardsForOrgUnits so the two list callers stay
 *  consistent. */
function readDataArray(res: unknown, op: string): unknown[] {
  const data = (res as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) {
    throw new Error(
      `[board-service-client] malformed ${op} response: expected { data: [...] } from the board leaf`,
    )
  }
  return data
}

/** A row count as the leaf reports it: a whole number, never negative. Anything else is a malformed answer. */
function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0
}

function deserializeStack(raw: Record<string, unknown>): Stack {
  return {
    id: raw.id as string,
    board_id: raw.board_id as string,
    name: raw.name as string,
    sort_order: raw.sort_order as number,
  }
}

function deserializeCard(raw: Record<string, unknown>): Card {
  return {
    id: raw.id as string,
    stack_id: raw.stack_id as string,
    title: raw.title as string,
    description: (raw.description as string | null) ?? null,
    assignee_keycloak_id: (raw.assignee_keycloak_id as string | null) ?? null,
    due_date: (raw.due_date as string | null) ?? null,
    label: (raw.label as string | null) ?? null,
    sort_order: raw.sort_order as number,
    protocol_action_item_id: (raw.protocol_action_item_id as string | null) ?? null,
    created_by: (raw.created_by as string | null) ?? null,
    created_at: new Date(raw.created_at as string),
  }
}

// ── ServiceBoardClient ────────────────────────────────────────────────────────

export class ServiceBoardClient implements BoardBackendPort {
  readonly kind = 'service' as const

  private readonly correlationId: string | undefined
  private readonly tracer: TracerPort
  private readonly fetchImpl: typeof globalThis.fetch

  constructor(opts: ServiceBoardClientOptions = {}) {
    this.correlationId = opts.correlationId
    this.tracer = opts.tracer ?? noopTracer
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch
  }

  private buildHeaders(): Record<string, string> {
    const secret = resolveSecret()
    const tenant = getTenant()
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-internal-auth': secret,
      'x-tenant-id': tenant.id,
      'x-tenant-slug': tenant.slug,
    }
    if (this.correlationId) headers['x-correlation-id'] = this.correlationId
    return headers
  }

  private async doLeafFetch(
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, string>,
    attempt: number,
  ): Promise<unknown> {
    const url = `${resolveServiceUrl()}${path}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })
      if (!res.ok) {
        let errMsg = `HTTP ${res.status}`
        let code: string | undefined
        try {
          const errBody = (await res.json()) as { error?: string }
          if (errBody.error) {
            errMsg = errBody.error
            code = errBody.error
          }
        } catch {
          /* ignore JSON parse failure */
        }
        throw new BoardServiceError(res.status, errMsg, code)
      }
      return res.json()
    } catch (err) {
      // our own timer fired: the leaf did not answer in time (the abort is the only way it fires)
      if (controller.signal.aborted) warnLeaf('timed out', method, path, attempt, ` timeoutMs=${REQUEST_TIMEOUT_MS}`)
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  /** Execute a leaf HTTP call wrapped in a 'board.acl.<op>' span. Retries once on
   *  idempotent GET/HEAD for network errors or 503. */
  private async leafFetch(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers = this.buildHeaders()
    const isIdempotent = IDEMPOTENT_METHODS.has(method.toUpperCase())
    const span = this.tracer.startSpan(`board.acl.${method} ${path}`, {
      correlationId: this.correlationId ?? 'none',
    })
    try {
      let result: unknown
      try {
        result = await this.doLeafFetch(method, path, body, headers, 1)
      } catch (err) {
        if (isIdempotent && (!(err instanceof BoardServiceError) || err.status === 503)) {
          const reason = err instanceof BoardServiceError ? `status ${err.status}` : 'no answer'
          warnLeaf('retried', method, path, 1, ` reason="${reason}"`)
          result = await this.doLeafFetch(method, path, body, headers, 2)
        } else {
          throw err
        }
      }
      span.end()
      return result
    } catch (err) {
      span.end(err)
      throw err
    }
  }

  async listBoardsForOrgUnits(orgUnitIds: readonly string[]): Promise<readonly Board[]> {
    // Mirror boardDb.listBoardsForOrgUnits: empty scope short-circuits to [].
    if (orgUnitIds.length === 0) return []
    const params = new URLSearchParams()
    for (const id of orgUnitIds) params.append('orgUnitId', id)
    const res = await this.leafFetch('GET', `/api/v1/boards?${params.toString()}`)
    return readDataArray(res, 'listBoardsForOrgUnits').map((b) =>
      deserializeBoard(b as Record<string, unknown>),
    )
  }

  async getBoard(id: string): Promise<Board | null> {
    try {
      const res = (await this.leafFetch('GET', `/api/v1/boards/${encodeURIComponent(id)}`)) as Record<
        string,
        unknown
      >
      return deserializeBoard(res)
    } catch (err) {
      if (err instanceof BoardServiceError && err.status === 404) return null
      throw err
    }
  }

  async deckFor(boardId: string): Promise<Deck> {
    // deckFor THROWS on not-found (byte-identical to boardDb.deckFor) — no 404→null.
    const res = (await this.leafFetch('GET', `/api/v1/boards/${encodeURIComponent(boardId)}/deck`)) as {
      board: Record<string, unknown>
      stacks: Record<string, unknown>[]
      cards: Record<string, unknown>[]
    }
    return {
      board: deserializeBoard(res.board),
      stacks: (res.stacks ?? []) as unknown as Deck['stacks'],
      cards: (res.cards ?? []).map(deserializeCard),
    }
  }

  async createCard(data: CreateCardInput): Promise<Card> {
    const res = (await this.leafFetch('POST', '/api/v1/cards', data)) as Record<string, unknown>
    return deserializeCard(res)
  }

  async moveCard(id: string, to: MoveCardTarget): Promise<Card | null> {
    try {
      const res = (await this.leafFetch(
        'PATCH',
        `/api/v1/cards/${encodeURIComponent(id)}/move`,
        to,
      )) as Record<string, unknown>
      return deserializeCard(res)
    } catch (err) {
      if (err instanceof BoardServiceError && err.status === 404) return null
      throw err
    }
  }

  /** PATCH /api/v1/cards/:id. Not retried (a PATCH); 404 → null like moveCard. */
  async updateCard(id: string, patch: UpdateCardPatch): Promise<Card | null> {
    try {
      const res = (await this.leafFetch(
        'PATCH',
        `/api/v1/cards/${encodeURIComponent(id)}`,
        patch,
      )) as Record<string, unknown>
      return deserializeCard(res)
    } catch (err) {
      if (err instanceof BoardServiceError && err.status === 404) return null
      throw err
    }
  }

  /** DELETE /api/v1/cards/:id. Not retried; 404 → false (already gone) like moveCard's null. */
  async deleteCard(id: string): Promise<boolean> {
    try {
      await this.leafFetch('DELETE', `/api/v1/cards/${encodeURIComponent(id)}`)
      return true
    } catch (err) {
      if (err instanceof BoardServiceError && err.status === 404) return false
      throw err
    }
  }

  async promoteActionItem(
    boardId: string,
    item: PromoteActionItemInput,
    createdBy: string,
  ): Promise<Card> {
    const res = (await this.leafFetch(
      'POST',
      `/api/v1/boards/${encodeURIComponent(boardId)}/promote`,
      { item, createdBy },
    )) as Record<string, unknown>
    return deserializeCard(res)
  }

  async listPromotedActionItemIds(candidateIds: readonly string[]): Promise<readonly string[]> {
    // Mirror boardDb.listPromotedActionItemIds: empty input short-circuits to [].
    if (candidateIds.length === 0) return []
    // POST a JSON body (not repeated GET query params): the candidate id list can
    // exceed node:http's ~16KB request-header cap (~320 ids per committee) — #387.
    const res = await this.leafFetch('POST', '/api/v1/cards/promoted', {
      candidateIds: [...candidateIds],
    })
    return readDataArray(res, 'listPromotedActionItemIds') as string[]
  }

  /** R29-BOARD-STORE-S B5 → POST /api/v1/boards (201 { board, stacks }). A POST:
   *  never retried (a retry after a lost response would create a second board). */
  async createBoard(input: CreateBoardInput): Promise<CreatedBoard> {
    const res = (await this.leafFetch('POST', '/api/v1/boards', input)) as {
      board?: unknown
      stacks?: unknown
    } | null
    if (!res || typeof res.board !== 'object' || res.board === null || !Array.isArray(res.stacks)) {
      throw new Error('[board-service-client] malformed createBoard response: expected { board, stacks } from the board leaf')
    }
    return {
      board: deserializeBoard(res.board as Record<string, unknown>),
      stacks: res.stacks.map((s) => deserializeStack(s as Record<string, unknown>)),
    }
  }

  /** R29-BOARD-STORE-S B5 → POST /api/v1/boards/:id/stacks (201 Stack). Not
   *  retried; a board outside the tenant surfaces as BoardServiceError 404. */
  async createStack(boardId: string, input: CreateStackInput): Promise<Stack> {
    const res = (await this.leafFetch('POST', `/api/v1/boards/${encodeURIComponent(boardId)}/stacks`, {
      name: input.name,
      order: input.order,
    })) as Record<string, unknown>
    return deserializeStack(res)
  }

  // ── Kernel-driven calls (not part of BoardBackendPort) ─────────────────────
  // The kernel's erasure hook and its org-unit delete reach the board's own database only through
  // these two. They are not on the port: no route or page calls them, so the router's read/write
  // classification does not apply (a customer in `moving` still has its boards in the kernel tables,
  // and the callers choose the kernel path themselves, see erasure.ts).

  /** POST /api/v1/erase-subject. Not retried (a POST). A 404 (blocked database) surfaces as a
   *  BoardServiceError, never as zero counts: the caller decides what "not reachable now" means. */
  async eraseSubject(subjectId: string): Promise<{ card_assignee: number; card_created_by: number }> {
    const res = (await this.leafFetch('POST', '/api/v1/erase-subject', { subjectId })) as {
      counts?: { card_assignee?: unknown; card_created_by?: unknown }
    } | null
    const assignee = res?.counts?.card_assignee
    const createdBy = res?.counts?.card_created_by
    if (!isCount(assignee) || !isCount(createdBy)) {
      throw new Error('[board-service-client] malformed eraseSubject response: expected { counts } of whole numbers from the board leaf')
    }
    return { card_assignee: assignee, card_created_by: createdBy }
  }

  /** DELETE /api/v1/org-units/:id/boards: the boards of that org unit in the customer's board database
   *  (stacks and cards with them). Not retried. Returns how many boards were deleted. */
  async deleteBoardsForOrgUnit(orgUnitId: string): Promise<number> {
    const res = (await this.leafFetch('DELETE', `/api/v1/org-units/${encodeURIComponent(orgUnitId)}/boards`)) as {
      deleted?: unknown
    } | null
    const deleted = res?.deleted
    if (!isCount(deleted)) {
      throw new Error('[board-service-client] malformed deleteBoardsForOrgUnit response: expected { deleted } as a whole number from the board leaf')
    }
    return deleted
  }
}
