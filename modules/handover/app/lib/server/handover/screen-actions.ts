// modules/handover/app/lib/server/handover/screen-actions.ts
//
// What the form actions of the event screens share: the session of the signed-in member (with the step-up facts that
// signing needs), reading a form field, and turning a refusal into the answer a page shows.
//
//   not signed in / not a member     403, the action never runs (the same gate as every screen: track-screens.ts)
//   a refusal of the service or the leaf   fail(status, { error: <code>, ...details }): the page shows the catalogue text
//                                    of the code and keeps what the person typed
//   a redirect or a page error the action raised itself   passes through
//   anything else                    a bug: not swallowed
import { error, fail, isHttpError, isRedirect, type ActionFailure } from '@sveltejs/kit'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights'
import { failure } from './tracks-route'
import type { SignUser } from './signing'

/** The signed-in member of `locals` (id, realm roles and the step-up facts of the session), or 403. */
export async function sessionOf(locals: App.Locals): Promise<SignUser> {
  const session = await locals.auth()
  const user = session?.user as SessionUser
  const allowed =
    !!user &&
    (await checkRight({ locals }, user, {
      right: 'handover.use',
      scope: 'customer',
      legacy: Role.Member,
      site: 'modules/handover/app/lib/server/handover/screen-actions.ts#fn:sessionOf:1',
      module: 'handover',
    }))
  if (!allowed) throw error(403, 'Forbidden')
  return { id: user.id, roles: user.roles, loa: user.loa, authTime: user.authTime }
}

/** A text field of a form, or '' when it is missing or is a file. */
export function formText(form: FormData, name: string): string {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

/** A text field, or undefined when it is blank. */
export function formOptional(form: FormData, name: string): string | undefined {
  const value = formText(form, name).trim()
  return value === '' ? undefined : value
}

export type ActionOutcome<T> = T | ActionFailure<{ action: string; error: string; [detail: string]: unknown }>

/** Runs the form action `action` for the signed-in member. A refusal names the action, so the page shows it where the person acted. See the file header. */
export async function runAction<T>(locals: App.Locals, action: string, run: (user: SignUser) => Promise<T>): Promise<ActionOutcome<T>> {
  const user = await sessionOf(locals)
  try {
    return await run(user)
  } catch (err) {
    if (isHttpError(err) || isRedirect(err)) throw err
    const answer = failure(err)
    if (!answer) throw err
    const body = (await answer.json().catch(() => ({}))) as Record<string, unknown>
    const code = typeof body.error === 'string' ? body.error : 'handover_unavailable'
    return fail(answer.status, { ...body, action, error: code })
  }
}
