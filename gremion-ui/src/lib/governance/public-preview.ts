// The preview of minutes before they are published, as the API answers it and the page shows it.
// No server imports: the page and the server share it.
import type { MajorityRule } from './compute-result'

/** A publish without the hash of a preview, as a page sends that was open before there was one. */
export const PREVIEW_REQUIRED_CODE = 'preview_required'
/** A publish whose preview no longer matches the content. */
export const PREVIEW_OUTDATED_CODE = 'preview_outdated'
/** The draft document cannot be published as it is. */
export const DOCUMENT_REFUSED_CODE = 'document_refused'

/**
 * What became of a publish from the preview: published and the page is loading again, the preview no
 * longer valid, or the preview still to be decided (refused for something else, or no answer).
 */
export type PublishOutcome = 'published' | 'outdated' | 'kept'

export interface PreviewedResolution {
  readonly id: string
  readonly sequence_nr: number
  readonly text: string
  readonly result: 'passed' | 'rejected' | 'withdrawn'
  readonly required_majority: MajorityRule
  readonly adoption_mode: 'tally' | 'acclamation'
  readonly votes_yes: number | null
  readonly votes_no: number | null
  readonly votes_abstain: number | null
}

/**
 * What the copy of the document that is published does not hold, or holds as ordinary text:
 * comments, tracked deletions, struck and hidden passages, indexes and cross references that could
 * hold a copy of left-out words, and tracked insertions, which now belong to the text.
 */
export interface LeftOut {
  readonly comments: number
  readonly deletions: number
  readonly insertions: number
  readonly struck: number
  readonly hidden: number
  readonly indexes: number
  readonly references: number
}

export interface PublicPreview {
  /** Sent back with the publish, which is refused when the content no longer has this hash. */
  readonly hash: string
  readonly title: string
  /** The name of the body, the heading of the portal's page. */
  readonly bodyName: string
  readonly meetingDate: string
  /** false: the body is for its members only, the portal shows nothing of these minutes. */
  readonly bodyIsPublic: boolean
  /** The text as the portal shows it; for a body that is not public, as the app shows it. */
  readonly html: string
  /** false: there is no document, so publishing stores no PDF. */
  readonly hasPdf: boolean
  /** What of the document is not published; absent for in-app text. */
  readonly leftOut?: LeftOut
  readonly resolutions: readonly PreviewedResolution[]
  /** The internal part, which is not published; only for a reader of it, and only when there is one. */
  readonly internalPart?: string
}
