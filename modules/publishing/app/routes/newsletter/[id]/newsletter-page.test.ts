import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { invalidateAll } = vi.hoisted(() => ({ invalidateAll: vi.fn(() => Promise.resolve()) }))
vi.mock('$app/navigation', () => ({ invalidateAll }))

import Page from './+page.svelte'

/** The service's source. This file also runs from its overlay copy under gremion-ui/src, at another depth, so walk up. */
function serviceSource(file: string): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir)) {
    const candidate = join(dir, 'modules', 'publishing', 'src', file)
    if (existsSync(candidate)) return candidate
    dir = dirname(dir)
  }
  throw new Error(`modules/publishing/src/${file} not found above this test`)
}

let RECIPIENTS_PENDING: string

beforeAll(async () => {
  ;({ RECIPIENTS_PENDING } = (await import(/* @vite-ignore */ serviceSource('dispatch.ts'))) as {
    RECIPIENTS_PENDING: string
  })
})

afterEach(() => {
  cleanup()
  invalidateAll.mockClear()
  document.documentElement.lang = ''
})

function open(newsletter: Record<string, unknown>, locale = 'de') {
  document.documentElement.lang = locale
  const data = {
    newsletter: { id: 5, title: 'T', status: 'draft', error: null, scheduled_at: null, sent_at: null, ...newsletter },
    wopiToken: null,
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return render(Page, { props: { data } as any })
}

describe('newsletter page: the reason an attempt gave', () => {
  it.each([
    ['de', 'Noch haben nicht alle den Newsletter bekommen, sende ihn in 15 Minuten noch einmal.'],
    ['en', 'Not everyone has received the newsletter yet, send it again in 15 minutes.'],
  ])('recipients still waiting, %s: one sentence in the reader’s language', (locale, sentence) => {
    const page = open({ status: 'failed', error: RECIPIENTS_PENDING }, locale)

    expect(page.getByText(sentence)).toBeTruthy()
    expect(page.queryByText(RECIPIENTS_PENDING, { exact: false })).toBeNull()
  })

  it('any other reason is shown as the service gave it', () => {
    const page = open({ status: 'failed', error: '1 recipient(s) failed to send' }, 'en')

    expect(page.getByText('Error on the last attempt: 1 recipient(s) failed to send')).toBeTruthy()
  })

  it.each(['draft', 'scheduled', 'sending', 'sent'])('a reason left over is not shown beside %s', (status) => {
    const page = open({ status, error: RECIPIENTS_PENDING, sent_at: '2026-07-01T10:00:00.000Z' }, 'en')

    expect(page.queryByText('Not everyone has received', { exact: false })).toBeNull()
    expect(page.queryByText(RECIPIENTS_PENDING, { exact: false })).toBeNull()
  })
})

const CHANGED_DE =
  'Der Newsletter wurde inzwischen geändert, deshalb ist nichts passiert. Prüfe ihn und versuche es noch einmal.'
const CHANGED_EN = 'The newsletter was changed in the meantime, so nothing was done. Check it and try again.'

describe('newsletter page: moving a scheduled newsletter and taking it back', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function answering(body: Record<string, unknown>) {
    const fetched = vi.fn().mockResolvedValue({ json: async () => body })
    vi.stubGlobal('fetch', fetched)
    return fetched
  }
  const scheduled = { status: 'scheduled', scheduled_at: '2099-01-01T10:00:00.000Z' }

  it.each([
    ['de', 'Zurück zum Entwurf', 'Der Newsletter ist wieder ein Entwurf.'],
    ['en', 'Back to draft', 'The newsletter is a draft again.'],
  ])('%s: back to draft sends no time and says what happened', async (locale, button, sentence) => {
    const fetched = answering({ success: true })
    const page = open(scheduled, locale)

    await fireEvent.click(page.getByRole('button', { name: button }))

    expect(fetched).toHaveBeenCalledWith('/api/newsletter/5/schedule', expect.objectContaining({ method: 'POST' }))
    expect(JSON.parse((fetched.mock.calls[0]![1] as { body: string }).body)).toEqual({ scheduled_at: null })
    expect(await page.findByText(sentence)).toBeTruthy()
  })

  it.each(['draft', 'failed', 'sending', 'sent'])('offers no way back to a draft for one that is %s', (status) => {
    const page = open({ status, sent_at: '2026-07-01T10:00:00.000Z' })

    expect(page.queryByRole('button', { name: 'Zurück zum Entwurf' })).toBeNull()
  })

  it.each([
    ['de', 'sent', 'Zurück zum Entwurf', 'Zu spät, der Newsletter ist schon versendet.'],
    ['de', 'sending', 'Zurück zum Entwurf', 'Zu spät, der Versand hat schon begonnen.'],
    ['de', 'failed', 'Planen', 'Zu spät, der Versand hat schon begonnen.'],
    ['en', 'sent', 'Schedule', 'Too late, the newsletter has already been sent.'],
    ['en', 'sending', 'Back to draft', 'Too late, sending has already begun.'],
    ['de', 'scheduled', 'Zurück zum Entwurf', CHANGED_DE],
    ['en', 'scheduled', 'Back to draft', CHANGED_EN],
    ['de', 'draft', 'Jetzt senden', CHANGED_DE],
    ['en', 'scheduled', 'Send now', CHANGED_EN],
    ['de', 'sent', 'Jetzt senden', 'Zu spät, der Newsletter ist schon versendet.'],
  ])('%s, refused because it is %s: the person is told and the page reloads its data (%s)', async (locale, now, button, sentence) => {
    answering({ success: false, error: `Cannot take back newsletter with status '${now}'`, newsletter_status: now })
    const page = open(scheduled, locale)

    await fireEvent.click(page.getByRole('button', { name: button }))

    expect(await page.findByText(sentence)).toBeTruthy()
    expect(page.queryByText('with status', { exact: false })).toBeNull()
    expect(invalidateAll).toHaveBeenCalledTimes(1)
  })
})

