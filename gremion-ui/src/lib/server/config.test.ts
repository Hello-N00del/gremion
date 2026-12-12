import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import type { ModuleManifest } from '$lib/modules/types'
import { OPERATOR_CEILING_DAYS } from '$lib/retention-tiers'
import type { GremionConfig } from './config'

// Mock the $env/dynamic/private module
vi.mock('$env/dynamic/private', () => ({
  env: { CONFIG_PATH: '/tmp/test-config.json' },
}))

// P2.1a: readConfig()/writeConfig() default their tenant arg to requireTenant()
// (fail-closed). These legacy single-tenant suites call them zero-arg, so stub
// the resolver to the `default` tenant mapped at this file's CONFIG_PATH.
vi.mock('$lib/server/tenant/context', () => ({ requireTenant: () => ({ id: 'default', configPath: '/tmp/test-config.json' }) }))

// Mock the fs module. vitest 4 no longer reliably automocks Node built-ins
// (bare `vi.mock('fs')` leaves the real functions in place — see vitest v4
// migration notes on module mocking), so declare the factory explicitly with
// only the named exports config.ts actually imports. `default` must mirror
// the named exports too — Vite's CJS interop for the SSR-external `fs`
// module resolves the namespace via the mock's `default`, same pattern as
// tenant/secrets.test.ts's node:fs mock.
vi.mock('fs', () => {
  const existsSync = vi.fn()
  const readFileSync = vi.fn()
  const writeFileSync = vi.fn()
  const renameSync = vi.fn()
  return { existsSync, readFileSync, writeFileSync, renameSync, default: { existsSync, readFileSync, writeFileSync, renameSync } }
})

const mockFs = vi.mocked(fs)

