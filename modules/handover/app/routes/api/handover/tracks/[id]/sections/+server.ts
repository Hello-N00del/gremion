import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { createSection, listSections, saveSection, TracksServiceError } from '$lib/server/handover/tracks-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// GET /api/handover/tracks/[id]/sections: the playbook. 404 not_found for a track the person cannot see.
export const GET: RequestHandler = ({ locals, params }) =>
  tracksRoute(locals, async (user) => {
    const sections = await listSections(user, params.id)
    return sections ? json({ data: sections }) : json({ error: 'not_found' }, { status: 404 })
  })

// POST /api/handover/tracks/[id]/sections: adds a section. Members of a unit the track is bound to add guided
// and free sections; module sections and "required" are the admin's.
export const POST: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await createSection(user, params.id, await readJsonBody(request)) }, { status: 201 }))

// PATCH /api/handover/tracks/[id]/sections: saves one section, named by `sectionId` in the body next to what
// changes ({ sectionId, title?, body? }; admin: also required, sortOrder). A text that looks like a secret is
// 422 looks_like_secret with its reason: the playbook records where a thing is kept, not the thing.
export const PATCH: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => {
    const input = await readJsonBody(request)
    const record = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined
    const sectionId = record?.sectionId
    if (!record || typeof sectionId !== 'string' || sectionId === '') throw new TracksServiceError(422, 'invalid_input', { field: 'sectionId' })
    const { sectionId: _named, ...patch } = record
    return json({ data: await saveSection(user, params.id, sectionId, patch) })
  })
