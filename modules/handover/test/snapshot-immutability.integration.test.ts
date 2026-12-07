// modules/handover/test/snapshot-immutability.integration.test.ts
//
// The sealed snapshot, proven in the state the real lifecycle leaves a database in:
// m_handover (NOLOGIN owner) ran the migrations, THEN the lifecycle's blanket DML grant
// went to m_handover_app, so the app role holds UPDATE and DELETE on every table again
// (migration 002's REVOKE does not survive that grant). The guard that has to hold is
// therefore the trigger's owner check, not the privileges, and every case below runs as
// the app role with those privileges in place.
//
// A bypass flag does not exist: the only ways to change a sealed row are the three
// SECURITY DEFINER functions, each of which does ONE thing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  APP_ROLE,
  connectAdmin,
  connectScratchDb,
  createEmptyDb,
  dropScratchDb,
  grantLikeLifecycle,
  migrate,
  OWNER_ROLE,
  provisionLikeLifecycle,
  type ScratchSql,
} from './support/scratch-pg.ts'

const DB = 'handover_test_immutable'
const UPGRADE_DB = 'handover_test_immutable_up'
const STRANGER = 'handover_test_stranger'

const USER_A = '11111111-1111-4111-8111-111111111111'

let admin: ScratchSql
let app: ScratchSql
let owner: ScratchSql

async function failure(run: () => PromiseLike<unknown>): Promise<string> {
  try {
    await run()
  } catch (err) {
    return (err as Error).message
  }
  throw new Error('the statement was accepted, expected it to fail')
}

let seq = 0
/** Inserts a track, an event and a snapshot with two values, all as the APP role (what the leaf does at freeze). */
async function seedSnapshot(): Promise<{ snapshotId: string; eventId: string }> {
  seq += 1
  const [t] = await app<{ id: string }[]>`INSERT INTO handover_track (key, name) VALUES (${`snap-${seq}`}, 'Track') RETURNING id`
  const [e] = await app<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id, state) VALUES (${t!.id}, ${USER_A}, 'HANDOFF') RETURNING id`
  const payload = app.json({ fields: { '/notes': 'commitment-1', '/access': 'commitment-2' }, v: 1 })
  const [s] = await app<{ id: string }[]>`INSERT INTO handover_snapshot (event_id, payload, content_hash) VALUES (${e!.id}, ${payload}, ${`hash-${seq}`}) RETURNING id`
  await app`INSERT INTO handover_snapshot_value (snapshot_id, path, value, salt) VALUES (${s!.id}, '/notes', 'Ordner im Schrank', 'salt-1'), (${s!.id}, '/access', 'Schluessel beim Hausmeister', 'salt-2')`
  return { snapshotId: s!.id, eventId: e!.id }
}

async function snapshotRow(snapshotId: string) {
  const [r] = await owner<{ payload_text: string; content_hash: string; event_id: string; audit_log_id: string | null; audit_row_hash: string | null; finalized_at: Date | null }[]>`
    SELECT payload::text AS payload_text, content_hash, event_id, audit_log_id::text AS audit_log_id, audit_row_hash, finalized_at
      FROM handover_snapshot WHERE id = ${snapshotId}`
  return r!
}

beforeAll(async () => {
  admin = connectAdmin()
  await provisionLikeLifecycle(admin, DB)
  app = connectScratchDb(DB, { max: 2, user: APP_ROLE })
  owner = connectScratchDb(DB, { max: 2, role: OWNER_ROLE })
  await admin.unsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${STRANGER}') THEN CREATE ROLE ${STRANGER} LOGIN; END IF; END $$`)
  await admin.unsafe(`GRANT CONNECT ON DATABASE "${DB}" TO ${STRANGER}`)
})

afterAll(async () => {
  await app?.end({ timeout: 5 })
  await owner?.end({ timeout: 5 })
  if (admin) {
    await dropScratchDb(admin, DB)
    await dropScratchDb(admin, UPGRADE_DB)
    await admin.end({ timeout: 5 })
  }
})

