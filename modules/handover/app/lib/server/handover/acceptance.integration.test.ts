/**
 * Acceptance of the handover module on REAL PostgreSQL, through the route handlers the install runs, the real leaf
 * and the kernel's own audit chain: the whole life of one handover, from the office to the sealed PDF.
 *
 *   create a track bound to a role (the role's unit is resolved from the kernel) -> proposeTurnovers names the office
 *   about to change hands -> event from the proposal -> fill the required section -> READY -> HANDOFF -> a signature
 *   with a stale step-up is refused -> both parties sign with a fresh one -> the last signature finishes the event
 *   (freeze, audit entry, finalize) -> SIGNED.
 *
 * What is asserted about the result, none of it taken from the code that produced it:
 *   - the content hash the leaf stored equals the hash recomputed from the sealed structure (read over a separate
 *     administrative connection), and the leaf's own verification of every salted commitment is clean;
 *   - exactly ONE `handover.signed` audit row, whose new_value ends in that hash and which the snapshot points at, and
 *     the audit hash chain verifies (verifyAuditChain);
 *   - repeating the finish (a retry) changes nothing: the same snapshot, still one audit row;
 *   - the PDF is served (200, a PDF), and a stranger (a member of no unit, no party) gets 404 on the event, the
 *     snapshot and the PDF: never 403, never data;
 *   - with config.modules.handover switched off, /api/handover/* and /handover answer 403 at the module gate while the
 *     board, the calendar and /dashboard are not touched by it.
 * The kernel reads of the proposal are the real ones (committee_roles, role_assignments in the customer's kernel
 * database); only the display-name lookup (a Keycloak call, not data access) is replaced.
 *
 * Needs a throwaway server: ISOLATION_TENANT_PG_URL, or the one DATABASE_URL names (see integration.testkit.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { assertNonProductionDbUrl } from '../../../../tests/integration/assert-safe-test-db-url'
import { runWithTenant } from '$lib/server/tenant/context'
import { verifyAuditChain } from '$lib/server/audit-db'
import { moduleGateResponse } from '$lib/server/module-gate'
import type { GremionConfig } from '$lib/server/config'
import { proposeTurnovers } from './proposal'
import { api, fingerprint, HANDOVER_MODULE_ROOT, seedAssignment, seedKernel, startHarness, uid, type Customer, type Harness, type KernelSeed } from './integration.testkit'

// The display-name lookup asks Keycloak: not data access, and out of scope here.
vi.mock('$lib/server/identity/display-names', () => ({
  getDisplayNameResolver: () => ({
    resolveMany: async (ids: readonly string[]) => new Map(ids.map((id) => [id, id === uid('alice') ? 'Alice Example' : id === uid('bob') ? 'Bob Example' : id])),
  }),
}))

const ADMIN = { id: uid('admin'), roles: ['member', 'it-admin'] }
const ALICE = { id: uid('alice'), roles: ['member'] }
const BOB = { id: uid('bob'), roles: ['member'] }
const STRANGER = { id: uid('stranger'), roles: ['member'] }

const DAY = 86_400_000
const dayOf = (offsetDays: number): string => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10)

let harness: Harness
let c: Customer
let kernel: KernelSeed
let trackId = ''
let sectionId = ''
let eventId = ''
let snapshotId = ''
let contentHash = ''
let signatories: { id: string; partyKind: string }[] = []

beforeAll(async () => {
  // guard at import, like every harness that creates or drops a database
  assertNonProductionDbUrl(process.env.DATABASE_URL ?? '', 'DATABASE_URL')
  harness = await startHarness(['A'], { harnessDatabaseUrl: process.env.DATABASE_URL })
  c = harness.customers.A!
  // the roster: alice and bob belong to the unit; the stranger belongs to nothing
  kernel = await seedKernel(c, { unitName: 'Vorstand', roleName: 'Vorsitz', members: [ALICE.id, BOB.id] })
  // alice's term ends in 20 days; bob follows on the day it ends
  await seedAssignment(c, kernel.roleId, ALICE.id, dayOf(-340), dayOf(20))
  await seedAssignment(c, kernel.roleId, BOB.id, dayOf(20), dayOf(385))
}, 240_000)

afterAll(async () => {
  await harness?.close()
}, 60_000)

describe('the handover module, from the office to the sealed PDF (real Postgres, real leaf, real audit chain)', () => {
  it('an admin creates a track bound to a role and a required section; the role is resolved to its unit', async () => {
    const admin = api(c, ADMIN)
    const track = await admin.createTrack({ name: 'Vorsitz', bindings: [{ kind: 'role', roleId: kernel.roleId }] })
    expect(track.status, JSON.stringify(track.body)).toBe(201)
    trackId = track.body.data.id
    expect(track.body.data.bindings).toEqual([expect.objectContaining({ kind: 'role', roleId: kernel.roleId, resolvedOrgUnitId: kernel.unitId })])
    const section = await admin.createSection(trackId, { sourceKind: 'guided', sectionType: 'where_things_live', title: 'Ablage', required: true })
    expect(section.status, JSON.stringify(section.body)).toBe(201)
    sectionId = section.body.data.id
  })

  it('proposeTurnovers names the office that is about to change hands, with the successor, from the real kernel tables', async () => {
    const proposals = await runWithTenant(c.ctx, () => proposeTurnovers({ now: new Date() }))
    expect(proposals).toEqual([
      {
        trackId,
        roleId: kernel.roleId,
        unitId: kernel.unitId,
        outgoing: { userId: ALICE.id, displayName: 'Alice Example' },
        incoming: { userId: BOB.id, displayName: 'Bob Example' },
        termEnd: dayOf(20),
      },
    ])
  })

  it('the event is created from the proposal; the gate stays shut until the required section is filled, then READY and HANDOFF', async () => {
    const admin = api(c, ADMIN)
    const alice = api(c, ALICE)
    const created = await admin.createEvent({ trackId, outgoingUserId: ALICE.id, incomingUserId: BOB.id, termEnd: dayOf(20) })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    eventId = created.body.data.id
    expect(created.body.data.state).toBe('PREPARING')
    expect(created.body.data.signatories.map((s: { partyKind: string }) => s.partyKind).sort()).toEqual(['incoming', 'outgoing'])
    signatories = created.body.data.signatories

    const blocked = await alice.transition(eventId, 'READY')
    expect(blocked.status, 'an empty required section must block READY').toBe(422)

    const filled = await alice.saveSection(trackId, { sectionId, body: 'Der Schluessel liegt im Tresor des Sekretariats.' })
    expect(filled.status, JSON.stringify(filled.body)).toBe(200)
    expect((await alice.transition(eventId, 'READY')).status).toBe(200)
    const handoff = await alice.transition(eventId, 'HANDOFF')
    expect(handoff.status, JSON.stringify(handoff.body)).toBe(200)
    expect(handoff.body.data.state).toBe('HANDOFF')
  })

  it('a signature with a stale step-up is refused 401 STEP_UP_REQUIRED and records nothing; a stranger cannot sign for a party', async () => {
    const outgoing = signatories.find((s) => s.partyKind === 'outgoing')!
    const stale = await api(c, { ...ALICE, loa: 2, authTime: Math.floor(Date.now() / 1000) - 3600 }).sign(eventId, outgoing.id, 'Vorsitz')
    expect(stale.status).toBe(401)
    expect(stale.body).toMatchObject({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    const lowLoa = await api(c, { ...ALICE, loa: 1 }).sign(eventId, outgoing.id, 'Vorsitz')
    expect(lowLoa.status).toBe(401)
    expect((await api(c, BOB).sign(eventId, outgoing.id, 'Vorsitz')).status, 'somebody else signing for the party').toBe(403)
    const view = (await api(c, ADMIN).readEvent(eventId)).body.data
    expect(view.signatories.every((s: { signedAt: string | null }) => s.signedAt === null)).toBe(true)
    expect(view.state).toBe('HANDOFF')
  })

  it('both parties sign with a fresh step-up; the last signature finishes the event: SIGNED, with its snapshot', async () => {
    const outgoing = signatories.find((s) => s.partyKind === 'outgoing')!
    const incoming = signatories.find((s) => s.partyKind === 'incoming')!
    const first = await api(c, ALICE).sign(eventId, outgoing.id, 'Vorsitz')
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.data.state).toBe('HANDOFF')
    expect(first.body.data.floor.ok).toBe(false)
    // a double click on the same signature is a repeat, not a second signature
    expect((await api(c, ALICE).sign(eventId, outgoing.id, 'Vorsitz')).status).toBe(200)
    const last = await api(c, BOB).sign(eventId, incoming.id, 'Nachfolge')
    expect(last.status, JSON.stringify(last.body)).toBe(200)
    expect(last.body.data.state).toBe('SIGNED')
    expect(last.body.data.frozen).toBe(true)
    expect(last.body.data.snapshotPending).toBe(false)
    snapshotId = last.body.data.snapshotId
    expect(snapshotId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('the stored hash equals the hash recomputed from the sealed structure, and every salted commitment verifies', async () => {
    const [stored] = await c.leafAdmin<{ payload: unknown; content_hash: string; audit_log_id: string; audit_row_hash: string; finalized_at: Date | null }[]>`
      SELECT payload, content_hash, audit_log_id::text AS audit_log_id, audit_row_hash, finalized_at FROM handover_snapshot WHERE id = ${snapshotId}`
    expect(stored).toBeDefined()
    contentHash = stored!.content_hash
    const logic = (await import(/* @vite-ignore */ path.join(HANDOVER_MODULE_ROOT, 'src', 'logic', 'snapshot.ts'))) as {
      computeContentHash(structure: unknown): string
      verifySnapshot(payload: unknown, values: unknown[], redacted: string[], expected?: string): { ok: boolean; badPaths: string[] }
    }
    expect(logic.computeContentHash(stored!.payload)).toBe(contentHash)
    const values = await c.leafAdmin<{ path: string; value: string | null; salt: string | null }[]>`SELECT path, value, salt FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId}`
    expect(values.length).toBeGreaterThan(0)
    expect(logic.verifySnapshot(stored!.payload, values, [], contentHash)).toEqual({ ok: true, badPaths: [] })
    // the section text the person wrote is in the sealed values
    expect(values.some((v) => v.value === 'Der Schluessel liegt im Tresor des Sekretariats.')).toBe(true)
    expect(stored!.finalized_at).not.toBeNull()

    // the route answers the same hash and a clean verdict
    const read = await api(c, ADMIN).readSnapshot(snapshotId)
    expect(read.status).toBe(200)
    expect(read.body.data).toMatchObject({ contentHash, verification: { ok: true, badPaths: [] } })
  })

  it('exactly one handover.signed audit row carries the hash, the snapshot points at it, and the chain verifies', async () => {
    const rows = await c.kernel<{ id: string; row_hash: string; new_value: string; user_id: string }[]>`
      SELECT id::text AS id, row_hash, new_value, user_id FROM audit_log WHERE field = 'handover.signed' ORDER BY id`
    expect(rows).toHaveLength(1)
    expect(rows[0]!.new_value).toBe(`${eventId}:${contentHash}`)
    expect(rows[0]!.new_value.endsWith(contentHash)).toBe(true)
    const [snap] = await c.leafAdmin<{ audit_log_id: string; audit_row_hash: string }[]>`SELECT audit_log_id::text AS audit_log_id, audit_row_hash FROM handover_snapshot WHERE id = ${snapshotId}`
    expect(snap).toEqual({ audit_log_id: rows[0]!.id, audit_row_hash: rows[0]!.row_hash })
    expect(await runWithTenant(c.ctx, () => verifyAuditChain())).toEqual({ ok: true })
  })

  it('repeating the finish changes nothing: the same snapshot, still one audit row and the same handover database (the event only touches its updated_at)', async () => {
    const before = await fingerprint(c, { ignoreColumns: ['updated_at'] })
    const again = await api(c, ADMIN).finish(eventId)
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(again.body.data).toMatchObject({ state: 'SIGNED', snapshotId, snapshotPending: false })
    expect(await fingerprint(c, { ignoreColumns: ['updated_at'] })).toBe(before)
    const [{ n }] = await c.kernel<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE field = 'handover.signed'`
    expect(n).toBe(1)
  })

  it('the sealed PDF is served to a party, to the unit and to an admin', async () => {
    for (const who of [ALICE, BOB, ADMIN]) {
      const res = await api(c, who).pdf(snapshotId)
      expect(res.status, `${who.id} must get the PDF`).toBe(200)
      expect(res.response!.headers.get('content-type')).toBe('application/pdf')
      const bytes = new Uint8Array(await res.response!.arrayBuffer())
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
      expect(bytes.byteLength).toBeGreaterThan(500)
    }
  })

  it('a stranger gets 404 on the event, the snapshot, the PDF and the track, and the list is empty: never 403, never data', async () => {
    const stranger = api(c, STRANGER)
    for (const [what, reply] of [
      ['event', await stranger.readEvent(eventId)],
      ['snapshot', await stranger.readSnapshot(snapshotId)],
      ['pdf', await stranger.pdf(snapshotId)],
      ['track', await stranger.readTrack(trackId)],
    ] as const) {
      expect(reply.status, what).toBe(404)
      expect(JSON.stringify(reply.body), what).not.toContain(contentHash)
      expect(JSON.stringify(reply.body), what).not.toContain('Tresor')
    }
    expect((await stranger.listTracks()).body.data).toEqual([])
    expect((await stranger.listEvents()).body.data).toEqual([])
    // the same id typed in another spelling, and an id that does not exist, answer alike
    expect((await stranger.readEvent(eventId.toUpperCase())).status).toBe(404)
    expect((await stranger.readEvent(uid('nothing'))).status).toBe(404)
  })

  it('with the module switched off (config.modules.handover = false) /api/handover/* and /handover answer 403, and the board, the calendar and /dashboard are not touched', async () => {
    const off = { modules: { handover: false, board: true, calendar: true } } as unknown as GremionConfig
    const on = { modules: { handover: true, board: true, calendar: true } } as unknown as GremionConfig
    for (const p of ['/api/handover/tracks', `/api/handover/events/${eventId}`, `/api/handover/snapshots/${snapshotId}`, `/handover/snapshots/${snapshotId}/pdf`, '/handover']) {
      const res = await moduleGateResponse(p, off)
      expect(res?.status, `${p} with the module off`).toBe(403)
      expect(await moduleGateResponse(p, on), `${p} with the module on`).toBeNull()
    }
    const others = ['/tasks', '/api/board', '/api/board/some-board', '/calendar', '/api/calendar', '/dashboard']
    for (const p of others) expect(await moduleGateResponse(p, off), `${p} with handover off`).toBeNull()
    // control: these are real prefixes of those modules (not names that no gate would ever match): switch the board and the calendar off instead
    const othersOff = { modules: { handover: true, board: false, calendar: false } } as unknown as GremionConfig
    for (const p of ['/tasks', '/api/board', '/api/board/some-board', '/calendar', '/api/calendar']) {
      expect((await moduleGateResponse(p, othersOff))?.status, `${p} with its module off`).toBe(403)
    }
    expect(await moduleGateResponse('/dashboard', othersOff), '/dashboard belongs to no switchable module').toBeNull()
  })
})
