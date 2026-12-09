**English** | [Deutsch](./README.de.md)

# handover

Handover of an organisation's records to its successors: tracks per office, a handover event with
signatories, and a sealed snapshot of what was handed over. Status: **built, opt-in; enabled per customer by the operator**
([docs/modules.md](../../docs/modules.md)). This directory holds the leaf service, its
database, its platform declaration and the app half (`app/`). The leaf's routes for tracks, the playbook, events and
snapshots are in place; the app has the track, event and snapshot routes and the screens for the track list, the track page (the playbook and its sealed snapshots), the admin page, starting a handover, naming the signatories, the handover itself (gate, gaps, steps, questions, signing), the sealed snapshot with its PDF and the end-of-term overview. A customer starts without the module and the operator enables it per customer.

| | |
|---|---|
| Directory / `module.json` id | `handover` |
| Manifest id (`config.modules` key) | `handover` (off by default; not selectable at creation, not switchable by a council) |
| Package | `handover-service` |
| Leaf service | boots, guards and answers `/healthz`; under `/api/v1` it serves tracks (bindings, contribution selection, playbook), events (states, signatories, gaps, steps, questions, the stored contributions of the modules), sealed snapshots with redaction, and the records and erasure of a person |

## Layout

| Path | Contents |
|---|---|
| `src/` | The leaf service: `app.ts` (the one construction path), `http/` (router, guard, server, one route file per area), `store/` (the tenant database seam and one store file per area, `people.ts` for the erasure of a person). |
| `app/` | The in-process half the interim overlay puts onto `gremion-ui/src`: the manifest, `lib/server/handover/` (the scope of who sees which track in `access.ts`, the client of the leaf in `backend/http.ts` and `backend/tracks-client.ts`, the rules of who may do what with tracks in `tracks-service.ts`; for events the role table in `roles.ts`, the client in `backend/events-client.ts`, signing with step-up in `signing.ts`, the retry-safe finish with its audit entry in `finish.ts` and `audit.ts`, the contributions of the modules in `contributions.ts`, the turnover proposals in `proposal.ts` and the erasure hook in `erasure.ts`; the loads and form actions of the event screens in `event-screens.ts` and `screen-actions.ts`; the PDF in `pdf.ts` and the Markdown export in `export.ts`), `lib/handover/` (vocabularies, date format, the shape of the sealed document), `lib/components/handover/` (the track list, the playbook section and its editor, the pickers of the admin, and the parts of the event page: gate, steps, signatories, questions, contributions, the snapshot and the end-of-term view), the track routes under `routes/api/handover/tracks`, the event and snapshot routes under `routes/api/handover/events` and `routes/api/handover/snapshots`, the pages `/handover` (track list, with the badge of upcoming turnovers for an admin), `/handover/tracks/[id]` (playbook and snapshots), `/handover/admin`, `/handover/events/new` (start), `/handover/events/[id]` (the handover), `/handover/events/[id]/signatories` (designation), `/handover/snapshots/[id]` (the sealed snapshot), `/handover/snapshots/[id]/pdf` (its PDF download) and `/handover/term` (the end-of-term overview). Its texts are the `handover.*` keys of the message catalogue. |
| `migrations/` | Leaf schema, the sealing migration and the generated `manifest.json`. |
| `scripts/build-migration-manifest.mjs` | Writes `migrations/manifest.json` (SHA-256 per migration); runs as `prebuild`. |
| `Dockerfile` | Image of the leaf; the build context is the repository root. It copies this module's `package.json`, `migrations`, `src` and `scripts` and nothing else. |
| `test/` | Unit tests, integration tests against a throwaway PostgreSQL, a bundle smoke test. |

## What `module.json` declares

Schema version 1, runtime version `1.0.0`. The module has its own database on the PostgreSQL
service `handover-postgres` (migrations in `migrations/`) and an export (`pg_dump`, retention profile
`rp-hnd-record`, an RC-HND-* profile of the retention catalogue). No timed jobs, no platform server.
One database per customer, `t_<hex32>__handover`: enabling the module creates it and applies
`migrations/` through `runMigrations` from `@gremion/tenant-store`; the leaf only opens it, never
creates or migrates, and connects as the module's app role `m_handover_app`.

## Database

`001_init.sql` creates the ten operational tables: `handover_track`, `handover_track_binding`,
`handover_track_module`, `handover_section`, `handover_event`, `handover_event_signatory`,
`handover_event_gap`, `handover_event_step`, `handover_event_question` and
`handover_event_contribution`. Identifiers that come from the kernel (users, roles, organisational
units) are stored as plain `uuid` or `text`, without foreign keys, because they would cross databases.
A person has at most one open event per track (a partial unique index).

