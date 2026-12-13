import type { PageServerLoad } from './$types'

// hooks.server.ts answers a disabled module's page with this route's HTML under the module's OWN address
// (/content, /handover), so after hydration the browser's address no longer holds the route parameter and
// page.params is empty. The module id therefore travels in the page data, which hydration keeps.
export const load: PageServerLoad = ({ params }) => ({ moduleOffId: params.id ?? '' })
