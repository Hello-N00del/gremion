// The committee page tells a person when the files folder cannot take a new unit name. Its copy of the rule (the page cannot import server code) is
// run here beside this module's own over the same names, so the two cannot drift.
import { describe, it, expect } from 'vitest'
import { folderCanCarry } from '$lib/governance/folder-name'
import { isAddressableMountPoint } from './namespace'

const NAMES = [
  'Vorstand', 'AG Bau & Verkehr', 'Referat für Soziales (kommissarisch)', 'a.b..c', 'Ünï – "quoted" ?#:*<>|',
  '50% Stelle', 'AG Bau/Verkehr', 'back\\slash', 'tab\there', 'line\nbreak', 'nul\u0000', 'del\u007f',
]

describe('folderCanCarry, the committee page\'s copy of the folder name rule', () => {
  it.each(NAMES)('answers as the module does for %j', (name) => {
    expect(folderCanCarry(name)).toBe(isAddressableMountPoint(name))
  })

  it('the names cover both answers', () => {
    expect(new Set(NAMES.map(folderCanCarry))).toEqual(new Set([true, false]))
  })
})
