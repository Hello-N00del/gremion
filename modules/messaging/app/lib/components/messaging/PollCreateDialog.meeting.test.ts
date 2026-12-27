// The dialog that creates a chat poll, for a poll whose winning date is entered into the calendar: the choice,
// its fields and rules, what it says before sending, what it sends and what stays when that fails.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { tick } from 'svelte'
import PollCreateDialog from './PollCreateDialog.svelte'
import { translate } from '$lib/i18n'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))

const ROOM = '!vorstand:matrix.test'
const OTHER_ROOM = '!finanzen:matrix.test'

const NOTHING = 'Nichts, nur ein Meinungsbild'
const ENTER = 'Termin in den Kalender eintragen'
const WHAT = (committee: string) =>
  `Nach dem Ende trägt Gremion den Termin mit den meisten Stimmen in den Kalender ein, als Termin von ${committee}. Bei Gleichstand gilt der frühere Termin. Es müssen mindestens 2 Personen abstimmen.`
const WHO_SEES = 'Titel, Ort und Zeit sehen im Kalender alle Angemeldeten, auch Gäste; bei einem nicht öffentlichen Gremium nur seine Mitglieder und die Administratoren.'
const NO_CONFIRM = 'Niemand bestätigt das noch einmal, und ändern lässt es sich nach dem Erstellen nicht.'
const ZONE_NOTE = 'Du gibst die Zeiten in deiner Zeitzone ein. Die Umfrage und der Kalender zeigen sie in deutscher Zeit.'
const TOO_CLOSE = 'Das Ende muss mindestens 2 Minuten vor dem ersten Termin liegen.'
const UNFIT = 'Jeder Termin muss in der Zukunft liegen. Prüfe auch das Jahr.'
const EARLIER =
  'Ein früherer Versuch blieb ohne klare Antwort: Die Umfrage steht vielleicht schon im Raum. Sieh dort nach, bevor du sie noch einmal erstellst.'
const HALF_MADE =
  'Die Umfrage ließ sich nicht fertig anlegen. Vielleicht steht sie trotzdem schon im Raum, dann ohne den Eintrag in den Kalender. Erstelle sie unverändert noch einmal: Dann wird das nachgeholt, und doppelt erscheint sie nicht.'
const DELETED = 'Die Umfrage aus einem früheren Versuch wurde gelöscht. Erstelle sie noch einmal, dann entsteht eine neue.'

const FIRST = '2027-01-12T18:00'
const SECOND = '2027-01-14T18:00'
const END = '2027-01-10T12:00'
const iso = (field: string) => new Date(field).toISOString()

type Answer = { ok: boolean; status: number; json: () => Promise<unknown> }
const ok = (data: unknown): Answer => ({ ok: true, status: 200, json: async () => ({ success: true, data }) })
const created = ok({ eventId: '$poll:matrix.test' })
const refused = (status: number, error: string): Answer => ({ ok: false, status, json: async () => ({ success: false, error }) })
const allowed = async () => ok({ meeting: { possible: true, committee: 'Finanzausschuss' } })

/** `posted` sees the create requests alone, `asked` the addresses the dialog asked what the room allows. */
function serve(answer: () => Promise<Answer> = async () => created, targets: (url: string) => Promise<Answer> = allowed) {
  const posted = vi.fn(async (_url: string, _init?: RequestInit) => answer())
  const asked = vi.fn(targets)
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (init?.method ? posted(url, init) : asked(url)))
  return { posted, asked }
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

const box = (name: string | RegExp) => screen.getByRole('textbox', { name }) as HTMLInputElement
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement
const checkbox = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
const button = (name: string) => screen.getByRole('button', { name })
const title = () => box('Titel des Termins')
const place = () => box('Ort (freiwillig)')
const minutes = () => screen.getByRole('spinbutton', { name: 'Dauer in Minuten' }) as HTMLInputElement
const row = (n: number) => screen.getByLabelText(`Termin ${n}`, { exact: true }) as HTMLInputElement
const rows = () => screen.queryAllByLabelText(/^Termin \d+$/) as HTMLInputElement[]
const end = () => screen.getByLabelText('Ende der Umfrage') as HTMLInputElement
const type = (field: Element, value: string) => fireEvent.input(field, { target: { value } })
const text = () => screen.getByRole('dialog').textContent!.replace(/\s+/g, ' ')
const alert = () => screen.getByRole('alert').textContent?.trim()