describe('ConfigStore', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('readConfig', () => {
    it('returns default config when file does not exist', async () => {
      mockFs.existsSync.mockReturnValue(false)

      const { readConfig } = await import('./config')
      const config = readConfig()

      expect(config.setup_complete).toBe(false)
      // The default modules map is the toggleable manifests the build composes (TASK-205; R33 F5 added files,
      // messages and newsletter: the enabled module halves are overlaid before the barrels are generated); pinned by
      // the WP3 default golden below.
      expect(config.modules).toEqual({ elections: false, votes: true, content: true, newsletter: true, calendar: true, files: true, messages: true, board: true, handover: false })
      expect(config.backups.retention_days).toBe(30)
    })

    it('merges stored config with defaults', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(
        JSON.stringify({ setup_complete: true, org: { name: 'Test Rat', domain: 'example.com', logo_path: null } }),
      )

      const { readConfig } = await import('./config')
      const config = readConfig()

      expect(config.setup_complete).toBe(true)
      expect(config.org.name).toBe('Test Rat')
      // defaults still present
      expect(config.smtp.port).toBe(587)
    })
  })

  describe('writeConfig', () => {
    beforeEach(() => {
      mockFs.existsSync.mockReturnValue(false) // start from defaults
      mockFs.writeFileSync.mockImplementation(() => undefined)
    })

    it('module toggles are honoured (kernel has no force-pinned required modules)', async () => {
      const { writeConfig } = await import('./config')
      // The governance-only kernel ships no REQUIRED_MODULES, so writeConfig's
      // force-pin loop is a no-op: a feature module id (here synthetic) persists
      // exactly as written rather than being re-pinned to true.
      const result = writeConfig({
        modules: { demo_widget: true, demo_other: false },
      })

      expect(result.modules.demo_widget).toBe(true)
      expect(result.modules.demo_other).toBe(false)
    })

    it('clamps retention_days below 7 to 7', async () => {
      const { writeConfig } = await import('./config')
      const result = writeConfig({ backups: { retention_days: 3, last_backup_at: null, encryption_key_path: '/key' } })

      expect(result.backups.retention_days).toBe(7)
    })

    it('setup_complete never transitions true → false', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(JSON.stringify({ setup_complete: true }))

      const { writeConfig } = await import('./config')
      const result = writeConfig({ setup_complete: false })

      expect(result.setup_complete).toBe(true)
    })

    it('brand.term_months survives a write that only touches the organisation name (the brand block is merged, not replaced)', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(JSON.stringify({ brand: { product: 'Musterrat', org_short: 'MS', term_months: { winter: 10, summer: 4 } } }))

      const { writeConfig } = await import('./config')
      const result = writeConfig({ org: { name: 'Neuer Name', domain: 'x.de', logo_path: null } })

      expect(result.brand.term_months).toEqual({ winter: 10, summer: 4 })
      const written = JSON.parse(String(mockFs.writeFileSync.mock.calls.at(-1)![1] as string)) as { brand: { term_months?: unknown; org_short: string } }
      expect(written.brand.term_months).toEqual({ winter: 10, summer: 4 })
      expect(written.brand.org_short).toBe('MS')
    })

    it('a brand.term_months update replaces the months and keeps the rest of the brand', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(JSON.stringify({ brand: { product: 'Musterrat', org_short: 'MS' } }))

      const { writeConfig } = await import('./config')
      const result = writeConfig({ brand: { term_months: { winter: 9, summer: 3 } } })

      expect(result.brand.term_months).toEqual({ winter: 9, summer: 3 })
      expect(result.brand.org_short).toBe('MS')
      // the write chokepoint refuses equal months
      expect(() => writeConfig({ brand: { term_months: { winter: 4, summer: 4 } } })).toThrow(/term_months/)
    })

    it('writeConfig returns a new object (immutability)', async () => {
      const { readConfig, writeConfig } = await import('./config')
      const before = readConfig()
      const after = writeConfig({ org: { name: 'Changed', domain: 'x.de', logo_path: null } })

      expect(after).not.toBe(before)
      expect(after.org.name).toBe('Changed')
    })

    it('persists config to disk via atomic tmp-rename', async () => {
      mockFs.renameSync.mockImplementation(() => undefined)

      const { writeConfig } = await import('./config')
      writeConfig({ org: { name: 'Persist Me', domain: 'test.de', logo_path: null } })

      // G-016: write lands on a sibling .tmp first, then renameSync swaps it
      // into place atomically. Readers never see a half-written file.
      expect(mockFs.writeFileSync).toHaveBeenCalledWith(
        '/tmp/test-config.json.tmp',
        expect.stringContaining('Persist Me'),
      )
      expect(mockFs.renameSync).toHaveBeenCalledWith(
        '/tmp/test-config.json.tmp',
        '/tmp/test-config.json',
      )
    })
  })

  describe('portal_sections', () => {
    it('readConfig returns portal_sections defaults when absent in stored config', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(
        JSON.stringify({ org: { name: 'Test', domain: 'x.de', logo_path: null } }),
      )

      const { readConfig } = await import('./config')
      const config = readConfig()

      expect(config.org.portal_sections).toBeDefined()
      expect(config.org.portal_sections.news).toBe(true)
      expect(config.org.portal_sections.budget).toBe(false)
    })

    it('writeConfig partial portal_sections update preserves other section keys', async () => {
      mockFs.existsSync.mockReturnValue(false) // start from defaults
      mockFs.writeFileSync.mockImplementation(() => undefined)

      const { writeConfig } = await import('./config')
      const result = writeConfig({
        org: { portal_sections: { news: false } },
      })

      // changed
      expect(result.org.portal_sections.news).toBe(false)
      // siblings preserved from defaults
      expect(result.org.portal_sections.board).toBe(true)
      expect(result.org.portal_sections.committees).toBe(true)
      expect(result.org.portal_sections.antrag).toBe(true)
      // and other org fields preserved
      expect(result.org.name).toBe('')
    })

    it('writeConfig org partial update preserves portal_sections', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(
        JSON.stringify({
          org: {
            name: 'Existing',
            domain: 'a.de',
            logo_path: null,
            portal_sections: { news: false, board: false, committees: true, votes: true, meetings: true, budget: false, antrag: true },
          },
        }),
      )
      mockFs.writeFileSync.mockImplementation(() => undefined)

      const { writeConfig } = await import('./config')
      const result = writeConfig({ org: { name: 'New', domain: 'b.de', logo_path: null } })

      expect(result.org.name).toBe('New')
      expect(result.org.portal_sections.news).toBe(false)
      expect(result.org.portal_sections.votes).toBe(true)
    })
  })

  describe('G-067: gremionConfigSchema validation in readConfig', () => {
    beforeEach(() => {
      vi.resetModules()
      vi.clearAllMocks()
    })

    it('falls back to defaults when stored value has wrong type', async () => {
      mockFs.existsSync.mockReturnValue(true)
      // setup_complete declared as boolean — string "yes" must be rejected
      mockFs.readFileSync.mockReturnValue(
        JSON.stringify({ setup_complete: 'yes', org: { name: 'X', domain: 'x.de', logo_path: null } }),
      )
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const { readConfig } = await import('./config')
      const config = readConfig()

      // Defaults restored (schema reject → empty stored → DEFAULT_CONFIG)
      expect(config.setup_complete).toBe(false)
      expect(config.org.name).toBe('')
      // Warning surfaces in container logs / journalctl
      expect(warnSpy).toHaveBeenCalled()
      const messages = warnSpy.mock.calls.map((c) => c.join(' '))
      expect(messages.some((m) => m.includes('schema validation'))).toBe(true)

      warnSpy.mockRestore()
    })

    it('accepts a well-typed partial config', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(
        JSON.stringify({ setup_complete: true, org: { name: 'Valid', domain: 'v.de', logo_path: null } }),
      )

      const { readConfig } = await import('./config')
      const config = readConfig()

      expect(config.setup_complete).toBe(true)
      expect(config.org.name).toBe('Valid')
    })
  })

  describe('G-074 + G-098: configUpdateSchema strict validation in writeConfig', () => {
    beforeEach(() => {
      vi.resetModules()
      vi.clearAllMocks()
      mockFs.existsSync.mockReturnValue(false)
      mockFs.writeFileSync.mockImplementation(() => undefined)
      mockFs.renameSync.mockImplementation(() => undefined)
    })

    it('rejects an unknown top-level key', async () => {
      const { writeConfig } = await import('./config')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => writeConfig({ orgg: { name: 'typo' } } as any)).toThrow(/invalid update/i)
    })

    it('rejects a typed value of wrong shape', async () => {
      const { writeConfig } = await import('./config')
      // setup_complete must be boolean — string is rejected
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => writeConfig({ setup_complete: 'yes' } as any)).toThrow(/invalid update/i)
    })

    it('accepts every shape the setup wizard posts', async () => {
      const { writeConfig } = await import('./config')
      // Step1
      expect(() => writeConfig({ wizard_steps: { health_check: 'complete' } })).not.toThrow()
      // Step2
      expect(() =>
        writeConfig({
          org: { name: 'Test', domain: 'test.de', logo_path: null },
          wizard_steps: { org_info: 'complete' },
        }),
      ).not.toThrow()
      // Step3
      expect(() =>
        writeConfig({
          admin_accounts: { it_admin_created: true, council_admin_created: true },
          wizard_steps: { admin_accounts: 'complete' },
        }),
      ).not.toThrow()
      // Step4
      expect(() =>
        writeConfig({
          smtp: {
            configured: true,
            host: 'smtp.example.de',
            port: 587,
            from_address: 'noreply@example.de',
            from_name: 'Musterrat',
          },
          wizard_steps: { smtp: 'complete' },
        }),
      ).not.toThrow()
      // Step5
      expect(() => writeConfig({ setup_complete: true })).not.toThrow()
    })
  })

  // TASK-042 TDD 8: the single/multi deployment toggle (the D-WIZARD gate) is
  // gone with the default tenant. Old configs that still carry the key read fine
  // (the key is dropped); a write that sends it is refused by the strict schema.
  describe('TASK-042: no deployment toggle in the config', () => {
    beforeEach(() => {
      vi.resetModules()
      vi.clearAllMocks()
      mockFs.writeFileSync.mockImplementation(() => undefined)
      mockFs.renameSync.mockImplementation(() => undefined)
    })

    it('readConfig() carries no deployment key, from defaults', async () => {
      mockFs.existsSync.mockReturnValue(false)
      const { readConfig } = await import('./config')
      expect(Object.keys(readConfig())).not.toContain('deployment')
    })

    it('a stored config that still carries the key reads fine and drops it', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(
        JSON.stringify({ org: { name: 'Legacy', domain: 'x.de', logo_path: null }, deployment: { mode: 'multi' } }),
      )
      const { readConfig } = await import('./config')
      const config = readConfig()
      expect(Object.keys(config)).not.toContain('deployment')
      expect(config.org.name).toBe('Legacy')
    })

    it('the strict update schema rejects {deployment:{mode:"multi"}}', async () => {
      const { configUpdateSchema } = await import('./config')
      expect(configUpdateSchema.safeParse({ deployment: { mode: 'multi' } }).success).toBe(false)
    })

    it('writeConfig refuses the key', async () => {
      mockFs.existsSync.mockReturnValue(false)
      const { writeConfig } = await import('./config')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => writeConfig({ deployment: { mode: 'multi' } } as any)).toThrow(/invalid update/i)
    })
  })

  describe('retention defaults and hard caps', () => {
    beforeEach(() => {
      vi.resetModules()
      vi.clearAllMocks()
      mockFs.existsSync.mockReturnValue(false)
      mockFs.writeFileSync.mockImplementation(() => undefined)
    })

    // R29-RETENTION-30-K [D R29-I6]: every log class is kept at most 30 days.
    // A daily purge adds up to 24 h, so the caps are 29 d for the tiers a
    // purge would enforce (cap + 24 h = 30 d). security_nopii_logs_days keeps cap 30
    // (an operator-set 30 must stay valid [R31-I4a]).
    it('returns the R29-I6 defaults when no retention config stored', async () => {
      const { readConfig } = await import('./config')
      const config = readConfig()
      expect(config.retention.access_logs_days).toBe(14)
      expect(config.retention.app_logs_days).toBe(28)
      expect(config.retention.security_logs_days).toBe(27)
      expect(config.retention.security_nopii_logs_days).toBe(27)
    })

    it('clamps access_logs_days to hard cap of 29', async () => {
      const { writeConfig } = await import('./config')
      const result = writeConfig({ retention: { access_logs_days: 999 } })
      expect(result.retention.access_logs_days).toBe(29)
    })

    it('clamps app_logs_days to hard cap of 29', async () => {
      const { writeConfig } = await import('./config')
      const result = writeConfig({ retention: { app_logs_days: 90 } })
      expect(result.retention.app_logs_days).toBe(29)
    })

    it('clamps security_logs_days to hard cap of 29', async () => {
      const { writeConfig } = await import('./config')
      const result = writeConfig({ retention: { security_logs_days: 365 } })
      expect(result.retention.security_logs_days).toBe(29)
    })

    it('clamps security_nopii_logs_days to hard cap of 30 (30 itself stays valid)', async () => {
      const { writeConfig } = await import('./config')
      expect(writeConfig({ retention: { security_nopii_logs_days: 1000 } }).retention.security_nopii_logs_days).toBe(30)
      expect(writeConfig({ retention: { security_nopii_logs_days: 30 } }).retention.security_nopii_logs_days).toBe(30)
    })

    // A config persisted before R29-I6 carries 90 / 180 / 365. Those must not
    // survive a READ: the Settings tab and the config API read the stored block and
    // would otherwise show 90 days. (writeConfig clamping alone never touches a stored file.)
    it('clamps stored values above the caps on READ (a stored 90 cannot survive)', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(
        JSON.stringify({
          retention: { access_logs_days: 30, app_logs_days: 90, security_logs_days: 90, security_nopii_logs_days: 365 },
        }),
      )
      const { readConfig } = await import('./config')
      const r = readConfig().retention
      expect(r.access_logs_days).toBe(29)
      expect(r.app_logs_days).toBe(29)
      expect(r.security_logs_days).toBe(29)
      expect(r.security_nopii_logs_days).toBe(30)
    })

    it('leaves stored values within the caps untouched on read', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(
        JSON.stringify({ retention: { security_logs_days: 21, app_logs_days: 7 } }),
      )
      const { readConfig } = await import('./config')
      const r = readConfig().retention
      expect(r.security_logs_days).toBe(21)
      expect(r.app_logs_days).toBe(7)
    })

    // The Settings tab and the config API read security_logs_days straight from readConfig(). With the
    // REAL readConfig (no mock) a config that lacks the key, or the whole block,
    // reads back the registry default, so no reader sees undefined.
    it('a config without security_logs_days reads back 27 (the registry default)', async () => {
      const { readConfig } = await import('./config')
      for (const stored of [{}, { retention: {} }, { retention: { app_logs_days: 7 } }]) {
        mockFs.existsSync.mockReturnValue(true)
        mockFs.readFileSync.mockReturnValue(JSON.stringify(stored))
        expect(readConfig().retention.security_logs_days).toBe(27)
      }
    })

    it('parseConfig clamps too (same merge path as readConfig)', async () => {
      const { parseConfig } = await import('./config')
      expect(parseConfig({ retention: { security_logs_days: 180 } }).retention.security_logs_days).toBe(29)
    })

    // The read-time clamp shortens a stored value silently otherwise. Nothing purges by it (TASK-033-a:
    // no timer reads these fields and audit_log is a governance record), so the warning must NOT
    // claim a deletion that does not happen.
    describe('clamp warning (once per process and field)', () => {
      const retentionWarnings = (spy: { mock: { calls: unknown[][] } }) =>
        spy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('[config] retention.'))

      it('warns with field, stored value and clamped value when security_logs_days is shortened, and claims no purge', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        mockFs.existsSync.mockReturnValue(true)
        mockFs.readFileSync.mockReturnValue(JSON.stringify({ retention: { security_logs_days: 90 } }))
        const { readConfig } = await import('./config')
        readConfig()
        const msgs = retentionWarnings(warnSpy)
        expect(msgs).toHaveLength(1)
        expect(msgs[0]).toContain('security_logs_days')
        expect(msgs[0]).toContain('stored value 90')
        expect(msgs[0]).toContain('clamped to 29')
        expect(msgs[0]).not.toMatch(/purge|deletes|audit_log/i)
        expect(msgs[0]).toContain(`operator ceiling ${OPERATOR_CEILING_DAYS} days`)
      })

      it('warns only once per field, however often the config is read', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        mockFs.existsSync.mockReturnValue(true)
        mockFs.readFileSync.mockReturnValue(JSON.stringify({ retention: { security_logs_days: 90, app_logs_days: 90 } }))
        const { readConfig } = await import('./config')
        readConfig()
        readConfig()
        readConfig()
        const msgs = retentionWarnings(warnSpy)
        expect(msgs).toHaveLength(2)
        expect(msgs.filter((m) => m.includes('security_logs_days'))).toHaveLength(1)
        expect(msgs.filter((m) => m.includes('app_logs_days'))).toHaveLength(1)
      })

      it('does not warn for in-cap stored values, absent keys or the defaults', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        mockFs.existsSync.mockReturnValue(true)
        mockFs.readFileSync.mockReturnValue(JSON.stringify({ retention: { security_logs_days: 29, app_logs_days: 7 } }))
        const { readConfig } = await import('./config')
        readConfig()
        expect(retentionWarnings(warnSpy)).toHaveLength(0)
      })

      // A type-invalid stored value never reaches the clamp: the schema rejects it.
      // parseConfig throws; readConfig falls back to defaults WITH a warning that
      // names the field. The behaviour parseConfig already has is kept (fail loudly).
      it('a string stored retention value fails loudly: parseConfig throws, readConfig warns naming the field', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { parseConfig, readConfig } = await import('./config')
        expect(() => parseConfig({ retention: { security_logs_days: '90' } })).toThrow(/security_logs_days/)
        mockFs.existsSync.mockReturnValue(true)
        mockFs.readFileSync.mockReturnValue(JSON.stringify({ retention: { security_logs_days: '90' } }))
        readConfig()
        const all = warnSpy.mock.calls.map((c) => c.map(String).join(' '))
        expect(all.some((m) => m.includes('failed schema validation') && m.includes('retention.security_logs_days'))).toBe(true)
      })
    })
  })
})

