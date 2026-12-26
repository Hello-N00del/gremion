// The card of one chat poll: what it shows from the result route, what it sends, and when it asks again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import { toast } from 'svelte-sonner'
import type { PollInfo } from '../../server/messages/polls/poll-events'
import type { PollResult } from '../../server/messages/polls/poll-tally'
import PollCard from './PollCard.svelte'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const ROOM = '!vorstand:matrix.test'
const EVENT = '$poll/1:matrix.test'
const URL_OF = `/api/messages/rooms/${encodeURIComponent(ROOM)}/polls/${encodeURIComponent(EVENT)}`

const POLL: PollInfo = {
  question: 'Wann treffen wir uns?',
  answers: [
    { id: '1', text: 'Montag' },
    { id: '2', text: 'Dienstag' },
    { id: '3', text: 'Mittwoch' },
  ],
  maxSelections: 1,
  hidden: false,
}
const SEVERAL: PollInfo = { ...POLL, maxSelections: 3 }
const NAMED: PollInfo = { ...POLL, showVoters: true }

const BINDING = 'Stimmungsbild, kein Beschluss. Die Chatdaten enthalten, wer wie abgestimmt hat.'
const NAMES_SHOWN = 'Mit Namen: Alle in diesem Raum sehen, wer wofür gestimmt hat.'
const NAMES_LATER = 'Mit Namen: Sobald das Ergebnis sichtbar ist, sehen alle in diesem Raum, wer wofür gestimmt hat.'
const HIDDEN_LINE = 'Das Ergebnis erscheint nach dem Ende der Umfrage oder wenn der Raum archiviert wird.'
const NOT_ENDED = 'Nicht beendet: So stand die Umfrage, als der Raum archiviert wurde.'
const LOAD_FAILED = 'Die Umfrage konnte nicht geladen werden.'
const RETRY = 'Erneut versuchen'

interface Counts {
  counts?: [number, number, number]
  voters?: number
  mine?: string[]
  ended?: boolean
  hidden?: boolean
  canEnd?: boolean
  names?: [string[], number][]
}

function result({ counts = [2, 1, 0], voters = 3, mine = [], ended = false, hidden = false, canEnd = false, names }: Counts = {}): PollResult {
  return {
    answers: POLL.answers.map(({ id }, i) => ({
      id,
      votes: hidden ? null : counts[i]!,
      ...(names ? { names: names[i]![0], unnamed: names[i]![1] } : {}),
    })),
    voters,
    mine,
    ended,
    hidden,
    canEnd,
  }
}

type Answer = { ok: boolean; status: number; json: () => Promise<unknown> }
const ok = (data: unknown): Answer => ({ ok: true, status: 200, json: async () => ({ success: true, data }) })
const failed = (status: number, error: string): Answer => ({ ok: false, status, json: async () => ({ success: false, error }) })

function deferred() {
  let resolve!: (answer: Answer) => void
  const promise = new Promise<Answer>((r) => { resolve = r })
  return { promise, resolve }
}

type Handler = (url: string, init?: RequestInit) => Promise<Answer>

/** The result route answers with `load`; a vote or an end with `write`. */
function serve(load: Handler | PollResult = result(), write?: Handler) {
  const get: Handler = typeof load === 'function' ? load : async () => ok(load)
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
    init?.method ? (write ?? (async () => ok(result())))(url, init) : get(url, init),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const loads = (fetchMock: ReturnType<typeof serve>) => fetchMock.mock.calls.filter(([, init]) => !init?.method)
const writes = (fetchMock: ReturnType<typeof serve>) =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method)
    .map(([url, init]) => ({ url, method: init!.method, body: init!.body ? JSON.parse(init!.body as string) : undefined }))

async function settle() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await tick()
  }
}

async function mount({ poll = POLL, readonly = false, refresh = 0 }: { poll?: PollInfo; readonly?: boolean; refresh?: number } = {}) {
  const utils = render(PollCard, { props: { roomId: ROOM, eventId: EVENT, poll, readonly, refresh } })
  await settle()
  return utils
}

const inputs = (container: HTMLElement) => [...container.querySelectorAll<HTMLInputElement>('input')]
const checked = (container: HTMLElement) => inputs(container).map((input) => input.checked)
const buttons = (container: HTMLElement) =>
  [...container.querySelectorAll('button')].map((button) => button.textContent!.trim())
function button(container: HTMLElement, name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent!.trim() === name)
  if (!found) throw new Error(`no button "${name}", only: ${buttons(container).join(', ')}`)
  return found
}
const inactive = (container: HTMLElement, name: string) => button(container, name).getAttribute('aria-disabled') === 'true'
/** The button in the first place of the row, whatever it is called. */
const firstAction = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('.poll-actions button')!
async function press(container: HTMLElement, name: string) {
  await fireEvent.click(button(container, name))
  await settle()
}
async function choose(container: HTMLElement, index: number) {
  await fireEvent.click(inputs(container)[index]!)
  await settle()
}
const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.poll-answer')]
const counts = (container: HTMLElement) =>
  rows(container).map((row) => row.querySelector('.poll-count')?.textContent?.trim() ?? '')
