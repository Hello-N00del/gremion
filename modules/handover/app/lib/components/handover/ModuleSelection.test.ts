import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import ModuleSelection from './ModuleSelection.svelte'
import source from './ModuleSelection.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

const text = de as Record<string, string>
const MODULES = ['board', 'minutes', 'calendar', 'files']

afterEach(cleanup)

const box = (id: string) => screen.getByRole('checkbox', { name: text[`handover.track.module.${id}`]! }) as HTMLInputElement

describe('ModuleSelection', () => {
  it('offers each contributing module by its name, the chosen ones checked', () => {
    render(ModuleSelection, { modules: MODULES, selected: ['minutes'], onchange: vi.fn() })
    expect(screen.getAllByRole('checkbox')).toHaveLength(4)
    expect(box('minutes').checked).toBe(true)
    expect(box('board').checked).toBe(false)
  })

  it('choosing and unchoosing reports the selection in the order of the modules', async () => {
    const onchange = vi.fn()
    render(ModuleSelection, { modules: MODULES, selected: [], onchange })
    await fireEvent.click(box('files'))
    await fireEvent.click(box('board'))
    expect(onchange).toHaveBeenLastCalledWith(['board', 'files'])
    await fireEvent.click(box('files'))
    expect(onchange).toHaveBeenLastCalledWith(['board'])
  })

  it('a module of the track that this build does not offer is kept in the selection, not dropped silently', async () => {
    const onchange = vi.fn()
    render(ModuleSelection, { modules: MODULES, selected: ['vault'], onchange })
    await fireEvent.click(box('board'))
    expect(onchange).toHaveBeenLastCalledWith(['board', 'vault'])
  })

  it('says what the selection means', () => {
    render(ModuleSelection, { modules: MODULES, selected: [], onchange: vi.fn() })
    expect(screen.getByText(text['handover.admin.modulesHelp']!)).toBeTruthy()
  })

  it('while disabled nothing can be changed', () => {
    render(ModuleSelection, { modules: MODULES, selected: [], onchange: vi.fn(), disabled: true })
    for (const b of screen.getAllByRole('checkbox')) expect((b as HTMLInputElement).disabled).toBe(true)
  })

  it('phones: every checkbox sits in a 44 px touch target', () => {
    const { container } = render(ModuleSelection, { modules: MODULES, selected: [], onchange: vi.fn() })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
