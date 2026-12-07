// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { catkdfHkdf256 } from './catkdf'
import { concat, lp, u32be } from './bytes'
import { hex, readVector, unhex } from './test/support/helpers'

type Etsi = { info: string; labelA: string; P1: string; P2: string; labelB: string; R1: string; R2: string; k1: string; k2: string; keyMaterial: string; suite: string }

describe('CatKDF-HKDF-SHA-256 against the ETSI TS 103 744 reference code', () => {
  const v = readVector<Etsi>('etsi-catkdf-1421.json')

  // MA = cid || lp(labelA) || lp(P1) || lp(P2); MB = cid || lp(labelB) || lp(R1) || lp(R2); cid = 0x1421; salt = labelA xor labelB
  const cid = Uint8Array.of(0x14, 0x21)
  const labelA = unhex(v.labelA)
  const labelB = unhex(v.labelB)
  const ma = concat(cid, lp(labelA), lp(unhex(v.P1)), lp(unhex(v.P2)))
  const mb = concat(cid, lp(labelB), lp(unhex(v.R1)), lp(unhex(v.R2)))
  const salt = Uint8Array.from(labelA, (x, i) => x ^ labelB[i]!)

  it('reproduces the ETSI suite 1421 CatKDF-HKDF output', async () => {
    expect(v.suite).toBe('1421')
    const out = await catkdfHkdf256({ ssEc: unhex(v.k1), ssMl: unhex(v.k2), ma, mb, info: new TextEncoder().encode(v.info), salt, length: 16 })
    expect(hex(out).toUpperCase()).toBe(v.keyMaterial)
  })

  it('is sensitive to every input (a changed input gives another key)', async () => {
    const base = { ssEc: unhex(v.k1), ssMl: unhex(v.k2), ma, mb, info: new TextEncoder().encode(v.info), salt, length: 16 }
    const ref = hex(await catkdfHkdf256(base))
    const flip = (b: Uint8Array): Uint8Array => Uint8Array.from(b, (x, i) => (i === 0 ? x ^ 1 : x))
    for (const changed of [{ ssEc: flip(base.ssEc) }, { ssMl: flip(base.ssMl) }, { ma: flip(ma) }, { mb: flip(mb) }, { info: flip(base.info) }, { salt: flip(salt) }, { length: 17 }]) {
      expect(hex(await catkdfHkdf256({ ...base, ...changed }))).not.toBe(ref)
    }
  })

  it('swapping info and MA in the context hash is a different function (the order is part of the format)', async () => {
    const base = { ssEc: unhex(v.k1), ssMl: unhex(v.k2), ma, mb, info: new TextEncoder().encode(v.info), salt, length: 16 }
    const swapped = await catkdfHkdf256({ ...base, ma: base.info, info: ma })
    expect(hex(swapped)).not.toBe(hex(await catkdfHkdf256(base)))
  })

  it('rejects inputs of the wrong size', async () => {
    const base = { ssEc: unhex(v.k1), ssMl: unhex(v.k2), ma, mb, info: new Uint8Array(1), salt, length: 16 }
    await expect(catkdfHkdf256({ ...base, ssEc: new Uint8Array(31) })).rejects.toThrow(Error)
    await expect(catkdfHkdf256({ ...base, ssMl: new Uint8Array(33) })).rejects.toThrow(Error)
    await expect(catkdfHkdf256({ ...base, length: 0 })).rejects.toThrow(Error)
    expect(u32be(1)).toEqual(Uint8Array.of(0, 0, 0, 1))
  })
})
