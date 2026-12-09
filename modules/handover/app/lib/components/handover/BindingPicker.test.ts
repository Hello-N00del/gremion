import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import BindingPicker from './BindingPicker.svelte'
import source from './BindingPicker.svelte?raw'
import { phoneRuleViolations } from './phone-rules'
import type { BindingSelection } from '$lib/handover/track-card'

const text = de as Record<string, string>
const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const U2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const R1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const R2 = 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2'
const R3 = 'd3d3d3d3-d3d3-4d3d-8d3d-d3d3d3d3d3d3'

const units = [
  { id: U1, name: 'StuRa' },
  { id: U2, name: 'Fachschaftsrat Informatik' },
]
const roles = [
  { id: R1, name: 'Finanzreferentin', orgUnitId: U1 },
  { id: R2, name: 'Vorsitzende', orgUnitId: U1 },
  { id: R3, name: 'Kassenwart', orgUnitId: U2 },
]

afterEach(cleanup)

const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as BindingSelection[]

describe('BindingPicker', () => {
  it('lists every body with its offices as labelled checkboxes, the current selection checked', () => {
    render(BindingPicker, { units, roles, selected: [{ kind: 'role', roleId: R2 }, { kind: 'org_unit', orgUnitId: U2 }], onchange: vi.fn() })
    expect(screen.getAllByRole('checkbox')).toHaveLength(5)
    expect(box('Vorsitzende').checked).toBe(true)
    expect(box('Finanzreferentin').checked).toBe(false)
    expect(box(text['handover.admin.bindingUnit']!.replace('{name}', 'Fachschaftsrat Informatik')).checked).toBe(true)
  })

  it('choosing two offices reports both kernel ids, in the order of the list, and no name', async () => {
    const onchange = vi.fn()
    render(BindingPicker, { units, roles, selected: [], onchange })
    await fireEvent.click(box('Kassenwart'))
    await fireEvent.click(box('Finanzreferentin'))
    expect(last(onchange)).toEqual([
      { kind: 'role', roleId: R1 },
      { kind: 'role', roleId: R3 },
    ])
    const sent = JSON.stringify(onchange.mock.calls)
    expect(sent).not.toMatch(/Finanzreferentin|Kassenwart|StuRa/)
  })

  it('a whole body is a binding of its own, and unchecking removes only that one', async () => {
    const onchange = vi.fn()
    render(BindingPicker, { units, roles, selected: [{ kind: 'role', roleId: R1 }], onchange })
    await fireEvent.click(box(text['handover.admin.bindingUnit']!.replace('{name}', 'StuRa')))
    expect(last(onchange)).toEqual([
      { kind: 'org_unit', orgUnitId: U1 },
      { kind: 'role', roleId: R1 },
    ])
    await fireEvent.click(box('Finanzreferentin'))
    expect(last(onchange)).toEqual([{ kind: 'org_unit', orgUnitId: U1 }])
  })

  it('a binding to an office that is gone from the kernel is not offered and is not sent again', async () => {
    const onchange = vi.fn()
    render(BindingPicker, { units, roles, selected: [{ kind: 'role', roleId: 'f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0' }, { kind: 'role', roleId: R1 }], onchange })
    await fireEvent.click(box('Vorsitzende'))
    expect(last(onchange)).toEqual([
      { kind: 'role', roleId: R1 },
      { kind: 'role', roleId: R2 },
    ])
  })

  it('with no bodies at all it says so', () => {
    render(BindingPicker, { units: [], roles: [], selected: [], onchange: vi.fn() })
    expect(screen.getByText(text['handover.admin.bindingsNone']!)).toBeTruthy()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  })

  it('while disabled nothing can be changed', () => {
    render(BindingPicker, { units, roles, selected: [], onchange: vi.fn(), disabled: true })
    for (const b of screen.getAllByRole('checkbox')) expect((b as HTMLInputElement).disabled).toBe(true)
  })

  it('phones: every checkbox sits in a 44 px touch target', () => {
    const { container } = render(BindingPicker, { units, roles, selected: [], onchange: vi.fn() })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
