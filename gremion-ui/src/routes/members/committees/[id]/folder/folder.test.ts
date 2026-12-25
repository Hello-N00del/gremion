// @vitest-environment node
//
// POST /members/committees/[id]/folder: a committee that has no files folder gets one. The real orchestrator and the real unit lock run; the
// database, the ledger (in memory here) and the file server are stood in.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  may: true,
  spec: null as unknown,
  source: 'app' as 'app' | 'kernel',
  sourceDown: false,
  kernelState: 'active',
  files: { served: true } as { served: boolean; reason?: string },
  wired: true,
  unit: null as null | { id: string; name: string; parent_id: string | null; wants_matrix_room: boolean; wants_nextcloud_folder: boolean },
  rows: new Map<string, { status: string; external_id: string | null; first_failed_at: Date | null }>(),
  members: ['m1', 'm2'],
  /** folders the file server made */
  folders: [] as string[],
  granted: [] as string[],
  down: false,
  membersDown: false,
  chatDown: false,
  calls: [] as string[],
  audit: vi.fn(),
}))

vi.mock('$lib/rights/check', () => ({
  checkRight: vi.fn(async (_e: unknown, _u: unknown, spec: unknown) => {
    h.spec = spec
    return h.may
  }),
}))
vi.mock('$lib/server/rollout', () => ({
  getRollout: vi.fn(async () => {
    if (h.sourceDown) throw new Error('database away')
    return h.source
  }),
  getRolloutFresh: vi.fn(async () => h.source),
}))
vi.mock('$lib/server/members-admin/scope', () => ({
  locateUnit: vi.fn(async (id: string) => ({ scope: { unit: id }, row: { state: h.kernelState } })),
}))
vi.mock('$lib/server/module-gate', () => ({
  moduleStateForCurrentTenant: vi.fn(async () => h.files),
  effectiveModulesForCurrentTenant: vi.fn(async () => ({ messages: true, files: true })),
  enqueueModulesForCurrentTenant: vi.fn(async () => ({ messages: true, files: true })),
}))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({ modules: { messages: true, files: true } }) }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({ begin: async (fn: (tx: unknown) => unknown) => fn({}) }) }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: h.audit }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn(() => ({})) }))
vi.mock('$lib/server/governance/provisioning/subsystems/keycloak', () => ({
  createKeycloakSubsystem: () => ({
    name: 'keycloak',
    ensureResource: async () => ({ externalId: 'kc1' }),
    reconcileMembers: async () => {},
  }),
}))
vi.mock('$lib/server/modules/runtime-registry', () => ({
  buildModuleProvisioningSubsystems: () => ({
    matrix: {
      name: 'matrix',
      ensureResource: async () => {
        if (h.chatDown) throw new Error('chat server away')
        return { externalId: '!room' }
      },
      reconcileMembers: async () => {},
    },
    ...(h.wired
      ? {
          nextcloud: {
            name: 'nextcloud',
            ensureResource: async (unit: { name: string }) => {
              h.calls.push('ensure')
              if (h.down) throw new Error('fetch failed')
              h.folders.push(unit.name)
              return { externalId: `${h.folders.length}:ou-k-u1` }
            },
            reconcileMembers: async (_id: string, ids: string[]) => {
              if (h.membersDown) throw new Error('account not made')
              h.granted = [...ids]
            },
          },
        }
      : {}),
  }),
}))
// who the folder is for: the kernel model also knows a person who starts later (the reads themselves are tested beside placed.ts)
vi.mock('$lib/server/governance/provisioning/placed', () => ({
  folderPeople: vi.fn(async () => {
    const add = h.source === 'kernel' ? [...h.members, 'later'] : h.members
    return { add, keep: add }
  }),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: vi.fn(async () => h.unit),
  listOrgUnitMembers: vi.fn(async () => h.members.map((user_keycloak_id) => ({ user_keycloak_id }))),
  setSubsystemWanted: vi.fn(async (_tx: unknown, _id: string, sub: string, wanted: boolean) => {
    h.calls.push('wish')
    if (h.unit && sub === 'nextcloud') h.unit.wants_nextcloud_folder = wanted
  }),
}))
vi.mock('$lib/server/governance/provisioning/member-ops', () => ({ enqueueMemberRemoveOps: vi.fn() }))
vi.mock('$lib/server/governance/provisioning/ledger', () => {
  const row = (sub: string) => h.rows.get(sub)
  const add = (sub: string) => {
    if (!row(sub)) h.rows.set(sub, { status: 'pending', external_id: null, first_failed_at: null })
  }
  return {
    ensureResourceRow: vi.fn(async (_u: string, sub: string) => add(sub)),
    enqueueResources: vi.fn(async (_tx: unknown, _u: string, subs: string[]) => subs.forEach(add)),
    getResource: vi.fn(async (_u: string, sub: string) => (row(sub) ? { ...row(sub)! } : null)),
    getResourceMark: vi.fn(async () => null),
    markResourceOk: vi.fn(async (_u: string, sub: string, id: string) => {
      h.rows.set(sub, { status: 'ok', external_id: id, first_failed_at: null })
    }),
    markResourceOkIfUnchanged: vi.fn(),
    markResourceFailed: vi.fn(async (_u: string, sub: string) => {
      const r = row(sub)!
      r.status = 'failed'
      r.first_failed_at ??= new Date()
    }),
    keepResourceDue: vi.fn(async (_u: string, sub: string) => {
      const r = row(sub)
      if (!r || r.status === 'ok') return false
      r.first_failed_at = null
      return true
    }),
    recordResourceExternalId: vi.fn(async (_u: string, sub: string, id: string) => {
      row(sub)!.external_id = id
    }),
    claimResourceExternalId: vi.fn(async () => true),
    postponeResource: vi.fn(),
    getResources: vi.fn(async () => []),
    detachResource: vi.fn(),
    requestResync: vi.fn(),
  }
})

