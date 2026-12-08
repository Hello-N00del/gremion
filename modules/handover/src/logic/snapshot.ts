// Salted commitments for the sealed handover snapshot (no database, no IO).
//
// Every string leaf of the frozen document gets a random 16-byte salt and the commitment
// sha-256(salt NUL value). The stored payload keeps only the structure with `{ h }` at each string
// leaf; the values and salts live in their own rows. Redaction (an erasure request) deletes the
// value and its salt, after which the commitment cannot be guessed back to a value, while the
// content hash over the structure, and so the audit entry that recorded it, never changes.

import { createHash, randomBytes } from 'node:crypto'
import { canonicalJsonString } from './event-state.js'

export type SnapshotLeaf = { h: string }
export type SnapshotStructure =
  | SnapshotLeaf
  | number
  | boolean
  | null
  | SnapshotStructure[]
  | { [key: string]: SnapshotStructure }

/** A string leaf that still carries its value. `path` is an RFC 6901 JSON pointer ('' = root). */
export interface SnapshotValue {
  path: string
  value: string
  salt: string
}

/** A value row as stored: redaction keeps the row and sets value and salt to null. */
export interface StoredSnapshotValue {
  path: string
  value: string | null
  salt: string | null
}

export interface BuiltSnapshot {
  payload: SnapshotStructure
  values: SnapshotValue[]
  contentHash: string
}

export function commitField(value: string, salt: string): string {
  return createHash('sha256').update(`${salt}\u0000${value}`).digest('hex')
}

export function computeContentHash(structure: unknown): string {
  return createHash('sha256').update(canonicalJsonString(structure)).digest('hex')
}

function escapeToken(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1')
}

function isLeaf(node: unknown): node is SnapshotLeaf {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return false
  const keys = Object.keys(node)
  return keys.length === 1 && keys[0] === 'h' && typeof (node as { h: unknown }).h === 'string'
}

function invalid(): never {
  throw new Error('invalid_snapshot_value')
}

/**
 * Commit to a frozen document. Strings become leaves; numbers, booleans and null stay in the
 * structure, which the content hash covers. Anything JSON cannot carry faithfully (Date, undefined
 * in an array, NaN, functions, class instances) throws `invalid_snapshot_value`; undefined object
 * properties are dropped as JSON does.
 */
export function buildSnapshot(document: unknown): BuiltSnapshot {
  const values: SnapshotValue[] = []

  const walk = (node: unknown, path: string): SnapshotStructure => {
    if (typeof node === 'string') {
      const salt = randomBytes(16).toString('hex')
      values.push({ path, value: node, salt })
      return { h: commitField(node, salt) }
    }
    if (node === null || typeof node === 'boolean') return node
    if (typeof node === 'number') return Number.isFinite(node) ? node : invalid()
    if (Array.isArray(node)) return node.map((child, i) => walk(child, `${path}/${i}`))
    if (typeof node === 'object') {
      const proto = Object.getPrototypeOf(node) as unknown
      if (proto !== Object.prototype && proto !== null) invalid()
      // fromEntries defines every key, so an own '__proto__' key is kept; an assignment would lose it
      return Object.fromEntries(
        Object.entries(node)
          .filter(([, child]) => child !== undefined)
          .map(([key, child]): [string, SnapshotStructure] => [key, walk(child, `${path}/${escapeToken(key)}`)]),
      )
    }
    return invalid()
  }

  const payload = walk(document, '')
  return { payload, values, contentHash: computeContentHash(payload) }
}

/**
 * Re-check a stored snapshot. Every leaf that still carries a value must match its commitment; a
 * leaf whose value is gone must have a recorded redaction; a value or a duplicate that belongs to
 * no leaf is wrong. The rows can be passed as stored: one with value AND salt null counts as gone,
 * one with only half of them is wrong.
 *
 * When checking a stored snapshot always pass its `content_hash` as `expectedContentHash`: the
 * structure must hash to it, and a redacted leaf has no value left to compare with. A content-hash
 * mismatch returns `ok: false` with no path, because the structure as a whole is wrong.
 */
export function verifySnapshot(
  payload: unknown,
  values: readonly StoredSnapshotValue[],
  redactedPaths: readonly string[],
  expectedContentHash?: string,
): { ok: boolean; badPaths: string[] } {
  const leaves = new Map<string, string>()
  const collect = (node: unknown, path: string): void => {
    if (isLeaf(node)) {
      leaves.set(path, node.h)
      return
    }
    if (Array.isArray(node)) node.forEach((child, i) => collect(child, `${path}/${i}`))
    else if (node !== null && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) collect(child, `${path}/${escapeToken(key)}`)
    }
  }
  collect(payload, '')

  const bad = new Set<string>()
  const seen = new Set<string>()
  const present = new Set<string>()
  for (const { path, value, salt } of values) {
    const h = leaves.get(path)
    if (h === undefined || seen.has(path)) bad.add(path)
    seen.add(path)
    if (value === null && salt === null) continue
    present.add(path)
    if (value === null || salt === null || commitField(value, salt) !== h) bad.add(path)
  }
  const redacted = new Set(redactedPaths)
  for (const path of leaves.keys()) {
    if (!present.has(path) && !redacted.has(path)) bad.add(path)
  }

  const hashOk = expectedContentHash === undefined || computeContentHash(payload) === expectedContentHash
  return { ok: bad.size === 0 && hashOk, badPaths: [...bad].sort() }
}
