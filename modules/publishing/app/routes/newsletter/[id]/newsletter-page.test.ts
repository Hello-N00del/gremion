import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve() }))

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
