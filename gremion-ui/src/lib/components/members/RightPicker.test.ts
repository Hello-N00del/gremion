// The right picker of the role and office editor: it shows what the server offers (grouped by module), marks privileged and
// not-yet-active rights, never shows a right that is a fact of the roster, and every row is a 44 px target with a named box.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import RightPicker from './RightPicker.svelte'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))

const right = (key: string, over: Record<string, unknown> = {}) => ({ key, labelDe: `DE ${key}`, labelEn: `EN ${key}`, privileged: false, notYetActive: false, module: 'kernel', ...over })

const OFFERED = [
  right('idt.members.view'),
  right('idt.membership.manage', { privileged: true }),
  right('cal.event.create', { module: 'calendar', notYetActive: true }),
  // never part of a bundle: the server removes these, and the picker does not show one that slips through
  right('gov.vote.cast', { module: 'votes' }),
]

const mount = (selected: string[] = [], onchange = vi.fn()) => {
  render(RightPicker, { props: { rights: OFFERED as never, selected, onchange } })
  return onchange
}

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
})

describe('RightPicker', () => {
  it('offers the rights it is given, grouped by module, and no statute-bound right', () => {
    mount()
    expect(screen.getByRole('checkbox', { name: /DE idt\.members\.view/ })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Kalender' })).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: /gov\.vote\.cast/ })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Abstimmungen' })).toBeNull()
  })

  it('marks a privileged right with a pill that carries an icon and a text', () => {
    mount()
    const row = screen.getByRole('checkbox', { name: /DE idt\.membership\.manage/ }).closest('label')!
    const pill = row.querySelector('.pill')!
    expect(pill.textContent).toContain('Besonders geschützt')
    expect(pill.querySelector('svg')).not.toBeNull()
    const plain = screen.getByRole('checkbox', { name: /DE idt\.members\.view/ }).closest('label')!
    expect(plain.querySelector('.pill')).toBeNull()
  })

  it('says of a right of a module in shadow that it is not yet active', () => {
    mount()
    const row = screen.getByRole('checkbox', { name: /DE cal\.event\.create/ }).closest('label')!
    expect(row.textContent).toContain('Noch nicht aktiv')
    expect(row.querySelector('svg')).not.toBeNull()
  })

  it('every row is a 44 px touch target and its text is at least 16 px', () => {
    mount()
    for (const box of screen.getAllByRole('checkbox')) {
      const row = box.closest('label')!
      expect(row.className).toContain('min-h-[var(--touch-target-min)]')
      expect(row.className).toContain('text-base')
    }
  })

  it('adds and removes a key', async () => {
    const onchange = mount(['idt.members.view'])
    expect((screen.getByRole('checkbox', { name: /DE idt\.members\.view/ }) as HTMLInputElement).checked).toBe(true)
    await fireEvent.click(screen.getByRole('checkbox', { name: /DE idt\.membership\.manage/ }))
    expect(onchange).toHaveBeenLastCalledWith(['idt.members.view', 'idt.membership.manage'])
    await fireEvent.click(screen.getByRole('checkbox', { name: /DE idt\.members\.view/ }))
    expect(onchange).toHaveBeenLastCalledWith([])
  })

  it('shows the English labels to an English reader', () => {
    document.documentElement.lang = 'en'
    mount()
    expect(screen.getByRole('checkbox', { name: /EN idt\.members\.view/ })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Calendar' })).toBeTruthy()
  })
})
