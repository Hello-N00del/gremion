// Test helper: the 65-byte point of an X.509 SubjectPublicKeyInfo for id-ecPublicKey on brainpoolP256r1.
// Strict DER: it throws on any other shape (another curve, explicit parameters, a compressed point, a wrong
// length or encoding, trailing bytes, an indefinite or non-minimal length).

const OID_EC_PUBLIC_KEY = Uint8Array.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]) // 1.2.840.10045.2.1
const OID_BRAINPOOL_P256R1 = Uint8Array.from([0x2b, 0x24, 0x03, 0x03, 0x02, 0x08, 0x01, 0x01, 0x07]) // 1.3.36.3.3.2.8.1.1.7

type Tlv = { tag: number; start: number; end: number }

function readTlv(buf: Uint8Array, at: number, limit: number): Tlv {
  if (at + 2 > limit) throw new Error('spki: truncated header')
  const tag = buf[at]!
  let len = buf[at + 1]!
  let start = at + 2
  if (len & 0x80) {
    const n = len & 0x7f
    if (n === 0 || n > 2) throw new Error('spki: unsupported length form')
    if (start + n > limit) throw new Error('spki: truncated length')
    len = 0
    for (let i = 0; i < n; i++) len = (len << 8) | buf[start + i]!
    if (len < 0x80 || (n === 2 && len < 0x100)) throw new Error('spki: non-minimal length')
    start += n
  }
  const end = start + len
  if (end > limit) throw new Error('spki: length exceeds the buffer')
  return { tag, start, end }
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i])

export function spkiPoint(der: Uint8Array): Uint8Array {
  const outer = readTlv(der, 0, der.length)
  if (outer.tag !== 0x30 || outer.end !== der.length) throw new Error('spki: not one SEQUENCE')
  const alg = readTlv(der, outer.start, outer.end)
  if (alg.tag !== 0x30) throw new Error('spki: no algorithm identifier')
  const oid1 = readTlv(der, alg.start, alg.end)
  if (oid1.tag !== 0x06 || !same(der.subarray(oid1.start, oid1.end), OID_EC_PUBLIC_KEY)) throw new Error('spki: not id-ecPublicKey')
  const oid2 = readTlv(der, oid1.end, alg.end)
  if (oid2.tag !== 0x06 || !same(der.subarray(oid2.start, oid2.end), OID_BRAINPOOL_P256R1)) throw new Error('spki: not a named brainpoolP256r1 key')
  if (oid2.end !== alg.end) throw new Error('spki: extra algorithm parameters')
  const bits = readTlv(der, alg.end, outer.end)
  if (bits.tag !== 0x03 || bits.end !== outer.end) throw new Error('spki: no BIT STRING at the end')
  if (der[bits.start] !== 0x00) throw new Error('spki: unused bits in the key')
  const point = der.slice(bits.start + 1, bits.end)
  if (point.length !== 65 || point[0] !== 0x04) throw new Error('spki: not a 65-byte uncompressed point')
  return point
}