`002_snapshot_immutability.sql` creates the three snapshot tables, `handover_snapshot`,
`handover_snapshot_value` and `handover_snapshot_redaction`, and seals them in the same file, so none
of them ever exists unsealed. A trigger refuses every UPDATE and DELETE unless the connected role owns
the table (the role that ran the migrations), and refuses a DELETE on `handover_snapshot` for everyone.
Three `SECURITY DEFINER` functions are the only way to change a sealed row, each doing one thing:
`handover_finalize_snapshot` sets the audit anchor once, `handover_redact_value` removes one field's
value and salt and records the redaction, and `handover_pseudonymise_redaction_actor` replaces a user
id in the redaction log. Inserts are guarded the same way: a snapshot row is inserted without its audit
anchor, a finalized snapshot takes no further values, and a redaction row exists only through
`handover_redact_value`. No session variable or setting turns the guard off. The guard is the trigger
and not the privileges, because the lifecycle grants the app role UPDATE and DELETE on all tables again
after every migration run. The file grants the three functions to `m_handover_app`, so that role has to
exist when it runs: the lifecycle creates it first, and a database migrated by other means must create
it before (the migration fails loudly otherwise).

A schema gate checks the applied files against `migrations/manifest.json` before a customer's database
is used; the leaf answers `404 tenant_not_provisioned` for a customer that has no such database and
`503 schema_not_current` while it is behind.

## Configuration

| Variable | Used by | Meaning |
|---|---|---|
| `HANDOVER_SERVICE_URL` | kernel app | Base URL of the leaf; the app env template points it at the leaf of the same colour. |
| `INTERNAL_HANDOVER_SECRET` | both | Shared secret in the `x-internal-auth` header. Unset: the leaf boots and every guarded route answers 403. |
| `GREMION_HANDOVER_PG_URL` | leaf | PostgreSQL server of the module, as the module's app role; the database name is replaced per tenant. Required, there is no default; the leaf refuses to start without it. |
| `HANDOVER_APP_PASSWORD` | leaf | The password of `m_handover_app`; `gremion-init-secrets` takes it from the file the module lifecycle sets the role from, so the URL and the role cannot disagree. |
| `PORT` | leaf | Listen port, default 8080. |
| `HANDOVER_PG_USER`, `HANDOVER_PG_PASSWORD` | compose | Superuser of the `handover-postgres` service (profile `handover`). The password has no default. |

The module's PostgreSQL server is the `handover-postgres` service and the leaf is `handover-service`, both
under the compose profile `handover`, which a pilot host renders from `infra/host/module-profiles.json`.

## Tests

`pnpm --filter handover-service test` runs the unit tests. The integration tests need a throwaway
PostgreSQL on a port other than 5432 and the variable `HANDOVER_TEST_PG_URL`; without it the run fails
instead of skipping. `pnpm --filter handover-service test:bundle` builds the bundle and boots it. The lifecycle suite
(`test/lifecycle.integration.test.ts`) also runs `disableModule`, whose export needs `pg_dump` inside the scratch
container: it takes the container from `HANDOVER_TEST_PG_CONTAINER`, or the one that publishes the port of
`HANDOVER_TEST_PG_URL`, and fails when it finds neither.

## Enabling it, and the evidence

A customer starts without the module and it cannot be ticked when a customer is created; the operator files the
panel request `enable_module` for the customer, in the order of
[docs/runbooks/handover-enable.md](../../docs/runbooks/handover-enable.md) (release and compose profile, isolation
evidence, the request with its DPIA decision, the reconciler, the end-to-end spec against the running system, and the
questions for counsel that are settled before the first real handover).

What proves it, and where:

| Proof | Where |
|---|---|
| The enable path on the real lifecycle: create and migrate the database, the leaf serves it; switch-off exports under `rp-hnd-record` and blocks (`404 tenant_not_provisioned`); switching on again brings the same tracks back | `test/lifecycle.integration.test.ts` |
| Cross-customer isolation (three customers, the real leaf and route handlers); this is the `isolation:tenant` case of the module | `app/lib/server/handover/tenant-isolation.integration.test.ts` |
| Acceptance of a whole handover on real Postgres: track, proposal, event, signing with step-up, the audit entry and its chain, the PDF, a stranger, the module off | `app/lib/server/handover/acceptance.integration.test.ts` |
| The same against the running test customer, on a phone viewport | `gremion-ui/tests/e2e/handover.spec.ts` (run by the operator; skipped when `HANDOVER_E2E_BASE_URL` is unset) |

The two app-side suites run in `gremion-ui`'s integration lane (the overlay puts them under `gremion-ui/src`) and share
`app/lib/server/handover/integration.testkit.ts`.
