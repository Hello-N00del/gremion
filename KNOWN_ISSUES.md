# Known Issues — Gremion kernel

This file tracks issues in this repository: the **governance kernel** and the
feature modules, which live under `modules/` in this tree (the votes and
messaging entries at the end are module issues).

**Bare `#NNN` references in this tree do not link to Gremion issues.** Roughly
650 of them, across some 260 files, predate the extraction and refer to the
private product tracker this kernel was carved out of; GitHub will happily
re-link those numbers to unrelated issues in this repository. They are left in
place because they are load-bearing provenance in code comments, and rewriting
650 of them would be a worse change than explaining them. Use the `gremion#NN`
form for anything new — that one does resolve here.

## Carve-time residuals

Leftovers of the extraction that are still in the kernel tree. None of them
stops the kernel from booting; each is tracked here until it is removed or
generalised. Every entry below was re-checked against the tree, and the ones
that had been fixed have been struck from the list rather than left standing.

- **Feature-module references in the test suite.**
  `gremion-ui/src/routes/layout.server.test.ts` still builds its config double
  with `modules: { files, messages, calendar, users, finance, elections }` and
  flips `modules.finance` on and off to exercise the shell, and
  `gremion-ui/tests/integration/deselection-setup.ts` and `setup.ts` still
  reason about a finance-OFF database. The kernel registers no such modules, so
  these tests describe a configuration the kernel cannot reach. They pass
  because the config is a double. Relocate to the module repositories or
  rewrite against a module the kernel actually ships.
- **`matrix_homeserver` survives in test fixtures.**
  `gremion-ui/tests/integration/fixtures/default-config.json` and
  `gremion-ui/tests/integration/fixtures/tenant-data/fixture/config.json` still carry the field;
  `materialize.ts` now mentions it only in a comment. It is no longer
  *required* — the brand-completeness guard (`brandIdentityComplete`) checks
  `product` and `org_short` only — but a messaging-module field still sits in a
  kernel config shape in those fixtures.
- **A tenant without a brand identity serves a tenant-scoped 503.**
  `runFleetMigrations()` asserts a complete brand identity per tenant and an
  un-materialized tenant resolves `product` / `org_short` to empty, so the boot
  path records that tenant as failed. This is deliberate (a blank brand render
  is worse); the message means "give the tenant a brand identity", not a fault.
  A customer made by `gremion-tenant create` is materialised with its brand. The
  first-run Setup wizard no longer exists, but the error text of
  `assertBrandIdentityComplete` (`materialize.ts`) still names it, which is
  stale wording in code.

Closed since this list was last written, checked at HEAD and removed rather
than carried: the finance/elections toggles in `TabServices.svelte` (gone, only
a comment remains), the dead `/calendar` dashboard links and internal calls
(gone, only comments remain), the two finance e2e specs, the finance-specific
`cutover-flip-flag.mjs`, the `matrix_homeserver` requirement in the
brand-completeness check, and the hardcoded staging host in the realm template
(now the `__APEX_DOMAIN__` sentinel).

## Naming debt carried into 0.1.0

The project is **Gremion**. Some identifiers still carry earlier names and are
**not** renamed in 0.1.0, because renaming them either breaks a running
deployment or rewrites applied history. What remains is internal, with one
stated exception: no shipped banner, no operator-facing string and no rendered
copy in either app names an earlier product, and the Keycloak login templates no
longer carry one either (their `displayName` fallbacks read `Gremion`, T11 below).
The first section records the user-facing carry-over as closed rather than
deleting it, because the guard that enforced it changed shape at the same time.
They are listed here so that a reader who greps the tree knows they are known,
not missed.

### The old product name in user-facing copy — CLOSED

This used to be the part of the naming debt a user actually saw. It is recorded
here rather than deleted, because the guard that enforced it changed shape with
it and a reader who knows the old shape needs to be told.

Both surfaces are fixed. The dashboard subtitle in
`gremion-ui/src/lib/i18n/{de,en}.ts` no longer names any product — it reads
"Willkommen — Ihrer Plattform für die Gremienarbeit." / "Welcome — your
governance platform." A tenant's own product name is what `resolveBrand()` /
`requireBrand()` are for, so no new literal replaced the old one. The IT-admin
test mail goes out as `Gremion SMTP-Test`
(`gremion-ui/src/routes/api/setup/test-smtp/+server.ts`). The first-boot
setup-token banner is gone with the setup wizard and its token (TASK-042 Q1).

`gremion-ui/src/lib/brand.guard.test.ts` used to snapshot the remaining
carriers into a finite `STURAOS_KNOWN_DIRTY` set and assert only that no NEW
file carried the literal, with a tripwire that failed the moment the set went
empty or a pinned file went clean — deliberately, so that whoever cleared the
last one had to delete the exception rather than let it rot. **That happened.**
The set, the known-dirty guard and the tripwire are gone; `StuRaOS` is now in
the hard zero-tolerance `FORBIDDEN` loop beside the three institution literals,
with an empty allowlist.

