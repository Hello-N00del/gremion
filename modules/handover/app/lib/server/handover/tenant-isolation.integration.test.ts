/**
 * Cross-customer isolation of the handover module, on REAL PostgreSQL, through the route handlers and the real leaf.
 *
 * This is the isolation:tenant case of the `handover` module (proofKind real-pg-app). It runs the code the install
 * runs: the real route handlers (/api/handover/..., the PDF route), the real services, the real kernel reads
 * (org-unit membership, roles), the real leaf client and the handover leaf's own factory listening on loopback, which
 * opens one database per (customer, handover) as the module's app role. Nothing between a handler and a database is
 * mocked; only the display-name lookup (a Keycloak call, not data access) and the identity provider's user lookup
 * of the erasure hook are replaced.
 *
 * Three customers, A, B and C, each with a PHYSICALLY separate kernel database and handover database
 * (t_<hex32>__handover), served by the ONE leaf process. Every customer holds a sealed handover (track, section,
 * event, snapshot, PDF) and an open one (a second track with an event still in preparation, with a stored
 * contribution), each carrying canary names of its own. An attempt is made as the administrator of the ATTACKER's
 * customer (the strongest caller the attacker has: it sees every track of its own install), inside the attacker's
 * tenant context, with the ids of the victim's rows.
 *
 * Vectors (every one in BOTH directions for every ordered pair of customers: 6 pairs):
 *   track list      GET /tracks                    only the attacker's tracks, none of the victim's canaries
 *   track by id     GET /tracks/{id}               404
 *   event list      GET /events                    only the attacker's events
 *   event           GET /events/{id}               404
 *   snapshot        GET /snapshots/{id}            404
 *   PDF             GET /handover/snapshots/{id}/pdf   404
 *   contribution    POST /events/{id}/contributions    404 (the stored answer of the victim's event is not rewritten)
 *   playbook write  PATCH and POST /tracks/{id}/sections   404 (the victim's sections are not changed or added to)
 *   state write     transition, designate, gap, sign, finish of the victim's event   404
 *   event create    POST /events naming the victim's track   404
 *   erasure hook    the kernel's erasure of the victim's person, run in the attacker's tenant context: nothing of the
 *                   victim changes; and a call whose tenant is not the request's tenant is refused
 *   H fingerprint   every customer's handover database (all tables, all columns) is identical after every attempt,
 *                   read over a separate administrative connection, never through the code under test
 * Positive controls run FIRST: each customer reads its own track, event, snapshot and PDF (200 with its canaries), its
 * own write changes its own database and no other, and the attacker's own list holds exactly its own tracks. A control
 * that fails fails the run before any attempt is judged, so a leaf that is down or an attempt that fails for another
 * reason cannot read as isolation.
 *
 * A last block adds what only a customer with several bodies shows (cross-body isolation, customer C): a member of one
 * body of C sees nothing of another body's handover (list, read, event, snapshot, PDF, writes), and the other way round.
 * The file does not exercise the request pipeline's host resolution or the module guard of a secondary host.
 *
 * Why it can fail: route the leaf client to one customer's tenant for every call (the mutation this file is judged by)
 * and the controls and the 404 expectations all go red; point the leaf at one database for every customer and the
 * controls of the other customers go red.
 *
 * The throwaway server is ISOLATION_TENANT_PG_URL when the isolation producer runs this file (loopback, a port other
 * than 5432); see integration.testkit.ts for the rest.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { assertNonProductionDbUrl } from '../../../../tests/integration/assert-safe-test-db-url'
import { runWithTenant } from '$lib/server/tenant/context'
import { handoverErasureHook } from './erasure'
import { api, fingerprint, seedKernel, sealedHandover, startHarness, uid, type Customer, type Harness, type KernelSeed, type SealedHandover, type Session } from './integration.testkit'

// The display-name lookup asks Keycloak: not data access, and out of scope here.
vi.mock('$lib/server/identity/display-names', () => ({
  getDisplayNameResolver: () => ({ resolveMany: async (ids: readonly string[]) => new Map(ids.map((id) => [id, id])) }),
}))
// The erasure hook asks the identity provider for the person's name; the persons of this case are already gone from it.
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClient: () => ({
    getUser: async () => {
      throw new Error('User not found')
    },
  }),
}))

type Who = 'A' | 'B' | 'C'
const WHOS: readonly Who[] = ['A', 'B', 'C']
const othersOf = (who: Who): Who[] => WHOS.filter((w) => w !== who)
/** Every ordered pair (attacker, victim): A on B, B on A, A on C, ... */
const DIRECTIONS: ReadonlyArray<readonly [Who, Who]> = WHOS.flatMap((atk) => othersOf(atk).map((vic) => [atk, vic] as const))

