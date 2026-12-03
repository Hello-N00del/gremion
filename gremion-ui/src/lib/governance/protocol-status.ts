/**
 * How a minutes record's state is shown. Both minutes lists (the central one at
 * /protokolle and the per-unit one) read from this one table, so a state added
 * later is a type error here instead of a list that quietly shows "Entwurf".
 *
 * `status` mirrors protocols.status: draft, submitted (handed in for the second
 * person's approval) and published.
 */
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

export const PROTOCOL_STATUS_VIEW: Readonly<Record<ProtocolStatus, ProtocolStatusView>> = {
  draft: { label: 'Entwurf', compactLabel: 'Entwurf', tone: 'neutral', icon: 'edit', linkLabel: 'Bearbeiten' },
  submitted: { label: 'Eingereicht', compactLabel: 'Eingereicht', tone: 'warn', icon: undefined, linkLabel: 'Öffnen' },
  published: { label: 'Veröffentlicht', compactLabel: 'Final', tone: 'success', icon: undefined, linkLabel: 'Öffnen' },
}

/**
 * The view of a status. The parameter is the union, so a caller whose data is typed with a wider
 * set of states fails to compile; a value that still arrives from untyped JSON and is outside the
 * three states reads as a draft.
 */
export function protocolStatusView(status: ProtocolStatus): ProtocolStatusView {
  return Object.hasOwn(PROTOCOL_STATUS_VIEW, status) ? PROTOCOL_STATUS_VIEW[status] : PROTOCOL_STATUS_VIEW.draft
}
