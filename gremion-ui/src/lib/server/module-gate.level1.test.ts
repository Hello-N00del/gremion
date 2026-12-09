import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_DENY } from '@gremion/provisioning'
import type { GremionConfig } from '$lib/server/config'

// TASK-044-b, gremion-ui side: the gate consults level 1 (the platform enablement, module-level1.ts) as well as
// level 2 (config.modules). This suite pins the effective-module rule as a truth table, the manifest-to-catalogue
// mapping against the shipped modules, and what every gate helper does with level 1 off, unreadable and on.
// Uses the REAL manifests (board, calendar, messages, ...), so a wrong id mapping fails here.

const privateEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>)
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 'cust-1' }) }))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({ modules: {} }) }))

import {
  catalogueIdOfManifest,
  disabledModuleForPath,
  disabledModuleForPublicPath,
  effectiveModuleState,
  effectiveModules,
  isModuleServed,
  level1EnableRefusal,
  moduleGateResponse,
  type EffectiveModuleInput,
} from './module-gate'
import { _setLevel1ReaderForTests, type Level1Result } from './module-level1'
import { DENIED_BY_NAME } from '$lib/modules/catalogue-map'
import { MODULE_MANIFESTS } from '$lib/modules/registry'

const ENABLED = (...ids: string[]): Level1Result => ({ ok: true, enabled: new Set(ids) })
const UNAVAILABLE: Level1Result = { ok: false, reason: 'unavailable' }

describe('effectiveModuleState: the truth table', () => {
  // served iff level 1 enabled AND not denied AND has a manifest AND level 2 is not false.
  // level1: 'on' (the catalogue id is enabled), 'off' (a platform answer without it), 'unavailable', null (not enforced).
  type L1 = 'on' | 'off' | 'unavailable' | null
  const mk = (over: Partial<{ hasManifest: boolean; catalogueId: string | null; level1: L1; level2: boolean | undefined }>): EffectiveModuleInput => {
    const o = { hasManifest: true, catalogueId: 'calendar' as string | null, level1: 'on' as L1, level2: true as boolean | undefined, ...over }
    const level1 =
      o.level1 === null ? null : o.level1 === 'unavailable' ? UNAVAILABLE : ENABLED(...(o.level1 === 'on' && o.catalogueId ? [o.catalogueId] : ['elections']))
    return { hasManifest: o.hasManifest, catalogueId: o.catalogueId, level1, level2: o.level2 }
  }
  const served = { served: true } as const
  const off = (reason: string) => ({ served: false, reason })

  const table: [string, EffectiveModuleInput, unknown][] = [
    ['L1 on, L2 true -> served', mk({}), served],
    ['L1 on, L2 absent -> served (only an explicit false switches a module off)', mk({ level2: undefined }), served],
    ['L1 on, L2 false -> off (the customer switched it off)', mk({ level2: false }), off('level2-off')],
    ['L1 OFF, L2 true -> off (level 2 never widens level 1)', mk({ level1: 'off' }), off('level1-off')],
    ['L1 OFF, L2 absent -> off', mk({ level1: 'off', level2: undefined }), off('level1-off')],
    ['L1 off, L2 false -> off', mk({ level1: 'off', level2: false }), off('level2-off')],
    ['L1 unreadable, L2 true -> off, unavailable', mk({ level1: 'unavailable' }), off('unavailable')],
    ['L1 unreadable, L2 absent -> off, unavailable', mk({ level1: 'unavailable', level2: undefined }), off('unavailable')],
    ['L1 unreadable, L2 false -> off (its own switch says so first)', mk({ level1: 'unavailable', level2: false }), off('level2-off')],
    ['denied by name (vault) even with L1 on and L2 true -> off', mk({ catalogueId: 'vault' }), off('denied')],
    ['board is not denied: L1 on, L2 true -> served', mk({ catalogueId: 'board' }), served],
    ['no manifest -> off whatever the levels say', mk({ hasManifest: false }), off('no-manifest')],
    ['no catalogue entry under enforcement -> off (nothing for level 1 to enable)', mk({ catalogueId: null }), off('level1-off')],
    ['level 1 not enforced, L2 true -> served (an install without a platform database)', mk({ level1: null }), served],
    ['level 1 not enforced, L2 false -> off', mk({ level1: null, level2: false }), off('level2-off')],
    ['level 1 not enforced, no catalogue entry, L2 true -> served (as before)', mk({ level1: null, catalogueId: null }), served],
    ['level 1 not enforced, vault -> as before (level 2 only)', mk({ level1: null, catalogueId: 'vault' }), served],
  ]
  it.each(table)('%s', (_name, input, expected) => {
    expect(effectiveModuleState(input)).toEqual(expected)
  })
})