describe('newsletter page: the service did not answer in time', () => {
  const UNKNOWN_DE =
    'Der Newsletter-Dienst hat nicht rechtzeitig geantwortet. Ob das ausgeführt wurde, ist nicht bekannt. Lade diese Seite neu und prüfe Status und Termin, bevor du es wiederholst.'
  const UNKNOWN_EN =
    'The newsletter service did not answer in time, so it is not known whether this was carried out. Reload this page and check the status and the time before you repeat it.'

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['de', 'Jetzt senden', UNKNOWN_DE],
    ['en', 'Send now', UNKNOWN_EN],
    ['de', 'Planen', UNKNOWN_DE],
    ['en', 'Back to draft', UNKNOWN_EN],
  ])('%s, %s: says that the outcome is not known', async (locale, button, sentence) => {
    const body = { success: false, error: 'the outcome is not known', outcome_unknown: true }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => body }))
    const page = open({ status: 'scheduled', scheduled_at: '2099-01-01T10:00:00.000Z' }, locale)

    await fireEvent.click(page.getByRole('button', { name: button }))

    expect(await page.findByText(sentence)).toBeTruthy()
    expect(page.queryByText('the outcome is not known', { exact: true })).toBeNull()
  })
})

describe('newsletter page: the send time field, in a browser on German time', () => {
  const zone = process.env.TZ

  beforeAll(() => {
    process.env.TZ = 'Europe/Berlin'
  })

  afterAll(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** Opens the page, optionally types a time, presses Schedule and returns the field's first value and what was sent. */
  async function schedule(stored: string | null, typed?: string) {
    const fetched = vi.fn().mockResolvedValue({ json: async () => ({ success: true }) })
    vi.stubGlobal('fetch', fetched)
    const page = open({ scheduled_at: stored })
    const field = page.container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!
    const shown = field.value
    if (typed) await fireEvent.input(field, { target: { value: typed } })
    await fireEvent.click(page.getByRole('button', { name: 'Planen' }))
    const sent = fetched.mock.calls[0]?.[1] as { body: string } | undefined
    return { shown, sent: sent ? (JSON.parse(sent.body) as { scheduled_at: string }).scheduled_at : null }
  }

  it.each([
    ['summer', '2026-07-01T10:00:00.000Z', '2026-07-01T12:00', 14],
    ['winter', '2026-01-15T10:00:00.000Z', '2026-01-15T11:00', 13],
  ])('%s: the stored time is shown as German time and saved unchanged', async (_season, stored, local, hourAtNoonUtc) => {
    // The zone is in effect; without it the expectations below would be about another one.
    expect(new Date(`${stored.slice(0, 10)}T12:00:00Z`).getHours()).toBe(hourAtNoonUtc)

    expect(await schedule(stored)).toEqual({ shown: local, sent: stored })
  })

  it('a typed time is saved as that German time', async () => {
    expect(await schedule(null, '2026-07-02T09:30')).toEqual({ shown: '', sent: '2026-07-02T07:30:00.000Z' })
  })
})

describe('newsletter page: the editor language', () => {
  it.each(['de', 'en'])('opens the editor in the person\'s language, %s', (locale) => {
    document.documentElement.lang = locale
    const data = {
      newsletter: { id: 5, title: 'T', status: 'draft', error: null, scheduled_at: null, sent_at: null },
      wopiToken: { editorUrl: 'https://office.example.test/cool.html?WOPISrc=wopi&access_token=tok', tokenTtl: 60 },
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { container } = render(Page, { props: { data } as any })
    const src = new URL((container.querySelector('iframe') as HTMLIFrameElement).getAttribute('src') as string)
    expect(src.searchParams.getAll('lang')).toEqual([locale])
    expect(src.searchParams.get('closebutton')).toBe('1')
  })
})
