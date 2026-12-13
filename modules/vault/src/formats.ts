// modules/vault/src/formats.ts
//
// The leaf's own copy of the byte formats the client writes (algorithm ids, sizes, the stored
// lengths of a wrap, the lengths of the two MAC-sized fields). It is a copy on purpose, like the
// slug pattern in http/guard.ts: tsconfig.json has rootDir src, and the leaf must not import from
// the app half (app/). The key routes bring a test in this folder that compares this file with the client's own constants,
// so the two cannot drift apart unnoticed.
//
// The leaf checks lengths and algorithm ids and nothing else about a blob: it never opens a wrap,
// and it never sees a plaintext or an unwrapped key.

/** Algorithm ids (ASCII, also the `alg` text of a stored blob). */
export const PK_WRAP = 'bp256+mlkem768+catkdf-hkdf256+aes256gcm/v1'
export const SYM_WRAP = 'aes256gcm-kw/v1'
export const ENTRY = 'aes256gcm-entry/v1'
export const SEED = 'aes256gcm-seed/v1'
export const KEYSTORE = 'aes256gcm-keystore/v1'

/** Sizes in bytes of the fixed-size fields the leaf stores or compares. */
export const SIZE = Object.freeze({
  publicKey: 1249,
  keyId: 32,
  commitment: 32,
  keyTag: 32,
  recoveryPkTag: 32,
  holderProof: 32,
  proofHash: 32,
})

/** Total stored length of a wrap, header (`u8 algLen || alg`) included. */
export const WRAP_LEN = Object.freeze({
  [PK_WRAP]: 1256,
  [SYM_WRAP]: 76,
})

/** A member key tag, a recovery public-key tag and a continuity tag are each this long. */
export const KEY_TAG_LEN = 32
/** A holder proof and its hash are each this long. */
export const PROOF_LEN = 32

export type WrapKind = typeof PK_WRAP | typeof SYM_WRAP

/** Why a stored blob was refused. The route answers 422 with the same word. */
export type BlobProblem = 'unknown_algorithm' | 'bad_wrap_length'

/**
 * The algorithm id a blob starts with (`u8 algLen || alg || body`), or null when it has no readable
 * header. Reads the header only; the body is never looked at.
 */
export function algorithmOf(blob: Uint8Array): string | null {
  if (blob.length < 1) return null
  const algLen = blob[0]!
  if (algLen === 0 || blob.length < 1 + algLen) return null
  return Buffer.from(blob.subarray(1, 1 + algLen)).toString('latin1')
}

/**
 * Checks a wrap against its expected algorithm: the header must name it (`unknown_algorithm`
 * otherwise, also for a header that cannot be read) and the stored length must be the one that
 * algorithm has (`bad_wrap_length`). Returns null when the blob is acceptable.
 */
export function checkWrap(blob: Uint8Array, expected: WrapKind): BlobProblem | null {
  if (algorithmOf(blob) !== expected) return 'unknown_algorithm'
  return blob.length === WRAP_LEN[expected] ? null : 'bad_wrap_length'
}

const B64URL = /^[A-Za-z0-9_-]*$/

/**
 * Decodes a base64url string (the encoding of every binary field on the wire). Strict: the
 * alphabet is exactly `A-Za-z0-9_-`, with no padding and no whitespace, and a string whose length
 * leaves one stray character (length mod 4 is 1) is not base64 at all. Returns null otherwise.
 */
export function fromBase64Url(text: unknown): Uint8Array | null {
  if (typeof text !== 'string' || !B64URL.test(text) || text.length % 4 === 1) return null
  const bytes = new Uint8Array(Buffer.from(text, 'base64url'))
  // canonical only: a string whose unused trailing bits are not zero re-encodes differently
  return toBase64Url(bytes) === text ? bytes : null
}

/** Encodes bytes as base64url without padding. */
export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}
