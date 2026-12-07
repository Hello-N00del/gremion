/**
 * Touch targets on a phone: the overview, the members list and the minutes list (real Chromium).
 *
 * Operator rule: below 640 px every control has a hit area of at least 44 x 44 CSS px. The pilot test pass
 * found one to three controls per main page under 40 x 40 at 375 px. Each page is mounted at 375 and 320 px
 * with the content it shows to an administrator (the most controls), and again as a plain member.
 * At 1280 px the compact desktop controls stay as they were (positive control).
 */
import '../app.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'
import { countTargets, smallTextControls, undersizedTargets } from '$lib/test/touch-targets'

const h = vi.hoisted(() => ({ data: {} as Record<string, unknown> }))
vi.mock('$app/state', () => ({
  page: {
    url: new URL('http://localhost/'),
    get data() {
      return h.data
    },
    params: {},
    route: { id: '/' },
  },
}))
vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

import Overview from './+page.svelte'
import Members from './members/+page.svelte'
import Protocols from './protokolle/+page.svelte'

let measured = 0
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))

const IN_DAYS = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString()
const EVENTS = [1, 2, 3].map((i) => ({
  id: `e${i}`,
  startIso: IN_DAYS(i),
  title: `Sitzung ${i}`,
  where: 'Raum 1',
  mine: i === 1,
  hue: 200 + i * 30,
}))

const OVERVIEW = (groups: string[]) => ({
  session: { user: { id: 'u1', name: 'Kim Beispiel', groups } },
  counts: { approvals: 2, liveVotes: 1, unread: 3 },
  upcomingEvents: EVENTS,
  upcomingCount: 3,
  myEventCount: 1,
  nextMeeting: EVENTS[0],
  budgetSummary: { totalCents: 100000, freeCents: 50000, spentCents: 50000 },
  myApprovals: [
    { type: 'expense', approvable_id: 1, amount_cents: 1200, created_at: '2026-11-01T10:00:00Z', signers: [{ role: 'x', state: 'pending' }] },
  ],
  myApprovalsCount: 1,
})

const MEMBERS = (isAdmin: boolean) => ({
  isAdmin,
  members: [
    { id: 'kim', name: 'Kim Beispiel', email: 'kim@example.org', enabled: true, roles: ['Vorstand', 'Mitglied'], scopes: ['Belege freigeben'], memberships: [{ gremium_or_referat_name: 'Vorstand', ou_key: 'vorstand', role: 'Gewählt', term: '2026' }], placed: true },
    { id: 'alex', name: 'Alex Muster', email: 'alex@example.org', enabled: false, roles: ['Mitglied'], scopes: [], memberships: [], placed: true },
  ],
})

const PROTOCOLS = (isAdmin: boolean) => ({
  isAdmin,
  protocols: [
    { id: 'p1', title: 'Sitzung vom 14. Oktober', meetingDate: '2026-10-14', status: 'published', committeeId: 'c1', committeeName: 'Vorstand', visibility: 'all_members', attended: 5, total: 7, tops: 4 },
    { id: 'p2', title: 'Sitzung vom 28. Oktober', meetingDate: '2026-10-28', status: 'draft', committeeId: 'c1', committeeName: 'Vorstand', visibility: 'all_members', attended: 6, total: 7, tops: 2 },
  ],
})

interface Case {
  name: string
  mount: () => HTMLElement
  /** opens something on the page (a panel) before measuring */
  open?: (host: HTMLElement) => void
  /** a control that exists only for this variant, so a variant that rendered nothing cannot pass */
  expectSome: string
}

function mountPage(component: unknown, data: Record<string, unknown>): HTMLElement {
  const host = document.createElement('div')
  // a phone page keeps a gutter around the content; the shell does that in the app
  host.style.padding = '0 16px'
  document.body.append(host)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  render(component as any, { target: host, props: { data } as any })
  return host
}

const CASES: Case[] = [
  { name: 'overview, administrator', mount: () => mountPage(Overview, OVERVIEW(['admin'])), expectSome: '.dash a, .dash button' },
  { name: 'overview, member', mount: () => mountPage(Overview, OVERVIEW(['member'])), expectSome: '.dash a, .dash button' },
  { name: 'members, administrator', mount: () => mountPage(Members, MEMBERS(true)), expectSome: '.member-row button' },
  { name: 'members, member', mount: () => mountPage(Members, MEMBERS(false)), expectSome: '.member-row button' },
  { name: 'minutes, administrator', mount: () => mountPage(Protocols, PROTOCOLS(true)), expectSome: '.row-link' },
  {
    name: 'members, administrator, person panel open',
    mount: () => mountPage(Members, MEMBERS(true)),
    open: (host) => host.querySelector<HTMLButtonElement>('.member-main')?.click(),
    expectSome: '.detail-slideover .close',
  },
]

beforeEach(() => {
  document.documentElement.lang = 'de'
  h.data = { brand: { domain: 'example.org' } }
  window.scrollTo(0, 0)
})
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})
afterAll(() => {
  // A guard that measured nothing passes vacuously.
  if (measured === 0) throw new Error('mobile target suite measured nothing')
})

describe('kernel pages below 640 px: every control is a 44 x 44 target', () => {
  for (const width of [375, 320]) {
    for (const c of CASES) {
      test(`${width} px, ${c.name}`, async () => {
        await vpage.viewport(width, 800)
        const host = c.mount()
        c.open?.(host)
        await frame()
        expect(host.querySelector(c.expectSome), 'the page rendered what this case is about').not.toBeNull()
        expect(countTargets(host)).toBeGreaterThan(0)
        measured++
        expect(undersizedTargets(host)).toEqual([])
        expect(smallTextControls(host)).toEqual([])
      })
    }
  }
})

describe('kernel pages at 1280 px (positive control)', () => {
  test('the compact desktop controls stay compact: the overview export button is below 44 px tall', async () => {
    await vpage.viewport(1280, 800)
    const host = mountPage(Overview, OVERVIEW(['admin']))
    await frame()
    measured++
    // the rule is for phones: if this stopped being true the desktop look changed
    expect(undersizedTargets(host).length).toBeGreaterThan(0)
  })
})
