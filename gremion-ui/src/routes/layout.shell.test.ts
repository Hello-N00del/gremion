import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { createRawSnippet, tick } from 'svelte'
import { m } from '$lib/i18n/paraglide/messages.js'
import { signInAgainNotice } from '$lib/auth/sign-in-again'

// The shell decision is made in the root layout from the pathname. A module can ask for a bare route
// (full viewport, no sidebar or header) through its layout slot; the files module does so for the
// document editor, so a phone gives the whole screen to the Collabora iframe.
const pageStore = vi.hoisted(() => ({ pathname: '/files' }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return {
    page: {
      subscribe: (run: (v: unknown) => void) =>
        readable({ url: new URL('http://localhost' + pageStore.pathname), route: { id: pageStore.pathname } }).subscribe(run)
    }
  }
})
vi.mock('$app/navigation', () => ({ onNavigate: vi.fn(), afterNavigate: vi.fn(), goto: vi.fn() }))
vi.mock('$lib/components/layout/AppShell.svelte', () => ({
  // A stub that marks the shell in the DOM and still renders the page inside it.
  default: function AppShellStub(anchor: Comment, props: { children: (a: Comment) => void }) {
    const marker = document.createElement('div')
    marker.setAttribute('data-testid', 'app-shell')
    anchor.before(marker)
    props.children(anchor)
  }
}))
// The messaging slot pulls in the call picture-in-picture, which reads public env at module load.
vi.mock('$lib/components/VideoCallPip.svelte', () => ({ default: function VideoCallPipStub() {} }))

import Layout from './+layout.svelte'

afterEach(() => cleanup())

function mountLayout(pathname: string) {
  pageStore.pathname = pathname
  const children = createRawSnippet(() => ({ render: () => '<main data-testid="page-body">page</main>' }))
  const data = {
    session: { user: { id: 'u1', name: 'Alice', roles: [], groups: [] } },
    nav: [],
    counts: { approvals: 0, liveVotes: 0, unread: 0 },
    brand: {},
    sourceUrl: ''
  }
  return render(Layout, { props: { data, children } as never })
}

describe('root layout shell', () => {
  it('wraps an ordinary page in the app shell', () => {
    const { queryByTestId } = mountLayout('/files')
    expect(queryByTestId('app-shell')).not.toBeNull()
    expect(queryByTestId('page-body')).not.toBeNull()
  })

  it('renders the document editor route without the app shell', () => {
    const { queryByTestId } = mountLayout('/files/edit/Protokolle/Sitzung.odt')
    expect(queryByTestId('page-body')).not.toBeNull()
    expect(queryByTestId('app-shell')).toBeNull()
  })
})

describe('root layout: the sign-in-again notice', () => {
  it.each(['/files', '/files/edit/Protokolle/Sitzung.odt'])('is there on %s, with and without the shell', async (pathname) => {
    const { queryByRole } = mountLayout(pathname)
    expect(queryByRole('alert')).toBeNull()
    signInAgainNotice.set(true)
    await tick()
    expect(queryByRole('alert')?.textContent).toContain(m['auth.signInAgainNoEffect']())
    signInAgainNotice.set(false)
  })

  it.each(['/files', '/files/edit/Protokolle/Sitzung.odt'])('on %s comes after the skip link and the page, in that tab order', async (pathname) => {
    const { getByRole, getByTestId, container } = mountLayout(pathname)
    signInAgainNotice.set(true)
    await tick()
    const notice = getByRole('alert')
    const follows = (el: Element) => Boolean(el.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(container.querySelector('a[href="#main-content"]')!)).toBe(true)
    expect(follows(getByTestId('page-body'))).toBe(true)
    signInAgainNotice.set(false)
  })
})
