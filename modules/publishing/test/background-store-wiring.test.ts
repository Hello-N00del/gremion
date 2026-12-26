/**
 * publishing leaf: only the request path may create a customer's store.
 *
 * index.ts hands storeFor (claim the catalog row, create the database on first contact) to the API
 * routes alone. The CD migrate-only entry, the scheduler callbacks, the relay tick and the healthz probe walk the leaf's own
 * catalog and get storeForExisting, which attaches and never creates. This pins the wiring: a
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

/** The text between two markers of index.ts. */
function between(from: string, to: string): string {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  expect(start, `marker ${from}`).toBeGreaterThan(-1)
  expect(end, `marker ${to}`).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe('index.ts store wiring', () => {
  it('storeFor reaches the API routes alone: no other call, and no other reference passed as a value', () => {
    // counts every word-boundary use outside the import line, so `openStore: storeFor` is seen too
    const outsideImport = source.replace(/^import[^\n]*\n/gm, '')
    expect(outsideImport.match(/\bstoreFor\b/g) ?? []).toHaveLength(1)
    expect(source).toMatch(/buildApiRoutes\(\s*\(tenant\) => storeFor\(tenant\)/)
  })

  it('the CD migrate-only entry takes the existing-only accessor', () => {
    expect(source).toMatch(/runMigrateOnlyCli\(\{\s*openStore:\s*storeForExisting\s*\}\)/)
  })

  it('the healthz probe takes the existing-only accessor', () => {
    expect(source).toMatch(/healthz:\s*\{[^}]*storeFn:\s*\(tenant\) => storeForExisting\(tenant\)/)
  })

  it('every scheduler callback takes the existing-only accessor', () => {
    const scheduler = between('startScheduler({', 'const send = httpAuditPublisher(')
    expect(scheduler).not.toMatch(/\bstoreFor\s*\(/)
    expect(scheduler.match(/await storeForExisting\(tenant\)/g) ?? []).toHaveLength(3)
  })

  it("the scheduler's send claims only what is still scheduled and due", () => {
    const scheduler = between('startScheduler({', 'const relay = startRelayLoop')
    expect(scheduler).toMatch(/await dispatch\([^)]*\{[^}]*onlyIfDue: true/)
  })

  it('the relay tick takes the existing-only accessor', () => {
    expect(source).toMatch(/runRelayTick\(\{[^}]*storeFn:\s*\(tenant\) => storeForExisting\(tenant\)/)
  })
})
