// Key id, fingerprint words and the bits-to-words helper (plan S1). Imports nothing from @noble/*.

import { DOMAIN, SIZE, WORDS_132_BITS } from './constants'
import { VaultCryptoError, assertLength, sha256, utf8 } from './bytes'
import { WORDLIST } from './wordlist'

/** The first `bits` bits of `bytes` as BIP-39 words, 11 bits per word. `bits` must be a multiple of 11. */
export function bitsToWords(bytes: Uint8Array, bits: number): string[] {
  if (!Number.isInteger(bits) || bits <= 0 || bits % 11 !== 0) throw new VaultCryptoError('bad_length', 'bits must be a positive multiple of 11')
  if (bytes.length * 8 < bits) throw new VaultCryptoError('bad_length', 'not enough bytes for that many bits')
  const words: string[] = []
  for (let w = 0; w < bits / 11; w++) {
    let index = 0
    for (let b = 0; b < 11; b++) {
      const bit = w * 11 + b
      index = (index << 1) | ((bytes[bit >> 3]! >> (7 - (bit & 7))) & 1)
    }
    words.push(WORDLIST[index]!)
  }
  return words
}

/** `SHA-256("gremion-vault/key-id/v1" || pk)`, 32 bytes. */
export async function keyIdOf(pk: Uint8Array): Promise<Uint8Array> {
  assertLength('public key', pk, SIZE.publicKey)
  return sha256(utf8(DOMAIN.keyId), pk)
}

/** 12 words: the first 132 bits of `SHA-256("gremion-vault/fingerprint/v1" || pk)`. */
export async function fingerprintWords(pk: Uint8Array): Promise<string[]> {
  assertLength('public key', pk, SIZE.publicKey)
  return bitsToWords(await sha256(utf8(DOMAIN.fingerprint), pk), WORDS_132_BITS)
}
