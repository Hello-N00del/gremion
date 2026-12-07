// Entry parts: AES-256-GCM under the `entry` subkey, padded plaintext (plan S1, A2, A13). Imports nothing from @noble/*.
// Blob: u8 algLen || alg || iv(12) || sealed(n+16), with n a multiple of 256.

import { ENTRY, ENTRY_PARTS, PAD_BLOCK, SIZE, type EntryPart } from './constants'
import { VaultCryptoError, assertLength, concat, defaultRng, frame, lp, openBody, sealBody, u32be, unframe, utf8, uuidBytes, type Rng } from './bytes'
import { subkeys } from './subkeys'

/** Append 0x80, then zeros up to a multiple of 256 bytes (255 bytes pad to 256, 256 bytes pad to 512). */
export function padEntry(plaintext: Uint8Array): Uint8Array {
  const total = Math.ceil((plaintext.length + 1) / PAD_BLOCK) * PAD_BLOCK
  const out = new Uint8Array(total)
  out.set(plaintext)
  out[plaintext.length] = 0x80
  return out
}

export function unpadEntry(padded: Uint8Array): Uint8Array {
  let end = padded.length
  while (end > 0 && padded[end - 1] === 0) end--
  if (end === 0 || padded[end - 1] !== 0x80 || padded.length % PAD_BLOCK !== 0) throw new VaultCryptoError('bad_padding', 'entry padding is malformed')
  return padded.slice(0, end - 1)
}

/** `lp(alg) || lp(unitId) || lp(entryId) || lp(part) || u32be(version)`: the GCM AAD. */
export function entryContext(i: { unitId: string; entryId: string; part: EntryPart; version: number }): Uint8Array {
  if (!ENTRY_PARTS.includes(i.part)) throw new VaultCryptoError('bad_part', 'part must be overview or secret')
  return concat(lp(utf8(ENTRY)), lp(uuidBytes(i.unitId)), lp(uuidBytes(i.entryId)), lp(utf8(i.part)), u32be(i.version))
}

export async function encryptEntryPart(i: { unitKey: Uint8Array; unitId: string; entryId: string; part: EntryPart; version: number; plaintext: Uint8Array }, rng: Rng = defaultRng): Promise<Uint8Array> {
  assertLength('unit key', i.unitKey, SIZE.unitKey)
  const { entry } = await subkeys(i.unitKey)
  return frame(ENTRY, await sealBody(entry, entryContext(i), padEntry(i.plaintext), rng))
}

export async function decryptEntryPart(i: { unitKey: Uint8Array; unitId: string; entryId: string; part: EntryPart; version: number; blob: Uint8Array }): Promise<Uint8Array> {
  assertLength('unit key', i.unitKey, SIZE.unitKey)
  const body = unframe(i.blob, ENTRY)
  const { entry } = await subkeys(i.unitKey)
  return unpadEntry(await openBody(entry, entryContext(i), body))
}
