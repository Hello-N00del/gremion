// The check a module manifest is held to (user management, U5): the rights it declares and the rights its pages name are
// keys of the catalogue of @gremion/rights. A manifest cannot invent a right; a page cannot name one the catalogue does not hold;
// a module that declares rights names its own module rights only. Pure and server-side: the registry itself stays free of the
// catalogue so the rail's client bundle does not carry it.
import { rightDef } from '@gremion/rights'
import type { ModuleManifest } from '$lib/modules/types'

/** Throws one Error that lists every problem. */
export function assertManifestRights(manifests: readonly ModuleManifest[]): void {
  const problems: string[] = []
  const declared = new Set<string>()
  for (const m of manifests) {
    for (const d of m.rights ?? []) {
      if (rightDef(d.key) === undefined) problems.push(`${m.id}: right ${d.key} is not in the catalogue`)
      if (d.labelKey !== `rights.${d.key}`) problems.push(`${m.id}: labelKey of ${d.key} is ${d.labelKey}, expected rights.${d.key}`)
      if (declared.has(d.key)) problems.push(`${m.id}: right ${d.key} is declared twice`)
      declared.add(d.key)
    }
    for (const p of m.pages) {
      if (p.segment.includes('/')) {
        if (p.right === undefined) problems.push(`${m.id}: path-level page ${p.segment} has no right`)
        if (p.minRole !== undefined) problems.push(`${m.id}: path-level page ${p.segment} carries a minRole (its old gate is its first segment's)`)
        if (p.unitParam !== undefined && !p.segment.includes(`[${p.unitParam}]`)) problems.push(`${m.id}: path-level page ${p.segment} names a unit parameter [${p.unitParam}] its segment does not hold`)
      }
      if (p.right === undefined) continue
      const def = rightDef(p.right)
      if (def === undefined) problems.push(`${m.id}: page ${p.segment} names ${p.right}, which is not in the catalogue`)
      else if (m.rights !== undefined && def.moduleKey !== null && !m.rights.some((d) => d.key === p.right)) {
        problems.push(`${m.id}: page ${p.segment} names ${p.right}, which is not among the rights ${m.id} declares`)
      }
    }
  }
  if (problems.length > 0) throw new Error(`manifest rights are not consistent with the catalogue:\n  ${problems.join('\n  ')}`)
}
