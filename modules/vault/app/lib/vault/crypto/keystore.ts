// Key store blob: AES-256-GCM under a key HKDF-derived from the personal seed (plan S1, A5).
// Imports nothing from @noble/*. Blob: u8 algLen || alg || iv(12) || sealed(n+16).

import { INFO, KEYSTORE, SIZE } from './constants'
import { assertLength, concat, defaultRng, frame, hkdf, lp, openBody, sealBody, u32be, unframe, utf8, type Rng } from './bytes'

const NO_SALT = new Uint8Array(0)

/** `lp(alg) || lp(userId utf8) || u32be(revision)`: the GCM AAD. */
export function keyStoreContext(userId: string, revision: number): Uint8Array {
  return concat(lp(utf8(KEYSTORE)), lp(utf8(userId)), u32be(revision))
}

const keyStoreKey = (seed: Uint8Array): Promise<Uint8Array> => {
  assertLength('seed', seed, SIZE.seed)
  return hkdf(seed, NO_SALT, INFO.keystore, 32)
}

export async function sealKeyStore(i: { seed: Uint8Array; userId: string; revision: number; plaintext: Uint8Array }, rng: Rng = defaultRng): Promise<Uint8Array> {
  return frame(KEYSTORE, await sealBody(await keyStoreKey(i.seed), keyStoreContext(i.userId, i.revision), i.plaintext, rng))
}

export async function openKeyStore(i: { seed: Uint8Array; userId: string; revision: number; blob: Uint8Array }): Promise<Uint8Array> {
  const body = unframe(i.blob, KEYSTORE)
  return openBody(await keyStoreKey(i.seed), keyStoreContext(i.userId, i.revision), body)
}
