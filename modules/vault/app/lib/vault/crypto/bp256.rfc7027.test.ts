// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { bp256PublicPoint, ecdhBp256 } from './ecdh-bp256'
import { hex, unhex } from './test/support/helpers'

// RFC 7027 Appendix A.1, brainpoolP256r1. The same QA, QB and xZ appear in the ETSI reference vector (P1, R1, k1).
const dA = '81DB1EE100150FF2EA338D708271BE38300CB54241D79950F77B063039804F1D'
const QA = '04' + '44106E913F92BC02A1705D9953A8414DB95E1AAA49E81D9E85F929A8E3100BE5' + '8AB4846F11CACCB73CE49CBDD120F5A900A69FD32C272223F789EF10EB089BDC'
const dB = '55E40BC41E37E3E2AD25C3C6654511FFA8474A91A0032087593852D3E7D76BD3'
const QB = '04' + '8D2D688C6CF93E1160AD04CC4429117DC2C41825E1E9FCA0ADDD34E6F1B39F7B' + '990C57520812BE512641E47034832106BC7D3E8DD0E4C7F1136D7006547CEC6A'
const xZ = '89AFC39D41D3B327814B80940B042590F96556EC91E6AE7939BCE31F3A18BF2B'

describe('RFC 7027 A.1', () => {
  it('ecdhBp256 gives xZ from both sides', () => {
    expect(hex(ecdhBp256(unhex(dA), unhex(QB))).toUpperCase()).toBe(xZ)
    expect(hex(ecdhBp256(unhex(dB), unhex(QA))).toUpperCase()).toBe(xZ)
  })

  it('the public points follow from the secrets', () => {
    expect(hex(bp256PublicPoint(unhex(dA))).toUpperCase()).toBe(QA)
    expect(hex(bp256PublicPoint(unhex(dB))).toUpperCase()).toBe(QB)
  })

  it('refuses a compressed point, a wrong prefix, a short point and a secret out of range', () => {
    const q = unhex(QB)
    expect(() => ecdhBp256(unhex(dA), q.slice(0, 33))).toThrow(Error)
    expect(() => ecdhBp256(unhex(dA), Uint8Array.from(q, (x, i) => (i === 0 ? 0x06 : x)))).toThrow(Error)
    expect(() => ecdhBp256(unhex(dA), q.slice(0, 64))).toThrow(Error)
    expect(() => ecdhBp256(new Uint8Array(32), q)).toThrow(Error)
    expect(() => ecdhBp256(new Uint8Array(32).fill(0xff), q)).toThrow(Error)
    expect(() => ecdhBp256(unhex(dA).slice(1), q)).toThrow(Error)
  })

  it('refuses a point that is off the curve by one in y', () => {
    const q = unhex(QB)
    q[64] = q[64]! ^ 1
    expect(() => ecdhBp256(unhex(dA), q)).toThrow(expect.objectContaining({ code: 'bad_point' }))
  })
})
