// @vitest-environment node
//
// Settings > Module names the modules that exist in the catalogue but cannot be switched on for this customer, each
// with its reason. The facts and the reason codes are the helper's (lib/modules/availability.ts, byte-identical with
// the control panel's): this list asks it and keeps no rule of its own. The helper is the REAL one here.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TenantContext } from '$lib/server/tenant/context'

const h = vi.hoisted(() => ({ getCouncilDb: vi.fn(), readConfig: vi.fn(), rows: [] as Array<Record<string, unknown>> }))
vi.mock('./council-db', async (orig) => ({ ...(await orig<typeof import('./council-db')>()), getCouncilDb: h.getCouncilDb }))
vi.mock('./store', () => ({ insertSwitch: vi.fn(), listSwitches: vi.fn().mockResolvedValue([]) }))
vi.mock('$lib/server/config', () => ({ readConfig: h.readConfig }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn() }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))

import { inLocale } from '$lib/i18n/in-locale.testkit'
import { moduleUnavailability } from '$lib/modules/availability'
import { loadModuleOverview } from './service'

const tenant = { id: '11111111-1111-4111-8111-111111111111', slug: 'rat-a', db: {} } as unknown as TenantContext
// The catalogue loader (packages/provisioning catalogue-rows.ts) writes the module key as the row name, so the fixture does
// too: a display name in the row would hide a heading that shows the raw id.
const row = (module_key: string, over: Record<string, unknown> = {}) => ({ module_key, name: module_key, state: 'disabled', has_row: false, dpia_recorded: false, ...over })

beforeEach(() => {
  h.getCouncilDb.mockReset()
  h.rows = [row('calendar'), row('votes'), row('elections'), row('vault'), row('finance'), row('handover'), row('files')]
  const sql = (strings: TemplateStringsArray) => {
    const text = strings.join('?')
    if (text.includes('council_module_state')) return Promise.resolve(h.rows)
    if (text.includes('council_karenz_list')) return Promise.resolve([])
    throw new Error(`unexpected platform query: ${text}`)
  }
  h.getCouncilDb.mockReturnValue(sql)
  h.readConfig.mockReturnValue({ modules: {} })
})

describe('the overview lists unavailable modules with their reason', () => {
  it('names every catalogue module the helper flags, with the helper reason code, and no other', async () => {
    const o = await loadModuleOverview(tenant)
    const list = o.unavailableModules ?? []
    expect(list.map((u) => u.moduleId).sort()).toEqual(['elections', 'finance', 'handover', 'vault'])
    for (const u of list) expect([u.moduleId, u.code]).toEqual([u.moduleId, moduleUnavailability(u.moduleId)!.code])
    // the council cannot switch these: none of them is in the switchable list
    expect(o.modules.map((m) => m.moduleId)).toEqual(['calendar', 'votes'])
  })

  it('shows a product name in the language of the request, never the raw catalogue id', async () => {
    const de = await inLocale('de', () => loadModuleOverview(tenant))
    expect((de.unavailableModules ?? []).map((u) => u.label)).toEqual(['Finanzen', 'Tresor', 'Übergabe', 'Wahlen'])
    const en = await inLocale('en', () => loadModuleOverview(tenant))
    expect((en.unavailableModules ?? []).map((u) => u.label)).toEqual(['Elections', 'Finance', 'Handover', 'Vault'])
    for (const u of [...(de.unavailableModules ?? []), ...(en.unavailableModules ?? [])]) expect(u.label).not.toBe(u.moduleId)
  })

  it('does not name a module that is hidden by design (no catalogue row for it) or that the install can run', async () => {
    h.rows = [row('calendar'), row('files')]
    const o = await loadModuleOverview(tenant)
    expect(o.unavailableModules ?? []).toEqual([])
  })

  it('does not name a module the customer already has switched on', async () => {
    h.rows = [row('finance', { state: 'enabled', has_row: true })]
    const o = await loadModuleOverview(tenant)
    expect(o.unavailableModules ?? []).toEqual([])
  })
})
