import { describe, it, expect } from 'vitest'
import { tenantKey, unitMountPoint, unitGroupId, mountSuffix, plainMountName, unitFragment } from './namespace'

// The key of a customer is a hash of its tenant id, NOT a prefix: tenant ids are time-ordered, so a prefix
// of two customers created close together would nearly agree. The same vectors are asserted by the host
// script's bats file (test/host/files-namespace.bats), which derives them with sha256sum.
const TENANT_A = '0192f0c4-0000-7000-8000-000000000001'
const TENANT_B = '0192f0c4-0000-7000-8000-000000000002'
const UNIT_1 = '0192f0c4-1111-7000-8000-000000000001'
const UNIT_2 = '0192f0c4-1111-7000-8000-000000000002'

describe('files namespace', () => {
  it('derives a short, stable key from the tenant id (sha256, first 10 hex digits)', () => {
    expect(tenantKey(TENANT_A)).toBe('1efb7da1c9')
    expect(tenantKey(TENANT_B)).toBe('f6ddcbee9b')
    expect(tenantKey(TENANT_A)).toBe(tenantKey(TENANT_A))
  })

  it('does not depend on the letter case of the tenant id', () => {
    expect(tenantKey(TENANT_A.toUpperCase())).toBe(tenantKey(TENANT_A))
  })

  it('refuses an empty tenant id: an unnamed customer must never get a key', () => {
    expect(() => tenantKey('')).toThrow('empty tenant id')
  })

  it('derives the unit fragment from the unit id (sha256, first 8 hex digits), not from its leading characters', () => {
    expect(unitFragment(UNIT_1)).toBe('b0c19944')
    expect(unitFragment(UNIT_2)).toBe('e5aa2dbb')
    expect(unitFragment(UNIT_1.toUpperCase())).toBe(unitFragment(UNIT_1))
    expect(() => unitFragment('')).toThrow('empty unit id')
  })

  it('builds the mount point as "<unit name> (<key>-<fragment>)": the key separates customers, the fragment separates units', () => {
    expect(unitMountPoint('1efb7da1c9', 'Vorstand', UNIT_1)).toBe('Vorstand (1efb7da1c9-b0c19944)')
    // the value Nextcloud keeps: it trims the mount point it is given
    expect(unitMountPoint('1efb7da1c9', '  Vorstand', UNIT_1)).toBe('Vorstand (1efb7da1c9-b0c19944)')
    expect(mountSuffix('1efb7da1c9', UNIT_1)).toBe(' (1efb7da1c9-b0c19944)')
  })

  it('gives two units of one customer with the same name two different mount points', () => {
    expect(unitMountPoint('1efb7da1c9', 'Vorstand', UNIT_1)).not.toBe(unitMountPoint('1efb7da1c9', 'Vorstand', UNIT_2))
  })

  it('builds the Nextcloud group id from the key and the unit id, within the 64 characters Nextcloud allows', () => {
    const id = unitGroupId('1efb7da1c9', '0192f0c4-1111-7000-8000-000000000001')
    expect(id).toBe('ou-1efb7da1c9-0192f0c4-1111-7000-8000-000000000001')
    expect(id.length).toBeLessThanOrEqual(64)
  })

  it('shows the plain name: strips this customer\'s key from a mount point and nothing else', () => {
    expect(plainMountName('1efb7da1c9', 'Vorstand (1efb7da1c9-b0c19944)')).toBe('Vorstand')
    expect(plainMountName('1efb7da1c9', 'Vorstand (1efb7da1c9)')).toBe('Vorstand') // made by the first namespace release
    expect(plainMountName('1efb7da1c9', 'Vorstand')).toBe('Vorstand') // a folder from before the namespace
    expect(plainMountName('1efb7da1c9', 'Vorstand (f6ddcbee9b-b0c19944)')).toBe('Vorstand (f6ddcbee9b-b0c19944)') // not this customer's key
    expect(plainMountName('1efb7da1c9', 'Sitzung (2026) (1efb7da1c9-b0c19944)')).toBe('Sitzung (2026)')
  })
})
