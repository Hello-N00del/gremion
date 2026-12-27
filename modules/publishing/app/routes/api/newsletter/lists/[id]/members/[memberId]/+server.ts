import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { hasRole, Role } from '$lib/auth'
import { resolveNewsletterBackendOr503 } from '$lib/server/newsletter/backend/resolve'
import { parseRouteId } from '$lib/server/newsletter/route-ids'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

export const DELETE: RequestHandler = async ({ params, locals }) => {
  if (!locals.user || !hasRole(locals.user.roles, Role.Finance)) {
    return json({ success: false, error: 'Forbidden' }, { status: 403 })
  }
  const listId = parseRouteId(params.id)
  const memberId = parseRouteId(params.memberId)
  if (listId === null || memberId === null)
    return json({ success: false, error: 'Invalid id' }, { status: 400 })
  const backend = resolveNewsletterBackendOr503()
  if (backend instanceof Response) return backend
  // Pass the list-scoped pair: SQLite deletes by memberId, the service client
  // builds the real /lists/:listId/members/:memberId URL (F-IMP — no placeholder).
  const again = requireRecentSignIn(locals)
  if (again) return again
  await backend.deleteMember(listId, memberId)
  return json({ success: true, data: null })
}
