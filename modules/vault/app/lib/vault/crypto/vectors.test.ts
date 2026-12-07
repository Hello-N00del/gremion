// @vitest-environment node
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const dir = new URL('./vectors/', import.meta.url)
const FILES = ['etsi-catkdf-1421.json', 'wycheproof/ecdh_brainpoolP256r1_test.json', 'wycheproof/mlkem_768_encaps_test.json', 'wycheproof/mlkem_768_keygen_seed_test.json', 'wycheproof/mlkem_768_test.json']

// The digests the operator approved when the vectors were staged (checked again at staging time).
const APPROVED: Record<string, string> = {
  'etsi-catkdf-1421.json': 'c963b2a6514e44c3e7ff9aa3fe4be6b09c8888ef811d1fb5b9e95215ee94cdf1',
  'wycheproof/ecdh_brainpoolP256r1_test.json': '8502c0259d85813d93cba5a664245b2d5ad1cdd3480a77337f3b377b8d63ccf4',
  'wycheproof/mlkem_768_encaps_test.json': '9d4381f94c40853bba430245b94968b7390d9175aacd9f1ae4e250a71c78b713',
  'wycheproof/mlkem_768_keygen_seed_test.json': 'fde5abe284396f4cb3c4610b90d680f0b57782e94c3365c97aee59e24881ebe4',
  'wycheproof/mlkem_768_test.json': 'c59c067ae794c343df575dd90f6f7458f51881b11a22d6e9d8677c8d9ee21e90',
}

const sha = (rel: string): string => createHash('sha256').update(readFileSync(new URL(rel, dir))).digest('hex')

describe('staged test vectors', () => {
  it('every vector file is present (the unit refuses to run without them)', () => {
    for (const f of FILES) expect(existsSync(new URL(f, dir)), f).toBe(true)
    expect(existsSync(new URL('NOTICE', dir))).toBe(true)
    expect(existsSync(new URL('wycheproof/LICENSE', dir))).toBe(true)
  })

  it('SHA256SUMS.json matches the staged files and the approved digests', () => {
    const sums = JSON.parse(readFileSync(new URL('SHA256SUMS.json', dir), 'utf8')) as { algorithm: string; files: Record<string, string> }
    expect(sums.algorithm).toBe('sha256')
    expect(Object.keys(sums.files).sort()).toEqual([...FILES].sort())
    for (const f of FILES) {
      expect(sha(f), `${f} against SHA256SUMS.json`).toBe(sums.files[f])
      expect(sums.files[f], `${f} against the approved digest`).toBe(APPROVED[f])
    }
  })

  it('the NOTICE names the sources, the commit and the licences', () => {
    const notice = readFileSync(new URL('NOTICE', dir), 'utf8')
    for (const needle of ['Wycheproof', 'c0cfeee0654850a5f407628a00381e6e685227cd', 'Apache License 2.0', 'cyber/103744_QHKEX', 'kats_v1.2.x', 'main.c', 'BSD-3-Clause']) expect(notice).toContain(needle)
    expect(readFileSync(new URL('wycheproof/LICENSE', dir), 'utf8')).toContain('Apache License')
  })
})
