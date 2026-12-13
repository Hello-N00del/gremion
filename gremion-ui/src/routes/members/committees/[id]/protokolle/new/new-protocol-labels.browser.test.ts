/**
 * The "new protocol" form in real Chromium: every field is named by its label in the browser's own
 * accessibility tree (the title field included), which jsdom cannot check.
 */
import '$lib/../app.css'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'

vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/members/committees/c1/protokolle/new'), data: { brand: null } },
}))

import Page from './+page.svelte'

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('the new protocol form in a real browser', () => {
  test('every field is named by its label', async () => {
    render(Page, {
      data: { committee: { id: 'c1', name: 'Fachschaftsrat' }, committeeId: 'c1', members: [] } as never,
      form: null,
    })
    await expect.element(vpage.getByRole('textbox', { name: 'Titel', exact: true })).toBeVisible()
    await expect.element(vpage.getByRole('textbox', { name: 'Ort (optional)', exact: true })).toBeVisible()
    await expect.element(vpage.getByLabelText('Sitzungsdatum', { exact: true })).toBeVisible()
  })
})
