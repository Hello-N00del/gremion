// The offer on published minutes (issue 232): which dates to put into the calendar.
// Nothing is sent before the click. The panel stays empty when there is nothing to offer, and says
// so when the offer could not be read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import MinutesDatesPanel from './MinutesDatesPanel.svelte'

const URL_ = '/api/calendar/automations/minutes/protocol/p1'

const meeting = {
  key: 't1', kind: 'meeting', startAt: '2026-06-16T16:00:00.000Z', allDay: false,
  location: 'Raum 2', context: 'Nächstes Treffen: 16.06.2026 18:00 Raum 2', added: false,
}
const deadline = {
  key: 'ai1', kind: 'deadline', startAt: '2026-06-18T00:00:00.000Z', allDay: true,
  location: null, context: 'Kasse prüfen', added: false,
}
const other = {
  key: 't2', kind: 'date', startAt: '2026-06-20T00:00:00.000Z', allDay: true,
  location: null, context: 'Abgabe bis 20.06.2026', added: false,
}

const answer = (body: unknown, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
const offer = (...candidates: unknown[]) => answer({ success: true, data: { candidates } })

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
const posts = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init!.body as string))
const show = () => render(MinutesDatesPanel, { props: { protocolId: 'p1', bodyName: 'Finanzausschuss' } })
const addButton = () => screen.getByRole('button', { name: 'In den Kalender eintragen' }) as HTMLButtonElement
const settled = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('MinutesDatesPanel', () => {
  it('reads the offer and writes nothing by itself', async () => {
    fetchMock.mockResolvedValue(offer(meeting, deadline, other))
    show()
    await screen.findByText('Termine aus diesem Protokoll')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).toBe(URL_)
    expect(posts()).toEqual([])
    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
    const titles = screen.getAllByRole('textbox', { name: /^Titel für den/ }) as HTMLInputElement[]
    expect(titles.map((t) => t.value)).toEqual([
      'Nächstes Treffen – Finanzausschuss',
      'Frist – Finanzausschuss',
      'Termin – Finanzausschuss',
    ])
    // Who will be able to read the entry is said before the click.
    expect(screen.getByText(/alle angemeldeten Personen/)).toBeTruthy()
    // The Berlin time of the meeting; a whole day has none.
    expect(screen.getByRole('checkbox', { name: /16\.06\.2026, 18:00/ })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /18\.06\.2026.*ganztägig/ })).toBeTruthy()
    expect(screen.getByText('Im Protokoll steht: Kasse prüfen')).toBeTruthy()
  })

  it('sends only the checked dates, with the edited title and place', async () => {
    fetchMock.mockResolvedValueOnce(offer(meeting, deadline, other))
    fetchMock.mockResolvedValueOnce(answer({ success: true, data: { created: 2, skipped: 0 } }))
    show()
    await screen.findByText('Termine aus diesem Protokoll')
    const [first] = screen.getAllByRole('textbox', { name: /^Titel für den/ })
    await fireEvent.input(first!, { target: { value: 'Ausschusssitzung' } })
    const [place] = screen.getAllByRole('textbox', { name: /^Ort für den/ }) as HTMLInputElement[]
    expect(place!.value).toBe('Raum 2')
    await fireEvent.input(place!, { target: { value: '' } })
    await fireEvent.click(screen.getAllByRole('checkbox')[1]!)
    await fireEvent.click(addButton())

    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(1))
    expect(posts()).toEqual([
      {
        events: [
          { key: 't1', title: 'Ausschusssitzung', location: null },
          { key: 't2', title: 'Termin – Finanzausschuss', location: null },
        ],
      },
    ])
    expect(screen.getByText('Schon im Kalender')).toBeTruthy()
  })

  it('lists added dates without offering them again', async () => {
    fetchMock.mockResolvedValue(offer({ ...meeting, added: true }, { ...deadline, added: true }))
    show()
    await screen.findByText('Schon im Kalender')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('link', { name: 'Zum Kalender' }).getAttribute('href')).toBe('/calendar')
  })

  it('cannot be clicked with nothing selected, with an empty title, or while it is sending', async () => {
    let release!: (r: Response) => void
    fetchMock.mockResolvedValueOnce(offer(meeting))
    fetchMock.mockReturnValueOnce(new Promise((r) => (release = r)))
    show()
    await screen.findByText('Termine aus diesem Protokoll')
    await fireEvent.click(screen.getByRole('checkbox'))
    expect(addButton().disabled).toBe(true)
    await fireEvent.click(screen.getByRole('checkbox'))
    const title = screen.getByRole('textbox', { name: /^Titel für den/ })
    await fireEvent.input(title, { target: { value: '  ' } })
    expect(addButton().disabled).toBe(true)
    await fireEvent.input(title, { target: { value: 'Sitzung' } })
    await fireEvent.click(addButton())
    expect(addButton().disabled).toBe(true)
    await fireEvent.click(addButton())
    expect(posts()).toHaveLength(1)
    release(answer({ success: true, data: { created: 1, skipped: 0 } }))
    await screen.findByText('Schon im Kalender')
  })

  it('shows why the write failed, reads the offer again and keeps what was typed', async () => {
    fetchMock.mockResolvedValueOnce(offer(meeting, deadline))
    fetchMock.mockResolvedValueOnce(answer({ message: 'Der Kalender ist gerade nicht erreichbar.' }, 503))
    fetchMock.mockResolvedValueOnce(offer({ ...meeting, added: true }, deadline))
    show()
    await screen.findByText('Termine aus diesem Protokoll')
    const [, second] = screen.getAllByRole('textbox', { name: /^Titel für den/ })
    await fireEvent.input(second!, { target: { value: 'Kassenfrist' } })
    await fireEvent.click(addButton())

    expect((await screen.findByRole('alert')).textContent).toContain('Der Kalender ist gerade nicht erreichbar.')
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(1))
    expect((screen.getByRole('textbox', { name: /^Titel für den/ }) as HTMLInputElement).value).toBe('Kassenfrist')
  })

  it('keeps the reason on screen when the offer is empty afterwards', async () => {
    fetchMock.mockResolvedValueOnce(offer(deadline))
    fetchMock.mockResolvedValueOnce(answer({ message: 'Die Auswahl passt nicht mehr zum Protokoll.' }, 400))
    fetchMock.mockResolvedValueOnce(offer())
    show()
    await screen.findByText('Termine aus diesem Protokoll')
    await fireEvent.click(addButton())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    await settled()
    expect(screen.getByRole('alert').textContent).toContain('passt nicht mehr')
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('keeps the list and says so when the write and the reread both fail', async () => {
    fetchMock.mockResolvedValueOnce(offer(meeting))
    fetchMock.mockRejectedValue(new Error('offline'))
    show()
    await screen.findByText('Termine aus diesem Protokoll')
    await fireEvent.click(addButton())
    expect((await screen.findByRole('alert')).textContent).toContain('nicht eingetragen')
    await settled()
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
    expect(addButton().disabled).toBe(false)
  })

  it('shows the end of a date that has one', async () => {
    fetchMock.mockResolvedValue(offer({ ...meeting, endAt: '2026-06-16T18:00:00.000Z', doubt: null }))
    show()
    expect(await screen.findByRole('checkbox', { name: /16\.06\.2026, 18:00–20:00/ })).toBeTruthy()
  })

  it('does not preselect a date in doubt, and says why', async () => {
    fetchMock.mockResolvedValueOnce(offer({ ...meeting, doubt: null }, { ...other, doubt: 'time' }, { ...deadline, key: 't3', doubt: 'date' }))
    fetchMock.mockResolvedValueOnce(answer({ success: true, data: { created: 1, skipped: 0 } }))
    show()
    await screen.findByText('Termine aus diesem Protokoll')
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes.map((b) => b.checked)).toEqual([true, false, false])
    const note = (b: HTMLInputElement) => document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent ?? null
    expect(note(boxes[0]!)).toBeNull()
    expect(note(boxes[1]!)).toContain('Uhrzeit wurde nicht verstanden')
    expect(note(boxes[2]!)).toContain('vielleicht kein Datum')
    await fireEvent.click(addButton())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0].events.map((e: { key: string }) => e.key)).toEqual(['t1'])
  })

  it('says when not all dates are shown', async () => {
    const sentence = /Es werden nicht alle Termine angezeigt/
    fetchMock.mockResolvedValueOnce(offer(meeting))
    show()
    await screen.findByText('Termine aus diesem Protokoll')
    expect(screen.queryByText(sentence)).toBeNull()
    cleanup()

    fetchMock.mockResolvedValueOnce(answer({ success: true, data: { candidates: [meeting, deadline], more: true } }))
    show()
    expect((await screen.findByText(sentence)).textContent).toContain('nur die ersten 2')
  })

  const loadFailure = 'Die Termine aus diesem Protokoll konnten nicht geladen werden.'
  const retry = () => screen.getByRole('button', { name: 'Erneut versuchen' }) as HTMLButtonElement

  it.each([
    ['an unreachable calendar', () => Promise.resolve(answer({ message: 'x' }, 503))],
    ['a server error', () => Promise.resolve(answer('Internal Error', 500))],
    ['an unexpected body', () => Promise.resolve(answer({}))],
    ['a page instead of data', () => Promise.resolve(answer('<html></html>'))],
    ['a broken candidate', () => Promise.resolve(offer({ key: 1 }))],
    ['a lost connection', () => Promise.reject(new Error('offline'))],
  ])('says so and offers to try again after %s', async (_case, respond) => {
    fetchMock.mockImplementationOnce(respond)
    fetchMock.mockImplementationOnce(respond)
    fetchMock.mockResolvedValueOnce(offer(meeting))
    show()
    await screen.findByText(loadFailure)
    expect(screen.queryByRole('checkbox')).toBeNull()

    // A second failure leaves the sentence and the button.
    await fireEvent.click(retry())
    await waitFor(() => expect(retry().disabled).toBe(false))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(screen.getByText(loadFailure)).toBeTruthy()

    await fireEvent.click(retry())
    await screen.findByRole('checkbox')
    expect(screen.queryByText(loadFailure)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull()
  })

  it('takes the sentence away when the next try finds no dates', async () => {
    fetchMock.mockResolvedValueOnce(answer({ message: 'x' }, 503))
    fetchMock.mockResolvedValueOnce(offer())
    show()
    await screen.findByText(loadFailure)
    await fireEvent.click(retry())
    await waitFor(() => expect(screen.queryByText(loadFailure)).toBeNull())
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a switched-off calendar module', () => Promise.resolve(answer('Module disabled', 403))],
    ['a viewer who may not', () => Promise.resolve(answer({ message: 'no' }, 403))],
    ['a missing route', () => Promise.resolve(answer('Not found', 404))],
    ['no dates at all', () => Promise.resolve(offer())],
  ])('renders nothing for %s', async (_case, respond) => {
    fetchMock.mockImplementation(respond)
    const { container } = show()
    await settled()
    await settled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(container.textContent?.trim()).toBe('')
  })
})