const noBar = (container: HTMLElement) =>
  [...container.querySelectorAll('.poll-bar')].map((bar) => bar.classList.contains('poll-bar-none'))
const text = (container: HTMLElement) => container.textContent!.replace(/\s+/g, ' ')
/** The texts a control or group is described by. */
const description = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? `missing ${id}`)

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(toast.error).mockClear()
  document.documentElement.lang = ''
})

describe('poll card: what it shows', () => {
  it('loads the result from the route with both ids encoded', async () => {
    const fetchMock = serve()
    await mount()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([URL_OF])
  })

  it('shows the question as legend, radio buttons in the order of the poll, counts and voters', async () => {
    serve(result({ counts: [2, 1, 0], voters: 3 }))
    const { container } = await mount()
    expect(container.querySelector('fieldset > legend')?.textContent?.trim()).toBe(POLL.question)
    expect(inputs(container).map((input) => input.type)).toEqual(['radio', 'radio', 'radio'])
    expect(rows(container).map((row) => row.querySelector('.poll-text')?.textContent)).toEqual(['Montag', 'Dienstag', 'Mittwoch'])
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(noBar(container)).toEqual([false, false, false])
    expect(text(container)).toContain('3 Personen haben abgestimmt')
    expect(text(container)).toContain(BINDING)
    expect([...container.querySelectorAll('.poll-bar')].map((bar) => bar.getAttribute('aria-hidden'))).toEqual(['true', 'true', 'true'])
    expect(description(inputs(container)[0]!)).toEqual(['2 Stimmen'])
  })

  it('says one person in the singular', async () => {
    serve(result({ counts: [1, 0, 0], voters: 1 }))
    const { container } = await mount()
    expect(text(container)).toContain('1 Person hat abgestimmt')
  })

  it('has checkboxes for several answers and takes no more than the poll allows', async () => {
    serve(result({ mine: ['1'] }))
    const { container } = await mount({ poll: { ...POLL, maxSelections: 2 } })
    expect(inputs(container).map((input) => input.type)).toEqual(['checkbox', 'checkbox', 'checkbox'])
    await choose(container, 1)
    expect(checked(container)).toEqual([true, true, false])
    expect(inputs(container).map((input) => input.disabled)).toEqual([false, false, true])
  })

  it('marks the own vote in the controls', async () => {
    serve(result({ mine: ['2'] }))
    const { container } = await mount()
    expect(checked(container)).toEqual([false, true, false])
    expect(buttons(container)).toEqual(['Stimme ändern', 'Stimme zurückziehen'])
    expect(inactive(container, 'Stimme ändern')).toBe(true)
  })

  it('shows no counts while the result is hidden, but the voters, the own choice and when it appears', async () => {
    serve(result({ hidden: true, voters: 2, mine: ['3'] }))
    const { container } = await mount({ poll: { ...POLL, hidden: true } })
    expect(counts(container)).toEqual(['', '', ''])
    // an empty track would read as no votes
    expect(noBar(container)).toEqual([true, true, true])
    expect(text(container)).toContain(HIDDEN_LINE)
    expect(text(container)).toContain('2 Personen haben abgestimmt')
    expect(checked(container)).toEqual([false, false, true])
    expect(text(container)).not.toMatch(/\d Stimmen?\b/)
  })

  it('takes "hidden" from the result, not from the kind of the poll', async () => {
    serve(result({ hidden: false, ended: true }))
    const { container } = await mount({ poll: { ...POLL, hidden: true } })
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(text(container)).not.toContain(HIDDEN_LINE)
  })

  it('shows an ended poll without controls, with the own choice in words', async () => {
    serve(result({ ended: true, mine: ['2'] }))
    const { container } = await mount()
    expect(text(container)).toContain('Beendet')
    expect(inputs(container)).toEqual([])
    expect(buttons(container)).toEqual([])
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(rows(container).map((row) => text(row).includes('Deine Wahl'))).toEqual([false, true, false])
  })

  it('never calls a poll anonymous or secret', async () => {
    for (const lang of ['de', 'en']) {
      document.documentElement.lang = lang
      serve(result({ hidden: true }))
      const { container, unmount } = await mount({ poll: { ...NAMED, hidden: true } })
      expect(text(container)).not.toMatch(/anonym|geheim|secret/i)
      unmount()
    }
  })

  it('speaks English on an English page', async () => {
    document.documentElement.lang = 'en'
    serve(result({ counts: [2, 1, 0], mine: ['1'], canEnd: true, names: [[['Ada Adler'], 1], [[], 2], [[], 0]] }))
    const { container } = await mount({ poll: NAMED })
    expect(counts(container)).toEqual(['2 votes', '1 vote', '0 votes'])
    expect(text(container)).toContain('3 people voted')
    expect(text(container)).toContain('With names: everyone in this room can see who voted for what.')
    expect(text(container)).toContain('Opinion poll, not a resolution. The chat data records who voted for what.')
    expect(text(container)).toContain('Ada Adler, 1 person without a name')
    expect(text(container)).toContain('2 people without a name')
    expect(buttons(container)).toEqual(['Change vote', 'End poll', 'Withdraw vote'])
  })
})

