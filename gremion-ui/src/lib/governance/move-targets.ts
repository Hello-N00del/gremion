// Which units a committee can be moved under, as the committee page offers it. This only shapes the list: the server checks every move again.

export interface TreeUnit {
  readonly id: string
  readonly parent_id: string | null
  readonly kind: string
  readonly name: string
}

/** The part of the kind catalogue that says which kind may sit under which (server: org-schema.ts). */
export interface PlacementRules {
  readonly kinds: Readonly<Record<string, { readonly allowedParentKinds: readonly string[] }>>
}

/**
 * The units `unitId` can sit under, its present parent included, in the order of `units`. A unit without a parent stays where it is: it is a top
 * unit, and a move stays below the same top unit. A unit never moves under itself or under something below it.
 */
export function moveTargets<U extends TreeUnit>(units: readonly U[], rules: PlacementRules, unitId: string): U[] {
  const byId = new Map(units.map((u) => [u.id, u]))
  const unit = byId.get(unitId)
  if (!unit?.parent_id) return []
  // the units from `id` up to its top unit; null when the chain loops or breaks off, then nothing is offered
  const chain = (id: string): string[] | null => {
    const seen: string[] = []
    let next: string | null = id
    while (next !== null) {
      const at = byId.get(next)
      if (!at || seen.includes(next)) return null
      seen.push(next)
      next = at.parent_id
    }
    return seen
  }
  const top = chain(unitId)?.at(-1)
  if (top === undefined) return []
  const allowed = rules.kinds[unit.kind]?.allowedParentKinds ?? []
  return units.filter((candidate) => {
    const up = chain(candidate.id)
    return up !== null && up.at(-1) === top && !up.includes(unitId) && allowed.includes(candidate.kind)
  })
}
