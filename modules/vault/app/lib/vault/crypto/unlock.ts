// Unlock key from the passkey PRF output, and the sealed personal seed (plan S1, A3, A11). Imports nothing from @noble/*.
// Blob: u8 algLen || alg || iv(12) || sealed(32+16).

import { INFO, PRF_SALT_TEXT, SEED, SIZE } from './constants'
import { VaultCryptoError, assertLength, concat, defaultRng, frame, hkdf, lp, openBody, sealBody, unframe, utf8, type Rng } from './bytes'

const NO_SALT = new Uint8Array(0)

/** The PRF eval salt: the UTF-8 bytes of `gremion-vault/prf-salt/v1`. */
export const PRF_SALT: Uint8Array = utf8(PRF_SALT_TEXT)

/** A WebAuthn PRF evaluation returns exactly 32 bytes (an HMAC-SHA-256 output); any other length is a broken authenticator or port. */
const PRF_OUTPUT_LENGTH = 32

export async function unlockKeyFromPrf(prf: Uint8Array): Promise<Uint8Array> {
  if (!(prf instanceof Uint8Array) || prf.length !== PRF_OUTPUT_LENGTH) throw new VaultCryptoError('bad_length', 'PRF output is not 32 bytes')
  return hkdf(prf, NO_SALT, INFO.unlockPrf, 32)
}

/** `lp(alg) || lp(userId utf8) || lp(credentialId)`: the GCM AAD. */
export function seedContext(userId: string, credentialId: Uint8Array): Uint8Array {
  return concat(lp(utf8(SEED)), lp(utf8(userId)), lp(credentialId))
}

export async function sealSeed(i: { unlockKey: Uint8Array; seed: Uint8Array; userId: string; credentialId: Uint8Array }, rng: Rng = defaultRng): Promise<Uint8Array> {
  assertLength('seed', i.seed, SIZE.seed)
  return frame(SEED, await sealBody(i.unlockKey, seedContext(i.userId, i.credentialId), i.seed, rng))
}

export async function openSeed(i: { unlockKey: Uint8Array; blob: Uint8Array; userId: string; credentialId: Uint8Array }): Promise<Uint8Array> {
  const body = unframe(i.blob, SEED)
  const seed = await openBody(i.unlockKey, seedContext(i.userId, i.credentialId), body)
  assertLength('seed', seed, SIZE.seed)
  return seed
}
