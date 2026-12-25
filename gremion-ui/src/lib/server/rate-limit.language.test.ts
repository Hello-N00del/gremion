// The newsletter page shows the answer of the send-now limit as it is, so the text follows the language of
// the request.
import { describe, expect, it, vi } from 'vitest'

vi.mock('$lib/server/tenant/context', () => ({ currentTenantId: () => 'default' }))

import { requireNewsletterSendNowRateLimit, RATE_LIMITS } from './rate-limit'
import { inLocale } from '$lib/i18n/in-locale.testkit'

describe('the send-now limit', () => {
  it.each([
    ['de', 'Zu viele Versuche. Bitte versuche es später erneut.'],
    ['en', 'Too many attempts. Please try again later.'],
  ] as const)('%s: answers 429 in the language of the request', async (locale, error) => {
    const person = `admin-${locale}`
    for (let i = 0; i < RATE_LIMITS.newsletterSendNow.limit; i++) expect(requireNewsletterSendNowRateLimit(person)).toBeNull()

    const res = await inLocale(locale, () => requireNewsletterSendNowRateLimit(person)!)

    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(await res.json()).toEqual({ success: false, error })
  })
})
