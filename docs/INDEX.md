# Gremion Documentation Index

**Gremion** is an open, self-hostable digital-governance kernel. This `docs/` tree
covers the **governance kernel** — the substrate (identity, multi-tenancy, the
governance domain, the invariant hooks), the module SDK, and how the stack is built,
tested, deployed and operated. The feature modules in this tree (board, calendar,
content, elections, files, finance, handover, messaging, publishing, vault, votes)
live under [`modules/`](../modules); each carries its own `README.md`, and
[modules.md](./modules.md) lists them. Three verticals (`stura`, `municipal`, `university`) are
carried as data under [`verticals/`](../verticals).

## Start here

| Document | For | Purpose |
|----------|-----|---------|
| [about-gremion.md](./about-gremion.md) | Everyone | Vision, the open-core three-layer architecture, the governance charter & invariants, the module SDK, licensing & contribution, the repo/product family, the microservice roadmap |
| [glossary.md](./glossary.md) | Everyone | The domain terms (customer, tenant, council, committee, member, role, module, vertical and others), the table or contract file that holds each, and how the entities relate |
| [schema-citations.md](./schema-citations.md) | Developers | What the `SCHEMA` citations in comments and tests mean, written from the code |
| [../README.md](../README.md) | Everyone | Kernel contents, license, quick start (Docker Compose) |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Contributors | AGPL-3.0-only (permanent), DCO inbound=outbound, no CLA, the process boundary |
| [../KNOWN_ISSUES.md](../KNOWN_ISSUES.md) | Everyone | The honest residuals list: carve leftovers, design deltas, naming debt, open invariant limitations |

## German versions (Deutsch)

The documents that operators, councils and their data-protection officers read have a German
sibling next to them (`X.md` and `X.de.md`), with a language switcher at the top of both:
[README](../README.de.md), [about-gremion](./about-gremion.de.md), [modules](./modules.de.md),
[compliance](./compliance.de.md), [log-retention-policy](./log-retention-policy.de.md),
[controller-processor-split](./compliance/controller-processor-split.de.md),
[elections-scope](./compliance/elections-scope.de.md),
[pilot/module-defaults](./pilot/module-defaults.de.md) and the README of each module under
`modules/`. [compliance/tom-annex.md](./compliance/tom-annex.md) is German only.

The English file is the source. `scripts/check-doc-translations.mjs` (tests:
`scripts/check-doc-translations.test.mjs`) records the hash of the English text in the first
line of each German file and fails once the English file changes without the German one
following. Update the German text, then re-record the hash with
`node scripts/check-doc-translations.mjs --stamp <file>.de.md`.

## Architecture & security

| Document | Purpose |
|----------|---------|
| [compliance.md](./compliance.md) | GDPR posture: per-tenant isolation, the retention concept, the tenant-delete crypto-shred pipeline, audit-log retention |
| [log-retention-policy.md](./log-retention-policy.md) | The Vector log pipeline, retention windows, IP pseudonymisation |
| [compliance/licence-register.md](./compliance/licence-register.md) | The third-party licence register: what each bundled system's own licence file says, with the commit it was read at |
| [compliance/retention-catalogue.md](./compliance/retention-catalogue.md) | DRAFT: the retention-window catalogue, the input to the Löschkonzept |
| [compliance/vendor-mail-licence.md](./compliance/vendor-mail-licence.md) | The licence position of the vendor mail server the distribution runs |
| [compliance/controller-processor-split.md](./compliance/controller-processor-split.md) | DRAFT: how GDPR controller / processor roles are intended to fall for a self-hosted install and for a hosted control plane |
| [security/test-smtp-guard.md](./security/test-smtp-guard.md) | The outbound target guard on `/api/setup/test-smtp`: canonical-bytes address predicate, resolve-once, the `SMTP_TEST_ALLOW_PRIVATE` range opt-in and its carve-outs, DNS classification — and the named residuals |
| [modules.md](./modules.md) | The modules under `modules/`: purpose, support status, external services needed, and a link to each module's README |
| [pilot/module-defaults.md](./pilot/module-defaults.md) | The intended pilot module set (votes, calendar, content, publishing, files and messaging), the repository checks behind it, what is not claimed for the running system (044-b), and the hand-offs |

## Develop

| Document | Purpose |
|----------|---------|
| [DEVELOPMENT.md](./DEVELOPMENT.md) | Local development against the governance-only stack |
| [ENVIRONMENT.md](./ENVIRONMENT.md) | Reference for the kernel environment variables |
| [TESTING.md](./TESTING.md) | Automated test strategy: the `make verify` gate, svelte-check + tsc, vitest, the boundary backstop, the registry golden test, the BATS suites |

## Operate & deploy

