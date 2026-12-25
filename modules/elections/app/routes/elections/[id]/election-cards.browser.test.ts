import '../../../app.css'
// The voter list of an election on a phone (real Chromium): at 320 and 375 px one card per voter with every
// column under its name and nothing wider than the screen; at 640 px the ordinary table.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage } from 'vitest/browser'
import { cardProblems, tableProblems, unspokenPairs } from '$lib/test/table-cards'

vi.mock('$env/dynamic/public', () => ({ env: {} }))

import Page from './+page.svelte'

const election = {
  uuid: 'e1', name: 'Wahl zum Studierendenparlament', shortName: 'stupa', description: '', lifecycle: 'closed',
  votingStartsAt: '2026-10-01T08:00:00Z', votingEndsAt: '2026-10-08T16:00:00Z', frozenAt: '2026-09-30T12:00:00Z',
  numCastVotes: 1, calendarLinked: false,
}
const voters = [
  { uuid: 'v1', name: 'Maximiliane Beispielhausen-Musterfrau', voter_login_id: 'm.beispielhausen-musterfrau.verwaltungsinformatik2026', cast_at: '2026-10-02T09:00:00Z' },
  { uuid: 'v2', name: 'Kim Beispiel', voter_login_id: null, cast_at: null },
]

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => cleanup())

async function open(width: number): Promise<HTMLTableElement> {
  await vpage.viewport(width, 800)
  render(Page, { props: { data: { election, voters, isAdmin: true, result: null, questions: [], publicKey: null } as never } })
  await tick()
  const table = document.querySelector('table')
  if (!table) throw new Error('the page rendered no table')
  return table
}

describe('the voter list of an election', () => {
  test.each([320, 375])('%i px: one card per voter, every column under its name', async (width) => {
    expect(cardProblems(await open(width), width)).toEqual([])
  })

  test('640 px: the ordinary table', async () => {
    expect(tableProblems(await open(640))).toEqual([])
  })

  test('375 px: a screen reader is given each name with its value', async () => {
    expect(await unspokenPairs(await open(375))).toEqual([])
  })
})
