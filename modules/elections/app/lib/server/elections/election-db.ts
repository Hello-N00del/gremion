import { getDb } from '../db'
import { getRollout } from '../rollout'
import { kernelOrgUnitIdsForUser } from '../roster/read'

export interface CommitteeElection {
  readonly id: string
  readonly helios_uuid: string
  readonly org_unit_id: string
  readonly created_by: string
  readonly calendar_linked: boolean
  readonly created_at: Date
  readonly archived_at: Date | null
}

export interface InsertElectionDto {
  heliosUuid: string
  orgUnitId: string
  createdBy: string
  calendarLinked: boolean
}

export const ElectionDb = {
  async insert(dto: InsertElectionDto): Promise<CommitteeElection> {
    const sql = getDb()
    const rows = await sql<CommitteeElection[]>`
      INSERT INTO committee_elections (helios_uuid, org_unit_id, created_by, calendar_linked)
      VALUES (${dto.heliosUuid}, ${dto.orgUnitId}, ${dto.createdBy}, ${dto.calendarLinked})
      RETURNING *
    `
    return rows[0]
  },

  async findByOrgUnitIds(orgUnitIds: string[]): Promise<readonly CommitteeElection[]> {
    if (orgUnitIds.length === 0) return []
    const sql = getDb()
    return sql<CommitteeElection[]>`
      SELECT * FROM committee_elections
      WHERE org_unit_id = ANY(${orgUnitIds}::uuid[])
        AND archived_at IS NULL
      ORDER BY created_at DESC
    `
  },

  /**
   * Elections visible to a user: those of every org-unit the user is a member of.
   * Membership is read where roster.source says the roster is kept (not from
   * Keycloak groups): the legacy table org_unit_members, or the kernel model
   * through the roster reader.
   */
  async findVisibleToUser(userKeycloakId: string): Promise<readonly CommitteeElection[]> {
    if ((await getRollout('roster.source')) === 'kernel') {
      return ElectionDb.findByOrgUnitIds([...(await kernelOrgUnitIdsForUser(userKeycloakId))])
    }
    const sql = getDb()
    return sql<CommitteeElection[]>`
      SELECT ce.*
      FROM committee_elections ce
      JOIN org_unit_members oum ON oum.org_unit_id = ce.org_unit_id
      WHERE oum.user_keycloak_id = ${userKeycloakId}
        AND ce.archived_at IS NULL
      ORDER BY ce.created_at DESC
    `
  },

  async findAll(): Promise<readonly CommitteeElection[]> {
    const sql = getDb()
    return sql<CommitteeElection[]>`
      SELECT * FROM committee_elections
      WHERE archived_at IS NULL
      ORDER BY created_at DESC
    `
  },

  async findByHeliosUuid(heliosUuid: string): Promise<CommitteeElection | null> {
    const sql = getDb()
    const rows = await sql<CommitteeElection[]>`
      SELECT * FROM committee_elections
      WHERE helios_uuid = ${heliosUuid}
        AND archived_at IS NULL
      LIMIT 1
    `
    return rows[0] ?? null
  },

  /**
   * Module Karenz (phase 2, Task 14): the final step archives the elections whose sealed result exists.
   * Only rows that are not archived yet are touched; the count says how many this call archived.
   */
  async archiveForKarenz(heliosUuids: string[]): Promise<number> {
    if (heliosUuids.length === 0) return 0
    const sql = getDb()
    const res = await sql`
      UPDATE committee_elections
      SET archived_at = now()
      WHERE helios_uuid = ANY(${heliosUuids}::text[])
        AND archived_at IS NULL
    `
    return res.count
  },

  /** The reverse of archiveForKarenz, for a switch-on inside the Karenz. Only the given uuids are touched. */
  async unarchiveForKarenz(heliosUuids: string[]): Promise<number> {
    if (heliosUuids.length === 0) return 0
    const sql = getDb()
    const res = await sql`
      UPDATE committee_elections
      SET archived_at = NULL
      WHERE helios_uuid = ANY(${heliosUuids}::text[])
        AND archived_at IS NOT NULL
    `
    return res.count
  },

  async markCalendarLinked(heliosUuid: string): Promise<void> {
    const sql = getDb()
    await sql`
      UPDATE committee_elections
      SET calendar_linked = true
      WHERE helios_uuid = ${heliosUuid}
    `
  },
}
