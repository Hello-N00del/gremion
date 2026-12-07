// The fixed inputs of the format freeze (vectors/frozen-v1.json). One function, used by the test and by the recorder.

import { continuityTag, holderProofHash, memberKeyTag, unitCode, unitKeyCommitment } from '../../commitment'
import { encryptEntryPart } from '../../entry'
import { fingerprintWords, keyIdOf } from '../../fingerprint'
import { deriveKeyPair } from '../../keys'
import { sealKeyStore } from '../../keystore'
import { recoveryPayload, recoveryPkTag } from '../../recovery'
import { subkeys } from '../../subkeys'
import { sealSeed, unlockKeyFromPrf } from '../../unlock'
import { wrapKeyToPublicKey } from '../../wrap-pk'
import { wrapKeyUnderKey } from '../../wrap-sym'
import { sha256 } from '../../bytes'
import { ENTRY_A, SEED_00_1F, UNIT_A, UNIT_B, USER_A, filled, hex, seededRng } from './helpers'

const text = (s: string): Uint8Array => new TextEncoder().encode(s)

export async function computeFrozen(): Promise<Record<string, string>> {
  const alice = await deriveKeyPair(SEED_00_1F)
  const keyId = await keyIdOf(alice.publicKey)
  const unitKey = filled(32, 0x33)
  const commitment = await unitKeyCommitment(unitKey, UNIT_A, 3)
  const nextCommitment = await unitKeyCommitment(filled(32, 0x34), UNIT_A, 4)
  const unlockKey = await unlockKeyFromPrf(filled(32, 0x44))
  return {
    publicKeySha256: hex(await sha256(alice.publicKey)),
    keyId: hex(keyId),
    fingerprint: (await fingerprintWords(alice.publicKey)).join(' '),
    publicKeyWrap: hex(await wrapKeyToPublicKey({ recipientPublicKey: alice.publicKey, key: filled(32, 0x42), ctx: { unitId: UNIT_A, version: 3, recipientKeyId: keyId } }, seededRng('frozen/pk-wrap'))),
    symmetricWrap: hex(await wrapKeyUnderKey({ parentKey: filled(32, 0x11), key: filled(32, 0x22), ctx: { childUnitId: UNIT_A, childVersion: 3, parentUnitId: UNIT_B, parentVersion: 5 } }, seededRng('frozen/sym-wrap'))),
    entryPart: hex(await encryptEntryPart({ unitKey, unitId: UNIT_A, entryId: ENTRY_A, part: 'secret', version: 3, plaintext: text('frozen entry secret') }, seededRng('frozen/entry'))),
    seedBlob: hex(await sealSeed({ unlockKey, seed: SEED_00_1F, userId: USER_A, credentialId: filled(16, 0x55) }, seededRng('frozen/seed'))),
    keyStoreBlob: hex(await sealKeyStore({ seed: SEED_00_1F, userId: USER_A, revision: 4, plaintext: text('{"pins":{}}') }, seededRng('frozen/keystore'))),
    commitment: hex(commitment),
    continuityTag: hex(await continuityTag(unitKey, UNIT_A, 4, nextCommitment)),
    memberKeyTag: hex(await memberKeyTag({ unitKey, unitId: UNIT_A, version: 3, userId: USER_A, keyId })),
    holderProofHash: hex(await holderProofHash((await subkeys(unitKey)).holderProof)),
    recoveryPkTag: hex(await recoveryPkTag(unitKey, alice.publicKey)),
    recoveryPayload: recoveryPayload({ entropy: filled(32, 0xab), version: 3, code: unitCode(commitment) }),
  }
}
