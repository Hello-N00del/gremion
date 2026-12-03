// The record of who submitted a protocol and who approved it, against REAL Postgres: the
// status change stamps the person and the time in the same UPDATE, and nothing else touches
// the two pairs of columns. The columns come from migration 0067.

import { describe, it, expect, beforeEach } from 'vitest'
import { getDb } from '$lib/server/db'
import { createOrgUnit } from '../governance/org-units-db'
import {
  createProtocol, getProtocol, setProtocolStatus, isVotingMemberOfBody,
  withdrawSubmission, deleteProtocol, updateProtocol, addResolution,
} from './protocol-db'
import { ProtocolStatusChangedError } from './protocol-status-changed'

async function seed() {
  const unit = await createOrgUnit({
    name: 'Rat', description: null, parentId: null, kind: 'council',
    visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false,
  })
  const protocol = await createProtocol({
    committeeId: unit.id, meetingDate: '2026-06-21', title: 'Sitzung', createdBy: 'author-1',
  })
  return { unit, protocol }
}

describe('protocol approval record (real Postgres)', () => {
  beforeEach(async () => {
    await getDb()`TRUNCATE protocols, org_units CASCADE`
  })

  it('starts with nobody recorded', async () => {
    const { protocol } = await seed()
    expect(protocol.submitted_by).toBeNull()
    expect(protocol.submitted_at).toBeNull()
    expect(protocol.approved_by).toBeNull()
    expect(protocol.approved_at).toBeNull()
  })

  it('records the submitter with the time, and leaves the approver empty', async () => {
    const { protocol } = await seed()
    const submitted = await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    expect(submitted.status).toBe('submitted')
    expect(submitted.submitted_by).toBe('user-a')
    expect(submitted.submitted_at).not.toBeNull()
    expect(submitted.approved_by).toBeNull()
    expect(submitted.approved_at).toBeNull()
  })

  it('records the approver on publish without touching the submitter', async () => {
    const { protocol } = await seed()
    const submitted = await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    const published = await setProtocolStatus(protocol.id, 'published', { actorId: 'user-b' })
    expect(published.status).toBe('published')
    expect(published.approved_by).toBe('user-b')
    expect(published.approved_at).not.toBeNull()
    expect(published.submitted_by).toBe('user-a')
    expect(new Date(published.submitted_at as string).getTime()).toBe(new Date(submitted.submitted_at as string).getTime())
    expect((await getProtocol(protocol.id))?.approved_by).toBe('user-b')
  })

  it('records nobody when the change names no actor (seeds)', async () => {
    const { protocol } = await seed()
    await setProtocolStatus(protocol.id, 'submitted')
    const published = await setProtocolStatus(protocol.id, 'published')
    expect(published.submitted_by).toBeNull()
    expect(published.approved_by).toBeNull()
  })

  it('counts a voting member of the body and not a non-voting one or an outsider', async () => {
    const { unit } = await seed()
    const sql = getDb()
    await sql`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type, voting)
              VALUES (${unit.id}, 'voter', 'elected', true), (${unit.id}, 'advisor', 'unelected', false)`
    expect(await isVotingMemberOfBody(unit.id, 'voter')).toBe(true)
    expect(await isVotingMemberOfBody(unit.id, 'advisor')).toBe(false)
    expect(await isVotingMemberOfBody(unit.id, 'outsider')).toBe(false)
  })
})

// Withdrawing a submission and deleting a draft, against REAL Postgres: the statements carry the
// guards, so what the unit tests read from the SQL text is proven here on rows.
// audit_log.user_id is a uuid (a Keycloak id), so the withdrawer is one here too.
const WITHDRAWER = '0198a7a0-0000-7000-8000-00000000b001'

