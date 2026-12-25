// People in the rights API (user management, U17): the opaque HANDLE of the members API (the Keycloak user name, lib/server/members/resolve-handle.ts)
// goes in and out; a Keycloak id never does. A handle that is an e-mail address is no handle (the members view hides it the same way): it goes out null.
// Names are not looked up here for display: the lists carry the display name the kernel model holds (an erased person has none). Namesakes in one
// answer are told apart by a short mark (members/person-mark.ts).
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { resolveHandle } from '$lib/server/members/resolve-handle'
import { markNamesakes } from '$lib/server/members/person-mark'
import type { Warning } from './errors'
import { personIdOf, rosterRead } from '$lib/server/roster/ids'

export interface PeopleDeps {
  /** handle -> Keycloak id, or null */
  resolveHandle(handle: string): Promise<string | null>
  /** Keycloak id -> user name, or null when the directory does not know it */
  usernameOf(subject: string): Promise<string | null>
  /** the kernel model's persons of these ids */
  readPersons(personIds: readonly string[]): Promise<PersonRow[]>
}

interface PersonRow {
  person_id: string
  idp_subject: string | null
  display_name: string | null
}

export const peopleDeps: PeopleDeps = {
  resolveHandle,
  async usernameOf(subject) {
    try {
      return (await getKeycloakAdminClientForCurrentTenant().getUser(subject)).username ?? null
    } catch (err) {
      if (err instanceof Error && err.message === 'User not found') return null
      throw err
    }
  },
  readPersons: (ids) =>
    rosterRead({}, async (tx) => (await tx`SELECT person_id::text AS person_id, idp_subject, display_name FROM idt.person WHERE person_id = ANY(${[...ids]}::uuid[])`) as unknown as PersonRow[]),
}

const HANDLE = /^[^\s/\\]{1,255}$/

/** The kernel person behind a handle, or null (no such account, or a person the kernel model does not hold). */
export async function personByHandle(handle: unknown): Promise<{ personId: string; subject: string } | null> {
  if (typeof handle !== 'string' || !HANDLE.test(handle)) return null
  const subject = await peopleDeps.resolveHandle(handle)
  if (subject === null) return null
  const personId = await personIdOf(subject)
  return personId === null ? null : { personId, subject }
}

export interface PersonOut {
  handle: string | null
  displayName: string | null
}

const MAX_LOOKUPS = 200

/** What one answer could not name: lookups the directory did not answer, and accounts past the limit of one request. */
export interface HandleGaps {
  failed: number
  cut: number
}
export const noGaps = (): HandleGaps => ({ failed: 0, cut: 0 })

/** The warning of an answer with gaps (`handles_incomplete`), and one line in the log for it: counts only, never an id or a name. */
export function handleWarnings(gaps: HandleGaps): Warning[] {
  if (gaps.failed === 0 && gaps.cut === 0) return []
  console.error(`[members-admin] an answer misses handles: ${gaps.failed} lookup(s) failed in the directory, ${gaps.cut} account(s) past the lookup limit (code handles_incomplete)`)
  return [{ code: 'handles_incomplete' }]
}

/** handles of Keycloak subjects, each looked up once; a failed lookup is null (the list still answers) and is counted in `gaps` */
export async function handlesOfSubjects(subjects: readonly string[], gaps: HandleGaps = noGaps()): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  const all = [...new Set(subjects)]
  const todo = all.slice(0, MAX_LOOKUPS)
  gaps.cut += all.length - todo.length
  for (let i = 0; i < todo.length; i += 8) {
    await Promise.all(
      todo.slice(i, i + 8).map(async (s) => {
        try {
          const u = await peopleDeps.usernameOf(s)
          out.set(s, u === null || u.includes('@') ? null : u)
        } catch {
          gaps.failed += 1
          out.set(s, null)
        }
      }),
    )
  }
  for (const s of subjects) if (!out.has(s)) out.set(s, null)
  return out
}

/** Persons of the kernel model by id: the handle and the display name. An erased person has neither. */
export async function peopleOf(personIds: readonly string[], gaps: HandleGaps = noGaps()): Promise<Map<string, PersonOut>> {
  const ids = [...new Set(personIds)]
  const out = new Map<string, PersonOut>()
  if (ids.length === 0) return out
  const rows = await peopleDeps.readPersons(ids)
  const handles = await handlesOfSubjects(rows.flatMap((r) => (r.idp_subject === null ? [] : [r.idp_subject])), gaps)
  // the account is what a mark is made from, so that it is the same as in the other lists; a person without one has only the id of the model
  const subjectOf = (r: PersonRow) => r.idp_subject ?? r.person_id
  const labels = markNamesakes(rows.map((r) => ({ subject: subjectOf(r), name: r.display_name ?? '' })))
  for (const r of rows) out.set(r.person_id, { handle: r.idp_subject === null ? null : (handles.get(r.idp_subject) ?? null), displayName: labels.get(subjectOf(r)) ?? r.display_name })
  for (const id of ids) if (!out.has(id)) out.set(id, { handle: null, displayName: null })
  return out
}
