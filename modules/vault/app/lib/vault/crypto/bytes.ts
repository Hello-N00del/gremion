// Byte helpers and the WebCrypto primitives every other file uses. Imports nothing from @noble/*:
// the leaf's tests (plan V12) import this file, and modules/vault does not resolve the noble packages.

import { SIZE } from './constants'

export type Rng = (n: number) => Uint8Array

/** A stored blob names an algorithm id this reader does not know. */
export class UnknownAlgorithmError extends Error {
  constructor(message = 'unknown algorithm id') {
    super(message)
    this.name = 'UnknownAlgorithmError'
  }
}

/** A cryptographic check failed (wrong key, wrong context, damaged blob, bad input). `code` is stable. */
export class VaultCryptoError extends Error {
  readonly code: string
  constructor(code: string, message?: string) {
    super(message ?? code)
    this.name = 'VaultCryptoError'
    this.code = code
  }
}

/** The default random source: the platform CSPRNG. */
export const defaultRng: Rng = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))

const encoder = new TextEncoder()
export const utf8 = (s: string): Uint8Array => encoder.encode(s)

export function concat(...parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export function u32be(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new VaultCryptoError('bad_integer', 'u32be needs an integer from 0 to 2^32-1')
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, n, false)
  return out
}

/** `len32(x)`: the length as 4 bytes big-endian. */
export const len32 = (x: Uint8Array): Uint8Array => u32be(x.length)

/** `lp(x)` = `len32(x) || x`. */
export const lp = (x: Uint8Array): Uint8Array => concat(len32(x), x)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A uuid as its 16 raw bytes. */
export function uuidBytes(id: string): Uint8Array {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new VaultCryptoError('bad_uuid', 'not a uuid')
  return fromHex(id.replaceAll('-', ''))
}

export function toHex(b: Uint8Array): string {
  let s = ''
  for (const x of b) s += x.toString(16).padStart(2, '0')
  return s
}

export function fromHex(s: string): Uint8Array {
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw new VaultCryptoError('bad_hex', 'not a hex string')
  const out = new Uint8Array(s.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function bytesToBigInt(b: Uint8Array): bigint {
  let n = 0n
  for (const x of b) n = (n << 8n) | BigInt(x)
  return n
}

export function bigIntToBytes(n: bigint, length: number): Uint8Array {
  if (n < 0n) throw new VaultCryptoError('bad_integer', 'negative integer')
  const out = new Uint8Array(length)
  let v = n
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  if (v !== 0n) throw new VaultCryptoError('bad_integer', 'integer does not fit')
  return out
}

export function assertLength(name: string, b: Uint8Array, length: number): void {
  if (!(b instanceof Uint8Array) || b.length !== length) throw new VaultCryptoError('bad_length', `${name} must be ${length} bytes`)
}

/** Every stored blob starts `u8 algLen || alg || body`. */
export function frame(alg: string, body: Uint8Array): Uint8Array {
  const a = utf8(alg)
  return concat(Uint8Array.of(a.length), a, body)
}

/** The body of a blob when its header names `alg`; otherwise `UnknownAlgorithmError`. */
export function unframe(blob: Uint8Array, alg: string): Uint8Array {
  const a = utf8(alg)
  if (!(blob instanceof Uint8Array) || blob.length < 1 + a.length || blob[0] !== a.length) throw new UnknownAlgorithmError()
  for (let i = 0; i < a.length; i++) if (blob[1 + i] !== a[i]) throw new UnknownAlgorithmError()
  return blob.subarray(1 + a.length)
}

// WebCrypto wants BufferSource; a plain Uint8Array of ArrayBufferLike does not type-check under newer lib.dom.
const bs = (x: Uint8Array): BufferSource => x as unknown as BufferSource
const subtle = (): SubtleCrypto => globalThis.crypto.subtle

export async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest('SHA-256', bs(concat(...parts))))
}

export async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array | string, length: number): Promise<Uint8Array> {
  const key = await subtle().importKey('raw', bs(ikm), 'HKDF', false, ['deriveBits'])
  const infoBytes = typeof info === 'string' ? utf8(info) : info
  const bits = await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bs(salt), info: bs(infoBytes) }, key, length * 8)
  return new Uint8Array(bits)
}

async function hmacKey(key: Uint8Array, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return subtle().importKey('raw', bs(key), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

export async function hmacSha256(key: Uint8Array, ...parts: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await subtle().sign('HMAC', await hmacKey(key, 'sign'), bs(concat(...parts))))
}

/** Constant-time verification through the platform (never a JavaScript byte loop). */
export async function hmacVerify(key: Uint8Array, tag: Uint8Array, ...parts: Uint8Array[]): Promise<boolean> {
  if (!(tag instanceof Uint8Array) || tag.length !== SIZE.keyTag) return false
  return subtle().verify('HMAC', await hmacKey(key, 'verify'), bs(tag), bs(concat(...parts)))
}

async function aesKey(key: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  assertLength('AES key', key, 32)
  return subtle().importKey('raw', bs(key), 'AES-GCM', false, [usage])
}

/** AES-256-GCM, 128-bit tag; returns `ciphertext || tag`. */
export async function aesGcmSeal(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array> {
  assertLength('IV', iv, SIZE.iv)
  const sealed = await subtle().encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad), tagLength: 128 }, await aesKey(key, 'encrypt'), bs(plaintext))
  return new Uint8Array(sealed)
}

export async function aesGcmOpen(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Promise<Uint8Array> {
  assertLength('IV', iv, SIZE.iv)
  try {
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad), tagLength: 128 }, await aesKey(key, 'decrypt'), bs(sealed)))
  } catch (cause) {
    if (cause instanceof VaultCryptoError) throw cause
    throw new VaultCryptoError('decrypt_failed', 'the ciphertext does not open under this key and context')
  }
}

/** `iv || sealed` body of a symmetric blob, with the iv drawn from `rng`. */
export async function sealBody(key: Uint8Array, aad: Uint8Array, plaintext: Uint8Array, rng: Rng): Promise<Uint8Array> {
  const iv = rng(SIZE.iv)
  assertLength('rng output', iv, SIZE.iv)
  return concat(iv, await aesGcmSeal(key, iv, aad, plaintext))
}

export async function openBody(key: Uint8Array, aad: Uint8Array, body: Uint8Array): Promise<Uint8Array> {
  if (body.length < SIZE.iv + SIZE.tag) throw new VaultCryptoError('bad_length', 'blob body too short')
  return aesGcmOpen(key, body.subarray(0, SIZE.iv), aad, body.subarray(SIZE.iv))
}

// Synchronous SHA-256 (FIPS 180-4). Only the BIP-39 checksum needs it: the recovery word functions are
// synchronous in the plan's signatures and WebCrypto is not. Pinned against WebCrypto in bytes.test.ts.
const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

export function sha256Sync(data: Uint8Array): Uint8Array {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const bitLen = data.length * 8
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64)
  padded.set(data)
  padded[data.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(padded.length - 4, bitLen >>> 0, false)
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as [number, number, number, number, number, number, number, number]
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + K256[i]! + w[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      hh = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h[0] = (h[0]! + a) >>> 0
    h[1] = (h[1]! + b) >>> 0
    h[2] = (h[2]! + c) >>> 0
    h[3] = (h[3]! + d) >>> 0
    h[4] = (h[4]! + e) >>> 0
    h[5] = (h[5]! + f) >>> 0
    h[6] = (h[6]! + g) >>> 0
    h[7] = (h[7]! + hh) >>> 0
  }
  const out = new Uint8Array(32)
  const ov = new DataView(out.buffer)
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]!, false)
  return out
}