// ── audit #428 ──────────────────────────────────────────────────────────
//
// mergeStoredBrand (config.ts, ~line 441) back-fills brand defaults and
// migrates the DEPRECATED freeform `brand.accent` onto the curated
// `brand.palette` field on read (gremion#22). legacyAccentToPalette itself is
// exhaustively covered in instance-theme.test.ts; mergeStoredBrand's own
// precedence/back-fill logic (palette-wins-over-accent, the accent key being
// stripped from the returned config, logo_url normalization) had zero direct
// coverage. Driven via `parseConfig()`, the same composition readConfig() uses.
describe('audit #428: mergeStoredBrand — legacy accent → palette precedence/migration', () => {
  it('a stored palette wins over a stored legacy accent', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ brand: { palette: 'club', accent: 'stadt' } })
    expect(cfg.brand.palette).toBe('club')
  })

  it('a legacy accent naming a curated palette id migrates onto palette when palette is absent', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ brand: { accent: 'stadt' } })
    expect(cfg.brand.palette).toBe('stadt')
  })

  it('a legacy accent given as a bare hue migrates onto the palette that owns that hue', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ brand: { accent: '300' } })
    expect(cfg.brand.palette).toBe('stadt')
  })

  it('an unmapped legacy accent drops to null (no curated representation) and warns', async () => {
    const { parseConfig } = await import('./config')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cfg = parseConfig({ brand: { accent: '#7c3aed' } })
    expect(cfg.brand.palette).toBeNull()
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('neither palette nor accent stored leaves palette null (default rendering)', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({})
    expect(cfg.brand.palette).toBeNull()
  })

  it('the deprecated accent key is stripped from the returned brand config', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ brand: { accent: 'stadt' } })
    expect('accent' in cfg.brand).toBe(false)
  })

  it('logo_url defaults to null when absent', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ brand: { palette: 'stadt' } })
    expect(cfg.brand.logo_url).toBeNull()
  })

  it('logo_url is preserved when present', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ brand: { logo_url: 'https://example.org/logo.png' } })
    expect(cfg.brand.logo_url).toBe('https://example.org/logo.png')
  })

  it('other brand fields deep-merge onto DEFAULT_CONFIG.brand siblings', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ brand: { product: 'Musterstadt' } })
    expect(cfg.brand.product).toBe('Musterstadt')
    // sibling default preserved, not shallow-replaced away
    expect(cfg.brand.logo_letter).toBe('P')
  })
})

