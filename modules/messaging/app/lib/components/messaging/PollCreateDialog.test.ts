// The dialog that creates a chat poll: its fields and rules, what it sends and what stays when that fails.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { tick } from 'svelte'
import PollCreateDialog from './PollCreateDialog.svelte'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))

const ROOM = '!vorstand:matrix.test'
const OTHER_ROOM = '!finanzen:matrix.test'

const BINDING = 'Stimmungsbild, kein Beschluss. Die Chatdaten enthalten, wer wie abgestimmt hat.'
const HIDDEN_HINT = 'Das Ergebnis erscheint auch, wenn der Raum archiviert wird. Die Chatdaten halten die Stimmen trotzdem fest.'
const VOTERS_HINT =
  'Hilft beim Finden eines Termins. Alle in diesem Raum sehen dann die Namen. Das lässt sich nach dem Erstellen nicht mehr ändern.'

type Answer = { ok: boolean; status: number; json: () => Promise<unknown> }
const created: Answer = { ok: true, status: 200, json: async () => ({ success: true, data: { eventId: '$poll:matrix.test' } }) }
const refused = (status: number, error: string): Answer => ({ ok: false, status, json: async () => ({ success: false, error }) })

// The dialog also asks what the room allows (PollCreateDialog.meeting.test.ts). The stubs here answer that
// apart, so that they see the create requests alone.
const noCommittee: Answer = { ok: true, status: 200, json: async () => ({ success: true, data: { meeting: { possible: false, reason: 'no_committee' } } }) }
const stubPosts = (posted: (url: string, init?: RequestInit) => Promise<Answer>) =>
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (init?.method ? posted(url, init) : Promise.resolve(noCommittee)))

function serve(answer: () => Promise<Answer> = async () => created) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer())
  stubPosts(fetchMock)
  return fetchMock
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 0))
    await tick()
  }
}

async function open(roomId: string | null = ROOM) {
  const onClose = vi.fn()
  const view = render(PollCreateDialog, { props: { roomId, onClose } })
  await flush()
  const reopen = async (next: string | null) => {
    await view.rerender({ roomId: next, onClose })
    await flush()
  }
  return { ...view, onClose, reopen }
}

const question = () => screen.getByRole('textbox', { name: /^(Frage|Question)$/ }) as HTMLInputElement
const answers = () => screen.getByRole('textbox', { name: /^(Antworten|Answers)$/ }) as HTMLTextAreaElement
const several = () => screen.getByRole('checkbox', { name: 'Mehrere Antworten erlauben' }) as HTMLInputElement
const hidden = () => screen.getByRole('checkbox', { name: 'Ergebnis erst nach dem Ende zeigen' }) as HTMLInputElement
const showVoters = () => screen.getByRole('checkbox', { name: 'Zeigen, wer wofür gestimmt hat' }) as HTMLInputElement
const createButton = () => screen.getByRole('button', { name: /^(Erstellen|Create)$/ })
const cancelButton = () => screen.getByRole('button', { name: /^(Abbrechen|Cancel)$/ })
const boxes = () => screen.getAllByRole('checkbox') as HTMLInputElement[]

/** The texts a control is described by. */
const description = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? `missing ${id}`)

async function fill(asked: string, lines: string) {
  await fireEvent.input(question(), { target: { value: asked } })
  await fireEvent.input(answers(), { target: { value: lines } })
}
async function submit() {
  await fireEvent.click(createButton())
  await flush()
}
const sent = (fetchMock: ReturnType<typeof serve>, call = 0) => JSON.parse(fetchMock.mock.calls[call]![1]!.body as string)
const lines = (count: number) => Array.from({ length: count }, (_, i) => `Antwort ${i + 1}`).join('\n')

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.documentElement.lang = ''
})

