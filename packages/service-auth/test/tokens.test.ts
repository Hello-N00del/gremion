// @gremion/service-auth: the access token check every service shares. A local
// key set stands in for the customer's realm (the keySetFor seam), so each
// refusal differs from an accepted token in one thing only.
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { createTokenVerifier, type TenantRow } from '../src/index.ts'

const tenant: TenantRow = {
  customerId: '0192f0c1-2b3c-7d4e-8f00-000000000001',
  slug: 'a',
  status: 'active',
  realm: 'realm-a',
  issuer: 'https://a.example.org/realms/realm-a',
  kcInternal: 'http://keycloak.example.org/realms/realm-a',
  dbConnRef: 'file:/run/secrets/kernel_db_a',
}

const signers = new Map<string, CryptoKey>()
let keySet: ReturnType<typeof createLocalJWKSet>

beforeAll(async () => {
  const keys = []
  for (const alg of ['RS256', 'RS384']) {
    const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true })
    signers.set(alg, privateKey)
    // no `alg` on the published key: which algorithms pass is the verifier's rule
    keys.push({ ...(await exportJWK(publicKey)), kid: `kid-${alg}`, use: 'sig' })
  }
  keySet = createLocalJWKSet({ keys })
})

const now = () => Math.floor(Date.now() / 1000)

function mint(o: { aud?: string | string[]; iss?: string; exp?: number; alg?: string } = {}): Promise<string> {
  const alg = o.alg ?? 'RS256'
  return new SignJWT({})
    .setProtectedHeader({ alg, kid: `kid-${alg}` })
    .setIssuer(o.iss ?? tenant.issuer)
    .setAudience(o.aud ?? ['gremion-kernel-api', 'account'])
    .setSubject('person-1')
    .setExpirationTime(o.exp ?? now() + 300)
    .sign(signers.get(alg)!)
}

const verifier = (audience?: string) => createTokenVerifier({ audience, keySetFor: () => keySet })

describe('the accepted audience (option audience, default gremion-kernel-api)', () => {
  it('accepts a token of the customer for gremion-kernel-api by default', async () => {
    await expect(verifier().verify(await mint(), tenant)).resolves.toMatchObject({ sub: 'person-1', iss: tenant.issuer })
  })

  it('refuses a token for another audience', async () => {
    await expect(verifier().verify(await mint({ aud: 'gremion-other' }), tenant)).rejects.toMatchObject({ code: 'ERR_JWT_CLAIM_VALIDATION_FAILED', claim: 'aud' })
  })

  it('is never empty', () => {
    expect(() => verifier('')).toThrow(RangeError)
  })

  it('accepts the audience it was given', async () => {
    await expect(verifier('gremion-governance').verify(await mint({ aud: 'gremion-governance' }), tenant)).resolves.toMatchObject({ aud: 'gremion-governance' })
  })

  it('given another audience, refuses a gremion-kernel-api token', async () => {
    await expect(verifier('gremion-governance').verify(await mint(), tenant)).rejects.toMatchObject({ code: 'ERR_JWT_CLAIM_VALIDATION_FAILED', claim: 'aud' })
  })
})

describe('issuer, algorithm and clock', () => {
  it('refuses a token of another issuer', async () => {
    const token = await mint({ iss: 'https://b.example.org/realms/realm-b' })
    await expect(verifier().verify(token, tenant)).rejects.toMatchObject({ code: 'ERR_JWT_CLAIM_VALIDATION_FAILED', claim: 'iss' })
  })

  it('accepts RS256 only', async () => {
    await expect(verifier().verify(await mint({ alg: 'RS384' }), tenant)).rejects.toMatchObject({ code: 'ERR_JOSE_ALG_NOT_ALLOWED' })
  })

  it('tolerates a small clock difference on exp, not more', async () => {
    await expect(verifier().verify(await mint({ exp: now() - 10 }), tenant)).resolves.toMatchObject({ sub: 'person-1' })
    await expect(verifier().verify(await mint({ exp: now() - 120 }), tenant)).rejects.toMatchObject({ code: 'ERR_JWT_EXPIRED' })
  })
})
