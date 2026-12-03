// modules/board/src/store/index.ts
//
// The board leaf's store: domain types and the board/stack/card query ops.
//
// The ops are lifted verbatim from gremion-ui/src/lib/server/board/board-db.ts
// (byte-identical SQL) but take an explicit `sql` handle as their first argument.
// That handle is ONE tenant's (tenant, board) pool, t_<hex32>__board, opened by
// @gremion/tenant-store behind the schema gate (./tenant-db.ts, wired once in
// ../app.ts). Nothing here opens a connection, reads a url or migrates: the
// database is created and migrated outside the leaf: by enableModule while module.json declared a runtime.database
// (TASK-021, B21), now by the test environment that runs the leaf (see README.md, Migrations).

import type { TenantStore } from '@gremion/tenant-store'

// ── types ─────────────────────────────────────────────────────────────────────

/** A tenant's pool as @gremion/tenant-store hands it out (the package exports no Sql). */
export type Sql = Awaited<ReturnType<TenantStore['openTenantDb']>>

/** Guard-validated tenant identity. The id (a canonical UUIDv7) is the storage
 *  key; the slug is validated and never used to choose a database. */
export interface TenantRef {
  readonly id: string
  readonly slug: string
}

export interface Board {
  readonly id: string
  readonly org_unit_id: string
  readonly name: string
  readonly archived: boolean
  readonly created_at: Date
}

export interface Stack {
  readonly id: string
  readonly board_id: string
  readonly name: string
  readonly sort_order: number
}

export interface Card {
  readonly id: string
  readonly stack_id: string
  readonly title: string
  readonly description: string | null
  readonly assignee_keycloak_id: string | null
  readonly due_date: string | null
  readonly label: string | null
  readonly sort_order: number
  readonly protocol_action_item_id: string | null
  readonly created_by: string | null
  readonly created_at: Date
}

export interface Deck {
  board: Board
  stacks: readonly Stack[]
  cards: readonly Card[]
}

// ── store ops (byte-identical SQL to board-db.ts, sql-param shape) ────────────

export async function createBoard(
  sql: Sql,
  data: { orgUnitId: string; name: string; archived?: boolean },
): Promise<Board> {
  const rows = await sql<Board[]>`
    INSERT INTO board (org_unit_id, name, archived)
    VALUES (${data.orgUnitId}, ${data.name}, ${data.archived ?? false}) RETURNING *`
  return rows[0]!
}

/**
 * R29-BOARD-STORE-K A5: a board and its stacks (sort_order = position) in ONE
 * transaction, so a failing stack insert leaves no board. Same INSERTs as
 * createBoard / createStack, run on the transaction handle.
 */
export async function createBoardWithStacks(
  sql: Sql,
  data: { orgUnitId: string; name: string; archived?: boolean; stacks?: readonly string[] },
): Promise<{ board: Board; stacks: Stack[] }> {
  return sql.begin(async (tx) => {
    const [board] = await tx<Board[]>`
      INSERT INTO board (org_unit_id, name, archived)
      VALUES (${data.orgUnitId}, ${data.name}, ${data.archived ?? false}) RETURNING *`
    const stacks: Stack[] = []
    for (const [order, name] of (data.stacks ?? []).entries()) {
      const [stack] = await tx<Stack[]>`
        INSERT INTO stack (board_id, name, sort_order) VALUES (${board!.id}, ${name}, ${order}) RETURNING *`
      stacks.push(stack!)
    }
    return { board: board!, stacks }
  }) as Promise<{ board: Board; stacks: Stack[] }>
}

