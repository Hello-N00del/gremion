// Manifest rights and page rights are catalogue keys (user management, U5). A manifest cannot invent a right, and a page cannot
// name one the catalogue does not hold; the module's own rights belong to its module.
import { describe, expect, it } from 'vitest'
import { assertManifestRights } from '$lib/rights/manifest-rights'
import { composeRights, MODULE_MANIFESTS } from './registry'
import type { ModuleManifest } from './types'

const manifest = (over: Partial<ModuleManifest> = {}): ModuleManifest => ({ id: 'demo', toggleable: true, pages: [], routePrefixes: [], ...over })

describe('the registered manifests', () => {
  it('pass the check, and composeRights is their declared rights in manifest order', () => {
    expect(() => assertManifestRights(MODULE_MANIFESTS)).not.toThrow()
    expect(composeRights()).toEqual(MODULE_MANIFESTS.flatMap((m) => m.rights ?? []))
  })
})

describe('assertManifestRights refuses', () => {
  it('a right that is not in the catalogue', () => {
    const bad = manifest({ rights: [{ key: 'not.a.right' as never, labelKey: 'rights.not.a.right' }] })
    expect(() => assertManifestRights([bad])).toThrow(/not\.a\.right.*catalogue/)
  })

  it('a label key that is not rights.<key>', () => {
    const bad = manifest({ rights: [{ key: 'files.use', labelKey: 'files.use' }] })
    expect(() => assertManifestRights([bad])).toThrow(/labelKey/)
  })

  it('a right declared twice, in one manifest or in two', () => {
    const r = { key: 'files.use' as const, labelKey: 'rights.files.use' }
    expect(() => assertManifestRights([manifest({ rights: [r, r] })])).toThrow(/twice/)
    expect(() => assertManifestRights([manifest({ id: 'a', rights: [r] }), manifest({ id: 'b', rights: [r] })])).toThrow(/twice/)
  })

  it('a page right that is not in the catalogue', () => {
    const bad = manifest({ pages: [{ segment: 'demo', minRole: 'member' as never, right: 'not.a.right' as never }] })
    expect(() => assertManifestRights([bad])).toThrow(/demo.*not\.a\.right/)
  })

  it('a page right of a module right the manifest does not declare (when it declares any)', () => {
    const bad = manifest({ rights: [{ key: 'files.use', labelKey: 'rights.files.use' }], pages: [{ segment: 'demo', minRole: 'member' as never, right: 'content.view' }] })
    expect(() => assertManifestRights([bad])).toThrow(/content\.view.*not among/)
    // a kernel right needs no declaration
    const ok = manifest({ rights: [{ key: 'files.use', labelKey: 'rights.files.use' }], pages: [{ segment: 'demo', minRole: 'member' as never, right: 'idt.members.view' }] })
    expect(() => assertManifestRights([ok])).not.toThrow()
  })

  it('a path-level page entry without a right, with a role of its own, or with a route parameter its segment does not hold', () => {
    expect(() => assertManifestRights([manifest({ pages: [{ segment: 'demo/x' }] })])).toThrow(/demo\/x.*no right/)
    expect(() => assertManifestRights([manifest({ pages: [{ segment: 'demo/x', right: 'idt.members.view', minRole: 'member' as never }] })])).toThrow(/demo\/x.*minRole/)
    expect(() => assertManifestRights([manifest({ pages: [{ segment: 'demo/[id]', right: 'idt.members.view', unitParam: 'unit' }] })])).toThrow(/\[unit\]/)
    expect(() => assertManifestRights([manifest({ pages: [{ segment: 'demo/[id]', right: 'idt.members.view', unitParam: 'id' }] })])).not.toThrow()
  })

  it('names every problem, not only the first', () => {
    const bad = manifest({ rights: [{ key: 'x.y' as never, labelKey: 'rights.x.y' }], pages: [{ segment: 'demo/x' }] })
    expect(() => assertManifestRights([bad])).toThrow(/x\.y[\s\S]*demo\/x/)
  })
})
