// TDD 14 (brief s.5.8, Q11): no role comparison in kernel API code outside the
// PDP. Scope: services/kernel-api/src/** minus src/authz/**, and all of
// packages/service-auth/src/**, the sign-in check the services share. A hit in
// another owner's code stops the unit; there is no exemption list. The scan is
// watched failing on a seeded TS check, a seeded SQL predicate, and zero files
// in either folder.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CAPABILITIES, ROLES } from '../../src/authz/catalogue.ts'

const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url))
/**
 * `over`: the scan of a folder must find more files than this.
 * `exempt`: a folder directly below `dir` that is not scanned, the PDP of the kernel API.
 */
const SCOPES: { name: string; dir: string; over: number; exempt?: string }[] = [
  { name: 'services/kernel-api/src', dir: folder('../../src/'), over: 5, exempt: 'authz' },
  { name: 'packages/service-auth/src', dir: folder('../../../../packages/service-auth/src/'), over: 0 },
]
const KEYS = [...ROLES.map((r) => r.key), ...CAPABILITIES.map((c) => c.key)]
const esc = (k: string) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const KEY_ALT = KEYS.map(esc).join('|')

const TS_PATTERNS: RegExp[] = [
  /\b(role|roles|roleKey|grantKind)\s*[!=]==?/,
  new RegExp(`\\.includes\\(\\s*['"](?:${KEY_ALT})`),
  new RegExp(`case\\s+['"](?:${KEY_ALT})['"]`),
  new RegExp(`['"](?:${KEY_ALT})['"]\\s+in\\b`),
  /\bhasRole\(/,
  // a comparison against a role/capability literal, on either side, whatever the other operand is called
  new RegExp(`[!=]==?\\s*['"](?:${KEY_ALT})['"]`),
  new RegExp(`['"](?:${KEY_ALT})['"]\\s*[!=]==?`),
]
const SQL_PATTERN = /\b(role_key|capability_key|grant_kind)\s*(=|<>|!=|IN\b)/i

export function scanText(text: string): string[] {
  const hits: string[] = []
  text.split('\n').forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '')
    if (TS_PATTERNS.some((p) => p.test(code))) hits.push(`${i + 1}: ${line.trim()}`)
    // SQL only inside string or template literals
    if (/['"`]/.test(code) && SQL_PATTERN.test(code)) hits.push(`${i + 1}: ${line.trim()}`)
  })
  return hits
}

function walk(scope: { dir: string; exempt?: string }, at = scope.dir, out: string[] = []): string[] {
  for (const name of readdirSync(at)) {
    const p = join(at, name)
    if (statSync(p).isDirectory()) {
      if (relative(scope.dir, p).replaceAll('\\', '/') === scope.exempt) continue
      walk(scope, p, out)
    } else if (/\.(ts|mts)$/.test(name)) out.push(p)
  }
  return out
}

describe('no role comparison outside the PDP', () => {
  it.each(SCOPES)('scans at least one file of $name (zero files is a failure, not a pass)', (scope) => {
    expect(walk(scope).length).toBeGreaterThan(scope.over)
  })
  it.each(SCOPES)('finds nothing in $name', (scope) => {
    const found = walk(scope).flatMap((f) => scanText(readFileSync(f, 'utf8')).map((h) => `${relative(scope.dir, f)}:${h}`))
    expect(found).toEqual([])
  })
  it('is watched failing: a seeded TS check, TS includes, a seeded SQL predicate', () => {
    expect(scanText("if (claims.role === 'council_admin') allow()").length).toBeGreaterThan(0)
    expect(scanText("if (roles.includes('finance')) allow()").length).toBeGreaterThan(0)
    expect(scanText("const q = `SELECT 1 FROM idt.authz_grant WHERE role_key = 'finance'`").length).toBeGreaterThan(0)
    expect(scanText('const x = hasRole(user, a)').length).toBeGreaterThan(0)
  })
  it('is watched failing on a comparison against a role or capability LITERAL whatever the left side is', () => {
    expect(scanText("if (k === 'council_admin') allow()").length).toBeGreaterThan(0)
    expect(scanText("if ('finance' !== grant.k) deny()").length).toBeGreaterThan(0)
    expect(scanText('if (x.key == "fin.expense.approve") allow()').length).toBeGreaterThan(0)
    expect(scanText("return KEYS.filter((k) => k !== 'member')").length).toBeGreaterThan(0)
  })
  it('does not flag harmless text', () => {
    expect(scanText('const roleLabel = 1\nreturn tenant.status === "active"')).toEqual([])
  })
})