Where the product-name guards do **not** reach, so nobody reads them as wider
than they are:

- `brand.guard.test.ts` scans `gremion-ui/src/**` and only `.svelte`, `.ts`,
  `.js`, `.css`, excluding test files and `fixtures/`.
- `gremion-public/` has its own counterpart,
  `gremion-public/src/lib/test/kernel-instance-leak.test.ts`, which asserts no
  non-test source file under `gremion-public/src` carries the literal — but it
  scans `.svelte`, `.ts`, `.js` only, so `src/app.css`, `src/app.html` and the
  package-root `svelte.config.js` are outside it. All three are clean today; a
  new literal in them would fail no test.
- The sibling `deploy-brand.guard.test.ts` scans every tracked file, but its
  forbidden list is the *institution-identity* literals only. It says so in its
  own header.
- Shell, SQL, `docker/**` and the Keycloak login theme are outside all three.
  The literal survives there in migration `043`'s inline comment, in the login
  theme (T11 below), and in `scripts/kernel-hygiene-check.mjs`'s own
  banned-word list, which must be able to spell what it forbids.
- `deploy-brand.guard.test.ts` forbids `/hs-harz\.de/`, which does **not** match
  the hyphenated spelling `HS-Harz`. That spelling reached a source comment
  once and was found by eye, not by the guard. Widening the pattern is a guard
  change that has to be watched fail first, so it is entered here rather than
  done blind.

### The Keycloak realm (T11) — CLOSED

