// @vitest-environment node
//
// Settings > Module lists a module only when the one availability helper (lib/modules/availability.ts, the
// helper the control panel asks too) does not say it cannot run on this install. The helper is replaced here by
// one that flags other modules than the real one does, so what is pinned is the WIRING: the lists follow the
// helper, not a held-off list or any list of their own. (With the real helper the outputs are pinned by
// service.test.ts and operator-modules.test.ts.)
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TenantContext } from '$lib/server/tenant/context'

const h = vi.hoisted(() => ({ getCouncilDb: vi.fn(), readConfig: vi.fn(), unavailable: new Set<string>() }))
vi.mock('./council-db', async (orig) => ({ ...(await orig<typeof import('./council-db')>()), getCouncilDb: h.getCouncilDb }))
vi.mock('./store', () => ({ insertSwitch: vi.fn(), listSwitches: vi.fn().mockResolvedValue([]) }))
vi.mock('$lib/server/config', () => ({ readConfig: h.readConfig }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn() }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/modules/availability', () => ({
  UNAVAILABLE_LABEL: 'Auf dieser Installation nicht verfügbar',
  moduleUnavailability: (id: string) => (h.unavailable.has(id) ? { label: 'Auf dieser Installation nicht verfügbar', code: 'no-service', reason: 'test' } : null),
}))

import { buildOperatorModules } from './operator-modules'
import { loadModuleOverview } from './service'

const tenant = { id: '11111111-1111-4111-8111-111111111111', slug: 'rat-a', db: {} } as unknown as TenantContext
const CATALOGUE = ['board', 'calendar', 'elections', 'files', 'handover', 'messaging', 'publishing', 'votes', 'vault']

beforeEach(() => {
  h.unavailable.clear()
  h.getCouncilDb.mockReset()
  const sql = (strings: TemplateStringsArray) => {
    const text = strings.join('?')
    if (text.includes('council_module_state')) return Promise.resolve(CATALOGUE.map((module_key) => ({ module_key, name: module_key, state: 'disabled', has_row: false, dpia_recorded: false })))
    if (text.includes('council_karenz_list')) return Promise.resolve([])
    throw new Error(`unexpected platform query: ${text}`)
  }
  h.getCouncilDb.mockReturnValue(sql)
  h.readConfig.mockReturnValue({ modules: {} })
})

describe('the council switch list follows the availability helper', () => {
  it('a module the helper flags is not listed, one it does not flag is (elections, which only the held-off list names, is listed here)', async () => {
    h.unavailable.add('votes')
    const o = await loadModuleOverview(tenant)
    const ids = o.modules.map((m) => m.moduleId)
    expect(ids).not.toContain('votes')
    expect(ids).toEqual(['calendar', 'elections'])
  })
  it('with nothing flagged every switchable module is listed', async () => {
    const o = await loadModuleOverview(tenant)
    expect(o.modules.map((m) => m.moduleId)).toEqual(['calendar', 'elections', 'votes'])
  })
})

describe('the operator-managed list follows the availability helper', () => {
  const allOn = { content: true, files: true, messages: true, newsletter: true, board: true }
  const ids = (list: { moduleId: string }[]) => list.map((m) => m.moduleId).sort()
  it('a module the helper flags is not listed, even when the customer has it on', () => {
    const before = ids(buildOperatorModules(new Map(), allOn))
    expect(before).toContain('files')
    h.unavailable.add('files')
    const after = ids(buildOperatorModules(new Map(), allOn))
    expect(after).not.toContain('files')
    expect(after).toEqual(before.filter((id) => id !== 'files'))
  })
})
