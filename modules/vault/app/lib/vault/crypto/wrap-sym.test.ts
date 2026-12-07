// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { SYM_WRAP, WRAP_LEN } from './constants'
import { symWrapContext, unwrapKeyUnderKey, wrapKeyUnderKey, type SymContext } from './wrap-sym'
import { UNIT_A, UNIT_B, filled, hex, seededRng } from './test/support/helpers'

const parent = filled(32, 0x11)
const child = filled(32, 0x22)
const ctx: SymContext = { childUnitId: UNIT_A, childVersion: 3, parentUnitId: UNIT_B, parentVersion: 5 }

describe('symmetric wrap of a child key under its parent key', () => {
  it('round trips and is 76 bytes', async () => {
    const wrap = await wrapKeyUnderKey({ parentKey: parent, key: child, ctx })
    expect(wrap.length).toBe(76)
    expect(wrap.length).toBe(WRAP_LEN[SYM_WRAP])
    expect(wrap[0]).toBe(15)
    expect(await unwrapKeyUnderKey({ parentKey: parent, wrap, ctx })).toEqual(child)
  })

  it('a wrap moved to another child or parent id or version fails', async () => {
    const wrap = await wrapKeyUnderKey({ parentKey: parent, key: child, ctx })
    const moved: Partial<SymContext>[] = [{ childUnitId: UNIT_B }, { childVersion: 4 }, { parentUnitId: UNIT_A }, { parentVersion: 6 }]
    for (const m of moved) await expect(unwrapKeyUnderKey({ parentKey: parent, wrap, ctx: { ...ctx, ...m } }), JSON.stringify(m)).rejects.toThrow(Error)
  })

  it('fails under another parent key and after a flipped byte, and refuses a wrong length', async () => {
    const wrap = await wrapKeyUnderKey({ parentKey: parent, key: child, ctx })
    await expect(unwrapKeyUnderKey({ parentKey: filled(32, 0x12), wrap, ctx })).rejects.toThrow(Error)
    for (const at of [20, 30, 50, 75]) {
      const bad = wrap.slice()
      bad[at] = bad[at]! ^ 1
      await expect(unwrapKeyUnderKey({ parentKey: parent, wrap: bad, ctx }), `byte ${at}`).rejects.toThrow(Error)
    }
    await expect(unwrapKeyUnderKey({ parentKey: parent, wrap: wrap.slice(0, 75), ctx })).rejects.toThrow(Error)
  })

  it('does not use the parent key raw: the wrap does not open with the raw parent key as AES key', async () => {
    // A wrap made with the raw parent key as the AES key would open with a raw-key reader; ours must not be one.
    const wrap = await wrapKeyUnderKey({ parentKey: parent, key: child, ctx })
    const iv = wrap.slice(16, 28)
    const aad = symWrapContext(ctx)
    const bs = (x: Uint8Array): BufferSource => x as unknown as BufferSource
    const raw = await globalThis.crypto.subtle.importKey('raw', bs(parent), 'AES-GCM', false, ['decrypt'])
    await expect(globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad) }, raw, bs(wrap.slice(28)))).rejects.toThrow(Error)
  })

  it('is deterministic for a seeded Rng', async () => {
    const a = await wrapKeyUnderKey({ parentKey: parent, key: child, ctx }, seededRng('sym'))
    const b = await wrapKeyUnderKey({ parentKey: parent, key: child, ctx }, seededRng('sym'))
    expect(hex(a)).toBe(hex(b))
  })

  it('refuses a child key of the wrong size', async () => {
    await expect(wrapKeyUnderKey({ parentKey: parent, key: filled(31, 1), ctx })).rejects.toThrow(Error)
  })
})