describe('create a poll: the dialog', () => {
  it('is not there without a room', async () => {
    await open(null)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('has a question, answers and three choices that are off', async () => {
    await open()

    expect(screen.getByRole('dialog', { name: 'Umfrage erstellen' })).toBeInTheDocument()
    expect(question().value).toBe('')
    expect(question().getAttribute('maxlength')).toBe('300')
    expect(answers().value).toBe('')
    expect(description(answers())).toEqual(['Eine Antwort pro Zeile, 2 bis 20.'])
    expect(boxes()).toEqual([several(), hidden(), showVoters()])
    expect(boxes().map((box) => box.checked)).toEqual([false, false, false])
    expect(screen.getByRole('dialog').textContent).toContain(BINDING)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ties each hint to its choice', async () => {
    await open()

    expect(description(hidden())).toEqual([HIDDEN_HINT])
    expect(description(showVoters())).toEqual([VOTERS_HINT])
    expect(description(several())).toEqual([])
  })

  it('never calls a poll anonymous or secret', async () => {
    for (const lang of ['de', 'en']) {
      document.documentElement.lang = lang
      await open()
      expect(screen.getByRole('dialog').textContent).not.toMatch(/anonym|geheim|secret/i)
      cleanup()
    }
  })

  it('speaks English on an English page', async () => {
    document.documentElement.lang = 'en'
    await open()

    expect(screen.getByRole('dialog', { name: 'Create poll' })).toBeInTheDocument()
    expect(description(screen.getByRole('checkbox', { name: 'Show who voted for what' }))).toEqual([
      'Helps to find a date. Everyone in this room then sees the names. This cannot be changed after the poll is created.',
    ])
    expect(screen.getByRole('checkbox', { name: 'Allow several answers' })).toBeInTheDocument()
    expect(description(screen.getByRole('checkbox', { name: 'Show the result only after the end' }))).toEqual([
      'The result also appears when the room is archived. The chat data still records the votes.',
    ])
    expect(screen.getByRole('dialog').textContent).toContain('Opinion poll, not a resolution.')
    expect(createButton()).toHaveTextContent('Create')
    expect(cancelButton()).toHaveTextContent('Cancel')
  })
})

describe('create a poll: what it sends', () => {
  it('posts the trimmed question and one answer per line, without the empty lines', async () => {
    const fetchMock = serve()
    await open()

    await fill('  Wann treffen wir uns?  ', '\n  Montag \n\n   \nDienstag\n')
    await submit()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/messages/rooms/${encodeURIComponent(ROOM)}/polls`)
    expect(fetchMock.mock.calls[0]![1]!.method).toBe('POST')
    expect(sent(fetchMock)).toEqual({
      question: 'Wann treffen wir uns?',
      answers: ['Montag', 'Dienstag'],
      several: false,
      hidden: false,
      showVoters: false,
      sendId: expect.any(String),
      firstTry: true,
    })
  })

  it.each([
    ['several', several, { several: true, hidden: false, showVoters: false }],
    ['a hidden result', hidden, { several: false, hidden: true, showVoters: false }],
    ['names', showVoters, { several: false, hidden: false, showVoters: true }],
  ])('sends the choice of %s alone', async (_, box, chosen) => {
    const fetchMock = serve()
    await open()

    await fill('Wann?', 'Montag\nDienstag')
    await fireEvent.click(box())
    await submit()

    expect(sent(fetchMock)).toEqual({ question: 'Wann?', answers: ['Montag', 'Dienstag'], ...chosen, sendId: expect.any(String), firstTry: true })
  })

  it('sends a hidden result together with names when both are chosen', async () => {
    const fetchMock = serve()
    await open()

    await fill('Wann?', 'Montag\nDienstag')
    await fireEvent.click(hidden())
    await fireEvent.click(showVoters())
    await submit()

    expect(sent(fetchMock)).toMatchObject({ hidden: true, showVoters: true })
  })

  it('closes after success, and the next poll starts empty and without names', async () => {
    const fetchMock = serve()
    const { onClose, reopen } = await open()

    await fill('Wann?', 'Montag\nDienstag')
    await fireEvent.click(several())
    await fireEvent.click(showVoters())
    await submit()
    expect(onClose).toHaveBeenCalledTimes(1)
    await reopen(null)
    await reopen(ROOM)

    expect([question().value, answers().value]).toEqual(['', ''])
    expect(boxes().map((box) => box.checked)).toEqual([false, false, false])
    await fill('Wo?', 'Hier\nDort')
    await submit()
    expect(sent(fetchMock, 1)).toEqual({ question: 'Wo?', answers: ['Hier', 'Dort'], several: false, hidden: false, showVoters: false, sendId: expect.any(String), firstTry: true })
  })

  it('makes one poll from two quick clicks', async () => {
    let finish!: (answer: Answer) => void
    const fetchMock = serve(() => new Promise<Answer>((resolve) => { finish = resolve }))
    const { onClose } = await open()

    await fill('Wann?', 'Montag\nDienstag')
    createButton().click()
    createButton().click()
    await flush()
    await fireEvent.submit(question().closest('form')!)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    // inactive, but not disabled: the focus stays on the button
    expect(createButton().getAttribute('aria-disabled')).toBe('true')
    expect((createButton() as HTMLButtonElement).disabled).toBe(false)

    finish(created)
    await flush()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('cannot be closed while the request runs', async () => {
    let finish!: (answer: Answer) => void
    serve(() => new Promise<Answer>((resolve) => { finish = resolve }))
    const { onClose } = await open()

    await fill('Wann?', 'Montag\nDienstag')
    await submit()
    await fireEvent.click(cancelButton())
    await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await fireEvent.click(screen.getByRole('button', { name: 'Dialog schließen' }))
    expect(onClose).not.toHaveBeenCalled()

    finish(refused(503, 'chat_unavailable'))
    await flush()
    await fireEvent.click(cancelButton())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('sends to the room it was opened for', async () => {
    const fetchMock = serve()
    await open(OTHER_ROOM)

    await fill('Wann?', 'Montag\nDienstag')
    await submit()

    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/messages/rooms/${encodeURIComponent(OTHER_ROOM)}/polls`)
  })
})

describe('create a poll: the rules', () => {
  it.each([
    ['no answer', '', 'Gib mindestens 2 Antworten ein, eine pro Zeile.'],
    ['one answer', 'Montag\n   \n', 'Gib mindestens 2 Antworten ein, eine pro Zeile.'],
    ['21 answers', lines(21), 'Höchstens 20 Antworten. Eingegeben sind 21.'],
    ['an answer of 201 characters', `Montag\n${'x'.repeat(201)}`, 'Antwort 2 ist länger als 200 Zeichen.'],
    ['a repeated answer', 'Montag\nDienstag\n Montag \nMittwoch', 'Mehrfach genannt: Montag'],
    ['two repeated answers', 'Montag\nDienstag\nMontag\nDienstag\nMontag', 'Mehrfach genannt: Montag, Dienstag'],
  ])('refuses %s, says so at the answers and sends nothing', async (_, entered, message) => {
    const fetchMock = serve()
    await open()

    await fill('Wann?', entered)
    await submit()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(description(answers())).toEqual(['Eine Antwort pro Zeile, 2 bis 20.', message])
    expect(answers().getAttribute('aria-invalid')).toBe('true')
    expect(question().getAttribute('aria-invalid')).toBeNull()
    expect(document.activeElement).toBe(answers())
  })

  it('refuses a missing question and says so at its field', async () => {
    const fetchMock = serve()
    await open()

    await fill('   ', 'Montag\nDienstag')
    await submit()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(description(question())).toEqual(['Gib eine Frage ein.'])
    expect(question().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(question())
  })

  it('names both fields when both are wrong and goes to the question', async () => {
    const fetchMock = serve()
    await open()

    await submit()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(description(question())).toEqual(['Gib eine Frage ein.'])
    expect(description(answers())).toHaveLength(2)
    expect(document.activeElement).toBe(question())
  })

  it('takes the message away once the field is right', async () => {
    serve()
    await open()
    await fill('', 'Montag')
    await submit()

    await fill('Wann?', 'Montag\nDienstag')

    expect(description(question())).toEqual([])
    expect(description(answers())).toEqual(['Eine Antwort pro Zeile, 2 bis 20.'])
  })

  it.each([
    ['2 answers', 'Montag\nDienstag'],
    ['20 answers', lines(20)],
    ['an answer of 200 characters', `Montag\n  ${'x'.repeat(200)}  `],
    ['20 answers and empty lines', `\n${lines(20)}\n\n`],
  ])('takes %s', async (_, entered) => {
    const fetchMock = serve()
    await open()

    await fill('Wann?', entered)
    await submit()

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('create a poll: when it fails', () => {
  // Only a clear refusal (4xx) says that there is no poll. After anything else it may exist.
  const UNCLEAR = 'Der Chat hat nicht klar geantwortet. Die Umfrage wurde vielleicht trotzdem angelegt. Du kannst sie unverändert noch einmal erstellen, doppelt erscheint sie dann nicht.'
  const CASES: [string, () => Promise<Answer>, string][] = [
    ['rate_limited', async () => refused(429, 'rate_limited'), 'Bitte warte einen Moment und versuche es dann erneut.'],
    ['forbidden', async () => refused(403, 'forbidden'), 'Das darfst du in diesem Raum nicht.'],
    ['chat_unavailable', async () => refused(503, 'chat_unavailable'), UNCLEAR],
    ['invalid_request', async () => refused(400, 'invalid_request'), 'Diese Umfrage wurde nicht angenommen. Prüfe Frage und Antworten.'],
    ['another code', async () => refused(401, 'Unauthenticated'), 'Das hat nicht geklappt. Bitte versuche es erneut.'],
    ['an answer that is no JSON', async () => ({ ok: false, status: 502, json: async () => { throw new Error('no json') } }), UNCLEAR],
    ['a success without a body', async () => ({ ok: true, status: 200, json: async () => { throw new Error('cut off') } }), UNCLEAR],
    ['no answer at all', async () => { throw new Error('offline') }, UNCLEAR],
  ]

  it.each(CASES)('stays open with all input and says what happened: %s', async (_, answer, message) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = serve(answer)
    const { onClose } = await open()

    await fill('Wann treffen wir uns?', 'Montag\nDienstag')
    await fireEvent.click(showVoters())
    await submit()

    expect(screen.getByRole('alert').textContent?.trim()).toBe(message)
    expect(onClose).not.toHaveBeenCalled()
    expect([question().value, answers().value, showVoters().checked]).toEqual(['Wann treffen wir uns?', 'Montag\nDienstag', true])
    expect(createButton().getAttribute('aria-disabled')).not.toBe('true')
    // neither the question nor an answer goes into the log
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/Wann|Montag|Dienstag/)

    await submit()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('takes the message away while it tries again and after closing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let failing = true
    serve(async () => (failing ? refused(503, 'chat_unavailable') : created))
    const { reopen } = await open()
    await fill('Wann?', 'Montag\nDienstag')
    await submit()

    await reopen(null)
    await reopen(ROOM)
    expect(screen.queryByRole('alert')).toBeNull()

    await submit()
    failing = false
    await submit()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('create a poll: sending it again', () => {
  const unclear = async () => refused(503, 'chat_unavailable')
  const id = (fetchMock: ReturnType<typeof serve>, call: number) => sent(fetchMock, call).sendId as string

  async function failed() {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let answer: () => Promise<Answer> = unclear
    const fetchMock = serve(() => answer())
    const view = await open()
    await fill('Wann?', 'Montag\nDienstag')
    await submit()
    return { ...view, fetchMock, succeed: () => (answer = async () => created) }
  }

  it('keeps the key while nothing is changed, also over closing', async () => {
    const { fetchMock, reopen } = await failed()

    await reopen(null)
    await reopen(ROOM)
    await submit()

    expect(id(fetchMock, 0)).toMatch(/^[0-9a-f-]{36}$/)
    // Only the first try says that it is one: the server then has nothing to look for.
    expect(sent(fetchMock, 0).firstTry).toBe(true)
    expect(sent(fetchMock, 1)).toEqual({ ...sent(fetchMock, 0), firstTry: false })
  })

  it.each<[string, () => Promise<unknown>]>([
    ['the question', () => fireEvent.input(question(), { target: { value: 'Wo?' } })],
    ['the answers', () => fireEvent.input(answers(), { target: { value: 'Montag\nFreitag' } })],
    ['a choice', () => fireEvent.click(several())],
  ])('gets a new key after a change of %s', async (_what, change) => {
    const { fetchMock } = await failed()

    await change()
    await submit()

    expect(id(fetchMock, 1)).not.toBe(id(fetchMock, 0))
    expect(sent(fetchMock, 1).firstTry).toBe(true)
  })

  it('gets a new key after it was created, so that the same poll can be made twice', async () => {
    const { fetchMock, succeed } = await failed()
    succeed()
    await submit()

    await fill('Wann?', 'Montag\nDienstag')
    await submit()

    expect(id(fetchMock, 2)).not.toBe(id(fetchMock, 1))
  })

  it('gets a new key in another room', async () => {
    const { fetchMock, reopen } = await failed()

    await reopen(OTHER_ROOM)
    await reopen(ROOM)
    await fill('Wann?', 'Montag\nDienstag')
    await submit()

    expect(id(fetchMock, 1)).not.toBe(id(fetchMock, 0))
  })
})

// After a try without a clear answer the poll may stand in the room, whatever a later try is told.
const EARLIER =
  'Ein früherer Versuch blieb ohne klare Antwort: Die Umfrage steht vielleicht schon im Raum. Sieh dort nach, bevor du sie noch einmal erstellst.'

describe('create a poll: a refusal after an answer that was not clear', () => {
  const FORBIDDEN = 'Das darfst du in diesem Raum nicht.'
  const WAIT = 'Bitte warte einen Moment und versuche es dann erneut.'

  async function answering(...answers: (() => Promise<Answer>)[]) {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = serve(() => answers.shift()!())
    const view = await open()
    await fill('Wann?', 'Montag\nDienstag')
    await submit()
    return { ...view, fetchMock }
  }
  const alert = () => screen.getByRole('alert').textContent?.trim()

  it.each<[string, () => Promise<Answer>]>([
    ['a server error', async () => refused(503, 'chat_unavailable')],
    ['a success without a body', async () => ({ ok: true, status: 200, json: async () => { throw new Error('cut off') } })],
    ['no answer at all', async () => { throw new Error('offline') }],
  ])('says that the poll may exist when the next try is refused, after %s', async (_what, first) => {
    await answering(first, async () => refused(403, 'forbidden'))

    await submit()

    expect(alert()).toBe(`${FORBIDDEN} ${EARLIER}`)
  })

  it('goes on saying it for the same poll, also over closing', async () => {
    const limited = async () => refused(429, 'rate_limited')
    const { reopen } = await answering(async () => refused(503, 'chat_unavailable'), limited, limited)
    await submit()
    expect(alert()).toBe(`${WAIT} ${EARLIER}`)

    await reopen(null)
    await reopen(ROOM)
    await submit()

    expect(alert()).toBe(`${WAIT} ${EARLIER}`)
  })

  it('does not say it for a changed poll', async () => {
    await answering(async () => refused(503, 'chat_unavailable'), async () => refused(403, 'forbidden'))

    await fireEvent.input(question(), { target: { value: 'Wo?' } })
    await submit()

    expect(alert()).toBe(FORBIDDEN)
  })
})

describe('create a poll: closing without sending', () => {
  it('closes with Cancel and with Escape', async () => {
    const fetchMock = serve()
    const { onClose } = await open()

    await fireEvent.click(cancelButton())
    await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    expect(onClose).toHaveBeenCalledTimes(2)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps what was typed for the same room', async () => {
    const { reopen } = await open()
    await fill('Wann?', 'Montag')
    await fireEvent.click(showVoters())

    await reopen(null)
    await reopen(ROOM)

    expect([question().value, answers().value, showVoters().checked]).toEqual(['Wann?', 'Montag', true])
  })

  it('starts empty for another room', async () => {
    const { reopen } = await open()
    await fill('Wann?', 'Montag')
    await fireEvent.click(showVoters())

    await reopen(null)
    await reopen(OTHER_ROOM)

    expect([question().value, answers().value, showVoters().checked]).toEqual(['', '', false])
  })
})

describe('create a poll: no answer', () => {
  afterEach(() => vi.useRealTimers())

  it('gives up after 30 s, says that the poll may exist, and can then be closed', async () => {
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Answer>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        }),
    )
    stubPosts(fetchMock)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { onClose } = await open()
    await fill('Wann?', 'Montag\nDienstag')
    vi.useFakeTimers()

    await fireEvent.click(createButton())
    await vi.advanceTimersByTimeAsync(29_999)
    await fireEvent.click(cancelButton())
    expect([screen.queryByRole('alert'), onClose.mock.calls.length]).toEqual([null, 0])
    await vi.advanceTimersByTimeAsync(1)
    await tick()

    expect(screen.getByRole('alert').textContent).toContain('vielleicht trotzdem angelegt')
    await fireEvent.click(cancelButton())
    expect([fetchMock.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1])
  })
})

// On a low screen the line can stand below what the dialog shows.
describe('create a poll: a failure', () => {
  it('scrolls into view, again each time', async () => {
    const scrolled: Element[] = []
    HTMLElement.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    serve(async () => refused(503, 'chat_unavailable'))
    await open()
    await fill('Wann?', 'Montag\nDienstag')

    await submit()
    const first = screen.getByRole('alert')
    await submit()

    expect(scrolled).toEqual([first, screen.getByRole('alert')])
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })
})

describe('create a poll: the end date', () => {
  const LABEL = 'Ende (freiwillig)'
  const HINT = 'Dann endet die Umfrage von selbst. Andere Chat-Apps kennen das Datum nicht, Gremion zählt ihre späteren Stimmen nicht.'
  const INVALID = 'Das Ende muss in der Zukunft liegen, höchstens ein Jahr voraus.'
  const INCOMPLETE = 'Gib Tag und Uhrzeit an oder lass beides leer.'
  const field = () => screen.getByLabelText(LABEL) as HTMLInputElement
  const choose = async (value: string) => {
    await fireEvent.input(field(), { target: { value } })
  }
  const ready = () => fill('Wann?', 'Montag\nDienstag')

  it('is a field for day and time, empty, that says what other chat apps do', async () => {
    serve()
    await open()

    expect([field().type, field().value]).toEqual(['datetime-local', ''])
    expect(description(field())).toEqual([HINT])
  })

  it('sends the chosen time of the viewer’s zone as an instant', async () => {
    const fetchMock = serve()
    await open()
    await ready()
    await choose('2027-01-10T14:05')

    await submit()

    expect(sent(fetchMock).endsAt).toBe(new Date(2027, 0, 10, 14, 5).getTime())
  })

  it('sends no end without a choice', async () => {
    const fetchMock = serve()
    await open()
    await ready()

    await submit()

    expect(sent(fetchMock)).not.toHaveProperty('endsAt')
  })

  it('leaves it to the server whether the time will do, and says why it did not at the field', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = serve(async () => refused(400, 'invalid_end'))
    const { onClose } = await open()
    await ready()
    await choose('2001-01-01T10:00')

    await submit()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(description(field())).toEqual([HINT, INVALID])
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(field())
    expect(screen.queryByRole('alert')).toBeNull()
    expect([field().value, onClose.mock.calls.length]).toEqual(['2001-01-01T10:00', 0])

    await choose('2027-01-10T14:05')
    expect(description(field())).toEqual([HINT])
  })

  it('says besides the refused end that the poll may exist, after an answer that was not clear', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const answers = [refused(503, 'chat_unavailable'), refused(400, 'invalid_end')]
    serve(async () => answers.shift()!)
    await open()
    await ready()
    await choose('2027-01-10T14:05')
    await submit()

    await submit()

    expect(description(field())).toEqual([HINT, INVALID])
    expect(screen.getByRole('alert').textContent?.trim()).toBe(EARLIER)
    expect(document.activeElement).toBe(field())
  })

  it('sends nothing while only a day or only a time is filled in', async () => {
    const fetchMock = serve()
    await open()
    await ready()
    // What a browser reports for a half filled field: no value, and bad input.
    Object.defineProperty(field(), 'validity', { configurable: true, value: { badInput: true } })

    await submit()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(description(field())).toEqual([HINT, INCOMPLETE])
    expect(document.activeElement).toBe(field())
  })

  it('keeps the time for its room and starts empty in another', async () => {
    serve()
    const { reopen } = await open()
    await choose('2027-01-10T14:05')

    await reopen(null)
    await reopen(ROOM)
    expect(field().value).toBe('2027-01-10T14:05')

    await reopen(OTHER_ROOM)
    expect(field().value).toBe('')
  })
})
