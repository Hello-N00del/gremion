import { createHmac, hkdfSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tenant = vi.hoisted(() => ({ id: 'customer-a' }))
vi.mock('$lib/server/tenant/context', () => ({ currentTenantId: () => tenant.id }))

import { readReceipt, signReceipt } from './file-receipt'

const ROOM = '!room:matrix.test'
const USER = '@anna:matrix.test'
const file = { room: ROOM, user: USER, mxc: 'mxc://matrix.test/abc', name: 'a.jpg', type: 'image/jpeg', size: 3, width: 4, height: 5 }
const HOUR = 60 * 60 * 1000

/** A receipt made by hand, so that the key derivation is pinned from outside. */
function forge(claims: object, info: string, secret = 'test-secret', salt = 'customer-a'): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const key = Buffer.from(hkdfSync('sha256', secret, salt, info, 32))
  return `${payload}.${createHmac('sha256', key).update(payload).digest('base64url')}`
}
const LABEL = 'gremion/messaging/file-receipt/v1'

beforeEach(() => {
  tenant.id = 'customer-a'
  vi.stubEnv('AUTH_SECRET', 'test-secret')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-05-04T10:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('the receipt of an upload', () => {
  it('comes back as it was written, valid for 60 minutes', () => {
    const receipt = signReceipt(file)

    expect(readReceipt(receipt, ROOM, USER)).toEqual({ file: { ...file, expires: Date.now() + HOUR }, expired: false })
  })

  it('is expired after 60 minutes and still tells what it holds', () => {
    const receipt = signReceipt(file)
    vi.advanceTimersByTime(HOUR - 1)
    const before = readReceipt(receipt, ROOM, USER)?.expired
    vi.advanceTimersByTime(1)

    expect([before, readReceipt(receipt, ROOM, USER)?.expired]).toEqual([false, true])
    expect(readReceipt(receipt, ROOM, USER)?.file.mxc).toBe(file.mxc)
  })

  it('is refused for another room and for another person', () => {
    const receipt = signReceipt(file)

    expect([readReceipt(receipt, '!other:matrix.test', USER), readReceipt(receipt, ROOM, '@ben:matrix.test')]).toEqual([null, null])
  })

  it('is refused when any one byte of it is changed', () => {
    const receipt = signReceipt(file)
    const changed = Array.from(receipt, (c, i) => receipt.slice(0, i) + (c === 'A' ? 'B' : 'A') + receipt.slice(i + 1))

    expect(changed.filter((forged) => readReceipt(forged, ROOM, USER) !== null)).toEqual([])
  })

  it.each(['', 'abc', 'abc.', '.abc', 'a.b.c', 'mxc://matrix.test/abc'])('is refused when it is %j', (receipt) => {
    expect(readReceipt(receipt, ROOM, USER)).toBeNull()
  })

  it('is signed with a key of its own label, derived from AUTH_SECRET for this customer', () => {
    const claims = { ...file, expires: Date.now() + HOUR }

    expect(readReceipt(forge(claims, LABEL), ROOM, USER)?.expired).toBe(false)
    expect(readReceipt(forge(claims, 'gremion/messaging/other/v1'), ROOM, USER)).toBeNull()
    expect(readReceipt(forge(claims, LABEL, 'another-secret'), ROOM, USER)).toBeNull()
    expect(readReceipt(forge(claims, LABEL, 'test-secret', 'customer-b'), ROOM, USER)).toBeNull()
  })

  it('of one customer is refused in another', () => {
    const receipt = signReceipt(file)
    tenant.id = 'customer-b'

    expect(readReceipt(receipt, ROOM, USER)).toBeNull()
  })

  it('is not made without AUTH_SECRET', () => {
    vi.stubEnv('AUTH_SECRET', '')

    expect(() => signReceipt(file)).toThrow('AUTH_SECRET')
  })
})
