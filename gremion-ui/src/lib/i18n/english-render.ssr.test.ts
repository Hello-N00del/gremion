// @vitest-environment node
//
// fu22-english-complete, the render guard: the catalogue guards (catalogue.test.ts) read en.json and the
// ratchet (content-locale.test.ts) counts literals in the sources, but neither RENDERS anything. This one
// renders main areas of the app for an English request, on the server, and fails when a German-only word
// or a German letter shows in the visible text or in a text-bearing attribute. Product names, people's
// names and data a component is handed are not catalogue text, so the props below carry only English
// words and numbers; every German word that appears therefore came out of a component itself.
import { describe, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import PageHead from '$lib/components/dashboard/PageHead.svelte'
import KpiRow from '$lib/components/dashboard/KpiRow.svelte'
import ActiveVotesCard from '$lib/components/dashboard/ActiveVotesCard.svelte'
import MyApprovalsCard from '$lib/components/dashboard/MyApprovalsCard.svelte'
import UnplacedGuestCard from '$lib/components/dashboard/UnplacedGuestCard.svelte'
import ConvergenceBanner from '$lib/components/dashboard/ConvergenceBanner.svelte'
import ModuleOffNotice from '$lib/components/ModuleOffNotice.svelte'
import TabRetention from '../../routes/settings/tabs/TabRetention.svelte'
import MembersPage from '../../routes/members/+page.svelte'
import AdminLevelPanel from '$lib/components/members/AdminLevelPanel.svelte'
import BasisFields from '$lib/components/members/BasisFields.svelte'
import GrantPanel from '$lib/components/members/GrantPanel.svelte'
import GroupMemberSetting from '../../routes/members/committees/[id]/GroupMemberSetting.svelte'
import TermBadge from '$lib/components/members/TermBadge.svelte'
import VotingToggle from '$lib/components/members/VotingToggle.svelte'
import ProtocolsPage from '../../routes/protokolle/+page.svelte'
import { INSTANCE_STATE_META } from '$lib/instance-status'
import { paraglideMiddleware } from './paraglide/server.js'
import { defineCustomServerStrategy } from './paraglide/runtime.js'
import { GREMION_STRATEGY, type Locale } from './locale'
import { fragmentsOf } from './lang-marks.testkit'
import { containsGermanOrStem } from './german-words.testkit'

vi.mock('$app/environment', () => ({ browser: false, building: false, dev: true, version: 'test' }))
vi.mock('$app/state', () => ({ page: { url: new URL('https://pilot.test/members'), data: {}, route: { id: '/members' }, params: {}, status: 200, error: null } }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))
// The unit project resolves Svelte's client build, where onMount is refused outside a component.
vi.mock('svelte', async (importOriginal) => ({ ...(await importOriginal<typeof import('svelte')>()), onMount: () => {} }))
vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }), applyAction: vi.fn(), deserialize: vi.fn() }))

const localeOf = new WeakMap<Request, Locale>()
defineCustomServerStrategy(GREMION_STRATEGY, { getLocale: (request) => (request ? localeOf.get(request) : undefined) })

async function ssr(locale: Locale, component: never, props: Record<string, unknown>): Promise<string> {
  const request = new Request('http://pilot.test/')
  localeOf.set(request, locale)
  const response = await paraglideMiddleware(request, () => new Response(render(component, { props: props as never }).body))
  return await response.text()
}

