import type { Actions, PageServerLoad } from './$types'
import { redirect } from '@sveltejs/kit'
import { EventsServiceError } from '$lib/server/handover/backend/events-client'
import { loadEventScreen } from '$lib/server/handover/event-screens'
import {
  addEventGap,
  answerQuestion,
  askQuestion,
  completeEventStep,
  finishEventService,
  refreshEventContributions,
  signEventService,
  transitionEvent,
} from '$lib/server/handover/events-service'
import { formOptional, formText, runAction } from '$lib/server/handover/screen-actions'
import { screenLoad } from '$lib/server/handover/track-screens'

// The event page. The load answers 404 for an event the person cannot see (the service decides, never this page). The
// actions go through the same services as the JSON routes; a refusal comes back as fail(status, { error: <code> }) and
// the page shows the catalogue text of the code. Signing without a fresh step-up sends the person to the step-up and
// back to THIS page: only the path is in the address, never what they typed.
export const load: PageServerLoad = ({ locals, params }) => screenLoad(locals, (user) => loadEventScreen(user, params.id))

const done = (action: string) => ({ done: action })

export const actions: Actions = {
  transition: ({ locals, params, request }) =>
    runAction(locals, 'transition', async (user) => {
      const form = await request.formData()
      await transitionEvent(user, params.id, { to: formText(form, 'to') })
      return done('transition')
    }),

  addGap: ({ locals, params, request }) =>
    runAction(locals, 'addGap', async (user) => {
      const form = await request.formData()
      const sectionId = formOptional(form, 'sectionId')
      const stepKey = formOptional(form, 'stepKey')
      const note = formOptional(form, 'note')
      await addEventGap(user, params.id, { ...(sectionId ? { sectionId } : {}), ...(stepKey ? { stepKey } : {}), code: formText(form, 'code'), ...(note ? { note } : {}) })
      return done('addGap')
    }),

  completeStep: ({ locals, params, request }) =>
    runAction(locals, 'completeStep', async (user) => {
      const form = await request.formData()
      await completeEventStep(user, params.id, { stepKey: formText(form, 'stepKey') })
      return done('completeStep')
    }),

  ask: ({ locals, params, request }) =>
    runAction(locals, 'ask', async (user) => {
      const form = await request.formData()
      await askQuestion(user, params.id, { question: formText(form, 'question') })
      return done('ask')
    }),

  answer: ({ locals, params, request }) =>
    runAction(locals, 'answer', async (user) => {
      const form = await request.formData()
      await answerQuestion(user, params.id, { questionId: formText(form, 'questionId'), answer: formText(form, 'answer') })
      return done('answer')
    }),

  refresh: ({ locals, params }) =>
    runAction(locals, 'refresh', async (user) => {
      await refreshEventContributions(user, params.id)
      return done('refresh')
    }),

  sign: ({ locals, params, request }) =>
    runAction(locals, 'sign', async (user) => {
      const form = await request.formData()
      try {
        await signEventService(user, params.id, { signatoryId: formText(form, 'signatoryId'), capacity: formText(form, 'capacity') })
      } catch (err) {
        if (err instanceof EventsServiceError && err.code === 'STEP_UP_REQUIRED') {
          throw redirect(303, `/auth/step-up?returnTo=${encodeURIComponent(`/handover/events/${params.id}`)}`)
        }
        throw err
      }
      return done('sign')
    }),

  finish: ({ locals, params }) =>
    runAction(locals, 'finish', async (user) => {
      await finishEventService(user, params.id)
      return done('finish')
    }),
}
