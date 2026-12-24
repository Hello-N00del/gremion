// The vote of a member (user management, U17; statute-bound): PATCH memberships/[id]/voting `{ voting, basis? }`.
//
// The right is `idt.membership.manage` for the committee the membership belongs to, resolved on the server from the id (a membership of another committee
// and one nobody has are the same refusal). The kernel decides the rest: who may give the vote (an admin never gives it to themselves: self_grant), that
// a basis is named where the model asks for one (basis_required), that a type that cannot vote cannot be given the vote (voting_not_allowed). The kernel's
// `changeId` (the roster ledger row of this statute-bound change) goes into the audit value, so the entry and the ledger name each other.
import { z } from 'zod'
import type { Written } from '$lib/server/roster/kernel-writes'
import { ACT_RIGHTS } from './act-rights'
import { failure, success } from './errors'
import { commit, refuse, type Entered } from './flow'
import { authorise, locateMembership, scopeIdOf } from './scope'

type Ev = Parameters<typeof authorise>[0]

export const basisSchema = z
  .object({ kind: z.enum(['election', 'decision', 'paper']), ref: z.string().uuid().optional(), note: z.string().max(500).optional() })
  .strict()

const schema = z.object({ voting: z.boolean(), basis: basisSchema.optional() }).strict()

export async function setVotingFlow(site: string, e: Entered, event: Ev, membershipId: string, raw: Record<string, unknown>): Promise<Response> {
  const located = await locateMembership(membershipId)
  const denied = await authorise(event, e.user, ACT_RIGHTS.vote, located.scope, site)
  const parsed = schema.safeParse(raw)
  if (denied !== null) return refuse(e, 'member.voting.set', denied, located.row ? [located.row.membershipId] : [], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const m = located.row!
  const { voting, basis } = parsed.data
  const out = await commit<Written>({
    actor: e.actor,
    field: 'member.voting.set',
    scopeId: await scopeIdOf(located.scope),
    refusedParts: [m.membershipId, voting ? 'true' : 'false'],
    write: (kw) => kw.correctMembership(m.membershipId, { voting, ...(basis ? { basis } : {}) }),
    parts: (w) => [w.id, voting ? 'true' : 'false', w.changeId ?? 'none'],
  })
  if (!out.ok) return out.response
  return success({ id: out.value.id, voting, rowVersion: out.value.rowVersion, changeId: out.value.changeId ?? null }, out.warnings)
}
