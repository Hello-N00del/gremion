// The ids of the roster port (user management, U6). Callers of the port speak LEGACY ids: org_units.id for a
// unit, committee_roles.id for an office, the Keycloak subject for a person. The kernel model has its own
// (UUIDv7) ids; idt.org_unit.app_unit_id and idt.seat.app_seat_id carry the legacy ones, idt.person.idp_subject
// the subject. These helpers translate. Each one reads through kernelRead (Row Level Security needs the
// customer id) unless the caller already holds a transaction and passes it as `tx`.
//
// A failure THROWS (KernelRosterUnavailableError when the kernel model itself is missing); `null` means
// "this id is not in the model", never "the read failed".
import { kernelRead, type KernelReadOptions } from './kernel-read'
import type { PgTransaction } from '$lib/server/db/tx'
import { KernelRosterUnavailableError } from './types'

export interface IdOptions extends KernelReadOptions {
  /** A transaction that already carries the customer id (a kernelRead callback). */
  tx?: PgTransaction
}

// undefined_table, invalid_schema_name, undefined_column, undefined_function: the model (or the part of it
// this build reads) is not there
const MISSING_MODEL = new Set(['42P01', '3F000', '42703', '42883'])

/** kernelRead, with a missing kernel model reported as KernelRosterUnavailableError instead of a bare database error. */
export async function rosterRead<T>(opts: IdOptions, fn: (tx: PgTransaction) => Promise<T>): Promise<T> {
  try {
    return opts.tx ? await fn(opts.tx) : await kernelRead(fn, opts)
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    if (typeof code === 'string' && MISSING_MODEL.has(code)) {
      throw new KernelRosterUnavailableError('the kernel model of this customer cannot be read (a schema, table, column or function of idt is missing): the roster is not answered from nothing', { cause: err })
    }
    throw err
  }
}

/** The kernel unit (and its body) of a legacy unit id, or null when the model has no unit with that legacy id. */
export function unitIdFor(appUnitId: string, opts: IdOptions = {}): Promise<{ bodyId: string; orgUnitId: string } | null> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ body_id: string; org_unit_id: string }[]>`
      SELECT body_id, org_unit_id FROM idt.org_unit WHERE app_unit_id = ${appUnitId}`
    const r = rows[0]
    return r ? { bodyId: r.body_id, orgUnitId: r.org_unit_id } : null
  })
}

/** The legacy unit id of a kernel unit, or null for a unit that has none (created without an anchor, or unknown). */
export function appUnitIdOf(orgUnitId: string, opts: IdOptions = {}): Promise<string | null> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ app_unit_id: string | null }[]>`SELECT app_unit_id FROM idt.org_unit WHERE org_unit_id = ${orgUnitId}`
    return rows[0]?.app_unit_id ?? null
  })
}

/** The kernel person of a Keycloak subject, or null. */
export function personIdOf(subject: string, opts: IdOptions = {}): Promise<string | null> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ person_id: string }[]>`SELECT person_id FROM idt.person WHERE idp_subject = ${subject}`
    return rows[0]?.person_id ?? null
  })
}

/** The Keycloak subject of a kernel person, or null (unknown, or erased: an erased person has no subject). */
export function subjectOf(personId: string, opts: IdOptions = {}): Promise<string | null> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ idp_subject: string | null }[]>`SELECT idp_subject FROM idt.person WHERE person_id = ${personId}`
    return rows[0]?.idp_subject ?? null
  })
}
