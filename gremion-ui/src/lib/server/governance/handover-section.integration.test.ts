// minutesHandoverSection against a real Postgres: the statements themselves (the open and passed predicates, the
// term window, the unit filter) and the visibility rule, as the real schema evaluates them. handover-section.test.ts
// pins the mapping and the rule with a stand-in. The unit filter is enforced twice, in the statement and again in
// code, and the stand-in test proves the second; so a test of the whole answer cannot see the statement's own filter
// failing alone.
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { getDb } from '../db'
import { createOrgUnit } from './org-units-db'
import { createProtocol } from '../protocols/protocol-db'
import { minutesHandoverSection } from './handover-section'

type Visibility = 'all_members' | 'committee_only'

async function unit(name: string, visibility: Visibility = 'all_members'): Promise<string> {
  const u = await createOrgUnit({
    name, description: null, parentId: null, kind: 'council', visibility, wantsMatrixRoom: false, wantsNextcloudFolder: false,
  })
  // the default actor of titles() sits on every unit: drafts go to the roster and the governance admins only
  await getDb()`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type) VALUES (${u.id}, 'member-0', 'elected')`
  return u.id
}

async function protocol(committeeId: string, title: string, meetingDate: string, status: 'draft' | 'published' = 'published'): Promise<string> {
  const p = await createProtocol({ committeeId, meetingDate, title, createdBy: 'chair-0' })
  if (status !== 'draft') await getDb()`UPDATE protocols SET status = ${status} WHERE id = ${p.id}`
  return p.id
}

async function actionItem(protocolId: string, text: string, completed = false, dueDate: string | null = null): Promise<void> {
  await getDb()`INSERT INTO protocol_action_items (protocol_id, text, completed, due_date, assignee_keycloak_id)
                VALUES (${protocolId}, ${text}, ${completed}, ${dueDate}, 'user-bob')`
}

let seq = 0
async function resolution(protocolId: string, text: string, result: 'passed' | 'rejected' | 'withdrawn' = 'passed'): Promise<void> {
  seq += 1
  await getDb()`INSERT INTO protocol_resolutions (protocol_id, sequence_nr, text, result) VALUES (${protocolId}, ${seq}, ${text}, ${result})`
}

const AT = '2026-12-06'
const titles = async (ids: string[], actor = 'member-0', roles: string[] = ['member']) => {
  const [open, resolutions] = await minutesHandoverSection({ orgUnitIds: ids, at: AT, actorUserId: actor, actorRoles: roles })
  return { open: open!.items.map((i) => i.title).toSorted(), resolutions: resolutions!.items.map((i) => i.title).toSorted(), raw: [open!, resolutions!] }
}