describe('poll card in an archived room', () => {
  it('shows an open poll with its counts, the line that it was not ended, and no controls', async () => {
    serve(result({ mine: ['1'], canEnd: false }))
    const { container } = await mount({ readonly: true })
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(text(container)).toContain(NOT_ENDED)
    expect(inputs(container)).toEqual([])
    expect(buttons(container)).toEqual([])
    expect(text(container)).toContain('Deine Wahl')
  })

  it('shows a hidden poll that was ended without the line that it was not', async () => {
    serve(result({ ended: true }))
    const { container } = await mount({ poll: { ...POLL, hidden: true }, readonly: true })
    expect(text(container)).toContain('Beendet')
    expect(text(container)).not.toContain(NOT_ENDED)
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
  })

  it('shows the counts of a hidden poll that was not ended and promises no later result', async () => {
    serve(result({ hidden: false }))
    const { container } = await mount({ poll: { ...POLL, hidden: true }, readonly: true })
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(text(container)).toContain(NOT_ENDED)
    expect(text(container)).not.toContain(HIDDEN_LINE)
    expect(buttons(container)).toEqual([])
  })

  it('offers to try again when the counts are still hidden there', async () => {
    let answers = result({ hidden: true })
    const fetchMock = serve(async () => ok(answers))
    const { container } = await mount({ poll: { ...POLL, hidden: true }, readonly: true })
    expect(text(container)).toContain(LOAD_FAILED)
    expect(text(container)).not.toContain(HIDDEN_LINE)
    expect(text(container)).not.toContain(NOT_ENDED)

    answers = result()
    await press(container, RETRY)
    expect(loads(fetchMock)).toHaveLength(2)
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(text(container)).not.toContain(LOAD_FAILED)
  })

  it('asks again at once when the room of an open card becomes archived', async () => {
    let answers = result({ hidden: true })
    const fetchMock = serve(async () => ok(answers))
    const { container, rerender } = await mount({ poll: { ...POLL, hidden: true } })
    answers = result()
    await rerender({ readonly: true })
    await settle()
    expect(loads(fetchMock)).toHaveLength(2)
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(text(container)).not.toContain(LOAD_FAILED)
  })
})

describe('poll card with names', () => {
  const NAMES: [string[], number][] = [
    [['Ada Adler', 'Bert Berg'], 0],
    [['Cora Conrad'], 1],
    [[], 3],
  ]

  it('says so before the result has loaded, under the question and as description of the group', async () => {
    serve(async () => new Promise<Answer>(() => {}))
    const { container } = await mount({ poll: NAMED })
    expect(text(container)).toContain(NAMES_SHOWN)
    const fieldset = container.querySelector('fieldset')!
    expect(description(fieldset)).toEqual([NAMES_SHOWN])
    expect(fieldset.querySelector('legend')!.nextElementSibling?.textContent?.trim()).toBe(NAMES_SHOWN)
  })

  it('says so before and after the own vote, ended and archived', async () => {
    const states: [Counts, boolean][] = [[{}, false], [{ mine: ['1'] }, false], [{ ended: true }, false], [{}, true]]
    for (const [state, readonly] of states) {
      serve(result({ ...state, names: NAMES }))
      const { container, unmount } = await mount({ poll: NAMED, readonly })
      expect(text(container)).toContain(NAMES_SHOWN)
      unmount()
    }
  })

  it('has its own sentence for a hidden poll', async () => {
    serve(result({ hidden: true }))
    const { container } = await mount({ poll: { ...NAMED, hidden: true } })
    expect(text(container)).toContain(NAMES_LATER)
    expect(text(container)).not.toContain(NAMES_SHOWN)
  })

  it('lists names and people without a name under each answer, outside its label, as its description', async () => {
    serve(result({ counts: [2, 2, 3], voters: 5, names: NAMES }))
    const { container } = await mount({ poll: NAMED })
    expect(rows(container).map((row) => row.querySelector('.poll-names')?.textContent?.trim())).toEqual([
      'Ada Adler, Bert Berg',
      'Cora Conrad, 1 Person ohne Namen',
      '3 Personen ohne Namen',
    ])
    expect(container.querySelector('label .poll-names')).toBeNull()
    expect(description(inputs(container)[1]!)).toEqual(['2 Stimmen', 'Cora Conrad, 1 Person ohne Namen'])
  })

  it('shows no name while the result is hidden, whatever the answer holds', async () => {
    serve(result({ hidden: true, names: NAMES }))
    const { container } = await mount({ poll: { ...NAMED, hidden: true } })
    expect(container.querySelector('.poll-names')).toBeNull()
    expect(text(container)).not.toContain('Ada Adler')
    expect(text(container)).not.toContain('ohne Namen')
  })

  it('shows no line and no name for a poll without the choice', async () => {
    serve(result({ names: NAMES }))
    const { container } = await mount()
    expect(text(container)).not.toContain('Mit Namen')
    expect(text(container)).not.toContain('Ada Adler')
    expect(text(container)).not.toContain('ohne Namen')
    expect(container.querySelector('fieldset')!.hasAttribute('aria-describedby')).toBe(false)
  })
})

