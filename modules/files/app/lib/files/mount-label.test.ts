import { describe, expect, it } from 'vitest'
import { isOtherCustomersMount, mountKeyOf, stripMountSuffix } from './mount-label'

describe('isOtherCustomersMount', () => {
  const key = '1efb7da1c9'
  it('is false for this customer, for plain names and for names with another bracket', () => {
    expect(isOtherCustomersMount('Vorstand (1efb7da1c9-0a1b2c3d)', key)).toBe(false)
    expect(isOtherCustomersMount('Vorstand', key)).toBe(false)
    expect(isOtherCustomersMount('Sitzung (2026)', key)).toBe(false)
  })

  it("is true for another customer's key with a unit fragment, whatever else is known", () => {
    expect(isOtherCustomersMount('Vorstand (f6ddcbee9b-0a1b2c3d)', key, { ownsGroup: true, unitName: 'Vorstand (f6ddcbee9b-0a1b2c3d)' })).toBe(true)
  })

  it("reads the bare form as a unit name when the recorded group or the unit name shows the folder is the unit's", () => {
    const mount = 'Projekt (2024123456)'
    expect(isOtherCustomersMount(mount, key)).toBe(true)
    expect(isOtherCustomersMount(mount, key, { ownsGroup: true })).toBe(false)
    expect(isOtherCustomersMount(mount, key, { unitName: 'Projekt (2024123456)' })).toBe(false)
    expect(isOtherCustomersMount(mount, key, { unitName: 'Projekt' })).toBe(true)
  })
})

// A group folder's mount point carries its customer's key and a fragment of the unit id; members are shown the plain unit name.
describe('stripMountSuffix', () => {
  it('removes the customer key and the unit fragment from the end of a mount point', () => {
    expect(stripMountSuffix('Vorstand (1efb7da1c9-0a1b2c3d)', '1efb7da1c9')).toBe('Vorstand')
  })

  it('also removes the key alone (a folder made by the first namespace release)', () => {
    expect(stripMountSuffix('Vorstand (1efb7da1c9)', '1efb7da1c9')).toBe('Vorstand')
  })

  it('leaves a name without the key as it is (a folder made before the namespace, or a plain subfolder)', () => {
    expect(stripMountSuffix('Vorstand', '1efb7da1c9')).toBe('Vorstand')
    expect(stripMountSuffix('Sitzung (2026)', '1efb7da1c9')).toBe('Sitzung (2026)')
  })

  it("leaves another customer's key alone: it is never this customer's to hide", () => {
    expect(stripMountSuffix('Vorstand (f6ddcbee9b-0a1b2c3d)', '1efb7da1c9')).toBe('Vorstand (f6ddcbee9b-0a1b2c3d)')
    expect(stripMountSuffix('Vorstand (f6ddcbee9b)', '1efb7da1c9')).toBe('Vorstand (f6ddcbee9b)')
  })

  it('does nothing without a key, and never returns an empty name', () => {
    expect(stripMountSuffix('Vorstand (1efb7da1c9)', '')).toBe('Vorstand (1efb7da1c9)')
    expect(stripMountSuffix(' (1efb7da1c9-0a1b2c3d)', '1efb7da1c9')).toBe(' (1efb7da1c9-0a1b2c3d)')
  })

  it('strips only the suffix at the end: a bracket inside the unit name stays', () => {
    expect(stripMountSuffix('Sitzung (2026) (1efb7da1c9-0a1b2c3d)', '1efb7da1c9')).toBe('Sitzung (2026)')
  })
})

describe('mountKeyOf', () => {
  it('reads the key of either suffix form, and nothing from a plain name', () => {
    expect(mountKeyOf('Vorstand (1efb7da1c9-0a1b2c3d)')).toBe('1efb7da1c9')
    expect(mountKeyOf('Vorstand (1efb7da1c9)')).toBe('1efb7da1c9')
    expect(mountKeyOf('Vorstand')).toBeNull()
    expect(mountKeyOf('Sitzung (2026)')).toBeNull()
  })
})