/** The texts a control is described by. */
const description = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? `missing ${id}`)

async function submit() {
  await fireEvent.click(button('Erstellen'))
  await flush()
}
async function choose() {
  await fireEvent.click(radio(ENTER))
  await flush()
}
/** A form that lacks nothing. */
async function fill() {
  await type(box('Frage'), 'Wann tagen wir?')
  await choose()
  await type(title(), 'Haushaltsrunde')
  await type(row(1), FIRST)
  await type(row(2), SECOND)
  await type(end(), END)
}
const sent = (posted: ReturnType<typeof serve>['posted'], call = 0) => JSON.parse(posted.mock.calls[call]![1]!.body as string)

beforeEach(() => {
  document.documentElement.lang = 'de'
  vi.stubEnv('TZ', 'Europe/Berlin')
  // the dates of these tests lie ahead of this day; timers stay real
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-25T12:00:00Z'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  document.documentElement.lang = ''
})

describe('create a poll: what happens with the result', () => {
  it('asks what the room allows and starts with nothing, the form as it is for any poll', async () => {
    const { asked } = serve()
    await open()

    expect(asked.mock.calls).toEqual([[`/api/messages/rooms/${encodeURIComponent(ROOM)}/polls/targets`]])
    expect(screen.getByRole('group', { name: 'Was soll mit dem Ergebnis passieren?' })).toBeInTheDocument()
    expect([radio(NOTHING).checked, radio(ENTER).checked, radio(ENTER).disabled]).toEqual([true, false, false])
    expect(box('Antworten')).toBeInTheDocument()
    expect(screen.getByLabelText('Ende (freiwillig)')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Titel des Termins' })).toBeNull()
    expect(text()).not.toContain(WHO_SEES)
  })

  it('asks nothing while it is closed', async () => {
    const { asked } = serve()
    await open(null)

    expect(asked).not.toHaveBeenCalled()
  })

  it.each([
    ['forbidden', 'Als Gast kannst du keinen Termin eintragen lassen.'],
    ['no_committee', 'Zu diesem Raum gehört kein Gremium.'],
    ['not_member', 'Du bist nicht Mitglied dieses Gremiums.'],
    ['module_off', 'Der Kalender ist ausgeschaltet.'],
  ])('shows the choice inactive with its reason: %s', async (reason, why) => {
    serve(undefined, async () => ok({ meeting: { possible: false, reason } }))
    await open()

    expect(radio(ENTER).disabled).toBe(true)
    expect(description(radio(ENTER))).toEqual([why])
    expect(radio(NOTHING).checked).toBe(true)
  })

  it('is inactive until the room has answered', async () => {
    serve(undefined, () => new Promise<Answer>(() => {}))
    await open()

    expect(radio(ENTER).disabled).toBe(true)
    expect(description(radio(ENTER))).toEqual(['Wird geprüft …'])
  })

  it.each<[string, () => Promise<Answer>]>([
    ['is refused', async () => refused(503, 'unavailable')],
    ['gets no answer', async () => { throw new Error('offline') }],
  ])('says that it cannot be checked where the question %s', async (_what, targets) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    serve(undefined, targets)
    await open()

    expect(radio(ENTER).disabled).toBe(true)
    expect(description(radio(ENTER))).toEqual(['Das lässt sich gerade nicht prüfen.'])
  })

  it('does not take the answer about one room for another', async () => {
    let answerFirst!: (answer: Answer) => void
    serve(undefined, (url) =>
      url.includes('vorstand')
        ? new Promise<Answer>((resolve) => { answerFirst = resolve })
        : Promise.resolve(ok({ meeting: { possible: false, reason: 'no_committee' } })),
    )
    const { reopen } = await open()

    await reopen(OTHER_ROOM)
    answerFirst(await allowed())
    await flush()

    expect(radio(ENTER).disabled).toBe(true)
    expect(description(radio(ENTER))).toEqual(['Zu diesem Raum gehört kein Gremium.'])
  })
})

