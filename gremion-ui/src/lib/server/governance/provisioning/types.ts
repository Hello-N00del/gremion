// src/lib/server/governance/provisioning/types.ts
import type { OrgUnit } from '../org-units-db'

export type Subsystem = 'keycloak' | 'matrix' | 'nextcloud'
export type ResourceStatus = 'pending' | 'ok' | 'failed'

export type MemberOpStatus = 'pending' | 'ok' | 'failed'
export interface MemberOp {
  id: string
  org_unit_id: string
  user_keycloak_id: string
  subsystem: Subsystem
  op: 'remove'
  status: MemberOpStatus
  attempts: number
  next_attempt_at: string | null
  first_failed_at: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

/** Who a unit's external resource is for. `add` are let in; `keep` are not taken out, and hold `add` among them. */
export interface UnitPeople {
  readonly add: readonly string[]
  readonly keep: readonly string[]
}

/** Cross-subsystem inputs an adapter may need at provision time. */
export interface ProvisionContext {
  /** The parent org-unit's Keycloak group id, or null for a top-level node. */
  readonly parentKeycloakGroupId: string | null
  /**
   * Writes an external id onto this resource's ledger row WITHOUT marking it ok. An adapter whose
   * provisioning takes more than one external step calls it as soon as the first step has produced
   * something that must not be created twice, so a failure in a later step leaves the id behind and
   * the retry (which receives it as `existing`) continues with that resource. Optional: callers
   * outside the orchestrator may omit it.
   */
  readonly recordExternalId?: (externalId: string) => Promise<void>
  /**
   * Asks for an existing or just made resource for this unit. True: no other unit's row of this subsystem holds it,
   * and the id is now recorded on this unit's row. False: another unit has it; the adapter takes a different one.
   * An adapter that finds resources by a name asks before it returns one. The orchestrator asks again for every id
   * the row did not hold, so none is taken without it. Optional: callers outside the orchestrator may omit it.
   */
  readonly claimExternalId?: (externalId: string) => Promise<boolean>
  /** Reads who the unit's resource is for, for an adapter that finds people in it already and has to take the others out. A read that fails throws.
   *  Optional: without it an adapter takes nobody out and fails instead. */
  readonly unitPeople?: () => Promise<UnitPeople>
}

/**
 * One external system. Implementations live in ./subsystems/*.
 * Every method must be idempotent — the engine may call it repeatedly.
 */
export interface ProvisioningSubsystem {
  readonly name: Subsystem
  /** Create (or verify+reuse `existing`) this node's resource. Returns its external id.
   *  `existing` is whatever the ledger row holds: the id of a finished resource whose later step
   *  (member sync) failed, or one recorded through `ctx.recordExternalId` by an attempt that stopped
   *  half way.
   *  `unfinished`: the resource exists and is usable, but one step could not be carried out (a renamed
   *  unit's folder that the system refuses to rename). The pass goes on, members included, and the resource
   *  stays due (failed, with backoff) so the step is tried again. The text is logged: no person ids, no content. */
  ensureResource(unit: OrgUnit, ctx: ProvisionContext, existing: string | null): Promise<{ externalId: string; unfinished?: string }>
  /** Tear the resource down. `kept`: nothing was deleted, because the resource is not the unit's to delete. */
  removeResource(externalId: string): Promise<void | { readonly kept: true }>
  /** The part of an external id that names what `removeResource` deletes and others can use, where that is not the
   *  whole id (a folder id also carries the unit's own group): two rows of the same key share a resource. */
  resourceKey?(externalId: string): string
  /** Put the resource under the resource of the unit's new parent. Only for a system that nests its resources by the unit tree (Keycloak).
   *  `kept`: it stays where it is, because the resource is not the unit's to move, or because the target lies inside it. */
  moveResource?(externalId: string, parentExternalId: string): Promise<void | { readonly kept: 'platform_group' | 'parent_below_group' }>
  /** Add one member. A no-op if already present. */
  addMember(externalId: string, userKeycloakId: string): Promise<void>
  /** Remove one member. A no-op if already absent. */
  removeMember(externalId: string, userKeycloakId: string): Promise<void>
  /** Ensure every id in `desiredUserIds` is a member (additive — does not remove extras). */
  reconcileMembers(externalId: string, desiredUserIds: readonly string[]): Promise<void>
  /** Who is in the resource now. Only for a system whose members the removal pass looks at (the files folder). A list
   *  that cannot be read THROWS: it is never answered as empty. */
  listMembers?(externalId: string): Promise<readonly string[]>
}

export interface SubsystemResult {
  subsystem: Subsystem
  status: 'ok' | 'failed' | 'skipped'
  error?: string
  willRetry: boolean
  /** A removal that deleted nothing: another unit's row holds the resource too (see keepSharedResource), or the
   *  adapter kept it (a group of the platform). */
  kept?: boolean
}

export interface ProvisioningReport {
  orgUnitId: string
  overall: 'ok' | 'degraded' | 'failed'
  subsystems: SubsystemResult[]
}

/** Registry of the three adapters. Injectable so tests can pass fakes. */
export interface Adapters {
  keycloak: ProvisioningSubsystem
  matrix: ProvisioningSubsystem
  nextcloud: ProvisioningSubsystem
}
