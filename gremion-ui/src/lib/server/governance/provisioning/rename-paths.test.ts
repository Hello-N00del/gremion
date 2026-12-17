import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

// A unit's name is carried to the external resources that bear it (its Nextcloud folder) only by
// updateOrgUnitProvisioned: it marks the ledger row due in the same transaction as the name. A route or job that
// writes the name with the bare updateOrgUnit would save the name and leave the folder under the old one.
// This reads the source on disk: every caller of the bare function is named here, with the reason it may stay.

const SRC = join(import.meta.dirname, '..', '..', '..', '..')

/** Callers of the bare updateOrgUnit that never pass a name. */
const MAY_CALL_BARE: Record<string, string> = {
  'lib/server/governance/provisioning/orchestrator.ts': 'updateOrgUnitProvisioned itself: it wraps the call in the transaction that marks the row due',
  'routes/api/committees/[id]/child-term/+server.ts': 'patches the child term only',
  // U10a: the roster's Bearer client has a method of the same name; it is the kernel API's route, never the anchor writer above
  'lib/server/roster/kernel-writes.ts': 'the kernel API client: its updateOrgUnit is the kernel route (a rename goes to the kernel first, then through updateOrgUnitProvisioned)',
  'lib/server/roster/unit-writer.ts': 'calls the kernel route updateOrgUnit (archive, group member role), no name',
}

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== 'paraglide') sources(p, out)
    } else if (/\.(ts|svelte)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}

describe('every path that can rename a unit goes through updateOrgUnitProvisioned', () => {
  it('only the named callers use the bare updateOrgUnit, and none of them passes a name', () => {
    const callers = sources(SRC)
      .map((f) => ({ file: relative(SRC, f).replaceAll('\\', '/'), text: readFileSync(f, 'utf8') }))
      .filter((f) => /\bupdateOrgUnit\(/.test(f.text) && f.file !== 'lib/server/governance/org-units-db.ts')
    expect(callers.map((c) => c.file).sort()).toEqual(Object.keys(MAY_CALL_BARE).sort())
    const childTerm = callers.find((c) => c.file.endsWith('child-term/+server.ts'))!
    expect(/updateOrgUnit\([^)]*\bname\b/.test(childTerm.text)).toBe(false)
  })

  it('nothing reaches the bare update through the orgUnitsDb object (its update is updateOrgUnit under another name)', () => {
    const users = sources(SRC)
      .map((f) => ({ file: relative(SRC, f).replaceAll('\\', '/'), text: readFileSync(f, 'utf8') }))
      .filter((f) => /\borgUnitsDb\b/.test(f.text) && f.file !== 'lib/server/governance/org-units-db.ts')
    expect(users.map((u) => u.file)).toEqual([])
  })

  it('the committee PATCH route renames through updateOrgUnitProvisioned', () => {
    const route = readFileSync(join(SRC, 'routes/api/governance/committees/[id]/+server.ts'), 'utf8')
    expect(route).toMatch(/updateOrgUnitProvisioned\(params\.id, parsed\.data\)/)
    expect(route).not.toMatch(/\bupdateOrgUnit\(/)
  })
})
