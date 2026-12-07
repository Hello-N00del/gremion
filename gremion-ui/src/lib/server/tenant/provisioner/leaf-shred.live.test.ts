// The live leaf executor against a real Postgres server. Skipped unless LEAF_SHRED_TEST_PG_URL names a
// throwaway server (an admin login on its maintenance database, never a shared one).
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LEAF_SPECS, leafExecutor, postgresLeafConnection } from './leaf-shred'

const URL_ADMIN = process.env.LEAF_SHRED_TEST_PG_URL
const ID = '0190c5e0-1a2b-7c3d-8e4f-0123456789ab'
const OTHER = '0190c5e0-1a2b-7c3d-8e4f-0123456789ac'

describe.skipIf(!URL_ADMIN)('leaf shred against a live server', () => {
  let admin: postgres.Sql
  const exists = async (name: string) => (await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`).length > 0

  beforeAll(() => {
    admin = postgres(URL_ADMIN!, { max: 1, onnotice: () => {} })
  })
  afterAll(async () => {
    await admin.end({ timeout: 5 })
  })

  async function seed(prefix: string, slug: string, ids: string[]) {
    for (const name of [`${prefix}control`, `${prefix}${slug}`]) if (!(await exists(name))) await admin.unsafe(`CREATE DATABASE "${name}"`)
    const u = new URL(URL_ADMIN!)
    u.pathname = `/${prefix}control`
    const control = postgres(u.toString(), { max: 1, onnotice: () => {} })
    try {
      await control.unsafe('CREATE TABLE IF NOT EXISTS tenant_catalog (tenant_id UUID PRIMARY KEY, slug TEXT NOT NULL UNIQUE, db_name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())')
      for (const [i, id] of ids.entries()) await control.unsafe('INSERT INTO tenant_catalog (tenant_id, slug, db_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, i === 0 ? slug : `${slug}-other`, `${prefix}${slug}`])
    } finally {
      await control.end({ timeout: 5 })
    }
  }
  async function catalogIds(prefix: string): Promise<string[]> {
    const u = new URL(URL_ADMIN!)
    u.pathname = `/${prefix}control`
    const control = postgres(u.toString(), { max: 1, onnotice: () => {} })
    try {
      return (await control`SELECT tenant_id::text AS id FROM tenant_catalog ORDER BY id`).map((r) => String(r.id))
    } finally {
      await control.end({ timeout: 5 })
    }
  }

  describe.each(LEAF_SPECS)('$module', (spec) => {
    const slug = 'lane6-my-club'
    it('removes the catalog row and drops the hyphenated slug database, leaving another customer alone, and repeats cleanly', async () => {
      await seed(spec.prefix, slug, [ID, OTHER])
      await admin.unsafe(`CREATE DATABASE "${spec.prefix}other-club"`).catch(() => undefined)
      const ex = leafExecutor(spec, postgresLeafConnection(URL_ADMIN!))
      try {
        await expect(ex.deleteCatalogRow(ID)).resolves.toBe(1)
        await expect(ex.dropDatabase(slug)).resolves.toBe(true)
        expect(await catalogIds(spec.prefix)).toEqual([OTHER])
        expect(await exists(`${spec.prefix}${slug}`)).toBe(false)
        expect(await exists(`${spec.prefix}other-club`)).toBe(true)
        await expect(ex.deleteCatalogRow(ID)).resolves.toBe(0)
        await expect(ex.dropDatabase(slug)).resolves.toBe(false)
      } finally {
        await ex.close?.()
        await admin.unsafe(`DROP DATABASE IF EXISTS "${spec.prefix}other-club" WITH (FORCE)`)
        await admin.unsafe(`DROP DATABASE IF EXISTS "${spec.prefix}control" WITH (FORCE)`)
      }
    })

    it('drops a database another session still has open (WITH FORCE)', async () => {
      await seed(spec.prefix, slug, [ID])
      const u = new URL(URL_ADMIN!)
      u.pathname = `/${spec.prefix}${slug}`
      const busy = postgres(u.toString(), { max: 1, onnotice: () => {} })
      await busy`SELECT 1`
      const ex = leafExecutor(spec, postgresLeafConnection(URL_ADMIN!))
      try {
        await ex.deleteCatalogRow(ID)
        await expect(ex.dropDatabase(slug)).resolves.toBe(true)
        expect(await exists(`${spec.prefix}${slug}`)).toBe(false)
      } finally {
        await busy.end({ timeout: 5 }).catch(() => undefined)
        await ex.close?.()
        await admin.unsafe(`DROP DATABASE IF EXISTS "${spec.prefix}control" WITH (FORCE)`)
      }
    })

    it('a customer that never reached the leaf (no control database, no slug database) is zero rows and not dropped', async () => {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${spec.prefix}control" WITH (FORCE)`)
      const ex = leafExecutor(spec, postgresLeafConnection(URL_ADMIN!))
      try {
        await expect(ex.deleteCatalogRow(ID)).resolves.toBe(0)
        await expect(ex.dropDatabase('lane6-never')).resolves.toBe(false)
      } finally {
        await ex.close?.()
      }
    })

    it('a control database without the catalog table is zero rows', async () => {
      await admin.unsafe(`CREATE DATABASE "${spec.prefix}control"`).catch(() => undefined)
      const ex = leafExecutor(spec, postgresLeafConnection(URL_ADMIN!))
      try {
        await expect(ex.deleteCatalogRow(ID)).resolves.toBe(0)
      } finally {
        await ex.close?.()
        await admin.unsafe(`DROP DATABASE IF EXISTS "${spec.prefix}control" WITH (FORCE)`)
      }
    })
  })
})