describe('minutesHandoverSection on Postgres', () => {
  beforeEach(async () => {
    seq = 0
    await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
  })

  // Leave the shared integration database as found: the suite runs one file at a time against ONE database, and a
  // protocols row left behind makes a later file's `DELETE FROM org_units` violate protocols_committee_id_fkey.
  afterAll(async () => {
    await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
  })

  it('returns the open action items and the passed resolutions of the requested unit only', async () => {
    const a = await unit('Gremium A')
    const b = await unit('Gremium B')
    const pa = await protocol(a, 'Sitzung A', '2026-10-01')
    const pb = await protocol(b, 'Sitzung B', '2026-10-01')
    await actionItem(pa, 'A offen')
    await actionItem(pa, 'A erledigt', true)
    await actionItem(pb, 'B offen')
    await resolution(pa, 'A beschlossen')
    await resolution(pa, 'A abgelehnt', 'rejected')
    await resolution(pb, 'B beschlossen')
    const r = await titles([a])
    expect(r.open).toEqual(['A offen'])
    expect(r.resolutions).toEqual(['A beschlossen'])
    expect((await titles([a, b])).open).toEqual(['A offen', 'B offen'])
    expect(await titles([])).toMatchObject({ open: [], resolutions: [] })
  })

  it('counts resolutions of the term only: from twelve months before the date up to the date', async () => {
    const a = await unit('Gremium A')
    await resolution(await protocol(a, 'Alt', '2025-11-30'), 'zu alt')
    await resolution(await protocol(a, 'Im Zeitraum', '2025-12-06'), 'am Anfang')
    await resolution(await protocol(a, 'Heute', '2026-12-06'), 'am Ende')
    await resolution(await protocol(a, 'Spaeter', '2026-12-07'), 'zu spaet')
    expect((await titles([a])).resolutions).toEqual(['am Anfang', 'am Ende'])
    const [, narrowed] = await minutesHandoverSection({ orgUnitIds: [a], at: AT, actorUserId: 'member-0', actorRoles: ['member'], termFrom: '2026-06-01' })
    expect(narrowed!.items.map((i) => i.title)).toEqual(['am Ende'])
  })

  it('lists passed resolutions of published protocols only: a draft or submitted protocol contributes none, its action items stay listed', async () => {
    const a = await unit('Gremium A')
    const published = await protocol(a, 'Veroeffentlicht', '2026-10-01', 'published')
    const draft = await protocol(a, 'Entwurf', '2026-10-02', 'draft')
    const submitted = await protocol(a, 'Eingereicht', '2026-10-03', 'submitted' as never)
    await resolution(published, 'aus dem veroeffentlichten Protokoll')
    await resolution(draft, 'aus dem Entwurf')
    await resolution(submitted, 'aus dem eingereichten Protokoll')
    await actionItem(draft, 'offen im Entwurf')
    const r = await titles([a])
    expect(r.resolutions).toEqual(['aus dem veroeffentlichten Protokoll'])
    expect(r.open).toEqual(['offen im Entwurf'])
  })

  it('shows a committee-only draft to a member of the unit and to an admin, and refuses everybody else', async () => {
    const closed = await unit('Geschlossen', 'committee_only')
    await actionItem(await protocol(closed, 'Entwurf', '2026-11-01', 'draft'), 'intern offen')
    await getDb()`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type) VALUES (${closed}, 'insider-0', 'elected')`
    expect((await titles([closed], 'insider-0')).open).toEqual(['intern offen'])
    expect((await titles([closed], 'admin-0', ['council-admin'])).open).toEqual(['intern offen'])
    await expect(titles([closed], 'stranger-0')).rejects.toThrow(/may not read the minutes/)
    await expect(titles([closed], 'stranger-0', [])).rejects.toThrow(/may not read the minutes/)
  })

  it('refuses a stranger of a closed unit the same way whether or not the unit holds anything', async () => {
    const closed = await unit('Geschlossen', 'committee_only')
    await expect(titles([closed], 'stranger-0')).rejects.toThrow(/may not read the minutes/)
    await actionItem(await protocol(closed, 'Entwurf', '2026-11-01', 'draft'), 'intern offen')
    await expect(titles([closed], 'stranger-0')).rejects.toThrow(/may not read the minutes/)
  })

  it('shows an all-members unit in full to its roster, and refuses a guest or a member of the realm who is not on it', async () => {
    const a = await unit('Gremium A')
    await actionItem(await protocol(a, 'Entwurf', '2026-11-01', 'draft'), 'aus dem Entwurf')
    await actionItem(await protocol(a, 'Veroeffentlicht', '2026-11-02'), 'aus dem Protokoll')
    await expect(titles([a], 'guest-0', ['guest'])).rejects.toThrow(/may not read the minutes/)
    await expect(titles([a], 'stranger-0')).rejects.toThrow(/may not read the minutes/)
    expect((await titles([a])).open).toEqual(['aus dem Entwurf', 'aus dem Protokoll'])
  })

  it('reports the due date, assignee id and the real count', async () => {
    const a = await unit('Gremium A')
    await actionItem(await protocol(a, 'Sitzung', '2026-10-01'), 'Mit Frist', false, '2027-01-31')
    const { raw } = await titles([a])
    expect(raw[0]!.items[0]).toMatchObject({ title: 'Mit Frist', dueDate: '2027-01-31', assignee: 'user-bob' })
    expect(raw[0]).toMatchObject({ totalCount: 1, truncated: false })
  })
})
