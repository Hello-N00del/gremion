// Recovery key: 256 bits of entropy as 24 BIP-39 words, the recovery seed, the QR payload and the
// recovery public-key tag (plan S1, A8, A12b). Imports nothing from @noble/*.

import { DOMAIN, RECOVERY_PAYLOAD_PREFIX, RECOVERY_WORD_COUNT, SIZE, INFO } from './constants'
import { VaultCryptoError, assertLength, defaultRng, fromHex, hkdf, hmacSha256, hmacVerify, sha256Sync, toHex, utf8, type Rng } from './bytes'
import { subkeys } from './subkeys'
import { WORDLIST } from './wordlist'

const WORD_INDEX: ReadonlyMap<string, number> = new Map(WORDLIST.map((w, i) => [w, i]))
const NO_SALT = new Uint8Array(0)

export function newEntropy(rng: Rng = defaultRng): Uint8Array {
  const e = rng(SIZE.entropy)
  assertLength('rng output', e, SIZE.entropy)
  return e.slice()
}

/** 256 bits of entropy plus the 8-bit SHA-256 checksum, 11 bits per word: 24 words. */
export function entropyToWords(e: Uint8Array): string[] {
  assertLength('entropy', e, SIZE.entropy)
  const bits = new Uint8Array(SIZE.entropy + 1)
  bits.set(e)
  bits[SIZE.entropy] = sha256Sync(e)[0]!
  const words: string[] = []
  for (let w = 0; w < RECOVERY_WORD_COUNT; w++) {
    let index = 0
    for (let b = 0; b < 11; b++) {
      const bit = w * 11 + b
      index = (index << 1) | ((bits[bit >> 3]! >> (7 - (bit & 7))) & 1)
    }
    words.push(WORDLIST[index]!)
  }
  return words
}

/** Throws on a wrong word count, an unknown word or a bad checksum. */
export function wordsToEntropy(w: readonly string[]): Uint8Array {
  if (!Array.isArray(w) || w.length !== RECOVERY_WORD_COUNT) throw new VaultCryptoError('bad_words', `a recovery key has ${RECOVERY_WORD_COUNT} words`)
  const bits = new Uint8Array(SIZE.entropy + 1)
  for (let i = 0; i < RECOVERY_WORD_COUNT; i++) {
    const index = typeof w[i] === 'string' ? WORD_INDEX.get(w[i]!) : undefined
    if (index === undefined) throw new VaultCryptoError('bad_words', `word ${i + 1} is not in the list`)
    for (let b = 0; b < 11; b++) {
      const bit = i * 11 + b
      if ((index >> (10 - b)) & 1) bits[bit >> 3]! |= 1 << (7 - (bit & 7))
    }
  }
  const entropy = bits.slice(0, SIZE.entropy)
  if (sha256Sync(entropy)[0] !== bits[SIZE.entropy]) throw new VaultCryptoError('bad_checksum', 'the recovery words do not pass the checksum')
  return entropy
}

/** The seed of the recovery key pair: HKDF of the entropy, not the BIP-39 wallet PBKDF2. */
export async function recoverySeed(entropy: Uint8Array): Promise<Uint8Array> {
  assertLength('entropy', entropy, SIZE.entropy)
  return hkdf(entropy, NO_SALT, INFO.recovery, 32)
}

/** `gremion-vault-recovery:1:` + 64 hex + `:` + council version + `:` + the 12 unit-code words joined by `-`. */
export function recoveryPayload(i: { entropy: Uint8Array; version: number; code: string[] }): string {
  assertLength('entropy', i.entropy, SIZE.entropy)
  if (!Number.isInteger(i.version) || i.version < 1 || i.version > 0xffffffff) throw new VaultCryptoError('bad_payload', 'bad council version')
  if (i.code.length !== 12 || i.code.some((x) => !WORD_INDEX.has(x))) throw new VaultCryptoError('bad_payload', 'the unit code is 12 list words')
  return `${RECOVERY_PAYLOAD_PREFIX}${toHex(i.entropy)}:${i.version}:${i.code.join('-')}`
}

const PAYLOAD_RE = /^gremion-vault-recovery:1:([0-9a-f]{64}):([1-9][0-9]{0,9}):([a-z]+(?:-[a-z]+){11})$/

/** Throws on any other shape. */
export function parseRecoveryPayload(s: string): { entropy: Uint8Array; version: number; code: string[] } {
  const m = typeof s === 'string' ? PAYLOAD_RE.exec(s) : null
  if (!m) throw new VaultCryptoError('bad_payload', 'not a recovery payload')
  const version = Number(m[2])
  const code = m[3]!.split('-')
  if (version > 0xffffffff || code.some((x) => !WORD_INDEX.has(x))) throw new VaultCryptoError('bad_payload', 'not a recovery payload')
  return { entropy: fromHex(m[1]!), version, code }
}

const pkTagParts = (pk: Uint8Array): Uint8Array[] => {
  assertLength('public key', pk, SIZE.publicKey)
  return [utf8(DOMAIN.recoveryPk), pk]
}

/** `HMAC(recovery-pk-mac subkey of the council key, "gremion-vault/recovery-pk/v1" || pk)`. */
export async function recoveryPkTag(councilKey: Uint8Array, pk: Uint8Array): Promise<Uint8Array> {
  const { recoveryPkMac } = await subkeys(councilKey)
  return hmacSha256(recoveryPkMac, ...pkTagParts(pk))
}

export async function verifyRecoveryPkTag(councilKey: Uint8Array, pk: Uint8Array, tag: Uint8Array): Promise<boolean> {
  const { recoveryPkMac } = await subkeys(councilKey)
  return hmacVerify(recoveryPkMac, tag, ...pkTagParts(pk))
}