| Document | Purpose |
|----------|---------|
| [OPERATIONS.md](./OPERATIONS.md) | Backup/restore, monitoring & logs, maintenance, disaster recovery |
| [ops/host-tooling.md](./ops/host-tooling.md) | The `/opt/gremion` host tooling: the per-project env contract, every `gremion-*` command, the restricted deploy channel and the `noop` dry-run |
| [ops/runbook/README.md](./ops/runbook/README.md) | The four-procedure operations runbook: install, upgrade, backup and restore (supersedes ops/restore-runbook.md) |
| [ops/go-live-gate.md](./ops/go-live-gate.md) | The go-live gate: the eight conditions an operator-run instance must prove against the running system before it may hold real users or real personal data |
| [ops/release-1-waivers.md](./ops/release-1-waivers.md) | The release-1 waivers (P4): the four still waived, which §L item and gate each suspends, who lifts it, the dated list of lifted ones, and the named residuals |
| [deployment-architecture.md](./deployment-architecture.md) | The deployment shape: two tiers, two colours, networks, the release tree, deploy/switch/rollback and verification |
| [ops/pooled-stack-layout.md](./ops/pooled-stack-layout.md) | The pooled stack: which service sits in which compose project and network, the container limits and the `tenant-create` environment contract |
| [ops/pilot-services.md](./ops/pilot-services.md) | The services a single-customer host runs beside the kernel: Nextcloud, Collabora, Matrix, LiveKit, Element Call and the three module leaves |
| [ops/release-cadence.md](./ops/release-cadence.md) | The release cadence policy |
| [ops/continuous-deployment.md](./ops/continuous-deployment.md) | The operator document of `gremion-cd`: what continuous deployment does and holds, every verb, config key, hold and mail kind, the dump set, the lock span, adoption, applying host programs in a window, the hand procedures, proof, and the release-cadence amendment |
| [ops/release-signing.md](./ops/release-signing.md) | Signing a first-party image: the manual cosign step after local verify passes |
| [ops/postgres-major.md](./ops/postgres-major.md) | The pinned PostgreSQL major for release 1 and why |
| [runbooks/dead-letter.md](./runbooks/dead-letter.md) | Dead letters: find, replay, requeue and rebuild with the `events` CLI |
| [design-specs/spec-b-kernel-portback-relocatability-release-design.md](./design-specs/spec-b-kernel-portback-relocatability-release-design.md) | Spec B (approved 2026-09-15): kernel port-back, relocatability, release supply chain, the unit registry |
| [design-specs/spec-d-module-sdk-split-assembler-verticals-design.md](./design-specs/spec-d-module-sdk-split-assembler-verticals-design.md) | Spec D (approved 2026-09-15): module SDK, one repo per module, assembler resolution, the StuRa vertical |
| [runbooks/tenant-lifecycle.md](./runbooks/tenant-lifecycle.md) | Tenant create / provision / evict / delete (with crypto-shred) |
| [runbooks/pgbouncer.md](./runbooks/pgbouncer.md) | PgBouncer transaction pooling (production profile) |

## Decision records and history

| Document | Purpose |
|----------|---------|
| [adr/2026-03-27-user-management.md](./adr/2026-03-27-user-management.md) | Identity/user-management decision (kernel identity vs the module admin UI); the legacy ADR that the decision log is to absorb |
| [plan/release-1-delta.md](./plan/release-1-delta.md) | The release-1 delta record (dated 2026-09-24, amended 2026-10-02): the verdict table, the paused and dropped units and the harvest checklist; a dated snapshot, not a current status |
| [ops/extraction-source.md](./ops/extraction-source.md) | The frozen extraction source the in-tree modules were copied from |
| [ops/migration-portback-2026-09-15.md](./ops/migration-portback-2026-09-15.md) | The ten migrations ported back into the kernel on 2026-09-15 |
| [ops/shell-port-list.md](./ops/shell-port-list.md) | The shared-shell work ported into the kernel, one row per port |
| [ops/task-205-ledger.md](./ops/task-205-ledger.md) | The ledger of the module in-process halves moved in-tree |

## In the wiki

