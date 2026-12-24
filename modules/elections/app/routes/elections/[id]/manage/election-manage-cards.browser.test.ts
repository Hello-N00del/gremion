import '../../../../app.css'
// The voter list of a draft election on a phone (real Chromium): at 320 and 375 px one card per voter with both
// columns under their names and nothing wider than the screen; at 640 px the ordinary table.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage } from 'vitest/browser'
import { cardProblems, tableProblems, unspokenPairs } from '$lib/test/table-cards'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

import Page from './+page.svelte'

const election = {
  uuid: 'e1', name: 'Wahl zum Studierendenparlament', votingStartsAt: '2026-10-01T08:00:00Z', votingEndsAt: '2026-10-08T16:00:00Z',
}
const voters = [
  { uuid: 'v1', name: 'Maximiliane Beispielhausen-Musterfrau', voter_login_id: 'm.beispielhausen-musterfrau.verwaltungsinformatik2026' },
  { uuid: 'v2', name: 'Kim Beispiel', voter_login_id: null },
]

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => cleanup())

async function open(width: number): Promise<HTMLTableElement> {
  await vpage.viewport(width, 800)
  render(Page, { props: { data: { election, voters } as never } })
  await tick()
  const table = document.querySelector('table')
  if (!table) throw new Error('the page rendered no table')
  return table
}

describe('the voter list of a draft election', () => {
  test.each([320, 375])('%i px: one card per voter, both columns under their names', async (width) => {
    expect(cardProblems(await open(width), width)).toEqual([])
  })

  test('640 px: the ordinary table', async () => {
    expect(tableProblems(await open(640))).toEqual([])
  })

  test('375 px: a screen reader is given each name with its value', async () => {
    expect(await unspokenPairs(await open(375))).toEqual([])
  })
})
