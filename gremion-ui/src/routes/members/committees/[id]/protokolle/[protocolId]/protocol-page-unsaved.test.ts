// Text in the two boxes of a draft (the minutes text and the internal part) that is not saved is not
// lost silently: the minutes are not submitted over it, and leaving or reloading the page asks first.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'

type Navigation = { type: string; cancel: () => void }
const nav = vi.hoisted(() => ({ guard: undefined as undefined | ((navigation: Navigation) => void) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: (guard: (n: Navigation) => void) => (nav.guard = guard) }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return {
    page: readable({
      url: new URL('http://localhost/members/committees/c1/protokolle/p1'),
      data: { user: { id: 'viewer', roles: ['council-admin'] } },
    }),
  }
})
vi.mock('$app/state', () => ({ page: { data: {} } }))

import Page from './+page.svelte'

const data = (id = 'p1', bodyHtml = '<p>Text</p>', internalPart = 'Intern') => ({
  protocol: {
    id, committee_id: 'c1', title: 'Sitzung', meeting_date: '2026-06-21', location: null, status: 'draft',
    guest_edit_enabled: false, body_html: bodyHtml, hasDraftDocument: false,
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
  internalPart,
})

const BOXES = [
  {
    box: 'Protokolltext',
    save: 'Protokolltext speichern',
    refusal: 'Nicht eingereicht: Der Protokolltext ist noch nicht gespeichert. Speichere ihn zuerst.',
  },
  {
    box: 'Interner Teil',
    save: 'Internen Teil speichern',
    refusal: 'Nicht eingereicht: Der interne Teil ist noch nicht gespeichert. Speichere ihn zuerst.',
  },
] as const
const LEAVE = 'Nicht gespeicherter Text geht verloren. Seite verlassen?'

const box = (name: string) => screen.getByRole('textbox', { name }) as HTMLTextAreaElement
const type = (name: string, value: string) => fireEvent.input(box(name), { target: { value } })
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Zur Abstimmung einreichen' }))
/** Presses the save button and waits for the answer to be taken. */
async function save(name: string) {
  const button = screen.getByRole('button', { name }) as HTMLButtonElement
  await fireEvent.click(button)
  await waitFor(() => expect(button.disabled).toBe(false))
}
/** What a screen reader reads with the box, besides its name. */
const describedBy = (element: HTMLElement) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
    .join(' | ')
/** A navigation as SvelteKit hands it to the page: true when the page cancelled it. */
function leave(how: 'leave' | 'link'): boolean {
  const cancel = vi.fn()
  nav.guard!({ type: how, cancel })
  return cancel.mock.calls.length > 0
}

let sent: string[]
let saveStatus: number
const ask = vi.fn<(question: string) => boolean>()
beforeEach(() => {
  nav.guard = undefined
  sent = []
  saveStatus = 200
  ask.mockReset().mockReturnValue(false)
  vi.stubGlobal('confirm', ask)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push(`${init?.method ?? 'GET'} ${String(url)}`)
      // the submit is refused, so that no test loads the page again
      const status = String(url).endsWith('/submit') ? 422 : saveStatus
      return new Response(JSON.stringify({ message: 'abgelehnt' }), { status })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

const submitted = () => sent.includes('POST /api/protocols/p1/submit')

describe('protocol page: submitting over unsaved text', () => {
  it.each(BOXES)('does not submit over unsaved text in "$box", says so there and puts the focus on it', async (b) => {
    render(Page, { props: { data: data() as never } })
    await type(b.box, 'neu')
    await submit()

    await waitFor(() => expect(document.activeElement).toBe(box(b.box)))
    expect(screen.getByRole('alert').textContent!.trim()).toBe(b.refusal)
    expect(describedBy(box(b.box))).toContain(b.refusal)
    // nothing is saved on its own and nothing is submitted
    expect(sent).toEqual([])
    expect(box(b.box).value).toBe('neu')
  })

  it('names both and puts the focus on the first when both hold unsaved text', async () => {
    render(Page, { props: { data: data() as never } })
    await type('Protokolltext', 'neu')
    await type('Interner Teil', 'auch neu')
    await submit()

    await waitFor(() => expect(document.activeElement).toBe(box('Protokolltext')))
    expect(screen.getAllByRole('alert').map((a) => a.textContent!.trim())).toEqual(BOXES.map((b) => b.refusal))
    expect(sent).toEqual([])
  })

  it.each(BOXES)('submits "$box" once it is saved, and the sentence is gone', async (b) => {
    render(Page, { props: { data: data() as never } })
    await type(b.box, 'neu')
    await submit()
    await save(b.save)
    expect(screen.queryByText(b.refusal)).toBeNull()
    // typing again brings no sentence until the next try to submit
    await type(b.box, 'noch mehr')
    expect(screen.queryByText(b.refusal)).toBeNull()

    await save(b.save)
    await submit()
    await waitFor(() => expect(submitted()).toBe(true))
  })

  it.each(BOXES)('keeps "$box" unsaved after a save that failed', async (b) => {
    saveStatus = 500
    render(Page, { props: { data: data() as never } })
    await type(b.box, 'neu')
    await save(b.save)
    await submit()

    await waitFor(() => expect(document.activeElement).toBe(box(b.box)))
    expect(submitted()).toBe(false)
  })

  it.each(BOXES)('keeps what was typed into "$box" while the save was under way, and does not call it saved', async (b) => {
    let answer: (response: Response) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))))
    render(Page, { props: { data: data() as never } })
    await type(b.box, 'erster Satz')
    const button = screen.getByRole('button', { name: b.save }) as HTMLButtonElement
    await fireEvent.click(button)
    await type(b.box, 'erster Satz und mehr')
    answer(new Response('{}', { status: 200 }))
    await waitFor(() => expect(button.disabled).toBe(false))

    expect(document.body.textContent).not.toContain('Gespeichert.')
    expect(leave('leave')).toBe(true)
  })
})

