import { redirect } from '@sveltejs/kit'
import { generateLoeschkonzept } from '$lib/server/loeschkonzept'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ parent }) => {
  const { isITAdmin, config } = await parent()
  if (!isITAdmin || !config) redirect(302, '/settings')
  // "Datenschutz" in the top bar leads to that section, not to its old address above this view.
  return { document: generateLoeschkonzept(config), crumbLinks: { '/settings/compliance': '/settings/datenschutz' } }
}