> **The units that own this section are named in the kernel (spec D §"Kept as
> origin story").** Its resolution is specified in
> `docs/design-specs/spec-b-kernel-portback-relocatability-release-design.md`:
> `B1a-realm-identity-and-boot-import` deleted the boot import and the realm
> identity, and `B1b-theme-rename-and-hygiene-guard` took the theme directory
> and the hygiene carve-out; both units have landed, and every entry below is
> written from the tree they left. Cite the in-repo spec path, never a vault
> path.

Both halves of this debt are paid: the realm half by the realm-identity work
(the boot import and everything that spelled the realm id), the **login-theme**
half by the theme rename. The argument this section used to give for leaving
the theme is refuted below rather than deleted, because that argument was
specific and a reader who remembers it is owed the refutation.

- **The theme — CLOSED.** `docker/keycloak/themes/gremion/`. The old entry said
  renaming the stylesheet 404s the login page — true, and the reason the rename
  had to be atomic, not a reason to skip it: the directory, `css/gremion.v2.css`,
  `theme.properties`'s `styles=`, the four `<link href>` lines and the realm
  template's `loginTheme` moved in one commit, under hygiene check `t1`, which
  resolves every one of those references as a path on disk. The 19 message keys
  are `gremion*` (`t2`, `t3`).
- **The eight `${(realm.displayName)!…}` fallbacks — corrected in round 1.** An
  earlier draft of this section said they "render `Gremion`". They do not, and
  the claim was measured false against a real Keycloak 26.6.1 with the theme
  mounted: on a realm created with no `displayName` the served page renders
  `<title>Anmelden · <realm-name></title>` and `<div class="n"><realm-name></div>`.
  Keycloak's `RealmBean.getDisplayName()` returns the realm NAME when
  `displayName` is unset, so the FreeMarker `!'…'` default is never reached and
  the literal is unreachable at runtime. What `t4` is worth is therefore exactly
  what it says and no more: **no retired brand literal survives in the theme
  source.** The eight old literals were equally unreachable — they were a
  latent trap (any future change that makes the expression genuinely absent
  would have rendered the retired name), not a live leak. The name a user
  actually sees comes from the realm's `displayName`, or failing that its name,
  and from the `gremionBrandSub` message value.
- **The window between the realm work and the theme rename — a named residual.**
  The realm work (removing the boot import) and the theme rename are deliberately
  separate units, so between them `realm-export.base.json` keeps its old realm id
  while already pointing `loginTheme` at `gremion`, and any realm provisioned in
  that window carries whichever `loginTheme` the template held when it was
  created. That is accepted, not accidental: the theme rename is off the
  pre-deploy path, and it flips the directory, `loginTheme`, `theme.properties`,
  the stylesheet and the four `<link href>` lines atomically, because a partial
  move degrades silently — though not as silently as this file once claimed:
  Keycloak logs `Failed to find LOGIN theme <name>, using built-in themes` at
  ERROR once per request while still answering 200, so the page is a clean 200
  and nothing reads the log, which is why the guard is still worth having. A
  realm created inside the window is corrected by an Admin API delta —
  `kcadm.sh update realms/<realm> -s loginTheme=gremion` — never by a re-import.
- **The guard that let it survive.** `h1` requires a trailing dot, because it
  owns the NATS subject root; it reported clean over the old theme directory for
  the whole life of that directory, and the directory was additionally carved out
  of `h1` by path. `h2` is the token as a bare identifier, over the whole tracked
  tree, with boundaries on letters and digits only — an earlier draft put `-` and
  `_` inside the boundary classes and so was blind to exactly the
  `<realm>-realm.json` / `<realm>-users-0.json` carriers this section used to
  list, which is the same species of hole as h1's trailing dot. It allow-lists
  only the guard file itself, its B-01 companion guard
  `gremion-ui/src/lib/server/tenant/provisioner/realm-identity.test.ts` (which
  asserts the retired realm path segment occurs nowhere and so has to name it),
  the installed-hook markers in `gremion-ui/scripts/install-git-hooks.mjs:29-30`,
  and the four SHA-pinned applied migrations — the last on byte-immutability
  grounds, not on a current hit. It is case-sensitive: `StuRaOS` the vertical name stays legitimate in
  prose and has its own owner in `brand.guard.test.ts`.
- **The realm half was WAIVED BY LINE, and the waiver is now CLOSED.** `h2` is
  **green** on this tree and `PRODUCT_TOKEN_PENDING` in
  `scripts/kernel-hygiene-check.mjs` is **empty**. It opened with 29 carriers —
  `.env.example`, both compose files, the k8s configmap,
  `.github/workflows/gremion-ui.yml` (since folded into `ci.yml`), `scripts/dev-configure.sh`,
  `scripts/configure-keycloak-clients.sh`, both realm exports, the realm-secret
  substitution script, and the live-realm assertions in
  `test/integration/{health,oidc}.bats` — each held as one exact line at one
  exact count, all under one cause: the realm a running Keycloak served still
  carried the retired name, and choosing its replacement belonged to the realm
  unit, not to a theme rename. `B1a-realm-identity-and-boot-import` landed that
  choice: it deleted the boot import, the generated realm export and the
  substitution script outright, made the template realm the `__REALM_NAME__`
  sentinel that `buildTenantRealmDoc` overwrites, renamed the realm path segment
  to `gremion` in every remaining carrier, moved the live-realm assertions onto
  `master`, and DELETED every pending entry rather than widening
  `PRODUCT_TOKEN_EXEMPT_PATHS` or re-pointing a line. The waiver was enforced in
  both directions throughout — a new carrier anywhere fails, and a pending line
  that stops matching ALSO fails — which is what forced the deletions. The list
  stays in the file, empty: that is what a closed ledger looks like, and adding
  an entry back requires writing its cause down first. An entry that survives
  its cause is the allow-list growing a permanent hole, which is the failure
  this whole section records.
- **What is still pinned by exact path.** `deploy-brand.guard.test.ts` pins one
  file inside the theme directory as a vacuity check, now at its renamed path,
  so moving the directory again turns that test red as well.
- `gremion-ui/scripts/install-git-hooks.mjs` writes the pre-commit block markers
  at `:29-30`, spelled with the retired token. They are matched against hooks
  **already installed** in contributors' `.git/hooks`; renaming them orphans
  every installed block and silently double-installs. That needs a migration
  path, not an edit, and it is why the file is on `h2`'s allow-list rather than
  in the pending list.

- `'STURA_BLUEPRINT@1'` is the registry key that existing tenants' `blueprint_ref`
  column holds (`migrations-control/001_tenant_registry.sql:23`). The blueprint is
  no longer code: `gremion-ui/src/lib/server/seed/blueprint-registry.ts` serves it
  from `verticals/stura/blueprint.json`, and a newly created customer gets the
  kernel's own default `KERNEL_BLUEPRINT@1` (`customer-adapters.ts` writes
  `DEFAULT_BLUEPRINT_REF`). The string is **persisted** in those existing tenant
  rows and read back to resolve a tenant's seed shape, so renaming it orphans
  every existing tenant row unless a data migration moves them together;
  `blueprint-registry.test.ts` asserts the literal for exactly that reason. The
  blueprint's content is data under `verticals/stura/`, not code; what remains
  in the kernel is the identifier.
- The login templates' `displayName` fallbacks no longer name the old product:
  they read `Gremion` in `login.ftl`, `error.ftl`, `login-otp.ftl` and the reset
  template, and are unreachable at runtime anyway (see the fallback entry
  above). Closed; kept here so a reader of the older wording finds the answer.

**Why the blueprint key is not renamed.** It is a persisted identifier in every
existing tenant row, so renaming it is a data migration of the control registry,
not a text change, and it is deliberately out of scope for 0.1.0. A fresh
install gets `KERNEL_BLUEPRINT@1` and never sees it.