describe('the deny set', () => {
  it('is vault only, and equals the provisioning DEFAULT_DENY in both directions', () => {
    expect([...DENIED_BY_NAME]).toEqual(['vault'])
    for (const id of DENIED_BY_NAME) expect(DEFAULT_DENY.has(id), `${id} is denied here but not in DEFAULT_DENY`).toBe(true)
    for (const id of DEFAULT_DENY) expect(DENIED_BY_NAME.has(id), `${id} is in DEFAULT_DENY but not denied here`).toBe(true)
  })
  it('does not deny the board: with level 1 enabled it stays served', () => {
    expect(DENIED_BY_NAME.has('board')).toBe(false)
    expect(effectiveModuleState({ hasManifest: true, catalogueId: catalogueIdOfManifest('board'), level1: ENABLED('board'), level2: true })).toEqual({ served: true })
  })
})

describe('manifest id -> catalogue id', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
  it('maps the ids that differ, and the live ones to themselves', () => {
    expect(catalogueIdOfManifest('messages')).toBe('messaging')
    expect(catalogueIdOfManifest('newsletter')).toBe('publishing')
    for (const id of ['board', 'calendar', 'elections', 'votes', 'files', 'content']) expect(catalogueIdOfManifest(id)).toBe(id)
    expect(catalogueIdOfManifest('demo_widget')).toBeNull()
  })
  it('every shipped toggleable manifest maps to a catalogue id that has a modules/<id>/module.json', () => {
    const toggleable = MODULE_MANIFESTS.filter((m) => m.toggleable)
    expect(toggleable.length).toBeGreaterThan(0)
    for (const m of toggleable) {
      const catalogueId = catalogueIdOfManifest(m.id)
      expect(catalogueId, `manifest ${m.id} has no catalogue id: with level 1 enforced it would be switched off`).not.toBeNull()
      expect(existsSync(join(repoRoot, 'modules', catalogueId as string, 'module.json')), `modules/${catalogueId}/module.json`).toBe(true)
    }
  })
  it('every manifest that owns route prefixes is toggleable (an always-on manifest owns none)', () => {
    const offenders = MODULE_MANIFESTS.filter((m) => m.routePrefixes.length > 0 && !m.toggleable).map((m) => m.id)
    expect(offenders, 'manifests that own route prefixes but are not toggleable').toEqual([])
  })
  it('two manifests never share a catalogue id', () => {
    const ids = MODULE_MANIFESTS.filter((m) => m.toggleable).map((m) => catalogueIdOfManifest(m.id))
    expect(new Set(ids).size).toBe(ids.length)
  })
})

function cfg(modules: Record<string, boolean>): GremionConfig {
  return { modules } as unknown as GremionConfig
}
const ALL_ON = { board: true, calendar: true, messages: true, votes: true, elections: true, files: true, content: true, newsletter: true }

function enforce(read: (customerId: string) => Promise<ReadonlySet<string>>) {
  privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
  const spy = vi.fn(read)
  _setLevel1ReaderForTests(spy)
  return spy
}

beforeEach(() => {
  delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
  _setLevel1ReaderForTests(null)
})

