import { redirect } from '@sveltejs/kit'
import { generateVerarbeitungsverzeichnis } from '$lib/server/verarbeitungsverzeichnis'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ parent }) => {
  const { isITAdmin, config } = await parent()
  if (!isITAdmin || !config) redirect(302, '/settings')
  // "Datenschutz" in the top bar leads to that section, not to its old address above this view.
  return { document: generateVerarbeitungsverzeichnis(config), crumbLinks: { '/settings/compliance': '/settings/datenschutz' } }
}
