// What the server loads of the roles and offices pages share. Every list is read through the rights API (which asks who may
// see it); the committees offered for choice are those the members-admin layer says the person reaches.
import { redirect } from '@sveltejs/kit'
import type { RightKey } from '@gremion/rights'
import { reachFor } from '$lib/server/members-admin/scope'
import { listOrgUnits } from '$lib/server/governance/org-units-db'

export interface ManagedUnit {
  id: string
  name: string
}

export async function signedIn(locals: App.Locals): Promise<{ id: string }> {
  const session = await locals.auth()
  const user = session?.user as { id?: string } | undefined
  if (!user?.id) throw redirect(303, '/auth/login')
  return { id: user.id }
}

export async function managedUnits(user: { id: string }, right: RightKey): Promise<{ customerWide: boolean; units: ManagedUnit[] }> {
  const reach = await reachFor(user, right)
  const reached = new Set(reach.units)
  const units = (await listOrgUnits()).filter((u) => reach.customerWide || reached.has(u.id)).map((u) => ({ id: u.id, name: u.name }))
  return { customerWide: reach.customerWide, units }
}

export type ApiRead<T> = { ok: true; data: T; warnings: { code: string; error?: string }[] } | { ok: false; status: number; code: string | null; message: string | null }

/** One GET of the rights API. A refusal carries the API's own code and catalogue text; anything else has none (the page says it failed). */
export async function readApi<T>(fetch: typeof globalThis.fetch, url: string): Promise<ApiRead<T>> {
  const res = await fetch(url)
  const body = (await res.json().catch(() => null)) as { success?: boolean; data?: unknown; code?: unknown; error?: unknown; warnings?: { code: string; error?: string }[] } | null
  if (res.ok && body?.success === true) return { ok: true, data: body.data as T, warnings: body.warnings ?? [] }
  const code = body?.success === false && typeof body.code === 'string' ? body.code : null
  return { ok: false, status: res.status, code, message: code !== null && typeof body?.error === 'string' ? body.error : null }
}