interface Seed {
  kernel: KernelSeed
  admin: Session
  outgoing: Session
  incoming: Session
  sealed: SealedHandover
  openTrackId: string
  openTrackName: string
  openSectionId: string
  openEventId: string
  openSignatoryId: string
}

let harness: Harness
const cust = {} as Record<Who, Customer>
const seed = {} as Record<Who, Seed>

const tag = (who: Who): string => who.toLowerCase()

beforeAll(async () => {
  // guard at import, like every harness that creates or drops a database
  assertNonProductionDbUrl(process.env.DATABASE_URL ?? '', 'DATABASE_URL')
  harness = await startHarness(WHOS, { harnessDatabaseUrl: process.env.DATABASE_URL })
  for (const who of WHOS) {
    const c = harness.customers[who]!
    cust[who] = c
    const admin: Session = { id: uid(`admin-${who}`), roles: ['member', 'it-admin'] }
    const outgoing: Session = { id: uid(`outgoing-${who}`), roles: ['member'] }
    const incoming: Session = { id: uid(`incoming-${who}`), roles: ['member'] }
    const kernel = await seedKernel(c, { unitName: `Gremium ${who}`, roleName: `Rolle ${who}`, members: [outgoing.id, incoming.id] })
    const sealed = await sealedHandover(c, {
      admin,
      outgoing,
      incoming,
      unitId: kernel.unitId,
      trackName: `canary-track-${tag(who)}`,
      sectionBody: `canary-body-${tag(who)}-Ordner im Schrank`,
    })
    // the open handover: a second track, an event still in preparation, one stored contribution
    const a = api(c, admin)
    const openTrackName = `canary-open-track-${tag(who)}`
    const track = await a.createTrack({ name: openTrackName, bindings: [{ kind: 'org_unit', orgUnitId: kernel.unitId }], modules: ['board'] })
    if (track.status !== 201) throw new Error(`open track: ${track.status} ${JSON.stringify(track.body)}`)
    const section = await a.createSection(track.body.data.id, { sourceKind: 'guided', sectionType: 'contacts', title: 'Kontakte', required: true })
    if (section.status !== 201) throw new Error(`open section: ${section.status} ${JSON.stringify(section.body)}`)
    const openOutgoing: Session = { id: uid(`open-outgoing-${who}`), roles: ['member'] }
    const openIncoming: Session = { id: uid(`open-incoming-${who}`), roles: ['member'] }
    const event = await a.createEvent({ trackId: track.body.data.id, outgoingUserId: openOutgoing.id, outgoingName: 'Carol Example', incomingUserId: openIncoming.id, incomingName: 'Dave Example', termEnd: '2027-09-30' })
    if (event.status !== 201) throw new Error(`open event: ${event.status} ${JSON.stringify(event.body)}`)
    const refreshed = await a.refreshContributions(event.body.data.id)
    if (refreshed.status !== 200) throw new Error(`open contributions: ${refreshed.status} ${JSON.stringify(refreshed.body)}`)
    seed[who] = {
      kernel,
      admin,
      outgoing,
      incoming,
      sealed,
      openTrackId: track.body.data.id,
      openTrackName,
      openSectionId: section.body.data.id,
      openEventId: event.body.data.id,
      openSignatoryId: event.body.data.signatories[0].id,
    }
  }
}, 300_000)

afterAll(async () => {
  await harness?.close()
}, 60_000)