describe('the state under test is the lifecycle state', () => {
  it('the app role is the connection user, is not the owner, and holds UPDATE and DELETE on every table (blanket grant)', async () => {
    const [who] = await app<{ usr: string; sess: string }[]>`SELECT current_user AS usr, session_user AS sess`
    expect(who).toEqual({ usr: APP_ROLE, sess: APP_ROLE })
    for (const table of ['handover_snapshot', 'handover_snapshot_value', 'handover_snapshot_redaction', 'handover_event']) {
      const [p] = await app<{ upd: boolean; del: boolean }[]>`SELECT has_table_privilege(current_user, ${table}, 'UPDATE') AS upd, has_table_privilege(current_user, ${table}, 'DELETE') AS del`
      expect(p, table).toEqual({ upd: true, del: true })
    }
    const [o] = await app<{ tableowner: string }[]>`SELECT tableowner FROM pg_tables WHERE tablename = 'handover_snapshot'`
    expect(o!.tableowner).toBe(OWNER_ROLE)
  })
})

describe('the app role cannot change a sealed row (the owner check is the guard)', () => {
  it('UPDATE payload, UPDATE content_hash and DELETE on handover_snapshot all fail with handover_snapshot_immutable', async () => {
    const { snapshotId } = await seedSnapshot()
    const before = await snapshotRow(snapshotId)
    expect(await failure(() => app`UPDATE handover_snapshot SET payload = ${app.json({ tampered: true })} WHERE id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect(await failure(() => app`UPDATE handover_snapshot SET content_hash = 'other' WHERE id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect(await failure(() => app`UPDATE handover_snapshot SET audit_log_id = 1, audit_row_hash = 'x', finalized_at = now() WHERE id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect(await failure(() => app`DELETE FROM handover_snapshot WHERE id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect(await snapshotRow(snapshotId)).toEqual(before)
  })

  it('UPDATE and DELETE on handover_snapshot_value fail, and the stored values are untouched', async () => {
    const { snapshotId } = await seedSnapshot()
    expect(await failure(() => app`UPDATE handover_snapshot_value SET value = 'x' WHERE snapshot_id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect(await failure(() => app`UPDATE handover_snapshot_value SET value = NULL, salt = NULL WHERE snapshot_id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect(await failure(() => app`DELETE FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    const values = await app<{ path: string; value: string | null; salt: string | null }[]>`SELECT path, value, salt FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId} ORDER BY path`
    expect(values).toEqual([
      { path: '/access', value: 'Schluessel beim Hausmeister', salt: 'salt-2' },
      { path: '/notes', value: 'Ordner im Schrank', salt: 'salt-1' },
    ])
  })

  it('UPDATE and DELETE on handover_snapshot_redaction fail', async () => {
    const { snapshotId } = await seedSnapshot()
    await app`SELECT handover_redact_value(${snapshotId}::uuid, '/notes', 'Auskunft verlangt', ${USER_A})`
    expect(await failure(() => app`UPDATE handover_snapshot_redaction SET reason = 'x' WHERE snapshot_id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect(await failure(() => app`UPDATE handover_snapshot_redaction SET actor = 'someone' WHERE snapshot_id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect(await failure(() => app`DELETE FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
  })

  it("SET handover.redacting = 'on' changes nothing: a session variable is never consulted", async () => {
    const { snapshotId } = await seedSnapshot()
    const before = await snapshotRow(snapshotId)
    const c = await app.reserve()
    try {
      await c`SET handover.redacting = 'on'`
      await c`SELECT set_config('handover.redacting', 'on', false)`
      expect(await failure(() => c`UPDATE handover_snapshot SET payload = ${c.json({ x: 1 })} WHERE id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
      expect(await failure(() => c`UPDATE handover_snapshot_value SET value = NULL WHERE snapshot_id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    } finally {
      c.release()
    }
    expect(await snapshotRow(snapshotId)).toEqual(before)
    const [v] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId} AND value IS NOT NULL`
    expect(v!.n).toBe(2)
  })

  it('the app role cannot take the owner path: no SET ROLE to the owner, no ALTER TABLE ... DISABLE TRIGGER, no TRUNCATE', async () => {
    expect(await failure(() => app.unsafe(`SET ROLE "${OWNER_ROLE}"`))).toMatch(/permission denied/)
    expect(await failure(() => app.unsafe('ALTER TABLE handover_snapshot DISABLE TRIGGER USER'))).toMatch(/must be owner/)
    expect(await failure(() => app.unsafe('TRUNCATE handover_snapshot_value'))).toMatch(/permission denied/)
    expect(await failure(() => app.unsafe("SET session_replication_role = 'replica'"))).toMatch(/permission denied/)
  })

  it('other tables stay writable for the app role (the guard is limited to the three snapshot tables)', async () => {
    await seedSnapshot()
    const [t] = await app<{ id: string }[]>`INSERT INTO handover_track (key, name) VALUES ('still-writable', 'x') RETURNING id`
    const updated = await app`UPDATE handover_track SET name = 'y' WHERE id = ${t!.id}`
    expect(updated.count).toBe(1)
    const deleted = await app`DELETE FROM handover_track WHERE id = ${t!.id}`
    expect(deleted.count).toBe(1)
  })
})

describe('the seal also refuses additions (insert guards, same owner check)', () => {
  it('a value row is accepted until the snapshot is finalized (the freeze order), and refused after', async () => {
    const { snapshotId } = await seedSnapshot()
    await app`INSERT INTO handover_snapshot_value (snapshot_id, path, value, salt) VALUES (${snapshotId}, '/late-but-fine', 'v', 's')`
    await app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 7, 'abc')`
    expect(await failure(() => app`INSERT INTO handover_snapshot_value (snapshot_id, path, value, salt) VALUES (${snapshotId}, '/forged', 'v', 's')`)).toMatch(/handover_snapshot_immutable/)
    const [n] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId}`
    expect(n!.n).toBe(3)
  })

  it('a value insert that races an uncommitted finalize waits for it and is refused, so a finalized snapshot never gains a value', async () => {
    const { snapshotId } = await seedSnapshot()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let finalizeDone!: () => void
    const finalizeRan = new Promise<void>((resolve) => {
      finalizeDone = resolve
    })
    // Connection 1: finalize, but hold the transaction open (the row stays locked, uncommitted).
    const finalizing = app.begin(async (tx) => {
      await tx`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 7, 'abc')`
      finalizeDone()
      await gate
    })
    await finalizeRan
    // Connection 2: an insert that started while the finalize was still uncommitted.
    let outcome = 'pending'
    const racing = app`INSERT INTO handover_snapshot_value (snapshot_id, path, value, salt) VALUES (${snapshotId}, '/raced', 'v', 's')`.then(
      () => {
        outcome = 'accepted'
      },
      (err: Error) => {
        outcome = err.message
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 400))
    release()
    await finalizing
    await racing
    expect(outcome).toMatch(/handover_snapshot_immutable/)
    const [n] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId}`
    expect(n!.n).toBe(2)
  })

  it('a snapshot row cannot be inserted with its audit anchor already set; the anchor comes from handover_finalize_snapshot only', async () => {
    const [t] = await app<{ id: string }[]>`INSERT INTO handover_track (key, name) VALUES ('anchor-forged', 'x') RETURNING id`
    const [e] = await app<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${t!.id}, ${USER_A}) RETURNING id`
    expect(
      await failure(() => app`INSERT INTO handover_snapshot (event_id, payload, content_hash, audit_log_id, audit_row_hash, finalized_at) VALUES (${e!.id}, ${app.json({ v: 1 })}, 'h', 1, 'forged', now())`),
    ).toMatch(/handover_snapshot_immutable/)
    const [n] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot WHERE event_id = ${e!.id}`
    expect(n!.n).toBe(0)
  })

  it('a redaction row cannot be inserted directly, by any actor name; handover_redact_value is the only way in', async () => {
    const { snapshotId } = await seedSnapshot()
    expect(await failure(() => app`INSERT INTO handover_snapshot_redaction (snapshot_id, path, reason, actor) VALUES (${snapshotId}, '/notes', 'forged', ${USER_A})`)).toMatch(/handover_snapshot_immutable/)
    const [n] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId}`
    expect(n!.n).toBe(0)
    await app`SELECT handover_redact_value(${snapshotId}::uuid, '/notes', 'Auskunft verlangt', ${USER_A})`
    const [m] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId}`
    expect(m!.n).toBe(1)
  })

  it('the owner is not held by the insert rules (a restore or a retention tool runs as the owner)', async () => {
    const { snapshotId } = await seedSnapshot()
    await app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 9, 'def')`
    const added = await owner`INSERT INTO handover_snapshot_value (snapshot_id, path, value, salt) VALUES (${snapshotId}, '/owner-added', 'v', 's')`
    expect(added.count).toBe(1)
  })
})

describe('the owner: retention may purge values, but a snapshot row itself is never deleted', () => {
  it('the owner can DELETE value and redaction rows', async () => {
    const { snapshotId } = await seedSnapshot()
    await app`SELECT handover_redact_value(${snapshotId}::uuid, '/notes', 'r', ${USER_A})`
    const redactions = await owner`DELETE FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId}`
    expect(redactions.count).toBe(1)
    const values = await owner`DELETE FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId}`
    expect(values.count).toBe(2)
  })

  it('even the owner cannot DELETE a handover_snapshot row', async () => {
    const { snapshotId } = await seedSnapshot()
    expect(await failure(() => owner`DELETE FROM handover_snapshot WHERE id = ${snapshotId}`)).toMatch(/handover_snapshot_immutable/)
    expect((await snapshotRow(snapshotId)).content_hash).toMatch(/^hash-/)
  })

  it('a snapshot blocks the delete of its event (RESTRICT), so the working rows cannot take the record with them', async () => {
    const { eventId } = await seedSnapshot()
    expect(await failure(() => app`DELETE FROM handover_event WHERE id = ${eventId}`)).toMatch(/violates RESTRICT setting of foreign key constraint/)
  })
})

describe('handover_finalize_snapshot', () => {
  it('succeeds once, repeats idempotently, fails with audit_mismatch for other values and leaves payload/content_hash byte-identical', async () => {
    const { snapshotId, eventId } = await seedSnapshot()
    const before = await snapshotRow(snapshotId)
    expect(before.finalized_at).toBeNull()

    await app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 7, 'abc')`
    const first = await snapshotRow(snapshotId)
    expect(first.audit_log_id).toBe('7')
    expect(first.audit_row_hash).toBe('abc')
    expect(first.finalized_at).toBeInstanceOf(Date)

    await app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 7, 'abc')`
    expect(await snapshotRow(snapshotId)).toEqual(first)

    expect(await failure(() => app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 8, 'abc')`)).toMatch(/audit_mismatch/)
    expect(await failure(() => app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 7, 'abd')`)).toMatch(/audit_mismatch/)
    expect(await snapshotRow(snapshotId)).toEqual(first)

    const after = await snapshotRow(snapshotId)
    expect(after.payload_text).toBe(before.payload_text)
    expect(after.content_hash).toBe(before.content_hash)
    expect(after.event_id).toBe(eventId)
  })

  it('cannot be used to write other columns, to unseal, or with empty values; an unknown snapshot is refused', async () => {
    const { snapshotId } = await seedSnapshot()
    expect(await failure(() => app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, NULL, 'abc')`)).toMatch(/audit_values_required/)
    expect(await failure(() => app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 7, NULL)`)).toMatch(/audit_values_required/)
    expect(await failure(() => app`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 7, '')`)).toMatch(/audit_values_required/)
    expect(await failure(() => app`SELECT handover_finalize_snapshot('00000000-0000-4000-8000-000000000000'::uuid, 7, 'abc')`)).toMatch(/snapshot_not_found/)
    expect((await snapshotRow(snapshotId)).finalized_at).toBeNull()
  })
})

describe('handover_redact_value', () => {
  it('nulls value and salt of ONE path, adds one redaction row, and is idempotent for the same path', async () => {
    const { snapshotId } = await seedSnapshot()
    const payloadBefore = (await snapshotRow(snapshotId)).payload_text

    await app`SELECT handover_redact_value(${snapshotId}::uuid, '/notes', 'Auskunftsverlangen nach Art. 17', ${USER_A})`
    const values = await app<{ path: string; value: string | null; salt: string | null }[]>`SELECT path, value, salt FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId} ORDER BY path`
    expect(values).toEqual([
      { path: '/access', value: 'Schluessel beim Hausmeister', salt: 'salt-2' },
      { path: '/notes', value: null, salt: null },
    ])
    const redactions = await app<{ path: string; reason: string; actor: string }[]>`SELECT path, reason, actor FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId}`
    expect(redactions).toEqual([{ path: '/notes', reason: 'Auskunftsverlangen nach Art. 17', actor: USER_A }])
    // the commitments in the payload stay: erasure removes the value, never the proof that there was one
    expect((await snapshotRow(snapshotId)).payload_text).toBe(payloadBefore)

    await app`SELECT handover_redact_value(${snapshotId}::uuid, '/notes', 'again', ${USER_A})`
    const [n] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId}`
    expect(n!.n).toBe(1)
  })

  it('refuses an unknown path or snapshot, an empty reason or actor, and writes nothing', async () => {
    const { snapshotId } = await seedSnapshot()
    expect(await failure(() => app`SELECT handover_redact_value(${snapshotId}::uuid, '/nope', 'r', ${USER_A})`)).toMatch(/snapshot_value_not_found/)
    expect(await failure(() => app`SELECT handover_redact_value('00000000-0000-4000-8000-000000000000'::uuid, '/notes', 'r', ${USER_A})`)).toMatch(/snapshot_value_not_found/)
    expect(await failure(() => app`SELECT handover_redact_value(${snapshotId}::uuid, '/notes', '', ${USER_A})`)).toMatch(/redaction_reason_required/)
    expect(await failure(() => app`SELECT handover_redact_value(${snapshotId}::uuid, '/notes', 'r', '')`)).toMatch(/redaction_actor_required/)
    const [n] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId}`
    expect(n!.n).toBe(0)
    const [v] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId} AND value IS NOT NULL`
    expect(v!.n).toBe(2)
  })
})

