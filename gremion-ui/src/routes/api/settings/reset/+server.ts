import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { parseConfig, readConfig, writeConfig } from '$lib/server/config'
import { configUnreadableResponse } from '$lib/server/config-unreadable-response'
import { councilSwitchEnablesIn, operatorModuleChangesIn } from '$lib/server/module-switch/direct-writes'
import { platformHeldOffForCurrentTenant } from '$lib/server/module-switch/platform-held'
import { writeAuditEntry } from '$lib/server/audit-db'
import { Role } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import type { SessionUser } from '$lib/auth/types'
import { m } from '$lib/i18n/paraglide/messages.js'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

// The word that confirms a reset is a catalogue message: the person types the word of the page's language.
// The word of the request's language and the German one are accepted (a client that sends no locale types the German one).
function confirmWords(): string[] {
  return [...new Set([m['settings.resetConfirmWord']({}, { locale: 'de' }), m['settings.resetConfirmWord']()])]
}

/** Only a string is a confirmation (an array or object that would print as the word is not one). */
function isConfirmation(value: unknown): boolean {
  return typeof value === 'string' && confirmWords().includes(value)
}

// F1-FIX-10-K / K2#9: server-side "Konfiguration zurücksetzen". It rebuilds the
// organisation, SMTP, module and backup-retention sections from the real defaults
// (parseConfig({}) is DEFAULT_CONFIG through the same merge readConfig uses), so
// no module id is hard-coded in the client, and writes an audit entry. Legal
// texts, compliance data, log retention and the setup state are NOT touched: the
// UI promises exactly "Organisations-, SMTP- und Modul-Einstellungen".
// writeConfig merges one level deep, so a stored module key the defaults no
// longer list survives; that is the existing merge semantics, not hidden here.
export const POST: RequestHandler = async (event) => {
  const { request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: 'gremion-ui/src/routes/api/settings/reset/+server.ts#POST:POST:1', module: 'kernel' }))) {
    return json({ success: false, error: 'Forbidden' }, { status: 403 })
  }

  let body: unknown = null
  try {
    body = await request.json()
  } catch {
    /* handled below as a missing confirmation */
  }
  if (typeof body !== 'object' || body === null || !isConfirmation((body as { confirm?: unknown }).confirm)) {
    return json({ success: false, error: m['settings.pleaseType']({ word: m['settings.resetConfirmWord']() }) }, { status: 422 })
  }
  const signInAgain = requireRecentSignIn(locals)
  if (signInAgain) return signInAgain

  try {
    const defaults = parseConfig({})
    // Karenz: the defaults say "on" for every toggleable module, but a council-switchable module that is
    // off comes back only through the council switch (platform request, DPIA decision, Art. 17 replay of a
    // restore). The reset leaves such a module as it is and says so.
    const stored = readConfig().modules
    const heldBack = councilSwitchEnablesIn(defaults.modules, stored, platformHeldOffForCurrentTenant())
    // A module only the operator enables (the handover) is left as it is, on or off: the defaults say off, and
    // nothing would switch an enabled one on again.
    const leftAlone = operatorModuleChangesIn(defaults.modules, stored)
    const modules = Object.fromEntries(Object.entries(defaults.modules).filter(([id]) => !heldBack.includes(id) && !leftAlone.includes(id)))
    const updated = writeConfig({
      org: defaults.org,
      smtp: defaults.smtp,
      modules,
      backups: { retention_days: defaults.backups.retention_days },
    })
    await writeAuditEntry({
      userId: user.id,
      field: 'config.reset',
      oldValue: 'org,smtp,modules,backups.retention_days',
      newValue: heldBack.length > 0 ? `defaults (left off, switchable only through the module switch: ${heldBack.join(',')})` : 'defaults',
    })
    return json({ success: true, data: updated, heldBack })
  } catch (err) {
    const refused = configUnreadableResponse(err)
    if (refused) return refused
    console.error('[settings/reset] failed:', err instanceof Error ? err.message : err)
    return json({ success: false, error: m['api.resetFailed']() }, { status: 500 })
  }
}
