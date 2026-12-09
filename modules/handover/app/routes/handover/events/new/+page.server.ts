import type { Actions, PageServerLoad } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { loadStartScreen } from '$lib/server/handover/event-screens'
import { createEvent } from '$lib/server/handover/events-service'
import { formOptional, formText, runAction } from '$lib/server/handover/screen-actions'
import { screenLoad } from '$lib/server/handover/track-screens'

// Starting a handover: install admin only (the operator's decision: only admins start one and name the signatories;
// the proposals show as a badge for admins, no mail, no notification). The load lists the turnover proposals and the
// tracks; the action creates the event from a proposal (its fields come as hidden inputs) or by hand. The successor is
// optional: a handover can start without one and name them later. Names the form does not send are read from the
// identity provider by the service.
export const load: PageServerLoad = ({ locals }) => screenLoad(locals, (user) => loadStartScreen(user))

export const actions: Actions = {
  create: ({ locals, request }) =>
    runAction(locals, 'create', async (user) => {
      const form = await request.formData()
      const trackId = formText(form, 'trackId').trim()
      const outgoingUserId = formText(form, 'outgoingUserId').trim()
      if (trackId === '' || outgoingUserId === '') return fail(422, { action: 'create', error: 'invalid_input' })
      const incomingUserId = formOptional(form, 'incomingUserId')
      const event = await createEvent(user, {
        trackId,
        outgoingUserId,
        ...(formOptional(form, 'outgoingName') ? { outgoingName: formOptional(form, 'outgoingName') } : {}),
        incomingUserId: incomingUserId ?? null,
        ...(incomingUserId && formOptional(form, 'incomingName') ? { incomingName: formOptional(form, 'incomingName') } : {}),
        termEnd: formOptional(form, 'termEnd') ?? null,
      })
      throw redirect(303, `/handover/events/${event.id}`)
    }),
}
