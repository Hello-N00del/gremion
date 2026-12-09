import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { setBindings } from '$lib/server/handover/tracks-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// PUT /api/handover/tracks/[id]/bindings: replaces the offices the track is for ({ bindings: [{ kind: 'role',
// roleId } | { kind: 'org_unit', orgUnitId }] }). A role is stored with the org unit it sits in. Install admin
// only; a duplicate binding is 409 binding_exists and leaves the old set.
export const PUT: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await setBindings(user, params.id, await readJsonBody(request)) }))