### The dev realm requires HTTPS (a B-01 consequence) — CLOSED (decision 2026-10-28)

Deleting the boot import also deleted `KC_REALM_SSL_REQUIRED`, the only knob
that ever set a realm's `sslRequired` from the environment; the dev override
used it to drop the dev realm to `external` so plain-HTTP localhost login
worked. `buildTenantRealmDoc` pins `sslRequired: 'all'` on every realm it
composes (#139/G-080) and `reconcile.ts` enforces it (`ssl-required`).

**Resolution: no dev-only switch, `'all'` stays pinned.** Dev realms are
created on the server through the regular tooling (control panel, request
queue, executor, tenant-create) and served over HTTPS behind Traefik, so a realm
that requires HTTPS is correct there. A switch that lowers `sslRequired` would
need a provable "dev only" gate, a reconcile exemption and a guard test for the
prod path, and buys nothing once dev realms are server-side.

**Note for anyone still running a plain-HTTP localhost realm.** Such a realm,
created by a local tenant-create, refuses plain-HTTP requests. The one-off
`kcadm.sh update realms/<realm> -s sslRequired=external` lowers it, but
`reconcile` reverts it to `all` on its next run, so it is a per-session
workaround, not a configuration.
`scripts/dev-configure.sh` (`make dev-configure`) is only meaningful for that
plain-HTTP localhost flow: it writes `http://localhost:${KC_PORT}/auth/realms/...`
issuers into `gremion-ui/.env.local`. It is kept, not deleted, and is not the
path for server-side dev realms.

### The old working name in code and data

- **Applied migrations are the carriers that can never be fixed.** Four name it
  in their header comments — `008`, `042`, `043`, `048` — and `043` also carries
  `Civitas/StuRaOS` in an inline comment on line 50. Migration files are
  hash-pinned in `manifest.json` and forward-only: editing one after it has been
  applied anywhere makes every existing database fail integrity verification on
  the next boot. These will never be edited.
- **Provenance comments outside the migrations remain.** Fifteen tracked files
  outside `gremion-ui/migrations/` still say "Civitas" in a comment: the
  `register.server.ts` self-registration headers of the calendar, content,
  elections, files, messaging and publishing modules, the files and messaging
  provisioning adapters and `protocol-documents.ts` with its test, the governance
  `resolution-challenges-db.ts` and two governance tests, one content-module
  migration comment (`1200_content_news_posts.sql`) and one comment in the
  hygiene script. They are comments, not behaviour; entered here as debt
  (a sweep needs the same care as the bare issue numbers below).
- The `(Civitas carve)` provenance comments that used to be the bulk of this
  entry are **gone** from source, and so are the `.env.example` and
  `docker-compose.yml` header banners. Take the current inventory with
  `git grep -n -F Civitas -- . ':!docs' ':!KNOWN_ISSUES.md'`; anything outside
  `gremion-ui/migrations/` and the comment files listed above that it returns is
  new debt, not entered debt.
- Outside code the name survives in exactly two documents, both deliberately:
  the labelled internal-alias note in `docs/about-gremion.md`, and the
  why-it-is-not-the-name section of [Name and trademark](https://github.com/Hello-N00del/gremion/wiki/Name-and-trademark) — which also has to
  name two *third parties'* marks (CIVITAS INTERNATIONAL Management Consultants
  GmbH and Civitas Connect e.V.) to explain the conflict at all.

**The contract documents are deliberately *not* on this list.** The `info.title`
and `info.description` of `contracts/**/*.json` are read by every consumer that
fetches the spec, so unlike the comments they are outward-facing and are
renamed for 0.1.0 rather than carried — `info.title` is not a breaking change
under the oasdiff gate. If `git grep -F Civitas -- contracts/` returns anything
in the tree you are shipping, that is a release blocker, not entered debt.

### The example hosts still carry the old flavour

The leftmost label is still `stura`, and the example hosts are not one family.
None of what remains is registrable by a stranger, but only some of it is
reserved by RFC 2606, so the distinction is worth stating rather than
flattening:

- **RFC 2606 reserved.** `stura.example.com` in `k8s/base/**` (the gremion-ui
  and gremion-public ConfigMaps, the Keycloak ConfigMap's `DOMAIN`, the Traefik
  IngressRoutes and middlewares, the nginx ingress example, the production
  overlay patches and `k8s/traefik/values-prod.yaml`), in
  `legal/legal.env.example`'s `DOMAIN` and in `scripts/setup.sh`'s prompt; and
  `stura.example.org` across ~15 unit-test fixtures.
- **Reserved, but not by RFC 2606.** `stura.example.edu`. RFC 2606 §4 names
  only `example.com`, `example.net` and `example.org`; `.edu` registration is
  restricted and EDUCAUSE holds `example.edu` for documentation, so it is not
  registrable — but the RFC does not cover it, and this is the one leftover
  that reaches a *rendered* surface.
  `gremion-public/src/routes/+page.svelte:213` uses `kontakt@stura.example.edu`
  as the contact form's `mailto:` target when `PUBLIC_CONTACT_EMAIL` is unset,
  and `gremion-ui/src/routes/portal/+page.svelte:41` displays it as the domain
  fallback.
- **Not reserved at all.** `example.de` — `stura.example.de`, `smtp.example.de`,
  `noreply@example.de` — in the `placeholder` attributes of
  `settings/tabs/TabEmail.svelte` and `settings/tabs/TabServices.svelte` (the
  `settings.smtpExampleDe`, `settings.noreplyExampleDe` and
  `settings.sturaExampleDe` message keys; the first-run wizard steps that
  carried the other two placeholders were deleted), and fixtures in unit-test
  files. `.de` is a registrable TLD and RFC 2606 does not reserve `example.de`.
  These are input *hints* and test inputs: nothing substitutes them, links to
  them, or sends to them.

**The version of this that was a live defect is fixed.**
`legal/legal.env.example` shipped `info@stura-muster.de` and
`datenschutz@stura-muster.de`, `.env.example` shipped `rat@hs.example.de`, and
`gremion-ui/.env.example` shipped `PUBLIC_BASE_URL=https://example.de` — value
defaults on registrable `.de` names, copied verbatim by `scripts/setup.sh` on
every fresh install and substituted into live `mailto:` links on the TMG §5
Impressum, the GDPR Art. 13 controller notice and the portal contact page. All
now read `council.example`, and hygiene check `i2` fails the tree if any host in
a value position of a tracked `*env.example` is neither a name IANA reserves for
documentation nor a dotless compose-service alias.

It is not renamed in 0.1.0 because it is a coupled set, not a string: the
Traefik `Host(...)` rules and the compose `DOMAIN` must move together (hygiene
check `j1` exists because of exactly that failure). The wildcard tenant legs
and their regexp-escaped domain key are gone since TASK-041 (whole-host
resolution), so that half of the set no longer exists. `gremion-ui/vitest.integration.config.ts`
already uses `council.example`, so the
tree is not internally consistent either — a normalisation pass should do all
of it at once, with hygiene check `j1` and `make lint-edge-host` watched.

### The retired staging host

The deployment at the old staging domain is gone, and so is the literal. This
entry used to record ~16 tracked files under `gremion-ui/` and `gremion-public/`
that still carried it, and an `i1` hygiene check whose declared scope excluded
exactly those two trees. **Both halves are now closed.** The app-source sweep
landed — the `AUTH_KEYCLOAK_ISSUER` and `SYNAPSE_SERVER_NAME` defaults are gone
from `register-default.ts` (a file that no longer exists), the seed blueprint's e-mail domain is
`@council.example`, and the fixtures use RFC 2606 names — so `i1` in
`scripts/kernel-hygiene-check.mjs` now scans **every tracked file**, with the
only carve-outs being the two files that must be able to quote what they forbid
(the hygiene script itself and `test/setup.bats`).

It is therefore no longer naming debt but an enforced invariant: a
reintroduction fails `i1`. Any `AUTH_KEYCLOAK_ISSUER` or `SYNAPSE_SERVER_NAME`
default you find in source is a bug, not a supported fallback.

### Internal references that outlive the private tracker

- **Bare issue numbers in shipped source.** Shipped source carries bare
  `#NNN` references to the private StuRaOS issue tracker; once public they
  resolve to Gremion issue numbers that do not exist. A mechanical sweep is
  deferred because a three-digit `#NNN` is also a valid CSS hex colour inside
  the `<style>` blocks of the same files, so the rewrite needs comment-context
  awareness and a full re-verify. The only reproducible number is the mechanical
  one — `git grep -oE '#[0-9]{3}' -- gremion-ui/src gremion-public/src
  packages | wc -l` returns 397 at the 0.1.0 root — and an unknown share of those
  are hex colours a naive rewrite would corrupt; that share *is* the ambiguity. Unswept from the
  same pass: internal plan codes (`HANDOVER-vN`, `P2.1c`, `WI-N`, `D-SECMOUNT`,
  `G-097`, "design §7 / meta-plan S5") in those files. Issue numbers disclose
  nothing on their own; the cost of getting the rewrite wrong is a broken
  stylesheet in the public repo.
- **Two contract documents are validated by no mode.**
  `contracts/calendar/asyncapi.calendar.json` and
  `contracts/content/asyncapi.content.json` describe the leaves of the `calendar`
  and `content` modules, which live under `modules/` in this tree.
  `boundary-lint --contracts` discovers documents from
  `contracts/kernel/` only, so those two are never schema-checked here. Widening
  the discovery today fails on a `collectUnresolvedRefs` false positive — the
  content spec's channel `$ref`s are percent-encoded
  (`#/channels/gremion.%7BtenantId%7D....`) and the collector cannot resolve
  them — which is a defect in the ref collector, not in the spec. Fix the
  collector, or move the two documents out with their modules; do not widen the
  gate onto a known false positive.
  (The stale `contracts/(kernel|newsletter)/openapi.*.json` filter that used to
  be recorded here is fixed: the newsletter half matched nothing and is gone.)

### Carve residue that no runner touches

Two files describe subsystems that left with their modules. Neither is wired
into `make test` or any CI job, so neither has run since the carve and neither
can fail — which is why the naming sweep found them by grep rather than by a
red test. They are recorded rather than deleted because deleting test material
is the operator's call, not a sweep's.

- `gremion-ui/test/cutover-flip-flag.bats` is the only file under
  `gremion-ui/test/`. It is a six-case BATS suite for
  `gremion-ui/scripts/cutover-flip-flag.mjs`, which is **not in this tree** —
  the script left with the finance module, and the flag values every case flips
  (`--to stufis`) name the decommissioned StuFis backend. Its `DATABASE_URL`
  default points at a `stura` user and a `stura` database that this repo never
  creates (`.env.example` names `keycloak`, `gremion` and `control`), and its
  setup `skip`s on an unreachable DB, so a hand-run is a silent skip rather
  than an error. Its header now says all of this; the honest fix is to delete
  the file with its module.
- `test/fixtures/.env.test` carries `STUFIS_DB_*`, `STUFIS_APP_*` and
  `STUFIS_OIDC_*` values. `git grep STUFIS_` finds no reader anywhere in the
  tree, and no BATS helper sources the fixture, so these are dead keys in a
  dead fixture rather than a leak — the values are visibly synthetic
  (`testpassword_stufis_db_32chars`).

### Verify this section against the tree you ship

Every claim above is an inventory of the working tree, so it decays the moment
a sweep lands — and this section is the repository's own honesty artifact, which
makes a stale entry here worse than a stale entry anywhere else. Before tagging,
re-run the four checks it rests on and correct any that disagree:

```
git grep -n -F Civitas -- . ':!docs' ':!KNOWN_ISSUES.md'    # migrations + the comment files entered above
git grep -n -F Civitas -- contracts/                        # must be EMPTY
git grep -n -F StuRaOS -- gremion-ui/src gremion-public/src # guard files only
pnpm --filter gremion-ui exec vitest run src/lib/brand.guard.test.ts src/lib/deploy-brand.guard.test.ts
pnpm --filter gremion-public exec vitest run src/lib/test/kernel-instance-leak.test.ts
node scripts/kernel-hygiene-check.mjs   # h1 wire root, h2 retired token (T11), i1/i2 retired hosts
```

The guard tests are the load-bearing ones: they are what turns this section
from a note into an enforced boundary. `brand.guard.test.ts` now fails on ANY
`StuRaOS` in `gremion-ui/src/**` non-test source — there is no exception set
left to add a file to.

### German-language defaults in a domain-neutral kernel

`gremion-public/src/routes/+layout.server.ts` defaults `institutionName` to
`Studierendenrat`, and several UI strings are German-only. The kernel targets
German councils first and this is honest for now, but it is a default a
non-German deployment has to override rather than a neutral one.

## Operator actions the repository cannot do for itself

These are not code defects; they are settings that have to be true for what
the repository says to be true.

- **GitHub private vulnerability reporting must be enabled** on this repository
  (*Settings -> Code security*). [`SECURITY.md`](./SECURITY.md) links the
  `security/advisories/new` form, and that link 404s for a researcher until the
  feature is switched on.
- **`security@gremion.de` must route and be read.** It is named in both
  `SECURITY.md` and [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md). An address
  that bounces is worse than none.
- **The narrowed `.gitleaks.toml` has been run, not just written.** Its broad
  path allowlists were replaced by value regexes, and gitleaks 8.30.1 was then
  run over the 0.1.0 tree twice — with this config and with the default rules —
  reporting zero findings both times. The `lint` job in `ci.yml` re-runs it on
  every push and pull request; a silent run is a passing run only because the
  config was proven against known fixtures first.
- **Repository settings that the flip sets and that must stay true:** secret
  scanning with push protection, branch protection on `main`,
  delete-branch-on-merge, Actions enabled with the cost governor, and the
  `@gremion` npm scope claimed by the operator before the first `v*` tag (see
  the header of `.github/workflows/release-npm.yml`).
## Design parity with product

The product vertical is the design source of truth and the kernel tracks it on a
lag; it is a private repository, so the deltas are recorded here rather than
linked. These are the known deltas after the design handover **v12**
(apex topology) port.

### Carried in v12

Ported as **mechanism only** — every instance-specific value is a prop/env with a
neutral default, and each new surface renders **nothing** when unconfigured. (The
`app.html` head and the members' CTA are the two places where an unconfigured
kernel's output does change; both are called out below.)

- **Portal base path.** `gremion-public/svelte.config.js` reads `kit.paths.base`
  from `BASE_PATH` (default `''` → portal at `/`), with a matching `ARG/ENV
  BASE_PATH` in its Dockerfile and a `PUBLIC_BASE_PATH` build arg in
  `docker-compose.yml`. Every internal link routes through `base` from
  `$app/paths`; `src/lib/test/base-path.test.ts` fails the build if a
  root-relative `href`/`action`/`src` reappears. The compose healthcheck follows
  the same variable — probing `/` under a base path 404s, which marks the
  container unhealthy and makes Traefik drop its routers.
- **Portal back-routes.** Apex strip in `PortalHeader.svelte`, colophon in
  `PortalFooter.svelte`, fed by `PUBLIC_APEX_URL` / `PUBLIC_APEX_LABEL` /
  `PUBLIC_APEX_NOTE` / `PUBLIC_APEX_COLOPHON`. All default to `null` and each
  surface is gated on **both** a target and a label: the kernel has no marketing
  site above it, and a dangling link is worse than no link. No product name,
  host or marketing copy is baked into the markup — the guard test asserts that.
- **Keycloak portal back-link.** `docker/keycloak/themes/gremion/login/`
  `url-guard.ftl` (strict shared validator) + `portal-back.ftl`, included by all
  four templates. Driven by the `gremion.portal-url` realm attribute; absent or
  invalid emits nothing at all. Uses `?esc`, **never** `?html` — Keycloak 26 runs
  FreeMarker with HTML auto-escaping on and rejects legacy escapers at parse
  time, which turns every login render into an HTTP 500. See
  [Keycloak realm template](https://github.com/Hello-N00del/gremion/wiki/Keycloak-realm-template).
- **Icon/`theme-color` plumbing** in both `app.html` files, pointing at
  `static/brand/{favicon-32,favicon-512,apple-touch-icon}.png`. This does change
  the rendered head: one dead `favicon.png` reference becomes three dead
  `brand/*.png` references plus a `theme-color`, until an operator supplies the
  files.

### Fixed in passing (they blocked the port)

- **`PUBLIC_*` were read from `$env/dynamic/private`.** SvelteKit's private
  dynamic env excludes every public-prefixed name, so
  `gremion-public/src/routes/+layout.server.ts` and the PDF redirect route silently
  saw `undefined` for `PUBLIC_CONTACT_NAME`, `PUBLIC_LEGISLATURE_LABEL`,
  `PUBLIC_MAIN_APP_URL` — the portal always rendered defaults and the PDF route
  always 500'd with "Main app URL not configured". Both now read
  `$env/dynamic/public`, matching their siblings and the product's QA-v11 F2 fix.
  Without this the v12 apex props would have been unreachable dead code.
- **The members' CTA no longer degrades to `href="#"`.** It renders only when
  `PUBLIC_MAIN_APP_URL` is set — same "no dangling links" rule as the apex strip.
  Note the visible consequence: a deployment that never set the variable used to
  show a dead button and now shows none.

### Deliberately NOT carried

- **The v12 icon files themselves.** The handover's icon family is built around
  the StuRaOS "S" mark. An unbranded kernel must not put one instance's glyph in
  every self-hoster's browser tab, so `static/brand/` ships the drop-in contract
  (see its `README.md`) and no images. Until an operator supplies them the three
  `<link>` elements 404 — as the single `favicon.png` reference they replaced
  already did, since neither app had a `static/` directory then (both now have
  one, holding only `static/brand/`, the drop-in contract).
- **`demo-hint.ftl`** (`gremion.demo-url`) — a demo affordance is an instance
  decision, not kernel behaviour.
- **The app-side half of the apex topology** — the product moved its
  authenticated home off bare `/` to `/dashboard` and gave `gremion-ui` its own
  `kit.paths.base`. Both are instance topology: the kernel's app boots standalone
  at `/`. Taking them later means a `base`-sweep across all of `gremion-ui/src`
  (and the app surfaces held in `gremion-modules`), not a config change.
- **The portal's clay `theme-color` (`#f4ede2`).** The kernel's portal `--paper`
  is still `#fafaf7`; `theme-color` is set from this tree's own token so the two
  cannot disagree.

### Still open

- **The portal brand mark is a hardcoded literal `S`.** `PortalHeader.svelte` and
  `PortalFooter.svelte` render `S` in the brand tile regardless of
  `institutionName`. Same class of leak as the favicon, but it is a visual-design
  change (Design-owned), so it is recorded here rather than fixed in passing.
- **No button-contract test.** The product ships a `button-contract.test.ts`
  pinning the healed button variants; the kernel carries the healed
  `button.svelte` and no test guarding it against regression.

`PUBLIC_PRODUCT_NAME` no longer defaults to a product name — it resolves to
`null` and the portal renders the product chip only when it is set. That entry
is closed.

Carried over from the v10 Part D interim-parity pass and **explicitly deferred by
Design** — do not close these as part of a design port:

- **No instance engine — graphite is hardcoded, not derived.** `gremion-ui/src/app.css`
  carries the module/component CSS (`.pill`, `.btn`, `.deck-*`, `.wiz-*`, finance and
  settings surfaces), but it has NO per-instance OKLCH engine: there is no `--i-h`/`--i-c`
  ramp, no `--on-accent`, and no `--punkt` instance-dot. The graphite default (hue 265,
  chroma factor 0.14) is written straight onto the static `--accent*` tokens rather than
  derived — the product generates the same values from its engine, and until Part D the
  kernel default was a static navy (hue 252). The `@gremion/tokens` package this gap
  was waiting for now exists (`packages/tokens`, with an OKLCH accent engine,
  `instanceAccentVars`), and the token blocks of `gremion-ui/src/app.css` are emitted
  from it; the graphite default there is still the literal v8 values rather than
  derived from the engine, and the per-tenant accent comes from the `<style>` that
  `instance-theme.ts` injects. The Keycloak side of the same gap
  is `login/instance-accent.ftl` (`gremion.i-h` / `gremion.i-c`), which the product
  has and the kernel does not — v12's `url-guard.ftl` establishes the
  realm-attribute pattern in the kernel, and instance-accent should adopt it when
  the engine is wired to the default.
- **Port the button-contract test.** The product version pins the healed variants
  (neutral ink-on-paper primary; `--on-rust` / `--rust-hover` destructive); see the
  entry under **Still open** above. `@gremion/tokens` has landed, so this no
  longer waits on it.

## Governance invariants

- **Audit-chain tail truncation.** The INV-1 hash chain detects mid-chain edits, but
  a self-contained chain cannot detect truncation of the tail. An external-anchor
  follow-up is deferred to a later phase. See [`docs/about-gremion.md`](./docs/about-gremion.md)
  (Governance charter & invariants).

## Votes / Nextcloud Polls tenant separation — CLOSED (K5#29 / S4#18)

Nextcloud is one shared instance (one user table, one OIDC mapping, one admin
credential), so the platform provisions no per-tenant Nextcloud user or group to
scope polls by. The votes module therefore binds each poll to its tenant with a
server-written `[gt:<tenantId>] ` title marker (`modules/votes/src/polls/tenant-scope.ts`
and its app twin) and enforces it on list, create, read, options and vote. Another
tenant's poll answers exactly like a missing one. Residuals: (1) polls created
before this change carry no marker and are invisible to every tenant until an operator
sets `VOTES_LEGACY_POLL_TENANT_ID` to the one tenant that owns them; (2) the marker
is visible to anyone who opens the poll in the Nextcloud UI itself, and Nextcloud
admins can still see all polls - isolation holds inside the module, not inside
Nextcloud; (3) a vote is attributed per Keycloak user, so a person who is a member
of two tenants votes once per tenant-bound poll, not once globally; (4) the marker
only counts on a poll owned by the module's Nextcloud admin account
(`NEXTCLOUD_ADMIN_USER`), so a poll typed straight into Nextcloud with a forged
marker is ignored; (5) the result counts live in Nextcloud and are NOT
tenant-isolated: any Nextcloud user can still vote in a poll through the
Nextcloud UI or OCS with their own session, and those votes show in the totals.
New polls carry a Nextcloud-side limit of one vote per member (`maxVotesPerUser`);
polls created before that change do not, and keep only the module's own check.

## Messaging: meeting-room alias adoption trusts the existing alias holder

`createRoom` adopts a room that already holds the `#meeting-<eventId>` alias (a race, or
a room from before the alias rules). It does not check who created that room.
`alias_creation_rules` (`modules/messaging/synapse/homeserver.yaml`) stops anyone but the
admin bot from registering NEW aliases, but an alias a member registered on a homeserver
before that rule existed is still adopted, and attendees invited to that meeting would
land in a room the squatter controls. A homeserver rendered before the rule needs a
re-init or an alias sweep (`#meeting-*` aliases not created by the admin bot) before
meeting rooms are used. A creator check in `createRoom` is not shipped because the
creator identity differs across room versions (room v12 creators are absent from the
power-level `users` map) and needs verifying against a live Synapse first.