// ── WP3-modules-dynamic ───────────────────────────────────────────────────
//
// config.modules must be a DYNAMIC open record (Record<string, boolean>) so a
// net-new toggleable module needs ZERO edits to config.ts. These suites exercise
// that contract WITHOUT editing config.ts:
//
//  (a) gremionConfigSchema / modulesSchema accept a net-new toggleable id
//      ({ modules: { demo_widget: true } } and { demo_widget: false }).
//  (b) the derived defaultModulesConfig() (exported from config.ts) returns
//      true for every MODULE_MANIFESTS toggleable id AND deep-equals exactly
//      {elections,votes,newsletter,calendar,files,messages,board}:true TODAY (the
//      byte-identical default pin — proves no behaviour drift).
//  (c) route-gating: a config whose modules['demo_widget'] === false makes
//      disabledModuleForPath('/api/demo-widget/...', cfg) return the verdict for 'demo_widget'
//      (the mock prefix injected via the moduleRoutePrefixes seam).
//
// A MOCK net-new toggleable manifest, NOT registered in the real manifests
// barrel — it only proves the dynamic seam without touching the live module set.
const demoWidgetManifest: ModuleManifest = {
  id: 'demo_widget',
  toggleable: true,
  pages: [],
  routePrefixes: ['/api/demo-widget'],
}

