// @gremion/service-auth: the customer as the control registry holds it, and the
// seams a service wires: the registry reader and the access token check.

/** Control tenant status vocabulary (migrations-control 001). */
export type TenantStatus = 'provisioning' | 'active' | 'suspended' | 'deleting' | 'deleted'

/** One customer as the control registry holds it (Q1: control tenant / tenant_domain, read-only). */
export interface TenantRow {
  customerId: string
  slug: string
  status: TenantStatus
  realm: string
  issuer: string
  /** The realm's base URL on the internal network (JWKS: <kcInternal>/protocol/openid-connect/certs). */
  kcInternal: string
  /** Secret ref of the customer's kernel database URL (file:/run/secrets/... ; env: in tests). */
  dbConnRef: string
}

export interface TenancyStore {
  /** ONE lookup of the WHOLE host (TRD-082 pinned exemption 1); null = no tenant_domain row. */
  lookupHost(host: string): Promise<TenantRow | null>
  /** A module caller's asserted customer, by id (customer-scoped). */
  lookupId(customerId: string): Promise<TenantRow | null>
  /**
   * Every `active` customer (TRD-082 pinned exemption 4: the event relay's tenant
   * iteration, like the migrate job's): the relay supervisor starts one relay per
   * customer whose database the gate calls current.
   */
  listActive(): Promise<TenantRow[]>
}

export interface TokenVerifier {
  /**
   * Resolves when `token` is an access token of `tenant`'s realm that the
   * verifier accepts (Q7: exact iss, aud contains the accepted audience, RS256,
   * exp/nbf); rejects otherwise. Never consults another customer's keys.
   */
  verify(token: string, tenant: TenantRow): Promise<Record<string, unknown>>
}
