import { error } from '@sveltejs/kit'
import { m } from '$lib/i18n/paraglide/messages.js'

export const resolutionTextRequiredMessage = (): string => m['minutes.resolutionTextRequired']()

/**
 * A decision is stored only with its text: an empty decision in the minutes is
 * not a decision. Returns the trimmed text, or answers 400 with a German
 * message. Used by both resolution write routes (create and edit), so the rule
 * holds for the API and not just for the editor form.
 */
export function requireResolutionText(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw error(400, resolutionTextRequiredMessage())
  }
  return value.trim()
}
