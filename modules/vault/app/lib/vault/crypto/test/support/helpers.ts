// Test helpers: vector loading and a deterministic Rng. Not part of the shipped library.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex')
export const unhex = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'hex'))

/** A vector file by its path under crypto/vectors/. Loaded relative to this file, so it works in the module lane. */
export function readVector<T = unknown>(rel: string): T {
  return JSON.parse(readFileSync(new URL(`../../vectors/${rel}`, import.meta.url), 'utf8')) as T
}

export function readSource(rel: string): string {
  return readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')
}

/** A deterministic byte stream: SHA-256 in counter mode over a label. Each call takes the next n bytes. */
export function seededRng(label: string): (n: number) => Uint8Array {
  let counter = 0
  let buffer = Buffer.alloc(0)
  return (n) => {
    while (buffer.length < n) {
      buffer = Buffer.concat([buffer, createHash('sha256').update(`${label}:${counter++}`).digest()])
    }
    const out = new Uint8Array(buffer.subarray(0, n))
    buffer = buffer.subarray(n)
    return out
  }
}

export const UNIT_A = '0190a5e0-0000-7000-8000-00000000000a'
export const UNIT_B = '0190a5e0-0000-7000-8000-00000000000b'
export const ENTRY_A = '0190a5e0-0000-7000-8000-0000000000e1'
export const ENTRY_B = '0190a5e0-0000-7000-8000-0000000000e2'
export const USER_A = 'alice@example.org'

/** The bytes 00 01 .. 1f. */
export const SEED_00_1F: Uint8Array = Uint8Array.from({ length: 32 }, (_, i) => i)

export function filled(n: number, v: number): Uint8Array {
  return new Uint8Array(n).fill(v)
}
