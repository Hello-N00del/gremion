// The internal part of the minutes on the protocol page: administrators write it in the draft, those
// who are handed it read it as text, and for everybody else the page says nothing about it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte'

const viewer = vi.hoisted(() => ({ roles: ['council-admin'] as string[] }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return {
    page: readable({
      url: new URL('http://localhost/members/committees/c1/protokolle/p1'),
      data: { get user() { return { id: 'viewer', roles: viewer.roles } } },
    }),
  }
})
vi.mock('$app/state', () => ({ page: { data: {} } }))

import Page from './+page.svelte'
import { INTERNAL_PART_MAX } from '$lib/governance/internal-part'

const data = (status: 'draft' | 'submitted' | 'published', internalPart?: string | null) => ({
  protocol: {
    id: 'p1', committee_id: 'c1', title: 'Sitzung', meeting_date: '2026-06-21', location: null, status,
    guest_edit_enabled: false, body_html: '<p>Text</p>', hasDraftDocument: false,
  },
  attendance: [],
  advisoryAttendance: [],
  quorum: { eligibleVotingCount: 3, presentVotingCount: 2, quorate: true },
  resolutions: [],
  actionItems: [],
  wopiToken: null,
  approval: { canApprove: false, refusal: null, otherEligibleCount: null, submitted: null, approved: null },
  pendingApprovals: [],
  committee: { id: 'c1', name: 'Finanzausschuss' },
  committeeId: 'c1',
  ...(internalPart !== undefined && { internalPart }),
})

const show = (status: 'draft' | 'submitted' | 'published', internalPart?: string | null) =>
  render(Page, { props: { data: data(status, internalPart) as never } })
const section = () => screen.queryByTestId('internal-part')
const box = () => screen.queryByRole('textbox', { name: 'Interner Teil' }) as HTMLTextAreaElement | null

