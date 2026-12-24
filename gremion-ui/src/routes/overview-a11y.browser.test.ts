/**
 * The overview in the shell, checked by axe in light and dark (issue 192): the sidebar headings reach the text
 * contrast and the link inside the sentence of the votes card is told apart by more than its colour.
 * Other contrast findings of the page are not this suite's subject; they are printed, not asserted.
 */
import '../app.css'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'
import axe from 'axe-core'
import ShellFixture from '$lib/components/layout/fixtures/ShellFixture.svelte'
import { FIXTURE_NAV, nextFrame } from '$lib/components/layout/fixtures/shell-harness'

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

// no vote is running, so the votes card shows its sentence with the link in it
const DATA = {
  session: { user: { id: 'u1', name: 'Kim Beispiel', groups: ['member'] } },
  counts: { approvals: 0, liveVotes: 0, unread: 0 },
  upcomingEvents: [],
  upcomingCount: 0,
  myEventCount: 0,
  nextMeeting: null,
  budgetSummary: null,
  myApprovals: [],
  myApprovalsCount: 0,
}

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  document.documentElement.className = ''
})

describe.each(['light', 'dark'])('the overview, %s', (theme) => {
  test('axe: the sidebar headings and the link in the sentence', async () => {
    document.documentElement.lang = 'de'
    document.documentElement.classList.toggle('dark', theme === 'dark')
    h.data = { brand: { domain: 'example.org' } }
    await vpage.viewport(1280, 900)
    render(ShellFixture, { props: { nav: FIXTURE_NAV } })
    const host = document.createElement('div')
    document.getElementById('main-content')!.append(host)
    render(Overview, { target: host, props: { data: DATA as never } })
    await nextFrame()

    const headings = Array.from(document.querySelectorAll('.nav-col .sb-section'))
    const link = document.querySelector('.head-link')
    expect(headings.length).toBeGreaterThan(0)
    expect(link, 'the votes card shows its link').not.toBeNull()

    const result = await axe.run(document.body, { runOnly: { type: 'rule', values: ['color-contrast', 'link-in-text-block'] } })
    const found = (outcome: axe.Result[]) =>
      outcome.flatMap((r) => r.nodes.map((n) => ({ rule: r.id, el: document.querySelector(String(n.target.at(-1))), why: n.any[0]?.message ?? '' })))
    const subject = (el: Element | null) => el === link || (!!el && headings.includes(el))
    const problems = [...found(result.violations), ...found(result.incomplete)]
    expect(problems.filter((p) => subject(p.el)).map((p) => `${p.rule} ${p.el?.className}: ${p.why}`)).toEqual([])
    // control: axe did look at both
    const passed = found(result.passes)
    expect(passed.some((p) => p.rule === 'color-contrast' && headings.includes(p.el!))).toBe(true)
    expect(passed.some((p) => p.rule === 'link-in-text-block' && p.el === link)).toBe(true)
    const rest = problems.filter((p) => !subject(p.el)).map((p) => `${p.rule} ${p.el?.className}`)
    if (rest.length > 0) console.info(`${theme}, other findings:`, [...new Set(rest)])
  })
})
