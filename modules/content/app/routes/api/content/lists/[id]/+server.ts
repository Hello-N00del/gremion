// DELETE /api/content/lists/[id] — delete a content mailing list (cascades its
// members + post_recipient links). Gated by `content.author`.
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { requireContentAuthor } from '$lib/server/content/route-auth'
import { resolveContentBackendOr503 } from '$lib/server/content/backend/resolve'
import { requireContentId } from '$lib/server/content/ids'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

export const DELETE: RequestHandler = async (event) => {
  requireContentAuthor(event.locals.user)
  const listId = requireContentId(event.params.id) // F1-FIX-07 H08
  const resolved = resolveContentBackendOr503()
  if (resolved instanceof Response) return resolved
  const backend = resolved
  const again = requireRecentSignIn(event.locals)
  if (again) return again
  await backend.deleteMailingList(listId)
  return json({ ok: true })
}
