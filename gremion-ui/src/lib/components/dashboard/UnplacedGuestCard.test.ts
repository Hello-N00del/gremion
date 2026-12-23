// The card of a person who is not in any committee yet: it names whom to ask once the roster is in the kernel, says so
// plainly when there is no name to show, and is unchanged before that.
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import UnplacedGuestCard from './UnplacedGuestCard.svelte'
import { m } from '$lib/i18n/paraglide/messages.js'

const base = { gremiumSingular: 'Gremium', councilAdmin: 'Ratsverwaltung' }
const card = (councilAdmins?: string[] | 'unread' | null) =>
  render(UnplacedGuestCard, { props: { ...base, ...(councilAdmins === undefined ? {} : { councilAdmins }) } }).container

afterEach(() => cleanup())

describe('unplaced guest card', () => {
  it('names the council admins', () => {
    const c = card(['Ada Lovelace', 'Grace Hopper'])
    expect(c.textContent).toContain(m['invite.unplaced.contacts']({ names: 'Ada Lovelace, Grace Hopper' }))
    expect(c.textContent).not.toContain(m['invite.unplaced.noContact']({ councilAdmin: 'Ratsverwaltung' }))
  })

  it('says so plainly when none is found', () => {
    const c = card([])
    expect(c.textContent).toContain(m['invite.unplaced.noContact']({ councilAdmin: 'Ratsverwaltung' }))
  })

  it('says that the names could not be read', () => {
    const c = card('unread')
    expect(c.querySelector('[data-testid="unplaced-contacts"]')?.textContent?.trim()).toBe(m['dashboard.unplacedNamesUnread']({ councilAdmin: 'Ratsverwaltung' }))
  })

  it.each([['not given', undefined], ['null', null]] as const)('is the card as before when the names are %s', (_name, value) => {
    const c = card(value)
    expect(c.querySelector('[data-testid="unplaced-contacts"]')).toBeNull()
    expect(c.textContent).toContain(m['dashboard.invitedNotYetAssigned']())
  })
})