/** True when `id` is a stack in THIS tenant's database. */
export async function stackExists(sql: Sql, id: string): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM stack WHERE id = ${id}`
  return rows.length === 1
}

export async function listBoardsForOrgUnits(sql: Sql, orgUnitIds: readonly string[]): Promise<readonly Board[]> {
  if (orgUnitIds.length === 0) return []
  return sql<Board[]>`SELECT * FROM board WHERE org_unit_id IN ${sql(orgUnitIds as string[])} ORDER BY archived, name`
}

export async function getBoard(sql: Sql, id: string): Promise<Board | null> {
  const rows = await sql<Board[]>`SELECT * FROM board WHERE id = ${id}`
  return rows[0] ?? null
}

export async function createStack(
  sql: Sql,
  data: { boardId: string; name: string; order: number },
): Promise<Stack> {
  const rows = await sql<Stack[]>`
    INSERT INTO stack (board_id, name, sort_order) VALUES (${data.boardId}, ${data.name}, ${data.order}) RETURNING *`
  return rows[0]!
}

export async function createCard(
  sql: Sql,
  data: {
    stackId: string
    title: string
    description?: string | null
    assigneeKeycloakId?: string | null
    dueDate?: string | null
    label?: string | null
    order?: number
    protocolActionItemId?: string | null
    createdBy?: string | null
  },
): Promise<Card> {
  const rows = await sql<Card[]>`
    INSERT INTO card (stack_id, title, description, assignee_keycloak_id, due_date, label, sort_order, protocol_action_item_id, created_by)
    VALUES (${data.stackId}, ${data.title}, ${data.description ?? null}, ${data.assigneeKeycloakId ?? null},
            ${data.dueDate ?? null}, ${data.label ?? null}, ${data.order ?? sql`(SELECT COALESCE(MAX(sort_order) + 1, 0) FROM card WHERE stack_id = ${data.stackId})`}, ${data.protocolActionItemId ?? null}, ${data.createdBy ?? null})
    RETURNING *`
  return rows[0]!
}

export async function moveCard(sql: Sql, id: string, to: { stackId: string; order: number }): Promise<Card | null> {
  const rows = await sql<Card[]>`
    UPDATE card SET stack_id = ${to.stackId}, sort_order = ${to.order} WHERE id = ${id} RETURNING *`
  return rows[0] ?? null
}

export async function updateCard(
  sql: Sql,
  id: string,
  patch: { title?: string; description?: string | null; assigneeKeycloakId?: string | null; dueDate?: string | null; label?: string | null },
): Promise<Card | null> {
  const rows = await sql<Card[]>`
    UPDATE card SET
      title = COALESCE(${patch.title ?? null}, title),
      description = ${patch.description !== undefined ? patch.description : sql`description`},
      assignee_keycloak_id = ${patch.assigneeKeycloakId !== undefined ? patch.assigneeKeycloakId : sql`assignee_keycloak_id`},
      due_date = ${patch.dueDate !== undefined ? patch.dueDate : sql`due_date`},
      label = ${patch.label !== undefined ? patch.label : sql`label`}
    WHERE id = ${id} RETURNING *`
  return rows[0] ?? null
}

/** Delete one card of this tenant's database. false when there is no such card. */
export async function deleteCard(sql: Sql, id: string): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`DELETE FROM card WHERE id = ${id} RETURNING id`
  return rows.length > 0
}

export async function deckFor(sql: Sql, boardId: string): Promise<Deck> {
  const board = await getBoard(sql, boardId)
  if (!board) throw new Error('board not found')
  const stacks = await sql<Stack[]>`SELECT * FROM stack WHERE board_id = ${boardId} ORDER BY sort_order`
  const cards = await sql<Card[]>`
    SELECT c.* FROM card c JOIN stack s ON c.stack_id = s.id
    WHERE s.board_id = ${boardId} ORDER BY c.sort_order`
  return { board, stacks, cards }
}

/**
 * Promote a RESOLVED protocol action item into a card in the board's first
 * stack. Idempotent: the partial unique index on protocol_action_item_id guards
 * dups. THROWS 'board has no stacks' when the board is empty.
 */
export async function promoteActionItem(
  sql: Sql,
  boardId: string,
  item: { id: string; text: string; assigneeKeycloakId: string | null; dueDate: string | null },
  createdBy: string,
): Promise<Card> {
  const stacks = await sql<Stack[]>`SELECT * FROM stack WHERE board_id = ${boardId} ORDER BY sort_order LIMIT 1`
  const first = stacks[0]
  if (!first) throw new Error('board has no stacks')
  const rows = await sql<Card[]>`
    INSERT INTO card (stack_id, title, assignee_keycloak_id, due_date, label, sort_order, protocol_action_item_id, created_by)
    VALUES (${first.id}, ${item.text}, ${item.assigneeKeycloakId}, ${item.dueDate}, 'Sitzung',
            (SELECT COALESCE(MAX(sort_order) + 1, 0) FROM card WHERE stack_id = ${first.id}), ${item.id}, ${createdBy})
    ON CONFLICT (protocol_action_item_id) WHERE protocol_action_item_id IS NOT NULL DO UPDATE SET title = EXCLUDED.title
    RETURNING *`
  return rows[0]!
}

/**
 * #384 — the board-owned half of the kernel's /promotable filter. Returns the
 * subset of the given (kernel-supplied) protocol-action-item ids that already
 * have a card in THIS leaf's card table. Same semantics as the kernel's former
 * `NOT EXISTS (SELECT 1 FROM card c WHERE c.protocol_action_item_id = ai.id)`:
 * any card counts, NOT board-scoped (mirrors the global partial unique index on
 * card.protocol_action_item_id). Empty input → [].
 */
export async function listPromotedActionItemIds(sql: Sql, candidateIds: readonly string[]): Promise<readonly string[]> {
  if (candidateIds.length === 0) return []
  const rows = await sql<{ protocol_action_item_id: string }[]>`
    SELECT c.protocol_action_item_id FROM card c
    WHERE c.protocol_action_item_id IN ${sql(candidateIds as string[])}`
  return rows.map((r) => r.protocol_action_item_id)
}

// ── erasure and org-unit cascade (called by the kernel; BD5) ─────────────────

/** What an erased person's authorship is replaced with: a marker that matches no user. The app's erasure
 *  hook writes the same value to the kernel copy (app/lib/server/board/erasure.ts); both tests pin it. */
export const ERASED_MARKER = 'erased'

/**
 * The board erasure of one person, in THIS tenant's database: the subject is unassigned from the cards
 * they hold and replaced by the marker on the cards they made. Both updates run in ONE transaction, so a
 * failure of the second leaves the first undone and the caller's retry starts clean. Idempotent: a repeat
 * answers zero counts. Counts only, never an id.
 */
export async function eraseSubject(sql: Sql, subjectId: string): Promise<{ card_assignee: number; card_created_by: number }> {
  return sql.begin(async (tx) => ({
    card_assignee: (await tx`UPDATE card SET assignee_keycloak_id = NULL WHERE assignee_keycloak_id = ${subjectId}`).count,
    card_created_by: (await tx`UPDATE card SET created_by = ${ERASED_MARKER} WHERE created_by = ${subjectId}`).count,
  })) as Promise<{ card_assignee: number; card_created_by: number }>
}

/**
 * The boards of one org unit (stacks and cards go with them: the leaf's own foreign keys cascade). The
 * kernel calls this when it deletes the org unit, because the cascade that did it while the boards lived
 * in the kernel's tables does not cross into this database. Returns how many boards were deleted.
 */
export async function deleteBoardsForOrgUnit(sql: Sql, orgUnitId: string): Promise<number> {
  return (await sql`DELETE FROM board WHERE org_unit_id = ${orgUnitId}`).count
}
