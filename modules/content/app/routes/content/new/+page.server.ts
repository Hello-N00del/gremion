// Content Engine — create a post, then redirect into its editor.
//
// The page renders a single title field; the `create` action requires the
// content.author capability (mirroring POST /api/content/posts), calls
// content-db.createPost (which generates a unique slug and inserts the 3
// channel rows via ensureChannels), then redirects to /content/[id]/edit.
import type { PageServerLoad, Actions } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { requireContentAuthor } from '$lib/server/content/route-auth'
import { resolveContentBackendForPage } from '$lib/server/content/backend/resolve'
import { m } from '$lib/i18n/paraglide/messages.js'

export const load: PageServerLoad = async ({ locals }) => {
  // Only show the form to users who may actually author.
  requireContentAuthor(locals.user)
  return {}
}

export const actions: Actions = {
  create: async ({ request, locals }) => {
    const user = requireContentAuthor(locals.user)

    const form = await request.formData()
    const rawTitle = form.get('title')
    // FormData.get() types as `string | File | null`; a client posting a
    // File under 'title' must be refused, never coerced to '[object File]'
    // and persisted as the post title.
    if (typeof rawTitle !== 'string') return fail(400, { error: m['content.titleRequired'](), title: '' })
    const title = rawTitle.trim()
    if (!title) return fail(400, { error: m['content.titleRequired'](), title })

    const backend = resolveContentBackendForPage()
    const post = await backend.createPost({ title, created_by: user.id })
    throw redirect(303, `/content/${post.id}/edit`)
  },
}
