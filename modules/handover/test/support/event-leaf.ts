// modules/handover/test/support/event-leaf.ts
//
// What the event-lifecycle suites share: a leaf built exactly as the process builds it (buildApp) over a
// database in the state the real lifecycle leaves one in (roles, owner-run migrations, blanket grant to the
// app role), a small JSON client for its routes, and raw-SQL fixtures for what the tracks unit owns (tracks
// and playbook sections). Everything the leaf does runs as m_handover_app, never as the superuser: the
// snapshot seal holds for the app role only, so a suite that ran as the superuser would prove nothing.
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { expect } from 'vitest'
import { buildApp, type HandoverApp } from '../../src/app.ts'
import { APP_ROLE, connectAdmin, connectScratchDb, dropScratchDb, provisionLikeLifecycle, scratchServerUrlAs, tenantHandoverDb, type ScratchSql } from './scratch-pg.ts'
import { TENANT_A } from './tenants.ts'

export const SECRET = 'event-leaf-secret'
export const NOW_ISO = () => new Date().toISOString()

export interface Reply {
  status: number
  body: any
}

export interface EventLeaf {
  /** The superuser on the scratch server (maintenance database). */
  admin: ScratchSql
  /** The tenant database as the leaf's own app role: fixtures and assertions that must see what the leaf sees. */
  app: ScratchSql
  /** The tenant database as the superuser: scans over every table, table locks held from the side. */
  root: ScratchSql
  leaf: HandoverApp
  call(method: string, path: string, body?: unknown, actor?: string | null): Promise<Reply>
  stop(): Promise<void>
}

export async function startLeaf(): Promise<EventLeaf> {
  const admin = connectAdmin()
  const db = tenantHandoverDb(TENANT_A.id)
  await provisionLikeLifecycle(admin, db)
  const app = connectScratchDb(db, { max: 4, user: APP_ROLE })
  const root = connectScratchDb(db, { max: 4 })
  const leaf = buildApp({ GREMION_HANDOVER_PG_URL: scratchServerUrlAs(APP_ROLE, 'scratch-only-not-a-secret'), INTERNAL_HANDOVER_SECRET: SECRET })
  await new Promise<void>((resolve) => leaf.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(leaf.server.address() as AddressInfo).port}`

  const call: EventLeaf['call'] = async (method, path, body, actor = 'actor-admin') => {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-internal-auth': SECRET,
        'x-tenant-id': TENANT_A.id,
        'x-tenant-slug': TENANT_A.slug,
        ...(actor ? { 'x-actor-id': actor } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null }
  }

  return {
    admin,
    app,
    root,
    leaf,
    call,
    async stop() {
      await leaf.close()
      await app.end({ timeout: 5 })
      await root.end({ timeout: 5 })
      // the roles outlive a database that still depends on them, and other suites drop and re-create the roles
      await dropScratchDb(admin, db)
      await admin.end({ timeout: 5 })
    },
  }
}

export const uid = (): string => randomUUID()

/** The refusal a route answered: its status and its stable error code, both. A missing route answers 404 too, so a status alone proves nothing. */
export function expectRefusal(r: Reply, status: number, code: string): void {
  expect({ status: r.status, error: r.body?.error }).toEqual({ status, error: code })
}

let seq = 0

export interface SeededTrack {
  trackId: string
  sectionIds: string[]
}

/** A track (and its playbook sections) by raw SQL: these suites do not depend on the track routes. */
export async function seedTrack(
  l: EventLeaf,
  opts: { countersign?: boolean; sections?: { title: string; body: string | null; required: boolean; type?: string }[] } = {},
): Promise<SeededTrack> {
  seq += 1
  const [t] = await l.app<{ id: string }[]>`
    INSERT INTO handover_track (key, name, countersign_required)
    VALUES (${`evt-${process.pid}-${seq}-${uid().slice(0, 8)}`}, 'Finanzreferat', ${opts.countersign ?? false}) RETURNING id`
  const sectionIds: string[] = []
  let order = 0
  for (const s of opts.sections ?? []) {
    order += 1
    const [row] = await l.app<{ id: string }[]>`
      INSERT INTO handover_section (track_id, section_type, source_kind, title, body, required, sort_order)
      VALUES (${t!.id}, ${s.type ?? 'contacts'}, 'guided', ${s.title}, ${s.body}, ${s.required}, ${order}) RETURNING id`
    sectionIds.push(row!.id)
  }
  return { trackId: t!.id, sectionIds }
}

export interface NewEvent {
  trackId: string
  outgoing: string
  incoming?: string | null
  termEnd?: string | null
  outgoingName?: string
  incomingName?: string
  requiredSteps?: { moduleId: string; stepId: string }[]
}

export async function createEvent(l: EventLeaf, e: NewEvent, actor = 'actor-admin'): Promise<any> {
  const r = await l.call(
    'POST',
    '/events',
    {
      trackId: e.trackId,
      outgoingUserId: e.outgoing,
      outgoingName: e.outgoingName ?? 'Alice Example',
      incomingUserId: e.incoming ?? null,
      incomingName: e.incomingName ?? (e.incoming ? 'Bob Example' : ''),
      termEnd: e.termEnd === undefined ? '2027-03-31' : e.termEnd,
      requiredSteps: e.requiredSteps ?? [],
    },
    actor,
  )
  if (r.status !== 201) throw new Error(`createEvent failed: ${r.status} ${JSON.stringify(r.body)}`)
  return r.body.data
}

export async function getEvent(l: EventLeaf, eventId: string): Promise<any> {
  const r = await l.call('GET', `/events/${eventId}`)
  if (r.status !== 200) throw new Error(`getEvent failed: ${r.status} ${JSON.stringify(r.body)}`)
  return r.body.data
}

export async function transition(l: EventLeaf, eventId: string, to: string): Promise<Reply> {
  return l.call('POST', `/events/${eventId}/transition`, { to })
}

/** PREPARING -> READY -> HANDOFF for an event whose gate is already clear. */
export async function toHandoff(l: EventLeaf, eventId: string): Promise<void> {
  for (const to of ['READY', 'HANDOFF']) {
    const r = await transition(l, eventId, to)
    if (r.status !== 200) throw new Error(`transition to ${to} failed: ${r.status} ${JSON.stringify(r.body)}`)
  }
}

export function signatoryOf(view: any, partyKind: string): any {
  const s = view.signatories.find((x: any) => x.partyKind === partyKind)
  if (!s) throw new Error(`no ${partyKind} signatory in ${JSON.stringify(view.signatories)}`)
  return s
}

export async function signAs(l: EventLeaf, view: any, partyKind: string, capacity = 'Referent Finanzen'): Promise<Reply> {
  const s = signatoryOf(view, partyKind)
  return l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: NOW_ISO(), capacity }, s.userId)
}

/** Outgoing and incoming sign: the floor with a successor. */
export async function signFloor(l: EventLeaf, eventId: string): Promise<void> {
  const view = await getEvent(l, eventId)
  for (const kind of ['outgoing', 'incoming']) {
    const r = await signAs(l, view, kind)
    if (r.status !== 200) throw new Error(`sign ${kind} failed: ${r.status} ${JSON.stringify(r.body)}`)
  }
}

/** Table counts the leaf must not move on a refused call. */
export async function rowCount(l: EventLeaf, table: string): Promise<number> {
  if (!/^handover_[a-z_]+$/.test(table)) throw new Error('bad table')
  const [r] = await l.root.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`)
  return r!.n
}

