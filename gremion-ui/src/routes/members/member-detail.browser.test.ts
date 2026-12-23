import '../../app.css'
// The member slide-over with the administration of the kernel roster at 375 px: it fits the screen and its controls are 44 px targets.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage } from 'vitest/browser'

vi.mock('$app/state', () => ({ page: { url: new URL('http://x/members?member=mira'), data: {} } }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))

import Page from './+page.svelte'

const LONG = 'Kommission für Studium, Lehre und die Verwaltung studentischer Angelegenheiten'
const grant = { id: 'g1', key: 'idt.audit.read', labelDe: LONG, labelEn: LONG, unitId: 'u1', unitName: LONG, grantedBy: LONG, grantedBySystem: false, validFrom: '2026-01-02T00:00:00Z', validUntil: null, canRevoke: true }

beforeEach(async () => {
  document.documentElement.lang = 'de'
  await vpage.viewport(375, 812)
})
afterEach(() => cleanup())

describe('member slide-over at 375 px', () => {
  test('terms, vote, rights and admin roles fit and can be tapped', async () => {
    const past = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
    const data = {
      members: [{ id: 'mira', name: 'Maximiliane Beispielhausen-Musterfrau', email: 'mira@example.org', enabled: true, roles: ['Mitglied'], scopes: [], memberships: [], placed: true }],
      isAdmin: false,
      roster: 'kernel',
      memberAdmin: true,
      memberDetail: {
        handle: 'mira',
        memberships: [{ id: 'm1', unitId: 'u1', unitName: LONG, voting: true, canManage: true }],
        tenures: [{ id: 't1', unitId: 'u1', unitName: LONG, office: 'Vorsitz', startsOn: '2025-01-01', plannedEndOn: past, endedOn: null, graceDays: 14, live: true, closed: false, canEnd: true }],
        grants: [grant],
        admins: [{ ...grant, id: 'g2' }],
        appoint: { council: true, units: [{ id: 'u2', name: LONG }] },
        truncated: true,
      },
    }
    const view = render(Page, { props: { data: data as never } })
    await tick()
    const panel = view.getByRole('complementary', { name: 'Mitglied-Detail' })
    const controls = Array.from(panel.querySelectorAll<HTMLElement>('button, select, textarea, input')).filter((el) => el.getClientRects().length > 0)
    expect(controls.length).toBeGreaterThan(6)
    for (const el of controls) expect(Math.round(el.getBoundingClientRect().height), el.textContent?.trim() || el.tagName).toBeGreaterThanOrEqual(44)
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth)
  })
})