describe('handover_pseudonymise_redaction_actor (person erasure)', () => {
  it('replaces only handover_snapshot_redaction.actor of that user and nothing else', async () => {
    const a = await seedSnapshot()
    const b = await seedSnapshot()
    await app`SELECT handover_redact_value(${a.snapshotId}::uuid, '/notes', 'r1', 'user-erased')`
    await app`SELECT handover_redact_value(${b.snapshotId}::uuid, '/notes', 'r2', 'user-erased')`
    await app`SELECT handover_redact_value(${b.snapshotId}::uuid, '/access', 'r3', 'user-other')`
    const reasonsBefore = await app<{ id: string; reason: string; path: string; created_at: Date }[]>`SELECT id, reason, path, created_at FROM handover_snapshot_redaction ORDER BY id`

    const [r] = await app<{ n: string | number }[]>`SELECT handover_pseudonymise_redaction_actor('user-erased', 'erased-0001') AS n`
    expect(Number(r!.n)).toBe(2)
    const actors = await app<{ actor: string }[]>`SELECT actor FROM handover_snapshot_redaction WHERE actor IN ('user-erased', 'erased-0001', 'user-other') ORDER BY actor`
    expect(actors.map((x) => x.actor)).toEqual(['erased-0001', 'erased-0001', 'user-other'])
    const reasonsAfter = await app<{ id: string; reason: string; path: string; created_at: Date }[]>`SELECT id, reason, path, created_at FROM handover_snapshot_redaction ORDER BY id`
    expect(reasonsAfter).toEqual(reasonsBefore)

    // a repeat finds nothing to do
    const [again] = await app<{ n: string | number }[]>`SELECT handover_pseudonymise_redaction_actor('user-erased', 'erased-0001') AS n`
    expect(Number(again!.n)).toBe(0)
    // the table is still sealed against a direct write
    expect(await failure(() => app`UPDATE handover_snapshot_redaction SET actor = 'x' WHERE actor = 'user-other'`)).toMatch(/handover_snapshot_immutable/)
  })

  it('refuses empty arguments and a pseudonym equal to the user id', async () => {
    expect(await failure(() => app`SELECT handover_pseudonymise_redaction_actor('', 'erased-1')`)).toMatch(/pseudonym_arguments_invalid/)
    expect(await failure(() => app`SELECT handover_pseudonymise_redaction_actor('user-x', '')`)).toMatch(/pseudonym_arguments_invalid/)
    expect(await failure(() => app`SELECT handover_pseudonymise_redaction_actor('user-x', 'user-y')`)).toMatch(/pseudonym_arguments_invalid/)
    expect(await failure(() => app`SELECT handover_pseudonymise_redaction_actor('erased-1', 'erased-2')`)).toMatch(/pseudonym_arguments_invalid/)
    expect(await failure(() => app`SELECT handover_pseudonymise_redaction_actor('user-x', 'user-x')`)).toMatch(/pseudonym_arguments_invalid/)
  })
})

