// Deleting a draft and withdrawing a submitted protocol: who may, and in which state.
//
// One pure function per action, used by the API routes (the server decides) and by the
// page load (the buttons only reflect the same answer), so the two cannot drift. Same
// shape as protocol-approval.ts. No server imports: the page and the tests share it.

export type LifecycleRefusal = 'not-allowed' | 'published' | 'wrong-state'

export type LifecycleVerdict =
  | { ok: true }
  | { ok: false; reason: LifecycleRefusal; message: string }

export const LIFECYCLE_MESSAGES = {
  deleteNotAllowed: 'Nur Admins und wer das Protokoll angelegt hat, können einen Entwurf löschen.',
  deletePublished: 'Veröffentlichte Protokolle können nicht gelöscht werden.',
  deleteSubmitted: 'Ein eingereichtes Protokoll lässt sich nicht löschen. Es muss zuerst zurückgezogen werden.',
  withdrawNotAllowed: 'Nur Admins und wer das Protokoll eingereicht hat, können die Einreichung zurückziehen.',
  withdrawPublished: 'Veröffentlichte Protokolle lassen sich nicht zurückziehen.',
  withdrawDraft: 'Nur eingereichte Protokolle lassen sich zurückziehen.',
} as const

export interface LifecycleSubject {
  readonly status: 'draft' | 'submitted' | 'published'
  readonly created_by: string | null
  /** NULL for a protocol submitted before the submitter was recorded. */
  readonly submitted_by: string | null
}

export interface LifecycleActor {
  readonly userId: string
  /** A customer admin (council-admin; an IT admin counts as one). */
  readonly isAdmin: boolean
}

/**
 * May `actor` delete this protocol? Only a draft, and only an admin or the person who
 * created it. Eligibility is checked first so an outsider learns nothing about the state.
 */
export function canDeleteDraft(subject: LifecycleSubject, actor: LifecycleActor): LifecycleVerdict {
  const isAuthor = subject.created_by !== null && subject.created_by === actor.userId
  if (!actor.isAdmin && !isAuthor) {
    return { ok: false, reason: 'not-allowed', message: LIFECYCLE_MESSAGES.deleteNotAllowed }
  }
  if (subject.status === 'published') {
    return { ok: false, reason: 'published', message: LIFECYCLE_MESSAGES.deletePublished }
  }
  if (subject.status === 'submitted') {
    return { ok: false, reason: 'wrong-state', message: LIFECYCLE_MESSAGES.deleteSubmitted }
  }
  return { ok: true }
}

/**
 * May `actor` withdraw this protocol back to a draft? Only a submitted one, and only an
 * admin or the person who submitted it. Withdrawing never publishes anything, so it does
 * not touch the rule of who may approve.
 */
export function canWithdrawSubmission(subject: LifecycleSubject, actor: LifecycleActor): LifecycleVerdict {
  const isSubmitter = subject.submitted_by !== null && subject.submitted_by === actor.userId
  if (!actor.isAdmin && !isSubmitter) {
    return { ok: false, reason: 'not-allowed', message: LIFECYCLE_MESSAGES.withdrawNotAllowed }
  }
  if (subject.status === 'published') {
    return { ok: false, reason: 'published', message: LIFECYCLE_MESSAGES.withdrawPublished }
  }
  if (subject.status === 'draft') {
    return { ok: false, reason: 'wrong-state', message: LIFECYCLE_MESSAGES.withdrawDraft }
  }
  return { ok: true }
}
