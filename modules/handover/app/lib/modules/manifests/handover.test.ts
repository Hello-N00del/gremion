// The handover module's registration in the app: where it sits, what it owns and that it is off until the
// operator switches it on. The pins here are the ones the gate, the rail and the module switch read.
import { describe, expect, it } from 'vitest'
import { Role } from '$lib/auth/types'
import { catalogueIdOf, manifestIdOf } from '$lib/modules/catalogue-map'
import { defaultModulesConfig } from '$lib/server/config'
import { disabledModuleForPath } from '$lib/server/module-gate'
import type { GremionConfig } from '$lib/server/config'
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import { handoverManifest } from './handover'

describe('handoverManifest', () => {
  it('owns /handover and /api/handover, is toggleable and starts off', () => {
    expect(handoverManifest).toMatchObject({
      id: 'handover',
      order: 110,
      toggleable: true,
      defaultEnabled: false,
      pages: [{ segment: 'handover', minRole: Role.Member }],
      routePrefixes: ['/handover', '/api/handover'],
      status: { label: 'Übergabe' },
    })
  })

  it('is registered after the board, in order', () => {
    const ids = MODULE_MANIFESTS.map((m) => m.id)
    expect(ids).toContain('handover')
    expect(ids.indexOf('handover')).toBeGreaterThan(ids.indexOf('board'))
  })

  it('starts off for a new customer, so no other module depends on it being there', () => {
    expect(defaultModulesConfig().handover).toBe(false)
  })

  it('its rail entry names the module, so it disappears while the module is off', () => {
    const entries = handoverManifest.nav ?? []
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ kind: 'item', href: '/handover', role: Role.Member, moduleId: 'handover' })
  })

  it('a council cannot switch it: the council switch maps it to nothing', () => {
    expect(manifestIdOf('handover')).toBeNull()
    expect(catalogueIdOf('handover')).toBeNull()
  })

  it('answers as a disabled module while config.modules.handover is off, and not once it is on', async () => {
    const off = { modules: { handover: false } } as unknown as GremionConfig
    const on = { modules: { handover: true } } as unknown as GremionConfig
    for (const path of ['/handover', '/handover/tracks/1', '/api/handover/tracks']) {
      expect(await disabledModuleForPath(path, off), path).toEqual({ moduleId: 'handover', reason: 'disabled' })
      expect(await disabledModuleForPath(path, on), path).toBeNull()
    }
  })

  it('declares no handover contribution of its own (it is the consumer of the sections, not a provider)', () => {
    expect(handoverManifest.handover).toBeUndefined()
  })
})
