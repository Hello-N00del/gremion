import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import AddSection from './AddSection.svelte'
import source from './AddSection.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

const text = de as Record<string, string>
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const GUIDED = ['contacts', 'recurring_obligations', 'open_threads', 'where_things_live', 'access_credentials', 'lessons_learned']

const ok = { ok: true, data: { id: 'x', title: 't', body: null } }
const mount = (existing: string[], createSection = vi.fn().mockResolvedValue(ok), oncreated = vi.fn()) => {
  render(AddSection, { trackId: TRACK, existing, client: { createSection } as never, oncreated })
  return { createSection, oncreated }
}
const select = () => screen.getByRole('combobox', { name: text['handover.track.addType']! }) as HTMLSelectElement
const add = () => screen.getByRole('button', { name: text['handover.track.addSection']! }) as HTMLButtonElement

afterEach(cleanup)

describe('AddSection', () => {
  it('offers the guided sections the playbook does not have yet, and a free one', () => {
    mount(['contacts', 'access_credentials'])
    const options = [...select().options].map((o) => o.value)
    expect(options).toEqual([...GUIDED.filter((t) => t !== 'contacts' && t !== 'access_credentials'), 'custom'])
  })

  it('with every guided section present only the free one is left', () => {
    mount(GUIDED)
    expect([...select().options].map((o) => o.value)).toEqual(['custom'])
  })

  it('adds a guided section under its catalogue name, without asking for a title, and tells the page', async () => {
    const { createSection, oncreated } = mount([])
    await fireEvent.change(select(), { target: { value: 'access_credentials' } })
    expect(screen.queryByRole('textbox')).toBeNull()
    await fireEvent.click(add())
    await waitFor(() => expect(oncreated).toHaveBeenCalledTimes(1))
    expect(createSection).toHaveBeenCalledWith(TRACK, { sourceKind: 'guided', sectionType: 'access_credentials', title: text['handover.section.access_credentials']! })
  })

  it('a free section needs a title: no button until one is typed, then it is added as the free type', async () => {
    const { createSection, oncreated } = mount([])
    await fireEvent.change(select(), { target: { value: 'custom' } })
    expect(add().disabled).toBe(true)
    await fireEvent.input(screen.getByRole('textbox', { name: text['handover.track.addTitle']! }), { target: { value: '  Schlüsselübergabe  ' } })
    expect(add().disabled).toBe(false)
    await fireEvent.click(add())
    await waitFor(() => expect(oncreated).toHaveBeenCalled())
    expect(createSection).toHaveBeenCalledWith(TRACK, { sourceKind: 'free', sectionType: 'custom', title: 'Schlüsselübergabe' })
  })

  it('a refusal shows its own message and changes nothing on the page; a double click adds once', async () => {
    let finish: (v: unknown) => void = () => {}
    const createSection = vi.fn(() => new Promise((resolve) => (finish = resolve)))
    const { oncreated } = mount([], createSection as never)
    await fireEvent.click(add())
    await fireEvent.click(add())
    expect(createSection).toHaveBeenCalledTimes(1)
    expect(add().disabled).toBe(true)
    finish({ ok: false, status: 422, code: 'section_limit' })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(text['handover.error.section_limit']!.replace('{max}', '30'))
    expect(oncreated).not.toHaveBeenCalled()
    expect(add().disabled).toBe(false)
  })

  it('an outage is a message too', async () => {
    mount([], vi.fn().mockResolvedValue({ ok: false, status: 0, code: 'handover_unavailable' }))
    await fireEvent.click(add())
    expect((await screen.findByRole('alert')).textContent).toContain(text['handover.error.handover_unavailable']!)
  })

  it('phones: the field is 16 px, the button a 44 px touch target', async () => {
    mount([])
    await fireEvent.change(select(), { target: { value: 'custom' } })
    expect(phoneRuleViolations(document.body, source)).toEqual([])
  })
})