describe('poll card: voting', () => {
  it('sends the chosen answer and shows the result of the answer at once', async () => {
    const fetchMock = serve(result(), async () => ok(result({ counts: [2, 2, 0], voters: 4, mine: ['2'] })))
    const { container } = await mount()
    expect(button(container, 'Abstimmen').getAttribute('aria-disabled')).toBe('true')
    await press(container, 'Abstimmen')
    expect(writes(fetchMock)).toEqual([])

    await choose(container, 1)
    await press(container, 'Abstimmen')
    expect(writes(fetchMock)).toEqual([{ url: `${URL_OF}/vote`, method: 'PUT', body: { answers: ['2'] } }])
    expect(counts(container)).toEqual(['2 Stimmen', '2 Stimmen', '0 Stimmen'])
    expect(checked(container)).toEqual([false, true, false])
    expect(loads(fetchMock)).toHaveLength(1)
  })

  it('sends several answers in the order of the poll', async () => {
    const fetchMock = serve(result(), async () => ok(result({ mine: ['1', '3'] })))
    const { container } = await mount({ poll: SEVERAL })
    await choose(container, 2)
    await choose(container, 0)
    await press(container, 'Abstimmen')
    expect(writes(fetchMock).map((write) => write.body)).toEqual([{ answers: ['1', '3'] }])
  })

  it('has the change active only when the choice differs from the counted one', async () => {
    const fetchMock = serve(result({ mine: ['1'] }), async () => ok(result({ mine: ['2'] })))
    const { container } = await mount()
    const change = button(container, 'Stimme ändern')
    expect(inactive(container, 'Stimme ändern')).toBe(true)
    await press(container, 'Stimme ändern')
    await choose(container, 1)
    expect(inactive(container, 'Stimme ändern')).toBe(false)
    await choose(container, 0)
    expect(inactive(container, 'Stimme ändern')).toBe(true)
    await press(container, 'Stimme ändern')
    expect(writes(fetchMock)).toEqual([])
    await choose(container, 1)
    await press(container, 'Stimme ändern')
    expect(writes(fetchMock).map((write) => write.body)).toEqual([{ answers: ['2'] }])
    expect(inactive(container, 'Stimme ändern')).toBe(true)
    expect(button(container, 'Stimme ändern')).toBe(change)
    expect(checked(container)).toEqual([false, true, false])
  })

  it('has no change to send while nothing is chosen', async () => {
    const fetchMock = serve(result({ mine: ['1'] }))
    const { container } = await mount({ poll: SEVERAL })
    await choose(container, 0)
    expect(inactive(container, 'Stimme ändern')).toBe(true)
    await press(container, 'Stimme ändern')
    expect(writes(fetchMock)).toEqual([])
  })

  it.each([
    ['the vote', [] as string[]],
    ['the change', ['3']],
  ])('keeps %s when the same place is clicked again after it was counted', async (_, mine) => {
    let counted = mine
    const fetchMock = serve(result({ mine }), async (_url, init) => {
      counted = JSON.parse(init!.body as string).answers
      return ok(result({ mine: counted }))
    })
    const { container } = await mount()
    await choose(container, 0)
    const pressed = firstAction(container)
    await fireEvent.click(pressed)
    await settle()
    await fireEvent.click(firstAction(container))
    await settle()
    expect(writes(fetchMock).map((write) => write.body)).toEqual([{ answers: ['1'] }])
    expect(firstAction(container)).toBe(pressed)
    expect(checked(container)).toEqual([true, false, false])
  })

  it('has the withdrawal as the last button, after the end', async () => {
    serve(result({ mine: ['1'], canEnd: true }))
    const { container } = await mount()
    expect(buttons(container)).toEqual(['Stimme ändern', 'Umfrage beenden', 'Stimme zurückziehen'])
  })

  it('withdraws the vote with an empty list', async () => {
    const fetchMock = serve(result({ mine: ['1'] }), async () => ok(result({ counts: [1, 1, 0], voters: 2 })))
    const { container } = await mount()
    await press(container, 'Stimme zurückziehen')
    expect(writes(fetchMock)).toEqual([{ url: `${URL_OF}/vote`, method: 'PUT', body: { answers: [] } }])
    expect(checked(container)).toEqual([false, false, false])
    expect(buttons(container)).toEqual(['Abstimmen'])
  })

  it('leaves nothing chosen after a withdrawal, also with a choice that was not sent', async () => {
    serve(result({ mine: ['1'] }), async () => ok(result()))
    const { container } = await mount()
    await choose(container, 1)
    await press(container, 'Stimme zurückziehen')
    expect(checked(container)).toEqual([false, false, false])
  })

  it.each([
    ['another answer', [1], [false, true, false]],
    ['the withdrawn answer again', [1, 0], [true, false, false]],
  ])('keeps a choice made while a withdrawal runs: %s', async (_, picks, expected) => {
    const pending = deferred()
    serve(result({ mine: ['1'] }), () => pending.promise)
    const { container } = await mount()
    await press(container, 'Stimme zurückziehen')
    for (const index of picks) await choose(container, index)
    pending.resolve(ok(result()))
    await settle()
    expect(checked(container)).toEqual(expected)
    expect(inactive(container, 'Abstimmen')).toBe(false)
  })

  it('loads again at once when the answer of the vote holds no result', async () => {
    let answers = result()
    const fetchMock = serve(async () => ok(answers), async () => {
      answers = result({ counts: [3, 1, 0], voters: 4, mine: ['1'] })
      return ok(null)
    })
    const { container } = await mount()
    await choose(container, 0)
    await press(container, 'Abstimmen')
    expect(loads(fetchMock)).toHaveLength(2)
    expect(counts(container)).toEqual(['3 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(checked(container)).toEqual([true, false, false])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('sends one request for two quick clicks', async () => {
    const pending = deferred()
    const fetchMock = serve(result(), () => pending.promise)
    const { container } = await mount()
    await choose(container, 0)
    const vote = button(container, 'Abstimmen')
    vote.click()
    vote.click()
    await settle()
    expect(writes(fetchMock)).toHaveLength(1)
    pending.resolve(ok(result({ mine: ['1'] })))
    await settle()
    expect(buttons(container)).toEqual(['Stimme ändern', 'Stimme zurückziehen'])
    expect(inactive(container, 'Stimme ändern')).toBe(true)
  })

  it('does not let a load that was asked before the vote replace the result of the vote', async () => {
    const slow = deferred()
    let calls = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fetchMock = serve(
      async () => (++calls === 2 ? slow.promise : ok(result())),
      async () => ok(result({ counts: [3, 1, 0], voters: 4, mine: ['1'] })),
    )
    const { container, rerender } = await mount()
    await rerender({ refresh: 1 })
    await vi.advanceTimersByTimeAsync(2600)
    await choose(container, 0)
    await press(container, 'Abstimmen')
    slow.resolve(ok(result()))
    await settle()
    expect(counts(container)).toEqual(['3 Stimmen', '1 Stimme', '0 Stimmen'])
    // what that load was asked for is asked again
    await vi.advanceTimersByTimeAsync(2600)
    expect(loads(fetchMock)).toHaveLength(3)
  })

  it.each([
    ['poll_ended', 409, 'Diese Umfrage ist schon beendet.'],
    ['rate_limited', 429, 'Bitte warte einen Moment und versuche es dann erneut.'],
    ['forbidden', 403, 'Das darfst du in diesem Raum nicht.'],
    ['not_found', 404, 'Diese Umfrage gibt es nicht mehr.'],
    ['chat_unavailable', 503, 'Der Chat ist gerade nicht erreichbar. Bitte versuche es später erneut.'],
    ['invalid_request', 400, 'Diese Auswahl ist nicht möglich.'],
    ['something_else', 500, 'Das hat nicht geklappt. Bitte versuche es erneut.'],
  ])('names the failure %s and keeps the choice', async (code, status, message) => {
    const fetchMock = serve(result(), async () => failed(status, code))
    const { container } = await mount()
    await choose(container, 2)
    await press(container, 'Abstimmen')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(message)
    expect(checked(container)).toEqual([false, false, true])
    expect(loads(fetchMock)).toHaveLength(code === 'poll_ended' ? 2 : 1)
  })

  it('names a lost connection and keeps the choice', async () => {
    serve(result(), async () => { throw new Error('offline') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = await mount()
    await choose(container, 2)
    await press(container, 'Abstimmen')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Das hat nicht geklappt. Bitte versuche es erneut.')
    expect(checked(container)).toEqual([false, false, true])
    expect(button(container, 'Abstimmen').getAttribute('aria-disabled')).toBe('false')
  })

  it('keeps the focus in the card when the pressed button is gone', async () => {
    serve(result(), async () => ok(result({ mine: ['1'] })))
    const { container } = await mount()
    await choose(container, 0)
    button(container, 'Abstimmen').focus()
    await press(container, 'Abstimmen')
    expect(container.querySelector('.poll')!.contains(document.activeElement)).toBe(true)
  })
})

describe('poll card: ending', () => {
  it('offers the end only to who created the poll', async () => {
    serve(result({ canEnd: false }))
    const other = await mount()
    expect(buttons(other.container)).not.toContain('Umfrage beenden')
    other.unmount()

    serve(result({ canEnd: true }))
    const creator = await mount()
    expect(buttons(creator.container)).toContain('Umfrage beenden')
  })

  it('offers no end in an archived room', async () => {
    serve(result({ canEnd: true }))
    const { container } = await mount({ readonly: true })
    expect(buttons(container)).toEqual([])
  })

  it('asks before it ends, and cancel sends nothing', async () => {
    const fetchMock = serve(result({ canEnd: true }))
    const { container } = await mount()
    const ask = button(container, 'Umfrage beenden')
    ask.focus()
    await press(container, 'Umfrage beenden')
    expect(text(container)).toContain('Umfrage jetzt beenden? Danach kann niemand mehr abstimmen.')
    expect(buttons(container)).toEqual(['Abstimmen', 'Abbrechen', 'Umfrage beenden'])
    // the same button, with the focus still on it, now closes the question
    expect(button(container, 'Abbrechen')).toBe(ask)
    expect(document.activeElement).toBe(ask)
    expect(description(ask)).toEqual(['Umfrage jetzt beenden? Danach kann niemand mehr abstimmen.'])
    // the question may lie over the answers, so they cannot be reached until it is closed
    expect(container.querySelector('fieldset')!.inert).toBe(true)
    await press(container, 'Abbrechen')
    expect(writes(fetchMock)).toEqual([])
    expect(text(container)).not.toContain('Umfrage jetzt beenden?')
    expect(button(container, 'Umfrage beenden')).toBe(ask)
    expect(ask.hasAttribute('aria-describedby')).toBe(false)
    expect(container.querySelector('fieldset')!.inert).toBe(false)
  })

  it('takes no vote, change or withdrawal while it asks about the end', async () => {
    const fetchMock = serve(result({ mine: ['1'], canEnd: true }))
    const { container } = await mount()
    await choose(container, 1)
    await press(container, 'Umfrage beenden')
    expect(inactive(container, 'Stimme ändern')).toBe(true)
    expect(inactive(container, 'Stimme zurückziehen')).toBe(true)
    await press(container, 'Stimme ändern')
    await press(container, 'Stimme zurückziehen')
    expect(writes(fetchMock)).toEqual([])
    await press(container, 'Abbrechen')
    expect(inactive(container, 'Stimme ändern')).toBe(false)
    expect(inactive(container, 'Stimme zurückziehen')).toBe(false)
  })

  it('ends after the confirmation, once for two quick clicks', async () => {
    const pending = deferred()
    const fetchMock = serve(result({ canEnd: true }), () => pending.promise)
    const { container } = await mount()
    await press(container, 'Umfrage beenden')
    const confirm = button(container, 'Umfrage beenden')
    confirm.click()
    confirm.click()
    await settle()
    expect(writes(fetchMock)).toEqual([{ url: `${URL_OF}/end`, method: 'POST', body: undefined }])
    pending.resolve(ok(result({ ended: true })))
    await settle()
    expect(text(container)).toContain('Beendet')
    expect(buttons(container)).toEqual([])
    expect(inputs(container)).toEqual([])
  })

  it('names the failure of an end and keeps the confirm step', async () => {
    serve(result({ canEnd: true }), async () => failed(429, 'rate_limited'))
    const { container } = await mount()
    await press(container, 'Umfrage beenden')
    await press(container, 'Umfrage beenden')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Bitte warte einen Moment und versuche es dann erneut.')
    expect(buttons(container)).toEqual(['Abstimmen', 'Abbrechen', 'Umfrage beenden'])
  })
})

describe('poll card: loading', () => {
  it.each([
    [503, 'chat_unavailable'],
    [429, 'rate_limited'],
    [404, 'not_found'],
  ])('says that a load failed (%i) and tries again on the button', async (status, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let answer = failed(status, code)
    const fetchMock = serve(async () => answer)
    const { container } = await mount()
    expect(text(container)).toContain(LOAD_FAILED)
    expect(text(container)).toContain(BINDING)
    expect(rows(container)).toHaveLength(3)
    // no empty row is kept for buttons that cannot come
    expect([...container.querySelectorAll('.poll-actions')].map((row) => row.getAttribute('role'))).toEqual(['status'])
    expect(toast.error).not.toHaveBeenCalled()

    answer = ok(result())
    await press(container, RETRY)
    expect(loads(fetchMock)).toHaveLength(2)
    expect(text(container)).not.toContain(LOAD_FAILED)
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
  })

  it('keeps a choice that was not sent when the result changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let answers = result({ mine: ['1'] })
    serve(async () => ok(answers))
    const { container, rerender } = await mount()
    await choose(container, 2)
    answers = result({ counts: [5, 1, 0], voters: 6, mine: ['1'] })
    await rerender({ refresh: 1 })
    await vi.advanceTimersByTimeAsync(2600)
    await settle()
    expect(counts(container)).toEqual(['5 Stimmen', '1 Stimme', '0 Stimmen'])
    expect(checked(container)).toEqual([false, false, true])
    expect(inactive(container, 'Stimme ändern')).toBe(false)
  })

  it.each([
    [0, 1500],
    [0.999, 2499],
  ])('joins the changes of one wait (random %f: %i ms)', async (random, wait) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(Math, 'random').mockReturnValue(random)
    const fetchMock = serve()
    const { rerender } = await mount()
    await rerender({ refresh: 1 })
    await vi.advanceTimersByTimeAsync(700)
    await rerender({ refresh: 2 })
    await rerender({ refresh: 3 })
    await vi.advanceTimersByTimeAsync(wait - 700 - 2)
    expect(loads(fetchMock)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(4)
    expect(loads(fetchMock)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(loads(fetchMock)).toHaveLength(2)

    await rerender({ refresh: 4 })
    await vi.advanceTimersByTimeAsync(2600)
    expect(loads(fetchMock)).toHaveLength(3)
  })

  it('asks nothing after it is gone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fetchMock = serve()
    const { rerender, unmount } = await mount()
    await rerender({ refresh: 1 })
    unmount()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(loads(fetchMock)).toHaveLength(1)
  })

  it('says at its end that a refresh failed, keeps the result, and leaves the room of the line after a press', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(52)
    let answer = ok(result({ mine: ['1'] }))
    serve(async () => answer)
    const { container, rerender } = await mount()
    const refresh = async (n: number) => {
      await rerender({ refresh: n })
      await vi.advanceTimersByTimeAsync(2500)
      await settle()
    }
    const last = () => container.querySelector('.poll')!.lastElementChild!
    const room = () => container.querySelector<HTMLElement>('.poll-room')?.style.height

    answer = failed(429, 'rate_limited')
    await refresh(1)
    expect(last().getAttribute('role')).toBe('status')
    expect(last().textContent).toContain(LOAD_FAILED)
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])

    answer = ok(result({ mine: ['1'] }))
    await press(container, RETRY)
    expect(text(container)).not.toContain(LOAD_FAILED)
    expect(room()).toBe('52px')

    // a result that comes by itself takes the room back
    await refresh(2)
    expect(room()).toBeUndefined()
  })

  it('says nothing about an older load that fails after a newer one was shown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const older = deferred()
    let calls = 0
    serve(async () => (++calls === 1 ? older.promise : ok(result({ counts: [9, 1, 0], voters: 10 }))))
    const { container, rerender } = await mount()
    await rerender({ refresh: 1 })
    await vi.advanceTimersByTimeAsync(2600)
    await settle()
    older.resolve(failed(503, 'chat_unavailable'))
    await settle()
    expect(text(container)).not.toContain(LOAD_FAILED)
    expect(counts(container)).toEqual(['9 Stimmen', '1 Stimme', '0 Stimmen'])
  })

  it('shows no failure while a hidden poll waits for the answer of the archived room', async () => {
    const archived = deferred()
    let calls = 0
    serve(async () => (++calls === 1 ? ok(result({ hidden: true })) : archived.promise))
    const { container, rerender } = await mount({ poll: { ...POLL, hidden: true } })
    await rerender({ readonly: true })
    await settle()
    expect(calls).toBe(2)
    expect(text(container)).not.toContain(LOAD_FAILED)
    archived.resolve(ok(result()))
    await settle()
    expect(counts(container)).toEqual(['2 Stimmen', '1 Stimme', '0 Stimmen'])
  })

  it('never replaces a newer answer with an older one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const older = deferred()
    const newer = deferred()
    let calls = 0
    serve(async () => (++calls === 1 ? older.promise : newer.promise))
    const { container, rerender } = await mount()
    await rerender({ refresh: 1 })
    await vi.advanceTimersByTimeAsync(2600)
    newer.resolve(ok(result({ counts: [9, 1, 0], voters: 10 })))
    await settle()
    older.resolve(ok(result()))
    await settle()
    expect(counts(container)).toEqual(['9 Stimmen', '1 Stimme', '0 Stimmen'])
  })
})

