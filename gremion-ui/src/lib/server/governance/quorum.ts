import { getDb } from '../db'
import { getRunner as genericGetRunner, type PgTransaction, type SqlRunner } from '$lib/server/db/tx'
import { getRollout, type RosterSource } from '../rollout'
import { kernelRosterFacts } from '../roster/read'
import { kernelRosterFactsOn, rosterSourceOn } from '../roster/tx-read'

const getRunner = (tx: PgTransaction | undefined) => genericGetRunner(tx, getDb)

export interface QuorumContext {
  eligibleVotingCount: number
  presentVotingCount: number
  quorate: boolean
}

/**
 * Governance Core INV-5 (quorum gate). Eligible voters = voting members of
 * the protocol's body; present = those with attendance 'present'. Preset rule:
 * quorate iff a strict majority of eligible voting members are present.
 *
 * WHAT IS READ WHERE (the roster moved into the kernel model, user management U11):
 *   - the protocol's body and the attendance: the app tables, on the runner given (the caller's transaction, else the pool);
 *   - the roster (who votes): the roster port, `getRosterFacts(unitId).voting` of kernel mode, i.e. idt.membership.voting
 *     of the memberships live now (idt.is_live), never a grant, never a helper. In `app` mode the legacy table, with
 *     today's single statement.
 * Eligible = the voting subjects; present = those of them with attendance 'present': a present person who does not
 * vote never counts.
 *
 * WITH A CALLER TRANSACTION (publish and the resolution decision call this inside one that holds locks) the kernel model
 * is read ON that transaction (roster/tx-read.ts), and the flag is read fresh on it: no second pool connection is opened
 * while the caller holds one, so a burst of requests cannot wait on each other for connections. Without a transaction the
 * port reads through its own short read-only one.
 */
export async function getQuorumContext(
  protocolId: string,
  tx?: PgTransaction,
): Promise<QuorumContext> {
  const sql = getRunner(tx)
  const source: RosterSource = tx ? await rosterSourceOn(tx) : await getRollout('roster.source')
  const counts = source === 'kernel' ? await kernelQuorumCounts(sql, protocolId, tx) : await appQuorumCounts(sql, protocolId)
  const quorate = counts.eligible > 0 && counts.present * 2 > counts.eligible
  return { eligibleVotingCount: counts.eligible, presentVotingCount: counts.present, quorate }
}

/** `app` branch: today's statement, unchanged (the legacy roster table is the source). */
async function appQuorumCounts(sql: SqlRunner, protocolId: string): Promise<{ eligible: number; present: number }> {
  const rows = await sql<{ eligible: string; present: string }[]>`
    WITH body AS (
      SELECT committee_id FROM protocols WHERE id = ${protocolId}
    ),
    eligible AS (
      SELECT m.user_keycloak_id
      FROM org_unit_members m
      JOIN body ON m.org_unit_id = body.committee_id
      WHERE m.voting = true
    )
    SELECT
      (SELECT count(*) FROM eligible)::text AS eligible,
      (SELECT count(*)
         FROM eligible e
         JOIN protocol_attendance a
           ON a.user_keycloak_id = e.user_keycloak_id
          AND a.protocol_id = ${protocolId}
          AND a.status = 'present')::text AS present
  `
  return { eligible: Number(rows[0]?.eligible ?? 0), present: Number(rows[0]?.present ?? 0) }
}

/** `kernel` branch: the voting subjects from the roster port, the attendance from the app table. */
async function kernelQuorumCounts(sql: SqlRunner, protocolId: string, tx: PgTransaction | undefined): Promise<{ eligible: number; present: number }> {
  const body = await sql<{ committee_id: string }[]>`SELECT committee_id FROM protocols WHERE id = ${protocolId}`
  const unitId = body[0]?.committee_id
  if (!unitId) return { eligible: 0, present: 0 }
  const facts = tx ? await kernelRosterFactsOn(tx, unitId) : await kernelRosterFacts(unitId)
  const voting = [...new Set(facts.voting)]
  if (voting.length === 0) return { eligible: 0, present: 0 }
  const present = await sql<{ n: string }[]>`
    SELECT count(DISTINCT user_keycloak_id)::text AS n FROM protocol_attendance
     WHERE protocol_id = ${protocolId} AND status = 'present' AND user_keycloak_id = ANY(${voting}::text[])`
  return { eligible: voting.length, present: Number(present[0]?.n ?? 0) }
}
