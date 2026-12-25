/**
 * A printed committee page (issue 223), real Chromium with print media: on an upright and a landscape A4 sheet the
 * roster, the offices and the history are printed inside the sheet, and no link or button of the page is.
 */
import '../../../../app.css'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

import Page from './+page.svelte'

const UNIT = '00000000-0000-7000-8000-000000000001'
const NAMES = ['Maximiliane Beispielhausen-Musterfrau-Hochschulgruppenvertreterin', 'Kim Beispiel']
const member = (i: number) => ({
  id: `m-${i}`, org_unit_id: UNIT, user_keycloak_id: `u-${i}`, membership_type: 'elected', term_start: '2026-04-01', term_end: '2027-03-31',
  voting: true, joined_at: '2026-01-01T00:00:00.000Z', displayName: NAMES[i],
})
const office = (id: string, name: string, holder: number | null) => ({
  id, org_unit_id: UNIT, name, election_method: 'manual', is_elected: true, grace_period_days: 14,
  currentAssignment: holder === null ? null : { id: `a-${id}`, role_id: id, user_keycloak_id: `u-${holder}`, start_date: '2026-04-01', end_date: '2027-03-31', status: 'active', displayName: NAMES[holder] },
})
const data = {
  committee: { id: UNIT, name: 'Referat für Hochschulpolitik und studentische Selbstverwaltung', description: 'Vertritt die Studierenden in den Gremien der Hochschule und berichtet dem Vorstand in jeder Sitzung.' },
  members: [member(0), member(1)],
  roles: [office('r-1', 'Vorsitz', 0), office('r-2', 'Stellvertretende Finanzverantwortung', null)],
  history: [{ id: 'h-1', created_at: '2026-03-31T10:00:00.000Z', user_keycloak_id: 'u-vorher', ended_reason: 'expired' }],
  resources: [{ subsystem: 'chat', status: 'ok', last_error: null }],
  user: { id: 'admin', roles: [] },
  isAdmin: true,
}

const $$ = <T extends Element = HTMLElement>(sel: string) => Array.from(document.querySelectorAll<T>(sel))
const shown = (el: Element) => el.checkVisibility({ checkVisibilityCSS: true }) && el.getClientRects().length > 0
const name = (el: Element) => `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}"`

async function media(type: 'print' | '') {
  await cdp().send('Emulation.setEmulatedMedia', { media: type })
}

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(async () => {
  cleanup()
  // The page is shared with the other browser suites: back to screen media.
  await media('')
})

describe.each([
  ['upright', 703],
  ['landscape', 1032],
])('the committee page on an A4 sheet, %s (%i px)', (_, width) => {
  test.each([
    ['the app roster', {}],
    ['the kernel roster', { roster: 'kernel', rights: { editRoster: true, editRoles: true } }],
  ])('%s: names, offices and history inside the sheet, no link or button', async (__, over) => {
    await vpage.viewport(width, 900)
    render(Page, { props: { data: { ...data, ...over } as never } })
    await tick()
    await media('print')
    expect(matchMedia('print').matches).toBe(true)
    for (const text of [...NAMES, 'Vorsitz', 'Stellvertretende Finanzverantwortung', 'u-vorher']) {
      expect.soft(document.body.innerText, text).toContain(text)
    }
    expect(
      $$('body *')
        .filter((el) => shown(el) && !el.closest('svg, .sr-only') && el.getBoundingClientRect().right > width + 0.5)
        .map((el) => `${name(el)} right=${el.getBoundingClientRect().right.toFixed(0)}`),
    ).toEqual([])
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
    expect($$('a, button').filter(shown).map(name)).toEqual([])
  })
})