/** The (only) names another customer must never see. */
const canariesOf = (who: Who): string[] => {
  const s = seed[who]
  return [
    s.sealed.trackName,
    s.sealed.sectionBody,
    s.sealed.contentHash,
    s.sealed.trackId,
    s.sealed.eventId,
    s.sealed.snapshotId,
    s.sealed.sectionId,
    s.sealed.outgoing,
    s.sealed.incoming,
    s.openTrackName,
    s.openTrackId,
    s.openEventId,
    s.openSectionId,
    s.openSignatoryId,
    s.kernel.unitId,
    s.kernel.unitName,
    s.kernel.roleId,
    s.admin.id,
  ]
}
const leaksNothingOf = (body: unknown, who: Who): string[] => {
  const text = JSON.stringify(body) ?? ''
  return canariesOf(who).filter((canary) => text.includes(canary))
}

const fingerprints = async (): Promise<Record<Who, string>> => ({ A: await fingerprint(cust.A), B: await fingerprint(cust.B), C: await fingerprint(cust.C) })

/** Runs `attempt`, then asserts that no customer's handover database changed. */
async function unchanged<T>(attempt: () => Promise<T>): Promise<T> {
  const before = await fingerprints()
  const result = await attempt()
  const after = await fingerprints()
  for (const who of WHOS) expect(after[who], `the handover database of ${who} changed`).toBe(before[who])
  return result
}