describe('WP3 config.modules dynamic open record — (a) schema accepts a net-new toggleable id', () => {
  it('gremionConfigSchema accepts { modules: { demo_widget: true } }', async () => {
    const { gremionConfigSchema } = await import('./config')
    const r = gremionConfigSchema.safeParse({ modules: { [demoWidgetManifest.id]: true } })
    expect(r.success).toBe(true)
  })

  it('gremionConfigSchema accepts { modules: { demo_widget: false } }', async () => {
    const { gremionConfigSchema } = await import('./config')
    const r = gremionConfigSchema.safeParse({ modules: { [demoWidgetManifest.id]: false } })
    expect(r.success).toBe(true)
  })
})

describe('WP3 config.modules dynamic open record — (b) defaultModulesConfig()', () => {
  it('returns true for every toggleable manifest id, false for one that declares defaultEnabled: false', async () => {
    const { defaultModulesConfig } = await import('./config')
    const { MODULE_MANIFESTS } = await import('$lib/modules/registry')
    const defaults = defaultModulesConfig()
    for (const m of MODULE_MANIFESTS.filter((x) => x.toggleable)) {
      expect(defaults[m.id]).toBe(m.defaultEnabled !== false)
    }
  })

  it('deep-equals exactly the byte-identical default pin TODAY', async () => {
    const { defaultModulesConfig } = await import('./config')
    // Byte-identical pin — if this changes, a module was added/removed/renamed
    // and the change is intentional; update this literal in the SAME commit.
    // No always-on (REQUIRED_MODULES) ids; the kept manifests (core, governance) are non-toggleable,
    // so the pin is exactly the toggleable manifests of the overlaid enabled modules (TASK-205a:
    // elections, votes, calendar and board; R33 F5 (b2b9cb70, operator ruling Q3 2026-10-21) made messages, files and
    // newsletter deselectable, so they are in the pin too; handover starts off: defaultEnabled false).
    expect(defaultModulesConfig()).toEqual({ elections: false, votes: true, content: true, newsletter: true, calendar: true, files: true, messages: true, board: true, handover: false })
  })
})

