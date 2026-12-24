// @vitest-environment jsdom
//
// The invite pages and the unplaced card shown to an English reader: no German word may come out of them (the data below is
// English words only).
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import InvitePage from '../invite/+page.svelte'
import PendingPage from './+page.svelte'
import UnplacedGuestCard from '$lib/components/dashboard/UnplacedGuestCard.svelte'
import { installDomShims } from '$lib/components/primitives/__tests__/dom-shims'
import { fragmentsOf } from '$lib/i18n/lang-marks.testkit'
import { containsGermanOrStem } from '$lib/i18n/german-words.testkit'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))

installDomShims()

const units = [{ id: 'u', name: 'Plenary' }]
const invitePage = (over: Record<string, unknown> = {}) => ({ units, customerWide: true, customerRoles: [{ key: 'auditor', labelDe: 'Auditor', labelEn: 'Auditor' }], ...over })
const row = (over: Record<string, unknown>) => ({
  inviteId: 'a',
  name: 'Ada Lovelace',
  unitId: 'u',
  unitName: 'Plenary',
  standing: 'elected',
  roleKeys: [],
  admin: true,
  access: { standing: true, office: null, roles: [], admin: true },
  accountOff: false,
  state: 'applied',
  invitedAt: '2030-03-01T10:00:00.000Z',
  expiresAt: '2030-03-04T10:00:00.000Z',
  mayEndAt: null,
  expired: false,
  resendCount: 0,
  errorText: null,
  invitedBy: { name: 'Grace Hopper' },
  ...over,
})
const pendingPage = (over: Record<string, unknown> = {}) => ({ invites: [], directoryUnavailable: false, truncated: false, error: null, maxResends: 5, ...over })
/** every line a row can have: nothing entered, the access unread, a mail that may have gone */
const access = (given: boolean | null) => ({ standing: given, office: { title: given === null ? null : 'Treasury', given }, roles: [{ key: 'auditor', labelDe: given === null ? null : 'Kassenprüfung', labelEn: given === null ? null : 'Audit', given }], admin: given })

const AREAS: Array<[string, unknown, Record<string, unknown>, string | null]> = [
  ['invite form', InvitePage, { data: invitePage() }, null],
  ['invite form, nothing to invite into', InvitePage, { data: invitePage({ units: [], customerWide: false, customerRoles: [] }) }, null],
  ['invite form, a refused send', InvitePage, { data: invitePage() }, 'Send invitation'],
  ['open invitations in every state', PendingPage, { data: pendingPage({ directoryUnavailable: true, truncated: true, invites: [row({}), row({ inviteId: 'b', state: 'failed', expired: true, name: null, unitId: null, unitName: null, standing: null, admin: false }), row({ inviteId: 'c', state: 'pending', resendCount: 5, invitedBy: { name: null } }), row({ inviteId: 'd', accountOff: true, expiresAt: null, access: access(false) }), row({ inviteId: 'e', expiresAt: null, mayEndAt: '2030-03-05T10:00:00.000Z', access: access(null) })] }) }, null],
  ['open invitations, the question', PendingPage, { data: pendingPage({ invites: [row({})] }) }, 'Take back the invitation to Ada Lovelace'],
  ['open invitations, none', PendingPage, { data: pendingPage() }, null],
  ['open invitations, not loaded', PendingPage, { data: pendingPage({ error: { message: null } }) }, null],
  ['unplaced card with names', UnplacedGuestCard, { gremiumSingular: 'committee', councilAdmin: 'council admin', councilAdmins: ['Ada Lovelace'] }, null],
  ['unplaced card without a name', UnplacedGuestCard, { gremiumSingular: 'committee', councilAdmin: 'council admin', councilAdmins: [] }, null],
]

const germanIn = (locale: 'de' | 'en'): string[] =>
  fragmentsOf(document.body.innerHTML, locale)
    .map((f) => f.text)
    .filter((text) => containsGermanOrStem(text))

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
})

describe('English requests show no German from the invite pages and the unplaced card', () => {
  test.each(AREAS)('%s', async (_name, component, props, press) => {
    document.documentElement.lang = 'en'
    render(component as never, { props } as never)
    if (press !== null) await fireEvent.click(screen.getByRole('button', { name: press }))
    expect(document.body.textContent!.length).toBeGreaterThan(20)
    expect(germanIn('en')).toEqual([])
  })

  test('the probe sees German when the same page is shown to a German reader', () => {
    document.documentElement.lang = 'de'
    render(PendingPage as never, { props: { data: pendingPage() } } as never)
    expect(germanIn('de').length).toBeGreaterThan(0)
  })
})
