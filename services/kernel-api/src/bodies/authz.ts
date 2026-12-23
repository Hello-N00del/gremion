// services/kernel-api/src/bodies/authz.ts -- the WriteAuthorizer seam (Q4).
//
// Default deny: denyAll (the unwired default) refuses every write that is not the caller's own
// preference. The served app binds decide() (the PDP) here through
// src/authz/write-authorizer.ts (TASK-081 G3): a person token's write is 403
// unless a live grant carries the capability the operation needs. The operator
// surfaces (the migrate hook, the `kernel-api bodies` verbs) pass an actor of
// kind 'operator' / 'system' through operatorAuthorizer. There is NO allow-all
// in src/: a test authorizer lives under test/ and is never bundled (the proof
// greps dist for it).

import type { Sql } from '@gremion/db'

export type Actor =
  | { kind: 'person'; id: string }
  | { kind: 'operator'; id: string }
  | { kind: 'system'; id: null }

export interface WriteRequest {
  actor: Actor
  customerId: string
  /** e.g. 'body.create', 'membership.end' */
  operation: string
  /** The body the write is scoped to, when it has one (customer-level writes: null). */
  bodyId: string | null
  /** The committee the write is about, when it is about one: the question is then asked of that committee (and `bodyId` must be its body). */
  orgUnitId?: string | null
  /** The write's OWN transaction (customer RLS context already set by the domain service): a PDP-backed authorizer decides on it, never on a second pooled connection. */
  sql: Sql
}

export interface WriteAuthorizer {
  authorize(req: WriteRequest): Promise<boolean>
  /**
   * Asked only after authorize said no: names why, when the reason is the actor's REACH (the person holds the right, but for other
   * committees or another scope) rather than the lack of it. Null (or absent): plain forbidden.
   */
  refusal?(req: WriteRequest): Promise<'unit_scope' | null>
}

/** The unwired default (the served app binds the PDP, src/authz/write-authorizer.ts): nobody writes. */
export const denyAll: WriteAuthorizer = { authorize: async () => false }

/**
 * For the operator surfaces only (CLI verbs, migrate hook): an actor of kind
 * 'operator' or 'system' is let through, a person never is. A person's write
 * stays on the PDP (081).
 */
export const operatorAuthorizer: WriteAuthorizer = { authorize: async (r) => r.actor.kind !== 'person' }