// Pilot surface (operator ruling 2026-11-09): elections are off and invisible, the board (/tasks) is on.
// ModuleManifest.defaultEnabled lets a toggleable manifest start OFF; the held-off set is pinned false on
// read and on write, mirror of the required-modules pin, so no stored value and no settings write widens it.
describe('pilot held-off modules: elections off, board on, and a write cannot widen it', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mockFs.writeFileSync.mockImplementation(() => undefined)
  })

  it('a fresh tenant reads elections false and board true', async () => {
    mockFs.existsSync.mockReturnValue(false)
    const { readConfig } = await import('./config')
    const cfg = readConfig()
    expect(cfg.modules.elections).toBe(false)
    expect(cfg.modules.board).toBe(true)
  })

  it('a create-time config with modules {} (what the create handler writes) reads the same', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue(JSON.stringify({ modules: {} }))
    const { readConfig } = await import('./config')
    const cfg = readConfig()
    expect(cfg.modules.elections).toBe(false)
    expect(cfg.modules.board).toBe(true)
  })

  it('a stored elections: true is read as false (the pin is on the read path)', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue(JSON.stringify({ modules: { elections: true, board: true } }))
    const { readConfig, parseConfig } = await import('./config')
    expect(readConfig().modules.elections).toBe(false)
    expect(parseConfig({ modules: { elections: true } }).modules.elections).toBe(false)
  })

  it('writeConfig cannot turn elections on, neither in its result nor in the file it writes', async () => {
    mockFs.existsSync.mockReturnValue(false)
    const { writeConfig } = await import('./config')
    const result = writeConfig({ modules: { elections: true, votes: true } })
    expect(result.modules.elections).toBe(false)
    expect(result.modules.votes).toBe(true)
    const data = mockFs.writeFileSync.mock.calls.at(-1)![1]
    expect(typeof data).toBe('string')
    const written = JSON.parse(data as string) as { modules: Record<string, boolean> }
    expect(written.modules.elections).toBe(false)
  })

  it('the pin holds elections only: any other module toggle is still honoured', async () => {
    mockFs.existsSync.mockReturnValue(false)
    const { writeConfig } = await import('./config')
    const result = writeConfig({ modules: { board: false, content: false } })
    expect(result.modules.board).toBe(false)
    expect(result.modules.content).toBe(false)
  })

  // A customer on a secondary host (SECONDARY_TENANT_HOSTS) is core-only. The create handler stores the ids it
  // must keep off as `pinned_off_modules` in the tenant config; the app pins them false like the held-off set,
  // on read and on write, and no settings request can lift or rewrite the list (it is not in the update schema).
  describe('pinned_off_modules (a core-only customer): the tenant cannot switch the modules back on', () => {
    const PINNED = ['elections', 'files', 'messages', 'newsletter', 'vault', 'votes']
    const stored = () => JSON.stringify({ pinned_off_modules: PINNED, modules: Object.fromEntries(PINNED.map((id) => [id, false])) })

    it('a stored `true` for a pinned id is read as false, the unpinned modules stay as they are', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(JSON.stringify({ pinned_off_modules: PINNED, modules: { files: true, messages: true, newsletter: true, vault: true, votes: true, board: true } }))
      const { readConfig } = await import('./config')
      const cfg = readConfig()
      for (const id of PINNED) expect(cfg.modules[id]).toBe(false)
      expect(cfg.modules.board).toBe(true)
      expect(cfg.modules.calendar).toBe(true)
      expect(cfg.modules.content).toBe(true)
    })

    it('a config without the list pins nothing beyond the held-off set (the primary customer reads as today)', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(JSON.stringify({ modules: { files: true, messages: true, votes: true } }))
      const { readConfig } = await import('./config')
      const cfg = readConfig()
      expect(cfg.modules.files).toBe(true)
      expect(cfg.modules.messages).toBe(true)
      expect(cfg.modules.votes).toBe(true)
    })

    it('the settings PATCH shape (modules: files/messages/newsletter/vault true) leaves them off in the result and in the file', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(stored())
      const { writeConfig } = await import('./config')
      const result = writeConfig({ modules: { files: true, messages: true, newsletter: true, vault: true, votes: true, board: false } })
      for (const id of PINNED) expect(result.modules[id]).toBe(false)
      expect(result.modules.board).toBe(false)
      const written = JSON.parse(mockFs.writeFileSync.mock.calls.at(-1)![1] as string) as { modules: Record<string, boolean>; pinned_off_modules: string[] }
      for (const id of PINNED) expect(written.modules[id]).toBe(false)
      expect(written.pinned_off_modules).toEqual(PINNED)
    })

    it('the reset shape (every default module on) cannot switch a pinned module on either', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(stored())
      const { writeConfig, parseConfig } = await import('./config')
      const result = writeConfig({ modules: parseConfig({}).modules })
      for (const id of PINNED) expect(result.modules[id]).toBe(false)
      expect(result.modules.board).toBe(true)
    })

    it('the list itself cannot be written, emptied or shortened through a config update', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(stored())
      const { writeConfig, configUpdateSchema } = await import('./config')
      expect(configUpdateSchema.safeParse({ pinned_off_modules: [] }).success).toBe(false)
      expect(() => writeConfig({ pinned_off_modules: [] } as never)).toThrow(/invalid update/)
      expect(mockFs.writeFileSync).not.toHaveBeenCalled()
    })

    it('an unrelated write keeps the list in the file', async () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(stored())
      const { writeConfig } = await import('./config')
      writeConfig({ backups: { retention_days: 14 } })
      const written = JSON.parse(mockFs.writeFileSync.mock.calls.at(-1)![1] as string) as { pinned_off_modules: string[] }
      expect(written.pinned_off_modules).toEqual(PINNED)
    })

    describe('releaseModulePin: the one way a single pin is freed (the module reconciler, on a platform enable)', () => {
      const tenant = { id: 'default', configPath: '/tmp/test-config.json' }
      const written = () => JSON.parse(mockFs.writeFileSync.mock.calls.at(-1)![1] as string) as { pinned_off_modules?: string[]; modules: Record<string, boolean> }

      it('removes that id from the list and leaves the other pins and every switch as they are', async () => {
        mockFs.existsSync.mockReturnValue(true)
        mockFs.readFileSync.mockReturnValue(stored())
        const { releaseModulePin } = await import('./config')
        expect(releaseModulePin('files', tenant)).toBe(true)
        expect(written().pinned_off_modules).toEqual(PINNED.filter((id) => id !== 'files'))
        expect(mockFs.renameSync).toHaveBeenCalledTimes(1)
      })

      it('drops the list when its last id is freed, so the file pins nothing', async () => {
        mockFs.existsSync.mockReturnValue(true)
        mockFs.readFileSync.mockReturnValue(JSON.stringify({ pinned_off_modules: ['handover'], modules: { handover: false } }))
        const { releaseModulePin, readConfig } = await import('./config')
        expect(releaseModulePin('handover', tenant)).toBe(true)
        expect('pinned_off_modules' in written()).toBe(false)
        mockFs.readFileSync.mockReturnValue(JSON.stringify(written()))
        expect(readConfig(tenant).pinned_off_modules).toBeUndefined()
      })

      it('an id that is not pinned, a config without a list, and a config that is missing or unreadable are not written', async () => {
        const { releaseModulePin } = await import('./config')
        mockFs.existsSync.mockReturnValue(true)
        mockFs.readFileSync.mockReturnValue(stored())
        expect(releaseModulePin('board', tenant)).toBe(false)
        mockFs.readFileSync.mockReturnValue(JSON.stringify({ modules: { files: true } }))
        expect(releaseModulePin('files', tenant)).toBe(false)
        mockFs.readFileSync.mockReturnValue('{ "modules": { "files": ')
        expect(releaseModulePin('files', tenant)).toBe(false)
        mockFs.existsSync.mockReturnValue(false)
        expect(releaseModulePin('files', tenant)).toBe(false)
        expect(mockFs.writeFileSync).not.toHaveBeenCalled()
      })
    })

    it('materializing the create-time config (parseConfig) keeps the list and the switches', async () => {
      const { parseConfig } = await import('./config')
      const cfg = parseConfig(JSON.parse(stored()))
      expect(cfg.pinned_off_modules).toEqual(PINNED)
      for (const id of PINNED) expect(cfg.modules[id]).toBe(false)
    })
  })

  it('defaultModulesConfig reads defaultEnabled from a manifest (a toggleable manifest defaults ON unless it says false)', async () => {
    vi.doMock('$lib/modules/registry', async (importOriginal) => {
      const actual = await importOriginal<typeof import('$lib/modules/registry')>()
      return {
        ...actual,
        MODULE_MANIFESTS: [
          { id: 'demo_on', toggleable: true, pages: [], routePrefixes: [] },
          { id: 'demo_off', toggleable: true, defaultEnabled: false, pages: [], routePrefixes: [] },
          { id: 'demo_fixed', toggleable: false, defaultEnabled: false, pages: [], routePrefixes: [] },
        ],
      }
    })
    const { defaultModulesConfig } = await import('./config')
    const defaults = defaultModulesConfig()
    vi.doUnmock('$lib/modules/registry')
    expect(defaults.demo_on).toBe(true)
    expect(defaults.demo_off).toBe(false)
    expect('demo_fixed' in defaults).toBe(false)
  })
})

