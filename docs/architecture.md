# Architecture

This is the operational/technical layer for the Gremion **governance kernel** — the
component topology, the auth flow, the data layout, and the kernel-internal seams
(module SDK, boundary enforcer, DB pool, auth helpers, nav schema). For the
project's vision, the open-core boundary, and the governance charter, see
[`docs/about-gremion.md`](about-gremion.md) — this document does not duplicate that
material.

Gremion is the open core carved out of the StuRaOS monorepo. Two app names run
through the code and the diagrams below: **`gremion-ui`** (the authenticated
SvelteKit admin shell) and **`gremion-public`** (the read-only public portal).
Both are a **non-normative reference shell** — what the kernel was extracted
with, not a ratified UI contract. The kernel itself is identity, multi-tenancy,
the governance domain (committees, members, the org-unit tree, protocols,
resolutions/Beschlüsse, the public portal), the governance invariant hooks, and
the module SDK. Feature modules — elections, votes, newsletter (the `publishing`
directory), calendar, files, messages (the `messaging` directory), board, content,
finance, vault, handover — attach over the module SDK, as an in-process app half
overlaid onto `gremion-ui` at build time and/or as a separate leaf service. This
tree carries them under [`modules/`](../modules); [`docs/modules.md`](modules.md)
lists each one with its status. The kernel's own manifests are only `core` and
`governance`, and the kernel never imports a module by name.

## Component overview

The stack is split into **two tiers** that meet only on the external
`${STACK}_state` and `${STACK}_edge` networks (placement, limits and the guard in
[`docs/ops/pooled-stack-layout.md`](ops/pooled-stack-layout.md); the deployment
shape in [`docs/deployment-architecture.md`](deployment-architecture.md)):

- the **state project** (`${STACK}-state`), defined by
  [`docker-compose.yml`](../docker-compose.yml) plus, in production,
  [`docker-compose.prod.yml`](../docker-compose.prod.yml): databases, identity,
  the broker, the edge and the log pipeline. Every persisted volume lives here.
- the **app tier**, defined by [`docker-compose.app.yml`](../docker-compose.app.yml)
  and instantiated twice as `${STACK}-app-blue` and `${STACK}-app-green`, so a
  colour switch never touches a persisted volume. In local dev
  [`docker-compose.app.dev.yml`](../docker-compose.app.dev.yml) adds the loopback
  ports.

```
Internet
    │  HTTPS
    ▼
┌──────────────────────────────────────────────────────────────┐
│  traefik            (profiles:[production]) — TLS, per-tenant  │
│                      Host routing, rate limiting              │
│  docker-socket-proxy (profiles:[production]) — read-only       │
│                      Docker API for Traefik's provider        │
└───────┬───────────────────────┬──────────────────────┬────────┘
        │ /                       │ /auth                 │ public.<domain>
        ▼                         ▼                       ▼
┌────────────────┐        ┌───────────────┐      ┌────────────────┐
│  gremion-ui      │        │   keycloak    │      │  gremion-public  │
│  SvelteKit     │        │  Quarkus JVM  │      │  SvelteKit     │
│  (app shell +  │        │   (OIDC IdP)  │      │  (read-only,   │
│   governance)  │        │               │      │   no auth)     │
└───────┬────────┘        └───────┬───────┘      └───────┬────────┘
        │                         │                      │ read-only role
        │ tenant pool             │ keycloak DB          │
        ▼                         ▼                      ▼
┌──────────────────────────────────────────────────────────────┐
│  postgres — control DB (tenant registry + fleet-migration     │
│             ledger) · platform DB · keycloak · the kernel DB  │
│  <id>-postgres — one server per module and per service        │
└──────────────────────────────────────────────────────────────┘

  nats     — JetStream broker, nkey auth, one account per tenant
  legal    — static legal/portal pages (Impressum, GDPR)
  vector   — log pipeline with IP pseudonymisation (tails Traefik logs)
  mailpit  — SMTP catcher, dev only (profiles:[dev], port 1025)
```

