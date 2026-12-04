/**
 * How a minutes record's state is shown. Both minutes lists (the central one at
 * /protokolle and the per-unit one) read from this one table, so a state added
 * later is a type error here instead of a list that quietly shows "Entwurf".
 *
 * `status` mirrors protocols.status: draft, submitted (handed in for the second
 * person's approval) and published.
 */
import { m } from '$lib/i18n/paraglide/messages.js'

export type ProtocolStatus = 'draft' | 'submitted' | 'published'

export type ProtocolStatusTone = 'neutral' | 'warn' | 'success'

export interface ProtocolStatusView {
  /** Full wording of the state pill. */
  readonly label: string
  /** Short wording for the narrow status column of the central list. */
  readonly compactLabel: string
  readonly tone: ProtocolStatusTone
  /** Pill glyph override; undefined keeps the tone's default glyph. */
  readonly icon: string | undefined
  /** Wording of the row link to the record. */
  readonly linkLabel: string
}

/**
 * The table holds the wording as functions of the catalogue, read when a view is asked for: a table of
 * ready strings would be fixed in the language of whoever loaded the module first.
 */
export interface ProtocolStatusSpec {
  readonly label: () => string
  readonly compactLabel: () => string
  readonly tone: ProtocolStatusTone
  readonly icon: string | undefined
  readonly linkLabel: () => string
}

export const PROTOCOL_STATUS_VIEW: Readonly<Record<ProtocolStatus, ProtocolStatusSpec>> = {
  draft: { label: () => m['minutes.statusDraft'](), compactLabel: () => m['minutes.statusDraft'](), tone: 'neutral', icon: 'edit', linkLabel: () => m['minutes.linkEdit']() },
  submitted: { label: () => m['minutes.statusSubmitted'](), compactLabel: () => m['minutes.statusSubmitted'](), tone: 'warn', icon: undefined, linkLabel: () => m['minutes.linkOpen']() },
  published: { label: () => m['minutes.statusPublished'](), compactLabel: () => m['minutes.statusFinal'](), tone: 'success', icon: undefined, linkLabel: () => m['minutes.linkOpen']() },
}

/**
 * The view of a status. The parameter is the union, so a caller whose data is typed with a wider
 * set of states fails to compile; a value that still arrives from untyped JSON and is outside the
 * three states reads as a draft.
 */
export function protocolStatusView(status: ProtocolStatus): ProtocolStatusView {
  const spec = Object.hasOwn(PROTOCOL_STATUS_VIEW, status) ? PROTOCOL_STATUS_VIEW[status] : PROTOCOL_STATUS_VIEW.draft
  return { label: spec.label(), compactLabel: spec.compactLabel(), tone: spec.tone, icon: spec.icon, linkLabel: spec.linkLabel() }
}
