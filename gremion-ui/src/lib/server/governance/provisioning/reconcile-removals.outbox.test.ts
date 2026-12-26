// reconcileRemovals and the removal outbox: whoever the pass takes out of a unit's group also leaves its chat room and folder.
// Wiring only, without a database: which rows are written, when they are made due and when they go. That the rows are the
// right ones and that the drain acts on them is proven on a real database in reconcile-removals.kernel.integration.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  /** what happened, in order */
  events: [] as string[],
  /** subjects with an ended membership (the pass's evidence) */
  ended: new Set<string>(),
  /** subjects with a membership that is live or still to start */
  open: new Set<string>(),
  /** subjects placed by an office */
  offices: new Set<string>(),
  resources: [] as { subsystem: string; external_id: string | null }[],
  memberOps: [] as { user_keycloak_id: string; subsystem: string; status: string; first_failed_at: string | null; updated_at?: string }[],
  /** when the last placement of a subject ended */
  lastEnd: new Map<string, Date>(),
  enqueueFails: new Set<string>(),
  /** subjects whose placement cannot be read */
  unreadable: new Set<string>(),
  /** the group rows marked failed */
  marked: [] as string[],
  source: 'kernel',
  /** the units with a recorded group, as the tick reads them */
  unitIds: [] as string[],
  /** given-up rows the outbox takes up again; an Error: it cannot */
  revivable: [] as { org_unit_id: string; subsystem: string }[] | Error,
  /** the unit's sign-in group as the ledger names it */
  group: 'kc-group' as string | null,
  /** another unit's row holds the folder of this unit too */
  sharedFolder: false,
}))

vi.mock('$lib/server/db', () => ({ getDb: () => async () => state.unitIds.map((org_unit_id) => ({ org_unit_id })) }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn(async () => {}) }))
vi.mock('$lib/server/tenant/context', () => ({ requireTenant: () => ({ id: 't' }) }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: () => null }))
vi.mock('../../rollout', () => ({ getRolloutFresh: async () => state.source }))
vi.mock('../../roster/ids', () => ({ unitIdFor: async () => 'k-unit' }))
vi.mock('../../roster/read', () => ({
  kernelOrgUnitIdsWithOfficesForUser: async (subject: string) => {
    if (state.unreadable.has(subject)) throw new Error(`idt unreachable for ${subject}`)
    return state.offices.has(subject) ? ['unit'] : []
  },
  kernelRosterFacts: async () => ({ voting: [], nonVoting: [], members: [], holders: [] }),
}))
// the two membership reads of the pass, answered from the sets above: the one asks for open memberships, the other for ended ones
vi.mock('../../roster/kernel-read', () => ({
  kernelRead: async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(async (strings: TemplateStringsArray, ...args: unknown[]) => {
      const sql = strings.join(' ')
      // when the person's last placement ended: (unit, unit, subject)
      if (sql.includes('max(greatest')) return [{ ended_at: state.lastEnd.get(args[2] as string) ?? null }]
      const from = sql.includes('m.ended_at IS NULL OR') ? state.open : state.ended
      return (args[1] as string[]).filter((s) => from.has(s)).map((subject) => ({ subject }))
    }),
}))
vi.mock('../org-units-db', () => ({ getOrgUnit: async () => ({ id: 'unit' }) }))
vi.mock('./ledger', () => ({
  GIVE_UP_AFTER_SECONDS: 24 * 3600,
  getResource: async (_unit: string, subsystem: string) =>
    subsystem === 'keycloak'
      ? { external_id: state.group }
      : (state.resources.find((r) => r.subsystem === subsystem) ?? null),
  getResources: async () => state.resources,
  resourceHeldByAnotherUnit: async () => state.sharedFolder,
  markResourceFailed: vi.fn(async (_unit: string, subsystem: string, reason: string) => { state.marked.push(`${subsystem} ${reason}`) }),
}))
vi.mock('./mutex', () => ({ withUnitLock: async (_id: string, fn: () => Promise<unknown>) => fn() }))
vi.mock('./orchestrator', () => ({ defaultAdapters: () => ({}) }))
vi.mock('./member-ops', () => ({
  getMemberOps: async () => state.memberOps,
  reviveGivenUpRemoveOps: async (limit: number) => {
    state.events.push(`revive ${limit}`)
    if (state.revivable instanceof Error) throw state.revivable
    return state.revivable
  },
}))
vi.mock('./member-remove-guard', () => ({
  enqueueDormantRemoveOps: async (_unit: string, subject: string, subsystems: string[]) => {
    if (state.enqueueFails.has(subject)) throw new Error(`insert failed for ${subject}`)
    if (subsystems.length > 0) state.events.push(`queue ${subject} ${subsystems.join(',')}`)
    return subsystems.map((s) => `${subject}/${s}`)
  },
  activateRemoveOps: async (ids: string[]) => { if (ids.length > 0) state.events.push(`due ${ids.join(' ')}`) },
  dropRemoveOps: async (ids: string[]) => { if (ids.length > 0) state.events.push(`drop ${ids.join(' ')}`) },
}))