describe('poll card: a poll with an end date', () => {
  const DUE = new Date(2027, 0, 10, 14, 5).getTime()
  const DAY = 86_400_000
  const DATED: PollInfo = { ...POLL, endsAt: DUE }
  // As a person reads it, in their own zone.
  const DUE_TEXT = '10.01.2027, 14:05'
  const open = (endsIn: number): PollResult => ({ ...result(), endsIn })
  const over = (endedAt = DUE): PollResult => ({ ...result({ ended: true }), endedAt })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    // The wait before a request has a random part.
    vi.spyOn(Math, 'random').mockReturnValue(0)
  })

  const after = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await settle()
  }

  it('says when it ends while it runs', async () => {
    serve(open(60_000))
    const { container } = await mount({ poll: DATED })

    expect(text(container)).toContain(`Endet am ${DUE_TEXT}`)
    expect(text(container)).not.toContain('Beendet')
  })

  it('says when it ended, by the result and not by the date of the poll', async () => {
    serve(over(new Date(2027, 0, 9, 8, 30).getTime()))
    const { container } = await mount({ poll: DATED })

    expect(text(container)).toContain('Beendet am 09.01.2027, 08:30')
    expect(text(container)).not.toContain('Endet am')
    expect(inputs(container)).toHaveLength(0)
  })

  it.each([['open', result()], ['ended', result({ ended: true })]])('shows no date on an %s poll without one', async (_name, shown) => {
    serve(shown)
    const { container } = await mount()

    expect(text(container)).not.toMatch(/Endet am|Beendet am/)
  })

  it('asks again once the time the server named has passed, and then shows the end', async () => {
    let answer = open(10_000)
    const fetchMock = serve(async () => ok(answer))
    const { container } = await mount({ poll: DATED })
    answer = over()

    await after(10_000)
    expect(loads(fetchMock)).toHaveLength(1)
    await after(1_500)

    expect(loads(fetchMock)).toHaveLength(2)
    expect(text(container)).toContain(`Beendet am ${DUE_TEXT}`)
    await after(DAY)
    expect(loads(fetchMock)).toHaveLength(2)
  })

  it('waits longer than one timer of a browser can', async () => {
    const fetchMock = serve(open(30 * DAY))
    await mount({ poll: DATED })

    await after(25 * DAY)
    expect(loads(fetchMock)).toHaveLength(1)
    await after(5 * DAY + 1_500)
    expect(loads(fetchMock)).toHaveLength(2)
  })

  it.each([['far behind', -900 * DAY], ['far ahead', 900 * DAY]])(
    'goes by the time span of the server when the clock of the browser is %s',
    async (_name, off) => {
      vi.setSystemTime(DUE + off)
      const fetchMock = serve(open(10_000))
      const { container } = await mount({ poll: DATED })

      await after(11_000)
      expect(loads(fetchMock)).toHaveLength(1)
      expect(text(container)).toContain('Endet am')
      await after(500)
      expect(loads(fetchMock)).toHaveLength(2)
    },
  )

  it('asks again after the next time span while the server still says open', async () => {
    let answer = open(10_000)
    const fetchMock = serve(async () => ok(answer))
    await mount({ poll: DATED })
    answer = open(0)

    await after(11_500)
    expect(loads(fetchMock)).toHaveLength(2)
    await after(1_499)
    expect(loads(fetchMock)).toHaveLength(2)
    await after(1)
    expect(loads(fetchMock)).toHaveLength(3)
  })

  it('asks no more once the card is gone', async () => {
    const fetchMock = serve(open(10_000))
    const { unmount } = await mount({ poll: DATED })

    unmount()
    await after(DAY)

    expect(loads(fetchMock)).toHaveLength(1)
  })

  it('leaves no timer for the end behind when the card goes', async () => {
    serve(open(10_000))
    const { unmount } = await mount({ poll: DATED })
    expect(vi.getTimerCount()).toBe(1)

    unmount()

    expect(vi.getTimerCount()).toBe(0)
  })

  it('drops the timer of an earlier result when a later one arrives', async () => {
    let answer = open(10_000)
    const fetchMock = serve(async () => ok(answer))
    const { rerender } = await mount({ poll: DATED })
    answer = open(DAY)

    await rerender({ refresh: 1 })
    await after(1_500)
    expect(loads(fetchMock)).toHaveLength(2)
    await after(60_000)

    expect(loads(fetchMock)).toHaveLength(2)
  })

  it('asks once more when the request at the end date fails, and then shows the end', async () => {
    let answer: () => Promise<Answer> = async () => ok(open(10_000))
    const fetchMock = serve(() => answer())
    const { container } = await mount({ poll: DATED })
    answer = async () => failed(502, 'chat_unavailable')
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await after(11_500)
    expect(loads(fetchMock)).toHaveLength(2)
    answer = async () => ok(over())
    await after(1_500)

    expect(loads(fetchMock)).toHaveLength(3)
    expect(text(container)).toContain(`Beendet am ${DUE_TEXT}`)
  })

  it('asks no third time when the repeated request fails too', async () => {
    let answer: () => Promise<Answer> = async () => ok(open(10_000))
    const fetchMock = serve(() => answer())
    await mount({ poll: DATED })
    answer = async () => failed(502, 'chat_unavailable')
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await after(13_000)
    expect(loads(fetchMock)).toHaveLength(3)
    await after(DAY)

    expect(loads(fetchMock)).toHaveLength(3)
  })
})