describe('protocol page: leaving with unsaved text', () => {
  it('lets a page without typed text go, and so a text typed back to what is stored', async () => {
    render(Page, { props: { data: data() as never } })
    expect([leave('leave'), leave('link')]).toEqual([false, false])
    await type('Protokolltext', 'neu')
    await type('Protokolltext', 'Text')
    expect([leave('leave'), leave('link')]).toEqual([false, false])
    expect(ask).not.toHaveBeenCalled()
  })

  it.each(BOXES)('asks before unsaved text in "$box" is lost, and no more after saving', async (b) => {
    render(Page, { props: { data: data() as never } })
    await type(b.box, 'neu')

    // closing or reloading: cancelling is what makes the browser ask itself
    expect(leave('leave')).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    // a link in the app: the page asks, and stays unless the answer is yes
    expect(leave('link')).toBe(true)
    expect(ask).toHaveBeenLastCalledWith(LEAVE)
    ask.mockReturnValue(true)
    expect(leave('link')).toBe(false)

    ask.mockClear()
    await save(b.save)
    expect([leave('leave'), leave('link')]).toEqual([false, false])
    expect(ask).not.toHaveBeenCalled()
  })

  it('asks nothing once the draft is deleted, and still asks while the deletion is refused', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { assign })
    const draft = data()
    render(Page, { data: { ...draft, approval: { ...draft.approval, canDelete: true } } } as never)
    await type('Interner Teil', 'neu')
    const press = async () => {
      await fireEvent.click(screen.getByRole('button', { name: 'Entwurf löschen' }))
      await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    }
    saveStatus = 409
    await press()
    await waitFor(() => expect(screen.getByText('abgelehnt')).toBeTruthy())
    expect([leave('leave'), assign.mock.calls.length]).toEqual([true, 0])
    saveStatus = 200
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1))
    expect(leave('leave')).toBe(false)
  })

  it('does not carry the text of one draft into the box of the next', async () => {
    const { rerender } = render(Page, { props: { data: data('p1', '<p>erstes</p>') as never } })
    await type('Protokolltext', 'erstes, geändert')
    await rerender({ data: data('p2', '<p>zweites</p>') as never })

    expect(box('Protokolltext').value).toBe('zweites')
    expect(leave('leave')).toBe(false)
  })
})
