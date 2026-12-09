import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(async () => {}) }))

import Page from './+page.svelte'

const text = de as Record<string, string>
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const data = (over: Record<string, unknown> = {}) => ({
  track: {
    id: TRACK,
    key: 'k',
    name: 'Finanzreferat',
    description: 'Alles rund ums Geld',
    countersignRequired: true,
    archived: false,
    modules: [],
    bindings: [{ id: 'b1', kind: 'role', roleId: 'r1', orgUnitId: null, roleName: 'Finanzreferentin', unitName: 'StuRa' }],
  },
  sections: [
    { id: '0192f0c4-0000-7000-8000-0000000000b1', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'Ansprechpersonen', body: 'Frau Muster', required: true, sortOrder: 10 },
    { id: '0192f0c4-0000-7000-8000-0000000000b2', sectionType: 'access_credentials', sourceKind: 'guided', moduleId: null, title: 'Zugänge', body: null, required: false, sortOrder: 20 },
  ],
  snapshots: [] as Array<{ id: string; termEnd: string | null; signedAt: string | null }>,
  canEdit: true,
  admin: false,
  ...over,
})

afterEach(cleanup)

describe('track page', () => {
  it('shows the track, what it applies to and the playbook; an editor gets an edit button per section', () => {
    render(Page, { data: data() as never })
    expect(screen.getByRole('heading', { level: 1, name: 'Finanzreferat' })).toBeTruthy()
    expect(screen.getByText(text['handover.track.countersign']!)).toBeTruthy()
    expect(screen.getByText(/Finanzreferentin \(StuRa\)/)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: text['handover.track.edit']! })).toHaveLength(2)
    expect(screen.queryByText(text['handover.track.readOnly']!)).toBeNull()
    expect(screen.getByRole('button', { name: text['handover.track.addSection']! })).toBeTruthy()
  })

  it('a reader sees the playbook and the reason there is no editor, and no edit button', () => {
    render(Page, { data: data({ canEdit: false }) as never })
    expect(screen.getByText(text['handover.track.readOnly']!)).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: text['handover.track.edit']! })).toHaveLength(0)
    expect(screen.getByText('Frau Muster')).toBeTruthy()
    expect(screen.queryByRole('button', { name: text['handover.track.addSection']! })).toBeNull()
  })

  it('an archived track says so and has no editor even for an admin', () => {
    const d = data({ canEdit: false, admin: true })
    ;(d.track as { archived: boolean }).archived = true
    render(Page, { data: d as never })
    expect(screen.getByText(text['handover.track.archivedNotice']!)).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: text['handover.track.edit']! })).toHaveLength(0)
    expect(screen.queryByRole('button', { name: text['handover.track.addSection']! })).toBeNull()
  })

  it('a playbook without sections says so, and an editor can add the first one', () => {
    render(Page, { data: data({ sections: [] }) as never })
    expect(screen.getByText(text['handover.track.sectionsEmpty']!)).toBeTruthy()
    expect(screen.getByRole('button', { name: text['handover.track.addSection']! })).toBeTruthy()
  })

  it('links back to the list', () => {
    render(Page, { data: data() as never })
    expect((screen.getByRole('link', { name: text['handover.track.back']! }) as HTMLAnchorElement).getAttribute('href')).toBe('/handover')
  })

  it('lists the sealed snapshots of the track, each linking to its page', () => {
    render(Page, { data: data({ snapshots: [{ id: 'snap-1', termEnd: '2027-03-31', signedAt: '2027-03-31T10:00:00.000Z' }, { id: 'snap-2', termEnd: null, signedAt: '2026-03-31T10:00:00.000Z' }] }) as never })
    expect(screen.getByRole('heading', { name: text['handover.snapshot.list.heading']! })).toBeTruthy()
    const links = screen.getAllByRole('link').filter((a) => (a.getAttribute('href') ?? '').startsWith('/handover/snapshots/'))
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/handover/snapshots/snap-1', '/handover/snapshots/snap-2'])
    expect(screen.getByText(/ohne Datum/)).toBeTruthy()
  })

  it('a track without a snapshot says so', () => {
    render(Page, { data: data() as never })
    expect(screen.getByText(text['handover.snapshot.list.empty']!)).toBeTruthy()
  })
})
