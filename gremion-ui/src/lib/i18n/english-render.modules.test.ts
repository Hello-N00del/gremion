// @vitest-environment jsdom
//
// fu22-english-complete, the render guard for the feature modules. english-render.ssr.test.ts renders the kernel
// surfaces only, because it also runs with the feature modules deselected, where a module's page does not exist.
// This one renders the pages of the modules that are there (votes, calendar, board, files, chat) for an English
// request and fails when a German-only word or a German letter shows in the visible text or in a text-bearing
// attribute. The data below is English words and numbers only, so every German word came out of the page itself.
// A page that is not in this checkout (a deselected module) is skipped, not failed. The pages are mounted in the browser
// build (the unit project's resolution; the dialogs set a context the server render refuses there) with the document
// declared in the language under test, which is where the browser reads the locale from (index.ts).
import { describe, expect, test, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/svelte'
import { fragmentsOf } from './lang-marks.testkit'
import { containsGermanOrStem } from './german-words.testkit'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/state', () => ({ page: { url: new URL('https://pilot.test/'), data: {}, route: { id: '/' }, params: {}, status: 200, error: null } }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(), afterNavigate: vi.fn(), beforeNavigate: vi.fn() }))
// The unit project resolves Svelte's client build, where onMount is refused outside a component.
vi.mock('svelte', async (importOriginal) => ({ ...(await importOriginal<typeof import('svelte')>()), onMount: () => {} }))
vi.mock('$env/dynamic/public', () => ({ env: {} }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return { page: readable({ data: { session: { user: { id: 'u-1', roles: ['council_member'] } }, brand: null } }) }
})
vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }), applyAction: vi.fn(), deserialize: vi.fn() }))

type Loader = () => Promise<{ default: unknown }>
const pages = import.meta.glob<{ default: unknown }>(['../../routes/{votes,calendar,tasks,files,messages}/+page.svelte']) as Record<string, Loader>
const loaderFor = (route: string): Loader | undefined => pages[`../../routes/${route}/+page.svelte`]

async function shown(route: string, locale: 'de' | 'en', props: Record<string, unknown>): Promise<string | null> {
  const load = loaderFor(route)
  if (!load) return null // the module is not in this checkout
  document.documentElement.lang = locale
  const Page = (await load()).default
  if (route === 'messages') {
    // the chat page reads its rooms from the store the event stream fills
    const { roomStore, selectedRoomId } = await import('$lib/stores/matrix')
    const room = { roomId: 'r1', name: 'Plenary', unreadCount: 2, lastMessageTs: 0, archived: false, messages: [{ eventId: '$1', sender: '@a:matrix.test', senderDisplayName: 'Ada', type: 'm.text', body: 'Hello', ts: 1 }] }
    roomStore.set({ r1: room } as never)
    selectedRoomId.set(props.selected === true ? 'r1' : null)
    vi.stubGlobal('EventSource', class { onopen = null; onerror = null; onmessage = null; addEventListener() {} close() {} })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [] }) })))
  } else if (route === 'votes') {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ options: [] }) })))
  }
  const { container } = render(Page as never, { props: props as never })
  const html = container.innerHTML
  cleanup()
  vi.unstubAllGlobals()
  return html
}

const user = { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.org', roles: ['council_member'] }
const board = { id: 'b1', org_unit_id: 'o1', name: 'Plenary', archived: false, org_unit_name: 'Council' }
const card = { id: 'k1', stack_id: 's1', title: 'Card one', description: null, due_date: null, label: null, sort_order: 0, protocol_action_item_id: null, created_by: null, created_at: '2026-11-01T10:00:00Z', assignee_name: null, assignee_id: null, is_mine: true }

const vote = (id: string, kind: string, lifecycle: string) => ({ id, kind, lifecycle, title: 'Summer party', description: 'Pick a day', turnout: 1, quorum: 2, voterCount: 4, castVotes: 3, opens: '2026-12-01T10:00:00.000Z', closes: '2026-12-09T10:00:00.000Z', degraded: false })

const SURFACES: Array<[string, string, Record<string, unknown>]> = [
  ['board with a card', 'tasks', { data: { user, boards: [board], creatable: [], archivedCount: 1, boardDenied: false, members: [], deck: { board, stacks: [{ id: 's1', name: 'Open', sort_order: 0 }], cards: [card] } } }],
  ['board, none yet', 'tasks', { data: { user, boards: [], creatable: [{ id: 'o1', name: 'Council' }], archivedCount: 0, boardDenied: false, members: [], deck: null } }],
  ['board, no access', 'tasks', { data: { user, boards: [], creatable: [], archivedCount: 0, boardDenied: true, members: [], deck: null } }],
  ['calendar', 'calendar', { data: { user, committees: [], eventTypes: [] } }],
  ['votes (a poll, a closed poll, an election)', 'votes', { data: { votes: [vote('poll:1', 'poll', 'open'), vote('poll:2', 'poll', 'closed'), vote('election:3', 'election', 'open')], pollErrors: null, heliosStatus: null, electionsEnabled: true, isManager: true, retainedRecords: [] } }],
  ['votes (none, member)', 'votes', { data: { votes: [], pollErrors: null, heliosStatus: null, electionsEnabled: false, isManager: false, retainedRecords: [] } }],
  ['chat (room list)', 'messages', { selected: false }],
  ['chat (a room open)', 'messages', { selected: true }],
  ['files', 'files', { data: { user, workspaces: [], initialWorkspace: '' } }]
]

const MODULE_OF: Record<string, string> = { votes: 'votes', calendar: 'calendar', tasks: 'board', files: 'files', messages: 'messaging' }

describe('English requests render no German from the module pages (guard 3, render half)', () => {
  // A page may be missing only when its module is: a typo in a route above must not turn a test into a silent pass.
  test('every route above is a page of a module that is in this checkout, or its module is not', () => {
    const repo = join(__dirname, '..', '..', '..', '..')
    for (const route of new Set(SURFACES.map((s) => s[1]))) {
      expect(MODULE_OF[route], `${route} names no module`).toBeDefined()
      const present = existsSync(join(repo, 'modules', MODULE_OF[route]!, 'app'))
      expect(loaderFor(route) !== undefined, `${route}: the page and the module disagree`).toBe(present)
    }
  })

  test.each(SURFACES)('%s', async (_name, route, props) => {
    const html = await shown(route, 'en', props)
    if (html === null) return
    expect(html.length, 'the page rendered nothing').toBeGreaterThan(300)
    const german = fragmentsOf(html, 'en')
      .map((f) => f.text)
      .filter((text) => containsGermanOrStem(text))
    expect(german).toEqual([])
  })

  test('the probe sees German when the board page renders for a German request', async () => {
    const html = await shown('tasks', 'de', SURFACES[1]![2])
    if (html === null) return
    expect(fragmentsOf(html, 'de').some((f) => containsGermanOrStem(f.text))).toBe(true)
  })
})
