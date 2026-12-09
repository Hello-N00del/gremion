// modules/handover/test/support/tracks-leaf.ts
//
// The track suites' harness: a database in the state the lifecycle leaves it (provisionLikeLifecycle: owner
// role, migrations, blanket grant), the REAL leaf (buildApp) listening on a random loopback port, and a
// call() that speaks the leaf contract the way the app half does: guard headers, x-actor-id, and the scope of
// the caller (?units=&admin=). Raw inserts for rows the track routes never write (events, signatories) go
// through `raw`, a pool as the app role.
import { buildApp, type HandoverApp } from '../../src/app.ts'
import type { AddressInfo } from 'node:net'
import { APP_ROLE, connectAdmin, connectScratchDb, dropScratchDb, provisionLikeLifecycle, scratchServerUrlAs, tenantHandoverDb, type ScratchSql } from './scratch-pg.ts'
import { TENANT_A } from './tenants.ts'
import type { TenantRef } from '../../src/store/index.ts'

export const SECRET = 'tracks-test-secret'

export interface Scope {
  actor: string
  units?: readonly string[]
  admin?: boolean
}

export interface Answer {
  status: number
  /** The parsed JSON body ({ success, data } or { success: false, error, ... }). */
  body: { success: boolean; data?: any; error?: string; [k: string]: unknown }
}

export interface TracksLeaf {
  base: string
  raw: ScratchSql
  call(method: string, path: string, opts?: { as?: Scope; body?: unknown; headers?: Record<string, string> }): Promise<Answer>
  close(): Promise<void>
}

export async function startTracksLeaf(tenant: TenantRef = TENANT_A): Promise<TracksLeaf> {
  const admin = connectAdmin()
  const db = tenantHandoverDb(tenant.id)
  await provisionLikeLifecycle(admin, db)
  const raw = connectScratchDb(db, { max: 2, user: APP_ROLE })
  const app: HandoverApp = buildApp({ GREMION_HANDOVER_PG_URL: scratchServerUrlAs(APP_ROLE, 'scratch-only-not-a-secret'), INTERNAL_HANDOVER_SECRET: SECRET }, { log: () => {} })
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

  return {
    base,
    raw,
    async call(method, path, opts = {}) {
      const { as, body, headers } = opts
      let url = `${base}/api/v1${path}`
      if (as) {
        const q = new URLSearchParams()
        q.set('units', (as.units ?? []).join(','))
        q.set('admin', as.admin ? '1' : '0')
        url += (path.includes('?') ? '&' : '?') + q.toString()
      }
      const res = await fetch(url, {
        method,
        headers: {
          'x-internal-auth': SECRET,
          'x-tenant-id': tenant.id,
          'x-tenant-slug': tenant.slug,
          ...(as ? { 'x-actor-id': as.actor } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, body: (await res.json()) as Answer['body'] }
    },
    async close() {
      await app.close()
      await raw.end({ timeout: 5 })
      await dropScratchDb(admin, db)
      await admin.end({ timeout: 5 })
    },
  }
}

/** Fixture ids: canonical uuids, example.org style (no real data). */
export const ID = {
  ADMIN: '00000000-0000-4000-8000-0000000000a1',
  ALICE: '11111111-1111-4111-8111-111111111111',
  BOB: '22222222-2222-4222-8222-222222222222',
  CAROL: '33333333-3333-4333-8333-333333333333',
  STRANGER: '44444444-4444-4444-8444-444444444444',
  UNIT_A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  UNIT_B: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  UNIT_C: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  ROLE_1: 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1',
  ROLE_2: 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2',
  RANDOM: 'e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0',
} as const

export const ADMIN_SCOPE: Scope = { actor: ID.ADMIN, units: [], admin: true }
