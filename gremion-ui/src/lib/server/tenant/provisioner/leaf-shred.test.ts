// The leaf slug databases a customer delete removes: content_<slug>, newsletter_<slug>, finance_<slug>, and each
// leaf's catalog row. Over a fake connection that records every statement, so the identifiers, their quoting,
// the order and the "nothing is sent for a hostile slug" rule are pinned without a server.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LEAF_SPECS, buildLeafPlans, leafExecutor, type LeafSpec, type LeafSqlConnection } from './leaf-shred'

const ID = '0190c5e0-1a2b-7c3d-8e4f-0123456789ab'
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..')

interface Sent {
  database: string | null
  sql: string
  params: readonly unknown[]
}

/** A server that has the named databases and, in the control database, optionally the catalog table. */
function fakeConn(opts: { databases?: string[]; catalog?: boolean; failOn?: RegExp } = {}) {
  const sent: Sent[] = []
  const databases = new Set(opts.databases ?? [])
  let closed = 0
  const conn: LeafSqlConnection = {
    async query(database, sql, params = []) {
      sent.push({ database, sql, params })
      if (opts.failOn?.test(sql)) throw new Error('boom: statement failed')
      if (/FROM pg_database/.test(sql)) return { rows: databases.has(String(params[0])) ? [{ one: 1 }] : [], count: 0 }
      if (/to_regclass/.test(sql)) return { rows: [{ t: opts.catalog === false ? null : 'tenant_catalog' }], count: 1 }
      if (/^DELETE FROM tenant_catalog/.test(sql)) return { rows: [], count: 1 }
      if (/^DROP DATABASE/.test(sql)) {
        const m = /DROP DATABASE IF EXISTS "(.*)" WITH/.exec(sql)
        if (m) databases.delete(m[1])
        return { rows: [], count: 0 }
      }
      return { rows: [], count: 0 }
    },
    async close() {
      closed++
    },
  }
  return { conn, sent, databases, closedCount: () => closed }
}

const spec = (module: string): LeafSpec => LEAF_SPECS.find((s) => s.module === module)!

describe('LEAF_SPECS', () => {
  it('covers content, publishing and finance with the prefixes the leaves create their databases under', () => {
    expect(LEAF_SPECS.map((s) => [s.module, s.serverId, s.prefix])).toEqual([
      ['content', 'content', 'content_'],
      ['publishing', 'newsletter', 'newsletter_'],
      ['finance', 'finance', 'finance_'],
    ])
  })

  it('names, for each module, the postgres server its manifest declares', () => {
    for (const s of LEAF_SPECS) {
      const manifest = JSON.parse(readFileSync(join(REPO, 'modules', s.module, 'module.json'), 'utf8')) as { runtime: { database: { postgresService: string } } }
      expect(manifest.runtime.database.postgresService, s.module).toBe(`${s.serverId}-postgres`)
    }
  })
})

