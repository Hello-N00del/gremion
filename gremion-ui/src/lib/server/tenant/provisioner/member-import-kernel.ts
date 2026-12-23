// The org-unit side of the member import and of the vertical seed in KERNEL mode (user management, U14). The OrgStore of member-import-adapters.ts
// reads and writes the legacy roster tables (`org_unit_members`, `committee_roles`): in kernel mode they are frozen and stale, so an import run twice would
// add people again and call an existing member new. This store reads the roster from the kernel model and writes it as the system writer: there is no
// signed-in person in a provisioner one-shot, so the port writers (which need a Bearer token) answer `no_request_context` and are not used.
//
//   listBodies   the root committees (their anchor ids: a list names the customer's ROOT body, never a sub-unit)
//   membership   the LIVE membership of the person in the committee, as the legacy pair (type, voting): legacyMembershipType inverts planMembership's kind
//                for every role a vertical can define, so a rerun never sees `role_changed` where nothing changed
//   addMembership person, membership, derived grant (the trigger), in ONE transaction under the shared roster lock; INSERT IF ABSENT: a person who is
//                already placed or disabled is never changed, reactivated or duplicated, and an account that is switched off is never placed, whether the
//                model holds its person or not; the row says what happened (AddOutcome). The Keycloak lookup happens BEFORE the transaction opens.
//                An ERASED person cannot be recognised: erasing clears the account id from the person row, so an account that still exists is placed
//                as a new person.
//   settle       AFTER the commits: projectRealmRoles per placed person, with its follow-up when only the logout failed (project-roles.ts). A failure
//                leaves the membership, is reported per row by code, and a rerun settles every placed row of the list again (also the unchanged ones),
//                which repairs it, a logout that is still owed included. Imported members keep the realm role `member` (the import's account step assigns it; the projection only ADDS
//                `member` while the rights mode of the kernel is shadow).
//   applySeed    units are the anchor AND the kernel unit in one transaction (roster/system-structure.ts), offices are seats
//
// NO NAME OR ADDRESS is ever logged or put in a code: the person's data travels from Keycloak to the database and nowhere else.
import type { ExistingCatalog, ExistingMembership } from '@gremion/member-import'
import { enqueueResources } from '$lib/server/governance/provisioning/ledger'
import { subsystemsFor } from '@gremion/member-import'
import { getDb } from '$lib/server/db'
import type { PgTransaction } from '$lib/server/db/tx'
import { getKeycloakAdminClientForCurrentTenant, type KeycloakAdminClient } from '$lib/server/keycloak-admin'
import { getRolloutFresh } from '$lib/server/rollout'
import { personIdOf, rosterRead } from '$lib/server/roster/ids'
import { displayNameOf } from '$lib/server/roster/mapping'
import { ProjectionError, type ProjectionKc } from '$lib/server/roster/realm-projection'
import type { KernelWriteOptions } from '$lib/server/roster/system-writer'
import { createUnit, ensureOfficeIn, placeMemberIn, withStructureTx } from '$lib/server/roster/system-structure'
import { legacyMembershipType } from '$lib/server/roster/view'
import { applySeedOps, listAnchorUnits, listKinds, SEAT_GRACE_PERIOD_DAYS, sqlOrgStore, type OrgStore, type SeedWriters } from './member-import-adapters'
import { projectWithFollowUp } from './project-roles'

export interface KernelStoreDeps {
  /** the customer realm's admin client: the account of a placed person is read from it, and the realm projection writes through it */
  kc: Pick<KeycloakAdminClient, 'getUser'> & ProjectionKc
  /** test seam */
  kernel?: KernelWriteOptions
}

/** The roster source changed between the choice of this store and a write (a rollback): the row is not written, the run says so (`roster_source_changed`). */
export class RosterSourceChanged extends Error {
  override name = 'RosterSourceChanged'
  constructor() {
    super('the roster source is no longer the kernel model')
  }
}

const readOpts = (k: KernelWriteOptions | undefined) => ({ ...(k?.db ? { db: k.db } : {}), ...(k?.customerId ? { customerId: k.customerId } : {}) })

