# Runbook: enabling the handover module for a customer

The handover module (tracks per office, a handover event with signatories, a sealed snapshot with a PDF) is an
**opt-in** module. It is deployed on the install like every other pilot module, but a customer starts without it, it
cannot be ticked when a customer is created (the panel's create form lists it as unavailable and refuses a form that
names it; the host-side `tenant-create create --enable handover` refuses it by name as well) and a council cannot switch it. The operator switches it on per customer with the panel request
`enable_module`. This runbook is that path, in order, with what to check after each step. The module's own description
is in [modules/handover/README.md](../../modules/handover/README.md); the lifecycle behind the request is in
[tenant-lifecycle.md](./tenant-lifecycle.md) ("Module self-service by the council" and "Module Karenz").

Every command below runs as the `gremion` operator user on the host; nothing here prints a secret. A step that fails
stops the order: do not go on to the next one.

## 0. Before the first customer: the release carries the module

1. **Merged first.** The change that adds the module is merged to the main branch of this repository. A repository
   that pins this one bumps its pin afterwards, never before: the other way round builds against a commit that does
   not have the change.
2. **Image build.** The release builds the `handover-service` image (the CD pipeline does it; the module's own
   `Dockerfile` copies only the module's `package.json`, `migrations`, `src` and `scripts`).
3. **Compose profile.** The install renders `COMPOSE_PROFILES` from `infra/host/module-profiles.json`:
   `gremion-init-secrets` writes `production,<the profiles of every pilot module>` into `state.env` and both
   `app-<colour>.env`. A host installed before the module existed adds `handover` to `COMPOSE_PROFILES` once, in the
   order that [the upgrade runbook](../ops/runbook/upgrade.md) gives (`app-<colour>.env` first, `state.env` after the
   `handover-postgres` container exists). Do not re-render with `--force`: that rotates every secret.
4. **Start the services.** `docker compose ... up -d` for the state project (it creates `handover-postgres`) and the
   deploy of the app colour (it starts `handover-service-<colour>`).
5. **Isolation evidence for the release tip.** The enable gate refuses a module without a passing cross-customer
   result for the tip that runs. `gremion-isolation run` produces the evidence on the release tree and
   `gremion-isolation record <file>` imports it; `record` refuses a file that does not name every proven module
   (the pilot modules and `handover`) and then reads the database, not the exit code of the import.

Verify on the **running system**, not in the repository:

```sh
LEAF=$(docker ps --filter label=com.docker.compose.service=handover-service --format '{{.Names}}')   # one name: the serving colour's leaf
DB=$(docker ps --filter label=com.docker.compose.service=handover-postgres --format '{{.Names}}')    # one name
UI=$(docker ps --filter label=com.docker.compose.service=gremion-ui --format '{{.Names}}')           # one name
docker inspect --format '{{.State.Health.Status}}' "$LEAF" "$DB"          # healthy, healthy
docker exec "$LEAF" env | grep -c '^GREMION_HANDOVER_PG_URL='             # 1 (a count only: the value holds a password)
docker exec "$LEAF" env | grep -c '^INTERNAL_HANDOVER_SECRET='            # 1
docker exec "$UI" env | grep -c '^HANDOVER_SERVICE_URL='                  # 1
```

Each of the three variables names exactly one container. More than one name means two colours run: make the check for
the serving colour.

## 1. The request

In the control panel, for the customer, file the request **enable_module** with module `handover`. The request form
asks for the **DPIA decision** of the module (required or not required, and the document reference): the decision is
the operator's, taken with the data protection officer before the first real handover (see "Counsel items" below). The
executor runs, in this order:

1. the deny list (the module must not be on it);
2. the version check: the loaded module version of `handover` is known to the platform with its export profile
   `rp-hnd-record`;
3. the pre-flight: a passing isolation result for the release tip and the DPIA decision row exist for the module;
4. `enableModule`: it creates the database `t_<hex32>__handover` on `handover-postgres` (owner `m_handover`), applies
   the module's migrations (`001`, `002`) as the owner, and then grants `m_handover_app` its rights, in that order.

A refusal names the failed step (`NO_ISOLATION_RESULT`, a missing DPIA row, a deny-list entry); fix that and file the
request again.

## 2. The switch follows the platform (about a minute)

The module-switch reconciler of the app sets `config.modules.handover = true` for the customer once the platform says
the module is on. Wait for it; do not edit the customer's config by hand. A customer's `config.modules.handover` that
stays `false` for more than a few minutes means the reconciler is off (the council requester pool is not configured on
this install) or the request is not finished: read the request's events in the control panel first.

Verify on the running system: as the customer, `/handover` loads (the rail shows "Übergabe"); and the database of the
customer exists on the module's server and is owned by the module's owner role (`m_handover`), not by the server's
administrator:

```sh
docker exec "$DB" sh -c 'psql -U "$POSTGRES_USER" -Atc "SELECT d.datname, r.rolname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE d.datname LIKE '"'"'t\_%\_\_handover'"'"'"'
# one row per customer that has the module: t_<hex32>__handover | m_handover
```

## 3. Run the end-to-end spec against the running system

The repository's tests prove the code; this proves the install. Redeploy first (never run it against a tree that is
not the running release), then, from a machine with a browser and the environment set (names only; the operator's own
test accounts, never committed):

