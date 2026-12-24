// The listing of a folder never contains the folder itself, whatever the name holds and however
// the backend encoded it. The backend skips the entry and the route compares once more.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ propfind: vi.fn() }))

vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: async () => null,
  isMemberOf: async () => false,
  listOrgUnits: async () => [],
  getOrgUnitIdsForUser: async () => [],
}))
vi.mock('$lib/server/files/backend/resolve', () => ({
  resolveFilesBackendOr503: () => ({ propfind: h.propfind }),
}))
vi.mock('$lib/server/files/unit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/unit-folders')>()),
  resolveAddress: async (p: string) => ({ path: p, unit: null }),
  isUnitFolderRoot: async () => false,
  listAllUnitFolders: async () => [],
}))

import { GET } from './+server'

const UID = '3f0c9c1e-6a53-4f6e-9a3b-2f4a1c7d8e90'
const BASE = `/remote.php/dav/files/${UID}/`

/** `path` as the route gets it (decoded); the URL carries it encoded. */
const address = (path: string) => path.split('/').map(encodeURIComponent).join('/')

function event(path: string) {
  return {
    params: { path },
    locals: { user: { id: UID, email: '', name: 'A', roles: ['member'], groups: [], loa: 0, authTime: 0 }, accessToken: 'tok', accessTokenExpires: null },
    url: new URL(`http://localhost/api/files/${address(path)}`),
    request: new Request(`http://localhost/api/files/${address(path)}`),
  } as never
}

const entry = (href: string, isCollection: boolean, displayName: string) => ({
  href, displayName, isCollection, contentType: null, contentLength: null, lastModified: '2026-12-01T10:00:00Z', etag: null,
})

beforeEach(() => h.propfind.mockReset())

describe('GET lists what is inside a folder, never the folder itself', () => {
  const cases: Array<[string, string]> = [
    ['[Archiv] Ordner', '%5bArchiv%5d%20Ordner'],
    ['Übersicht Süd', '%c3%9cbersicht%20S%c3%bcd'],
    ['Plan #1', 'Plan%20%231'],
    ["It's *done*!", 'It%27s%20%2adone%2a%21'],
    ['Sitzung/Fragen? [alt]', 'Sitzung/Fragen%3f%20%5balt%5d'],
  ]
  for (const [name, wire] of cases) {
    it(`'${name}'`, async () => {
      h.propfind.mockResolvedValue([
        entry(BASE + wire + '/', true, name.split('/').pop()!),
        entry(BASE + wire + '/Protokoll.pdf', false, 'Protokoll.pdf'),
      ])
      const res = (await GET(event(name))) as Response
      const body = (await res.json()) as { files: Array<{ name: string }> }
      expect(body.files.map((f) => f.name)).toEqual(['Protokoll.pdf'])
    })
  }

  it('a folder inside a folder of the same name is still listed', async () => {
    h.propfind.mockResolvedValue([entry(BASE + 'Ordner/', true, 'Ordner'), entry(BASE + 'Ordner/Ordner/', true, 'Ordner')])
    const res = (await GET(event('Ordner'))) as Response
    const body = (await res.json()) as { files: Array<{ name: string }> }
    expect(body.files).toHaveLength(1)
  })
})
