// Public-key wrap of a 32-byte key: brainpoolP256r1 ECDH plus ML-KEM-768, combined by CatKDF (plan S1, A12).
// Body = E(65) || ct_ML(1088) || iv(12) || sealed(32+16); the stored blob adds the algorithm header (1256 bytes).

import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'

import { PK_WRAP, SIZE, WRAP_LEN } from './constants'
import { VaultCryptoError, aesGcmOpen, assertLength, concat, defaultRng, frame, lp, sealBody, u32be, unframe, utf8, uuidBytes, type Rng } from './bytes'
import { catkdfHkdf256 } from './catkdf'
import { bp256PublicPoint, ecdhBp256, scalarFromUniform48 } from './ecdh-bp256'
import type { KeyPair } from './keys'

export type PkContext = { unitId: string; version: number; recipientKeyId: Uint8Array }

const ZERO_SALT = new Uint8Array(32) // no label: 32 zero bytes (ETSI 8.2.3)

/** `lp(alg) || lp(recipientKeyId) || lp(unitId) || u32be(version)`: the CatKDF info and the GCM AAD. */
export function pkWrapContext(ctx: PkContext): Uint8Array {
  assertLength('recipient key id', ctx.recipientKeyId, SIZE.keyId)
  return concat(lp(utf8(PK_WRAP)), lp(ctx.recipientKeyId), lp(uuidBytes(ctx.unitId)), u32be(ctx.version))
}

/** Randomness drawn from `rng`, in this order: ephemeral EC seed (48), ML-KEM message (32), GCM iv (12). */
export async function wrapKeyToPublicKey(i: { recipientPublicKey: Uint8Array; key: Uint8Array; ctx: PkContext }, rng: Rng = defaultRng): Promise<Uint8Array> {
  const pk = i.recipientPublicKey
  assertLength('recipient public key', pk, SIZE.publicKey)
  assertLength('key', i.key, 32)
  const pkEc = pk.subarray(0, SIZE.ecPoint)
  const ek = pk.subarray(SIZE.ecPoint)

  const ephSecret = scalarFromUniform48(rng(48))
  const e = bp256PublicPoint(ephSecret)
  const ssEc = ecdhBp256(ephSecret, pkEc)

  const msg = rng(32)
  assertLength('rng output', msg, 32)
  const { cipherText, sharedSecret: ssMl } = ml_kem768.encapsulate(ek, msg)

  const info = pkWrapContext(i.ctx)
  const k = await catkdfHkdf256({ ssEc, ssMl, ma: pk, mb: concat(e, cipherText), info, salt: ZERO_SALT, length: 32 })
  const sealed = await sealBody(k, info, i.key, rng)
  const wrap = frame(PK_WRAP, concat(e, cipherText, sealed))
  if (wrap.length !== WRAP_LEN[PK_WRAP]) throw new VaultCryptoError('internal', 'wrap has the wrong length')
  return wrap
}

export async function unwrapKeyWithSecret(i: { keyPair: KeyPair; wrap: Uint8Array; ctx: PkContext }): Promise<Uint8Array> {
  const body = unframe(i.wrap, PK_WRAP)
  const bodyLength = SIZE.ecPoint + SIZE.mlCt + SIZE.iv + 32 + SIZE.tag
  if (body.length !== bodyLength) throw new VaultCryptoError('bad_length', 'public-key wrap has the wrong length')
  const e = body.subarray(0, SIZE.ecPoint)
  const ct = body.subarray(SIZE.ecPoint, SIZE.ecPoint + SIZE.mlCt)
  const rest = body.subarray(SIZE.ecPoint + SIZE.mlCt)

  const ssEc = ecdhBp256(i.keyPair.ecSecret, e)
  const ssMl = ml_kem768.decapsulate(ct, i.keyPair.mlSecret)
  // The reader builds the context from its own side, never from the stored header.
  const info = pkWrapContext(i.ctx)
  const k = await catkdfHkdf256({ ssEc, ssMl, ma: i.keyPair.publicKey, mb: concat(e, ct), info, salt: ZERO_SALT, length: 32 })
  return aesGcmOpen(k, rest.subarray(0, SIZE.iv), info, rest.subarray(SIZE.iv))
}