const { reconcileRemovals, reconcileRemovalsTick } = await import('./reconcile-removals')
const { writeAuditEntry } = await import('$lib/server/audit-db')
/** the words the pass wrote to the audit log, in order */
const audited = () => vi.mocked(writeAuditEntry).mock.calls.map((c) => c[0].newValue)

interface Hooks { remove?: (subject: string) => Promise<void> | void; add?: (subject: string) => Promise<void> | void }
function fakes(inGroup: string[], hooks: Hooks = {}) {
  const keycloak = {
    removeMember: async (_group: string, subject: string) => { state.events.push(`group-remove ${subject}`); await hooks.remove?.(subject) },
    addMember: async (_group: string, subject: string) => { state.events.push(`group-add ${subject}`); await hooks.add?.(subject) },
  }
  return {
    adapters: { keycloak } as never,
    kc: { getGroupMembers: async () => inGroup.map((id) => ({ id })) } as never,
  }
}
const run = (inGroup: string[], hooks: Hooks = {}) => reconcileRemovals('unit', fakes(inGroup, hooks))

beforeEach(() => {
  vi.mocked(writeAuditEntry).mockClear()
  state.events.length = 0
  state.marked.length = 0
  for (const set of [state.ended, state.open, state.offices, state.enqueueFails, state.unreadable]) set.clear()
  state.resources = [
    { subsystem: 'keycloak', external_id: 'kc-group' },
    { subsystem: 'matrix', external_id: '!room' },
    { subsystem: 'nextcloud', external_id: '7' },
  ]
  state.memberOps = []
  state.lastEnd.clear()
  state.source = 'kernel'
  state.unitIds = []
  state.revivable = []
  state.group = 'kc-group'
  state.sharedFolder = false
  state.ended.add('gone')
})

