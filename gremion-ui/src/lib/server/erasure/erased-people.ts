// Which of these sign-in ids belong to an erased person. The record is the one an erasure itself leaves: every run
// writes a report under the keyed reference of the person before its first step (orchestrator.ts), and the reports are
// kept. So a run that stopped halfway counts too, as it does for the retained copies (module-karenz/retained/serve.ts).
import type { Sql } from '@gremion/db'
import { subjectRef } from './orchestrator'

export async function erasedSubjects(db: Sql, tenantId: string, subjectIds: readonly string[]): Promise<Set<string>> {
  if (subjectIds.length === 0) return new Set()
  const byRef = new Map(subjectIds.map((id) => [subjectRef(tenantId, id), id]))
  const rows = await db<{ subject_ref: string }[]>`
    SELECT DISTINCT subject_ref FROM erasure_report
     WHERE tenant_id = ${tenantId} AND subject_ref IN ${db([...byRef.keys()])}`
  return new Set(rows.flatMap((r) => byRef.get(r.subject_ref) ?? []))
}
