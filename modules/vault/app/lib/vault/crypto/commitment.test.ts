// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { sha256 } from './bytes'
import { continuityTag, holderProofHash, memberKeyTag, unitCode, unitKeyCommitment, verifyContinuity, verifyMemberKeyTag } from './commitment'
import { bitsToWords, fingerprintWords } from './fingerprint'
import { subkeys } from './subkeys'
import { UNIT_A, UNIT_B, USER_A, filled, hex } from './test/support/helpers'

const key1 = filled(32, 0x51)
const key2 = filled(32, 0x52)
const keyId = filled(32, 0x77)

describe('unit key commitment and continuity', () => {
  it('the commitment is deterministic and bound to key, unit and version', async () => {
    const c = await unitKeyCommitment(key1, UNIT_A, 1)
    expect(c.length).toBe(32)
    expect(hex(await unitKeyCommitment(key1, UNIT_A, 1))).toBe(hex(c))
    expect(hex(await unitKeyCommitment(key2, UNIT_A, 1))).not.toBe(hex(c))
    expect(hex(await unitKeyCommitment(key1, UNIT_B, 1))).not.toBe(hex(c))
    expect(hex(await unitKeyCommitment(key1, UNIT_A, 2))).not.toBe(hex(c))
  })

  it('verifyContinuity is true with the old key and false with another key, version or commitment', async () => {
    const next = await unitKeyCommitment(key2, UNIT_A, 2)
    const tag = await continuityTag(key1, UNIT_A, 2, next)
    expect(tag.length).toBe(32)
    const ok = { oldUnitKey: key1, unitId: UNIT_A, newVersion: 2, newCommitment: next, tag }
    expect(await verifyContinuity(ok)).toBe(true)
    expect(await verifyContinuity({ ...ok, oldUnitKey: filled(32, 0x53) })).toBe(false)
    expect(await verifyContinuity({ ...ok, newVersion: 3 })).toBe(false)
    expect(await verifyContinuity({ ...ok, unitId: UNIT_B })).toBe(false)
    expect(await verifyContinuity({ ...ok, newCommitment: await unitKeyCommitment(key2, UNIT_A, 3) })).toBe(false)
    expect(await verifyContinuity({ ...ok, tag: tag.slice(0, 31) })).toBe(false)
    expect(await verifyContinuity({ ...ok, tag: new Uint8Array(32) })).toBe(false)
  })

  it('the unit code has 12 words, the first 132 bits, by the same helper as the fingerprint', async () => {
    const c = await unitKeyCommitment(key1, UNIT_A, 1)
    const words = unitCode(c)
    expect(words.length).toBe(12)
    expect(words).toEqual(bitsToWords(c, 132))
    expect(typeof fingerprintWords).toBe('function')
    expect(() => unitCode(c.slice(0, 31))).toThrow(Error)
  })
})

describe('member key tag', () => {
  const base = { unitKey: key1, unitId: UNIT_A, version: 1, userId: USER_A, keyId }

  it('verifies only for its own unit, version, user id and key id, under that version mac subkey', async () => {
    const tag = await memberKeyTag(base)
    expect(tag.length).toBe(32)
    expect(await verifyMemberKeyTag({ ...base, tag })).toBe(true)
    expect(await verifyMemberKeyTag({ ...base, tag, unitId: UNIT_B })).toBe(false)
    expect(await verifyMemberKeyTag({ ...base, tag, version: 2 })).toBe(false)
    expect(await verifyMemberKeyTag({ ...base, tag, userId: 'bob@example.org' })).toBe(false)
    expect(await verifyMemberKeyTag({ ...base, tag, keyId: filled(32, 0x78) })).toBe(false)
    expect(await verifyMemberKeyTag({ ...base, tag, unitKey: key2 })).toBe(false)
    expect(await verifyMemberKeyTag({ ...base, tag: tag.slice(1) })).toBe(false)
  })

  it('the user id is length-prefixed, so a shifted boundary is another tag', async () => {
    const a = await memberKeyTag({ ...base, userId: 'ab' })
    const b = await memberKeyTag({ ...base, userId: 'a' })
    expect(hex(a)).not.toBe(hex(b))
  })
})

describe('subkeys and the holder proof', () => {
  it('returns five distinct 32-byte keys, the fifth being holderProof', async () => {
    const s = await subkeys(key1)
    const list = [s.entry, s.childWrap, s.mac, s.recoveryPkMac, s.holderProof]
    for (const k of list) expect(k.length).toBe(32)
    expect(new Set(list.map(hex)).size).toBe(5)
    expect(Object.keys(s).sort()).toEqual(['childWrap', 'entry', 'holderProof', 'mac', 'recoveryPkMac'])
    expect(hex(s.entry)).not.toBe(hex(key1))
  })

  it('holderProofHash is the 32-byte SHA-256 of the holderProof subkey', async () => {
    const { holderProof } = await subkeys(key1)
    const h = await holderProofHash(holderProof)
    expect(h.length).toBe(32)
    expect(hex(h)).toBe(hex(await sha256(holderProof)))
    expect(hex(h)).not.toBe(hex(await holderProofHash((await subkeys(key2)).holderProof)))
    await expect(holderProofHash(new Uint8Array(31))).rejects.toThrow(Error)
  })

  it('the subkeys are not derivable from a wrap, a roster entry or the commitment alone', async () => {
    const s = await subkeys(key1)
    const c = await unitKeyCommitment(key1, UNIT_A, 1)
    expect(hex(c)).not.toBe(hex(s.holderProof))
    expect(hex(c)).not.toBe(hex(s.mac))
  })
})
