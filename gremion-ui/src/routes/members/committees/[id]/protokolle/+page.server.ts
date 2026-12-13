import { error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { requireCommitteeId } from '$lib/server/governance/route-ids'
import { resolveTenantProtocolDocumentPort } from '$lib/server/protocols/document-port'
import { m } from '$lib/i18n/paraglide/messages.js'

export const load: PageServerLoad = async ({ params, fetch, locals }) => {
  const user = locals.user
  if (!user) throw error(401, 'Unauthenticated')

  requireCommitteeId(params.id)

  const res = await fetch(`/api/protocols?committeeId=${params.id}`)
  if (!res.ok) throw error(res.status, m['members.minutesCouldNotBe']())
  const { protocols } = await res.json()
  // The public PDF of a published record comes from the document service, which this customer may not be
  // served (the download route then answers 404). Only a switch that is known to be off counts: a state that
  // could not be read says nothing, so the list never claims a copy is missing that may be there.
  const documents = await resolveTenantProtocolDocumentPort(locals)
  return { protocols, committeeId: params.id, publicCopyServed: documents.kind !== 'off' }
}