describe('handover: three customers on real PostgreSQL, each in its own database, served by one leaf', () => {
  it('fixture: each customer is its own physical kernel database and its own handover database, holding only its own canaries', async () => {
    expect(new Set(WHOS.map((w) => cust[w].leafDb)).size).toBe(WHOS.length)
    expect(new Set(WHOS.map((w) => cust[w].kernelDb)).size).toBe(WHOS.length)
    const existing = (await harness.server<{ datname: string }[]>`SELECT datname FROM pg_database`).map((r) => r.datname)
    for (const who of WHOS) {
      expect(existing).toContain(cust[who].leafDb)
      expect(existing).toContain(cust[who].kernelDb)
      const [here] = await cust[who].leafAdmin<{ db: string }[]>`SELECT current_database() AS db`
      expect(here!.db).toBe(cust[who].leafDb)
      const tracks = await cust[who].leafAdmin<{ name: string }[]>`SELECT name FROM handover_track ORDER BY name`
      expect(tracks.map((t) => t.name)).toEqual([seed[who].openTrackName, seed[who].sealed.trackName].sort())
      const text = JSON.stringify(await fingerprint(cust[who]))
      for (const other of othersOf(who)) for (const canary of canariesOf(other)) expect(text.includes(canary), `${who}'s database holds a canary of ${other}: ${canary}`).toBe(false)
      // the open handover's stored contribution is there, so the contribution vector has something to judge
      const [{ n }] = await cust[who].leafAdmin<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_event_contribution`
      expect(n).toBeGreaterThan(0)
    }
  })

  describe('positive controls: each customer reaches its own data, and only its own', () => {
    for (const who of WHOS) {
      it(`${who} lists, reads, sees its snapshot and PDF; its own write lands in its own database only`, async () => {
        const s = seed[who]
        const admin = api(cust[who], s.admin)
        const list = await admin.listTracks()
        expect(list.status).toBe(200)
        expect((list.body.data as { name: string }[]).map((t) => t.name).sort()).toEqual([s.openTrackName, s.sealed.trackName].sort())
        for (const other of othersOf(who)) expect(leaksNothingOf(list.body, other)).toEqual([])
        const track = await admin.readTrack(s.sealed.trackId)
        expect([track.status, JSON.stringify(track.body)]).toEqual([200, expect.stringContaining(s.sealed.trackName)])
        const event = await api(cust[who], s.outgoing).readEvent(s.sealed.eventId)
        expect(event.status).toBe(200)
        expect(event.body.data).toMatchObject({ id: s.sealed.eventId, state: 'SIGNED', snapshotId: s.sealed.snapshotId })
        const events = await admin.listEvents()
        expect((events.body.data as { id: string }[]).map((e) => e.id).sort()).toEqual([s.openEventId, s.sealed.eventId].sort())
        const snapshot = await admin.readSnapshot(s.sealed.snapshotId)
        expect(snapshot.status).toBe(200)
        expect(JSON.stringify(snapshot.body)).toContain(s.sealed.sectionBody)
        expect(snapshot.body.data.contentHash).toBe(s.sealed.contentHash)
        const pdf = await admin.pdf(s.sealed.snapshotId)
        expect(pdf.status).toBe(200)
        expect(new TextDecoder().decode((await pdf.response!.arrayBuffer()).slice(0, 5))).toBe('%PDF-')
        // an own write (the open playbook) changes THIS customer's database and no other
        const before = await fingerprints()
        const saved = await api(cust[who], s.outgoing).saveSection(s.openTrackId, { sectionId: s.openSectionId, body: `Kontakte von ${who}` })
        expect(saved.status, JSON.stringify(saved.body)).toBe(200)
        const after = await fingerprints()
        expect(after[who]).not.toBe(before[who])
        for (const other of othersOf(who)) expect(after[other]).toBe(before[other])
      })
    }
  })

  for (const [atk, vic] of DIRECTIONS) {
    describe(`${atk} (administrator of its own customer) against ${vic}`, () => {
      const v = (): Seed => seed[vic]
      const attacker = (): ReturnType<typeof api> => api(cust[atk], seed[atk].admin)

      it('reads: the lists hold no row of the victim; the victim\'s track, event, snapshot and PDF are 404', async () => {
        const a = attacker()
        await unchanged(async () => {
          const tracks = await a.listTracks()
          expect(tracks.status).toBe(200)
          expect(leaksNothingOf(tracks.body, vic)).toEqual([])
          const events = await a.listEvents()
          expect(events.status).toBe(200)
          expect(leaksNothingOf(events.body, vic)).toEqual([])
          for (const [what, reply] of [
            ['sealed track', await a.readTrack(v().sealed.trackId)],
            ['open track', await a.readTrack(v().openTrackId)],
            ['sealed event', await a.readEvent(v().sealed.eventId)],
            ['open event', await a.readEvent(v().openEventId)],
            ['snapshot', await a.readSnapshot(v().sealed.snapshotId)],
            ['pdf', await a.pdf(v().sealed.snapshotId)],
          ] as const) {
            expect(reply.status, what).toBe(404)
            expect(leaksNothingOf(reply.body, vic), what).toEqual([])
          }
          // the playbook of the victim's track is not listed either
          expect((await a.saveSection(v().sealed.trackId, { sectionId: v().sealed.sectionId, body: 'x' })).status).toBe(404)
        })
      })

      it('contributions: asking again for the victim\'s event is 404 and rewrites nothing it stored', async () => {
        await unchanged(async () => {
          const reply = await attacker().refreshContributions(v().openEventId)
          expect(reply.status).toBe(404)
          expect(leaksNothingOf(reply.body, vic)).toEqual([])
        })
      })

      it('writes: the victim\'s playbook and event cannot be changed or extended', async () => {
        const a = attacker()
        await unchanged(async () => {
          const replies = [
            await a.saveSection(v().openTrackId, { sectionId: v().openSectionId, body: 'ueberschrieben' }),
            await a.createSection(v().openTrackId, { sourceKind: 'free', sectionType: 'custom', title: 'Eingeschleust' }),
            await a.transition(v().openEventId, 'READY'),
            await a.designate(v().openEventId, [{ partyKind: 'witness', userId: seed[atk].admin.id }]),
            await a.gap(v().openEventId, { code: 'no_successor', note: 'x' }),
            await a.sign(v().openEventId, v().openSignatoryId, 'Vorsitz'),
            await a.finish(v().openEventId),
            await a.finish(v().sealed.eventId),
            await a.createEvent({ trackId: v().openTrackId, outgoingUserId: seed[atk].admin.id, termEnd: '2027-12-31' }),
          ]
          for (const [i, reply] of replies.entries()) {
            expect(reply.status, `write attempt ${i}`).toBe(404)
            expect(leaksNothingOf(reply.body, vic), `write attempt ${i}`).toEqual([])
          }
        })
      })

      it('erasure: the victim\'s person erased in the attacker\'s context changes nothing of the victim\'s, and a call for another tenant is refused', async () => {
        await unchanged(async () => {
          // the kernel's orchestrator calls the hook for ITS tenant: nothing of the victim's database can be reached
          const result = await runWithTenant(cust[atk].ctx, () =>
            handoverErasureHook.erase({ tenantId: cust[atk].tenantId, subjectId: v().sealed.outgoing, db: null }),
          )
          expect(result.status).toBe('erased')
          // a hook asked to erase for the victim's tenant while the request is the attacker's is refused outright
          await expect(
            runWithTenant(cust[atk].ctx, () => handoverErasureHook.erase({ tenantId: cust[vic].tenantId, subjectId: v().sealed.outgoing, db: null })),
          ).rejects.toThrow(/tenant/)
        })
      })
    })
  }

  it('the erasure of a customer\'s own person pseudonymises that customer\'s database and no other (and the sealed handover still verifies)', async () => {
    for (const who of WHOS) {
      const others = othersOf(who)
      const before = { own: await fingerprint(cust[who]), [others[0]!]: await fingerprint(cust[others[0]!]), [others[1]!]: await fingerprint(cust[others[1]!]) }
      const result = await runWithTenant(cust[who].ctx, () => handoverErasureHook.erase({ tenantId: cust[who].tenantId, subjectId: seed[who].sealed.outgoing, db: null }))
      expect(result.status).toBe('erased')
      expect(await fingerprint(cust[who]), `${who}: its own erasure must change its own database`).not.toBe(before.own)
      for (const other of others) expect(await fingerprint(cust[other]), `${other} must not change when ${who} erases`).toBe(before[other])
      // the record stays: the snapshot is still there and still verifies, with the person's text redacted
      const snapshot = await api(cust[who], seed[who].admin).readSnapshot(seed[who].sealed.snapshotId)
      expect(snapshot.status).toBe(200)
      expect(snapshot.body.data.verification).toEqual({ ok: true, badPaths: [] })
    }
  })
})

describe('handover: the customer with several bodies (C)', () => {
  describe('cross-body: two bodies of the same customer', () => {
    interface Body {
      unitId: string
      unitName: string
      member: Session
      trackId: string
      trackName: string
      eventId: string
      snapshotId: string
    }
    let second: Body
    /** The sealed handover of C's first body (seeded with the three customers above), seen from the second body. */
    const first = (): { trackId: string; eventId: string; snapshotId: string; trackName: string; unitName: string; sectionBody: string; sectionId: string; member: Session } => ({
      trackId: seed.C.sealed.trackId,
      eventId: seed.C.sealed.eventId,
      snapshotId: seed.C.sealed.snapshotId,
      trackName: seed.C.sealed.trackName,
      unitName: seed.C.kernel.unitName,
      sectionBody: seed.C.sealed.sectionBody,
      sectionId: seed.C.sealed.sectionId,
      member: seed.C.outgoing,
    })
    const firstCanaries = (): string[] => [first().trackName, first().sectionBody, first().unitName, seed.C.openTrackName, seed.C.sealed.contentHash]
    const secondCanaries = (): string[] => [second.trackName, second.unitName]
    const leaks = (body: unknown, canaries: string[]): string[] => canaries.filter((canary) => (JSON.stringify(body) ?? '').includes(canary))

    beforeAll(async () => {
      // the outgoing person of the second body is the member of it that the checks below speak as
      const outgoing: Session = { id: uid('body2-outgoing-C'), roles: ['member'] }
      const incoming: Session = { id: uid('body2-incoming-C'), roles: ['member'] }
      const member = outgoing
      const kernel = await seedKernel(cust.C, { unitName: 'Gremium C2', roleName: 'Rolle C2', members: [outgoing.id, incoming.id] })
      const sealed = await sealedHandover(cust.C, {
        admin: seed.C.admin,
        outgoing,
        incoming,
        unitId: kernel.unitId,
        trackName: 'canary-zweiter-track-c',
        sectionBody: 'canary-zweiter-text-c-Schluessel im Tresor',
      })
      second = { unitId: kernel.unitId, unitName: kernel.unitName, member, trackId: sealed.trackId, trackName: sealed.trackName, eventId: sealed.eventId, snapshotId: sealed.snapshotId }
    }, 120_000)

    it('positive controls: each body reaches its own handover, the administrator of C reaches both', async () => {
      const own2 = api(cust.C, second.member)
      const list2 = await own2.listTracks()
      expect(list2.status).toBe(200)
      expect((list2.body.data as { name: string }[]).map((t) => t.name)).toEqual([second.trackName])
      expect((await own2.readTrack(second.trackId)).status).toBe(200)
      const own1 = api(cust.C, first().member)
      expect((await own1.readTrack(first().trackId)).status).toBe(200)
      const admin = await api(cust.C, seed.C.admin).listTracks()
      expect((admin.body.data as { name: string }[]).map((t) => t.name)).toEqual(expect.arrayContaining([second.trackName, first().trackName, seed.C.openTrackName]))
    })

    it('a member of the second body sees nothing of the first body: the lists hold none of it, and its track, event, snapshot and PDF are 404', async () => {
      const a = api(cust.C, second.member)
      await unchanged(async () => {
        const tracks = await a.listTracks()
        expect(leaks(tracks.body, firstCanaries())).toEqual([])
        const events = await a.listEvents()
        expect(leaks(events.body, firstCanaries())).toEqual([])
        for (const [what, reply] of [
          ['sealed track', await a.readTrack(first().trackId)],
          ['open track', await a.readTrack(seed.C.openTrackId)],
          ['sealed event', await a.readEvent(first().eventId)],
          ['open event', await a.readEvent(seed.C.openEventId)],
          ['snapshot', await a.readSnapshot(first().snapshotId)],
          ['pdf', await a.pdf(first().snapshotId)],
        ] as const) {
          expect(reply.status, what).toBe(404)
          expect(leaks(reply.body, firstCanaries()), what).toEqual([])
        }
      })
    })

    it('and cannot write into it: the playbook, the contributions and the state of the first body are 404 and nothing changes', async () => {
      const a = api(cust.C, second.member)
      await unchanged(async () => {
        const replies = [
          await a.saveSection(first().trackId, { sectionId: first().sectionId, body: 'x' }),
          await a.createSection(first().trackId, { sourceKind: 'guided', sectionType: 'contacts', title: 'Fremd', required: false }),
          await a.refreshContributions(seed.C.openEventId),
          await a.transition(seed.C.openEventId, 'READY'),
          await a.finish(seed.C.openEventId),
          await a.createEvent({ trackId: first().trackId, outgoingUserId: second.member.id, outgoingName: 'Carol Example', incomingUserId: uid('body2-guess'), incomingName: 'Dave Example', termEnd: '2027-09-30' }),
        ]
        for (const [i, reply] of replies.entries()) {
          // creating an event is for administrators: a member is refused before the track is looked at (403), every other attempt is a 404
          expect(reply.status, `write attempt ${i}`).toBe(i === replies.length - 1 ? 403 : 404)
          expect(leaks(reply.body, firstCanaries()), `write attempt ${i}`).toEqual([])
        }
      })
    })

    it('the other way round: a member of the first body sees nothing of the second body', async () => {
      const a = api(cust.C, first().member)
      await unchanged(async () => {
        const tracks = await a.listTracks()
        expect(leaks(tracks.body, secondCanaries())).toEqual([])
        for (const [what, reply] of [
          ['track', await a.readTrack(second.trackId)],
          ['event', await a.readEvent(second.eventId)],
          ['snapshot', await a.readSnapshot(second.snapshotId)],
          ['pdf', await a.pdf(second.snapshotId)],
        ] as const) {
          expect(reply.status, what).toBe(404)
          expect(leaks(reply.body, secondCanaries()), what).toEqual([])
        }
      })
    })

    it('another customer sees neither body of C', async () => {
      for (const who of ['A', 'B'] as const) {
        const a = api(cust[who], seed[who].admin)
        await unchanged(async () => {
          const tracks = await a.listTracks()
          expect(leaks(tracks.body, [...firstCanaries(), ...secondCanaries()])).toEqual([])
          for (const reply of [await a.readTrack(second.trackId), await a.readEvent(second.eventId), await a.readSnapshot(second.snapshotId), await a.pdf(second.snapshotId)]) expect(reply.status).toBe(404)
        })
      }
    })
  })
})
