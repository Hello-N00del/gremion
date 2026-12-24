// How a message sender is shown. Pure (the only import is the catalogue's fallback name): the messages page uses it in the browser,
// the sender-name resolver on the server.
//
// A sender is a Matrix id. Synapse takes the localpart from the Keycloak username. Accounts
// made earlier carry their address there, with every other character encoded as _hh, so a raw id such as
// @max.mustermann_40example.org:matrix.example.org carries an address. The label shown
// to other people is therefore a name, never the id and never an address.

import { m } from '$lib/i18n/paraglide/messages.js'

const unknownName = (): string => m['status.unknown']()

/** Stands for the id of a sender whose name is removed: the real one is made from the user name. */
export const REMOVED_SENDER = '@deleted:invalid'

/** Stands for the id of every sender who is unknown, for the same reason. It is not one person's id:
 *  nothing may group or compare messages by it. */
export const UNKNOWN_SENDER = '@unknown:invalid'

/** The part of a Matrix id between the leading @ and the first colon. */
export function localpartOf(userId: string): string {
  const withoutAt = userId.startsWith('@') ? userId.slice(1) : userId
  const colon = withoutAt.indexOf(':')
  return colon === -1 ? withoutAt : withoutAt.slice(0, colon)
}

/** Undo the _hh encoding of a Keycloak username (UTF-8 bytes, lower-case hex). */
export function decodeUsername(localpart: string): string {
  return localpart.replace(/(?:_[0-9a-f]{2})+/g, (run) => {
    const bytes = Uint8Array.from(run.match(/[0-9a-f]{2}/g) ?? [], (h) => parseInt(h, 16))
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      // Not valid UTF-8, so this was never an encoded run (a plain name such as hans_dampf): keep it.
      return run
    }
  })
}

function titleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/**
 * Drop the `<slug>.` prefix a namespaced chat identity carries (MATRIX_IDENTITY=namespaced). Only the
 * given slug is stripped, never "whatever precedes the first dot": a legacy id such as max.mustermann
 * keeps its dot, and the browser, which does not know the customer, passes no slug and sees no change.
 */
export function stripTenantPrefix(localpart: string, slug: string | null | undefined): string {
  return slug && localpart.startsWith(`${slug}.`) ? localpart.slice(slug.length + 1) : localpart
}

// The random user name of an account (neutral-username.ts), alone or behind a customer's `<slug>.`. It is no name.
const RANDOM_USERNAME = /(?:^|\.)[bcdfghjkmnpqrstvwxz][bcdfghjkmnpqrstvwxz2-9]{3}-[bcdfghjkmnpqrstvwxz2-9]{4}$/

/**
 * A readable name from the id alone: the address part before the @, split at . _ -, capitalised.
 * A random user name gives the unknown label: capitalised it would look like a person's name.
 * `slug` is the customer's slug in namespaced identity mode (the server passes it), else omitted.
 */
export function fallbackSenderName(userId: string, slug?: string | null): string {
  const localpart = stripTenantPrefix(localpartOf(userId ?? ''), slug)
  if (RANDOM_USERNAME.test(localpart)) return unknownName()
  const decoded = decodeUsername(localpart)
  const beforeAt = decoded.split('@')[0] ?? ''
  const words = beforeAt.split(/[._\-\s]+/).filter(Boolean).map(titleCase)
  return words.length > 0 ? words.join(' ') : unknownName()
}

/** True when a candidate display name is usable as shown: not empty, not a Matrix id, not an address. */
export function isShowableName(name: string | null | undefined): name is string {
  if (!name) return false
  const trimmed = name.trim()
  if (!trimmed) return false
  if (/^@[^:\s]*:\S+$/.test(trimmed)) return false
  if (/\S+@\S+/.test(trimmed)) return false
  return true
}

/** The label for one message: the display name when it is a real name, else the readable fallback. */
export function senderLabel(sender: string, displayName: string | null | undefined): string {
  return isShowableName(displayName) ? displayName.trim() : fallbackSenderName(sender)
}

export function senderInitials(label: string): string {
  const words = label.split(/[\s._\-[\]]+/).filter(Boolean)
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase()
  return label.slice(0, 2).toUpperCase()
}
