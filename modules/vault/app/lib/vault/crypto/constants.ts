// Vault crypto constants and byte layouts (plan S1). No imports: the leaf reads this file too.

/** Algorithm ids (ASCII; also the `alg` text wherever a column exists). */
export const PK_WRAP = 'bp256+mlkem768+catkdf-hkdf256+aes256gcm/v1' // 42 bytes
export const SYM_WRAP = 'aes256gcm-kw/v1' // 15 bytes
export const ENTRY = 'aes256gcm-entry/v1' // 18 bytes
export const SEED = 'aes256gcm-seed/v1' // 17 bytes
export const KEYSTORE = 'aes256gcm-keystore/v1' // 21 bytes

/** Sizes in bytes. */
export const SIZE = Object.freeze({
  ecPoint: 65, // uncompressed: 0x04 || x || y
  ecScalar: 32,
  mlEk: 1184, // ML-KEM-768 encapsulation key
  mlCt: 1088, // ML-KEM-768 ciphertext
  mlDk: 2400, // ML-KEM-768 decapsulation key
  mlSeed: 64, // the 64-byte seed noble's keygen takes
  publicKey: 1249, // pk = pk_EC || pk_ML
  seed: 32,
  unitKey: 32,
  iv: 12,
  tag: 16,
  keyId: 32,
  commitment: 32,
  keyTag: 32,
  recoveryPkTag: 32,
  holderProof: 32,
  proofHash: 32,
  entropy: 32,
  uuid: 16,
})

/** Total stored length of a wrap, header included (the leaf checks `octet_length` against these). */
export const WRAP_LEN = Object.freeze({
  [PK_WRAP]: 1256, // 1 + 42 + 65 + 1088 + 12 + (32 + 16)
  [SYM_WRAP]: 76, // 1 + 15 + 12 + (32 + 16)
})

/** Entry plaintext is padded to a multiple of this many bytes: 0x80, then zeros. */
export const PAD_BLOCK = 256

/** Number of words and bits of a fingerprint or a unit code, and the recovery sheet. */
export const WORDS_132_BITS = 132
export const RECOVERY_WORD_COUNT = 24

/** HKDF-SHA-256 info strings (salt empty unless a caller says otherwise). */
export const INFO = Object.freeze({
  mlkemSeed: 'gremion-vault/mlkem768/v1',
  bp256Scalar: 'gremion-vault/bp256/v1',
  unlockPrf: 'gremion-vault/unlock-prf/v1',
  keystore: 'gremion-vault/keystore/v1',
  recovery: 'gremion-vault/recovery/v1',
})

/** The fixed WebAuthn PRF eval salt (UTF-8 bytes of this text). */
export const PRF_SALT_TEXT = 'gremion-vault/prf-salt/v1'

export const SUBKEY_NAMES = Object.freeze(['entry', 'child-wrap', 'mac', 'recovery-pk-mac', 'holder-proof'] as const)
export type SubkeyName = (typeof SUBKEY_NAMES)[number]
export const subkeyInfo = (name: SubkeyName): string => `gremion-vault/subkey/${name}/v1`

/** Domain strings of the MACs and hashes. */
export const DOMAIN = Object.freeze({
  commitment: 'gremion-vault/unit-key/v1',
  continuity: 'gremion-vault/continuity/v1',
  memberKey: 'gremion-vault/member-key/v1',
  recoveryPk: 'gremion-vault/recovery-pk/v1',
  keyId: 'gremion-vault/key-id/v1',
  fingerprint: 'gremion-vault/fingerprint/v1',
})

export const RECOVERY_PAYLOAD_PREFIX = 'gremion-vault-recovery:1:'

/** The two entry parts. */
export const ENTRY_PARTS = Object.freeze(['overview', 'secret'] as const)
export type EntryPart = (typeof ENTRY_PARTS)[number]
