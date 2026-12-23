import '../../app.css'
// The list of elections on a phone (375 px, real Chromium): the controls are 44 px targets and nothing scrolls sideways.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage } from 'vitest/browser'

vi.mock('$env/dynamic/public', () => ({ env: {} }))

import Page from './+page.svelte'

beforeEach(async () => {
  document.documentElement.lang = 'de'
  await vpage.viewport(375, 812)
})
afterEach(() => cleanup())

const LONG = 'Wahl zum Studierendenparlament und zu den Fachschaftsräten im Sommersemester'

describe('the list of elections at 375 px', () => {
  test('the button for a new one, the tabs and the actions of an election', async () => {
    const election = { uuid: 'e1', name: LONG, description: LONG, votingStartsAt: null, votingEndsAt: null, numCastVotes: 0, lifecycle: 'open', committeeId: 'c1', calendarLinked: true }
    const view = render(Page, { props: { data: { elections: [election], isAdmin: true, canCreate: true, loadFailed: false, retainedRecords: [] } as never } })
    await tick()
    const controls = Array.from(view.container.querySelectorAll<HTMLElement>('button, .election-actions a, .page-head a.btn')).filter((el) => el.getClientRects().length > 0)
    expect(controls.length).toBeGreaterThan(2)
    expect(controls.filter((el) => Math.round(el.getBoundingClientRect().height) < 44).map((el) => `${el.textContent?.trim()}: ${Math.round(el.getBoundingClientRect().height)}`)).toEqual([])
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375)
  })
})
