// modules/vault/test/support/seed.ts
//
// Raw-SQL fixtures for the vault suites: units, versions, members, wraps, parent wraps, registered
// keys, rotations and (back-dated) log rows, written straight into the tables the way the leaf's own
// transactions will, so a suite can set up any state without going through a route that is not
// written yet. Every function takes the pool to write with (the owner or the app role), and every
// value that matters has a deterministic default so two calls name the same bytes.
//
// All ids are example data: canonical UUIDs and example.org style user ids, never a real name.
import { createHash } from 'node:crypto'
import type { ScratchSql } from './scratch-pg.ts'

/** A uuid in the 0000...-7000-8000 family: n is a small integer, shown as the last 12 hex digits. */
export function uuidN(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`
}

/** The frozen chain vector: a council root and one committee below it. */
export const COUNCIL = uuidN(1)
export const COMMITTEE = uuidN(2)
/** A unit below the committee (a grandchild of the council). */
export const SUBGROUP = uuidN(3)
/** A second committee, a sibling of COMMITTEE. */
export const COMMITTEE_B = uuidN(4)

export const ALICE = 'alice@example.org'
export const BOB = 'bob@example.org'
export const CAROL = 'carol@example.org'
export const DAVE = 'dave@example.org'

/** n bytes, every byte `fill`: the leaf never opens a wrap, so a filler of the right length stands in for one. */
export function filler(n: number, fill: number): Buffer {
  return Buffer.alloc(n, fill & 0xff)
}

/** The holder proof of a (unit, version): 32 deterministic bytes. */
export function proofOf(unitId: string, version: number): Buffer {
  return createHash('sha256').update(`holder-proof|${unitId}|${version}`).digest()
}

/** The proof hash the leaf stores for it: SHA-256 of the proof. */
export function proofHashOf(proof: Uint8Array): Buffer {
  return createHash('sha256').update(proof).digest()
}

/** The 32-byte key id of a person, deterministic. */
export function keyIdOf(userId: string): Buffer {
  return createHash('sha256').update(`key-id|${userId}`).digest()
}

export interface SeedUnitOptions {
  parentId?: string | null
  /** The current version; versions 1..version are written. Default 1. */
  version?: number
  createdBy?: string
}

/** One keyed unit: its vault_unit row and a vault_unit_version row for every version 1..version. */
export async function seedUnit(sql: ScratchSql, unitId: string, opts: SeedUnitOptions = {}): Promise<void> {
  const version = opts.version ?? 1
  const createdBy = opts.createdBy ?? ALICE
  await sql`INSERT INTO vault_unit (unit_id, parent_unit_id, current_version) VALUES (${unitId}, ${opts.parentId ?? null}, ${version})`
  for (let v = 1; v <= version; v += 1) await seedVersion(sql, unitId, v, { createdBy })
}

export interface SeedVersionOptions {
  commitment?: Uint8Array
  proof?: Uint8Array
  continuityTag?: Uint8Array | null
  createdBy?: string
}

export async function seedVersion(sql: ScratchSql, unitId: string, version: number, opts: SeedVersionOptions = {}): Promise<void> {
  const commitment = opts.commitment ?? createHash('sha256').update(`commitment|${unitId}|${version}`).digest()
  const proofHash = proofHashOf(opts.proof ?? proofOf(unitId, version))
  await sql`
    INSERT INTO vault_unit_version (unit_id, version, commitment, proof_hash, continuity_tag, created_by)
    VALUES (${unitId}, ${version}, ${commitment}, ${proofHash}, ${opts.continuityTag ?? null}, ${opts.createdBy ?? ALICE})`
}

/** A roster row of the unit's member table. */
export async function seedMember(sql: ScratchSql, unitId: string, userId: string, state: 'active' | 'revoked' = 'active'): Promise<void> {
  await sql`
    INSERT INTO vault_member (unit_id, user_id, state) VALUES (${unitId}, ${userId}, ${state})
    ON CONFLICT (unit_id, user_id) DO UPDATE SET state = EXCLUDED.state, changed_at = now()`
}

export interface SeedWrapOptions {
  version?: number
  grantedBy?: string
  /** Also write the vault_member row (default: an active one). Pass false to leave the member row out. */
  member?: 'active' | 'revoked' | false
}

/** A member wrap (with its member row unless `member: false`): the person holds the unit key at that version. */
export async function seedWrap(sql: ScratchSql, unitId: string, userId: string, opts: SeedWrapOptions = {}): Promise<void> {
  const version = opts.version ?? 1
  if (opts.member !== false) await seedMember(sql, unitId, userId, opts.member ?? 'active')
  await sql`
    INSERT INTO vault_member_wrap (unit_id, version, user_id, key_id, wrap, key_tag, granted_by)
    VALUES (${unitId}, ${version}, ${userId}, ${keyIdOf(userId)}, ${filler(1256, 0x11)}, ${filler(32, 0x22)}, ${opts.grantedBy ?? ALICE})`
}

export async function seedParentWrap(sql: ScratchSql, unitId: string, version: number, parentVersion: number): Promise<void> {
  await sql`INSERT INTO vault_parent_wrap (unit_id, version, parent_version, wrap) VALUES (${unitId}, ${version}, ${parentVersion}, ${filler(76, 0x33)})`
}

/** The person's registered public key (a filler of 1249 bytes; the leaf only stores it). */
export async function seedUserKey(sql: ScratchSql, userId: string): Promise<void> {
  await sql`INSERT INTO vault_user_key (user_id, public_key, key_id) VALUES (${userId}, ${filler(1249, 0x44)}, ${keyIdOf(userId)})`
}

export async function seedRotation(sql: ScratchSql, unitId: string, from: number, to: number, startedBy = ALICE): Promise<void> {
  await sql`INSERT INTO vault_rotation (unit_id, from_version, to_version, started_by) VALUES (${unitId}, ${from}, ${to}, ${startedBy})`
}

export interface SeedLogOptions {
  unitId?: string | null
  subject?: string | null
  entryId?: string | null
  detail?: Record<string, unknown>
  /** How long ago the row was written (the table is append-only, so this is the only way to age a row). */
  minutesAgo?: number
}

/** A log row, optionally back-dated. Needs a pool that may INSERT (every role may; nobody may UPDATE). */
export async function seedLog(sql: ScratchSql, actor: string, kind: string, opts: SeedLogOptions = {}): Promise<void> {
  const minutes = opts.minutesAgo ?? 0
  await sql`
    INSERT INTO vault_log (at, actor, kind, unit_id, subject, entry_id, detail)
    VALUES (now() - make_interval(secs => ${minutes * 60}), ${actor}, ${kind}, ${opts.unitId ?? null}, ${opts.subject ?? null}, ${opts.entryId ?? null}, ${sql.json((opts.detail ?? {}) as never)})`
}

/** The frozen vector tree: council <- committee <- subgroup, committee_b beside committee. Keys all of it. */
export async function seedTree(sql: ScratchSql): Promise<void> {
  await seedUnit(sql, COUNCIL)
  await seedUnit(sql, COMMITTEE, { parentId: COUNCIL })
  await seedUnit(sql, SUBGROUP, { parentId: COMMITTEE })
  await seedUnit(sql, COMMITTEE_B, { parentId: COUNCIL })
}

/** Empties every table of the schema between cases. Needs the OWNER pool (m_vault): the log refuses TRUNCATE for every other role, a superuser included. */
export async function truncateAll(sql: ScratchSql): Promise<void> {
  const tables = await sql<{ tablename: string }[]>`
    SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename LIKE 'vault\_%' ORDER BY tablename`
  if (tables.length === 0) return
  await sql.unsafe(`TRUNCATE ${tables.map((t) => `public."${t.tablename}"`).join(', ')} RESTART IDENTITY`)
}