describe('WP3 config.modules dynamic open record — (c) route-gating of a net-new toggleable id', () => {
  it("disabledModuleForPath returns 'demo_widget' for its prefix when disabled", async () => {
    // Inject the mock manifest's prefix via the existing moduleRoutePrefixes
    // seam — module-gate.ts iterates moduleRoutePrefixes() to map a path to its
    // owning module id. We do NOT register demo_widget in the real barrel.
    // importOriginal preserves MODULE_MANIFESTS (config.ts → registry now reads
    // it for defaultModulesConfig) and only overrides moduleRoutePrefixes.
    vi.resetModules()
    vi.doMock('$lib/modules/registry', async (importOriginal) => {
      const actual = await importOriginal<typeof import('$lib/modules/registry')>()
      return {
        ...actual,
        moduleRoutePrefixes: () => [
          { prefix: demoWidgetManifest.routePrefixes[0], moduleId: demoWidgetManifest.id },
        ],
      }
    })
    const { disabledModuleForPath } = await import('./module-gate')
    const cfg = {
      modules: {
        files: true,
        messages: true,
        calendar: true,
        users: true,
        finance: true,
        elections: true,
        demo_widget: false,
      },
    } as unknown as GremionConfig
    expect((await disabledModuleForPath('/api/demo-widget/things', cfg))).toEqual({ moduleId: 'demo_widget', reason: 'disabled' })
    vi.doUnmock('$lib/modules/registry')
  })
})