describe('create a date poll: the form', () => {
  it('has a title that is not taken from the question, two dates, an hour and a place', async () => {
    serve()
    await open()
    await type(box('Frage'), 'Wann tagen wir?')

    await choose()

    expect([title().value, title().maxLength]).toEqual(['', 200])
    expect(rows().map((field) => [field.type, field.value])).toEqual([['datetime-local', ''], ['datetime-local', '']])
    expect([minutes().value, place().value, place().maxLength]).toEqual(['60', '', 200])
    expect(screen.queryByRole('textbox', { name: 'Antworten' })).toBeNull()
    expect(description(end())).toEqual([`Nötig, damit Gremion den Termin eintragen kann. ${TOO_CLOSE}`])
  })

  it('has several answers and names on in advance, both can be switched off, and the plain poll keeps its own', async () => {
    const { posted } = serve()
    await open()
    await choose()
    const choices = () => ['Mehrere Antworten erlauben', 'Ergebnis erst nach dem Ende zeigen', 'Zeigen, wer wofür gestimmt hat'].map((name) => checkbox(name).checked)

    expect(choices()).toEqual([true, false, true])
    await fireEvent.click(checkbox('Zeigen, wer wofür gestimmt hat'))
    await fireEvent.click(radio(NOTHING))
    expect(choices()).toEqual([false, false, false])
    await choose()
    expect(choices()).toEqual([true, false, false])

    await fireEvent.click(radio(NOTHING))
    await type(box('Frage'), 'Wo?')
    await type(box('Antworten'), 'Hier\nDort')
    await submit()
    expect(sent(posted)).toEqual({ question: 'Wo?', answers: ['Hier', 'Dort'], several: false, hidden: false, showVoters: false, sendId: expect.any(String), firstTry: true })
  })

  it('takes up to twenty dates and keeps at least two', async () => {
    serve()
    await open()
    await choose()
    expect(screen.queryByRole('button', { name: /entfernen/ })).toBeNull()

    for (let n = 3; n <= 20; n++) await fireEvent.click(button('Weiterer Termin'))
    expect(rows()).toHaveLength(20)
    expect(screen.queryByRole('button', { name: 'Weiterer Termin' })).toBeNull()

    await type(row(1), FIRST)
    await type(row(2), SECOND)
    await fireEvent.click(button('Termin 1 entfernen'))
    expect(rows()).toHaveLength(19)
    expect(row(1).value).toBe(SECOND)
  })

  // The focus may not be lost with a button that goes: it would leave the dialog, and the Escape key with it.
  it('puts the focus on the date that took the place of a removed one, or on the last', async () => {
    serve()
    await open()
    await choose()
    const remove = async (n: number) => {
      button(`Termin ${n} entfernen`).focus()
      await fireEvent.click(button(`Termin ${n} entfernen`))
      await flush()
    }
    for (let n = 3; n <= 4; n++) await fireEvent.click(button('Weiterer Termin'))

    await remove(2)
    expect(document.activeElement).toBe(row(2))
    // the last of three: its button goes, and so do the others
    await remove(3)
    expect(rows()).toHaveLength(2)
    expect(document.activeElement).toBe(row(2))
  })

  it('puts the focus on the date of a new row, also where its button goes with the twentieth', async () => {
    serve()
    await open()
    await choose()
    const add = async () => {
      button('Weiterer Termin').focus()
      await fireEvent.click(button('Weiterer Termin'))
      await flush()
    }

    await add()
    expect(document.activeElement).toBe(row(3))
    for (let n = 4; n <= 20; n++) await add()

    expect(screen.queryByRole('button', { name: 'Weiterer Termin' })).toBeNull()
    expect(document.activeElement).toBe(row(20))
  })

  it('says before sending what will be created, in whose calendar, who sees it and that nobody confirms it', async () => {
    serve()
    await open()

    await choose()

    expect(text()).toContain(WHAT('Finanzausschuss'))
    expect(text()).toContain(WHO_SEES)
    expect(text()).toContain(NO_CONFIRM)
    // and the button that sends says it too
    expect(description(button('Erstellen')).join(' ')).toContain(NO_CONFIRM)
  })

  it('keeps a date poll that was chosen usable where the room no longer allows it', async () => {
    let still = true
    serve(undefined, async () => (still ? allowed() : ok({ meeting: { possible: false, reason: 'not_member' } })))
    const { reopen } = await open()
    await choose()

    still = false
    await reopen(null)
    await reopen(ROOM)

    expect([radio(ENTER).checked, radio(ENTER).disabled]).toEqual([true, false])
    expect(description(radio(ENTER))).toEqual(['Du bist nicht Mitglied dieses Gremiums.'])
  })

  it('speaks of the committee of the room where the answer names none', async () => {
    serve(undefined, async () => ok({ meeting: { possible: true } }))
    await open()

    await choose()

    expect(text()).toContain(WHAT('dem Gremium dieses Raums'))
  })

  it('points out a time zone that differs from the German one', async () => {
    serve()
    await open()
    await choose()
    expect(text()).not.toContain(ZONE_NOTE)
    cleanup()

    vi.stubEnv('TZ', 'America/New_York')
    await open()
    await choose()

    expect(text()).toContain(ZONE_NOTE)
  })

  it('speaks English on an English page', async () => {
    document.documentElement.lang = 'en'
    serve()
    await open()

    await fireEvent.click(radio('Enter the date into the calendar'))

    expect(screen.getByRole('group', { name: 'What should happen with the result?' })).toBeInTheDocument()
    expect(box('Title of the event')).toBeInTheDocument()
    expect(text()).toContain('Everyone who is signed in sees the title, place and time in the calendar, guests too; for a committee that is not public, only its members and the administrators do.')
    expect(text()).toContain('as an event of Finanzausschuss')
    expect(text()).toContain('Nobody confirms it again')
  })
})