describe('withdraw a submission and delete a draft (real Postgres)', () => {
  beforeEach(async () => {
    await getDb()`TRUNCATE protocols, org_units CASCADE`
  })

  // The audit log is append-only and survives the truncate above: look at this protocol's entries only.
  const auditRows = (protocolId: string) =>
    getDb()<{ user_id: string; new_value: string }[]>`
      SELECT user_id, new_value FROM audit_log
      WHERE field = 'protocol.submission_withdrawn' AND new_value::jsonb->>'protocolId' = ${protocolId}
      ORDER BY id`

  it('takes a submitted protocol back to a draft, clears both columns and keeps the record in the audit log', async () => {
    const { protocol } = await seed()
    const submitted = await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    const withdrawn = await withdrawSubmission(protocol.id, WITHDRAWER)
    expect(withdrawn?.status).toBe('draft')
    expect(withdrawn?.submitted_by).toBeNull()
    expect(withdrawn?.submitted_at).toBeNull()
    expect((await getProtocol(protocol.id))?.status).toBe('draft')
    const audit = await auditRows(protocol.id)
    expect(audit).toHaveLength(1)
    expect(audit[0].user_id).toBe(WITHDRAWER)
    expect(JSON.parse(audit[0].new_value)).toMatchObject({ protocolId: protocol.id, submittedBy: 'user-a' })
    expect(new Date(JSON.parse(audit[0].new_value).submittedAt).getTime()).toBe(
      new Date(submitted.submitted_at as string).getTime(),
    )
  })

  it('refuses a draft and a published protocol: nothing changes, nothing is audited', async () => {
    const { protocol } = await seed()
    expect(await withdrawSubmission(protocol.id, WITHDRAWER)).toBeNull()
    await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    await setProtocolStatus(protocol.id, 'published', { actorId: 'user-c' })
    expect(await withdrawSubmission(protocol.id, WITHDRAWER)).toBeNull()
    const after = await getProtocol(protocol.id)
    expect(after?.status).toBe('published')
    expect(after?.submitted_by).toBe('user-a')
    expect(after?.approved_by).toBe('user-c')
    expect(await auditRows(protocol.id)).toHaveLength(0)
  })

  it('a publish that holds the row wins over a withdraw that arrives meanwhile', async () => {
    const { protocol } = await seed()
    await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    let withdraw: Promise<unknown> = Promise.resolve()
    await getDb().begin(async (tx) => {
      // the publish transaction's first write locks the row ...
      await updateProtocol(protocol.id, { bodyHtml: '<p>Text</p>' }, { tx, allowPublished: true })
      // ... the withdraw starts now and has to wait for it
      withdraw = withdrawSubmission(protocol.id, WITHDRAWER)
      await new Promise((r) => setTimeout(r, 300))
      await setProtocolStatus(protocol.id, 'published', { tx, actorId: 'user-c', expectFrom: 'submitted' })
    })
    expect(await withdraw).toBeNull()
    expect((await getProtocol(protocol.id))?.status).toBe('published')
    expect(await auditRows(protocol.id)).toHaveLength(0)
  })

  it('a publish that starts after the withdraw is refused, not published as a draft', async () => {
    const { protocol } = await seed()
    await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    await withdrawSubmission(protocol.id, WITHDRAWER)
    await expect(
      getDb().begin(async (tx) => {
        await updateProtocol(protocol.id, { bodyHtml: '<p>Text</p>' }, { tx, allowPublished: true })
        await setProtocolStatus(protocol.id, 'published', { tx, actorId: 'user-c', expectFrom: 'submitted' })
      }),
    ).rejects.toBeInstanceOf(ProtocolStatusChangedError)
    expect((await getProtocol(protocol.id))?.status).toBe('draft')
  })

  it('a publish that read one submission is refused when the record was withdrawn and submitted again meanwhile', async () => {
    const { protocol } = await seed()
    const first = await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    const seen = { submittedBy: first.submitted_by, submittedAt: first.submitted_at }
    // the withdraw and the new submission land after the publish route read the record
    await withdrawSubmission(protocol.id, WITHDRAWER)
    await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-b' })
    await expect(
      getDb().begin(async (tx) => {
        await updateProtocol(protocol.id, { bodyHtml: '<p>Text</p>' }, { tx, allowPublished: true })
        await setProtocolStatus(protocol.id, 'published', {
          tx, actorId: 'user-b', expectFrom: 'submitted', expectSubmission: seen,
        })
      }),
    ).rejects.toBeInstanceOf(ProtocolStatusChangedError)
    const after = await getProtocol(protocol.id)
    expect(after?.status).toBe('submitted')
    expect(after?.submitted_by).toBe('user-b')
    expect(after?.approved_by).toBeNull()
  })

  it('a publish of the submission it read goes through', async () => {
    const { protocol } = await seed()
    const first = await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    const published = await getDb().begin(async (tx) => {
      await updateProtocol(protocol.id, { bodyHtml: '<p>Text</p>' }, { tx, allowPublished: true })
      return setProtocolStatus(protocol.id, 'published', {
        tx, actorId: 'user-b', expectFrom: 'submitted',
        expectSubmission: { submittedBy: first.submitted_by, submittedAt: first.submitted_at },
      })
    })
    expect(published.status).toBe('published')
    expect(published.approved_by).toBe('user-b')
  })

  it('deletes a draft with its resolutions, and refuses a submitted and a published protocol', async () => {
    const { protocol } = await seed()
    await addResolution(protocol.id, {
      text: 'Antrag', votesYes: 2, votesNo: 0, votesAbstain: 0, result: 'passed', requiredMajority: 'simple',
    })
    await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    await expect(deleteProtocol(protocol.id, { draftOnly: true })).rejects.toThrow(/not found or is published/)
    expect(await getProtocol(protocol.id)).not.toBeNull()
    await withdrawSubmission(protocol.id, WITHDRAWER)
    await deleteProtocol(protocol.id, { draftOnly: true })
    expect(await getProtocol(protocol.id)).toBeNull()
    const [left] = await getDb()<{ n: number }[]>`
      SELECT count(*)::int AS n FROM protocol_resolutions WHERE protocol_id = ${protocol.id}`
    expect(left.n).toBe(0)
  })

  it('never deletes a published protocol, even with the draft-only flag left out', async () => {
    const { protocol } = await seed()
    await setProtocolStatus(protocol.id, 'submitted', { actorId: 'user-a' })
    await setProtocolStatus(protocol.id, 'published', { actorId: 'user-c' })
    await expect(deleteProtocol(protocol.id)).rejects.toThrow(/not found or is published/)
    await expect(deleteProtocol(protocol.id, { draftOnly: true })).rejects.toThrow(/not found or is published/)
    expect(await getProtocol(protocol.id)).not.toBeNull()
  })
})