```sh
export HANDOVER_E2E_BASE_URL=...        # the test customer's address
export HANDOVER_E2E_ADMIN_USER=... HANDOVER_E2E_ADMIN_PASS=...
export HANDOVER_E2E_OUTGOING_USER=... HANDOVER_E2E_OUTGOING_PASS=... HANDOVER_E2E_OUTGOING_NAME=...
export HANDOVER_E2E_INCOMING_USER=... HANDOVER_E2E_INCOMING_PASS=... HANDOVER_E2E_INCOMING_NAME=...
export HANDOVER_E2E_UNIT=...            # the unit both people belong to
pnpm -C gremion-ui exec playwright test tests/e2e/handover.spec.ts
```

The spec creates a track (named with a time stamp), runs a handover through signing on a 375 px wide phone and
downloads the PDF. It leaves a sealed handover behind: run it on the **test customer** only. Unset
`HANDOVER_E2E_BASE_URL` and the spec is skipped with a printed reason.

## 4. Switching it off, and on again

Switching the module off for a customer exports its database under `rp-hnd-record`, blocks it and hides the module;
the next request to the leaf answers `404 tenant_not_provisioned`. Switching it on again inside the 30 days
unblocks the same database with the same tracks. After day 30 the database is dropped and the export is kept
(`EXPORT_KEEP_DAYS.handover`, 730 days counted from day 30, provisional until the DPO confirms). See "Module Karenz" in
[tenant-lifecycle.md](./tenant-lifecycle.md) and the retention rows RC-HND-TRACK and RC-MOD-EXPORT.

## Counsel items: settle before the first real handover

The module stores and seals the names of persons and what they wrote about an office. These are open questions for
the data protection officer and counsel, not engineering switches; the module is built so each answer can be applied
without a migration:

- **RC-HND-TRACK reading.** The catalogue row says 2 years from the end of the office term, record content erasable in
  place, the commitment staying. Confirm that reading, including that a handover without a recorded term end is kept
  from the day of the last signature (the sealed document says which anchor it used), and that an older record may
  outlive 2 years from its term end because the kept export runs 730 days from day 30 after switch-off.
- **Legal-hold framing.** Whether a sealed handover can be the subject of a legal hold, who may place one, and that a
  hold does not extend to the content a person had erased on request.
- **Export profile.** Whether `rp-hnd-record` is the right profile for the export taken at switch-off, or the export
  should be taken under a separate one for the sealed records.
- **DPIA.** The decision row the pre-flight reads is the operator's record that this was settled for the customer.
