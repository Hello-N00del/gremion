// modules/vault/test/formats.test.ts
//
// The leaf's copy of the byte formats (src/formats.ts): the algorithm ids and header lengths, the
// stored length of each wrap, the header check and the strict base64url decoder. PG-free. (The
// client's own constants live in the app half, which the leaf must not import; the test that pins
// the two against each other (written with the key routes) imports them by relative path, in a test only.)
import { describe, expect, it } from 'vitest'
import {
  algorithmOf,
  checkWrap,
  ENTRY,
  fromBase64Url,
  KEY_TAG_LEN,
  KEYSTORE,
  PK_WRAP,
  PROOF_LEN,
  SEED,
  SIZE,
  SYM_WRAP,
  toBase64Url,
  WRAP_LEN,
} from '../src/formats.ts'

/** `u8 algLen || alg || body`, padded with `fill` to `total` bytes. */
function blob(alg: string, total: number, fill = 7): Uint8Array {
  const head = Buffer.concat([Buffer.from([alg.length]), Buffer.from(alg, 'latin1')])
  return new Uint8Array(Buffer.concat([head, Buffer.alloc(total - head.length, fill)]))
}

describe('algorithm ids and sizes', () => {
  it('has the five ids with the header lengths the client writes', () => {
    expect([PK_WRAP, SYM_WRAP, ENTRY, SEED, KEYSTORE].map((a) => a.length)).toEqual([42, 15, 18, 17, 21])
    expect(PK_WRAP).toBe('bp256+mlkem768+catkdf-hkdf256+aes256gcm/v1')
    expect(SYM_WRAP).toBe('aes256gcm-kw/v1')
  })

  it('has the stored length of each wrap, header included', () => {
    // public-key wrap: 1 + 42 + E(65) + ct(1088) + iv(12) + sealed(32 + 16); symmetric: 1 + 15 + iv(12) + sealed(32 + 16)
    expect(WRAP_LEN[PK_WRAP]).toBe(1 + 42 + 65 + 1088 + 12 + 48)
    expect(WRAP_LEN[SYM_WRAP]).toBe(1 + 15 + 12 + 48)
    expect(WRAP_LEN[PK_WRAP]).toBe(1256)
    expect(WRAP_LEN[SYM_WRAP]).toBe(76)
  })

  it('has 32-byte tags, proofs, hashes, key ids and commitments, and a 1249-byte public key', () => {
    expect(KEY_TAG_LEN).toBe(32)
    expect(PROOF_LEN).toBe(32)
    expect(SIZE).toMatchObject({ publicKey: 1249, keyId: 32, commitment: 32, keyTag: 32, recoveryPkTag: 32, holderProof: 32, proofHash: 32 })
  })
})

describe('algorithmOf and checkWrap', () => {
  it('reads the id from the header and nothing from the body', () => {
    expect(algorithmOf(blob(PK_WRAP, 1256))).toBe(PK_WRAP)
    expect(algorithmOf(blob(SYM_WRAP, 76))).toBe(SYM_WRAP)
    expect(algorithmOf(new Uint8Array())).toBeNull()
    expect(algorithmOf(new Uint8Array([0]))).toBeNull()
    expect(algorithmOf(new Uint8Array([42, 1, 2]))).toBeNull()
  })

  it('accepts a wrap of the right algorithm and length', () => {
    expect(checkWrap(blob(PK_WRAP, 1256), PK_WRAP)).toBeNull()
    expect(checkWrap(blob(SYM_WRAP, 76), SYM_WRAP)).toBeNull()
  })

  it('refuses an unknown or unreadable algorithm id as unknown_algorithm, before the length', () => {
    expect(checkWrap(blob('rot13/v9', 1256), PK_WRAP)).toBe('unknown_algorithm')
    expect(checkWrap(blob(SYM_WRAP, 1256), PK_WRAP)).toBe('unknown_algorithm')
    expect(checkWrap(new Uint8Array(), PK_WRAP)).toBe('unknown_algorithm')
    expect(checkWrap(new Uint8Array([200, 1, 2, 3]), SYM_WRAP)).toBe('unknown_algorithm')
  })

  it('refuses a known algorithm of the wrong stored length as bad_wrap_length', () => {
    expect(checkWrap(blob(PK_WRAP, 1255), PK_WRAP)).toBe('bad_wrap_length')
    expect(checkWrap(blob(PK_WRAP, 1257), PK_WRAP)).toBe('bad_wrap_length')
    expect(checkWrap(blob(SYM_WRAP, 75), SYM_WRAP)).toBe('bad_wrap_length')
    expect(checkWrap(blob(SYM_WRAP, 77), SYM_WRAP)).toBe('bad_wrap_length')
  })
})

describe('base64url', () => {
  it('round trips every length, without padding', () => {
    for (let n = 0; n < 40; n += 1) {
      const bytes = new Uint8Array(Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff))
      const text = toBase64Url(bytes)
      expect(text).not.toMatch(/[=+/]/)
      expect(Array.from(fromBase64Url(text) ?? [])).toEqual(Array.from(bytes))
    }
  })

  it('refuses padding, the standard alphabet, whitespace, a stray character and a non-string', () => {
    for (const bad of ['AAAA=', 'AA+A', 'AA/A', 'AA A', 'A', 'AAAAA', 'AA\n', 7, null, undefined, {}]) {
      expect(fromBase64Url(bad as unknown), JSON.stringify(bad)).toBeNull()
    }
  })

  it('refuses a non-canonical encoding (unused trailing bits set)', () => {
    // 'AB' decodes to the byte 0x00 with non-zero spare bits; the canonical text of 0x00 is 'AA'
    expect(fromBase64Url('AA')).toEqual(new Uint8Array([0]))
    expect(fromBase64Url('AB')).toBeNull()
  })

  it('reads the empty string as no bytes', () => {
    expect(fromBase64Url('')).toEqual(new Uint8Array())
  })
})