describe('the functions are SECURITY DEFINER, pinned, owned by the migrating role and not public', () => {
  const FUNCTIONS = ['handover_finalize_snapshot', 'handover_redact_value', 'handover_pseudonymise_redaction_actor', 'handover_snapshot_seal_lock']

  it('SECURITY DEFINER, owner m_handover, search_path pinned with pg_temp last', async () => {
    const rows = await owner<{ proname: string; prosecdef: boolean; owner: string; proconfig: string[] | null }[]>`
      SELECT p.proname, p.prosecdef, pg_get_userbyid(p.proowner) AS owner, p.proconfig
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = ANY(${FUNCTIONS}) ORDER BY p.proname`
    expect(rows.map((r) => r.proname)).toEqual([...FUNCTIONS].sort())
    for (const r of rows) {
      expect(r.prosecdef, r.proname).toBe(true)
      expect(r.owner, r.proname).toBe(OWNER_ROLE)
      const sp = (r.proconfig ?? []).find((c) => c.startsWith('search_path='))
      expect(sp, r.proname).toBeDefined()
      expect(sp!.split('=')[1]!.split(',').map((s) => s.trim())).toEqual(['pg_catalog', 'public', 'pg_temp'])
    }
  })

  it('EXECUTE is granted to the app role and to nobody else (PUBLIC revoked)', async () => {
    const stranger = connectScratchDb(DB, { max: 1, user: STRANGER })
    try {
      const { snapshotId } = await seedSnapshot()
      expect(await failure(() => stranger`SELECT handover_finalize_snapshot(${snapshotId}::uuid, 7, 'abc')`)).toMatch(/permission denied for function/)
      expect(await failure(() => stranger`SELECT handover_redact_value(${snapshotId}::uuid, '/notes', 'r', 'a')`)).toMatch(/permission denied for function/)
      expect(await failure(() => stranger`SELECT handover_pseudonymise_redaction_actor('a', 'b')`)).toMatch(/permission denied for function/)
      expect(await failure(() => stranger`SELECT handover_snapshot_seal_lock(${snapshotId}::uuid)`)).toMatch(/permission denied for function/)
    } finally {
      await stranger.end({ timeout: 5 })
    }
  })
})

