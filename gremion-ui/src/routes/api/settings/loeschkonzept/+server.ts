import { json } from '@sveltejs/kit'
import { readConfig, writeConfig } from '$lib/server/config'
import { configUnreadableResponse } from '$lib/server/config-unreadable-response'
import { generateLoeschkonzept } from '$lib/server/loeschkonzept'
import { Role, type SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { z } from 'zod'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async (event) => {
  const { locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: 'gremion-ui/src/routes/api/settings/loeschkonzept/+server.ts#GET:GET:1', module: 'kernel' }))) {
    return json({ success: false, error: 'Forbidden' }, { status: 403 })
  }
  const config = readConfig()
  const document = generateLoeschkonzept(config)
  return json({ success: true, data: { document } })
}

const compliancePatchSchema = z.object({
  dpo_name: z.string().max(200).optional(),
  // The form sends every key; an empty DPO e-mail is a valid "not set" (K2#3).
  dpo_email: z.union([z.string().email().max(200), z.literal('')]).optional(),
  controller_name: z.string().max(200).optional(),
  controller_address: z.string().max(500).optional(),
  purpose_description: z.string().max(2000).optional(),
})

export const PATCH: RequestHandler = async (event) => {
  const { request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: 'gremion-ui/src/routes/api/settings/loeschkonzept/+server.ts#PATCH:PATCH:1', module: 'kernel' }))) {
    return json({ success: false, error: 'Forbidden' }, { status: 403 })
  }
  const body = await request.json()
  const parsed = compliancePatchSchema.safeParse(body)
  if (!parsed.success) {
    return json({ success: false, error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 })
  }
  try {
    const updated = writeConfig({ compliance: parsed.data })
    const document = generateLoeschkonzept(updated)
    return json({ success: true, data: { document } })
  } catch (err) {
    const refused = configUnreadableResponse(err)
    if (refused) return refused
    throw err
  }
}
