// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { computeFrozen } from './test/support/frozen'
import { recordFrozen } from './test/support/record-frozen'

// The format's own freeze: with a seeded Rng and fixed inputs every blob and tag equals the hex stored in
// vectors/frozen-v1.json. A failure here means the byte layout changed; that is a format break, never a test to "update".
// The file was recorded once, at the first green, with VAULT_RECORD_FROZEN=1 (never set in CI). The recorder
// refuses to overwrite an existing file (record-frozen.test.ts), so that variable cannot make a changed format pass.

const FILE = new URL('./vectors/frozen-v1.json', import.meta.url)

describe('format freeze (v1)', () => {
  it('every blob, tag and payload equals the frozen hex', async () => {
    const now = await computeFrozen()
    recordFrozen(FILE, now, process.env.VAULT_RECORD_FROZEN)
    const frozen = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string>
    expect(Object.keys(frozen).sort()).toEqual(Object.keys(now).sort())
    for (const key of Object.keys(now)) expect(now[key], key).toBe(frozen[key])
  })

  it('the frozen file names the eight formats the plan lists', () => {
    const frozen = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string>
    for (const key of ['publicKeyWrap', 'symmetricWrap', 'entryPart', 'seedBlob', 'keyStoreBlob', 'memberKeyTag', 'holderProofHash', 'recoveryPayload']) {
      expect(frozen[key], key).toMatch(/^[0-9a-z:-]{16,}$/)
    }
    expect(frozen.publicKeyWrap!.length).toBe(1256 * 2)
    expect(frozen.symmetricWrap!.length).toBe(76 * 2)
  })
})
