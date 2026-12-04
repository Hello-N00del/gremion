// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest'

// #157: the Gremien detail panel deep-links to `/files?ou=<orgUnitId>` so the
// "Dokumente" button lands directly in that committee's folder. The loader
// resolves the incoming id to its workspace's rootPath (the unit id: the address of the unit's folder, which the
// files API turns into the mount point; neither the name nor the mount point is in it, so a rename changes
// nothing); unknown id or no param degrades to '' ("Alle Dateien" root). listOrgUnits is mocked so the
// loader never touches a real DB connection.
const { mockListOrgUnits, mockOwnUnits } = vi.hoisted(() => ({ mockListOrgUnits: vi.fn(), mockOwnUnits: vi.fn() }))

vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: mockListOrgUnits,
  getOrgUnitIdsForUser: mockOwnUnits,
}))

const UNITS = [
  { id: 'ou-vorstand', name: 'Vorstand', wants_nextcloud_folder: true, visibility: 'all_members' },
  { id: 'ou-fsi', name: 'Fachschaft Informatik', wants_nextcloud_folder: true, visibility: 'all_members' },
  // no Nextcloud folder → never a workspace, so its id must not resolve
  { id: 'ou-no-folder', name: 'Geschlossene Gruppe', wants_nextcloud_folder: false, visibility: 'all_members' },
]

function makeLocals() {
  return {
    auth: async () => ({ user: { id: 'u1', email: 'a@b.de', name: 'A B', roles: ['member'], groups: [] } }),
  }
}

async function runLoad(rawUrl: string) {
  const { load } = await import('./+page.server')
  // @ts-expect-error partial event mock — load only reads locals.auth + url
  return load({ locals: makeLocals(), url: new URL(rawUrl) })
}

describe('GET /files loader: a unit list that cannot be read', () => {
  it('lists no workspaces, loads the page, and says so once in the log', async () => {
    mockListOrgUnits.mockReset()
    mockListOrgUnits.mockRejectedValue(new Error('database down'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const out = await runLoad('http://localhost/files')
    expect(out).toMatchObject({ workspaces: [], initialWorkspace: '' })
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls[0])).toContain('workspaces')
    log.mockRestore()
  })
})

describe('GET /files loader — ?ou deep-link (#157)', () => {
  beforeEach(() => {
    mockListOrgUnits.mockReset()
    mockListOrgUnits.mockResolvedValue(UNITS)
  })

  it('resolves ?ou=<existing workspace id> to the address of that workspace (its unit id: no name, no mount point)', async () => {
    const result = (await runLoad('http://localhost/files?ou=ou-vorstand')) as {
      initialWorkspace: string
    }
    expect(result.initialWorkspace).toBe('ou-vorstand')
  })

  it('resolves a second workspace id correctly', async () => {
    const result = (await runLoad('http://localhost/files?ou=ou-fsi')) as { initialWorkspace: string }
    expect(result.initialWorkspace).toBe('ou-fsi')
  })

  it('returns "" for an unknown ou id', async () => {
    const result = (await runLoad('http://localhost/files?ou=ou-does-not-exist')) as {
      initialWorkspace: string
    }
    expect(result.initialWorkspace).toBe('')
  })

  it('returns "" for an org-unit without a Nextcloud folder (not a workspace)', async () => {
    const result = (await runLoad('http://localhost/files?ou=ou-no-folder')) as {
      initialWorkspace: string
    }
    expect(result.initialWorkspace).toBe('')
  })

  it('returns "" when no ou param is present', async () => {
    const result = (await runLoad('http://localhost/files')) as { initialWorkspace: string }
    expect(result.initialWorkspace).toBe('')
  })

  it('shows the plain unit name and opens the unit\'s folder by its id: label and rootPath are separate', async () => {
    const result = (await runLoad('http://localhost/files')) as {
      workspaces: Array<{ id: string; label: string; rootPath: string }>
    }
    expect(result.workspaces.map((w) => [w.id, w.label, w.rootPath])).toEqual([
      ['ou-vorstand', 'Vorstand', 'ou-vorstand'],
      ['ou-fsi', 'Fachschaft Informatik', 'ou-fsi'],
    ])
  })
})

describe('GET /files loader: a unit that is visible to its own committee only', () => {
  const HIDDEN = { id: 'ou-intern', name: 'Interne Runde', wants_nextcloud_folder: true, visibility: 'committee_only' }
  beforeEach(() => {
    mockListOrgUnits.mockReset()
    mockListOrgUnits.mockResolvedValue([...UNITS, HIDDEN])
    mockOwnUnits.mockReset()
    mockOwnUnits.mockResolvedValue([])
  })

  it('is not a workspace for somebody who is not in it, and ?ou= for it opens the root', async () => {
    const result = (await runLoad('http://localhost/files?ou=ou-intern')) as { initialWorkspace: string; workspaces: Array<{ id: string }> }
    expect(result.initialWorkspace).toBe('')
    expect(result.workspaces.map((w) => w.id)).toEqual(['ou-vorstand', 'ou-fsi'])
  })

  it('is a workspace for its own member', async () => {
    mockOwnUnits.mockResolvedValue(['ou-intern'])
    const result = (await runLoad('http://localhost/files?ou=ou-intern')) as { initialWorkspace: string; workspaces: Array<{ id: string }> }
    expect(result.initialWorkspace).toBe('ou-intern')
    expect(result.workspaces.map((w) => w.id)).toContain('ou-intern')
  })

  it('stays hidden when the membership cannot be read (never listed on a failed look-up), and says so once', async () => {
    mockOwnUnits.mockRejectedValue(new Error('database down'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const result = (await runLoad('http://localhost/files')) as { workspaces: Array<{ id: string }> }
    expect(result.workspaces.map((w) => w.id)).toEqual(['ou-vorstand', 'ou-fsi'])
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })
})