describe('#248: deep-merge all nested config blocks (no shallow-replace / NaN poisoning)', () => {
  it('parseConfig deep-merges a partial backups block, preserving sibling defaults', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ backups: { last_backup_at: '2026-01-01T00:00:00Z' } })
    expect(cfg.backups.last_backup_at).toBe('2026-01-01T00:00:00Z')
    // retention_days + encryption_key_path must survive from DEFAULT_CONFIG, not be dropped
    expect(cfg.backups.retention_days).toBe(30)
    expect(typeof cfg.backups.encryption_key_path).toBe('string')
    expect(cfg.backups.encryption_key_path.length).toBeGreaterThan(0)
  })

  it('parseConfig deep-merges a partial retention block, preserving GDPR-safe sibling defaults', async () => {
    const { parseConfig } = await import('./config')
    const cfg = parseConfig({ retention: { access_logs_days: 7 } })
    expect(cfg.retention.access_logs_days).toBe(7)
    expect(cfg.retention.app_logs_days).toBe(28)
    expect(cfg.retention.security_logs_days).toBe(27)
    expect(cfg.retention.security_nopii_logs_days).toBe(27)
  })

  it('writeConfig over a partial stored backups/retention never produces NaN/null clamps', async () => {
    mockFs.existsSync.mockReturnValue(true)
    // a config persisted before a schema extension: backups/retention present but partial
    mockFs.readFileSync.mockReturnValue(
      JSON.stringify({ backups: { last_backup_at: '2026-01-01T00:00:00Z' }, retention: { access_logs_days: 7 } }),
    )
    let written = ''
    mockFs.writeFileSync.mockImplementation((_p, data) => {
      // typescript(no-base-to-string): writeFileSync's `data` is typed as
      // string | NodeJS.ArrayBufferView; writeConfig always passes
      // JSON.stringify(...) (a string) — assert that instead of a bare
      // String(data), which would silently stringify any other shape via
      // Object's default '[object ...]' format.
      if (typeof data !== 'string') throw new Error('expected string data from writeFileSync')
      written = data
    })

    const { writeConfig } = await import('./config')
    const result = writeConfig({})

    // The clamps must operate on real numbers, never undefined → NaN → null.
    expect(Number.isNaN(result.backups.retention_days)).toBe(false)
    expect(result.backups.retention_days).toBe(30)
    expect(Number.isNaN(result.retention.app_logs_days)).toBe(false)
    expect(result.retention.app_logs_days).toBe(28)
    expect(result.retention.access_logs_days).toBe(7)
    expect(written).not.toMatch(/"retention_days":\s*null/)
    expect(written).not.toMatch(/"app_logs_days":\s*null/)
  })
})
