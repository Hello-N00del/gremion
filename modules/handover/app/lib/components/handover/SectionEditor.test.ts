import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import SectionEditor from './SectionEditor.svelte'
import source from './SectionEditor.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

const text = de as Record<string, string>

const section = (over: Record<string, unknown> = {}) => ({
  id: '0192f0c4-0000-7000-8000-0000000000b1',
  sectionType: 'contacts',
  sourceKind: 'guided' as const,
  title: 'Ansprechpersonen',
  body: 'Frau Muster',
  ...over,
})
const ok = { ok: true as const, data: {} }

afterEach(cleanup)

const textarea = () => screen.getByRole('textbox') as HTMLTextAreaElement

describe('SectionEditor', () => {
  it('shows the access help (never enter passwords) for the access section and for no other', () => {
    render(SectionEditor, { section: section({ sectionType: 'access_credentials' }), onsave: vi.fn(), onclose: vi.fn() })
    expect(screen.getByText(text['handover.track.access.help']!)).toBeTruthy()
    expect(text['handover.track.access.help']).toMatch(/Passw/)
    cleanup()
    render(SectionEditor, { section: section(), onsave: vi.fn(), onclose: vi.fn() })
    expect(screen.queryByText(text['handover.track.access.help']!)).toBeNull()
  })

  it('the help is the description of the text field, so a screen reader reads it with the field', () => {
    render(SectionEditor, { section: section({ sectionType: 'access_credentials' }), onsave: vi.fn(), onclose: vi.fn() })
    const help = screen.getByText(text['handover.track.access.help']!)
    expect(textarea().getAttribute('aria-describedby')).toContain(help.id)
  })

  it('a refusal as secret is shown as its message, the typed text stays and the person can save again', async () => {
    const onsave = vi.fn().mockResolvedValueOnce({ ok: false, status: 422, code: 'looks_like_secret', reason: 'password_label' })
    const onclose = vi.fn()
    render(SectionEditor, { section: section({ sectionType: 'access_credentials', body: null }), onsave, onclose })
    await fireEvent.input(textarea(), { target: { value: 'Tresor im Büro, Zugang hat Alice' } })
    await fireEvent.click(screen.getByRole('button', { name: text['handover.common.save']! }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(text['handover.error.looks_like_secret']!)
    expect(textarea().value).toBe('Tresor im Büro, Zugang hat Alice')
    expect(onclose).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: text['handover.common.save']! }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('saves what was typed and closes; an emptied text is sent as no text', async () => {
    const onsave = vi.fn().mockResolvedValue(ok)
    const onclose = vi.fn()
    render(SectionEditor, { section: section(), onsave, onclose })
    await fireEvent.input(textarea(), { target: { value: 'Frau Muster, Herr Beispiel' } })
    await fireEvent.click(screen.getByRole('button', { name: text['handover.common.save']! }))
    await waitFor(() => expect(onclose).toHaveBeenCalledTimes(1))
    expect(onsave).toHaveBeenCalledWith({ body: 'Frau Muster, Herr Beispiel' })
    cleanup()

    const again = vi.fn().mockResolvedValue(ok)
    render(SectionEditor, { section: section(), onsave: again, onclose: vi.fn() })
    await fireEvent.input(textarea(), { target: { value: '   ' } })
    await fireEvent.click(screen.getByRole('button', { name: text['handover.common.save']! }))
    await waitFor(() => expect(again).toHaveBeenCalledWith({ body: null }))
  })

  it('while a save runs the button is disabled and a second click saves nothing twice', async () => {
    let finish: (v: unknown) => void = () => {}
    const onsave = vi.fn(() => new Promise((resolve) => (finish = resolve)))
    render(SectionEditor, { section: section(), onsave: onsave as never, onclose: vi.fn() })
    const save = screen.getByRole('button', { name: text['handover.common.save']! })
    await fireEvent.click(save)
    const busy = screen.getByRole('button', { name: text['handover.track.saving']! }) as HTMLButtonElement
    expect(busy.disabled).toBe(true)
    await fireEvent.click(busy)
    expect(onsave).toHaveBeenCalledTimes(1)
    finish(ok)
  })

  it('an outage, a refusal with a code of its own and a call that throws all show a message and keep the text', async () => {
    for (const answer of [
      () => Promise.resolve({ ok: false, status: 0, code: 'handover_unavailable' }),
      () => Promise.resolve({ ok: false, status: 409, code: 'track_archived' }),
      () => Promise.reject(new Error('boom')),
    ]) {
      const onclose = vi.fn()
      render(SectionEditor, { section: section(), onsave: vi.fn(answer) as never, onclose })
      await fireEvent.input(textarea(), { target: { value: 'mein Text' } })
      await fireEvent.click(screen.getByRole('button', { name: text['handover.common.save']! }))
      const alert = await screen.findByRole('alert')
      expect(alert.textContent?.trim()).toMatch(/\S/)
      expect(alert.textContent).not.toMatch(/handover_unavailable|track_archived|boom/)
      expect(textarea().value).toBe('mein Text')
      expect(onclose).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it('a free section can be renamed, a guided one cannot', async () => {
    const onsave = vi.fn().mockResolvedValue(ok)
    render(SectionEditor, { section: section({ sourceKind: 'free', sectionType: 'custom', title: 'Eigenes' }), onsave, onclose: vi.fn() })
    const title = screen.getByRole('textbox', { name: text['handover.admin.name']! }) as HTMLInputElement
    await fireEvent.input(title, { target: { value: 'Schlüsselübergabe' } })
    await fireEvent.click(screen.getByRole('button', { name: text['handover.common.save']! }))
    await waitFor(() => expect(onsave).toHaveBeenCalledWith({ body: 'Frau Muster', title: 'Schlüsselübergabe' }))
    cleanup()
    render(SectionEditor, { section: section(), onsave: vi.fn(), onclose: vi.fn() })
    expect(screen.queryByRole('textbox', { name: text['handover.admin.name']! })).toBeNull()
  })

  it('cancel closes without saving', async () => {
    const onsave = vi.fn()
    const onclose = vi.fn()
    render(SectionEditor, { section: section(), onsave, onclose })
    await fireEvent.click(screen.getByRole('button', { name: text['handover.common.cancel']! }))
    expect(onclose).toHaveBeenCalledTimes(1)
    expect(onsave).not.toHaveBeenCalled()
  })

  it('phones: fields are 16 px, buttons are 44 px touch targets', () => {
    for (const s of [section(), section({ sourceKind: 'free', sectionType: 'custom' })]) {
      const { container } = render(SectionEditor, { section: s, onsave: vi.fn(), onclose: vi.fn() })
      expect(phoneRuleViolations(container, source)).toEqual([])
      cleanup()
    }
  })
})
