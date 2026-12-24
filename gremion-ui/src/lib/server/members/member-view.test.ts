// @vitest-environment node
import { it, expect, vi } from 'vitest'

const kc = {
  listUserRoles: vi.fn(async () => [{ name: 'council-admin' }, { name: 'member' }]),
  listUserGroups: vi.fn(async () => [{ name: 'mitglied' }, { name: 'admin' }, { name: 'ref-finanzen-hv' }]),
  listUsers: vi.fn(async () => [] as unknown[]),
}
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClient: () => kc,
  getKeycloakAdminClientForCurrentTenant: () => kc,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: vi.fn(async () => ['ou-1']),
  getOrgUnit: vi.fn(async () => ({ id: 'ou-1', name: 'Vorstand', kind: 'committee' })),
  listOrgUnitMembers: vi.fn(async () => [
    { user_keycloak_id: 'uuid-anna', membership_type: 'elected', term_start: '2025-10-01', term_end: '2026-09-30' },
  ]),
}))

import { memberView, listMembers } from './member-view'

const annaKc = {
  id: 'uuid-anna',
  username: 'anna.berger',
  firstName: 'Anna',
  lastName: 'Berger',
  email: 'anna.berger@council.example',
  enabled: true,
}

it('projects a friendly, leak-free Member', async () => {
  const m = await memberView(annaKc as never)
  expect(m.id).toBe('anna.berger') // opaque handle, NOT the UUID
  expect(m.name).toBe('Anna Berger')
  expect(m.enabled).toBe(true)
  // Karenz phase 1 (Task 7): the Vorstand chip comes from the `vorstand` realm role; council-admin shows the
  // labels.ts name ("Gremienverwaltung") and no longer reads as Vorstand.
  expect(m.roles).toContain('Gremienverwaltung')
  expect(m.roles).not.toContain('Vorstand')
  expect(m.roles).toContain('Mitglied')
  expect(m.scopes).toContain('Belege freigeben') // ref-finanzen-hv → friendly scope
  expect(m.memberships[0]).toMatchObject({ gremium_or_referat_name: 'Vorstand', role: 'Gewählt' })
})

it('a user with realm role vorstand gets the role chip "Vorstand"; a user with only council-admin does not', async () => {
  const original = kc.listUserRoles
  try {
    kc.listUserRoles = vi.fn(async () => [{ name: 'vorstand' }, { name: 'member' }])
    const vorstand = await memberView(annaKc as never)
    expect(vorstand.roles).toContain('Vorstand')
    expect(vorstand.roles).not.toContain('Gremienverwaltung')
    expect(JSON.stringify(vorstand)).not.toContain('vorstand')

    kc.listUserRoles = vi.fn(async () => [{ name: 'council-admin' }])
    const adminOnly = await memberView(annaKc as never)
    expect(adminOnly.roles).not.toContain('Vorstand')
    expect(adminOnly.roles).toContain('Gremienverwaltung')
  } finally {
    kc.listUserRoles = original
  }
})

it('never leaks UUID / raw group id / realm key / SSO', async () => {
  const m = await memberView(annaKc as never)
  const blob = JSON.stringify(m)
  for (const leak of ['uuid-anna', 'ref-finanzen-hv', 'council-admin', 'mitglied', 'Keycloak', 'SSO']) {
    expect(blob).not.toContain(leak)
  }
})

it('admin sees everyone; basic sees only placed+active', async () => {
  kc.listUsers = vi.fn(async () => [
    annaKc,
    { id: 'uuid-tom', username: 'tom.maier', firstName: 'Tom', lastName: 'Maier', email: 't@x', enabled: true }, // guest, unplaced
    { id: 'uuid-old', username: 'old.user', firstName: 'Old', lastName: 'User', email: 'o@x', enabled: false }, // disabled
  ])
  const orgDb = await import('$lib/server/governance/org-units-db')
  ;(orgDb.getOrgUnitIdsForUser as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) =>
    id === 'uuid-anna' ? ['ou-1'] : [],
  )

  // R29-F104-KTWIN: listMembers takes the viewer (D-3 membership redaction,
  // pinned in member-view-visibility.test.ts).
  const admin = await listMembers({ adminView: true, viewer: { id: 'admin', roles: ['council-admin'] as never } })
  expect(admin.map((m) => m.id).sort()).toEqual(['anna.berger', 'old.user', 'tom.maier'])

  const basic = await listMembers({ adminView: false, viewer: { id: 'uuid-anna', roles: ['member'] as never } })
  expect(basic.map((m) => m.id)).toEqual(['anna.berger']) // only placed + enabled
})

it('the admin list says whose account the reader may not switch, and nothing else', async () => {
  const other = { ...annaKc, id: 'uuid-other', username: 'otto' }
  const top = { ...annaKc, id: 'uuid-top', username: 'ida' }
  const original = kc.listUserRoles
  kc.listUsers.mockResolvedValue([annaKc, other, top])
  kc.listUserRoles = vi.fn(async (id?: string) => (id === 'uuid-top' ? [{ name: 'it-admin' }] : [{ name: 'member' }])) as never
  try {
    const actor = { id: 'uuid-anna', roles: ['council-admin'] as never, preferredUsername: 'anna.berger' }
    const listed = await listMembers({ adminView: true, viewer: null, actor })
    expect(listed.map((x) => [x.id, x.locked])).toEqual([['anna.berger', 'own'], ['otto', undefined], ['ida', 'rank']])
    expect(Object.keys(listed[1]!)).not.toContain('locked')
    expect(JSON.stringify(listed)).not.toContain('uuid-')
    expect((await memberView(annaKc as never)).locked).toBeUndefined()
  } finally {
    kc.listUserRoles = original
    kc.listUsers.mockResolvedValue([])
  }
})