/**
 * Runs `during` while another connection holds the event row lock, and releases it once `waiting` calls
 * are queued behind it: the order of two racing calls is then decided by Postgres alone, which is what the
 * race tests want to assert an invariant over.
 */
export async function withEventLockHeld<T>(l: EventLeaf, eventId: string, waiting: number, during: () => Promise<T>): Promise<T> {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let locked!: () => void
  const lockedP = new Promise<void>((resolve) => {
    locked = resolve
  })
  const held = l.root.begin(async (tx) => {
    await tx`SELECT 1 FROM handover_event WHERE id = ${eventId} FOR UPDATE`
    locked()
    await gate
  })
  await lockedP
  try {
    const running = during()
    const deadline = Date.now() + 10_000
    for (;;) {
      const [w] = await l.admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = ${tenantHandoverDb(TENANT_A.id)} AND wait_event_type = 'Lock' AND state = 'active'`
      if (w!.n >= waiting) break
      if (Date.now() > deadline) throw new Error(`only ${w!.n} of ${waiting} calls are waiting on the event lock`)
      await new Promise((r) => setTimeout(r, 25))
    }
    release()
    await held
    return await running
  } finally {
    release()
    await held.catch(() => {})
  }
}

/** What the snapshot tables hold for one event, as stored: the input of verifySnapshot. */
export async function storedSnapshot(l: EventLeaf, snapshotId: string) {
  const [snap] = await l.app<{ payload: unknown; content_hash: string; event_id: string; audit_log_id: string | null; audit_row_hash: string | null; finalized_at: Date | null }[]>`
    SELECT payload, content_hash, event_id, audit_log_id::text AS audit_log_id, audit_row_hash, finalized_at FROM handover_snapshot WHERE id = ${snapshotId}`
  const values = await l.app<{ path: string; value: string | null; salt: string | null }[]>`
    SELECT path, value, salt FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId} ORDER BY path`
  const redactions = await l.app<{ path: string; reason: string; actor: string }[]>`
    SELECT path, reason, actor FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId} ORDER BY path`
  return { snap: snap!, values, redactions }
}

/** A handover with the floor signed and the event frozen: HANDOFF, outgoing and incoming signed, snapshot written. */
export async function frozenEvent(
  l: EventLeaf,
  opts: { termEnd?: string | null; outgoing?: string; incoming?: string; outgoingName?: string; incomingName?: string; trackId?: string } = {},
): Promise<{ view: any; snapshotId: string; contentHash: string; trackId: string }> {
  const trackId = opts.trackId ?? (await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'Frau Muster, Raum 12', required: true }] })).trackId
  const created = await createEvent(l, {
    trackId,
    outgoing: opts.outgoing ?? uid(),
    incoming: opts.incoming ?? uid(),
    ...(opts.termEnd !== undefined ? { termEnd: opts.termEnd } : {}),
    ...(opts.outgoingName ? { outgoingName: opts.outgoingName } : {}),
    ...(opts.incomingName ? { incomingName: opts.incomingName } : {}),
  })
  await toHandoff(l, created.id)
  await signFloor(l, created.id)
  const r = await l.call('POST', `/events/${created.id}/freeze`, {})
  if (r.status !== 200) throw new Error(`freeze failed: ${r.status} ${JSON.stringify(r.body)}`)
  return { view: await getEvent(l, created.id), snapshotId: r.body.data.snapshotId, contentHash: r.body.data.contentHash, trackId }
}
