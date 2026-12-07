/**
 * finance leaf: only the request path may create a customer's store.
 *
 * index.ts hands storeFor (claim the catalog row, create the database on first contact) to the API
 * routes alone. The healthz probe and the org-unit mirror resolver look customers up in the leaf's
 * own catalog and get storeForExisting, which attaches and never creates. This pins the wiring: a
 * background accessor switched back to the creating one turns it red.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const INDEX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.ts')

/** index.ts with comments removed, so a comment that names storeFor does not count as a call. */
const source = readFileSync(INDEX, 'utf-8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

describe('index.ts store wiring', () => {
  it('storeFor is called once, for the API routes', () => {
    const calls = source.match(/\bstoreFor\s*\(/g) ?? []
    expect(calls).toHaveLength(1)
    expect(source).toMatch(/const storeFn = \(tenant: Parameters<typeof storeFor>\[0\]\) => storeFor\(tenant\)/)
    expect(source).toMatch(/buildApiRoutes\(storeFn\)/)
  })

  it('the healthz probe takes the existing-only accessor', () => {
    expect(source).toMatch(/healthz:\s*\{[^}]*storeFn:\s*\(tenant\)\s*=>\s*storeForExisting\(tenant\)/)
  })

  it('the org-unit mirror resolver takes the existing-only accessor and acks a vanished customer', () => {
    expect(source).toMatch(/sqlOrgUnitMirrorStore\(await storeForExisting\(tenant\)\)/)
    expect(source).toMatch(/instanceof TenantNotProvisionedError/)
    expect(source).toMatch(/instanceof TenantDatabaseMissingError/)
  })

  it('the mirror resolver names the refusal class when it skips an event', () => {
    // a skipped event is acked and gone: the log line is what tells a missing database from an unknown tenant
    expect(source).toMatch(/instanceof TenantDatabaseMissingError\)\s*\{[^}]*console\.warn\([^)]*err\.code/)
  })
})
