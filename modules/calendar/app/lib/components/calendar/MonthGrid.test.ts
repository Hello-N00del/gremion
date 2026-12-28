// Month view: the day buttons are named by the full date, not only by the day number, so a screen
// reader user hears which day a button opens.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/svelte'
import { calendarDate, calendarEvents } from '$lib/stores/calendar'
import MonthGrid from './MonthGrid.svelte'

beforeEach(() => {
  calendarDate.set(new Date(2026, 11, 15))
  calendarEvents.set([])
})
afterEach(() => cleanup())

describe('MonthGrid day buttons', () => {
  it('are named with weekday, day, month and year', () => {
    render(MonthGrid, { props: { readonly: false } })
    expect(screen.getByRole('button', { name: 'Dienstag, 15. Dezember 2026' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Dienstag, 1. Dezember 2026' })).toBeTruthy()
  })

  it('also name the days of the neighbouring months shown in the grid', () => {
    render(MonthGrid, { props: { readonly: false } })
    expect(screen.getByRole('button', { name: 'Montag, 30. November 2026' })).toBeTruthy()
  })

  it('keep the day number as the visible text', () => {
    render(MonthGrid, { props: { readonly: false } })
    const btn = screen.getByRole('button', { name: 'Dienstag, 15. Dezember 2026' })
    expect(btn.textContent?.trim()).toBe('15')
  })
})

describe('MonthGrid weekday heads', () => {
  afterEach(() => document.documentElement.removeAttribute('lang'))

  it.each([
    ['de', ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']],
    ['en', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']],
  ])('are short names in the language %s, Monday first', (locale, names) => {
    document.documentElement.lang = locale
    const { container } = render(MonthGrid, { props: { readonly: false } })
    expect([...container.querySelectorAll('.cal-hd')].map((el) => el.textContent?.trim())).toEqual(names)
  })
})
