// @vitest-environment node
//
// The six outcome texts the app writes itself are STORED in German (rows already in the database carry
// them) and translated when they are READ, in the language of the request. A text that is not one of them
// (the host's own reason) is shown unchanged. The rows below carry the stored texts as literals on
// purpose: they are data, so a later wording change in the catalogue must not break the match.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TenantContext } from '$lib/server/tenant/context'

const h = vi.hoisted(() => ({
  getCouncilDb: vi.fn(),
  listSwitches: vi.fn(),
  readConfig: vi.fn(),
}))

vi.mock('./council-db', async (orig) => ({ ...(await orig<typeof import('./council-db')>()), getCouncilDb: h.getCouncilDb }))
vi.mock('./store', async (orig) => ({ ...(await orig<typeof import('./store')>()), listSwitches: h.listSwitches }))
vi.mock('$lib/server/config', async (orig) => ({ ...(await orig<typeof import('$lib/server/config')>()), readConfig: h.readConfig }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))

import { inLocale } from '$lib/i18n/in-locale.testkit'
import * as reconciler from './reconciler'
import { loadModuleOverview } from './service'

const tenant = { id: '11111111-1111-4111-8111-111111111111', slug: 'rat-a', db: {} } as unknown as TenantContext

const UNCHANGED = 'Die Einstellungen der App wurden nicht geändert.'
const FAILURE = {
  failed: `Die Anfrage ist fehlgeschlagen. ${UNCHANGED}`,
  refused: `Die Anfrage wurde abgelehnt. ${UNCHANGED}`,
  expired: `Die Anfrage wurde nicht rechtzeitig ausgeführt und ist abgelaufen. ${UNCHANGED}`,
  dead: `Die Anfrage wurde beim Ausführen abgebrochen und nicht abgeschlossen. ${UNCHANGED}`,
}
const NOT_SWITCHABLE_BODY = 'Dieses Modul kann von der Gremiumsverwaltung nicht geschaltet werden. Es wurde nichts geändert.'
const HELD_OFF_BODY = 'Dieses Modul ist für diese Installation nicht freigegeben. Es wurde nichts geändert.'

/** [name, row state, the stored text, the German sentence the reader sees] */
const STORED = [
  ['failed', 'failed', FAILURE.failed, FAILURE.failed],
  ['refused', 'refused', FAILURE.refused, FAILURE.refused],
  ['expired', 'expired', FAILURE.expired, FAILURE.expired],
  ['dead', 'dead', FAILURE.dead, FAILURE.dead],
  ['not switchable', 'refused', `not switchable: ${NOT_SWITCHABLE_BODY}`, NOT_SWITCHABLE_BODY],
  ['held off', 'refused', `held off: ${HELD_OFF_BODY}`, HELD_OFF_BODY],
] as const

const GERMAN = /[äöüÄÖÜß]|\b(Die|Dieses|Anfrage|Modul|wurde|wurden|nicht|Es)\b/

/** The overview's lastFailure of a module whose newest switch row stores `outcome`, read in `locale`. */
function read(locale: 'de' | 'en', state: string, outcome: string): Promise<string | null> {
  h.listSwitches.mockResolvedValue([
    { requestId: 'r1', moduleId: 'calendar', action: 'enable', actorUserId: 'u1', submittedAt: new Date('2026-10-31T08:00:00Z'), state, outcome, configError: null },
  ])
  return inLocale(locale, async () => {
    const overview = await loadModuleOverview(tenant, { listKarenz: async () => [] })
    return overview.modules.find((m) => m.moduleId === 'calendar')!.lastFailure
  })
}

beforeEach(() => {
  h.listSwitches.mockReset()
  h.readConfig.mockReset().mockReturnValue({ modules: { calendar: true } })
  h.getCouncilDb.mockReset().mockReturnValue(() => Promise.resolve([]))
})

describe('the stored outcome texts', () => {
  it('are exported by the reconciler with the values the database already holds', () => {
    const exported = reconciler as unknown as Record<string, unknown>
    expect(exported.FAILURE_TEXT).toEqual(FAILURE)
    expect(exported.NOT_SWITCHABLE_TEXT).toBe(`not switchable: ${NOT_SWITCHABLE_BODY}`)
    expect(exported.HELD_OFF_TEXT).toBe(`held off: ${HELD_OFF_BODY}`)
  })

  it.each(STORED)('%s: German request reads the German sentence', async (_name, state, stored, german) => {
    expect(await read('de', state, stored)).toContain(german)
  })

  it.each(STORED)('%s: English request reads English', async (_name, state, stored) => {
    const shown = await read('en', state, stored)
    expect(shown).toBeTruthy()
    expect(shown).not.toBe(stored)
    expect(shown).not.toMatch(GERMAN)
  })

  it('each of the six has its own English text', async () => {
    const shown: (string | null)[] = []
    for (const [, state, stored] of STORED) shown.push(await read('en', state, stored))
    expect(new Set(shown).size).toBe(STORED.length)
  })

  it.each(['de', 'en'] as const)('%s: a text that is not one of them is shown unchanged', async (locale) => {
    for (const free of ['DPIA gate refused: NO_DPIA_DECISION', `${FAILURE.failed} (exit 3)`]) {
      expect(await read(locale, 'failed', free)).toBe(free)
    }
  })
})