import { POST } from './+server'

const UNIT = '00000000-0000-7000-8000-0000000000c1'

const ORIGIN = 'https://app.example.test'

async function press(over: { id?: string; user?: unknown; headers?: Record<string, string> } = {}) {
  const user = 'user' in over ? over.user : { id: 'u-admin', roles: ['council-admin'] }
  const url = new URL(`${ORIGIN}/members/committees/${over.id ?? UNIT}/folder`)
  const request = new Request(url, { method: 'POST', headers: over.headers ?? { cookie: 'session=s', origin: ORIGIN } })
  const event = { params: { id: over.id ?? UNIT }, url, request, locals: { auth: async () => (user ? { user } : null) } }
  const res = (await POST(event as never)) as Response
  return { status: res.status, body: (await res.json()) as { success: boolean; state?: string; code?: string; error?: string; warnings?: unknown[] } }
}

beforeEach(() => {
  h.may = true
  h.spec = null
  h.source = 'app'
  h.sourceDown = false
  h.kernelState = 'active'
  h.files = { served: true }
  h.wired = true
  h.unit = { id: UNIT, name: 'Vorstand', parent_id: null, wants_matrix_room: false, wants_nextcloud_folder: false }
  h.rows = new Map()
  h.folders = []
  h.granted = []
  h.down = false
  h.membersDown = false
  h.chatDown = false
  h.calls = []
  h.audit.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

/** Nothing was asked of the file server and no wish was stored. */
function untouched() {
  expect(h.calls).toEqual([])
  expect(h.rows.has('nextcloud')).toBe(false)
  expect(h.folders).toEqual([])
}

describe('who may', () => {
  it('asks the right to manage this committee, as the retry of its services does', async () => {
    await press()
    expect(h.spec).toMatchObject({ right: 'idt.structure.manage', scope: { unit: UNIT }, mode: 'with-roster' })
  })

  it('refuses a person without the right, and makes nothing', async () => {
    h.may = false
    expect((await press()).status).toBe(403)
    untouched()
  })

  it.each([
    ['another origin', { cookie: 'session=s', origin: 'https://other.example.test' }],
    ['another origin, with a Bearer header added', { cookie: 'session=s', origin: 'https://other.example.test', authorization: 'Bearer x' }],
    ['no origin at all', { cookie: 'session=s' }],
    ['a neighbouring site', { cookie: 'session=s', 'sec-fetch-site': 'same-site' }],
  ])('refuses a sign-in cookie that comes from %s, and makes nothing', async (_from, headers) => {
    expect((await press({ headers })).status).toBe(403)
    untouched()
  })

  it('takes a browser that names no origin and says the request is its own', async () => {
    expect((await press({ headers: { cookie: 'session=s', 'sec-fetch-site': 'same-origin' } })).status).toBe(200)
  })

  it('refuses without a sign-in', async () => {
    expect((await press({ user: null })).status).toBe(403)
    untouched()
  })

  it('answers 404 for a malformed id and for a committee that is not there', async () => {
    expect((await press({ id: 'nope' })).status).toBe(404)
    h.unit = null
    expect((await press()).status).toBe(404)
    untouched()
  })
})

describe('the folder', () => {
  it('is made, stored as the wish of the committee, given to its members and written to the audit log', async () => {
    const r = await press()
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ success: true, state: 'created' })
    expect(h.folders).toEqual(['Vorstand'])
    expect(h.granted).toEqual(['m1', 'm2'])
    expect(h.unit?.wants_nextcloud_folder).toBe(true)
    expect(h.audit).toHaveBeenCalledWith({ userId: 'u-admin', field: 'org_unit.folder.create', oldValue: null, newValue: `${UNIT}:created` })
  })

  it('is one folder when the button is pressed again', async () => {
    await press()
    const again = await press()
    expect(again.status).toBe(200)
    expect(again.body.state).toBe('created')
    expect(h.folders).toEqual(['Vorstand'])
  })

  it('is one folder when two people press at once', async () => {
    const [a, b] = await Promise.all([press(), press()])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(h.folders).toEqual(['Vorstand'])
  })

  it('counts by its own result: a chat room that fails does not turn it into a failure', async () => {
    h.unit!.wants_matrix_room = true
    h.chatDown = true
    const r = await press()
    expect(r.body).toMatchObject({ success: true, state: 'created' })
  })

  it('stands although the audit log could not be written', async () => {
    h.audit.mockRejectedValue(new Error('database away'))
    const r = await press()
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ success: true, state: 'created' })
  })
})

