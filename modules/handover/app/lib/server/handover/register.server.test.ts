// @vitest-environment node
// The handover app half registers itself through the generated server-init barrel: the erasure hook (a person
// in a signed handover is redacted in place), no data provider of its own, and NO retention declaration: no
// extractor exists, so a Karenz disable of the module keeps failing closed.
import { describe, expect, it } from 'vitest'

describe('handover register.server', () => {
  it('registers exactly the handover erasure hook', async () => {
    await import('./register.server')
    const { getErasureHook } = await import('$lib/server/modules/runtime-registry')
    const { handoverErasureHook } = await import('./erasure')
    expect(getErasureHook('handover')).toBe(handoverErasureHook)
  })

  it('loads without registering a retention declaration (a Karenz disable fails closed until an extractor exists)', async () => {
    await import('./register.server')
    const { hasRetentionDeclaration } = await import('$lib/server/module-karenz/retained/extractors')
    expect(hasRetentionDeclaration('handover')).toBe(false)
  })

  it('contributes no data provider of its own: the module only consumes the sections of the other modules', async () => {
    await import('./register.server')
    const { getDataProvider } = await import('$lib/server/modules/runtime-registry')
    expect(getDataProvider('handover:handover-section' as never)).toBeUndefined()
  })
})