export function kernelOrgStore(deps: KernelStoreDeps): OrgStore {
  const legacy = sqlOrgStore() // rearm: the provisioning ledger is not a roster table
  const seedWriters: SeedWriters = {
    async unit(op, parentId) {
      const unit = await createUnit(
        {
          name: op.data.name,
          description: op.data.description,
          parentId,
          kind: op.data.kind,
          visibility: op.data.visibility,
          wantsMatrixRoom: op.data.wantsMatrixRoom,
          wantsNextcloudFolder: op.data.wantsNextcloudFolder,
          childTerm: op.data.childTerm,
          kindLabel: op.data.kindLabel,
          authority: op.data.authority,
        },
        (tx, u) => enqueueResources(tx, u.id, subsystemsFor(op.data)),
        deps.kernel,
      )
      return unit.id
    },
    async seat(unitId, op) {
      await withStructureTx((tx) => ensureOfficeIn(tx, { appUnitId: unitId, title: op.data.name, electionMethod: op.data.electionMethod, gracePeriodDays: SEAT_GRACE_PERIOD_DAYS }), deps.kernel)
    },
  }

  return {
    async listBodies() {
      return rosterRead(readOpts(deps.kernel), async (tx) =>
        (await tx`
          SELECT u.app_unit_id::text AS id, u.name FROM idt.org_unit u
           WHERE u.parent_org_unit_id IS NULL AND u.app_unit_id IS NOT NULL AND u.state = 'active'
           ORDER BY u.created_at, u.org_unit_id`) as unknown as { id: string; name: string }[],
      )
    },

    async skips(userId) {
      // before ensureAccount: that call re-asserts the realm role and may send an invite mail; a disabled person and a switched-off account are left alone
      const disabled = await rosterRead(readOpts(deps.kernel), async (tx) =>
        ((await tx`SELECT 1 FROM idt.person WHERE idp_subject = ${userId} AND account_state = 'disabled'`) as unknown as unknown[]).length > 0,
      )
      if (disabled) return 'person_disabled'
      return (await deps.kc.getUser(userId)).enabled === false ? 'account_disabled' : null
    },

    async membership(bodyId, userId): Promise<ExistingMembership | null> {
      return rosterRead(readOpts(deps.kernel), async (tx) => {
        const rows = (await tx`
          SELECT m.participation_kind, m.voting FROM idt.membership m
            JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
            JOIN idt.person p ON p.person_id = m.person_id
           WHERE u.app_unit_id = ${bodyId}::uuid AND p.idp_subject = ${userId} AND idt.is_live(m.valid_from, m.valid_until, m.ended_at)
           ORDER BY m.voting DESC, m.valid_from, m.membership_id LIMIT 1`) as unknown as { participation_kind: string; voting: boolean }[]
        return rows[0] ? { membershipType: legacyMembershipType(rows[0].participation_kind), voting: rows[0].voting } : null
      })
    },

    async addMembership({ bodyId, userId, role }) {
      // Keycloak first: the transaction below holds one pool connection and waits for nothing outside the database
      const account = await deps.kc.getUser(userId)
      // also for a person the model holds already: placeMemberIn judges the account only where it makes the person
      if (account.enabled === false) return 'skipped_account_disabled'
      const placed = await withStructureTx(async (tx, source) => {
        if (source !== 'kernel') throw new RosterSourceChanged()
        return placeMemberIn(tx, {
          appUnitId: bodyId,
          person: { sub: userId, name: displayNameOf(account), email: account.email, enabled: true },
          membershipType: role.membership_type,
          voting: role.voting,
        })
      }, deps.kernel)
      if (placed.outcome === 'added') return 'added'
      if (placed.outcome === 'present') return 'present'
      // a person who is disabled: nothing was written and nothing was changed
      return `skipped_${placed.outcome}` as const
    },

    rearm: (ids) => legacy.rearm(ids),

    async settle(placed) {
      const failed: { row: number; code: string }[] = []
      const personOf = new Map<string, string | null>()
      for (const { row, userId } of placed) {
        try {
          if (!personOf.has(userId)) personOf.set(userId, await personIdOf(userId, readOpts(deps.kernel)))
          const personId = personOf.get(userId)
          if (personId === null || personId === undefined) {
            failed.push({ row, code: 'person_unknown' })
            continue
          }
          await projectWithFollowUp(personId, { kc: deps.kc, ...(deps.kernel ? { read: readOpts(deps.kernel) } : {}) })
        } catch (err) {
          // a code and nothing else: a Keycloak or database message can carry an address or a name
          failed.push({ row, code: err instanceof ProjectionError ? err.code : 'projection_error' })
        }
      }
      return failed
    },

    listUnits: () => listAnchorUnits(),

    async listCatalog(): Promise<ExistingCatalog> {
      const seats = await rosterRead(readOpts(deps.kernel), async (tx) =>
        (await tx`
          SELECT u.app_unit_id::text AS org_unit_id, s.title AS name FROM idt.seat s
            JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
           WHERE s.seat_kind = 'office' AND s.state = 'active' AND u.app_unit_id IS NOT NULL`) as unknown as { org_unit_id: string; name: string }[],
      )
      return { kinds: await listKinds(), seats: seats.map((r) => ({ orgUnitId: r.org_unit_id, name: r.name })) }
    },

    applySeed: (ops) => applySeedOps(ops, seedWriters),
  }
}

/**
 * The store of the customer of the current tenant context: the kernel store while its roster lives in the kernel model, the SQL store otherwise. The
 * source is read fresh. A person is not asked for here: the provisioner has none.
 */
export async function orgStoreForCurrentTenant(deps: Partial<KernelStoreDeps> = {}): Promise<OrgStore> {
  const source = await getRolloutFresh('roster.source', getDb() as unknown as PgTransaction)
  if (source === 'app') return sqlOrgStore()
  return kernelOrgStore({ kc: deps.kc ?? getKeycloakAdminClientForCurrentTenant(), ...(deps.kernel ? { kernel: deps.kernel } : {}) })
}
