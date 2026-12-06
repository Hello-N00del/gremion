# Handover module (Amtsuebergabe) Implementation Plan

> For the unit runner: each unit is one agent, one git worktree, one common base per wave (a wave branches from the merged result of the earlier waves). Files within a wave are disjoint. Steps use checkbox syntax.

**Goal:** A council runs its office turnover inside Gremion: tracks per office with a living playbook, a gated PREPARING -> READY -> HANDOFF -> SIGNED event, step-up signing, an immutable snapshot hash-linked into the kernel audit chain, PDF export, and module contributions from board, minutes, calendar and files.

**Architecture:** New module `modules/handover` on the board/calendar pattern: a leaf service (`src/`) over a lifecycle-owned database `t_<hex32>__handover` on a dedicated `handover-postgres` (board and calendar already share this one pattern, so design section 6's either/or is one choice), and an app half (`app/`, overlaid onto gremion-ui) that owns everything needing kernel tables, the registry or the session: turnover proposal from `role_assignments`, step-up check, audit write, provider calls, screens. The leaf only stores and enforces rules; it never sees kernel tables.

**Tech stack:** TypeScript, node:http leaf with `@gremion/tenant-store` and `postgres`, zod, SvelteKit 5 (gremion-ui), Paraglide catalogue, vitest, `pdf-lib` (new dependency), Postgres.

**Spec:** `docs/design-specs/2026-12-06-handover-module-design.md` (July design: `StuRaOS/docs/planning/2026-07-12-handover-amtsuebergabe-design.md` in the fork repo).

## Amendments to the design

1. **Authorisation** goes through `org-units-db` (`getOrgUnitIdsForUser`, admin by the `it-admin` role, the same seam as board's `scope.ts`) behind a `HandoverAccess` port, not `@gremion/authz-client`: that client is imported only by `services/kernel-api`, no `hnd.*` capability exists and "designated signatory" is not a body capability. The port keeps a later switch to the PDP local. Only `it-admin` is used (no separate `admin` role is read by any seam this plan touches; the implementer greps `auth/types.ts` once and reports if one exists).
2. **Manifest declaration**: the July 3.5 `handover` block lives on the TypeScript `ModuleManifest` (`gremion-ui/src/lib/modules/types.ts`), validated by a test, because minutes is kernel core with no `module.json`.
3. **Retention anchor**: when a track has no term end, retention is anchored at `signed_at` and the payload records `anchor: 'signed_at'`.

## Global Constraints

- German text in du form, English through the catalogue (`gremion-ui/src/lib/i18n/messages/{de,en}.json`, keys `handover.*`); a test fails on `Sie`/`Ihr*` in `handover.*` German values.
- Public repository: example.org data only (`alice@example.org`, uuid fixtures), no host names; E2E reads its base URL from `HANDOVER_E2E_BASE_URL`; the customer is "the test customer".
- Module deselectable at runtime and at creation; kernel boots and no other module fails with handover off (`defaultEnabled: false`, route gate, `getDataProvider` absent = contributes nothing).
- No cross-module database reads: contributions only through `<module>:handover-section` providers; the leaf never reads kernel tables.
- Phones: touch targets `var(--touch-target-min)` (44 px), form controls 16 px font.
- Retention: RC-HND-TRACK (2 years from office term end, record content erasable in place, commitment stays) and RC-HND-SNAP (commitments, redactions, checkpoints on the audit window). The fork's 5 years from Entlastung under Art. 17(3) is NOT carried over.
- No secrets stored: the access section holds location and holders only; a guard refuses secret-looking input (it is a guard, not a promise).
- Migration files must not match `\d{3,4}_handover_(schema|event|module_binding).sql` (`scripts/check-unshipped-migrations.mjs`); use `001_init.sql`, `002_...`.

## Review Focus

The five classes most likely to bite a real user that the happy-path tests miss. Each has a named test in the owning unit.

1. **Secret guard errors both ways.** A legitimate location (long German compound word, file path, URL, uuid) refused, or a real password in an unmatched shape accepted. U3 `secret-guard.test.ts`.
2. **Turnover proposal edge cases.** `end_date`/`start_date` null (nullable since kernel 0010), two holders of one shared office, outgoing equal to incoming, successor not yet created (the outgoing assignment is deleted on archive), assignment ending today or in the past. U7 `proposal.test.ts`.
3. **Signing and the cross-database finish.** Stale step-up, double click, signatory edited after someone signed, crash between freeze, audit write and finalize, retry. The leaf and the audit chain cannot share a transaction, so the order is fixed (freeze, audit entry, finalize) and retry-safe. U6 `signing-lock.integration.test.ts`, U7 `finalize-retry.test.ts` and `audit-db.once.integration.test.ts`.
4. **Visibility.** A member of another unit, or anyone guessing a track/event/snapshot id, must get 404 (not 403, not data); a signatory sees only their events. U5 `visibility.test.ts`, U8 route tests.
5. **Contribution failure and large or non-ASCII output.** Provider throws, is slow or the module goes off mid-PREPARING; 500 open cards; umlauts, emoji and a 200-character unbroken word in the PDF. U7 `contributions.test.ts`, U9 `pdf.test.ts`.


## Wave table

| Wave | Units | Depends on |
|---|---|---|
| 1 | U1 skeleton, database, migrations, leaf shell, platform declaration (module.json, compose service, catalogue rows); U2 kernel seams + four contributions | none |
| 2 | U3 pure logic; U4a infra and host wiring; U4b app shell, classification, guards | U1 (all three) |
| 3 | U5 tracks, bindings, playbook; U6 event lifecycle in the leaf | U1, U3, U4b (U5); U1, U3 (U6) |
| 4 | U7 app event orchestration (proposal, step-up, audit, contributions, roles); U8 screens A (tracks, admin) | U2, U4b, U5, U6 (U7); U4b, U5 (U8) |
| 5 | U9 screens B (start, designate, event, snapshot, PDF, end of term, proposals badge) | U7, U8 |
| 6 | U10 enable path evidence + e2e acceptance | all |

First usable deliverable: after U1..U9 a track + manual handover with signing works with no contributions (U2 and the contributions half of U7 are optional for it). U10 proves it on the test customer.

## Shared definitions

**Gates (every unit; "G-leaf" or "G-app" as stated):**
- Integration suites (`HANDOVER_TEST_PG_URL`, `*_TEST_PG_URL`) must run, not skip: the vitest JSON report must show `passed == collected > 0`; an unset URL fails the run.
- G-leaf: `pnpm --filter handover-service test`, `pnpm --filter handover-service typecheck`, `node scripts/check-lint-js.mjs`, `node scripts/verify/verify.mjs --only unit:node`.
- G-app: `node gremion-ui/src/lib/i18n/compile.js`, then `pnpm -C gremion-ui check` (svelte-check), `pnpm -C gremion-ui exec vitest run --project unit <unit's test paths>`, `node scripts/check-lint-js.mjs`, `node scripts/verify/verify.mjs --only unit:node`.
- Units that change a guard script also run that script's own test (`node --test scripts/<name>.test.mjs`).
- Commit per unit with a message `feat(handover): <unit title>`; nothing is pushed by the runner.

**Leaf HTTP contract** (all under `/api/v1`, guard as board: `x-internal-auth`, `x-tenant-id` UUIDv7, `x-tenant-slug`; the app adds `x-actor-id` = Keycloak user id; JSON `{ success, data }` or `{ success:false, error }`; refusals `404 tenant_not_provisioned`, `503 schema_not_current|tenant_unavailable` as board's `tenant-db.ts`):

| Method + path | Purpose | Unit |
|---|---|---|
| GET `/tracks?units=<uuid,...>&admin=0|1` ; POST `/tracks` ; GET/PATCH `/tracks/:id` ; POST `/tracks/:id/archive` | list (visibility filter), create, read, edit, archive | U5 |
| PUT `/tracks/:id/bindings` ; PUT `/tracks/:id/modules` ; GET/POST `/tracks/:id/sections` ; PATCH `/sections/:id` | bindings, contribution selection, playbook | U5 |
| GET `/events?trackId&state&termFrom&termTo` ; GET `/people/:userId/records` ; POST `/people/:userId/erase` ; POST `/events` ; GET `/events/:id` | list, create, `EventView` | U6 |
| POST `/events/:id/transition` `{to}` ; PUT `/events/:id/signatories` ; POST `/events/:id/signatories/:sid/sign` `{stepUpAt, capacity}` | state machine, designation, signing | U6 |
| POST `/events/:id/gaps` ; POST `/events/:id/steps/:stepKey/complete` ; POST `/events/:id/questions` ; POST `/questions/:id/answer` | gaps, module steps, successor questions | U6 |
| POST `/events/:id/freeze` ; POST `/events/:id/finalize` `{auditLogId, auditRowHash}` | snapshot, SIGNED | U6 |
| PUT `/events/:id/contributions/:moduleId` | store a provider answer | U7 |
| GET `/snapshots/:id` ; POST `/snapshots/:id/redactions` | read (document joined from `handover_snapshot_value`), redact | U6 |

**`EventView`:** `{ id, trackId, state, outgoingUserId, incomingUserId|null, termEnd: 'YYYY-MM-DD'|null, signatories: Signatory[], gaps: Gap[], steps: Step[], contributions: Contribution[], questions: Question[], gate: { ok: boolean, items: GateItem[] }, floor: { ok: boolean, missing: string[] }, frozen: boolean, snapshotPending: boolean, snapshotId: string|null }`.

**Provider contract (U2):** `HandoverSectionRequest = { orgUnitIds: string[]; at: string; actorUserId: string }`; `HandoverSectionResult = { moduleId: 'board'|'minutes'|'calendar'|'files'; sectionType: string; items: HandoverSectionItem[]; totalCount: number; truncated: boolean; link: string|null }`; `HandoverSectionItem = { id: string; title: string; detail: string|null; dueDate: string|null; assignee: string|null }`; cap `HANDOVER_SECTION_ITEM_CAP = 200`.

---


## U1: Skeleton, database, migrations, leaf shell, platform declaration (wave 1)

The tree is green after this unit: the module declares its database, so the compose service, the catalogue tests and the provisioning tests move with it (`packages/module-catalogue/src/validate.ts` fails a `migrations/manifest.json` on disk with `runtime.database` null, and a declared server needs a compose service).

**Files.** Create in `modules/handover/`: `tsconfig.json`, `vitest.config.ts`, `vitest.integration.config.ts`, `Dockerfile`, `scripts/build-migration-manifest.mjs`, `migrations/001_init.sql`, `migrations/002_snapshot_immutability.sql`, `migrations/manifest.json` (generated), `src/index.ts`, `src/app.ts`, `src/http/{guard,router,server}.ts`, `src/http/routes/index.ts`, stubs `src/http/routes/{tracks,events,snapshots,contributions}.ts` and `src/store/{tracks,events,snapshots,contributions}.ts` (each later replaced whole by its owning unit), `src/store/{index,tenant-db}.ts`, tests `test/{guard,router,store-seam,deploy-drift,no-phantom-stura-db,pg-test-guard}.test.ts`, `test/{schema,snapshot-immutability}.integration.test.ts`, `test/bundle-smoke.mjs`. Modify: `modules/handover/module.json` (`runtime.version "1.0.0"`, `database { postgresService: "handover-postgres", migrations: "migrations" }`, `export { kind: "pg_dump", retentionProfile: "rp-hnd-record" }`: an RC-HND-* profile, not the provisional `rp-hnd-module-data`), `package.json` (name `handover-service`, scripts and deps copied from `modules/board/package.json`), `README.md` + `README.de.md`, `gremion-ui/package.json` (add `pdf-lib` `^1.17.1`; the only unit touching it), `pnpm-lock.yaml`, `docker-compose.yml` (service `handover-postgres`, label `org.gremion.postgres=module:handover`, `HANDOVER_PG_USER`, `HANDOVER_PG_PASSWORD`), `compose/ci.placeholder.env` and `.env.example` (the two new variables), `packages/provisioning/src/catalogue-rows.ts` (remove `handover` from `PROVISIONAL_RETENTION_PROFILES`) with `test/catalogue-rows.test.ts` and `test/catalogue-rows.tree.test.ts` (handover moves from PROVISIONAL to DECLARED, `rp-hnd-record`, `provisional:false`), `packages/module-catalogue/test/real-tree.test.ts` (backup list gains `handover-postgres`, `platformDatabases` case), `packages/tenant-store` tests that enumerate database modules. If a parity test not owned by U4a (see U4a) goes RED because of the compose service, U1 fixes both sides; `infra/host/module-profiles.json` gets `knownProfiles += handover` only if its check demands it (the `pilot` flag stays false until U4a).

Copy structure from `modules/board/src/{app.ts,http/*,store/tenant-db.ts}`: `MODULE_ID = 'handover'`, env `GREMION_HANDOVER_PG_URL`, `INTERNAL_HANDOVER_SECRET`, `MIGRATIONS_DIR` resolved at src depth 1.

**Interfaces.**

| Produces | Signature |
|---|---|
| `buildApp(env: HandoverEnv, opts?): HandoverApp` | `{ server, storeFor(tenant: TenantRef): Promise<Sql \| Refusal>, close() }`, throws one line naming `GREMION_HANDOVER_PG_URL` when unset |
| `createHandoverTenantDb({store, gate})` | `resolve(tenantId)`, `classify(tenantId)` as board |
| `buildApiRoutes(storeFor): Route[]` | concatenates the four route stubs |
| Tables (migration 001) | below |

Tables (UUID PKs `gen_random_uuid()`, `created_at timestamptz default now()`; kernel ids stored as `uuid` or `text` without foreign keys): `handover_track(id, key unique, name, description, countersign_required bool default false, proposal_window_days int default 60 check 1..365, created_by text, archived_at)`; `handover_track_binding(id, track_id fk cascade, bind_kind 'role'|'org_unit', role_id uuid, org_unit_id uuid, resolved_org_unit_id uuid, xor check, unique(track_id, bind_kind, coalesce(role_id, org_unit_id)))`; `handover_track_module(track_id, module_id, unique)`; `handover_section(id, track_id, section_type, source_kind 'module'|'guided'|'free', module_id, title, body, required bool, sort_order int, updated_by text, updated_at, check (source_kind='module') = (module_id is not null))`; `handover_event(id, track_id, state check in 4 states default 'PREPARING', outgoing_user_id text NOT NULL, incoming_user_id text, term_end date, frozen_at, signed_at, updated_at; partial unique (track_id, outgoing_user_id) where state <> 'SIGNED')`; `handover_event_signatory(id, event_id, party_kind in 4, user_id, display_name, capacity, step_up_at, signed_at)`; `handover_event_gap(id, event_id, section_id, step_key, code, note, created_by)`; `handover_event_step(event_id, module_id, step_id, required, completed_at, completed_by, unique)`; `handover_event_question(id, event_id, asked_by, question, answered_by, answer)`; `handover_event_contribution(id, event_id, module_id, section_type, status 'ok'|'inactive'|'unavailable', payload jsonb, fetched_at, unique(event_id, module_id, section_type))`; `handover_snapshot(id, event_id unique, payload jsonb /* structure with per-field commitments only */, content_hash text, audit_log_id bigint, audit_row_hash text, finalized_at)`; `handover_snapshot_value(snapshot_id, path text, value text, salt text, primary key(snapshot_id, path))`; `handover_snapshot_redaction(id, snapshot_id, path, reason, actor, created_at)`.

Migration 002 (immutability without a bypass flag): the owner role of the tables is the migrating role. Triggers `BEFORE UPDATE OR DELETE` on `handover_snapshot`, `handover_snapshot_value`, `handover_snapshot_redaction` raise `handover_snapshot_immutable` unless `current_user` is the table owner, and `DELETE` on `handover_snapshot` always raises. `REVOKE UPDATE, DELETE` on the three tables from `m_handover_app` (the lifecycle's later blanket GRANT may re-grant them, so the owner check is the real guard and has its own RED case). Two `SECURITY DEFINER` functions owned by the migrating role, `EXECUTE` granted to `m_handover_app`: `handover_finalize_snapshot(snapshot_id uuid, audit_log_id bigint, audit_row_hash text)` performs the one allowed change (`audit_log_id`, `audit_row_hash`, `finalized_at` from null to a value; `payload`, `content_hash`, `event_id` untouched; a second call with the same values is a no-op, with other values raises `audit_mismatch`), and `handover_redact_value(snapshot_id uuid, path text, reason text, actor text)` sets `value` and `salt` to null for that path and inserts the redaction row. A session variable is never consulted.

**TDD.**
- [ ] **RED 1** `test/schema.integration.test.ts` "applies 001 and 002 through runMigrations and the schema gate accepts manifest.json": asserts the 13 tables above exist, `handover_section` rejects `source_kind='module'` with null `module_id`, a second open event for the same `(track_id, outgoing_user_id)` is `23505`, a binding with both `role_id` and `org_unit_id` set is a check violation. Run `HANDOVER_TEST_PG_URL=... pnpm --filter handover-service test:integration`: RED (no migrations).
- [ ] **RED 2** `test/snapshot-immutability.integration.test.ts`: as `m_handover_app` (created in the test with `GRANT ALL` to model the lifecycle's blanket grant) `UPDATE handover_snapshot SET payload`, `SET content_hash`, `DELETE`, and `UPDATE handover_snapshot_value` all fail with `handover_snapshot_immutable`; `SET handover.redacting = 'on'` changes nothing; `handover_finalize_snapshot(id, 7, 'abc')` succeeds once, repeats idempotently, fails with `audit_mismatch` for `(8, 'abc')`, and leaves `payload`/`content_hash` byte-identical; `handover_redact_value` nulls `value` and `salt` of one path only and adds one redaction row.
- [ ] **RED 3** unit tests: `guard.test.ts` (403 without secret, 400 non-v7 tenant id, `/healthz` exempt), `store-seam.test.ts`, `no-phantom-stura-db.test.ts`, `deploy-drift.test.ts` (Dockerfile COPY lines name only `modules/handover/{package.json,migrations,src,scripts}`), `pg-test-guard.test.ts` (refuses a non-test database URL, and the integration config throws, not skips, when `HANDOVER_TEST_PG_URL` is unset).
- [ ] **Code:** migrations (pinned above), `build-migration-manifest.mjs` (SHA-256 per file, as board), shell files, module.json, compose service, catalogue-row move; run `node modules/handover/scripts/build-migration-manifest.mjs`, `pnpm install --lockfile-only`.
- [ ] **Gates:** G-leaf; `pnpm --filter @gremion/module-catalogue test`; `pnpm --filter @gremion/provisioning test`; `pnpm --filter @gremion/tenant-store test`; the integration run with `passed == collected > 0`.
- [ ] **Guard-efficacy:** drop the owner check in a scratch tree, watch RED 2 fail, restore. Commit.

---

## U2: Kernel seams and the four contributions (wave 1)

**Files.** Modify `gremion-ui/src/lib/server/modules/runtime-registry.ts` (add four keys and the types from "Provider contract"), `runtime-registry.contract-keys.test.ts`, `gremion-ui/src/lib/modules/types.ts` (add `handover?: { sectionTypes: string[]; requiredSteps: { id: string; labelKey: string }[]; dataCategories: string[]; retentionProfile: string }` to `ModuleManifest`). Create `gremion-ui/src/lib/modules/handover-declaration.test.ts`. Per contribution (each owns only these, each registers its own provider in its own `register.server.ts`, no shared barrel changes because these files exist):
- board: `modules/board/app/lib/server/board/handover-section.ts` + `.test.ts`; edit `register.server.ts`, `manifests/board.ts`.
- calendar: `modules/calendar/app/lib/server/calendar/handover-section.ts` + `.test.ts`; edit `register.server.ts`, `manifests/calendar.ts`.
- files: `modules/files/app/lib/server/files/handover-section.ts` + `.test.ts`; edit `register.server.ts`, files manifest.
- minutes (kernel, no module.json): `gremion-ui/src/lib/server/governance/handover-section.ts` + `.test.ts`; edit `governance/register.server.ts`, `modules/manifests/governance.ts`. The `handover` block lives on the TS manifest because minutes has no `module.json`; `handover-declaration.test.ts` is the validator the design asks for.

**Interfaces.**

| Consumes | Produces |
|---|---|
| `getBoardBackend()` (board), calendar backend port, `unit-folders.ts` (files), `protocols-db` (minutes) | `registerDataProvider('board:handover-section' \| 'calendar:handover-section' \| 'files:handover-section' \| 'minutes:handover-section', (req: HandoverSectionRequest) => Promise<HandoverSectionResult>)` |

Item rules: board = open cards (not in the done stack) of boards of `orgUnitIds`, `sectionType: 'open_cards'`; minutes = `protocol_action_items` with `completed=false` of the units' protocols, plus resolutions with `result='passed'` of the units' protocols with `meeting_date` in the current term, as `sectionType: 'open_action_items'` and `'resolutions_in_term'`; calendar = events within `at`..`at+6 months` incl. recurring expansions, `'upcoming_events'`; files = one item (the unit folder link) with `link` set, `'unit_folder'`. Over 200 items: first 200 by due date then title, `truncated: true`, `totalCount` real. Calls go through each module's own backend port; a failing backend rejects (the orchestrator in U7 turns that into `unavailable`).

**TDD (per provider, same shape).**
- [ ] **RED** `handover-section.test.ts` "returns open cards of the unit only": two boards in two units, one done card; expects exactly the open cards of `orgUnitIds=[unitA]`, `moduleId:'board'`, `sectionType:'open_cards'`, `truncated:false`; second case 250 cards expects `items.length===200`, `totalCount===250`, `truncated:true`; third case `orgUnitIds=[]` returns zero items without touching the backend. Run `pnpm -C gremion-ui exec vitest run --project unit modules/board/app/...` after `node gremion-ui/scripts/interim-module-overlay.mjs`: RED (module missing).
- [ ] **Code:** provider file (signature above), registration line, manifest `handover` block (`sectionTypes`, `dataCategories` e.g. `['task titles','assignee ids']`, `retentionProfile: 'rp-brd-module-data'`, `requiredSteps: []`).
- [ ] **RED/GREEN** `runtime-registry.contract-keys.test.ts`: add the four keys to `PORTED_KEYS` (type-level `satisfies` fails svelte-check before the contract edit). `handover-declaration.test.ts`: every manifest with `handover` has non-empty `dataCategories`, `retentionProfile` matching `/^rp-[a-z]+-[a-z0-9-]+$/`, `sectionTypes` all distinct across modules.
- [ ] G-app; commit.

---


## U3: Pure logic carried over and re-pinned (wave 2, depends U1)

**Files.** Create `modules/handover/src/logic/{event-state,gate,section-types,secret-guard,retention,snapshot}.ts` and `modules/handover/test/logic/*.test.ts`. No other files.

Carried over with its tests, adapted (source: fork `server/handover/handover-event-state.ts`, `handover/gate-view.ts`, `server/handover/section-types.ts`, `handover-retention.ts`): state machine, gate, signing floor, canonical JSON. Dropped: finance fact rows, vault-ref parsing (v1 is location only), the fork's labels (they move to the catalogue in U4b).

**Interfaces.**

| File | Exports |
|---|---|
| `event-state.ts` | `HANDOVER_STATES`, `nextState(s)`, `canTransition(from,to)`, `assertTransition(from,to)` (throws `Error('invalid_transition')`), `gateEvaluate(items: RequiredItem[]): GateResult`, `isFilled(body)`, `PartyKind`, `signingFloorDecision(i: SigningFloorInput): { ok; missing: string[] }`, `canonicalJsonString(v)` (all as fork) |
| `gate.ts` | `buildGateItems(input: { sections: GateSection[]; steps: GateStep[]; gaps: GateGap[]; contributions: GateContribution[] }): GateItem[]`; `GateItem = { id: string; kind: 'section'\|'step'\|'contribution'; state: 'filled'\|'gap'\|'open'; required: boolean }`. A contribution `unavailable` for a required module section is `open` until a gap is recorded; `inactive` is shown as "not active" and does not block |
| `section-types.ts` | `GUIDED_SECTION_TYPES = ['contacts','recurring_obligations','open_threads','where_things_live','access_credentials','lessons_learned']`, `FREE_SECTION_TYPE='custom'`, `assertSectionShape` (as fork) |
| `secret-guard.ts` | `looksLikeSecret(text: string): { hit: false } \| { hit: true; reason: 'private_key'\|'password_label'\|'url_credentials'\|'iban_with_pin'\|'high_entropy_token' }` |
| `retention.ts` | `TRACK_RETENTION = { rowId: 'RC-HND-TRACK', years: 2, from: 'office_term_end', contentErasableInPlace: true }`, `SNAPSHOT_RETENTION = { rowId: 'RC-HND-SNAP', window: 'audit', commitmentsOnly: true }`, `retainUntil(anchor: string, years = 2): string`, `retentionAnchor(termEnd: string\|null, signedAt: string): { anchor: 'term_end'\|'signed_at'; date: string }` |
| `snapshot.ts` | `commitField(value: string, salt: string): string` (sha-256 hex of `salt + '\u0000' + value`), `buildSnapshot(input): { payload: SnapshotStructure; values: { path: string; value: string; salt: string }[]; contentHash: string }`, `verifySnapshot(payload, values, redactedPaths): { ok: boolean; badPaths: string[] }` |

Snapshot commitments: every string leaf of the frozen document gets a random 16-byte hex salt and the commitment `commitField(value, salt)`; `payload` keeps only the structure with `{ h }` at each leaf; `content_hash = sha256(canonicalJsonString(structure with all h))`; values and salts are returned separately for `handover_snapshot_value`. Redaction deletes value and salt, so a redacted value cannot be guessed back from `h`, and `verifySnapshot` still passes because it recomputes `content_hash` from the stored `h` and re-verifies only the leaves that still carry a value.

Secret-guard pinned rules: `private_key` = `-----BEGIN [A-Z ]*PRIVATE KEY-----`; `password_label` = `/\b(passwort|password|kennwort|pin|pw)\b\s*[:=]\s*\S{4,}/i` (word boundaries, so `Pinnwand: Foyer` and `Spin: 12345` do not hit); `url_credentials` = `://[^/\s:@]+:[^/\s@]+@`; `iban_with_pin` = IBAN `\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b` with a `\bpin\b` within 40 characters; `high_entropy_token` = a whitespace-free run of at least 20 characters from `[A-Za-z0-9+/=_-]` with Shannon entropy at least 3.5 bits/char and at least three of four character classes. Plain words, paths, URLs without credentials and canonical uuids are exempt. U5 and U6 apply the guard in the leaf to every free-text write.

**TDD.**
- [ ] **RED** carried tests (fork test names kept): `canTransition('PREPARING','SIGNED')` is false; `signingFloorDecision` with no incoming party, witness signed and `hasNoSuccessorGap` is ok, but with `hasIncomingParty:true` and no incoming signature it returns `missing: ['incoming_acknowledgement_or_witness_with_no_successor_gap']`; `canonicalJsonString({b:1,a:{d:2,c:3}})` equals `{"a":{"c":3,"d":2},"b":1}`.
- [ ] **RED (Review Focus 1)** `secret-guard.test.ts`: must pass (hit false): `Aktenschrank 2, Buero Finanzen, Schluessel bei Kasse`, `Rechnungspruefungsausschussvorsitzendenstellvertretung`, `\\\\server\\finanzen\\Vorlagen\\Haushalt2027\\Abschluss.xlsx`, `https://example.org/files/abc`, `a3f1c2d4-5b6e-4f70-8a91-b2c3d4e5f607`, `Zugang liegt im Tresor, Schluessel hat alice@example.org`, `Pinnwand: Foyer`, `Spin: 12345`, a 300-character German paragraph. Must hit: `Passwort: hunter2hunter2`, `pin=48213`, `PW: abcd1234`, an example-IBAN string built at test time followed by `PIN 4821`, a URL with inline credentials built at test time (`https://bob:` + secret + `@example.org`), a GitHub token shape built at test time (`"ghp_" + 36 random alphanumerics`, never a literal in the repo), a PEM header, `Kennwort : Sommer2027!`. Table-driven with the expected `reason`.
- [ ] **RED** `retention.test.ts`: `retainUntil('2027-03-31')==='2029-03-31'`, `retainUntil('2028-02-29')==='2030-02-28'`, rejects `'2027-13-01'`; `retentionAnchor(null, '2027-04-02T10:00:00Z')` is `{ anchor: 'signed_at', date: '2027-04-02' }`.
- [ ] **RED** `snapshot.test.ts`: `buildSnapshot` twice on the same input gives different salts but each verifies; changing one leaf value after the fact makes `verifySnapshot` return that path in `badPaths`; after dropping one value and salt (redaction) `verifySnapshot` is still `ok:true` when that path is in `redactedPaths`, and brute-forcing the redacted `h` against a dictionary of candidate values without the salt finds nothing (assert no candidate matches `commitField(candidate, '')`); `content_hash` unchanged by redaction.
- [ ] **Code:** port files per table. GREEN: G-leaf. Commit.

---

## U4a: Infra and host wiring (wave 2, depends U1)

Owns both sides of every parity test its files turn red. Find them with `grep -rlE "board-postgres|BOARD_APP_PASSWORD|m_board_app|calendar-postgres|CALENDAR_APP_PASSWORD"`; each goes RED first.

**Files.** `docker-compose.app.yml` (leaf `handover-service`, `GREMION_HANDOVER_PG_URL` as `m_handover_app`, `INTERNAL_HANDOVER_SECRET`, app env `HANDOVER_SERVICE_URL`, `MODULE_PG_ADMIN_HANDOVER_FILE`, `MODULE_APP_PASSWORD_HANDOVER_FILE`; `KERNEL_API_MODULE_SECRET_HANDOVER` already exists), `infra/host/module-profiles.json` (`pilot: true`, `profiles: ["handover"]`), `scripts/check-module-profiles.test.mjs` (the line asserting handover `pilot:false` flips), `infra/host/templates/env/{app,state}.env.tmpl`, `infra/host/bin/gremion-init-secrets`, `infra/host/bin/gremion-validate-env`, `infra/host/lib/cd/leaves.sh`, `gremion-ui/scripts/tenant-provision.ts`, `scripts/check-postgres-major*.mjs` and `test/host/fixtures/postgres-major/**`, `test/host/{validate-env,init-secrets,cd-leaves,cd-data,cd-modules,cd-pipeline}.bats` and their fixtures, `scripts/check-pooled-stack.test.mjs`, `services/kernel-api/test/harness/fakes.ts` if it enumerates database modules, `docs/ops/pilot-services.md`, new `scripts/check-handover-compose.test.mjs` (copy of `check-calendar-compose.test.mjs`).

**TDD.**
- [ ] **RED** run the parity tests after only flipping `pilot:true`: failures name the missing `handover` profile/env variables. Then add each file's change.
- [ ] **RED** `check-handover-compose.test.mjs`: the `handover-service` env contains `GREMION_HANDOVER_PG_URL` pointing at `handover-postgres` as `m_handover_app`, never as the admin user, and the `handover` profile covers both services.
- [ ] **Gates:** `node --test scripts/check-module-profiles.test.mjs scripts/check-handover-compose.test.mjs scripts/check-postgres-major.test.mjs scripts/check-pooled-stack.test.mjs`, `bats test/host/validate-env.bats test/host/init-secrets.bats test/host/cd-leaves.bats test/host/cd-data.bats`, `node scripts/check-lint-js.mjs`, `node scripts/verify/verify.mjs --only unit:node`. Guard-efficacy: set `pilot:false` again, watch `check-module-profiles` fail; restore. Commit.

---

## U4b: App shell, classification and guards (wave 2, depends U1)

Owns both sides of every classification parity test.

**Files.**
- Classification: `gremion-ui/src/lib/modules/availability.ts` and the byte-identical twin `apps/control-panel/src/lib/module-availability.ts` (`handover: facts(true, true)`) with `availability.test.ts` and the control-panel module-availability tests; `gremion-ui/src/lib/modules/catalogue-map.ts` (+ `.test.ts`: reason text, `HELD_BACK_MANIFEST_IDS.handover = 'handover'`, `PLATFORM_FOLLOWED_CATALOGUE_IDS += 'handover'` so a platform enable sets `config.modules.handover`; still not council-switchable); `gremion-ui/src/lib/server/module-switch/{operator-modules.ts,operator-modules.test.ts,service.test.ts,reconciler.test.ts,availability-wiring.test.ts}` and `module-off.test.ts` (handover stays in the 422 list; `LABELS.handover`); control-panel tests `apps/control-panel/src/lib/server/{modules,requests}.test.ts`, `apps/control-panel/src/routes/(shell)/customers/new/page.server.test.ts`, `.../[slug]/{module-actions,page.render}.test.ts` where they enumerate handover; `gremion-ui/src/lib/server/module-karenz/retention-declared.test.ts` (reason text only: handover now has an app half, no extractor exists, so a Karenz disable keeps failing closed; U4b registers NO Karenz declaration); `gremion-ui/src/lib/modules/migration-block.test.ts` (comment only).
- Guards of design 5.5: `docs/pilot/module-defaults.md` + `.de.md`, `scripts/check-pilot-module-defaults.mjs` + test (handover moves from `FORBIDDEN_IDS` to a new `OPT_IN_IDS`: deployed, absent from the create request, never preselected), `scripts/check-unshipped-migrations.mjs` (header text that says handover stays private, D-01, updated; behaviour unchanged) + `.test.mjs` (new case: `modules/handover/migrations/001_init.sql` passes, a planted `001_handover_schema.sql` fails), `scripts/check-module-source-parity.mjs` table row, `docs/modules.md` + `.de.md`, `docs/compliance/retention-catalogue.md` (RC-MOD-DATA no longer lists handover as database-less; export profile `rp-hnd-record`), `modules/EXTRACTION-DELTA.json`/`COUPLED-TESTS.json` rows if their checks require.
- App shell (new): `modules/handover/app/lib/modules/manifests/handover.ts` (`id:'handover'`, `order: 110`, `toggleable:true`, `defaultEnabled:false`, `pages:[{segment:'handover', minRole: Role.Member}]`, `routePrefixes:['/handover','/api/handover']`, `status:{label:'Uebergabe'}`, nav entry tagged `moduleId`), `modules/handover/app/lib/server/handover/register.server.ts` (empty self-registration; U7 adds the erasure hook), `.../backend/http.ts`, `.../access.ts`, placeholder `routes/handover/+page.server.ts` + `+page.svelte` (replaced by U8), `lib/handover/{meta,format}.ts`, `gremion-ui/Dockerfile` (`COPY modules/handover/migrations`, `COPY modules/handover/app`, pinned by `interim-module-overlay.test.mjs`), catalogue keys `handover.common.*`, `handover.state.*`, `handover.party.*`, `handover.section.*`, `handover.gate.*`, `handover.error.*`, `handover.nav.*` in both JSON files; regenerate both barrels (`node gremion-ui/scripts/interim-module-overlay.mjs`, `build-module-manifest.mjs`, `build-module-server-init.mjs`), add the nav anchor line once in `nav-schema.ts`.

**Interfaces.**

| Produces | Signature |
|---|---|
| `HandoverAccess` (`access.ts`) | `visibleUnitIds(user: {id: string; roles: readonly string[]}): Promise<{ admin: boolean; unitIds: readonly string[] }>` via `getOrgUnitIdsForUser`, admin by `it-admin` |
| `handoverFetch(path, init, actorId): Promise<unknown>` | adds `x-internal-auth`, `x-tenant-id`, `x-tenant-slug` from `getTenant()` and `x-actor-id`; env `HANDOVER_SERVICE_URL`, `INTERNAL_HANDOVER_SECRET`; one retry on idempotent GET, 5 s timeout; throws `HandoverServiceError(status, code)` |

**TDD.**
- [ ] **RED** `availability.test.ts`: `moduleUnavailability('handover')` is `null` after the flip (before: "kein Dienst"); the panel twin is byte-identical (existing test).
- [ ] **RED** `handover-i18n.test.ts` (in `gremion-ui/src/lib/i18n/`): every `handover.*` key exists in de and en, none empty, no `/\b(Sie|Ihr(e|en|em|er|es)?)\b/` in German values.
- [ ] **RED** `access.test.ts`: member of units A,B gets exactly `[A,B]`; role `it-admin` gets `admin:true`; any other role does not.
- [ ] **Code** per list. **Gates:** G-app plus `pnpm -C apps/control-panel exec vitest run`, `node scripts/check-pilot-module-defaults.mjs`, `node --test scripts/check-pilot-module-defaults.test.mjs scripts/check-unshipped-migrations.test.mjs scripts/check-module-source-parity.test.mjs`, `node scripts/check-module-docs.mjs`. Guard-efficacy: re-add `handover` to `FORBIDDEN_IDS`, watch the pilot-defaults test fail; restore. Commit.

---

## U5: Tracks, bindings, playbook (wave 3, depends U1, U3, U4b)

**Files.** (Integration tests insert event and signatory rows by raw SQL: U6 is not in this worktree.) Replace stubs `modules/handover/src/store/tracks.ts`, `src/http/routes/tracks.ts`; create `modules/handover/test/{tracks,playbook,visibility}.integration.test.ts`. App: create `modules/handover/app/lib/server/handover/backend/tracks-client.ts`, `.../tracks-service.ts`, `routes/api/handover/tracks/+server.ts`, `routes/api/handover/tracks/[id]/+server.ts`, `.../[id]/bindings/+server.ts`, `.../[id]/sections/+server.ts` with `*.test.ts` beside each.

**Interfaces.**

| Consumes | Produces |
|---|---|
| `looksLikeSecret`, `assertSectionShape` (U3); `HandoverAccess`, `handoverFetch` (U4b) | Leaf `tracks.ts`: `listTracks(sql, q: { unitIds: string[]; admin: boolean; actorId: string }): Promise<TrackRow[]>`, `createTrack(sql, input: { key; name; description; countersignRequired; proposalWindowDays; createdBy })`, `setBindings(sql, trackId, bindings: { kind: 'role'; roleId; resolvedOrgUnitId }[] \| { kind: 'org_unit'; orgUnitId }[])`, `setModules(sql, trackId, moduleIds: string[])`, `upsertSection(sql, ...)`; error `looks_like_secret` (422): `looksLikeSecret` runs in the leaf on every free-text write (title and body of every section type, track name and description) |
| | App `tracks-service.ts`: `listVisibleTracks(user)`, `createTrack(user, input)` (admin only; resolves each role id to its `org_unit_id` from kernel `committee_roles` before calling the leaf), `getTrack(user, id)` returning `null` (the route answers 404) when not visible, `saveSection(user, trackId, sectionId, body)` (unit members only) |

Visibility rule, enforced in the leaf query: admin, or `resolved_org_unit_id`/`org_unit_id` in the caller's unit ids, or the caller is a signatory of any event of the track, or the track is unbound and `created_by = actor`. Playbook edit: unit member (app checks) or admin.

**TDD.**
- [ ] **RED** `tracks.integration.test.ts` "creates a track bound to two roles (shared office) with one playbook": two bindings stored with kernel uuids and `resolved_org_unit_id`; `unique` violation on a duplicate binding maps to 409 `binding_exists`; a track with no binding is created and listed for admin only.
- [ ] **RED (Review Focus 4)** `visibility.integration.test.ts` "a member of unit B, a stranger and an id-guesser see nothing of unit A's track": `GET /tracks/:id` with `x-actor-id` of unit-B member and `units=B` returns 404 `not_found` (same body as a random uuid); list excludes it; the signatory of an event on A sees that track and no sibling track; an archived track is hidden from non-admin.
- [ ] **RED** `playbook.integration.test.ts` "access_credentials refuses secrets, accepts locations": body of ANY section type (`contacts` as well) `Passwort: hunter2hunter2` -> 422 `looks_like_secret` with `reason:'password_label'`; body `Ordner Finanzen, Aktenschrank 2` -> 200; a `guided` section with an unknown type -> 422; `free` section limited to `custom`; max 30 sections per track (31st -> 422 `section_limit`).
- [ ] App route tests: `getTrack` for a non-visible id answers 404 not 403; POST by a non-admin answers 403; payload without `name` 422. Phone class assertions live in U8.
- [ ] **Code**; GREEN: G-leaf with integration, G-app. Commit.

---


## U6: Event lifecycle in the leaf (wave 3, depends U1, U3)

**Files.** Replace stubs `modules/handover/src/store/{events,snapshots}.ts`, `src/http/routes/{events,snapshots}.ts`; create `modules/handover/test/{event-lifecycle,signing-lock,snapshot,redaction,erase-person}.integration.test.ts`. Tests insert track, section and binding rows by raw SQL (U5 is not in this worktree).

**Interfaces.**

| Consumes | Produces |
|---|---|
| U3 logic | `createEvent(sql, input: { trackId; outgoingUserId; outgoingName; incomingUserId: string\|null; incomingName; termEnd: string\|null; requiredSteps: {moduleId; stepId}[]; actorId }): Promise<EventView>` (inserts signatories outgoing and optional incoming, steps) |
| | `transition(sql, eventId, to, actorId)`: `PREPARING->READY` and `READY->HANDOFF` require `gate.ok`; `SIGNED` only via `finalize` |
| | `designateSignatories(sql, eventId, list: { partyKind; userId; displayName }[])`: 409 `signatories_locked` once any signature exists or the event is frozen; one outgoing required; at most one countersign, required when the track flag is set |
| | `sign(sql, eventId, signatoryId, { stepUpAt: string; capacity: string }, actorId)`: 403 unless `actorId === signatory.user_id`; 409 `wrong_state` unless the event is in HANDOFF; repeat returns the stored row (no second row); 422 empty `capacity`; `capacity` goes through `looksLikeSecret` |
| | `freeze(sql, eventId)`: HANDOFF only, `floor.ok` and `gate.ok` (422 `floor_not_met` with `missing`); builds the document (sections as they are now, signatories with capacity and `stepUpAt`, gaps, steps, stored contributions, retention block via `retentionAnchor`), runs `buildSnapshot`, inserts `handover_snapshot` plus `handover_snapshot_value` rows; idempotent (same `{snapshotId, contentHash}` on repeat); sets `frozen_at`. After freeze only gaps, answers, steps, contributions and signatory designation are refused (409 `frozen`); the living playbook stays editable because the snapshot is the copy |
| | `finalize(sql, eventId, { auditLogId; auditRowHash })`: requires a frozen snapshot, calls `handover_finalize_snapshot`, sets `state='SIGNED'`, `signed_at`; idempotent for the same ids, 409 `audit_mismatch` for others |
| | `EventView.snapshotPending = frozen && state !== 'SIGNED'` |
| | `redactValue(sql, snapshotId, path, reason, actor)` wrapping `handover_redact_value` |
| | `GET /people/:userId/records` -> `{ events: {eventId; paths: string[]}[] }`; `POST /people/:userId/erase`: replaces `display_name`/`outgoing_name`-style living fields with `'[erased]'`, redacts every snapshot value path naming the person, and replaces the user id in all tables with the pseudonym `erased-<first 16 hex of sha256(userId)>` (consistent, so `outgoing_user_id` stays NOT NULL and signatory rows stay distinct) |

Gap notes, questions and answers go through `looksLikeSecret` (422 `looks_like_secret`).

**TDD.**
- [ ] **RED** `event-lifecycle.integration.test.ts` "no required section can be silently empty": a required section with empty body blocks `PREPARING->READY` (422 `gate_open` with the item id); after `POST /gaps {sectionId, code, note}` it passes and the gap is in `EventView.gaps`; a witness plus `no_successor` gap meets the no-successor floor, a designated unsigned incoming party does not.
- [ ] **RED (Review Focus 3)** `signing-lock.integration.test.ts`: signing by another user 403; twice returns the same row (one `signed_at`); `PUT /signatories` after the first signature 409 `signatories_locked`; same user as outgoing and incoming 422 `same_person`; `stepUpAt` stored verbatim in the snapshot document; `finalize` before `freeze` 409 `not_frozen`; a gap note `Passwort: hunter2hunter2` 422 `looks_like_secret`.
- [ ] **RED** `snapshot.integration.test.ts`: `freeze` twice yields identical `contentHash`; `verifySnapshot` on the stored rows is ok; after freeze `POST /gaps` is 409 `frozen`; `finalize` twice with the same ids 200, other ids 409; SIGNED event shows `snapshotId`; `snapshotPending` true between freeze and finalize.
- [ ] **RED** `redaction.integration.test.ts`: redaction keeps `content_hash`, writes a redaction row, is idempotent per path. `erase-person.integration.test.ts`: after `POST /people/:id/erase` no table contains the user id or name, the event still loads, the snapshot `verifySnapshot` is ok.
- [ ] **Code**; GREEN: G-leaf with integration (`passed == collected > 0`). Guard-efficacy: remove the repeat-sign branch, watch the double-sign test fail, restore. Commit.

---

## U7: App event orchestration (wave 4, depends U2, U4b, U5, U6)

**Files.** Create under `modules/handover/app/lib/server/handover/`: `backend/events-client.ts`, `proposal.ts`, `signing.ts`, `audit.ts`, `contributions.ts`, `finish.ts`, `roles.ts`, `erasure.ts`, `kernel-reads.ts`, each with a `*.test.ts`; routes `routes/api/handover/events/+server.ts`, `.../events/[id]/+server.ts`, `.../events/[id]/{transition,signatories,gaps,steps,questions,answers,contributions,sign,finish}/+server.ts`, `.../events/proposals/+server.ts`, `.../snapshots/[id]/+server.ts`, each with a test. Replace leaf stubs `modules/handover/src/store/contributions.ts` and `src/http/routes/contributions.ts`, test `modules/handover/test/contributions.integration.test.ts`. Edit `register.server.ts` (adds `registerErasureHook`). Edit `gremion-ui/src/lib/server/audit-db.ts` and create `gremion-ui/src/lib/server/audit-db.once.integration.test.ts`.

**Interfaces.**

| Consumes | Produces |
|---|---|
| kernel `role_assignments`, `committee_roles`, `org_unit_members.term_start/term_end` read through `getDb()` in `kernel-reads.ts` (kernel core tables) | `proposeTurnovers(opts: { now: Date; windowDays?: number }): Promise<Proposal[]>`; `Proposal = { trackId; roleId: string\|null; unitId: string; outgoing: { userId; displayName }; incoming: { userId; displayName } \| null; termEnd: string }` |
| `evaluateStepUp`, `LOA` (`$lib/auth/step-up`), freshness pattern of `erasure/step-up.ts` | `signEvent(user, eventId, signatoryId, capacity): Promise<EventView>`; 401 `{ error: 'STEP_UP_REQUIRED', requiredLoa: 2 }` when `evaluateStepUp({loa, authTime}, LOA.STEP_UP, {nowMs, freshnessSeconds: 300})` is not ok; passes `stepUpAt = new Date(authTime*1000).toISOString()` |
| `audit-db.ts` | NEW `appendAuditOnce(entry: AuditEntry, lockKey: string): Promise<{ id: number; rowHash: string }>`: in one `getDb().begin` transaction it takes `pg_advisory_xact_lock(hashtextextended(lockKey, 0))`, selects an existing `audit_log` row with the same `field` and `new_value`, otherwise inserts through `writeAuditEntry(entry, tx)`, and returns that row's `id` and the chain hash column the migration-0043 trigger sets (the implementer reads 0043 for its name); `writeAuditEntry` and `readAuditLog` unchanged |
| `appendAuditOnce` | `finishEvent(user, eventId)`: `freeze` -> `appendAuditOnce({ userId: actorId, field: 'handover.signed', oldValue: null, newValue: `${eventId}:${contentHash}` }, eventId)` -> `finalize`; safe to call again at any point; called by the sign route when the last required signature lands and by `/finish` |
| the four providers (U2) via `getDataProvider` | `refreshContributions(eventId): Promise<Contribution[]>`: `orgUnitIds` come from the track's stored bindings read from the leaf (`resolved_org_unit_id`/`org_unit_id`), never from the client; per selected module one `PUT /contributions/:moduleId` with `status` `'ok'`, `'inactive'` (provider absent) or `'unavailable'` (throws or exceeds 5 s) |
| leaf `/people/:userId/records` and `/erase` (U6) | `handoverErasureHook` via `registerErasureHook`: calls the leaf's erase route for the erased user id |

Role matrix (`roles.ts`, one table, every route calls it): create event from a proposal or manually, designate signatories, remove a proposed incoming person: admin only. Transitions, gaps, step completion, contribution refresh: the outgoing person of that event or an admin. Questions: the incoming person (signatory `incoming`) of that event. Answers: the outgoing person. Reads: track visibility (U5 rule) or being a signatory of that event. Signing: only the designated signatory themself, with fresh step-up. Every route returns 404 (not 403) for an event or snapshot id the caller cannot see, and 403 only when the caller can see it but lacks the role.

Proposal rules (pinned): role-bound track: an assignment whose `end_date` is on or after today and within `windowDays` (track default 60) proposes an event; outgoing = its holder; incoming = holder of another assignment of the same role with `start_date >= outgoing.end_date`, else `null` (the outgoing assignment is deleted on archive, so a missing successor is the normal case); null `end_date`/`start_date`: no proposal, no throw; an `end_date` in the past with no SIGNED event is still proposed (late handover); outgoing equal to incoming: incoming dropped; two holders of one role: one proposal each, deduplicated per `(trackId, outgoing)` against open events. Unit-bound track: `org_unit_members` with `term_end` in the window, incoming `null`.

**TDD.**
- [ ] **RED (Review Focus 2)** `proposal.test.ts` table, `now = 2027-03-01`: (a) null end date -> `[]`; (b) end in 30 days, successor starting in 31 days -> incoming set; (c) no successor -> `incoming:null`; (d) same user both sides -> `incoming:null`; (e) two holders -> two proposals; (f) end date yesterday, no event -> proposed; (g) open event exists -> not proposed again; (h) end in 61 days, window 60 -> `[]`.
- [ ] **RED** `audit-db.once.integration.test.ts` (real Postgres, the gremion-ui integration config): two parallel `appendAuditOnce` calls with the same `newValue` produce exactly one `audit_log` row and equal `{id,rowHash}`; `verifyAuditChain()` is ok afterwards; a different `newValue` appends a second row.
- [ ] **RED (Review Focus 3)** `finalize-retry.test.ts` with injected failures: `appendAuditOnce` throws after `freeze` -> 502 `audit_pending`, event stays HANDOFF with `snapshotPending:true`; the next `finishEvent` finalizes with one audit row; crash after the audit write but before `finalize` -> next call returns the same `{id,rowHash}` and finalizes; two concurrent `finishEvent` calls end in one audit row and one SIGNED state; `audit_mismatch` is surfaced, never swallowed.
- [ ] **RED** `signing.test.ts`: authTime 301 s old -> 401 `STEP_UP_REQUIRED`; loa 1 -> 401; fresh -> leaf called with `stepUpAt`; not the signatory -> 403; last signature triggers `finishEvent` once.
- [ ] **RED** `roles.test.ts`: every cell of the matrix above, including the incoming person asking but not answering, and the outgoing person answering but not asking; per route a 404 case for a non-visible event id and for a random uuid with identical bodies.
- [ ] **RED (Review Focus 5)** `contributions.test.ts`: provider rejects -> stored `unavailable`, event page still loads; provider absent -> `inactive`; provider answering after 6 s -> `unavailable` (fake timers); 500 items -> stored 200, `truncated:true`; a client-supplied `orgUnitIds` in the request body is ignored; an `unavailable` required module blocks the gate until a gap is recorded. Leaf `contributions.integration.test.ts`: upsert idempotent per `(event, module, section_type)`; 409 `frozen` after freeze.
- [ ] **RED** `erasure.test.ts`: hook calls the leaf erase route with the user id; a leaf failure is reported as `failed` to the erasure orchestrator, not swallowed.
- [ ] **Code**; GREEN: G-app, G-leaf with integration, `pnpm -C gremion-ui exec vitest run --config vitest.integration.config.ts src/lib/server/audit-db.once.integration.test.ts`. Guard-efficacy: remove the advisory lock, watch the parallel test fail, restore. Commit.

---

## U8: Screens A: track list, track page, admin (wave 4, depends U4b, U5)

**Files.** Replace `modules/handover/app/routes/handover/+page.{server.ts,svelte}`; create `routes/handover/tracks/[id]/+page.{server.ts,svelte}`, `routes/handover/admin/+page.{server.ts,svelte}`, API routes `routes/api/handover/tracks/[id]/archive/+server.ts` and `.../[id]/modules/+server.ts` (the PATCH of `tracks/[id]` from U5 carries the countersign switch), `lib/components/handover/{TrackList,TrackCard,PlaybookSection,SectionEditor,BindingPicker,ModuleSelection}.svelte` with `.test.ts` each. Catalogue keys `handover.track.*`, `handover.admin.*` appended to both JSON files (the only JSON editor in wave 4).

**Interfaces.**

| Consumes | Produces |
|---|---|
| `listVisibleTracks`, `getTrack`, `saveSection` (U5) | `/handover` load: `{ tracks: TrackCard[] }`; `/handover/tracks/[id]` load: `{ track, sections }`, `error(404)` when `getTrack` is null; `/handover/admin` admin-only (403 otherwise): create, bind (pickers from kernel `listOrgUnits`/`listRoles`), archive, countersign switch, contribution selection (`PUT modules`) |

**TDD.**
- [ ] **RED** component tests (jsdom): `SectionEditor` shows the `access_credentials` help text (key `handover.track.access.help`: never enter passwords), renders the leaf's `looks_like_secret` refusal as `handover.error.looks_like_secret` and keeps the typed text; inputs `font-size: 16px`, buttons `min-height: var(--touch-target-min)`.
- [ ] **RED** load tests: non-member -> 404; member sees the track; admin page as non-admin -> 403; archive and modules routes admin-only and 404 for a non-visible id; module off -> existing route gate 403 (`module-landing-wiring.test.ts` extended with the segment).
- [ ] **RED** `track-bindings.test.ts`: binding two roles posts both kernel ids; a later role rename changes nothing stored.
- [ ] **Code**; GREEN: G-app. Commit.

---

## U9: Screens B: start, designate, event, snapshot, PDF, end of term (wave 5, depends U7, U8)

**Files.** Create `modules/handover/app/routes/handover/events/new/+page.{server.ts,svelte}` (start a handover: manual form, or accept a proposal from `proposeTurnovers`), `routes/handover/events/[id]/+page.{server.ts,svelte}`, `routes/handover/events/[id]/signatories/+page.{server.ts,svelte}` (designate: person picker over `listOrgUnitMembers` of the track's units plus a free pick for the witness path and unit-bound tracks; admin only), `routes/handover/snapshots/[id]/+page.{server.ts,svelte}`, `routes/handover/snapshots/[id]/pdf/+server.ts`, `routes/handover/term/+page.{server.ts,svelte}`, `lib/server/handover/pdf.ts` (`renderSnapshotPdf(doc: SnapshotDocument, labels: Record<string,string>): Promise<Uint8Array>`, `pdf-lib`, from the fork's `handover-pdf.ts`/`handover-export.ts`, rewritten), `lib/server/handover/export.ts` (`snapshotToMarkdown`, `verifyIntegrity` over `verifySnapshot`), `lib/components/handover/{GatePanel,SignatoryList,SignatoryPicker,StepList,SignButton,QuestionThread,ContributionSection,SnapshotView,TermOverview,ProposalBadge}.svelte`, tests beside each. Edit U8's track page (`routes/handover/tracks/[id]/+page.{server.ts,svelte}`) to add the snapshot list `{ id; termEnd; signedAt }[]`, and `routes/handover/+page.{server.ts,svelte}` to add the proposals badge (admin only, count from `proposeTurnovers`). Catalogue keys `handover.event.*`, `handover.snapshot.*`, `handover.term.*`, `handover.pdf.*` (the only JSON editor in wave 5).

**Interfaces.**

| Consumes | Produces |
|---|---|
| `events-client`, `signEvent`, `finishEvent`, `refreshContributions`, `roles` (U7); `EventView.snapshotPending` (U6) | Event page load `{ event: EventView, labels, canSign, canEdit }`; actions `transition`, `addGap`, `completeStep`, `ask`, `answer`, `refresh`, `sign` (on 401 `STEP_UP_REQUIRED` redirects to `/auth/step-up`), `finish` (shown when `event.snapshotPending`; also runs automatically after the last required signature through U7) |
| | `GET /handover/snapshots/[id]/pdf` -> `application/pdf`, `Content-Disposition: attachment; filename="handover-<anchor-date>.pdf"`; 404 when not visible |
| | `/handover/term?from&to`: events of the term with state; a view only |

**TDD.**
- [ ] **RED (Review Focus 5)** `pdf.test.ts`: document with umlauts (`Übergabe für Büro Größe`), an emoji, a 200-character word without spaces and 500 contribution items renders without throwing, starts with `%PDF`, has more than one page, the long word is wrapped (no line wider than the page, asserted on the layout helper's returned lines); each signature row shows person, time and capacity; retention block shows `RC-HND-TRACK`, 2 years and the `retainUntil` date with its anchor; WinAnsi-unsupported characters become `?`.
- [ ] **RED** `export.test.ts`: `verifyIntegrity` true for stored data, false after changing one character; true after a redaction with the path listed.
- [ ] **RED** page tests: start screen creates an event from a proposal and from manual input (incoming optional); signatory picker saves the witness path with a `no_successor` gap prompt; StepList completes a step; GatePanel lists each open item with a "record gap" action; a non-signatory sees no sign button; `SignButton` and picker rows `min-height: var(--touch-target-min)`; `snapshotPending` shows the finish action; SIGNED shows the snapshot link and no editing control; snapshot page read-only; term view lists three events in three states; badge shows only for admins; track page lists snapshots.
- [ ] **RED** load tests: non-visible event/snapshot -> 404; a signatory sees their event but no sibling event.
- [ ] **Code**; GREEN: G-app. Commit.

---

## U10: Enable path evidence and acceptance on the test customer (wave 6, depends all)

**Files.** Create `modules/handover/test/{lifecycle,tenant-isolation}.integration.test.ts`, `modules/handover/test/acceptance.integration.test.ts`, `gremion-ui/tests/e2e/handover.spec.ts`, `docs/runbooks/handover-enable.md`. Modify `infra/host/bin/gremion-isolation` (only as stated below), `scripts/verify/suites/isolation-tenant.mjs` (`ISOLATION_TENANT_MODULES` += `handover`, `realPgApp('handover', [...])`) and `scripts/verify/isolation-tenant.test.mjs`, `docs/ops/isolation-evidence.md` (handover row, "no result for" sentence), `docs/runbooks/tenant-lifecycle.md` (pointer), `modules/handover/README.md`/`.de.md` (final), `docs/modules.md`/`.de.md` status.

Enable path (no board-style refusal applies: handover has no prior data, so none of `ensureBoardLocation` is needed): operator runs the panel `enable_module` request for the customer; `enableCustomerModule` runs deny list, loaded version (`rp-hnd-record`), pre-flight (isolation result for the release tip + DPIA decision row) then `enableModule`, which creates `t_<hex32>__handover`, applies `migrations/`, grants `m_handover_app`; the reconciler (U4b: `PLATFORM_FOLLOWED_CATALOGUE_IDS`) sets `config.modules.handover = true` within about a minute.

**TDD.**
- [ ] **RED** `lifecycle.integration.test.ts` (mirror `modules/calendar/test/lifecycle.integration.test.ts`): `enableModule` on an ACTIVE customer creates the database and applies 001-002, the leaf serves it; `disableModule` exports under `rp-hnd-record`, blocks (leaf answers `404 tenant_not_provisioned`), re-enable unblocks with the same tracks.
- [ ] **RED** `tenant-isolation.integration.test.ts` (kind `real-pg-app`): three customers, real route handlers and real leaf, vectors: track list, track by id, event, snapshot, PDF, contribution write, erasure hook; customer A's rows and fingerprint unchanged after B's actions; positive controls (B reads its own); no skipped case (`passed == collected`). `node scripts/verify/verify.mjs --only isolation:tenant` records the stamped file.
- [ ] **RED** `acceptance.integration.test.ts` (real Postgres, fake kernel reads): create track bound to a role, `proposeTurnovers` -> event -> fill required sections -> READY -> HANDOFF -> both sign with fresh step-up -> `finishEvent` -> SIGNED; asserts: snapshot hash equals recomputed, one `handover.signed` audit row whose `new_value` ends in the hash, `verifyAuditChain()` ok, PDF fetch 200, a stranger 404, and with the module disabled (`config.modules.handover=false`) `/api/handover/*` answers 403 while board, calendar and `/dashboard` still load.
- [ ] **E2E** `handover.spec.ts` (Playwright, base URL from `HANDOVER_E2E_BASE_URL`, skipped with a printed reason when unset): admin creates a track, a member fills the playbook on a 375-px viewport (asserts no horizontal scroll and 44-px buttons), outgoing and incoming sign, PDF downloads. Run by the operator against the test customer after the redeploy (runbook step: redeploy, then run the spec against the running system, never only the repo).
- [ ] **Create-time list stays closed:** `infra/host/bin/gremion-isolation` pins `PILOT_MODULES` (line ~67) and compares recorded results to it (line ~252). U10 leaves `PILOT_MODULES` and the panel create form alone, adds a test that handover is absent from the create-time tickable list, and, only if the equality check fails with the extra `handover` result, widens that one comparison to `PILOT_MODULES` plus opt-in ids (bats case in `test/host/`).
- [ ] Runbook content: order (kernel merge, image build, `COMPOSE_PROFILES` render via `gremion-init-secrets`, `up -d`, `enable_module`, DPIA decision, wait for reconciler, verify `docker inspect` shows `handover-service` healthy and `docker exec` env has `GREMION_HANDOVER_PG_URL`), counsel items (RC-HND-TRACK reading, legal-hold framing, whether `rp-hnd-record` is the right export profile) before the first real handover.
- [ ] **Gates:** G-app, G-leaf with integration, `node --test scripts/verify/isolation-tenant.test.mjs`, `node scripts/verify/verify.mjs --only isolation:tenant`. Commit.

---


## Self-review against the design

- Coverage: tracks and playbook (U5, U8), bindings with kernel ids (U1, U5), event states, gate and gaps (U3, U6), signing as designed with step-up (U6, U7), start and designate screens (U9), proposal from role_assignments and org_unit_members (U7), snapshot with audit link (U6, U7), PDF (U9), end-of-term view (U9), admin (U8), four contributions (U2, U7), location-only secret guard on every free-text write (U3, U5, U6), retention with a recorded anchor (U3, U9), all guards of 5.5 (U4a, U4b), enable path with isolation evidence (U10), erasure by redaction and pseudonymisation (U1, U6, U7). Deliberately not built: expiry purge of tracks after two years, finance contribution, vault links.
- Type consistency: `EventView` (now with `snapshotPending`), `HandoverSectionResult`, `looksLikeSecret` reasons and error codes `looks_like_secret | signatories_locked | frozen | not_frozen | audit_mismatch | gate_open | floor_not_met | same_person` are used identically in leaf, app and tests.
- Disjointness per wave: W1 (U1 owns `modules/handover/**` plus module.json, compose service, catalogue rows; U2 owns runtime-registry, types.ts and the four provider files), W2 (U3 `src/logic` + `test/logic`; U4a infra/host/bats/compose.app; U4b app shell, classification, docs, guards), W3 (U5 tracks files; U6 events/snapshots files), W4 (U7 events app, `audit-db.ts`, contributions leaf; U8 screens and JSON), W5 and W6 single unit. Shared files edited in more than one wave: both i18n JSON files (U4b, U8, U9: own namespace lines only; the integrator keeps both sides on a textual conflict), generated barrels (regenerated by U4b only), `modules/handover/README*` (U1 then U10), U8's track and list pages (U8 then U9).