describe('the file server does not answer', () => {
  it('says the folder comes later, and leaves the row for the worker to take up', async () => {
    h.down = true
    const r = await press()
    expect(r.status).toBe(207)
    expect(r.body).toMatchObject({ success: false, state: 'later' })
    expect(h.rows.get('nextcloud')).toMatchObject({ status: 'failed', external_id: null })
    expect(h.unit?.wants_nextcloud_folder).toBe(true)
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ newValue: `${UNIT}:later` }))
  })

  it('starts the 24 hours anew for a row the worker had given up', async () => {
    const long = new Date('2026-01-01T00:00:00Z')
    h.rows.set('nextcloud', { status: 'failed', external_id: null, first_failed_at: long })
    h.down = true
    expect((await press()).body.state).toBe('later')
    expect(h.rows.get('nextcloud')!.first_failed_at!.getTime()).toBeGreaterThan(long.getTime())
  })

  it('answers the same when the folder is there and only the members are missing', async () => {
    h.membersDown = true
    const r = await press()
    expect(r.status).toBe(207)
    expect(r.body.state).toBe('later')
    expect(h.folders).toEqual(['Vorstand'])
  })

  it('makes one folder when it is pressed again after the server is back', async () => {
    h.down = true
    await press()
    h.down = false
    expect((await press()).body.state).toBe('created')
    expect(h.folders).toEqual(['Vorstand'])
  })
})

describe('refused before anything is stored', () => {
  it.each(['Haushalt/Finanzen', 'Anteil 50%', 'a\\b'])('a name no folder can have: %s', async (name) => {
    h.unit!.name = name
    const r = await press()
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('folder_name')
    expect(r.body.error).toContain('%')
    untouched()
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('but not for a committee that has its folder already and was renamed since', async () => {
    await press()
    h.unit!.name = 'Haushalt/Finanzen'
    expect((await press()).status).toBe(200)
    expect(h.folders).toEqual(['Vorstand'])
  })

  it('the files module is off', async () => {
    h.files = { served: false, reason: 'level2-off' }
    const r = await press()
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('files_off')
    untouched()
  })

  it('whether the files module is on cannot be read', async () => {
    h.files = { served: false, reason: 'unavailable' }
    expect((await press()).status).toBe(503)
    untouched()
  })

  it('the files module has no connection to a file server in this build', async () => {
    h.wired = false
    const r = await press()
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('files_off')
    untouched()
  })

  it('the committee is archived in the kernel roster', async () => {
    h.source = 'kernel'
    h.kernelState = 'archived'
    const r = await press()
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('committee_archived')
    untouched()
  })

  it('where the roster source cannot be read, so whether the committee is archived cannot be told', async () => {
    h.sourceDown = true
    h.kernelState = 'archived'
    const r = await press()
    expect(r.status).toBe(503)
    expect(r.body.code).toBe('roster_source_unreadable')
    untouched()
  })

  it('an active committee of the kernel roster gets its folder, with those who start later', async () => {
    h.source = 'kernel'
    expect((await press()).body.state).toBe('created')
    expect(h.granted).toEqual(['m1', 'm2', 'later'])
  })
})