let sent: { request: string; body: unknown }[]
let saveAnswer: { status: number; body: unknown }
beforeEach(() => {
  viewer.roles = ['council-admin']
  sent = []
  saveAnswer = { status: 200, body: { internalPart: 'x' } }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ request: `${init?.method ?? 'GET'} ${String(url)}`, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
      return new Response(JSON.stringify(saveAnswer.body), { status: saveAnswer.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('protocol page: the internal part', () => {
  it('gives an administrator the box in the draft, with the two sentences about it', () => {
    show('draft', null)
    expect(box()?.value).toBe('')
    expect(section()!.textContent).toContain('Alles im Protokolltext wird veröffentlicht. Was intern bleiben soll, schreibst du hier hinein.')
    expect(section()!.textContent).toContain('Es steht nicht im Portal, nicht im PDF und nicht im Kalender.')
    expect(section()!.textContent).toContain('Lesen können das nur die Mitglieder des Gremiums und die Administration.')
  })

  it('saves what was typed through the internal-part route, and says so', async () => {
    show('draft', 'alt')
    expect(box()!.value).toBe('alt')
    await fireEvent.input(box()!, { target: { value: 'neu\nzweite Zeile' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Internen Teil speichern' }))
    await waitFor(() => expect(section()!.textContent).toContain('Gespeichert.'))
    expect(sent).toEqual([{ request: 'PUT /api/protocols/p1/internal-part', body: { text: 'neu\nzweite Zeile' } }])
  })

  it('does not say saved for words typed while the save was under way', async () => {
    let answer: (response: Response) => void = () => {}
    const held = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
    vi.stubGlobal('fetch', held)
    show('draft', '')
    await fireEvent.input(box()!, { target: { value: 'erster Satz' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Internen Teil speichern' }))
    await fireEvent.input(box()!, { target: { value: 'erster Satz und mehr' } })
    answer(new Response('{}', { status: 200 }))
    // the button is free again once the answer has been taken
    await waitFor(() => expect((screen.getByRole('button', { name: 'Internen Teil speichern' }) as HTMLButtonElement).disabled).toBe(false))
    expect(section()!.textContent).not.toContain('Gespeichert.')
    expect(box()!.value).toBe('erster Satz und mehr')
  })

  it('shows why a save was refused', async () => {
    saveAnswer = { status: 400, body: { message: 'Der interne Teil ist zu lang (höchstens 50.000 Zeichen).' } }
    show('draft', '')
    await fireEvent.click(screen.getByRole('button', { name: 'Internen Teil speichern' }))
    await waitFor(() => expect(section()!.textContent).toContain('höchstens 50.000 Zeichen'))
    expect(section()!.textContent).not.toContain('Gespeichert.')
  })

  it('says that the text is too long while it is typed, and sends nothing until it fits', async () => {
    show('draft', '')
    const save = () => screen.getByRole('button', { name: 'Internen Teil speichern' }) as HTMLButtonElement
    // the live region is there before anything is said in it
    const status = within(section()!).getByRole('status')
    const tooLong = 'Der interne Teil ist zu lang (höchstens 50.000 Zeichen).'

    await fireEvent.input(box()!, { target: { value: 'a'.repeat(INTERNAL_PART_MAX) } })
    expect(status.textContent!.trim()).toBe('')
    expect(box()!.getAttribute('aria-invalid')).toBe('false')

    await fireEvent.input(box()!, { target: { value: 'a'.repeat(INTERNAL_PART_MAX + 1) } })
    expect(status.textContent!.trim()).toBe(tooLong)
    expect(box()!.getAttribute('aria-invalid')).toBe('true')
    // read with the box as well, by whoever comes back to it later
    expect(box()!.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent?.trim())).toContain(tooLong)
    expect(save().disabled).toBe(true)
    save().click() // as a person would: a disabled button does nothing
    expect(sent).toEqual([])

    await fireEvent.input(box()!, { target: { value: 'kurz' } })
    expect(status.textContent!.trim()).toBe('')
    expect(save().disabled).toBe(false)
  })

  it.each(['submitted', 'published'] as const)('shows it to a reader of %s minutes as text, characters and line breaks as typed', (status) => {
    viewer.roles = ['member']
    const typed = '<script>alert(1)</script> <b>fett</b>\nzweite Zeile'
    show(status, typed)
    const shown = screen.getByTestId('internal-part-text')
    expect(shown.textContent).toBe(typed)
    expect(shown.children).toHaveLength(0)
    expect(shown.className).toContain('whitespace-pre-wrap')
    expect(box()).toBeNull()
  })

  it.each(['submitted', 'published'] as const)('gives an administrator the text and no box on %s minutes', (status) => {
    show(status, 'Vertraulich')
    expect(screen.getByTestId('internal-part-text').textContent).toBe('Vertraulich')
    expect(box()).toBeNull()
  })

  it('holds the text of the minutes on the page after moving to another draft', async () => {
    const { rerender } = show('draft', 'erstes Protokoll')
    await fireEvent.input(box()!, { target: { value: 'erstes Protokoll, geändert' } })
    const other = data('draft', 'zweites Protokoll')
    await rerender({ data: { ...other, protocol: { ...other.protocol, id: 'p2' } } as never })
    expect(box()!.value).toBe('zweites Protokoll')
    await fireEvent.click(screen.getByRole('button', { name: 'Internen Teil speichern' }))
    expect(sent).toEqual([{ request: 'PUT /api/protocols/p2/internal-part', body: { text: 'zweites Protokoll' } }])
  })

  it('gives a member who is no administrator no box in the draft, and nothing when there is no text', () => {
    viewer.roles = ['member']
    show('draft', null)
    expect(section()).toBeNull()
    expect(document.body.textContent).not.toContain('Interner Teil')
  })

  it('shows nothing when the answer had no such field, to an administrator too', () => {
    show('draft')
    expect(section()).toBeNull()
    expect(document.body.textContent).not.toContain('Interner Teil')
  })

  it('shows no section for published minutes without one', () => {
    show('published', null)
    expect(section()).toBeNull()
  })

  it.each([
    ['an administrator in the draft', ['council-admin'], 'draft'],
    ['a reader of published minutes', ['member'], 'published'],
  ] as const)('tells %s as an alert that it cannot be loaded, without a box', (_name, roles, status) => {
    viewer.roles = [...roles]
    render(Page, { props: { data: { ...data(status), internalPartUnavailable: true } as never } })
    expect(section()!.querySelector('h3')!.textContent).toBe('Interner Teil')
    expect(within(section()!).getByRole('alert').textContent!.trim()).toBe(
      'Der interne Teil lässt sich gerade nicht laden. Lade die Seite neu, bevor du etwas einträgst.',
    )
    expect(box()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Internen Teil speichern' })).toBeNull()
    expect(screen.queryByTestId('internal-part-text')).toBeNull()
  })
})
