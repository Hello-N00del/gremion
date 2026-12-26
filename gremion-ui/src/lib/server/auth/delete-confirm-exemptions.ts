// The delete handlers that do not call requireRecentSignIn, each with its reason. delete-confirm.guard.test.ts fails for a handler that is neither
// wired nor listed here, and for an entry that no longer matches a handler or names a wired one.
// Keys are `<source file from the repository root>#<handler>`: DELETE, the HTTP method of an action route, or the name of a form action.
type ExemptionReason =
  | 'own-content' // the person deletes only what is theirs
  | 'files' // operator decision: never for files
  | 'second-factor' // already asks for level 2
  | 'not-admin' // no managing right is involved
  | 'no-op' // the handler deletes nothing
  | 'not-a-deletion' // it can be undone and nothing is removed

export type Exemption = { reason: ExemptionReason; why: string }

/** Deleting handlers that neither their method nor their folder name gives away. */
export const EXTRA_HANDLERS: readonly string[] = [
  'modules/calendar/app/routes/api/calendar/automations/minutes/confirm/+server.ts#POST',
]

export const EXEMPTIONS: Readonly<Record<string, Exemption>> = {
  'gremion-ui/src/routes/api/rights/admins/+server.ts#DELETE': { reason: 'second-factor', why: 'Admin grants are privileged: the kernel asks for level 2 to take one back.' },
  'gremion-ui/src/routes/api/rights/grants/revoke-all/+server.ts#POST': { reason: 'second-factor', why: 'The kernel always asks for level 2 here.' },
  'gremion-ui/src/routes/api/settings/wipe/+server.ts#POST': { reason: 'no-op', why: 'A stub that answers 501 and deletes nothing; a real wipe needs the check.' },
  'modules/content/app/routes/news/[id]/edit/+page.server.ts#unpublish': { reason: 'not-a-deletion', why: 'Takes a news entry offline, and publishing brings it back; the same holds for unpublishing by PATCH.' },
  'modules/files/app/routes/api/files/[...path]/+server.ts#DELETE': { reason: 'files', why: 'Operator decision: never for files.' },
  'modules/files/app/routes/api/files/upload-chunk/+server.ts#DELETE': { reason: 'files', why: 'Operator decision: never for files (drops an unfinished upload).' },
  'modules/messaging/app/routes/api/auth/matrix-device/+server.ts#DELETE': { reason: 'not-admin', why: 'A person signs out a chat device of their own account.' },
  'modules/messaging/app/routes/api/messages/rooms/[roomId]/media/+server.ts#DELETE': { reason: 'own-content', why: 'Removes only own uploads of the caller that were never sent.' },
  'modules/messaging/app/routes/api/messages/rooms/[roomId]/polls/[eventId]/end/+server.ts#POST': { reason: 'own-content', why: 'Only the creator of a poll may end it, and nothing is deleted.' },
}
