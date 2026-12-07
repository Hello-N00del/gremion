// brainpoolP256r1 ECDH over @noble/curves (imported from misc.js, available since 2.0.0).
// Facts this file depends on, all measured and pinned by the vector tests: the secret scalar
// multiplication is blinded and fixed-window and relies on cofactor 1 (brainpool has it); a point
// from outside the curve must never reach it, so the peer point is decoded and validated here.

import { brainpoolP256r1 } from '@noble/curves/misc.js'

import { SIZE } from './constants'
import { VaultCryptoError, assertLength, bigIntToBytes, bytesToBigInt } from './bytes'

const Point = brainpoolP256r1.Point
const ORDER = Point.Fn.ORDER

/** Order of the group, n. */
export const BP256_ORDER: bigint = ORDER

/** A scalar from 48 uniform bytes: `(int mod (n - 1)) + 1`, never zero and below n. */
export function scalarFromUniform48(okm: Uint8Array): Uint8Array {
  assertLength('scalar seed', okm, 48)
  return bigIntToBytes((bytesToBigInt(okm) % (ORDER - 1n)) + 1n, SIZE.ecScalar)
}

/** The uncompressed public point (65 bytes) of a 32-byte secret. */
export function bp256PublicPoint(secret: Uint8Array): Uint8Array {
  assertLength('EC secret', secret, SIZE.ecScalar)
  const d = bytesToBigInt(secret)
  if (d < 1n || d >= ORDER) throw new VaultCryptoError('bad_scalar', 'EC secret out of range')
  return Point.BASE.multiply(d).toBytes(false)
}

/**
 * ECDH: the 32-byte x-coordinate of `secret * peerPoint`. Throws on a peer point that is not exactly
 * 65 bytes uncompressed, not on the curve, or the point at infinity.
 */
export function ecdhBp256(secret: Uint8Array, peerPoint: Uint8Array): Uint8Array {
  assertLength('EC secret', secret, SIZE.ecScalar)
  if (!(peerPoint instanceof Uint8Array) || peerPoint.length !== SIZE.ecPoint || peerPoint[0] !== 0x04) {
    throw new VaultCryptoError('bad_point', 'peer point must be 65 bytes, uncompressed')
  }
  const d = bytesToBigInt(secret)
  if (d < 1n || d >= ORDER) throw new VaultCryptoError('bad_scalar', 'EC secret out of range')
  // The curve's own validation, before any scalar multiplication: coordinates in range and the point on the
  // curve. Cofactor 1, so no separate subgroup check is needed.
  let point: ReturnType<typeof Point.fromBytes>
  try {
    point = Point.fromBytes(peerPoint)
  } catch {
    throw new VaultCryptoError('bad_point', 'peer point is not on brainpoolP256r1')
  }
  if (point.is0()) throw new VaultCryptoError('bad_point', 'peer point is the point at infinity')
  const shared = point.multiply(d).toBytes(true) // 33 bytes: prefix, then x
  return shared.slice(1, 33)
}
