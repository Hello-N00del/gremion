// CatKDF-HKDF-SHA-256, ETSI TS 103 744 V1.2.2, 8.2.3 with 7.4.2 (plan S1, A12).

import { VaultCryptoError, assertLength, concat, hkdf, lp, sha256 } from './bytes'

/**
 * IKM = psk || k1 || k2 with an empty psk; context = SHA-256(lp(info) || lp(MA) || lp(MB));
 * K = HKDF-SHA-256(IKM, salt, info = context, length).
 */
export async function catkdfHkdf256(i: { ssEc: Uint8Array; ssMl: Uint8Array; ma: Uint8Array; mb: Uint8Array; info: Uint8Array; salt: Uint8Array; length: number }): Promise<Uint8Array> {
  assertLength('k1', i.ssEc, 32)
  assertLength('k2', i.ssMl, 32)
  if (!Number.isInteger(i.length) || i.length < 1 || i.length > 255 * 32) throw new VaultCryptoError('bad_length', 'bad output length')
  const context = await sha256(lp(i.info), lp(i.ma), lp(i.mb))
  return hkdf(concat(i.ssEc, i.ssMl), i.salt, context, i.length)
}
