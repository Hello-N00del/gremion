// The list of elections: the button for a new one follows the right to create in some committee, and a read that failed is said, not shown as
// "no elections".
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/svelte'
import { m } from '$lib/i18n/paraglide/messages.js'
import Page from './+page.svelte'

vi.mock('$env/dynamic/public', () => ({ env: {} }))

const mount = (over: Record<string, unknown> = {}) =>
  render(Page, { props: { data: { elections: [], isAdmin: false, canCreate: false, loadFailed: false, retainedRecords: [], ...over } } as never })
const create = () => screen.queryByRole('link', { name: m['elections.createNewElection']() })

describe('the list of elections', () => {
  it('offers a new election to a person who may create one', () => {
    mount({ canCreate: true })
    expect(create()?.getAttribute('href')).toBe('/elections/new')
  })

  it('offers none to anyone else', () => {
    mount({ isAdmin: true })
    expect(create()).toBeNull()
  })

  it('says that the elections could not be loaded, and not that there are none', () => {
    mount({ loadFailed: true })
    expect(screen.getByRole('alert').textContent).toContain(m['elections.loadFailed']())
    expect(document.body.textContent).not.toContain(m['elections.thereCurrentlyNoOpen']())
  })
})