describe('the gate with level 1 enforced', () => {
  it('level 1 OFF + level 2 true: an api prefix answers 403 Module disabled, a page prefix names the module', async () => {
    enforce(async () => new Set(['calendar']))
    const res = await moduleGateResponse('/api/board/tasks', cfg(ALL_ON), {})
    expect(res?.status).toBe(403)
    expect(await res?.text()).toBe('Module disabled')
    expect(await disabledModuleForPath('/tasks', cfg(ALL_ON), {})).toEqual({ moduleId: 'board', reason: 'disabled' })
  })

  it('level 1 on: the same paths pass; board with level 1 enabled stays served', async () => {
    enforce(async () => new Set(['board', 'calendar']))
    expect(await moduleGateResponse('/api/board/tasks', cfg(ALL_ON), {})).toBeNull()
    expect(await disabledModuleForPath('/tasks', cfg(ALL_ON), {})).toBeNull()
    expect(await disabledModuleForPath('/calendar', cfg(ALL_ON), {})).toBeNull()
  })

  it('a module whose catalogue id differs is decided by that id (messages <- messaging, newsletter <- publishing)', async () => {
    enforce(async () => new Set(['messaging', 'publishing']))
    expect(await moduleGateResponse('/api/messages/rooms', cfg(ALL_ON), {})).toBeNull()
    expect(await moduleGateResponse('/api/newsletter/lists', cfg(ALL_ON), {})).toBeNull()
    // the manifest id itself is not a catalogue id: with only `messages` enabled the module is off
    enforce(async () => new Set(['messages', 'newsletter']))
    expect((await moduleGateResponse('/api/messages/rooms', cfg(ALL_ON), {}))?.status).toBe(403)
  })

  it('level 1 unreadable: 503 with the fixed body and Retry-After 30, for a page the verdict says unavailable', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    const res = await moduleGateResponse('/api/calendar/events', cfg(ALL_ON), {})
    expect(res?.status).toBe(503)
    expect(await res?.text()).toBe('Module state unavailable')
    expect(res?.headers.get('retry-after')).toBe('30')
    expect(await disabledModuleForPath('/calendar', cfg(ALL_ON), {})).toEqual({ moduleId: 'calendar', reason: 'unavailable' })
  })

  it('level 1 unreadable but the customer switched the module off: still 403 (its own switch says so)', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    expect((await moduleGateResponse('/api/calendar/events', cfg({ ...ALL_ON, calendar: false }), {}))?.status).toBe(403)
  })

  it('the public video proxy follows messages and level 1 too', async () => {
    enforce(async () => new Set(['calendar']))
    expect(await disabledModuleForPublicPath('/element-call', cfg(ALL_ON), {})).toEqual({ moduleId: 'messages', reason: 'disabled' })
    enforce(async () => new Set(['messaging']))
    expect(await disabledModuleForPublicPath('/livekit/jwt', cfg(ALL_ON), {})).toBeNull()
    enforce(async () => {
      throw new Error('down')
    })
    expect(await disabledModuleForPublicPath('/livekit/jwt', cfg(ALL_ON), {})).toEqual({ moduleId: 'messages', reason: 'unavailable' })
  })

  it('exempt paths (newsletter unsubscribe) stay reachable and trigger no read', async () => {
    const spy = enforce(async () => new Set<string>())
    expect(await disabledModuleForPath('/newsletter/unsubscribe', cfg(ALL_ON), {})).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })

  it('one read per request, however many gate calls share it', async () => {
    const spy = enforce(async () => new Set(['board']))
    const request = {}
    await moduleGateResponse('/api/board/tasks', cfg(ALL_ON), request)
    await disabledModuleForPath('/tasks', cfg(ALL_ON), request)
    await effectiveModules(request, ALL_ON)
    await isModuleServed('board', request, ALL_ON)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith('cust-1')
  })

  it('no read for a request that is neither a module path nor a layout load', async () => {
    const spy = enforce(async () => new Set(['board']))
    expect(await moduleGateResponse('/dashboard', cfg(ALL_ON), {})).toBeNull()
    expect(await moduleGateResponse('/api/governance/committees', cfg(ALL_ON), {})).toBeNull()
    expect(await disabledModuleForPublicPath('/auth/login', cfg(ALL_ON), {})).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })

  it('no read for a module the customer already switched off', async () => {
    const spy = enforce(async () => new Set(['board']))
    await moduleGateResponse('/api/board/tasks', cfg({ ...ALL_ON, board: false }), {})
    expect(spy).not.toHaveBeenCalled()
  })

  it('without the platform URL the gate is level 2 only and reads nothing', async () => {
    const spy = vi.fn(async () => new Set<string>())
    _setLevel1ReaderForTests(spy)
    expect(await moduleGateResponse('/api/board/tasks', cfg(ALL_ON), {})).toBeNull()
    expect((await moduleGateResponse('/api/board/tasks', cfg({ ...ALL_ON, board: false }), {}))?.status).toBe(403)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('effectiveModules (the layout load)', () => {
  it('returns the stored map unchanged where level 1 is not enforced', async () => {
    const modules = { ...ALL_ON, vertical_switch: true }
    expect(await effectiveModules({}, modules)).toEqual(modules)
  })
  it('switches off every toggleable module level 1 does not enable, and leaves other keys alone', async () => {
    enforce(async () => new Set(['board', 'messaging']))
    const out = await effectiveModules({}, { ...ALL_ON, finance: true })
    expect(out.board).toBe(true)
    expect(out.messages).toBe(true)
    expect(out.calendar).toBe(false)
    expect(out.votes).toBe(false)
    expect(out.files).toBe(false)
    expect(out.finance).toBe(true)
  })
  it('level 1 unreadable: every toggleable module reads as off', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    const out = await effectiveModules({}, ALL_ON)
    for (const id of Object.keys(ALL_ON)) expect(out[id], id).toBe(false)
  })
  it('never switches a module the customer has off back on', async () => {
    enforce(async () => new Set(['board', 'calendar']))
    expect((await effectiveModules({}, { ...ALL_ON, calendar: false })).calendar).toBe(false)
  })
})

describe('isModuleServed (the votes page)', () => {
  it('an absent level-2 key reads as on; level 1 off switches elections off', async () => {
    expect(await isModuleServed('elections', {}, {})).toBe(true)
    expect(await isModuleServed('elections', {}, undefined)).toBe(true)
    expect(await isModuleServed('elections', {}, { elections: false })).toBe(false)
    enforce(async () => new Set(['votes']))
    expect(await isModuleServed('elections', {}, { elections: true })).toBe(false)
    expect(await isModuleServed('votes', {}, { votes: true })).toBe(true)
  })
})

describe('level1EnableRefusal (PATCH /api/settings)', () => {
  it('refuses a true entry the platform has not enabled, naming it; false is always allowed', async () => {
    enforce(async () => new Set(['calendar']))
    expect(await level1EnableRefusal({}, { calendar: true, board: true })).toEqual({ kind: 'not-enabled', ids: ['board'] })
    expect(await level1EnableRefusal({}, { board: false, votes: false })).toBeNull()
    expect(await level1EnableRefusal({}, { calendar: true })).toBeNull()
  })
  it('level 1 unreadable with any true entry: unavailable; with only false entries: allowed, no read', async () => {
    const spy = enforce(async () => {
      throw new Error('down')
    })
    expect(await level1EnableRefusal({}, { calendar: false })).toBeNull()
    expect(spy).not.toHaveBeenCalled()
    expect(await level1EnableRefusal({}, { calendar: true })).toEqual({ kind: 'unavailable' })
  })
  it('does nothing where level 1 is not enforced, and ignores ids no toggleable manifest owns', async () => {
    expect(await level1EnableRefusal({}, { board: true })).toBeNull()
    enforce(async () => new Set<string>())
    expect(await level1EnableRefusal({}, { core: true, demo_widget: true })).toBeNull()
    expect(await level1EnableRefusal({}, undefined)).toBeNull()
  })
})
