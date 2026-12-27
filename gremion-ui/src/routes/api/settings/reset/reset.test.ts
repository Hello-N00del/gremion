// @vitest-environment node
//
// F1-FIX-10-K / K2#9: "Konfiguration zurücksetzen" was a client-side PATCH that
// merged a hard-coded finance/elections module set (modules the kernel no longer
// ships) onto the config. The reset is now a server action that rebuilds the
// reset sections from the real defaults and writes an audit entry.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  hasRole: vi.fn(),
  writeConfig: vi.fn(),
  parseConfig: vi.fn(),
  readConfig: vi.fn(),
  writeAuditEntry: vi.fn(),
}))

vi.mock('$lib/auth', () => ({ hasRole: h.hasRole, Role: { ITAdmin: 'it-admin' } }))
vi.mock('$lib/server/config', () => ({ writeConfig: h.writeConfig, parseConfig: h.parseConfig, readConfig: h.readConfig }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: h.writeAuditEntry }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 'tenant-1' }) }))
import { _clearPlatformHeldForTests, rememberPlatformHeld } from '$lib/server/module-switch/platform-held'
import { paraglideMiddleware } from '$lib/i18n/paraglide/server.js'
import { defineCustomServerStrategy } from '$lib/i18n/paraglide/runtime.js'
import { GREMION_STRATEGY, type Locale } from '$lib/i18n/locale'

const DEFAULTS = {
  org: { name: 'Default Org', domain: 'example.org', logo_path: null, portal_sections: { news: true } },
  smtp: { configured: false, host: 'mailpit', port: 1025, from_address: 'noreply@example.org', from_name: 'Gremion' },
  modules: { somemodule: true },
  backups: { retention_days: 30, last_backup_at: null, encryption_key_path: '/k' },
}

function locals(signedInAgo = 5) {
  const user = { id: 'u-1', roles: ['it-admin'] }
  return { user: { ...user, signInAt: Math.floor(Date.now() / 1000) - signedInAgo }, auth: async () => ({ user }) }
}

async function post(body: unknown, signedInAgo = 5) {
  const { POST } = await import('./+server')
  const request = new Request('http://localhost/api/settings/reset', { method: 'POST', body: JSON.stringify(body) })
  // @ts-expect-error partial event
  return POST({ request, locals: locals(signedInAgo) })
}

beforeEach(() => {
  h.hasRole.mockReset().mockReturnValue(true)
  h.writeConfig.mockReset().mockReturnValue({})
  h.parseConfig.mockReset().mockReturnValue(DEFAULTS)
  h.readConfig.mockReset().mockReturnValue({ modules: { somemodule: true } })
  h.writeAuditEntry.mockReset().mockResolvedValue(undefined)
})

// fu22-english-complete: the confirmation word is a catalogue message (ZURUECKSETZEN in German, RESET in English).
// The server accepts the word of the request's language and the German one, and nothing else.
const localeOf = new WeakMap<Request, Locale>()
defineCustomServerStrategy(GREMION_STRATEGY, { getLocale: (request) => (request ? localeOf.get(request) : undefined) })
async function postAs(locale: Locale, body: unknown): Promise<Response> {
  const probe = new Request('http://localhost/')
  localeOf.set(probe, locale)
  return paraglideMiddleware(probe, () => post(body))
}

describe('POST /api/settings/reset: the confirmation word follows the language', () => {
  it('an English request accepts RESET, and the German word still', async () => {
    expect((await postAs('en', { confirm: 'RESET' })).status).toBe(200)
    expect((await postAs('en', { confirm: 'ZURÜCKSETZEN' })).status).toBe(200)
    expect(h.writeConfig).toHaveBeenCalledTimes(2)
  })

  it('a German request refuses the English word and names the German one', async () => {
    const res = await postAs('de', { confirm: 'RESET' })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('Bitte "ZURÜCKSETZEN" eingeben.')
    expect(h.writeConfig).not.toHaveBeenCalled()
  })

  it('an English request that is refused is told in English which word to type', async () => {
    const res = await postAs('en', { confirm: 'reset' })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('Please type “RESET”.')
  })

  it('only a string is a confirmation: an array that holds the word is refused', async () => {
    expect((await postAs('en', { confirm: ['RESET'] })).status).toBe(422)
    expect((await postAs('de', { confirm: ['ZURÜCKSETZEN'] })).status).toBe(422)
    expect(h.writeConfig).not.toHaveBeenCalled()
  })
})