These pages moved to the [project wiki](https://github.com/Hello-N00del/gremion/wiki); the repository no longer carries a copy. The wiki is the place for what people read, the repository keeps what CI and the tests read.

### Install and operate

| Page | Purpose |
|------|---------|
| [Deployment](https://github.com/Hello-N00del/gremion/wiki/Deployment) | Deploying the kernel: single host (Compose) or Kubernetes (Kustomize overlays) |
| [E-mail](https://github.com/Hello-N00del/gremion/wiki/E-mail) | Email/SMTP (Mailpit in dev; per-tenant SMTP for governance mail) |
| [Public portal host](https://github.com/Hello-N00del/gremion/wiki/Public-portal-host) | The public portal under a customer's own host |
| [Customer host names](https://github.com/Hello-N00del/gremion/wiki/Customer-host-names) | Multi-tenancy edge: Traefik `x-forwarded-host` tenant resolution |
| [Control panel](https://github.com/Hello-N00del/gremion/wiki/Control-panel) | The operator and ops-shell reference |
| [Keycloak realm template](https://github.com/Hello-N00del/gremion/wiki/Keycloak-realm-template) | Realm-template notes and the Keycloak bump checklist |
| [NATS subject root cutover](https://github.com/Hello-N00del/gremion/wiki/NATS-subject-root-cutover) | Migrating an existing deployment's JetStream streams to the `gremion` wire-subject root |
| [Troubleshooting](https://github.com/Hello-N00del/gremion/wiki/Troubleshooting) | Common kernel issues and fixes |

### Architecture

| Page | Purpose |
|------|---------|
| [Architecture](https://github.com/Hello-N00del/gremion/wiki/Architecture) | The kernel technical layer: the two-tier stack, OIDC/SSO flow, database layout, the module SDK |
| [Sign-in and rights](https://github.com/Hello-N00del/gremion/wiki/Sign-in-and-rights) | Keycloak OIDC, the role/capability/group model, page-access gating, LoA/ACR step-up |
| [Kernel API service](https://github.com/Hello-N00del/gremion/wiki/Kernel-API-service) | The kernel API service: routes, tenancy hook, migrate, environment |
| [What runs on a host](https://github.com/Hello-N00del/gremion/wiki/What-runs-on-a-host) | The deployment topology: which services run, and the rule for adding one |
| [Decision log](https://github.com/Hello-N00del/gremion/wiki/Decision-log) | The dated architecture decision log (`DL-001` onward) |

### Develop

| Page | Purpose |
|------|---------|
| [Local testing](https://github.com/Hello-N00del/gremion/wiki/Local-testing) | Local manual and smoke testing of the governance surfaces |
| [Development stack](https://github.com/Hello-N00del/gremion/wiki/Development-stack) | The `scripts/setup.sh` setup runbook (secrets, governance realm, stack start) |
| [UI testing](https://github.com/Hello-N00del/gremion/wiki/UI-testing) | UI and Playwright testing of the governance surfaces |
| [Integration test lane](https://github.com/Hello-N00del/gremion/wiki/Integration-test-lane) | The manual deselection boot-smoke lane |
| [Lint rules](https://github.com/Hello-N00del/gremion/wiki/Lint-rules) | Why `.oxlintrc.json` is set the way it is |
| [Add a module](https://github.com/Hello-N00del/gremion/wiki/Add-a-module) | The module-SDK playbook: manifest, registries, migrations, codegen |
| [Extract a service](https://github.com/Hello-N00del/gremion/wiki/Extract-a-service) | The service-extraction playbook over `@gremion/ports` |
| [API contracts](https://github.com/Hello-N00del/gremion/wiki/API-contracts) | The contract gates: specs, registry, drift checks |
| [Dart clients](https://github.com/Hello-N00del/gremion/wiki/Dart-clients) | The Dart client generation and its drift gate |
| [Migration register](https://github.com/Hello-N00del/gremion/wiki/Migration-register) | The migration number register and its checks |
| [Local CI](https://github.com/Hello-N00del/gremion/wiki/Local-CI) | The local merge-gate tooling |
| [Code map](https://github.com/Hello-N00del/gremion/wiki/Code-map) | The code map tool |

### Security and compliance

| Page | Purpose |
|------|---------|
| [Isolation evidence](https://github.com/Hello-N00del/gremion/wiki/Isolation-evidence) | Producing the cross-customer isolation evidence a module enable gate reads |
| [Rate limits](https://github.com/Hello-N00del/gremion/wiki/Rate-limits) | The rate-limit policy table |
| [Name and trademark](https://github.com/Hello-N00del/gremion/wiki/Name-and-trademark) | The project name, the pending filing, and what the licence does and does not let you do with the name |
| [Vendor security notices](https://github.com/Hello-N00del/gremion/wiki/Vendor-security-notices) | The procedure for security-patch notices on bundled third-party systems |

### Modules

| Page | Purpose |
|------|---------|
| [Open polls](https://github.com/Hello-N00del/gremion/wiki/Open-polls) | The two open-poll forms of the pilot, the wording rule, and how poll usage is measured (the record schema stays in `pilot/poll-usage/`) |

---

> **On the carve.** This kernel was carved out of the StuRaOS monorepo. The carve
> regenerated code (manifests, migrations, compose, realm); these docs were then
> rewritten to the governance kernel, and the product-only material (the
> full-product design bundle, historical plans/specs/reviews) was removed — it
> stays with the product vertical. The module sources and their
> READMEs were later copied in under [`modules/`](../modules). Some pages here
> are still being revised. See [`KNOWN_ISSUES.md`](../KNOWN_ISSUES.md) for the
> remaining carve residuals.