describe('reconcileRemovals: chat room and folder', () => {
  it('writes the rows before the group is touched and makes them due once the person is out', async () => {
    const report = await run(['gone'])
    expect(report).toMatchObject({ removed: ['gone'], failed: 0 })
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'group-remove gone', 'due gone/matrix gone/nextcloud'])
  })

  it('queues nothing for a person who is still placed, or placed for a later date', async () => {
    state.ended.add('later')
    state.open.add('later')
    state.ended.add('officer')
    state.offices.add('officer')
    const report = await run(['later', 'officer'])
    expect(report.removed).toEqual([])
    expect(state.events).toEqual([])
  })

  it('queues only what the unit holds outside, and nothing without an external id', async () => {
    state.resources = [{ subsystem: 'matrix', external_id: null }, { subsystem: 'nextcloud', external_id: null }]
    const report = await run(['gone'])
    expect(report.removed).toEqual(['gone'])
    expect(state.events).toEqual(['group-remove gone'])
  })

  it('does not write a second row beside one that can still run; a finished or given-up row does not count', async () => {
    state.memberOps = [
      { user_keycloak_id: 'gone', subsystem: 'matrix', status: 'pending', first_failed_at: null },
      { user_keycloak_id: 'gone', subsystem: 'nextcloud', status: 'ok', first_failed_at: null },
      { user_keycloak_id: 'someone-else', subsystem: 'nextcloud', status: 'pending', first_failed_at: null },
    ]
    await run(['gone'])
    expect(state.events[0]).toBe('queue gone nextcloud')

    state.events.length = 0
    state.memberOps = [
      { user_keycloak_id: 'gone', subsystem: 'matrix', status: 'failed', first_failed_at: new Date(Date.now() - 60_000).toISOString() },
      { user_keycloak_id: 'gone', subsystem: 'nextcloud', status: 'failed', first_failed_at: new Date(Date.now() - 48 * 3600_000).toISOString() },
    ]
    await run(['gone'])
    expect(state.events[0]).toBe('queue gone nextcloud')
  })

  const finished = (at: string) =>
    ['matrix', 'nextcloud'].map((subsystem) => ({ user_keycloak_id: 'gone', subsystem, status: 'ok', first_failed_at: null, updated_at: at }))

  it('does not write a removal again that finished after the last placement ended, however often the group refuses', async () => {
    state.lastEnd.set('gone', new Date('2026-03-01T00:00:00Z'))
    state.memberOps = finished('2026-03-02T00:00:00Z')
    const report = await run(['gone'], { remove: () => { throw new Error('keycloak down') } })
    expect(report).toMatchObject({ removed: [], failed: 1 })
    expect(state.events).toEqual(['group-remove gone'])
  })

  it('writes it again when a placement has ended since it finished', async () => {
    state.lastEnd.set('gone', new Date('2026-03-03T00:00:00Z'))
    state.memberOps = finished('2026-03-02T00:00:00Z')
    await run(['gone'])
    expect(state.events[0]).toBe('queue gone matrix,nextcloud')
  })

  it('a person whose rows cannot be written stays in the group for the next pass; the others go on', async () => {
    state.ended.add('other')
    state.enqueueFails.add('gone')
    const report = await run(['gone', 'other'])
    expect(report).toMatchObject({ removed: ['other'], failed: 1 })
    expect(report.reason).toBe('insert failed for <subject>')
    expect(state.events).toEqual(['queue other matrix,nextcloud', 'group-remove other', 'due other/matrix other/nextcloud'])
  })

  it('a group removal that fails still makes the rows due: the roster does not place the person', async () => {
    const report = await run(['gone'], { remove: () => { throw new Error('keycloak down') } })
    expect(report).toMatchObject({ removed: [], failed: 1 })
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'group-remove gone', 'due gone/matrix gone/nextcloud'])
  })

  it('a person placed again during the removal keeps chat and folder: the group takes them back, then the rows go', async () => {
    const report = await run(['gone'], { remove: (s) => { state.offices.add(s) } })
    expect(report.readded).toEqual(['gone'])
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'group-remove gone', 'group-add gone', 'drop gone/matrix gone/nextcloud'])
  })

  it('a placement that cannot be read before the removal leaves the person alone, and says so', async () => {
    state.unreadable.add('gone')
    const report = await run(['gone'])
    expect(report).toMatchObject({ removed: [], failed: 1, reason: 'idt unreachable for <subject>' })
    expect(state.events).toEqual([])
  })

  it('a placement that cannot be read after the removal keeps the rows for the worker to decide, and puts the person back', async () => {
    const report = await run(['gone'], { remove: (s) => { state.unreadable.add(s) } })
    expect(report).toMatchObject({ removed: [], readded: [], failed: 1, reason: 'idt unreachable for <subject>' })
    // neither dropped (that needs a positive answer) nor made due (that needs a negative one): they wake up on their own
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'group-remove gone', 'group-add gone'])
    expect(state.marked).toEqual([])
  })

  it('after a placement that cannot be read, a put-back that fails still keeps the rows and marks the group row', async () => {
    const report = await run(['gone'], { remove: (s) => { state.unreadable.add(s) }, add: () => { throw new Error('keycloak down') } })
    expect(report).toMatchObject({ removed: [], failed: 1 })
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'group-remove gone', 'group-add gone'])
    expect(state.marked).toEqual(['keycloak member add: keycloak down'])
  })

  // out of the group, the person would not be found again when an office ends: the rows are what is left to do it
  it('a put-back that fails keeps the rows, dormant, for the worker', async () => {
    const report = await run(['gone'], { remove: (s) => { state.offices.add(s) }, add: () => { throw new Error('no') } })
    expect(report).toMatchObject({ readded: [], failed: 1 })
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'group-remove gone', 'group-add gone'])
  })
})

