import type { PageServerLoad } from './$types'
import { sameOriginPath } from '$lib/safe-redirect'

export const load: PageServerLoad = async ({ url }) => {
  // Open-redirect guard, as on /auth/step-up: only a same-origin path after normalisation.
  return { returnTo: sameOriginPath(url.searchParams.get('returnTo')) }
}
