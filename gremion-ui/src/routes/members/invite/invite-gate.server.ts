// What the two invite pages ask before they load anything: signed in, the roster in the kernel (before that they are not
// served), and the invite right in at least one committee or for the whole organisation. There is no old gate.
import { redirect } from '@sveltejs/kit'
import { requireRight } from '$lib/rights/check'
import { getRollout } from '$lib/server/rollout'
import type { Role } from '$lib/auth/types'

export async function inviteGate(locals: App.Locals, site: 'page:members/invite' | 'page:members/pending'): Promise<{ id: string }> {
  const session = await locals.auth()
  const user = session?.user as { id?: string; roles?: Role[] } | undefined
  if (!user?.id) throw redirect(303, '/auth/login')
  if ((await getRollout('roster.source')) !== 'kernel') throw redirect(303, '/members')
  await requireRight({ locals }, { id: user.id, roles: user.roles ?? [] }, { right: 'idt.invite.send', scope: 'any-unit', site, module: 'kernel' })
  return { id: user.id }
}