describe('POST /api/settings/reset', () => {
  it('403 for a non-IT-admin and writes nothing', async () => {
    h.hasRole.mockReturnValue(false)
    const res = await post({ confirm: 'ZURÜCKSETZEN' })
    expect(res.status).toBe(403)
    expect(h.writeConfig).not.toHaveBeenCalled()
  })

  it('refuses without the confirmation phrase, server-side', async () => {
    const res = await post({ confirm: 'nein' })
    expect(res.status).toBe(422)
    expect(h.writeConfig).not.toHaveBeenCalled()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('rebuilds org, smtp, modules and the backup retention from the real defaults, no hard-coded module ids', async () => {
    const res = await post({ confirm: 'ZURÜCKSETZEN' })
    expect(res.status).toBe(200)
    expect(h.parseConfig).toHaveBeenCalledWith({})
    expect(h.writeConfig).toHaveBeenCalledTimes(1)
    const update = h.writeConfig.mock.calls[0]![0]
    expect(update.modules).toEqual(DEFAULTS.modules)
    expect(update.modules).not.toHaveProperty('finance')
    expect(update.modules).not.toHaveProperty('elections')
    expect(update.org).toEqual(DEFAULTS.org)
    expect(update.smtp).toEqual(DEFAULTS.smtp)
    expect(update.backups).toEqual({ retention_days: 30 })
    // legal / compliance / retention / setup state are NOT part of this reset
    expect(Object.keys(update).sort()).toEqual(['backups', 'modules', 'org', 'smtp'])
  })

  // Karenz: the defaults say "on" for every toggleable module, but a council-switchable module that is
  // off comes back only through the council switch (the Art. 17 replay of a restore lives there).
  it('does not switch a council-switchable module on that is off; the rest of the reset still applies', async () => {
    h.parseConfig.mockReturnValue({ ...DEFAULTS, modules: { somemodule: true, votes: true, elections: true, calendar: true } })
    h.readConfig.mockReturnValue({ modules: { somemodule: false, votes: false, elections: true } })
    const res = await post({ confirm: 'ZURÜCKSETZEN' })
    expect(res.status).toBe(200)
    const update = h.writeConfig.mock.calls[0]![0]
    expect(update.modules).not.toHaveProperty('votes')
    expect(update.modules).toEqual({ somemodule: true, elections: true, calendar: true })
    expect(update.org).toEqual(DEFAULTS.org)
    expect((await res.json()).heldBack).toEqual(['votes'])
  })

  // B3: a module the platform holds off (the board) must not be switched back on by the defaults either.
  it('does not switch a module on that the platform holds off', async () => {
    h.parseConfig.mockReturnValue({ ...DEFAULTS, modules: { somemodule: true, board: true } })
    h.readConfig.mockReturnValue({ modules: { somemodule: true, board: false } })
    rememberPlatformHeld('tenant-1', 'board', true)
    try {
      const res = await post({ confirm: 'ZURÜCKSETZEN' })
      expect(res.status).toBe(200)
      expect(h.writeConfig.mock.calls[0]![0].modules).toEqual({ somemodule: true })
      expect((await res.json()).heldBack).toEqual(['board'])
    } finally {
      _clearPlatformHeldForTests()
    }
  })

  // The handover is enabled by the operator (platform enablement) and the defaults say off: a reset must not
  // switch an enabled one off, because only an app restart or a platform off/on would bring it back.
  it('leaves an operator-enabled module as it is, on or off', async () => {
    h.parseConfig.mockReturnValue({ ...DEFAULTS, modules: { somemodule: true, handover: false } })
    h.readConfig.mockReturnValue({ modules: { somemodule: false, handover: true } })
    const res = await post({ confirm: 'ZURÜCKSETZEN' })
    expect(res.status).toBe(200)
    expect(h.writeConfig.mock.calls[0]![0].modules).toEqual({ somemodule: true })
    expect((await res.json()).heldBack).toEqual([])
  })

  it('audits the reset with the acting user', async () => {
    await post({ confirm: 'ZURÜCKSETZEN' })
    expect(h.writeAuditEntry).toHaveBeenCalledTimes(1)
    expect(h.writeAuditEntry.mock.calls[0]![0]).toMatchObject({ userId: 'u-1', field: 'config.reset' })
  })

  it('does not report success when the config write throws', async () => {
    h.writeConfig.mockImplementation(() => {
      throw new Error('disk full')
    })
    const res = await post({ confirm: 'ZURÜCKSETZEN' })
    expect(res.status).toBe(500)
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })
})

describe('POST /api/settings/reset asks for a recent sign-in', () => {
  it('an old sign-in answers 403 SIGN_IN_AGAIN and writes nothing', async () => {
    const res = await post({ confirm: 'ZURÜCKSETZEN' }, 900)
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('SIGN_IN_AGAIN')
    expect(h.writeConfig).not.toHaveBeenCalled()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('a wrong confirmation word is said before any sign-in is asked', async () => {
    expect((await post({ confirm: 'nein' }, 900)).status).toBe(422)
  })

  it('a recent sign-in resets', async () => {
    expect((await post({ confirm: 'ZURÜCKSETZEN' }, 5)).status).toBe(200)
    expect(h.writeConfig).toHaveBeenCalledTimes(1)
  })
})
