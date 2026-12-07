// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { UnknownAlgorithmError, bigIntToBytes, bytesToBigInt, concat, frame, fromHex, hmacVerify, len32, lp, sha256, sha256Sync, toHex, u32be, unframe, uuidBytes } from './bytes'
import { hex } from './test/support/helpers'

describe('byte helpers', () => {
  it('u32be, len32 and lp', () => {
    expect(u32be(0)).toEqual(Uint8Array.of(0, 0, 0, 0))
    expect(u32be(0x01020304)).toEqual(Uint8Array.of(1, 2, 3, 4))
    expect(u32be(0xffffffff)).toEqual(Uint8Array.of(255, 255, 255, 255))
    expect(() => u32be(-1)).toThrow(Error)
    expect(() => u32be(0x100000000)).toThrow(Error)
    expect(() => u32be(1.5)).toThrow(Error)
    expect(len32(new Uint8Array(258))).toEqual(Uint8Array.of(0, 0, 1, 2))
    expect(lp(Uint8Array.of(9, 8))).toEqual(Uint8Array.of(0, 0, 0, 2, 9, 8))
    expect(concat(Uint8Array.of(1), new Uint8Array(0), Uint8Array.of(2, 3))).toEqual(Uint8Array.of(1, 2, 3))
  })

  it('uuids are the 16 raw bytes and nothing else is a uuid', () => {
    expect(hex(uuidBytes('0190A5E0-0000-7000-8000-00000000000a'))).toBe('0190a5e0000070008000' + '00000000000a')
    expect(uuidBytes('0190a5e0-0000-7000-8000-00000000000a').length).toBe(16)
    for (const bad of ['', 'x', '0190a5e0000070008000" + "00000000000a', '0190a5e0-0000-7000-8000-00000000000', '0190a5e0-0000-7000-8000-00000000000g', '{0190a5e0-0000-7000-8000-00000000000a}']) {
      expect(() => uuidBytes(bad), bad).toThrow(Error)
    }
  })

  it('hex and big integers round trip', () => {
    expect(toHex(fromHex('00ff10'))).toBe('00ff10')
    expect(() => fromHex('abc')).toThrow(Error)
    expect(() => fromHex('zz')).toThrow(Error)
    expect(bytesToBigInt(Uint8Array.of(1, 0))).toBe(256n)
    expect(bigIntToBytes(256n, 4)).toEqual(Uint8Array.of(0, 0, 1, 0))
    expect(() => bigIntToBytes(256n, 1)).toThrow(Error)
    expect(() => bigIntToBytes(-1n, 4)).toThrow(Error)
  })

  it('frame and unframe: u8 algLen || alg || body, and a reader refuses another id', () => {
    const blob = frame('abc/v1', Uint8Array.of(7, 7))
    expect(blob).toEqual(Uint8Array.of(6, 0x61, 0x62, 0x63, 0x2f, 0x76, 0x31, 7, 7))
    expect(unframe(blob, 'abc/v1')).toEqual(Uint8Array.of(7, 7))
    expect(() => unframe(blob, 'abc/v2')).toThrow(UnknownAlgorithmError)
    expect(() => unframe(blob, 'abc/v')).toThrow(UnknownAlgorithmError)
    expect(() => unframe(blob.slice(0, 5), 'abc/v1')).toThrow(UnknownAlgorithmError)
    expect(() => unframe(new Uint8Array(0), 'abc/v1')).toThrow(UnknownAlgorithmError)
  })

  it('hmacVerify takes only a 32-byte tag', async () => {
    expect(await hmacVerify(new Uint8Array(32), new Uint8Array(31), Uint8Array.of(1))).toBe(false)
  })
})

describe('synchronous SHA-256 (only the BIP-39 checksum uses it)', () => {
  it('matches the FIPS 180-4 examples', () => {
    expect(hex(sha256Sync(new Uint8Array(0)))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(hex(sha256Sync(new TextEncoder().encode('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(hex(sha256Sync(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')))).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
  })

  it('matches node and WebCrypto at every length around the block boundaries', async () => {
    for (const n of [1, 31, 32, 33, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000]) {
      const data = new Uint8Array(randomBytes(n))
      const expected = createHash('sha256').update(data).digest('hex')
      expect(hex(sha256Sync(data)), `length ${n}`).toBe(expected)
      expect(hex(await sha256(data)), `length ${n} (WebCrypto)`).toBe(expected)
    }
  })
})