describe('create a date poll: what it sends', () => {
  it('sends the action in place of answers, the dates and the end as instants', async () => {
    const { posted } = serve()
    const { onClose } = await open()
    await fill()
    await type(place(), ' Raum 1 ')
    await type(minutes(), '90')

    await submit()

    expect(posted.mock.calls[0]![0]).toBe(`/api/messages/rooms/${encodeURIComponent(ROOM)}/polls`)
    expect(sent(posted)).toEqual({
      question: 'Wann tagen wir?',
      action: { kind: 'meeting', title: 'Haushaltsrunde', place: 'Raum 1', minutes: 90, starts: [iso(FIRST), iso(SECOND)] },
      several: true,
      hidden: false,
      showVoters: true,
      endsAt: new Date(END).getTime(),
      sendId: expect.any(String),
      firstTry: true,
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('is empty again after it was created', async () => {
    serve()
    const { reopen } = await open()
    await fill()
    await submit()

    await reopen(null)
    await reopen(ROOM)

    expect(radio(NOTHING).checked).toBe(true)
    await choose()
    expect([title().value, ...rows().map((field) => field.value)]).toEqual(['', '', ''])
  })

  it('keeps what was typed for the same room and starts empty in another', async () => {
    serve()
    const { reopen } = await open()
    await fill()

    await reopen(null)
    await reopen(ROOM)
    expect([radio(ENTER).checked, title().value, row(2).value]).toEqual([true, 'Haushaltsrunde', SECOND])

    await reopen(OTHER_ROOM)
    expect(radio(NOTHING).checked).toBe(true)
  })

  it.each<[string, () => Promise<unknown>, () => HTMLElement, string]>([
    ['no title', () => type(title(), '  '), title, 'Gib dem Termin einen Titel.'],
    ['a row without a date', () => type(row(2), ''), () => row(2), 'Gib für jeden Termin Tag und Uhrzeit an.'],
    ['the same date twice', () => type(row(2), FIRST), () => row(1), 'Jeden Termin nur einmal angeben.'],
    // the field of a browser takes up to six digits for a year, which is no date to work with
    ['a year of more than four digits', () => type(row(2), '202718-01-12T00:00'), () => row(2), UNFIT],
    ['a year of two digits', () => type(row(2), '0027-01-12T18:00'), () => row(2), UNFIT],
    ['no length', () => type(minutes(), ''), minutes, 'Die Dauer ist eine ganze Zahl von 1 bis 1440 Minuten.'],
    ['no end', () => type(end(), ''), end, 'Gib ein Ende an.'],
    ['an end less than two minutes before the first date', () => type(end(), '2027-01-12T17:59'), end, TOO_CLOSE],
  ])('sends nothing with %s and says so at the field', async (_what, spoil, field, message) => {
    const { posted } = serve()
    await open()
    await fill()

    await spoil()
    await submit()

    expect(posted).not.toHaveBeenCalled()
    expect(description(field())).toContain(message)
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(field())
  })

  it('does not blame the end for a date that lies in the past', async () => {
    serve()
    await open()
    await fill()
    await type(row(1), '0027-01-12T18:00')

    await submit()

    expect(end().getAttribute('aria-invalid')).toBeNull()
    expect(description(end())).toEqual([`Nötig, damit Gremion den Termin eintragen kann. ${TOO_CLOSE}`])
    expect(row(2).getAttribute('aria-invalid')).toBeNull()
  })

  it('takes an end that lies two minutes before the first date', async () => {
    const { posted } = serve()
    await open()
    await fill()
    await type(end(), '2027-01-12T17:58')

    await submit()

    expect(posted).toHaveBeenCalledTimes(1)
  })

  it('says at the end field that the server found the end too close', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    serve(async () => refused(400, 'end_too_close'))
    await open()
    await fill()

    await submit()

    expect(description(end())).toContain(TOO_CLOSE)
    expect(document.activeElement).toBe(end())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    // also what a refusal of the chat server reads as, so it does not speak of guests
    [403, 'forbidden', 'Das darfst du in diesem Raum nicht.'],
    [403, 'no_committee', 'Zu diesem Raum gehört kein Gremium.'],
    [403, 'not_member', 'Du bist nicht Mitglied dieses Gremiums.'],
    [403, 'module_off', 'Der Kalender ist ausgeschaltet.'],
    [400, 'invalid_request', 'Diese Umfrage wurde nicht angenommen. Prüfe Frage und Termine.'],
    [503, 'unavailable', 'Gerade lässt sich nicht prüfen, ob Gremion den Termin eintragen darf. Versuche es später noch einmal.'],
  ])('says why it was refused: %i %s', async (status, error, message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    serve(async () => refused(status, error))
    await open()
    await fill()

    await submit()

    expect(alert()).toBe(message)
  })

  it('makes one request from two submits', async () => {
    let finish!: (answer: Answer) => void
    const { posted } = serve(() => new Promise<Answer>((resolve) => { finish = resolve }))
    await open()
    await fill()

    button('Erstellen').click()
    button('Erstellen').click()
    await flush()
    await fireEvent.submit(title().closest('form')!)

    expect(posted).toHaveBeenCalledTimes(1)
    finish(created)
  })
})

describe('create a date poll: sending it again', () => {
  it('says that the poll was taken back, and nothing about a repeat', async () => {
    await answering(refused(503, 'poll_taken_back'))

    expect(alert()).toBe('Die Umfrage ließ sich nicht fertig anlegen und wurde zurückgenommen. Im Raum steht sie nicht mehr.')
    expect(translate('en')('messaging.poll.errorTakenBack')).toBe(
      'The poll could not be set up completely and was taken back. It is no longer in the room.',
    )
  })

  it('takes a new send id after a poll that was taken back', async () => {
    const { posted } = await answering(refused(503, 'action_failed'), refused(503, 'poll_taken_back'))
    await submit()

    await submit()

    expect(sent(posted, 1).sendId).toBe(sent(posted).sendId)
    expect(sent(posted, 2).sendId).not.toBe(sent(posted).sendId)
    expect(sent(posted, 2).firstTry).toBe(true)
  })

  async function answering(...answers: Answer[]) {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const served = serve(async () => answers.shift() ?? created)
    const view = await open()
    await fill()
    await submit()
    return { ...view, ...served }
  }

  it('keeps the send id after a poll that could not be finished, and says to send it unchanged', async () => {
    const { posted } = await answering(refused(503, 'action_failed'), refused(503, 'action_failed'))
    expect(alert()).toBe(HALF_MADE)

    await submit()
    await submit()

    expect([sent(posted, 1).sendId, sent(posted, 2).sendId]).toEqual([sent(posted).sendId, sent(posted).sendId])
    expect([0, 1, 2].map((call) => sent(posted, call).firstTry)).toEqual([true, false, false])
  })

  it('says that the poll may be in the room when the repeat is refused', async () => {
    await answering(refused(503, 'action_failed'), refused(403, 'not_member'))

    await submit()

    expect(alert()).toBe(`Du bist nicht Mitglied dieses Gremiums. ${EARLIER}`)
  })

  it('says it beside an end that is refused on the repeat', async () => {
    await answering(refused(503, 'action_failed'), refused(400, 'end_too_close'))

    await submit()

    expect(alert()).toBe(EARLIER)
    expect(description(end())).toContain(TOO_CLOSE)
  })

  it('takes a new send id once the earlier poll is deleted, and only then', async () => {
    const { posted } = await answering(refused(503, 'action_failed'), refused(409, 'poll_deleted'))
    await submit()
    expect(alert()).toBe(DELETED)

    await submit()

    expect(sent(posted, 1).sendId).toBe(sent(posted).sendId)
    expect(sent(posted, 2).sendId).not.toBe(sent(posted).sendId)
    expect(sent(posted, 2).firstTry).toBe(true)
  })
})
