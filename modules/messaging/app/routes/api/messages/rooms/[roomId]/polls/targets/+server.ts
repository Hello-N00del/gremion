// GET /api/messages/rooms/[roomId]/polls/targets: what a new poll in this room can be set to do with its
// result, and why not, for who has joined the room. Creating the poll asks the same again. Where it can, the
// answer names the committee, which the person is a member of, so that the dialog can say whose calendar it is.
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import type { SessionUser } from '$lib/auth/types'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { meetingTarget } from '$lib/server/messages/poll-actions/target'
import { chatFailure, pollCaller, refuse } from '$lib/server/messages/polls/poll-request'

export const GET: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { roomId } = event.params
  if (!roomId) return refuse(404, 'not_found')

  try {
    const joined = await caller.mc.getJoinedRooms(caller.accessToken)
    if (!joined.includes(roomId)) return refuse(403, 'forbidden')
  } catch (err) {
    return chatFailure(err)
  }

  try {
    const target = await meetingTarget(event.locals.user as SessionUser, roomId)
    const committee = 'refused' in target ? undefined : (await getOrgUnit(target.unitId))?.name
    const meeting = 'refused' in target ? { possible: false, reason: target.refused } : { possible: true, ...(committee ? { committee } : {}) }
    return json({ success: true, data: { meeting } }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error('[messages] checking what a poll may do failed', err instanceof Error ? err.message : String(err))
    return refuse(503, 'unavailable')
  }
}
