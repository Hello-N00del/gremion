// packages/tenant-store/test/unit/handover-grant-copy-drift.test.ts
//
// Two test kits re-state the lifecycle's blanket grant to the app role (grantAppPrivileges in
// packages/tenant-store/src/lifecycle/enable.ts is not exported). A statement that the lifecycle adds,
// drops or rewords must show up in both copies, or the tests prove the module against a database
// state the lifecycle no longer produces. This pins the statement sets equal, as text. It lives here, beside the
// lifecycle, because a module test may not read kernel source (scripts/check-module-source-scan.mjs).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')

/** The statements of grantAppPrivileges, the format templates as written (`%I` for a quoted identifier). */
export function lifecycleStatements(source: string): string[] {
  const start = source.indexOf('export async function grantAppPrivileges')
  const end = source.indexOf('export async function openAsOwner')
  const body = source.slice(start, end)
  return [...body.matchAll(/execFormatted\(owned, '([^']+)'/g)].map((m) => m[1] as string).sort()
}

/** The statements a kit's grantLikeLifecycle runs, with its role constants and the schema turned into `%I`. */
export function copyStatements(source: string): string[] {
  const start = source.indexOf('function grantLikeLifecycle')
  const body = source.slice(start, source.indexOf('\n}\n', start))
  return [...body.matchAll(/owned\.unsafe\(`([^`]+)`\)/g)]
    .map((m) => (m[1] as string).replaceAll('"${APP_ROLE}"', '%I').replaceAll('"${OWNER_ROLE}"', '%I').replace(/SCHEMA public/, 'SCHEMA %I'))
    .sort()
}

describe('the test kits restate the lifecycle grant without drift', () => {
  const lifecycle = lifecycleStatements(read('../../src/lifecycle/enable.ts'))

  it('reads the real statements (a moved function must not turn this into an empty comparison)', () => {
    expect(lifecycle.length).toBeGreaterThanOrEqual(7)
    expect(lifecycle).toContain('GRANT USAGE ON SCHEMA %I TO %I')
    expect(lifecycle).toContain('REVOKE ALL ON TABLE public.schema_migrations FROM %I')
  })

  it('scratch-pg.ts (the leaf suites)', () => {
    expect(copyStatements(read('../../../../modules/handover/test/support/scratch-pg.ts'))).toEqual(lifecycle)
  })

  it('integration.testkit.ts (the app suites)', () => {
    expect(copyStatements(read('../../../../modules/handover/app/lib/server/handover/integration.testkit.ts'))).toEqual(lifecycle)
  })

  it('the extractor is not blind: a reworded statement is a difference', () => {
    const reworded = "async function grantLikeLifecycle(owned: Sql): Promise<void> {\n  await owned.unsafe(`GRANT USAGE ON SCHEMA public TO \"${APP_ROLE}\" WITH GRANT OPTION`)\n}\n"
    expect(copyStatements(reworded)).not.toEqual(lifecycle)
  })
})
