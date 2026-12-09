import type { Actions, PageServerLoad } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { loadDesignateScreen } from '$lib/server/handover/event-screens'
import { addEventGap, designateSignatories } from '$lib/server/handover/events-service'
import { formText, runAction } from '$lib/server/handover/screen-actions'
import { screenLoad } from '$lib/server/handover/track-screens'

// The designation of the signatories of one event: admin only (404 for an event the person cannot see, 403 for a visible
// one they may not designate). The picker rows are outgoing, successor, witness and countersignature. A witness signs
// INSTEAD of a successor, so a witness is only taken when no successor is named, and only together with the person's
// confirmation that there is no successor: that confirmation is recorded as the event's 'no successor' gap, which the
// signing floor asks for. After a signature the designation is closed except for a person who was erased before they
// signed: the page then posts every other row as it is and only that row is changed.
export const load: PageServerLoad = ({ locals, params }) => screenLoad(locals, (user) => loadDesignateScreen(user, params.id))

export const actions: Actions = {
  designate: ({ locals, params, request }) =>
    runAction(locals, 'designate', async (user) => {
      const form = await request.formData()
      const person = (name: string): string => formText(form, name).trim()
      const incoming = person('incoming')
      const witness = incoming === '' ? person('witness') : ''
      const noSuccessor = formText(form, 'noSuccessor') === 'on'
      if (witness !== '' && !noSuccessor) return fail(422, { action: 'designate', error: 'no_successor_required' })

      const signatories = [
        { partyKind: 'outgoing', userId: person('outgoing') },
        ...(incoming === '' ? [] : [{ partyKind: 'incoming', userId: incoming }]),
        ...(witness === '' ? [] : [{ partyKind: 'witness', userId: witness }]),
        ...(person('countersign') === '' ? [] : [{ partyKind: 'countersign', userId: person('countersign') }]),
      ]
      await designateSignatories(user, params.id, { signatories })
      if (witness !== '') await addEventGap(user, params.id, { code: 'no_successor' })
      throw redirect(303, `/handover/events/${params.id}`)
    }),
}
