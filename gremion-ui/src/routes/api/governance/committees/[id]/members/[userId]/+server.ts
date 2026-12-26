// src/routes/api/governance/committees/[id]/members/[userId]/+server.ts
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { removeMember } from '$lib/server/governance/provisioning/orchestrator'
import { malformedIdResponse } from '$lib/server/governance/route-ids'
import { forbidden, recordAudit, rosterSource, withWarnings, writeFailure } from '$lib/server/governance/committee-route'
import { m } from '$lib/i18n/paraglide/messages.js'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

export const DELETE: RequestHandler = async (event) => {
  const { params, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  if (!(await checkRight(event, user, { right: 'idt.membership.manage', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/[id]/members/[userId]/+server.ts#DELETE:DELETE:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const signInAgain = requireRecentSignIn(locals)
  if (signInAgain) return signInAgain
  let report
  try {
    report = await removeMember(params.id, params.userId)
  } catch (err) {
    // a refusal of the kernel (no right in this committee, a fresh login): the membership stands and nothing else happened
    const failure = writeFailure(err)
    if (failure) return failure
    throw err
  }
  await recordAudit(await rosterSource(), {
    userId: user.id, field: 'member.unplace',
    oldValue: null, newValue: `${params.id}:${params.userId}:${report.overall}`
  })
  // K2#7: a failed or degraded provisioning report is not a success (207 +
  // success:false, as the committee DELETE answers).
  if (report.overall !== 'ok') {
    return json(
      withWarnings({
        success: false,
        error: m['api.memberRemovedButProvisioning'](),
        data: { report },
      }),
      { status: 207 },
    )
  }
  return json(withWarnings({ success: true, data: { report } }))
}
