// primitives/Menu: WAI-ARIA APG menu button pattern on Bits UI.
// TASK-082 brief section 6 item 5: arrows, Enter/Space, Escape, typeahead.
import { describe, test, expect, beforeEach, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { createRawSnippet } from 'svelte'

import Menu from './Menu.svelte'
import { installDomShims } from './__tests__/dom-shims'

installDomShims()

const make = () => {
  const calls: string[] = []
  const items = [
    { id: 'edit', label: 'Bearbeiten', onSelect: vi.fn(() => calls.push('edit')) },
    { id: 'copy', label: 'Duplizieren', onSelect: vi.fn(() => calls.push('copy')) },
    { id: 'cancel', label: 'Absagen', onSelect: vi.fn(() => calls.push('cancel')) },
  ]
  return { calls, items }
}

beforeEach(() => {
  document.body.style.pointerEvents = ''
})

const button = () => screen.getByRole('button', { name: 'Aktionen' })
const focusedItem = () => (document.activeElement?.getAttribute('role') === 'menuitem' ? document.activeElement : null)

describe('primitives/Menu', () => {
  test('the trigger is a collapsed menu button', () => {
    const { items } = make()
    render(Menu, { props: { triggerLabel: 'Aktionen', items } })
    expect(button()).toHaveAttribute('aria-haspopup', 'menu')
    expect(button()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  test('Enter opens the menu with focus on the first item; ArrowDown/ArrowUp move focus between items', async () => {
    const user = userEvent.setup()
    const { items } = make()
    render(Menu, { props: { triggerLabel: 'Aktionen', items } })
    button().focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    expect(button()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent?.trim())).toEqual(['Bearbeiten', 'Duplizieren', 'Absagen'])
    await waitFor(() => expect(focusedItem()?.textContent?.trim()).toBe('Bearbeiten'))
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(focusedItem()?.textContent?.trim()).toBe('Duplizieren'))
    await user.keyboard('{ArrowUp}')
    await waitFor(() => expect(focusedItem()?.textContent?.trim()).toBe('Bearbeiten'))
  })

  test('Enter on an item runs its onSelect, closes the menu and returns focus to the button', async () => {
    const user = userEvent.setup()
    const { items, calls } = make()
    render(Menu, { props: { triggerLabel: 'Aktionen', items } })
    button().focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(focusedItem()).not.toBeNull())
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(focusedItem()?.textContent?.trim()).toBe('Duplizieren'))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(calls).toEqual(['copy'])
    await waitFor(() => expect(document.activeElement).toBe(button()))
  })

  test('Space opens it too; Escape closes without selecting and returns focus to the button', async () => {
    const user = userEvent.setup()
    const { items, calls } = make()
    render(Menu, { props: { triggerLabel: 'Aktionen', items } })
    button().focus()
    await user.keyboard(' ')
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(calls).toEqual([])
    await waitFor(() => expect(document.activeElement).toBe(button()))
  })

  test('typeahead: typing a letter moves focus to the next item starting with it', async () => {
    const user = userEvent.setup()
    const { items } = make()
    render(Menu, { props: { triggerLabel: 'Aktionen', items } })
    button().focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(focusedItem()).not.toBeNull())
    await user.keyboard('a')
    await waitFor(() => expect(focusedItem()?.textContent?.trim()).toBe('Absagen'))
  })
})

/** A snippet that renders one element with a text, as an icon would render its drawing. */
const picture = (text: string) => createRawSnippet(() => ({ render: () => `<i data-picture>${text}</i>` }))

describe('primitives/Menu: an icon button and entries with an icon', () => {
  test('with a trigger snippet the button shows the snippet, and triggerLabel is its name and title', () => {
    const { items } = make()
    render(Menu, { props: { triggerLabel: 'Aktionen', items, trigger: picture('+') } })
    expect(button()).toHaveAttribute('title', 'Aktionen')
    expect(button()).toHaveAttribute('aria-label', 'Aktionen')
    expect(button()).toHaveAttribute('aria-haspopup', 'menu')
    expect(button().textContent?.trim()).toBe('+')
    // no arrow beside the picture
    expect(button().querySelector('svg')).toBeNull()
    expect([...button().classList]).toEqual(expect.arrayContaining(['gp-icon-button', 'gp-menu-icon-button']))
    expect(button()).not.toHaveClass('gp-field-control')
    expect(button()).not.toHaveClass('gp-field-button')
  })

  test('an entry with an icon is named by its label alone and puts the icon first', async () => {
    const user = userEvent.setup()
    const items = [{ id: 'poll', label: 'Umfrage', icon: picture('PICTURE'), onSelect: vi.fn() }]
    render(Menu, { props: { triggerLabel: 'Aktionen', items } })
    button().focus()
    await user.keyboard('{Enter}')
    const item = await screen.findByRole('menuitem', { name: 'Umfrage' })
    expect(item.firstElementChild).toHaveAttribute('aria-hidden', 'true')
    expect(item.firstElementChild?.querySelector('[data-picture]')).not.toBeNull()
    expect([...item.classList]).toEqual(expect.arrayContaining(['gp-popover-item', 'gp-popover-item-icon']))
  })

  // A lock on the page is released a moment after the menu has gone. A dialog opened by an entry would take
  // the locked page for its starting state and leave it locked when it closes.
  test.each([
    ['an icon button', picture('+'), ''],
    ['a text button, as before', undefined, 'hidden'],
  ])('the open menu of %s leaves the page as it should', async (_, trigger, overflow) => {
    const user = userEvent.setup()
    const { items } = make()
    render(Menu, { props: { triggerLabel: 'Aktionen', items, trigger } })
    button().focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(focusedItem()).not.toBeNull())
    await new Promise((r) => setTimeout(r, 60))
    expect(document.body.style.overflow).toBe(overflow)
    expect(document.body.style.pointerEvents).toBe(overflow ? 'none' : '')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await waitFor(() => expect(document.body.style.overflow).toBe(''))
  })

  test('without the two snippets the button and the entries keep their classes', async () => {
    const user = userEvent.setup()
    const { items } = make()
    render(Menu, { props: { triggerLabel: 'Aktionen', items } })
    expect([...button().classList]).toEqual(expect.arrayContaining(['gp-field-control', 'gp-field-button']))
    expect(button()).not.toHaveClass('gp-icon-button')
    expect(button()).not.toHaveAttribute('aria-label')
    expect(button()).not.toHaveAttribute('title')
    button().focus()
    await user.keyboard('{Enter}')
    const item = await screen.findByRole('menuitem', { name: 'Bearbeiten' })
    expect(item).toHaveClass('gp-popover-item')
    expect(item).not.toHaveClass('gp-popover-item-icon')
    expect(item.querySelector('[aria-hidden]')).toBeNull()
  })
})
