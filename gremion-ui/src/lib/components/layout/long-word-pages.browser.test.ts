/**
 * A page that stands directly in the app shell's content column is not widened by a long word or id in its own
 * data (real Chromium). That column is a flex column: a page root with automatic side margins takes its width from its
 * content there, so one long compound in a title pushed the page past a narrow screen.
 */
import '../../../app.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import type { Component } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'
import { shellMain } from '../../test/shell-main'
import ElectionPage from '../../../routes/elections/[id]/+page.svelte'
import ElectionDraftPage from '../../../routes/elections/[id]/manage/+page.svelte'
import ElectionsManagePage from '../../../routes/elections/manage/+page.svelte'
import NewsletterNewPage from '../../../routes/newsletter/new/+page.svelte'
import NewsletterPreviewPage from '../../../routes/newsletter/[id]/preview/+page.svelte'
import PollPage from '../../../routes/polls/[id]/+page.svelte'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))
vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://localhost/') } }))
vi.mock('$env/dynamic/public', () => ({ env: {} }))

const WORD = 'Kassenverantwortungsgesamtzuständigkeitsstelle'
const TRACKED = '0f8fad5b-d9cb-469f-a165-70867728950e'
const election = {
  uuid: 'e',
  name: WORD,
  shortName: 'election',
  description: WORD,
  lifecycle: 'open',
  calendarLinked: false,
  votingStartsAt: '2044-12-24T20:30',
  votingEndsAt: '2044-12-31T20:30',
  frozenAt: null,
  numCastVotes: 0,
  html: null,
}
const voters = [{ uuid: 'v', name: WORD, voter_login_id: 'voter', cast_at: null }]
const result = { questions: [{ question: 'Vorsitz', answers: [WORD, 'Nein'], tally: [3, 1], num_tallied: 4 }] }
const poll = {
  id: 1,
  configuration: { title: WORD, description: WORD, anonymous: false },
  status: { expired: false },
  currentUserStatus: { countVotes: 0, isLocked: false },
  options: [{ id: 1, text: WORD, votes: { count: 0 } }],
}

/** `also`: texts only one part of the page shows, so that the case cannot pass without that part. */
const PAGES: Record<string, { page: unknown; data: unknown; also?: string[] }> = {
  election: { page: ElectionPage, data: { election, voters, questions: [], publicKey: null, isAdmin: true } },
  'closed election': {
    page: ElectionPage,
    data: { election: { ...election, lifecycle: 'closed' }, voters, result, questions: [], publicKey: null, isAdmin: true },
    // The election's name is the long word too: the question and the second answer stand in the result section only.
    also: ['Vorsitz', 'Nein'],
  },
  'election draft': { page: ElectionDraftPage, data: { election: { ...election, lifecycle: 'draft' }, voters } },
  'manage elections': { page: ElectionsManagePage, data: { heliosAdminUrl: '/helios', trackedUuids: [TRACKED] } },
  'new newsletter': { page: NewsletterNewPage, data: { lists: [{ id: 1, name: WORD }] } },
  'newsletter preview': { page: NewsletterPreviewPage, data: { html: `<h1>${WORD}</h1>` } },
  poll: { page: PollPage, data: { poll, canManage: true } },
}

const setTouch = (enabled: boolean) =>
  cdp().send('Emulation.setTouchEmulationEnabled', enabled ? { enabled, maxTouchPoints: 5 } : { enabled })

let shell: { main: HTMLElement; remove: () => void } | undefined
afterEach(async () => {
  cleanup()
  shell?.remove()
  document.documentElement.removeAttribute('lang')
  document.documentElement.style.removeProperty('--base-font-size')
  await setTouch(false)
})

describe('a long word in its data does not widen the page', () => {
  for (const [name, { page, data, also = [] }] of Object.entries(PAGES)) {
    for (const width of [320, 375]) {
      for (const [touch, base] of [[false, 14], [true, 18]] as const) {
        test(`${name}, ${width} px, ${touch ? 'coarse' : 'fine'} pointer, base ${base} px`, async () => {
          await vpage.viewport(width, 800)
          await setTouch(touch)
          document.documentElement.lang = 'de'
          document.documentElement.style.setProperty('--base-font-size', `${base}px`)
          shell = shellMain()
          render(page as Component<{ data: unknown }>, { target: shell.main, props: { data } })
          await document.fonts.ready
          expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer').toBe(touch)
          expect(shell.main.textContent, 'control: the page shows its data').toContain(name === 'manage elections' ? TRACKED : WORD)
          for (const text of also) expect(shell.main.textContent, 'control: the page shows its result').toContain(text)
          expect(shell.main.scrollWidth, 'the page does not scroll sideways').toBeLessThanOrEqual(shell.main.clientWidth)
        })
      }
    }
  }
})
