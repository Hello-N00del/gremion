// The vault crypto library (plan S2). Pure TypeScript, WebCrypto plus @noble/curves and @noble/post-quantum.
// It runs only in the browser; keys live in memory only.

export type { Rng } from './bytes'
export { UnknownAlgorithmError, VaultCryptoError } from './bytes'
export type { KeyPair } from './keys'
export type { PkContext } from './wrap-pk'
export type { SymContext } from './wrap-sym'

export { deriveKeyPair } from './keys'
export { keyIdOf, fingerprintWords, bitsToWords } from './fingerprint'
export { ecdhBp256 } from './ecdh-bp256'
export { catkdfHkdf256 } from './catkdf'
export { wrapKeyToPublicKey, unwrapKeyWithSecret } from './wrap-pk'
export { wrapKeyUnderKey, unwrapKeyUnderKey } from './wrap-sym'
export { subkeys } from './subkeys'
export { encryptEntryPart, decryptEntryPart } from './entry'
export { unitKeyCommitment, unitCode, holderProofHash, continuityTag, verifyContinuity, memberKeyTag, verifyMemberKeyTag } from './commitment'
export { newEntropy, entropyToWords, wordsToEntropy, recoverySeed, recoveryPayload, parseRecoveryPayload, recoveryPkTag, verifyRecoveryPkTag } from './recovery'
export { unlockKeyFromPrf, sealSeed, openSeed } from './unlock'
export { sealKeyStore, openKeyStore } from './keystore'
