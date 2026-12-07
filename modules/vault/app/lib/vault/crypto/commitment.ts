// Unit key commitment, continuity tag, member key tag, holder proof hash, unit code (plan S1, A4, A22).
// All MACs are HMAC-SHA-256 under a subkey, never under a raw unit key. Imports nothing from @noble/*.

import { DOMAIN, SIZE, WORDS_132_BITS } from './constants'
import { assertLength, hmacSha256, hmacVerify, lp, sha256, u32be, utf8, uuidBytes } from './bytes'
import { bitsToWords } from './fingerprint'
import { subkeys } from './subkeys'

/** `HMAC-SHA-256(mac subkey, "gremion-vault/unit-key/v1" || unitId || u32be(version))`. */
export async function unitKeyCommitment(unitKey: Uint8Array, unitId: string, version: number): Promise<Uint8Array> {
  const { mac } = await subkeys(unitKey)
  return hmacSha256(mac, utf8(DOMAIN.commitment), uuidBytes(unitId), u32be(version))
}

/** 12 words: the first 132 bits of the commitment, by the same helper as the fingerprint. */
export function unitCode(commitment: Uint8Array): string[] {
  assertLength('commitment', commitment, SIZE.commitment)
  return bitsToWords(commitment, WORDS_132_BITS)
}

/** SHA-256 of the `holderProof` subkey, 32 bytes (A22): what the leaf stores per unit version. */
export async function holderProofHash(proof: Uint8Array): Promise<Uint8Array> {
  assertLength('holder proof', proof, SIZE.holderProof)
  return sha256(proof)
}

const continuityParts = (unitId: string, newVersion: number, newCommitment: Uint8Array): Uint8Array[] => {
  assertLength('commitment', newCommitment, SIZE.commitment)
  return [utf8(DOMAIN.continuity), uuidBytes(unitId), u32be(newVersion), newCommitment]
}

/** `HMAC(old mac subkey, "gremion-vault/continuity/v1" || unitId || u32be(newVersion) || newCommitment)`. */
export async function continuityTag(oldUnitKey: Uint8Array, unitId: string, newVersion: number, newCommitment: Uint8Array): Promise<Uint8Array> {
  const { mac } = await subkeys(oldUnitKey)
  return hmacSha256(mac, ...continuityParts(unitId, newVersion, newCommitment))
}

export async function verifyContinuity(i: { oldUnitKey: Uint8Array; unitId: string; newVersion: number; newCommitment: Uint8Array; tag: Uint8Array }): Promise<boolean> {
  const { mac } = await subkeys(i.oldUnitKey)
  return hmacVerify(mac, i.tag, ...continuityParts(i.unitId, i.newVersion, i.newCommitment))
}

const memberKeyParts = (i: { unitId: string; version: number; userId: string; keyId: Uint8Array }): Uint8Array[] => {
  assertLength('key id', i.keyId, SIZE.keyId)
  return [utf8(DOMAIN.memberKey), uuidBytes(i.unitId), u32be(i.version), lp(utf8(i.userId)), i.keyId]
}

/** `HMAC(mac subkey of that version, "gremion-vault/member-key/v1" || unitId || u32be(version) || lp(userId) || keyId)`. */
export async function memberKeyTag(i: { unitKey: Uint8Array; unitId: string; version: number; userId: string; keyId: Uint8Array }): Promise<Uint8Array> {
  const { mac } = await subkeys(i.unitKey)
  return hmacSha256(mac, ...memberKeyParts(i))
}

export async function verifyMemberKeyTag(i: { unitKey: Uint8Array; unitId: string; version: number; userId: string; keyId: Uint8Array; tag: Uint8Array }): Promise<boolean> {
  const { mac } = await subkeys(i.unitKey)
  return hmacVerify(mac, i.tag, ...memberKeyParts(i))
}

