// The unit page names the unit by its kind. The catalogue's shipped word (Gremium, Referat, Gruppe) is shown
// in the person's language; a word the customer chose stays as written.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'

vi.mock('$app/navigation', () => ({ invalidateAll: async () => {}, goto: async () => {} }))

import Page from './+page.svelte'

function mount(locale: string, kind: string, kindCatalogLabel: string) {
  document.documentElement.lang = locale
  const data = {
    committee: { id: 'ou-1', name: 'Vorstand', description: null, kind, kind_label: null },
    kindCatalogLabel,
    members: [], roles: [], history: [], resources: [],
    user: { id: 'admin', roles: [] }, isAdmin: true,
  }
  render(Page, { props: { data: data as never } })
}

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
})

describe('unit page: the word for the kind', () => {
  it.each([
    ['en', 'council', 'Gremium', 'Delete Committee'],
    ['en', 'committee', 'Referat', 'Delete Department'],
    ['en', 'group', 'Gruppe', 'Delete Group'],
    ['en', 'committee', 'Kommission', 'Delete Kommission'],
    ['de', 'committee', 'Referat', 'Referat löschen'],
    ['de', 'committee', 'Kommission', 'Kommission löschen'],
  ])('%s, %s "%s": the delete button reads "%s"', (locale, kind, label, button) => {
    mount(locale, kind, label)
    expect(screen.getByRole('button', { name: button })).toBeTruthy()
  })
})
