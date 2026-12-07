// Key pair from a 32-byte seed (plan S1): brainpoolP256r1 plus ML-KEM-768, deterministic.

import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'

import { INFO, SIZE } from './constants'
import { assertLength, concat, hkdf } from './bytes'
import { bp256PublicPoint, scalarFromUniform48 } from './ecdh-bp256'

export type KeyPair = { publicKey: Uint8Array /*1249*/; ecSecret: Uint8Array /*32*/; mlSecret: Uint8Array /*2400*/ }

const NO_SALT = new Uint8Array(0)

export async function deriveKeyPair(seed: Uint8Array): Promise<KeyPair> {
  assertLength('seed', seed, SIZE.seed)
  const mlSeed = await hkdf(seed, NO_SALT, INFO.mlkemSeed, SIZE.mlSeed)
  const ml = ml_kem768.keygen(mlSeed)
  const ecSecret = scalarFromUniform48(await hkdf(seed, NO_SALT, INFO.bp256Scalar, 48))
  const publicKey = concat(bp256PublicPoint(ecSecret), ml.publicKey)
  assertLength('public key', publicKey, SIZE.publicKey)
  assertLength('ML-KEM decapsulation key', ml.secretKey, SIZE.mlDk)
  return { publicKey, ecSecret, mlSecret: ml.secretKey }
}