const AREAS: Array<[string, unknown, Record<string, unknown>]> = [
  ['dashboard head (member)', PageHead, { nextMeeting: null, firstName: 'Ada', isMember: true, financeEnabled: false, approvalsCount: 2, liveVotesCount: 1, myEventCount: 3, gremienPlural: 'Committees', newExpenseHref: null }],
  ['dashboard head (not a member, finance)', PageHead, { nextMeeting: null, firstName: 'Ada', isMember: false, financeEnabled: true, approvalsCount: 1, liveVotesCount: 2, myEventCount: 0, gremienPlural: 'Committees', newExpenseHref: '/finance/expenses' }],
  ['dashboard KPIs (member)', KpiRow, { isMember: true, financeEnabled: false, upcomingCount: 2, myEventCount: 1, liveVotesCount: 3, unreadCount: 4, approvalsCount: 0, budgetSummary: null, gremienPlural: 'Committees' }],
  ['dashboard KPIs (finance)', KpiRow, { isMember: false, financeEnabled: true, upcomingCount: 0, myEventCount: 0, liveVotesCount: 0, unreadCount: 0, approvalsCount: 2, budgetSummary: null, gremienPlural: 'Committees' }],
  ['dashboard active votes', ActiveVotesCard, { liveVotesCount: 2, href: '/votes' }],
  ['dashboard approvals (none)', MyApprovalsCard, { myApprovals: [], myApprovalsCount: 0, href: '/finance/approvals' }],
  ['dashboard unplaced guest', UnplacedGuestCard, { gremiumSingular: 'committee', councilAdmin: 'council admin' }],
  // The main surfaces, rendered with data made of English words only: a German word below came out of the page.
  ...(['provisioning', 'degraded', 'failed'] as const).map((state): [string, unknown, Record<string, unknown>] => [`convergence banner (${state})`, ConvergenceBanner, { instanceMeta: INSTANCE_STATE_META[state] }]),
  ['module off notice (member)', ModuleOffNotice, { moduleId: 'files', isItAdmin: false }],
  ['module off notice (admin, board)', ModuleOffNotice, { moduleId: 'board', isItAdmin: true }],
  ['module off notice (a module the notice does not name)', ModuleOffNotice, { moduleId: 'calendar', isItAdmin: true }],
  ['module off notice (admin, handover: operator-enabled)', ModuleOffNotice, { moduleId: 'handover', isItAdmin: true }],
  // (The danger zone's confirmation dialog sets a context the unit project's client build refuses in a server render, so it
  // is not rendered here: its sentence is one catalogue message, covered by catalogue.test.ts.)
  ['settings: retention', TabRetention, {}],
  // Kernel surfaces only: this test also runs with the feature modules deselected (vitest.deselection.config.ts), where a
  // module's component does not exist. A module's own pages are covered by the two ratchets and the catalogue guards.
  ['members page (admin)', MembersPage, { data: { isAdmin: true, members: [{ id: 'ada', name: 'Ada Lovelace', email: 'ada@example.org', enabled: true, roles: ['Member', 'Admin'], scopes: ['Manage members'], memberships: [], placed: true }] } }],
  // the member administration of the kernel roster (the pages with a dialog are not rendered here, see the note above)
  ['group member setting', GroupMemberSetting, { unitId: 'u1', current: 'cr_000000000001', ownRoles: [{ key: 'cr_000000000001', labelDe: 'Workshop', labelEn: 'Workshop', rights: [{ labelDe: 'Create events', labelEn: 'Create events' }] }], onSaved: () => {}, onStepUp: () => {} }],
  ['member term badge (in grace)', TermBadge, { plannedEndOn: '2999-01-01', startsOn: '2998-01-01', graceDays: 14, name: 'Chair' }],
  ['member vote', VotingToggle, { membershipId: 'm1', voting: false, unitName: 'Council', canManage: true, onChanged: () => {}, onStepUp: () => {} }],
  ['member basis fields', BasisFields, { id: 'b', value: { kind: '', ref: 'x', note: 'ada@example.org' }, counter: true }],
  ['member individual rights', GrantPanel, { truncated: true, onChanged: () => {}, onStepUp: () => {}, grants: [{ id: 'g1', key: 'idt.audit.read', labelDe: 'Protokoll lesen', labelEn: 'Read the change log', unitId: null, unitName: null, grantedBy: 'Ada Lovelace', grantedBySystem: false, validFrom: '2026-01-02T00:00:00Z', validUntil: '2027-01-02T00:00:00Z', canRevoke: true }] }],
  ['member admin roles', AdminLevelPanel, { handle: 'ada', admins: [], appoint: { council: true, units: [{ id: 'c1', name: 'Council' }] }, initial: { appoint: { level: 'customer' } }, onChanged: () => {}, onStepUp: () => {} }],
  ...(['draft', 'submitted', 'published'] as const).map((status): [string, unknown, Record<string, unknown>] => [
    `minutes list (${status})`,
    ProtocolsPage,
    { data: { isAdmin: true, protocols: [{ id: 'p1', committeeId: 'c1', committeeName: 'Council', title: 'Plenary', meetingDate: '2026-01-02', tops: 2, attended: 3, total: 4, status }] } }
  ]),
  ['minutes list (empty)', ProtocolsPage, { data: { isAdmin: false, protocols: [] } }]
]

describe('English requests render no German from the components (guard 3, render half)', () => {
  test.each(AREAS)('%s', async (_name, component, props) => {
    const en = await ssr('en', component as never, props)
    const german = fragmentsOf(en, 'en')
      .map((f) => f.text)
      .filter((text) => containsGermanOrStem(text))
    expect(german).toEqual([])
  })

  test('the probe sees German when a component renders it (a German request)', async () => {
    const de = await ssr('de', ActiveVotesCard as never, { liveVotesCount: 2, href: '/votes' })
    expect(fragmentsOf(de, 'de').some((f) => containsGermanOrStem(f.text))).toBe(true)
  })
})