describe.each(LEAF_SPECS)('leafExecutor — $module', (s) => {
  const control = `${s.prefix}control`

  it('deletes the customer row from the leaf control database', async () => {
    const f = fakeConn({ databases: [control], catalog: true })
    await leafExecutor(s, f.conn).deleteCatalogRow(ID)
    const del = f.sent.find((x) => /^DELETE FROM tenant_catalog/.test(x.sql))!
    expect(del.database).toBe(control)
    expect(del.sql).toBe('DELETE FROM tenant_catalog WHERE tenant_id = $1::uuid')
    expect(del.params).toEqual([ID])
  })

  it('treats a control database that was never created as zero rows, without connecting to it', async () => {
    const f = fakeConn({ databases: [] })
    await expect(leafExecutor(s, f.conn).deleteCatalogRow(ID)).resolves.toBe(0)
    expect(f.sent.some((x) => x.database === control)).toBe(false)
  })

  it('treats a control database without the catalog table as zero rows', async () => {
    const f = fakeConn({ databases: [control], catalog: false })
    await expect(leafExecutor(s, f.conn).deleteCatalogRow(ID)).resolves.toBe(0)
    expect(f.sent.some((x) => /^DELETE/.test(x.sql))).toBe(false)
  })

  it('drops <prefix><slug> from the maintenance connection with its identifier quoted, hyphens included', async () => {
    const f = fakeConn({ databases: [`${s.prefix}my-club`] })
    await expect(leafExecutor(s, f.conn).dropDatabase('my-club')).resolves.toBe(true)
    const drop = f.sent.find((x) => /^DROP DATABASE/.test(x.sql))!
    expect(drop.database).toBeNull()
    expect(drop.sql).toBe(`DROP DATABASE IF EXISTS "${s.prefix}my-club" WITH (FORCE)`)
    expect(f.databases.has(`${s.prefix}my-club`)).toBe(false)
  })

  it('reports an absent database as not dropped and is safe to repeat', async () => {
    const f = fakeConn({ databases: [] })
    const ex = leafExecutor(s, f.conn)
    await expect(ex.dropDatabase('my-club')).resolves.toBe(false)
    await expect(ex.dropDatabase('my-club')).resolves.toBe(false)
  })

  it('a failing drop propagates, so the delete stops before the tombstone', async () => {
    const f = fakeConn({ databases: [`${s.prefix}club`], failOn: /^DROP DATABASE/ })
    await expect(leafExecutor(s, f.conn).dropDatabase('club')).rejects.toThrow(/boom/)
  })

  it.each([['x"; DROP DATABASE postgres; --'], ['control'], ['Upper'], [''], ['a'.repeat(31)], ['with space'], ['a/../b']])(
    'rejects the slug %j before any statement is sent',
    async (slug) => {
      const f = fakeConn({ databases: [`${s.prefix}${slug}`, control] })
      await expect(leafExecutor(s, f.conn).dropDatabase(slug)).rejects.toThrow(/invalid slug/)
      expect(f.sent).toEqual([])
    },
  )

  it.each([['not-a-uuid'], [`${ID}'; DROP TABLE tenant_catalog; --`], ['']])('rejects the tenant id %j before any statement is sent', async (id) => {
    const f = fakeConn({ databases: [control] })
    await expect(leafExecutor(s, f.conn).deleteCatalogRow(id)).rejects.toThrow(/tenant id/)
    expect(f.sent).toEqual([])
  })

  it('closes its connection once', async () => {
    const f = fakeConn()
    await leafExecutor(s, f.conn).close()
    expect(f.closedCount()).toBe(1)
  })
})