The third arrow is the portal's configured origin (`gremion-public` sets `ORIGIN`
to `https://public.<domain>` unless `PUBLIC_PORTAL_HOST` names another host), not
a route that exists by default: a public host reaches the portal only through the
hand-placed router file of
[runbooks/public-portal-host.md](runbooks/public-portal-host.md)
([runbooks/tenant-edge.md](runbooks/tenant-edge.md#topology)).

State project, started without a profile: `postgres`, `governance-postgres`,
`nats`, `keycloak`, `legal`, `vector`.

| Service (state project) | Role |
|---|---|
| `postgres` | The shared server: the `keycloak`, `gremion` and `control` (tenant registry) databases, the `gremion_platform` database (provisioning ledger plus the access-record and council-request functions), and each customer's kernel database `t_<hex32>__kernel` |
| `<id>-postgres` | One PostgreSQL 18 server per module, started by that module's compose profile: `board`, `calendar`, `content`, `finance`, `handover`, `newsletter`, `vault`, `messaging` |
| `governance-postgres` | The governance service's server: one database per customer, `t_<hex32>__governance`. Not profile-gated |
| `nats` | The JetStream broker. nkey authentication only, one account per tenant; see "Migrating the wire-subject root" below |
| `keycloak` | OIDC/SSO identity provider; starts with `master` only and no realm of ours (B-01: the boot-time realm import is deleted), relative path `/auth` |
| `legal` | Static legal/portal pages (Impressum, GDPR) served by a non-root nginx |
| `vector` | Log pipeline: tails Traefik access logs, pseudonymises IPs, enforces retention |
| `mailpit` | Dev-only SMTP catcher (`profiles: [dev]`, `:1025`); a tenant sends to it, or to a real relay, through its own SMTP settings — see [`docs/runbooks/email-smtp.md`](runbooks/email-smtp.md) |
| `traefik`, `docker-socket-proxy` | The edge, under `profiles: [production]` |
| `pgbouncer`, `fallback` | Added by `docker-compose.prod.yml` (`fallback` under `profiles: [production]`) |
| `matrix` (Synapse), `nextcloud` with `nextcloud-postgres` and `nextcloud-redis`, `collabora`, `livekit`, `element-call` | The collaboration services behind the `messaging`, `nextcloud`, `collabora` and `video` profiles |

| Service (app tier) | Role |
|---|---|
| `gremion-ui` | The authenticated SvelteKit app shell — dashboard, settings, system status, and the governance surface (committees, members, protocols, resolutions, portal admin), plus the overlaid module halves |
| `gremion-public` | The read-only public portal (configured origin `public.<domain>`, or one host of the customer's own with a hand-placed router file, [runbook](runbooks/public-portal-host.md)) — no auth, no sessions, connects to the governance DB through a read-only role |
| `control-panel` | The operator shell ([`apps/control-panel`](../apps/control-panel)): lists the customers and submits provisioning requests; it mutates nothing itself |
| `kernel-api` | The kernel API ([`services/kernel-api`](../services/kernel-api)): tenancy resolution and the module registry, spec-first. `kernel-api-migrate` is its migration one-shot (profile `kernel-api-migrate`) |
| `migrate`, `tenant-create` | One-shots (profiles `migrate` and `tenant-create`): the fleet migration and the customer provisioning run |
| `calendar-service`, `content-service`, `newsletter-service` | The module leaf services, one profile each |

A new customer adds databases, a realm and a broker account — never a container.

The **production profile** (`profiles: [production]` in `docker-compose.yml`) adds
`traefik` and `docker-socket-proxy`; the prod overlay
([`docker-compose.prod.yml`](../docker-compose.prod.yml)) adds `pgbouncer` and
`fallback` (the latter under the same profile) and enables internal Keycloak TLS. `cloudflared` is gone: it is not in the
topology, and `scripts/check-pooled-stack.mjs` fails a render that carries it. In local dev these are
skipped and services are reached on direct `127.0.0.1` ports
([`docker-compose.override.yml`](../docker-compose.override.yml),
[`docker-compose.app.dev.yml`](../docker-compose.app.dev.yml)).

Quick start (see also the [Makefile](../Makefile) targets):

```sh
./scripts/setup.sh      # creates .env from .env.example, generates secrets, starts services
make logs               # follow logs
make ps                 # container state; curl -sf http://localhost:3001/healthz for gremion-ui
```

`setup.sh` writes `.env` itself and skips secret generation when the file already
exists, so do not copy `.env.example` by hand first. On a fresh clone the first
run stops at the image build until `TENANT_PROXY_SHARED_SECRET` is added to that
`.env`; the two-run sequence, and why the app on port 3001 then answers only
requests that carry the resolver headers, is in
[LOCAL_TESTING.md](LOCAL_TESTING.md#quick-start).

## Authentication flow (OIDC/SSO)

Authentication is centralised in Keycloak. The app shell uses Auth.js with the
Keycloak OIDC provider.

```
User visits the app shell (gremion-ui)
       │  Not authenticated
       ▼
Keycloak login page (<host>/auth)
       │  User enters credentials
       ▼
Keycloak validates + issues ID token + access token
       │  Redirect back with auth code
       ▼
gremion-ui exchanges the code for tokens at Keycloak
       │  Tokens verified
       ▼
Session established — subsequent visits are auto-authenticated (SSO)
```

Server-to-server OIDC (token / userinfo / JWKS / refresh, plus the Admin REST used
by governance committee provisioning) runs over **internal TLS** in production
(`AUTH_KEYCLOAK_INTERNAL`, `KEYCLOAK_ADMIN_URL` → `https://keycloak:8443/auth`,
realm `sslRequired: all`). The dev override drops these to plain
`http://keycloak:8080` and `sslRequired: external` so local `http://localhost`
login works without per-developer CA trust.

The kernel keeps the full Keycloak **LoA/ACR step-up** plumbing — a fresh
elevation is valid for `STEPUP_FRESHNESS_SECONDS` (default 300) before a re-prompt.
Kernel actions use it too: the module switch and the erasure orchestrator both
require a fresh LoA 2 (`gremion-ui/src/lib/server/module-switch/step-up.ts`,
`gremion-ui/src/lib/server/erasure/step-up.ts`).

## Database layout

All data lives in PostgreSQL, partitioned into the control plane, the platform
database, the per-tenant data plane, and the Keycloak store. Module data and the
governance service's data sit on their own servers (below).

| Database / scope         | Owner            | Contents |
|--------------------------|------------------|----------|
| `control`                | `control` user   | Tenant registry + fleet-migration ledger (`gremion-ui/migrations-control/` — `001_tenant_registry.sql` (`tenant`, `tenant_provisioning_resource`), `002_tenant_migration_runs.sql`, `003_tenant_uniques.sql`, `004_tenant_domain.sql` (the host → tenant binding), `006_boundary_ids_uuidv7.sql`) |
| `gremion_platform`       | the platform owner | The provisioning ledger (`plt.*`) and the narrow functions the apps call (`oac.list_access_records`, the council request functions); its migrations are `packages/tenant-store/src/lifecycle/platform-migrations/` |
| per-customer kernel DB `t_<hex32>__kernel` | its own owner, app and purger roles | The kernel/governance data of one customer: committees, members, the org-unit tree, protocols, resolutions/Beschlüsse, portal content, plus the hash-chained audit log (INV-1) |
| per-customer module DBs `t_<hex32>__<module>` | per module | One database per (customer, module) on that module's own server (D13, `packages/tenant-store/src/names.ts`) |
| per-customer governance DB `t_<hex32>__governance` | per customer | On `governance-postgres`, created by `tenant-create` |
| `keycloak`               | `keycloak` user  | Realms, users, sessions, tokens |

`<hex32>` is the customer's UUIDv7 without hyphens. A customer's data plane is
its set of databases, a Keycloak realm and a broker account; it costs no
container.

The `gremion-public` portal reads the governance DB through a dedicated **read-only
role** (`gremion_public_reader`, `GREMION_PUBLIC_DB_URL`), created by
`docker/postgres/init-databases.sh` because the migration that would otherwise
create it runs as the `gremion` user, which lacks `CREATEROLE`.

The module servers (`<id>-postgres`) and `nextcloud-postgres` start only under
their compose profile. Keycloak's only application data is its own realm/session
state.

### Multi-tenancy

`gremion-ui` is multi-tenant. A tenant is selected by the **whole host** the edge
forwards: `x-forwarded-host` is looked up in the control registry's `tenant_domain`
table (host is its primary key; custom domains are supported, and nothing is derived
from the leftmost label or from an apex default). The kernel boots with zero tenants.
The **tenant resolver** fails closed: an absent or unparseable `x-forwarded-host`,
a host that disagrees with the edge `Host`, an unbound host and a deleting/deleted
tenant are all 404; a suspended tenant gets the branded 503; an unreachable control
DB is a 503 with `Retry-After`. Once `TENANT_PROXY_SHARED_SECRET` is set, a request
lacking the edge-injected `x-proxy-trust` is 403'd before any registry lookup
(`gremion-ui/src/lib/server/tenant/resolve.ts`). The host normaliser is shared with
the kernel API through `@gremion/tenancy-core`. The control-plane registry is the
source of truth for the tenant set and drives fleet migrations across every tenant DB.

The control DB connection (`CONTROL_DATABASE_URL`) deliberately targets
`postgres-<stack>:5432` **directly** and is not re-pointed through PgBouncer in the prod
overlay — the registry is the direct term in the connection budget and its reads
are cached.

## Database client lifecycle (`getDb()`)

`gremion-ui` reaches Postgres through a **request-scoped, per-tenant** SQL pool, not
a process-global singleton. `getDb()`
([`gremion-ui/src/lib/server/db.ts`](../gremion-ui/src/lib/server/db.ts)) resolves the
canonical tenant from `AsyncLocalStorage` and returns that tenant's pool from a
bounded, draining LRU registry
([`db/pool-registry.ts`](../gremion-ui/src/lib/server/db/pool-registry.ts),
`POOL_REGISTRY_MAX` pools):

```ts
export function getDb(): Sql {
  return getPoolForTenant(requireTenant())
}
```

Properties this shape guarantees:

- **No connection at import time.** SvelteKit's build / prerender phases never
  touch Postgres; the pool is only materialised inside a request (or an explicitly
  tenant-scoped boot/cron task wrapped in `runWithTenant(ctx, …)`).
- **Fail-closed tenancy.** `requireTenant()` *throws* on an empty
  AsyncLocalStorage store rather than defaulting to tenant #1, so a missing tenant
  context is a hard error, never a silent cross-tenant read.
- **Boot resilience.** `waitForDbReady()` retries transient startup races
  (`isTransientDbStartupError` — SQLSTATE `57P03`, connection-refused, etc.) within
  a bounded budget, so a reboot race where Docker starts `gremion-ui` before Postgres
  is ready recovers instead of latching unhealthy. Genuine faults (bad creds, a
  real schema bug) are rethrown immediately.

Keep using `getDb()` inside handler/service functions, never at module top level —
the same call site works for every tenant because the pool is resolved per request.

### Migrations

**On the numbering.** Migration filenames are inherited from the pre-carve
monorepo and are deliberately non-contiguous: the gaps are files that did not
come across in the extraction — most of them owned by feature modules, some of
them governance-side migrations the product has and this kernel does not. The
chain here is complete and self-consistent on its own (`runMigrations()` applies
files in filename order and never requires contiguity), but it is a strict
subset of the product schema and a fresh kernel install does not reproduce it.
Never renumber: the SHA-256 manifest and the `schema_migrations` bookkeeping are
keyed on these filenames. What is here and what is not is listed file by file in
[`gremion-ui/migrations/README.md`](../gremion-ui/migrations/README.md).

`runMigrations()` applies every pending file from `gremion-ui/migrations/` in
filename order. Two guards harden it:

- **Integrity (G-012).** Before `sql.unsafe(text)` runs a migration, its bytes are
  verified against the build-time SHA-256 manifest (`migrations/manifest.json`) via
  `verifyMigrationIntegrity()`. A swapped or tampered file aborts the boot.
- **Atomicity (G-078).** `applyMigrationFile()` wraps the schema change and the
  `schema_migrations` bookkeeping INSERT in one `sql.begin` transaction, so a crash
  can never leave a migration applied-but-unrecorded.

The same loop is **module-aware**: a disabled toggleable module's migrations are
skipped on a fresh DB, and an OFF→ON re-enable on an initialised tenant is planned
as a catch-up. `core` and `governance` are not toggleable, so their migrations
always apply. (Dev `*_seed.sql` files are skipped in production via
`GREMION_DISABLE_SEEDS`.) Module data that lives in a module's own database is
migrated by the one `@gremion/tenant-store` runner instead.

## Module SDK and the dependency-direction boundary

The kernel is a **module host**. A module is a manifest plus, optionally, its own
schema, routes, nav fragment, and self-registered runtime contributions.

### Manifests and the generated registry

A module declares a `ModuleManifest`
([`types.ts`](../gremion-ui/src/lib/modules/types.ts): `id`, `order`, `toggleable`,
`pages`, `routePrefixes`, and optionally `defaultEnabled`, `groups`, `capabilities`,
`migrations`, `realm`, `status`, `processing` and `nav`). The kernel's own tracked
`manifests/` directory holds **exactly two**, both always-on:

- `core` (id `'core'`, `toggleable: false`,
  [`manifests/core.ts`](../gremion-ui/src/lib/modules/manifests/core.ts)) — the
  minimal shell: `dashboard`, `settings`, `systemstatus`, and the platform-wide
  Keycloak group literals (`admin`, `it-admin`).
- `governance` (id `'governance'`, `toggleable: false`,
  [`manifests/governance.ts`](../gremion-ui/src/lib/modules/manifests/governance.ts))
  — the governance flagship: `members`, `committees`, `portal`, `protokolle`,
  `beschluesse`.

The other manifests are not part of `gremion-ui/src`. Each in-tree module keeps its
in-process half under `modules/<id>/app/`, mirroring `gremion-ui/src`, and
`gremion-ui/scripts/interim-module-overlay.mjs` copies every enabled module's half
onto `gremion-ui/src` (the copies are gitignored build output; a module listed in
`modules/disabled.json` is refused in build mode). Its manifest then lands in
`manifests/` before the codegen runs. In the default build that composes ten
manifests: `core`, `governance`, then `elections`, `votes`, `content`, `newsletter`,
`calendar`, `files`, `messages` and `board`, as pinned by `registry.test.ts`.

`MODULE_MANIFESTS` is **not** a hand-written array. `scripts/build-module-manifest.mjs`
scans `manifests/*.ts` and emits `index.generated.ts` sorted by each manifest's
`order`. Adding or removing a manifest file and re-running the codegen updates the
registry with zero hand edits; the committed barrel is byte-pinned by
`registry.test.ts`. The barrel is re-exported through
[`manifests/index.ts`](../gremion-ui/src/lib/modules/manifests/index.ts). The
`prebuild` script runs the overlay, both codegen scripts and the two
migration-manifest builds.

### The runtime-registry seam (dependency inversion)

So the kernel never statically imports a module's server internals, modules
**self-register** their runtime contributions at import time into
[`gremion-ui/src/lib/server/modules/runtime-registry.ts`](../gremion-ui/src/lib/server/modules/runtime-registry.ts).
The kernel composition roots invoke the aggregate. Ten kinds of contribution:

1. **Server-init hooks** — boot-time workers (schedulers, consumers, drains); run
   by `hooks.server.ts` via `runServerInitHooks()`.
2. **Tenant-evict hooks** — drop a module's per-tenant runtime handle; run by
   `tenant/registry.ts` via `runTenantEvictHooks(tenantId)`.
3. **Provisioning subsystem factories** — a module's external-service adapter
   (e.g. a files or messaging subsystem); built by the governance orchestrator via
   `buildModuleProvisioningSubsystems(kc)`.
4. **Request-time data providers** — keyed read functions the kernel
   shell/dashboard/committees loads invoke as `getDataProvider(key)?.(args)`,
   degrading to an empty state when the module is absent.
5. **Protocol document port** — the single document backend the protocol routes
   drive (`getProtocolDocumentPort()`), undefined when no files module is present.
6. **Setup-wizard health probes** — per-module credential probes the setup-health
   route iterates (`getSetupHealthProbes()`).
7. **Role-assignment group grants** — flat Keycloak groups a module wants for
   holders of a governance role (`registerRoleGroupGrantResolver()`,
   `resolveRoleGroupGrants()`).
8. **Decision-rule strategies** — module-contributed rule ids for the INV-5 engine
   (`registerDecisionRule()`); the core rule ids are reserved and an unknown id
   throws, it never falls back to `simple`.
9. **Second-locus strategies** (`registerSecondLocusStrategy()`).
10. **Erasure hooks** — one per module that holds personal data
    (`registerErasureHook()`); the erasure orchestrator calls the hook of every
    enabled module and reports a module without one as `skipped`.

A module's `register.server.ts` is loaded for its side effects by the generated
server-init barrel (`scripts/build-module-server-init.mjs`). With no module
present these registries are simply empty, and each kernel caller degrades to its
absent-module path.

### The boundary enforcer

The dependency direction is enforced, not merely conventional, by the boundary
engine under
[`gremion-ui/src/lib/server/boundary/`](../gremion-ui/src/lib/server/boundary/):

- **Import rules** (`rules.ts`, `import-scan.ts`) forbid cross-boundary imports
  except from sanctioned **composition roots** (`src/hooks.server.ts` and the
  generated server-init barrel). The core invariant is the kernel ownership
  direction — governance must never import a feature module.
- **Cross-schema FK allowlist** (`sql-fk-scan.ts`) flags any cross-schema foreign
  key in the migration set that is not explicitly listed. In the carved kernel the
  allowlist is empty (the finance→`org_units` FKs left with the finance module), so
  the scan guards the governance-only schema for free.
- **`kernel-clean.test.ts`** is the comprehensive backstop: it walks every kernel
  file (module-owned directories and the composition roots are exempt as
  importers) and asserts none imports module code. This backstop, not a
  per-surface rule, is what catches stragglers a manual map would miss.
- The `boundary-lint` suite of `make verify` runs the engine over the full tree
  with a scanned-file floor (`scripts/verify/boundary-lint/`).

Changing `rules.ts` — especially adding an allow entry — is a reviewable design
decision; the engine additionally flags *unused* allow entries so stale exceptions
cannot linger.

## Authentication helpers (group model)

`gremion-ui` layers a fine-grained, group-based capability check on top of the coarse
role enum. `makeAuthHelpers(session)`
([`gremion-ui/src/lib/auth/group-helpers.ts`](../gremion-ui/src/lib/auth/group-helpers.ts))
reads `session.user.groups` (the Keycloak OIDC `groups` claim) and returns
predicates — `hasGroup`, `hasAny`, and a set of capability predicates resolved
through the composed `CAPABILITIES` map.

Capabilities are **contributed by modules**. The finance-specific predicates
(`canApproveAny`, `canEditBudget`, `canApproveBudget`, `canConfigureFints`,
`canManageSubOrgs`) look up `finance.*` capability ids. When no composed manifest
declares those ids (finance is in `modules/disabled.json`, so the default build
has none), each predicate degrades to `false` (the capability is simply ungranted)
rather than throwing — they light back up automatically when the finance module is
present. The kernel's own gates use
`hasAny('admin', 'it-admin', …)` against the always-on `core`/`governance` groups.
Full catalog in [`docs/auth.md`](auth.md) §7.

## Sidebar navigation schema (`needs[]` filtering)

The sidebar is a declarative, module-composable schema, not hard-coded per-role
markup
([`gremion-ui/src/lib/components/layout/nav-schema.ts`](../gremion-ui/src/lib/components/layout/nav-schema.ts)).

- `baseNavSchema` is the base template: the Arbeitsbereich section (overview, plus
  the calendar, tasks, files and messages entries, each carrying a `moduleId`), the
  Gremien section (committees + protokolle/beschlüsse, both guest-readable), the
  Öffentlichkeit section (portal admin and the content entry), and the Verwaltung
  section (Mitglieder, Einstellungen, Systemstatus). Module entries carry a
  `moduleId`, so a deselected module's entry is hidden instead of dangling.
- `composeNavSchema(base, MODULE_MANIFESTS)` weaves each module's owned `nav`
  fragment in at its `{ slot: 'module', moduleId }` anchor (the votes entry in
  Gremien, the messages entry in Verwaltung). A slot whose module declares no `nav`
  resolves to nothing.
- `filterNavForSession(schema, helpers, roles, disabledModules)` hides items whose
  `role`/`needs` the session fails (and a deselected module's entries outright),
  pruning sections left empty.
- `retermNav(nav, terms)` re-labels items carrying a `termKey` via the active
  tenant's term map (e.g. "Gremien & Referate" → "Ausschüsse & Fraktionen" for a
  Gemeinderat); a tenant with no override resolves to the built-in literal.

Hiding a nav link is **cosmetic, not an access boundary** — every gated page
enforces its own server-side check (the canonical example is the `/portal` 403 in
`gremion-ui/src/routes/portal/+page.server.ts`). Filtering/reterming are applied in
`gremion-ui/src/routes/+layout.server.ts`. `composeNavSchema` and the predicates are
pinned by the deep golden test (`nav-schema.test.ts`). See [`docs/auth.md`](auth.md)
§7.4–§7.5.

## Shared packages

- **`@gremion/db`** ([`packages/db`](../packages/db)) — the Postgres client factory
  (`createDb`), the `Sql` type and the shared row types, with zero feature
  references. `gremion-ui/src/lib/server/db.ts` re-exports the governance types
  (`Committee`, `Protocol`, `ProtocolResolution`, …) from here so existing
  `$lib/server/db` imports keep working.
- **`@gremion/ports`** ([`packages/ports`](../packages/ports)) — the inter-service
  contracts for the module-over-API boundary: `BrokerPort` (NATS/JetStream,
  subject grammar `gremion.{tenantId}.{domain}.{event}`), `TracerPort`
  (`x-correlation-id`) and the erasure-hook contract.
- **`@gremion/tenant-store`** — per-(tenant, module) database access and the one
  migration runner; the customer lifecycle (enable, disable, Karenz, purge).
- **`@gremion/events`** — the transactional outbox, idempotent inbox, relay,
  consumer and dead-letter handling.
- **`@gremion/nats-auth`** — per-tenant NATS accounts and per-module nkey users.
- **`@gremion/provisioning`** — the ledger-driven step machine behind customer
  create, suspend, resume and reconcile.
- **`@gremion/tenancy-core`** — the host normaliser and the `tenant_domain`
  accessors the app and the kernel API share.
- **`@gremion/edge-routers`**, **`@gremion/authz-client`**,
  **`@gremion/module-catalogue`**, **`@gremion/member-import`**,
  **`@gremion/retention`**, **`@gremion/storage`**, **`@gremion/tokens`**,
  **`@gremion/fastify-service-template`** and the two generated-client packages —
  one purpose each, named in the `description` of its `package.json`.

### Migrating the wire-subject root

`SUBJECT_ROOT` in [`packages/ports/src/broker.ts`](../packages/ports/src/broker.ts)
is the single definition of the wire namespace: `gremion` since the T01 rename,
and before that the retired product token (kernel-hygiene check `h1` now fails
the tree on any surviving wire literal of it, and `h2` on the same token as a
bare identifier). Every subject helper and every
`STREAMS` filter derives from that constant, so changing it moves the code and
the tests together — but it does **not** move a running server. A deployed
JetStream stream keeps the filter it was created with, and the messages already
stored under the old subjects stay there.

The two sides drift the moment the new code deploys, and **the server reports
neither failure** — verified against nats 2.12 with `@nats-io/jetstream` 3.4:

- **Repointing silences every running consumer.** A consumer whose filter no
  longer overlaps the stream's is not rejected, not deleted and not notified:
  `consumers.get()` and `consume()` keep succeeding, and the consumer simply
  never receives another message. (An earlier revision of this section claimed
  `consumers.get()` starts rejecting. It does not.)
- **Repointing orphans every stored message.** Messages published under the old
  root remain in the stream and are no longer matched by any consumer filter.
  They are not deleted, not redelivered, and not counted as lost.

Because the server says nothing, every signal is produced client-side, by
`NatsBroker` in [`packages/ports/src/nats-broker.ts`](../packages/ports/src/nats-broker.ts):

- `ensureStream()` **refuses** to repoint a live stream's subject filter unless
  you pass `{ repointSubjects: true }`, and names both filters. It **writes
  only on drift** (TASK-024 G2): when the server's subjects, storage,
  `max_age`, `max_msgs`, `duplicate_window` and retention already equal what
  it would write, it reads (`streams.info`) and returns; the subject cache is
  still dropped. On the authenticated broker (below) a module's nkey may read
  its streams' info but never create or update one, so a limit change reaches
  the server only through the tenant admin -- a `tenant-create` rerun of
  `ensureTenantAccount()` -- and a module booting against drift fails loudly
  with the server's `Permissions Violation` rather than rewriting the stream.
- `subscribe()` asks the **server** what the bound stream captures before it
  creates a consumer — not the `STREAMS` topology, not the last
  `ensureStream()` argument. A pattern the live filter does not cover rejects
  the subscription's `ready` and `closed` promises with `StreamCoverError`, and
  no consumer is created. That verdict stands even when `unsubscribe()` or
  `close()` arrives while the check is still in flight. `publish()` runs the
  same check against a cache of the server's last answer — read once per
  broker, dropped by `ensureStream()` on the bound stream, and **re-read before
  any refusal and after a transient publish error** (one retry) — so an
  operator's `nats stream edit` can produce neither a false refusal nor a
  silent one; it throws `NoStreamError`.
- **A deleted stream or consumer faults the subscription within
  `LIVENESS_FAULT_BOUND_MS`** (`@gremion/ports/broker` — the constant the
  real-server proofs import and this page names; the number lives there and
  nowhere else). The server volunteers exactly one signal, a 409 "consumer
  deleted" to a *pending* pull, which `abort_on_missing_resource` turns into
  the loop's death; a stream deleted *between* pulls gets no answer, and round
  4 measured that fault at 0 ms or at ~30 s — the library's default pull
  expiry — never in between. `NatsBroker` now sizes the pull
  (`CONSUME_IDLE_HEARTBEAT_MS` / `CONSUME_EXPIRES_MS`) and consumes the
  consumer's `status()` notifications: missed heartbeats trigger a probe of the
  stream and the consumer on the server, and whichever is gone faults the
  subscription — `closed` rejects with `StreamGoneError` / `ConsumerGoneError`
  naming the pattern and the stream, and one error line is logged. Measured
  over the twenty-run proof against nats 2.12: consumer deletion, and the
  answered case of stream deletion, fault in 1–3 ms; the unanswered case
  (four runs of the twenty) faults in about 2 s by the heartbeat path —
  inside the bound, with room. Both still present and still no heartbeat is a stall;
  `STALL_PROBE_LIMIT` consecutive such probes fault with `ConsumerStalledError`. A
  probe that cannot decide (a JetStream API error or timeout) is logged with its
  error and counts toward the same limit; a run that held one faults with
  `HeartbeatsMissedError`, the last probe error as its `cause`.
- An **opt-in repoint faults the repointing broker's own live subscriptions**:
  each one logs at error level and rejects `closed` with
  `StreamRepointedError`. That signal reaches only the process that performed
  the repoint. Subscriptions held by *other* processes — and every
  subscription, when the repoint is done from an operator shell with
  `nats stream edit` — go quiet with nothing said. Step 5 below is therefore
  mandatory, not ordering advice.

**Shortcut — a stream with zero messages.** Check first; it is almost always the
case on staging and for a domain that has not gone live:

```sh
nats stream info NEWSLETTER --json | jq '.state.messages'
```

If that prints `0`, there is nothing to preserve. Delete and let the next boot
recreate the stream from the new `STREAMS` topology — no opt-in flag, no
migration:

```sh
nats stream rm NEWSLETTER          # confirm; then redeploy / restart the leaf
```

**Full procedure — a stream holding messages.** Repointing alone would strand
them, so drain first:

1. **Stop the producers.** Scale the publishing leaf to zero. The kernel's
   outbox retains events for the duration, so nothing is lost by pausing.
2. **Let the consumers finish.** Watch until pending reaches zero:
   `nats consumer report NEWSLETTER`. Messages published under the old root are
   only readable while the old filter is still in place — this is the step that
   cannot be done afterwards.
3. **Deploy the new code, still refusing.** What "refuses" depends on which
   call a process makes, and only one of them throws:
   - A process whose boot path calls `ensureStream()` on the bound stream (the
     leaves, downstream) gets the refuse-on-drift error from that call, naming
     both filters: the retired-token-rooted one the server holds and the
     `gremion`-rooted one the code wants. Whether that takes the process down
     is the caller's decision — the broker throws, it does not exit.
   - A process that only `subscribe()`s gets **no throw**. `subscribe()`
     returns normally; the refusal arrives as a rejected `ready`/`closed`
     (`StreamCoverError`) plus one `[nats-broker]` error line on the console,
     and the process stays up holding a subscription that will never deliver
     unless the caller awaits `ready`. The callers are the module leaf
     services and the module audit consumers under `modules/` (for example
     `modules/calendar/src/index.ts` calls `ensureStream()`, and
     `modules/calendar/app/lib/server/events/calendar-audit-consumer.ts` calls
     `subscribe()`), so "boot fails loudly" is a property of the consuming
     process, not of `@gremion/ports`.
   - `publish()` from a process on the new code throws `NoStreamError` for
     every event until step 4; the outbox retains them.
   Either signal confirms the stream is the one you think it is, and both are
   expected here. Read the consumer's log for the `[nats-broker]` line — do
   not infer from "the process is running" that its subscription is live. A
   consumer that awaits `ready` and exits non-zero on rejection makes the
   refusal a visible restart loop instead; and once live, a subscription whose
   stream is deleted or recreated under it rejects `closed` within
   `LIVENESS_FAULT_BOUND_MS`, so a consumer that awaits `closed` and exits is
   back on a fresh `subscribe()` — a fresh cover check — promptly.
4. **Repoint once, deliberately.** Set `{ repointSubjects: true }` on the single
   boot call performing the migration — the only path that faults that
   process's own subscriptions. `nats stream edit NEWSLETTER --subjects
   'gremion.*.newsletter.>'` from an operator shell moves the same filter but
   **bypasses every client-side guard**: nothing that is running learns of it.
   Either way, do not leave the flag in the deployed code — the next accidental
   drift would then be silent again, which is the whole failure this guard
   exists for.
5. **Restart every consumer, then the producers — mandatory.** A consumer
   created before the repoint is silent for good (see above), whether or not it
   was faulted; only a fresh `subscribe()` checks the new filter. Consumers
   first, then producers: the reverse order publishes into a stream nobody is
   reading yet.
6. **Verify against the running system, not the repo.** `nats stream info
   NEWSLETTER` shows the new filter, and a real publish must arrive:
   `nats sub 'gremion.>'` in one shell while the leaf emits one event.

**Authentication (TASK-024).** The kernel's broker (the state project's
`nats`, [`docker/nats/nats.conf`](../docker/nats/nats.conf)) admits a client
only by nkey: one account per tenant (`T_<tenant>`, its own JetStream, so the
stream names above exist once per tenant and a tenant never sees another's
messages), one user per module from the flow matrix in
[`packages/nats-auth`](../packages/nats-auth/src/flows.ts), no anonymous user.
A module passes its identity as `NatsBroker.connect(url, STREAMS.X.name,
natsConnectOptionsFor(tenant, module))`; wiring the modules is TASK-079's, the
audit consumers' move TASK-205's. Accounts hide the global account's streams:
the `nats stream ...` commands above run as a tenant's admin
(`_admin/tenant_<t>.nk` in the seeds volume), not anonymously. Known residual (R1, open):
NATS checks publish permission on a message's subject, not its reply subject,
so within ONE tenant a module can make the server write a JetStream API
response into another module's stream by naming it as the reply subject;
such a message carries no `Nats-Msg-Id`. Closing it needs one account per
(tenant, stream owner) with exports/imports; until then consumers must
reject a message without `Nats-Msg-Id` or that is not an event envelope, with
a test proving it (owners: TASK-079 for the module wiring, TASK-205/206 for
the consumers). Proof:
`make test-nats-auth` ([`packages/nats-auth/scripts/proof.sh`](../packages/nats-auth/scripts/proof.sh)).

The kernel's proof that these paths behave is `make test-ports-nats`
([`packages/ports/scripts/nats-test.sh`](../packages/ports/scripts/nats-test.sh)),
which starts a throwaway JetStream container and runs the whole `@gremion/ports`
suite against it. The real-server proofs are in
[`packages/ports/src/nats-broker.integration.test.ts`](../packages/ports/src/nats-broker.integration.test.ts):
the server-truth cover check and its precedence over a clean stop,
`NoStreamError`, all four `ensureStream()` paths including the opt-in repoint
and the faulting it causes, and the termination semantics (`unsubscribe()`, a
closed connection, a deleted stream and a deleted consumer — each inside
`LIVENESS_FAULT_BOUND_MS`, imported by the proof — publish after a deleted
stream, and `close()`, which is idempotent and bounded by `CLOSE_TIMEOUT_MS` twice over: once for
the subscriptions' outcomes and once for the drain, after which the connection is closed outright). The target asserts
the post-condition rather than the exit code — vitest exits 0 on a skipped file
— by counting that file's passing tests in the verbose output and failing below
a pinned minimum. The same paths are specified against doubles in
[`packages/ports/src/nats-broker-subscribe.integration.test.ts`](../packages/ports/src/nats-broker-subscribe.integration.test.ts),
which runs under the plain `pnpm --filter @gremion/ports test`.

A claim that the proofs pass every time rests on a record, not on a count in
prose: `make test-ports-nats-nruns N=20`
([`packages/ports/scripts/nats-test-nruns.sh`](../packages/ports/scripts/nats-test-nruns.sh))
repeats the target above N times, each against its own fresh container, and
leaves a per-run table (`runs.tsv`), the full log of every run and a
`summary.txt` with the pass/fail distribution, the duration spread and a count
per failing test. It exits non-zero unless every run passed.

An existing deployment that upgrades past the rename faces a hard cutover of
every stream at once. The interface delta and the order in which the streams
must be migrated **before** the upgrade are in
[`docs/playbooks/nats-root-cutover.md`](playbooks/nats-root-cutover.md).

## Decision log

The dated, numbered decisions (`DL-001` onward) are in
[`docs/architecture/decision-log.md`](architecture/decision-log.md). The rows below are
the standing design choices this page describes.

| Decision | Rationale |
|----------|-----------|
| Keycloak OIDC for SSO | One identity provider for the app shell (Auth.js) and any module/service; standards-based, supports MFA/step-up, no custom auth code |
| One database per (tenant, module) on a shared server per module | The control plane, the platform ledger and Keycloak share the `postgres` server; each module and the governance service get their own server, with one database per customer on it (D13), so a module can be switched off, exported and dropped without touching another's data |
| Module SDK + dependency-direction boundary | The kernel hosts modules without importing them; the boundary engine enforces the ownership direction so the open-core line is mechanical, not conventional |
| Codegen'd manifest registry | Adding/removing a module is a file + codegen step, not a hand-edited array — the carve is a clean subtraction |
| Request-scoped per-tenant DB pool | Fail-closed tenancy: a missing tenant context throws instead of silently reading tenant #1 |
| Per-tenant Host routing (Traefik) | Each tenant on its own host preserves the CSRF origin check and lets the resolver select the tenant from the inbound Host header |
| Mailpit for local mail | Dev-only (`profiles: [dev]`): traps the mail a tenant's SMTP settings send to it; switching to a real relay is a change of those settings and the tenant's registry credential, no compose edit |
