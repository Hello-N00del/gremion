// @vitest-environment node
// The handover app half registers itself through the generated server-init barrel: the erasure hook (a person
// in a signed handover is redacted in place), no data provider of its own, and the declaration that it retains
// nothing app-side (the platform keeps the export of its database), so a Karenz disable of the module can complete.
import { describe, expect, it } from 'vitest'

describe('handover register.server', () => {
  it('registers exactly the handover erasure hook', async () => {
    await import('./register.server')
    const { getErasureHook } = await import('$lib/server/modules/runtime-registry')
    const { handoverErasureHook } = await import('./erasure')
    expect(getErasureHook('handover')).toBe(handoverErasureHook)
  })

  it('declares that it retains nothing app-side, so the retained step of a switch-off does not fail closed', async () => {
    await import('./register.server')
    const { hasRetentionDeclaration, extractorsFor } = await import('$lib/server/module-karenz/retained/extractors')
    expect(hasRetentionDeclaration('handover')).toBe(true)
    expect(extractorsFor('handover')).toEqual([])
  })

  it('contributes no data provider of its own: the module only consumes the sections of the other modules', async () => {
    await import('./register.server')
    const { getDataProvider } = await import('$lib/server/modules/runtime-registry')
    expect(getDataProvider('handover:handover-section' as never)).toBeUndefined()
  })
})