describe('buildLeafPlans', () => {
  const URL_OK = 'postgresql://admin:pw@content-postgres:5432/postgres'
  const ALL = new Set(['content', 'publishing', 'finance'])
  const envAll = {
    MODULE_PG_ADMIN_CONTENT_FILE: '/run/c',
    MODULE_PG_ADMIN_NEWSLETTER_FILE: '/run/n',
    MODULE_PG_ADMIN_FINANCE_FILE: '/run/f',
  }
  const files = (m: Record<string, string>) => (p: string) => (p in m ? m[p] : null)

  function plans(over: { env?: Record<string, string | undefined>; files?: Record<string, string>; deployed?: ReadonlySet<string> } = {}) {
    const opened: string[] = []
    const result = buildLeafPlans({
      env: over.env ?? envAll,
      readFile: files(over.files ?? { '/run/c': URL_OK, '/run/n': URL_OK, '/run/f': URL_OK }),
      deployed: over.deployed ?? ALL,
      connect: (url) => {
        opened.push(url)
        return fakeConn().conn
      },
    })
    return { result, opened, byModule: Object.fromEntries(result.map((p) => [p.module, p])) }
  }

  it('is ready for every deployed leaf that has a usable admin credential, and connects only when opened', () => {
    const p = plans()
    expect(p.result.map((x) => [x.module, x.state])).toEqual([
      ['content', 'ready'],
      ['publishing', 'ready'],
      ['finance', 'ready'],
    ])
    expect(p.opened).toEqual([])
    const ready = p.byModule.publishing
    if (ready.state !== 'ready') throw new Error('unreachable')
    ready.open()
    expect(p.opened).toEqual([URL_OK])
  })

  it('reads the newsletter credential for the publishing module', () => {
    const opened: string[] = []
    const r = buildLeafPlans({
      env: envAll,
      readFile: files({ '/run/c': 'postgresql://a:b@c-postgres:5432/postgres', '/run/n': 'postgresql://a:b@newsletter-postgres:5432/postgres', '/run/f': 'postgresql://a:b@f-postgres:5432/postgres' }),
      deployed: ALL,
      connect: (u) => {
        opened.push(u)
        return fakeConn().conn
      },
    })
    const pub = r.find((x) => x.module === 'publishing')!
    if (pub.state !== 'ready') throw new Error('unreachable')
    pub.open()
    expect(opened).toEqual(['postgresql://a:b@newsletter-postgres:5432/postgres'])
  })

  it('names a module outside the release catalogue as not deployed', () => {
    const p = plans({ deployed: new Set(['content', 'publishing']) })
    expect(p.byModule.finance.state).toBe('not-deployed')
    expect(p.byModule.content.state).toBe('ready')
  })

  it('a not deployed module needs no credential', () => {
    const p = plans({ deployed: new Set(['content', 'publishing']), env: { ...envAll, MODULE_PG_ADMIN_FINANCE_FILE: undefined } })
    expect(p.byModule.finance.state).toBe('not-deployed')
  })

  it('a deployed module whose credential variable is unset has no credential, and the detail names the variable', () => {
    const p = plans({ env: { ...envAll, MODULE_PG_ADMIN_NEWSLETTER_FILE: undefined } })
    const x = p.byModule.publishing
    expect(x.state).toBe('no-credential')
    expect(x.state === 'no-credential' && x.detail).toMatch(/MODULE_PG_ADMIN_NEWSLETTER_FILE/)
  })

  it.each([
    ['a missing file', {}, /does not exist/],
    ['an empty file', { '/run/c': '  \n' }, /empty/],
    ['a value that is not a URL', { '/run/c': 'not a url' }, /not a URL/],
    ['a value that is not postgres', { '/run/c': 'https://example.org/x' }, /postgres/],
    ['the pooler by name', { '/run/c': 'postgresql://a:b@pgbouncer-x:5432/postgres' }, /pooler/],
    ['the pooler by port', { '/run/c': 'postgresql://a:b@c-postgres:6432/postgres' }, /pooler/],
  ])('%s is no credential', (_name, files_, detail) => {
    const p = plans({ files: { '/run/n': URL_OK, '/run/f': URL_OK, ...files_ } })
    const x = p.byModule.content
    expect(x.state).toBe('no-credential')
    expect(x.state === 'no-credential' && x.detail).toMatch(detail)
  })

  it('the executor an open() returns drops the leaf database it names', async () => {
    const f = fakeConn({ databases: ['content_club'] })
    const r = buildLeafPlans({ env: envAll, readFile: files({ '/run/c': URL_OK, '/run/n': URL_OK, '/run/f': URL_OK }), deployed: ALL, connect: () => f.conn })
    const c = r.find((x) => x.module === 'content')!
    if (c.state !== 'ready') throw new Error('unreachable')
    const ex = c.open()
    await expect(ex.dropDatabase('club')).resolves.toBe(true)
    await ex.close?.()
    expect(f.closedCount()).toBe(1)
  })
})

describe('the content leaf spec', () => {
  it('is the one a slug-named database is derived from', () => {
    expect(spec('content').prefix + 'club').toBe('content_club')
  })
})
