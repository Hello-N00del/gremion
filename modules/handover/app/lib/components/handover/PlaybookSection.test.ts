import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import PlaybookSection from './PlaybookSection.svelte'
import source from './PlaybookSection.svelte?raw'
import { cssDeclarations, phoneRuleViolations } from './phone-rules'
import type { SectionCard } from '$lib/handover/track-card'

const text = de as Record<string, string>
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const section = (over: Partial<SectionCard> = {}): SectionCard => ({
  id: '0192f0c4-0000-7000-8000-0000000000b1',
  sectionType: 'contacts',
  sourceKind: 'guided',
  moduleId: null,
  title: 'Ansprechpersonen',
  body: 'Frau Muster, alice@example.org',
  required: true,
  sortOrder: 10,
  ...over,
})
const fakeClient = (saveSection = vi.fn()) => ({ saveSection }) as never

afterEach(cleanup)

const edit = () => screen.queryByRole('button', { name: text['handover.track.edit']! })

describe('PlaybookSection', () => {
  it('shows the heading from the catalogue, the required mark and the text', () => {
    render(PlaybookSection, { section: section(), trackId: TRACK, canEdit: false, admin: false })
    expect(screen.getByRole('heading', { name: text['handover.section.contacts']! })).toBeTruthy()
    expect(screen.getByText(text['handover.track.sectionRequired']!)).toBeTruthy()
    expect(screen.getByText('Frau Muster, alice@example.org')).toBeTruthy()
  })

  it('a free section keeps the title it was saved with', () => {
    render(PlaybookSection, { section: section({ sourceKind: 'free', sectionType: 'custom', title: 'Schlüsselübergabe', required: false }), trackId: TRACK, canEdit: false, admin: false })
    expect(screen.getByRole('heading', { name: 'Schlüsselübergabe' })).toBeTruthy()
    expect(screen.queryByText(text['handover.track.sectionRequired']!)).toBeNull()
  })

  it('an empty section says nothing is entered yet', () => {
    render(PlaybookSection, { section: section({ body: null }), trackId: TRACK, canEdit: false, admin: false })
    expect(screen.getByText(text['handover.track.sectionEmpty']!)).toBeTruthy()
  })

  it('a long unbroken word and line breaks are kept inside the box: the text wraps anywhere and keeps its lines', () => {
    const rules = cssDeclarations(source, '.playbook-body')
    expect(rules.get('overflow-wrap')).toBe('anywhere')
    expect(rules.get('white-space')).toBe('pre-wrap')
    render(PlaybookSection, { section: section({ body: `${'Donaudampfschifffahrts'.repeat(10)}\nzweite Zeile 🙂 Üäß` }), trackId: TRACK, canEdit: false, admin: false })
    expect(screen.getByText(/zweite Zeile 🙂 Üäß/)).toBeTruthy()
  })

  it('a module section names the module it is taken from, and a member does not get an editor for it', () => {
    render(PlaybookSection, { section: section({ sourceKind: 'module', sectionType: 'open_cards', moduleId: 'board', title: 'Offene Karten', body: null }), trackId: TRACK, canEdit: true, admin: false })
    expect(screen.getByText(text['handover.track.sectionFromModule']!.replace('{module}', text['handover.track.module.board']!))).toBeTruthy()
    expect(edit()).toBeNull()
  })

  it('the admin may edit a module section', () => {
    render(PlaybookSection, { section: section({ sourceKind: 'module', sectionType: 'open_cards', moduleId: 'board' }), trackId: TRACK, canEdit: true, admin: true })
    expect(edit()).not.toBeNull()
  })

  it('there is no edit button without the right to edit', () => {
    render(PlaybookSection, { section: section(), trackId: TRACK, canEdit: false, admin: false })
    expect(edit()).toBeNull()
  })

  it('saving through the editor sends the ids, then shows the new text', async () => {
    const saveSection = vi.fn().mockResolvedValue({ ok: true, data: { id: 'x', title: 'Ansprechpersonen', body: 'Neue Liste' } })
    render(PlaybookSection, { section: section(), trackId: TRACK, canEdit: true, admin: false, client: fakeClient(saveSection) })
    await fireEvent.click(edit()!)
    await fireEvent.input(screen.getByRole('textbox'), { target: { value: 'Neue Liste' } })
    await fireEvent.click(screen.getByRole('button', { name: text['handover.common.save']! }))
    await waitFor(() => expect(screen.getByText('Neue Liste')).toBeTruthy())
    expect(saveSection).toHaveBeenCalledWith(TRACK, '0192f0c4-0000-7000-8000-0000000000b1', { body: 'Neue Liste' })
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('a refused save keeps the editor open with the typed text', async () => {
    const saveSection = vi.fn().mockResolvedValue({ ok: false, status: 422, code: 'looks_like_secret' })
    render(PlaybookSection, { section: section({ sectionType: 'access_credentials' }), trackId: TRACK, canEdit: true, admin: false, client: fakeClient(saveSection) })
    await fireEvent.click(edit()!)
    await fireEvent.input(screen.getByRole('textbox'), { target: { value: 'der Schlüssel liegt im Tresor' } })
    await fireEvent.click(screen.getByRole('button', { name: text['handover.common.save']! }))
    await screen.findByRole('alert')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('der Schlüssel liegt im Tresor')
  })

  it('phones: the edit button is a 44 px touch target', () => {
    const { container } = render(PlaybookSection, { section: section(), trackId: TRACK, canEdit: true, admin: true })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