describe('upgrade of an existing database: the REVOKE removes what default privileges had already granted', () => {
  it('after 002 the app role has no UPDATE or DELETE on the three tables until the lifecycle grants again, and the guard holds either way', async () => {
    await admin.unsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${OWNER_ROLE}') THEN CREATE ROLE ${OWNER_ROLE} NOLOGIN; END IF; END $$`)
    await createEmptyDb(admin, UPGRADE_DB, OWNER_ROLE)
    await admin.unsafe(`GRANT CONNECT ON DATABASE "${UPGRADE_DB}" TO "${APP_ROLE}"`)
    const owned = connectScratchDb(UPGRADE_DB, { max: 2, role: OWNER_ROLE })
    const upApp = connectScratchDb(UPGRADE_DB, { max: 1, user: APP_ROLE })
    try {
      // an earlier enable already set the default privileges for what the owner creates next
      await owned.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE "${OWNER_ROLE}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${APP_ROLE}"`)
      await migrate(owned)
      for (const table of ['handover_snapshot', 'handover_snapshot_value', 'handover_snapshot_redaction']) {
        const [p] = await upApp<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }[]>`
          SELECT has_table_privilege(current_user, ${table}, 'SELECT') AS sel, has_table_privilege(current_user, ${table}, 'INSERT') AS ins,
                 has_table_privilege(current_user, ${table}, 'UPDATE') AS upd, has_table_privilege(current_user, ${table}, 'DELETE') AS del`
        expect(p, table).toEqual({ sel: true, ins: true, upd: false, del: false })
      }
      const [other] = await upApp<{ upd: boolean }[]>`SELECT has_table_privilege(current_user, 'handover_track', 'UPDATE') AS upd`
      expect(other!.upd).toBe(true)
      // the lifecycle's grant, as it runs after every migration, re-grants them; the trigger still holds
      await grantLikeLifecycle(owned)
      const [again] = await upApp<{ upd: boolean }[]>`SELECT has_table_privilege(current_user, 'handover_snapshot', 'UPDATE') AS upd`
      expect(again!.upd).toBe(true)
      const [t] = await upApp<{ id: string }[]>`INSERT INTO handover_track (key, name) VALUES ('up', 'x') RETURNING id`
      const [e] = await upApp<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${t!.id}, ${USER_A}) RETURNING id`
      const [s] = await upApp<{ id: string }[]>`INSERT INTO handover_snapshot (event_id, payload, content_hash) VALUES (${e!.id}, ${upApp.json({ v: 1 })}, 'h') RETURNING id`
      expect(await failure(() => upApp`UPDATE handover_snapshot SET content_hash = 'z' WHERE id = ${s!.id}`)).toMatch(/handover_snapshot_immutable/)
    } finally {
      await upApp.end({ timeout: 5 })
      await owned.end({ timeout: 5 })
    }
  })
})
