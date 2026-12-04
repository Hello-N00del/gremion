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
import { paraglideMiddleware } from './paraglide/server.js'
import { defineCustomServerStrategy } from './paraglide/runtime.js'
import { GREMION_STRATEGY, type Locale } from './locale'
import { fragmentsOf } from './lang-marks.testkit'
import { containsGerman } from './german-words.testkit'

vi.mock('$app/environment', () => ({ browser: false, building: false, dev: true, version: 'test' }))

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
  ['dashboard unplaced guest', UnplacedGuestCard, { gremiumSingular: 'committee', councilAdmin: 'council admin' }]
]

describe('English requests render no German from the components (guard 3, render half)', () => {
  test.each(AREAS)('%s', async (_name, component, props) => {
    const en = await ssr('en', component as never, props)
    const german = fragmentsOf(en, 'en')
      .map((f) => f.text)
      .filter((text) => containsGerman(text))
    expect(german).toEqual([])
  })

  test('the probe sees German when a component renders it (a German request)', async () => {
    const de = await ssr('de', ActiveVotesCard as never, { liveVotesCount: 2, href: '/votes' })
    expect(fragmentsOf(de, 'de').some((f) => containsGerman(f.text))).toBe(true)
  })
})
