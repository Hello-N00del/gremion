// Accessible names and member-facing wording of the /votes page: the four filter tiles say what they count,
// no vendor name reaches a member, and the options fetch has no German literal in code.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/svelte'

vi.mock('$env/dynamic/public', () => ({ env: {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://localhost/votes') } }))
vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

import Page from './+page.svelte'

function item(id: string, lifecycle: 'open' | 'planned' | 'closed') {
  return {
    id,
    kind: 'poll',
    lifecycle,
    title: `Sommerfest ${id}`,
    description: '',
    turnout: 0,
    quorum: 0,
    voterCount: 0,
    castVotes: 0,
    opens: '',
    closes: '',
    degraded: false,
  }
}

function props(over: Record<string, unknown> = {}) {
  return {
    data: {
      votes: [item('poll:1', 'open'), item('poll:2', 'open'), item('poll:3', 'planned'), item('poll:4', 'closed')],
      pollErrors: null,
      heliosStatus: null,
      electionsEnabled: false,
      isManager: false,
      retainedRecords: [],
      ...over,
    } as never,
  }
}

const VENDOR = /Nextcloud|Collabora|Matrix/i

describe('/votes page names', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  test('each filter tile is named by what it counts', () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    render(Page, props())
    expect(screen.getByRole('button', { name: 'Laufend (2)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Geplant (1)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Beendet (1)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Alle (4)' })).toBeTruthy()
  })

  test('a tile that is pressed keeps saying so', () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    render(Page, props())
    expect(screen.getByRole('button', { name: 'Laufend (2)' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Alle (4)' }).getAttribute('aria-pressed')).toBe('false')
  })
})

describe('/votes page wording', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  test('the subtitle names no vendor, with and without the elections module', () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    for (const electionsEnabled of [false, true]) {
      const { container, unmount } = render(Page, props({ electionsEnabled }))
      const sub = container.querySelector('.page-sub')?.textContent ?? ''
      expect(sub.trim().length).toBeGreaterThan(10)
      expect(sub).not.toMatch(VENDOR)
      unmount()
    }
  })

  test('an answer without options is the translated note, and the page keeps working', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
    render(Page, props())
    await waitFor(() => expect(screen.getByTestId('poll-options-error').textContent).toContain('konnten nicht geladen werden'))
  })

  test('the options fetch has no German literal in its code', () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '+page.svelte'), 'utf8')
    const script = source.match(/<script[\s\S]*?<\/script>/)?.[0] ?? ''
    expect(script).not.toContain('Unerwartete Antwort')
    expect(script).toMatch(/new Error\(\$t\('votes\.unexpectedAnswer'\)\)/)
  })
})
