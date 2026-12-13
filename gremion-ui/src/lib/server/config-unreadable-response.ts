import { json } from '@sveltejs/kit'
import { m } from '$lib/i18n/paraglide/messages.js'
import { isConfigUnreadable } from './config-unreadable'

/** The answer of a route whose write was refused because the config file cannot be read, or null for any other error. */
export function configUnreadableResponse(err: unknown): Response | null {
  if (!isConfigUnreadable(err)) return null
  return json({ success: false, code: 'CONFIG_UNREADABLE', error: m['api.configUnreadable']() }, { status: 409 })
}
