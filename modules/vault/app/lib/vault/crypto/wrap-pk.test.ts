// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'

import { UnknownAlgorithmError, concat, frame, utf8 } from './bytes'
import { ENTRY, KEYSTORE, PK_WRAP, SEED, SYM_WRAP, WRAP_LEN } from './constants'
import { decryptEntryPart } from './entry'
import { keyIdOf } from './fingerprint'
import { deriveKeyPair, type KeyPair } from './keys'
import { openKeyStore } from './keystore'
import { openSeed } from './unlock'
import { unwrapKeyWithSecret, wrapKeyToPublicKey, type PkContext } from './wrap-pk'
import { unwrapKeyUnderKey } from './wrap-sym'
import { UNIT_A, UNIT_B, USER_A, filled, hex, seededRng } from './test/support/helpers'

let alice: KeyPair
let bob: KeyPair
let ctx: PkContext
const unitKey = filled(32, 0x42)

beforeAll(async () => {
  alice = await deriveKeyPair(filled(32, 1))
  bob = await deriveKeyPair(filled(32, 2))
  ctx = { unitId: UNIT_A, version: 1, recipientKeyId: await keyIdOf(alice.publicKey) }
})

describe('public-key wrap (bp256 + ML-KEM-768, CatKDF, AES-256-GCM)', () => {
  it('opens with both secrets', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    expect(await unwrapKeyWithSecret({ keyPair: alice, wrap, ctx })).toEqual(unitKey)
  })

  it('has the stored length, header and body layout of the format', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    expect(wrap.length).toBe(WRAP_LEN[PK_WRAP])
    expect(wrap.length).toBe(1256)
    expect(wrap[0]).toBe(42)
    expect(new TextDecoder().decode(wrap.slice(1, 43))).toBe(PK_WRAP)
    expect(wrap[43]).toBe(0x04) // E starts with the uncompressed-point marker
  })

  it('two wraps of the same key differ', async () => {
    const a = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    const b = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    expect(hex(a)).not.toBe(hex(b))
  })

  it('fails with only the brainpool secret right', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    await expect(unwrapKeyWithSecret({ keyPair: { ...alice, mlSecret: bob.mlSecret }, wrap, ctx })).rejects.toThrow(Error)
  })

  it('fails with only the ML-KEM secret right', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    await expect(unwrapKeyWithSecret({ keyPair: { ...alice, ecSecret: bob.ecSecret }, wrap, ctx })).rejects.toThrow(Error)
  })

  it('fails for another recipient', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    await expect(unwrapKeyWithSecret({ keyPair: bob, wrap, ctx })).rejects.toThrow(Error)
  })

  it('a wrap moved to another unit, version or recipient key id fails', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    await expect(unwrapKeyWithSecret({ keyPair: alice, wrap, ctx: { ...ctx, unitId: UNIT_B } })).rejects.toThrow(Error)
    await expect(unwrapKeyWithSecret({ keyPair: alice, wrap, ctx: { ...ctx, version: 2 } })).rejects.toThrow(Error)
    await expect(unwrapKeyWithSecret({ keyPair: alice, wrap, ctx: { ...ctx, recipientKeyId: await keyIdOf(bob.publicKey) } })).rejects.toThrow(Error)
  })

  it('a flipped byte in E or ct_ML fails', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    const body = 1 + 42
    for (const at of [body + 1, body + 40, body + 65, body + 65 + 500, body + 65 + 1087, body + 65 + 1088 + 5, wrap.length - 1]) {
      const bad = wrap.slice()
      bad[at] = bad[at]! ^ 0x01
      await expect(unwrapKeyWithSecret({ keyPair: alice, wrap: bad, ctx }), `byte ${at}`).rejects.toThrow(Error)
    }
  })

  it('refuses a wrap of the wrong length', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    await expect(unwrapKeyWithSecret({ keyPair: alice, wrap: wrap.slice(0, wrap.length - 1), ctx })).rejects.toThrow(Error)
    await expect(unwrapKeyWithSecret({ keyPair: alice, wrap: concat(wrap, Uint8Array.of(0)), ctx })).rejects.toThrow(Error)
  })

  it('an unknown algorithm id is refused (public-key, symmetric, entry, seed and key store readers)', async () => {
    const wrap = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx })
    const body = wrap.slice(1 + 42)
    const other = frame('bp256+mlkem768+catkdf-hkdf256+aes256gcm/v2', body)
    await expect(unwrapKeyWithSecret({ keyPair: alice, wrap: other, ctx })).rejects.toBeInstanceOf(UnknownAlgorithmError)
    await expect(unwrapKeyWithSecret({ keyPair: alice, wrap: new Uint8Array(0), ctx })).rejects.toBeInstanceOf(UnknownAlgorithmError)

    const stray = frame('x/v9', new Uint8Array(100))
    await expect(unwrapKeyUnderKey({ parentKey: unitKey, wrap: stray, ctx: { childUnitId: UNIT_A, childVersion: 1, parentUnitId: UNIT_B, parentVersion: 1 } })).rejects.toBeInstanceOf(UnknownAlgorithmError)
    await expect(decryptEntryPart({ unitKey, unitId: UNIT_A, entryId: UNIT_B, part: 'secret', version: 1, blob: stray })).rejects.toBeInstanceOf(UnknownAlgorithmError)
    await expect(openSeed({ unlockKey: unitKey, blob: stray, userId: USER_A, credentialId: filled(16, 1) })).rejects.toBeInstanceOf(UnknownAlgorithmError)
    await expect(openKeyStore({ seed: unitKey, userId: USER_A, revision: 1, blob: stray })).rejects.toBeInstanceOf(UnknownAlgorithmError)
    // a known id of another family is unknown to this reader too
    for (const alg of [SYM_WRAP, ENTRY, SEED, KEYSTORE]) {
      await expect(unwrapKeyWithSecret({ keyPair: alice, wrap: frame(alg, body), ctx })).rejects.toBeInstanceOf(UnknownAlgorithmError)
    }
    expect(utf8(PK_WRAP).length).toBe(42)
  })

  it('refuses to wrap to a public key or a key of the wrong size', async () => {
    await expect(wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey.slice(1), key: unitKey, ctx })).rejects.toThrow(Error)
    await expect(wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: filled(31, 1), ctx })).rejects.toThrow(Error)
  })

  it('is deterministic for a seeded Rng and draws randomness in the documented order (ephemeral 48, message 32, iv 12)', async () => {
    const a = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx }, seededRng('wrap'))
    const b = await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx }, seededRng('wrap'))
    expect(hex(a)).toBe(hex(b))
    const rng = seededRng('order')
    const sizes: number[] = []
    await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: unitKey, ctx }, (n) => (sizes.push(n), rng(n)))
    expect(sizes).toEqual([48, 32, 12])
  })
})
