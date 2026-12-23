import type { RequestHandler } from './$types'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'
import { setMemberRoleFlow } from '$lib/server/members-admin/groups'

// User management (U17, amendment A14): PATCH /api/rights/groups/[unitId]/member-role `{ memberRoleKey }`: what an ordinary member of this group may do. null (the
// member bundle), `member`, `helper`, `initiative_member`, or an active role of this group. Groups only; needs idt.role.manage in the group.
export const PATCH: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => setMemberRoleFlow('gremion-ui/src/routes/api/rights/groups/[unitId]/member-role/+server.ts#PATCH:PATCH:1', e, event, event.params.unitId, body))
}
