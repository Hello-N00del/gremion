// The first paint of /votes (server HTML, or the client render before any effect has run) cannot know the
// options yet: the effect that fetches them has not run. The detail card of a poll must say "Optionen werden
// geladen" there, not "Keine Optionen vorhanden" (which then flips once the options are here).
//
// Svelte's mount() runs no effect until the next flush, so reading the markup in the same tick is the same
// state the server renders (a server render itself is not available to a component with a style block here).
import { describe, expect, test, vi, afterEach } from 'vitest'
import { mount, unmount } from 'svelte'

vi.mock('$env/dynamic/public', () => ({ env: {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://localhost/votes') } }))
vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

import Page from './+page.svelte'

const poll = {
  id: 'poll:7',
  kind: 'poll',
  lifecycle: 'open',
  title: 'Sommerfest',
  description: '',
  turnout: 0,
  quorum: 0,
  voterCount: 0,
  castVotes: 1,
  opens: '',
  closes: '',
  degraded: false,
}

describe('/votes first paint', () => {
  let app: ReturnType<typeof mount> | undefined
  afterEach(() => {
    if (app) void unmount(app)
    app = undefined
    document.body.innerHTML = ''
  })

  test('the detail card of a poll announces that its options are loading', () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    const target = document.body.appendChild(document.createElement('div'))
    app = mount(Page, {
      target,
      props: { data: { votes: [poll], pollErrors: null, heliosStatus: null, electionsEnabled: false, isManager: false, retainedRecords: [] } as never },
    })
    const first = target.textContent ?? ''
    expect(first).toContain('Sommerfest')
    expect(first).toContain('Optionen werden geladen')
    expect(first).not.toContain('Keine Optionen vorhanden')
    vi.unstubAllGlobals()
  })
})