describe('reconcileRemovalsTick: removals that had given up', () => {
  // the person may have left the group long ago, so the pass would not see them: the outbox row is all that is left
  it('takes them up again on every tick, whether or not any unit has a group, and names unit and system, no person', async () => {
    state.revivable = ['matrix', 'matrix', 'nextcloud'].map((subsystem) => ({ org_unit_id: 'u1', subsystem, user_keycloak_id: 'gone' }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await reconcileRemovalsTick()
    expect(state.events).toEqual(['revive 25'])
    expect(log.mock.calls.map((c) => c.join(' '))).toEqual([
      '[provisioning-reconcile] 3 removal row(s) had given up and are tried again: u1/matrix, u1/nextcloud',
    ])
    log.mockRestore()
  })

  it('does not stop the pass when they cannot be taken up', async () => {
    state.unitIds = ['unit']
    state.revivable = new Error('database away')
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const reports = await reconcileRemovalsTick(fakes(['gone']))
    expect(reports.map((r) => r.removed)).toEqual([['gone']])
    expect(log.mock.calls.map((c) => c.join(' '))).toEqual(['[provisioning-reconcile] given-up removals could not be taken up again: database away'])
    log.mockRestore()
  })

  it('does nothing in app mode', async () => {
    state.source = 'app'
    await reconcileRemovalsTick()
    expect(state.events).toEqual([])
  })
})

// a file server that hangs answers each list only when the time limit of the request is up
describe('reconcileRemovalsTick: a folder that cannot be listed', () => {
  it('lists no further folder in that tick, goes on with the sign-in groups, and starts the next tick after that unit', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.unitIds = ['z1', 'z2', 'z3']
    let hangs = true
    let lists = 0
    const f = fakes(['gone'])
    const nextcloud = { listMembers: async () => { lists++; if (hangs) throw new Error('timed out'); return [] } }
    const deps = { adapters: { ...(f.adapters as object), nextcloud } as never, kc: f.kc }

    const first = await reconcileRemovalsTick(deps)
    expect(lists).toBe(1)
    expect(first.map((r) => [r.unitId, r.removed, r.failed])).toEqual([['z1', ['gone'], 1], ['z2', ['gone'], 0], ['z3', ['gone'], 0]])

    // the units whose folder was not looked at come first now
    hangs = false
    const second = await reconcileRemovalsTick(deps)
    expect(second.map((r) => r.unitId)).toEqual(['z2', 'z3', 'z1'])
    expect(lists).toBe(4)
    error.mockRestore()
  })
})

// a membership can end while the person is in the unit's folder and not in its sign-in group (one of the two adds failed)
describe('reconcileRemovals: the folder is looked at too', () => {
  /** the pass with a sign-in group and a folder that list these people */
  function withFolder(inGroup: string[], inFolder: string[] | Error) {
    const f = fakes(inGroup)
    const listed: string[] = []
    const nextcloud = {
      listMembers: async (externalId: string) => {
        listed.push(externalId)
        if (inFolder instanceof Error) throw inFolder
        return inFolder
      },
    }
    return { listed, adapters: { ...(f.adapters as object), nextcloud } as never, kc: f.kc }
  }

  it('a membership that has ended leaves the folder although the person is not in the sign-in group', async () => {
    const f = withFolder([], ['gone'])
    const report = await reconcileRemovals('unit', f)
    expect(f.listed).toEqual(['7'])
    expect(report).toMatchObject({ skipped: null, removed: [], queued: ['gone'], failed: 0 })
    // no sign-in group call of any kind: the person is not in it
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'due gone/matrix gone/nextcloud'])
    // nothing has been removed yet, and the audit log says so
    expect(audited()).toEqual(['unit:gone:queued'])
  })

  it('leaves alone who has a running or later membership, an office, or no membership that ever ended', async () => {
    for (const s of ['running', 'later', 'officer']) state.ended.add(s)
    state.open.add('running')
    state.open.add('later')
    state.offices.add('officer')
    const report = await reconcileRemovals('unit', withFolder([], ['running', 'later', 'officer', 'added-by-hand']))
    expect(report).toMatchObject({ queued: [], failed: 0 })
    expect(state.events).toEqual([])
  })

  it('a person in both is taken out once', async () => {
    const report = await reconcileRemovals('unit', withFolder(['gone'], ['gone']))
    expect(report).toMatchObject({ removed: ['gone'], queued: [] })
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'group-remove gone', 'due gone/matrix gone/nextcloud'])
    expect(audited()).toEqual(['unit:gone:reconciled'])
  })

  it('writes nothing and reports nobody while a removal is on its way, or has run since the membership ended', async () => {
    state.memberOps = ['matrix', 'nextcloud'].map((subsystem) => ({ user_keycloak_id: 'gone', subsystem, status: 'pending', first_failed_at: null }))
    expect(await reconcileRemovals('unit', withFolder([], ['gone']))).toMatchObject({ queued: [], failed: 0 })
    state.lastEnd.set('gone', new Date('2026-03-01T00:00:00Z'))
    state.memberOps = state.memberOps.map((o) => ({ ...o, status: 'ok', updated_at: '2026-03-02T00:00:00Z' }))
    // whoever is in the folder again after that was put there by hand
    expect(await reconcileRemovals('unit', withFolder([], ['gone']))).toMatchObject({ queued: [] })
    expect(state.events).toEqual([])
  })

  // a person put back by hand stays; a removal that did not hold looks the same, so it must not be silent
  it('says once, naming the unit and nobody, that the folder holds a person whose removal is recorded as done', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    state.lastEnd.set('gone', new Date('2026-03-01T00:00:00Z'))
    state.memberOps = ['matrix', 'nextcloud'].map((subsystem) => ({ user_keycloak_id: 'gone', subsystem, status: 'ok', first_failed_at: null, updated_at: '2026-03-02T00:00:00Z' }))
    for (let visit = 0; visit < 3; visit++) {
      expect(await reconcileRemovals('unit-put-back', withFolder([], ['gone']))).toMatchObject({ queued: [], failed: 0 })
    }
    expect(warn.mock.calls).toEqual([[expect.stringContaining('unit-put-back')]])
    expect(String(warn.mock.calls[0]![0])).not.toContain('gone')
    expect(state.events).toEqual([])
    warn.mockRestore()
  })

  it('says it again for another person of the same unit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const done = (user: string) => ({ user_keycloak_id: user, subsystem: 'nextcloud', status: 'ok', first_failed_at: null, updated_at: '2026-03-02T00:00:00Z' })
    state.ended.add('former')
    for (const user of ['gone', 'former']) state.lastEnd.set(user, new Date('2026-03-01T00:00:00Z'))
    state.memberOps = [done('gone'), done('former')]
    await reconcileRemovals('unit-two-people', withFolder([], ['gone']))
    expect(warn).toHaveBeenCalledTimes(1)
    for (let visit = 0; visit < 2; visit++) await reconcileRemovals('unit-two-people', withFolder([], ['gone', 'former']))
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/gone|former/)
    warn.mockRestore()
  })

  it('says nothing of the kind while the removal from the folder is still to run', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    state.lastEnd.set('gone', new Date('2026-03-01T00:00:00Z'))
    // the chat removal is done, the folder's is not: first waiting, then not yet written at all
    const chatDone = { user_keycloak_id: 'gone', subsystem: 'matrix', status: 'ok', first_failed_at: null, updated_at: '2026-03-02T00:00:00Z' }
    state.memberOps = [chatDone, { ...chatDone, subsystem: 'nextcloud', status: 'pending' }]
    await reconcileRemovals('unit-on-the-way', withFolder([], ['gone']))
    state.memberOps = [chatDone]
    expect(await reconcileRemovals('unit-on-the-way', withFolder([], ['gone']))).toMatchObject({ queued: ['gone'] })
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('a folder that cannot be listed takes nobody out of it, and the sign-in group is handled as ever', async () => {
    state.ended.add('folder-only')
    const report = await reconcileRemovals('unit', withFolder(['gone'], new Error('nextcloud down')))
    expect(report).toMatchObject({ removed: ['gone'], queued: [], failed: 1, reason: 'the folder could not be read: nextcloud down' })
    expect(state.events).toEqual(['queue gone matrix,nextcloud', 'group-remove gone', 'due gone/matrix gone/nextcloud'])
  })

  it('the cause of a folder that cannot be listed names no unit and no account', async () => {
    const cause = 'Nextcloud GET /ocs/v1.php/cloud/groups/ou-k-6f9619ff-8b86-4011-b42d-00c04fc964ff?format=json -> 503'
    const report = await reconcileRemovals('unit', withFolder([], new Error(cause)))
    expect(report.reason).toBe('the folder could not be read: Nextcloud GET /ocs/v1.php/cloud/groups/ou-k-<id>?format=json -> 503')
  })

  it('a placement that cannot be read leaves the person in the folder, and says so', async () => {
    state.unreadable.add('gone')
    const report = await reconcileRemovals('unit', withFolder([], ['gone']))
    expect(report).toMatchObject({ queued: [], failed: 1, reason: 'idt unreachable for <subject>' })
    expect(state.events).toEqual([])
  })

  // which of the people in it the other unit places is not asked here
  it('a folder that another unit holds too is not listed', async () => {
    state.sharedFolder = true
    const f = withFolder([], ['gone'])
    expect(await reconcileRemovals('unit', f)).toMatchObject({ queued: [], failed: 0 })
    expect(f.listed).toEqual([])
    expect(state.events).toEqual([])
  })

  it('a unit without a sign-in group still has its folder looked at', async () => {
    state.group = null
    const f = withFolder(['never-asked'], ['gone'])
    const kc = { getGroupMembers: vi.fn() }
    const report = await reconcileRemovals('unit', { adapters: f.adapters, kc: kc as never })
    expect(report).toMatchObject({ skipped: null, queued: ['gone'] })
    expect(kc.getGroupMembers).not.toHaveBeenCalled()
  })

  it('a unit with neither is left alone', async () => {
    state.group = null
    state.resources = [{ subsystem: 'matrix', external_id: '!room' }]
    expect(await reconcileRemovals('unit', withFolder([], ['gone']))).toMatchObject({ skipped: 'no_group', queued: [] })
    expect(state.events).toEqual([])
  })

  it('the folder shares the limit of the pass with the sign-in group', async () => {
    state.ended.add('second')
    state.ended.add('third')
    const report = await reconcileRemovals('unit', { ...withFolder(['gone'], ['gone', 'second', 'third']), limit: 2 })
    expect(report).toMatchObject({ removed: ['gone'], queued: ['second'], truncated: true })
  })

  it('people who need nothing do not use up the limit', async () => {
    state.ended.add('waiting')
    state.memberOps = ['matrix', 'nextcloud'].map((subsystem) => ({ user_keycloak_id: 'gone', subsystem, status: 'pending', first_failed_at: null }))
    const report = await reconcileRemovals('unit', { ...withFolder([], ['gone', 'waiting']), limit: 1 })
    expect(report).toMatchObject({ queued: ['waiting'], truncated: false })
  })
})
