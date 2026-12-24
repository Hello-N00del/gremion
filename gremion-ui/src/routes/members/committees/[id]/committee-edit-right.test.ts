// Deleting a committee and repeating the set-up of its services are offered only to who holds the right the two routes ask for.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))

import Page from './+page.svelte'
import { m } from '$lib/i18n/paraglide/messages.js'

function mount(rights: Record<string, boolean> | undefined) {
  const data = {
    committee: { id: 'ou-1', name: 'Vorstand', description: null, kind: 'council', kind_label: null },
    members: [], roles: [], history: [], resources: [{ subsystem: 'files', status: 'failed', last_error: null, updated_at: '2030-01-01' }],
    user: { id: 'admin', roles: [] }, isAdmin: true,
    ...(rights ? { roster: 'kernel', rights } : {}),
  }
  render(Page, { props: { data: data as never } })
  return {
    remove: screen.queryByRole('button', { name: 'Gremium löschen' }),
    retry: screen.queryByRole('button', { name: m['governance.provision.retry']() }),
  }
}

afterEach(() => cleanup())

describe('committee page: delete and retry', () => {
  it('are offered while the roster is kept in the app, and where nothing says otherwise', () => {
    expect(Object.values(mount(undefined)).every(Boolean)).toBe(true)
    cleanup()
    expect(Object.values(mount({ editRoster: true, editRoles: true })).every(Boolean)).toBe(true)
  })

  it('are not offered without the right; the state of the services stays', () => {
    expect(mount({ editRoster: true, editRoles: true, editUnit: false })).toEqual({ remove: null, retry: null })
    expect(document.body.textContent).toContain('files: failed')
  })
})
