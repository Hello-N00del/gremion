/**
 * The tables of the kernel pages on a phone (issue 221), in real Chromium: at 320 and 375 px one card per row
 * with every column under its name and nothing wider than the screen; at 640 px and on paper the ordinary table.
 * The election pages have their own suites beside them in the elections module.
 */
import '../../../app.css'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'
import { cardProblems, tableProblems, unspokenPairs } from '$lib/test/table-cards'

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/members'), data: {} } }))

import Committee from '../../../routes/members/committees/[id]/+page.svelte'
import Resolutions from '../../../routes/members/committees/[id]/beschluesse/+page.svelte'
import AccessLog from '../../../routes/settings/zugriffsprotokoll/+page.svelte'
import Backups from '../../../routes/settings/tabs/TabBackups.svelte'

const NAME = 'Maximiliane Beispielhausen-Musterfrau'
// no place to break: it has to wrap anywhere, or the card is wider than the screen
const UNBROKEN = 'Rahmenvereinbarungsaenderungsantragsbegruendungsschreiben2026'

const committee = (kernel: boolean) => ({
  committee: { id: 'c1', name: 'Vorstand', description: null },
  members: [
    { id: 'm1', user_keycloak_id: 'u1', membership_type: 'elected', voting: true, displayName: NAME },
    { id: 'm2', user_keycloak_id: 'u2', membership_type: 'unelected', voting: false, displayName: UNBROKEN },
  ],
  roles: [
    { id: 'r1', name: 'Vorsitz', is_elected: false, grace_period_days: 14, currentAssignment: null },
    { id: 'r2', name: 'Stellvertretende Vorsitzende', is_elected: false, grace_period_days: 14, currentAssignment: { id: 't2', user_keycloak_id: 'u1', end_date: '2030-01-01', status: 'active', displayName: NAME } },
  ],
  history: [],
  resources: [],
  user: { id: 'a', roles: [] },
  isAdmin: true,
  ...(kernel ? { roster: 'kernel', rights: { editRoster: true, editRoles: true } } : {}),
})

const RESOLUTIONS = {
  committee: { name: 'Vorstand' },
  committeeId: 'c1',
  entries: [
    { global_nr: '2026/014', type: 'beschluss', text: `Der Vorstand beschließt die Anschaffung von zwei Beamern für die Fachschaftsräume. ${UNBROKEN}`, meeting_date: '2026-10-14', result: 'passed', untallied: false, protocol_id: 'p1' },
    { global_nr: null, type: 'poll', text: 'Stimmungsbild zum Sommerfest', meeting_date: null, result: 'rejected', untallied: true, protocol_id: null },
  ],
}

const ACCESS = {
  problem: null,
  paged: false,
  older: null,
  limit: 50,
  records: [
    { id: 'a1', at: '2026-10-14T09:12:00Z', actor: UNBROKEN, origin: 'panel', what: 'Konfiguration der Sicherung gelesen', why: 'Störung der nächtlichen Sicherung' },
  ],
}

const BACKUP_ANSWER = {
  success: true,
  data: [
    {
      run_id: 'run-1',
      timestamp: '2026-10-14T02:00:00Z',
      total_duration_s: 312,
      status: 'ok',
      steps: [
        { step: 'postgres', duration_s: 41, status: 'ok', size_bytes: 1_048_576 },
        { step: UNBROKEN, duration_s: 3, status: 'skipped' },
      ],
    },
  ],
  trigger: { available: true, state: 'available' },
  run: null,
  last_backup_at: null,
}

/* eslint-disable @typescript-eslint/no-explicit-any -- page data is a fixture */
const theTable = () => {
  const found = document.querySelector('table')
  if (!found) throw new Error('the page rendered no table')
  return found
}
const mount = (component: unknown, data: object) => async () => {
  render(component as any, { props: { data } as any })
  await tick()
  return theTable()
}

const PAGES: Array<[string, () => Promise<HTMLTableElement>]> = [
  ['committee, roster in the kernel', mount(Committee, committee(true))],
  ['committee, roster in the app', mount(Committee, committee(false))],
  ['resolution register', mount(Resolutions, RESOLUTIONS)],
  ['operator access log', mount(AccessLog, ACCESS)],
  [
    'backup steps',
    async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(BACKUP_ANSWER), { status: 200 })))
      render(Backups, { props: { backups: { retention_days: 30, last_backup_at: null, encryption_key_path: '' } } })
      await vi.waitFor(() => expect(document.querySelector('.rounded-lg.overflow-hidden > button')).not.toBeNull())
      await fireEvent.click(document.querySelector('.rounded-lg.overflow-hidden > button')!)
      await tick()
      return theTable()
    },
  ],
]

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  // the page is shared with the other browser suites: back to screen media
  await cdp().send('Emulation.setEmulatedMedia', { media: '' })
})

describe.each(PAGES)('%s', (_page, open) => {
  test.each([320, 375])('%i px: one card per row, every column under its name', async (width) => {
    await vpage.viewport(width, 800)
    const table = await open()
    expect(cardProblems(table, width)).toEqual([])
  })

  test('640 px: the ordinary table', async () => {
    await vpage.viewport(640, 800)
    expect(tableProblems(await open())).toEqual([])
  })

  test('on paper at 375 px: the ordinary table', async () => {
    await vpage.viewport(375, 800)
    const table = await open()
    await cdp().send('Emulation.setEmulatedMedia', { media: 'print' })
    expect(matchMedia('print').matches).toBe(true)
    expect(tableProblems(table)).toEqual([])
  })

  test('375 px: a screen reader is given each name with its value', async () => {
    await vpage.viewport(375, 800)
    const table = await open()
    expect(await unspokenPairs(table)).toEqual([])
  })
})
