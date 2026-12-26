// The audit intake of the calendar, content and newsletter services: one outbox row per call
// (lib/server/events/leaf-audit.ts says what it becomes and what the statuses mean).
//
// The element-0 resolver has already selected the customer from x-tenant-id, authenticated with the secret of the
// service the path names (tenant/leaf-trust.ts), so `locals.tenant` IS the sender's customer. The same secret is
// checked here again, constant-time, and each path accepts its own service's secret only.
//
// Public in hooks.server.ts PUBLIC_PATHS.
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { takeLeafAuditRow, type Leaf } from '$lib/server/events/leaf-audit'
import { constantTimeEqual } from '$lib/server/internal-fetch'
import { LEAF_CALLBACK_ROUTES } from '$lib/server/tenant/leaf-trust'

const answer = (status: number) => json({ success: status === 200 }, { status })

export const POST: RequestHandler = async ({ params, request, locals }) => {
  const secretName = LEAF_CALLBACK_ROUTES[`/api/internal/leaf-audit/${params.leaf}`]
  if (secretName === undefined) return answer(404)
  const supplied = request.headers.get('x-internal-auth')
  const expected = process.env[secretName]
  if (!expected || !supplied || !constantTimeEqual(supplied, expected)) return answer(401)
  // A call from inside the network that names no customer reaches the handler without one.
  if (!locals.tenant) return answer(404)

  // Not parseJsonBody: its 415 would make the sender stop instead of going on with its next row.
  const body: unknown = await request.json().catch(() => null)
  return answer(await takeLeafAuditRow(params.leaf as Leaf, locals.tenant.id, body))
}
