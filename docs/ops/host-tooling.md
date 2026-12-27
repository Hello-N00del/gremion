# Host tooling (`/opt/gremion`)

Everything a Gremion distribution host needs to be brought up, deployed to,
verified, backed up, restored and rolled back. The tooling is generic: it
carries no address, hostname or credential of any particular deployment.
Those live in two places and nowhere else — the env files under
`/opt/gremion/etc/env/` on the host, and the operator's own private runbook.

The sources are `infra/host/` in this repository; the tests are
`test/host/*.bats` and run with `make test-unit`.

## 1. Layout

One owner (`gremion`), one tree, `etc/` mode 0700:

```
/opt/gremion/
  etc/
    env/            state.env, app-blue.env, app-green.env, mail.env, ops.env
    secrets/        platform secrets, tenants/, ipcrypt, mail/ (DKIM keys)
    edge/active.yml the Traefik switch file
    gremion.dist.json   the distribution manifest
    tenant-hosts.txt    the tenant FQDN list (see below)
  releases/<tag>/   the config tree checked out at the release tag
  current -> releases/<tag>
  bin/              the gremion-* programs of section 4
  backups/          restic repository + staging area
  runtime/          active-colour, previous-tag, current-tag,
                    last-verify.json, last-backup.json, last-restore.json,
                    evict-targets.json, deploy.log
  logs/             hostd.log and rotated program logs
```

Override the root with `GREMION_ROOT` when running the tooling anywhere other
than a real host (the test suite does exactly this).

**`etc/tenant-hosts.txt`** is the one input several programs share and none of
them writes: it is owned by the **control plane**, which appends a tenant's
FQDN when it provisions that tenant and removes it on erasure — and, until the
control plane exists, by **the operator, by hand**.
Format: **one FQDN per line**; a `#` begins a comment; blank lines are
ignored. Three readers depend on it — `gremion-render --staging`
(the `extra_hosts` fragment),
`gremion-verify` (the default host list) and the ops project's blackbox
targets — so a host missing from this file is a host nothing probes and
nothing certifies.

## 2. The env contract

**One env file per compose project, and `--env-file` is the only flag any host
command may pass to `docker compose`:**

```
docker compose --env-file /opt/gremion/etc/env/state.env ps
docker compose --env-file /opt/gremion/etc/env/app-blue.env up -d
```

No `-f`, no `--profile`, no `-p`. Composition is written in the env file, not
on the command line: each file sets its own `COMPOSE_PROJECT_NAME`,
`COMPOSE_FILE` and `COMPOSE_PROFILES`. A command line that carries the file
list is a command line that can differ between two operators on the same host,
which is how an image and its config skew apart.

Project names are stack-scoped: `${STACK}-state`, `${STACK}-app-blue`,
`${STACK}-app-green`, `${STACK}-mail`, `${STACK}-ops`. Exactly five resources
are shared, declared `external: true` and created by `bootstrap.sh networks`:
networks `${STACK}_edge` and `${STACK}_state`, volumes
`${STACK}_traefik_acme`, `${STACK}_tenant_secrets`, `${STACK}_mail_data`.
Nothing else carries a `name:` key, so two stacks can share one machine
without touching each other.

### Keys the operator fills in

`gremion-init-secrets` renders the four templates, generates every secret and
leaves every operator-owned value as a `CHANGE_ME_` sentinel, then prints the
list of keys still to fill. The non-secret set, with generic examples:

| Key | Example | Meaning |
|---|---|---|
| `STACK` | `gremion` | prefix for every project and shared resource |
| `PLATFORM_DOMAIN` | `example.org` | the platform's own domain |
| `ACME_EMAIL` | `hostmaster@example.org` | ACME contact |
| `TRAEFIK_CERT_RESOLVER` | `le-http` | empty means the internal CA (staging) |
| `EDGE_BIND_IP` / `EDGE_BIND_IP6` | `203.0.113.10` / `2001:db8::a` | the edge listener; nothing binds `0.0.0.0` |
| `EDGE_HTTP_PORT` / `EDGE_HTTPS_PORT` | `80` / `443` | edge ports |
| `MAIL_BIND_IP` / `MAIL_BIND_IP6` | `203.0.113.25` / `2001:db8::25` | the mail listener and SNAT source |
| `EDGE_V4_SUBNET` … `OPS_V6_SUBNET` | `10.90.0.0/24`, `fd5a:90::/64`, … | pinned Docker subnets, dual-stack |
| `IMAGE_TAG` | `dist-v1.4.0` | the release the composition names |
| `GREMION_DIST_MANIFEST` | `/opt/gremion/etc/gremion.dist.json` | the assembler manifest path |
| `RESTIC_REPOSITORY` | `/opt/gremion/backups/repo` | local restic repository |
| `RCLONE_REMOTE` / `RCLONE_BUCKET` / `RCLONE_REMOTE_PATH` | `backup` / `<bucket>` / `gremion-restic` | the remote the repository is mirrored to and read back from; a missing copy is a failure. With `RCLONE_CONFIG_BACKUP_TYPE=local` the copy is on the same host: it is reported as that, with `offsite` false |
| `BACKUP_RETENTION_DAILY/WEEKLY/MONTHLY` | `14` / `8` / `6` | restic retention classes |
| `ALERT_WEBHOOK_URL` / `ALERT_EMAIL_TO` | `https://hook.invalid/backup` / `ops@example.org` | the two alert sinks of `gremion-backup`: a JSON POST and a mail (through the host mail transport, relay only, the path `gremion-cd` uses). A value that is empty, a `CHANGE_ME_` sentinel or on the `.invalid` TLD is "not configured", not a failed delivery; a `.invalid` URL is how an operator says "no webhook" while the template still requires the key. A run is alerted when at least one configured sink accepted it; with none configured, or every configured sink refusing, `gremion-backup` exits 1 (a more specific code is kept) |
| `SOAK_MINUTES` | `30` | how long both colours run after a switch |
| `HEALTH_EXEMPT_SERVICES` | (empty) | one-shot containers asserted `exited 0`, not healthy; each project's list must name services of its own render (TASK-036 census), and a new entry is a reviewed change |
| `RESERVED_HOSTS` | `www control rs1 mail mta-sts autoconfig autodiscover _dmarc` | names no tenant may claim |

Secret keys are every `CHANGE_ME_` key of `.env.example` plus
`RESTIC_PASSWORD`, `RCLONE_CONFIG_BACKUP_*`, `INTERNAL_PUSH_SECRET`,
`STALWART_ADMIN_PASSWORD`, `STALWART_API_KEY` (both `mail.env`; the API key
also `ops.env`), `VENDOR_SMTP_PASSWORD` (`system@`, `mail.env` only),
`ALERT_SMTP_PASSWORD` (`alerts@`, `mail.env` and `ops.env`) and the transitional
`PLATFORM_SMTP_PASSWORD` (`platform@`, `mail.env` only: the app tier no longer
holds it, PLAN-mail-transport M4) -- three generator groups, never one
(TASK-015, TRD-251).
`app-blue.env` and `app-green.env` additionally set `COLOUR` and the
colour-suffixed service URLs (`INTERNAL_BASE_URL`, `KERNEL_BASE_URL`,
`<LEAF>_SERVICE_URL`); no app-tier URL names a bare service name.

## 3. Exit codes

Every `gremion-*` program uses the same four:

| Code | Meaning |
|---|---|
| `0` | success; the post-condition was observed |
| `1` | an assertion or post-condition failed |
| `2` | usage error or a missing precondition (a file, an env key, a tool) |
| `3` | blocked on something outside the program — printed as `BLOCKED: <what>` |

`3` is never a failure of the host: it is the program refusing to guess. It is
what a deploy returns when a contract the release must supply is not there.

## 4. The commands

All `bash`, all asserting post-conditions rather than exit codes. All are installed under
`/opt/gremion/bin`, but `gremion-files-namespace`, `gremion-isolation`, `gremion-isolation-live`, `gremion-services` and `gremion-tenant` source the release's
own customer libraries (`lib/customer-ops.sh`, `lib/executor/db.sh`, `lib/access-log.sh`), which the install
does not copy: the `cd` stage of `bootstrap.sh` puts a launcher in their place that runs the program of
`/opt/gremion/current/infra/host/bin/` (so `gremion-tenant init` on the PATH works and is the live release's
own program), and the gates of a release run the candidate tree's own `gremion-isolation`.

| Command | Purpose |
|---|---|
| `gremion-init-secrets [--root DIR] [--stack NAME] [--force] [--host-build]` | render `etc/env/*.env` from the templates, generate every secret, chmod 600, refuse to overwrite; prints the keys the operator must still fill. Renders `COMPOSE_PROFILES` (production plus the pilot modules' profiles from `infra/host/module-profiles.json`) into `state.env` and both `app-<colour>.env`; `--host-build` renders `COMPOSE_FILE` without the release pins layers a git checkout built on the host does not have ([pilot-services.md](pilot-services.md)) |
| `gremion-validate-env --env-file FILE [--release DIR] [--template FILE]` | is a rendered env file fit to run its project: an absent file exits 2 with "run setup first"; `load_env`'s refusals (duplicates, sentinels, an empty template-marked secret) exit 2; a `COMPOSE_FILE` entry missing from the release tree or drift between keys sharing one generated secret exits 1. Never prints a value |
| `gremion-render [--release DIR] [--staging \| --legal-env-only \| --init-legal-env \| --control-panel-only]` | produce the host-rendered files (pgbouncer userlist, written mode 0640 and handed to group 70, the gid PgBouncer reads it as; `GREMION_PGBOUNCER_GID` overrides (numeric only), the group is set before the file is published, and the render fails, leaving any earlier userlist as it was, when the group cannot be set: the deploy user must be in that group, which bootstrap's `user` stage arranges; Keycloak internal CA and cert, ipcrypt key, every `docker/**/*.tmpl` (today `docker/element-call/config.json.tmpl`, from `PLATFORM_DOMAIN` and `PILOT_TENANT_HOST`, and `docker/livekit/livekit.yaml.tmpl`, whose relay values are derived from `PILOT_TENANT_HOST` and which refuses a value that is not a lower-case host name; the outputs are gitignored; LiveKit takes its keys from its environment, not a template), `legal/legal.env`; with `--staging` the `extra_hosts` fragment) and assert each output exists, is a file and is non-empty. `legal/legal.env` is a copy of the host's `etc/legal.env` (the state project's `legal` service reads it for every compose command), refused with exit 2 while that file is absent or holds a `CHANGE_ME_OPERATOR_` value or the example's placeholder; `--init-legal-env` creates `etc/legal.env` from the release's `legal/legal.env.example`, `--legal-env-only` renders just that copy (`gremion-deploy` does so in its step 2, before the first compose call on the tree); `--control-panel-only` renders just the opt-in control router, which can only be written after the switch has written the `panel` service (`gremion-deploy` does so in its step 10, and `gremion-switch` itself renders it when the key is set and the file is missing, so a host built by hand needs no extra step; run it yourself only when the switch said it could not), and `--defer-control-panel` makes the full render check that opt-in without writing the router (`gremion-deploy`'s step 4). The control host is `CONTROL_PANEL_HOST` (state.env; a lowercase DNS host name, validated by `gremion-render`, `gremion-verify` and the ops render with exit 2, it may lie outside the platform domain) or, empty or absent, `control.<PLATFORM_DOMAIN>`, and `CONTROL_PANEL_ORIGIN` must be exactly `https://` and that host. The opt-in is refused, exit 2 and no router, when `CONTROL_PANEL_ORIGIN`, the app envs, the `docker-compose.control-public.yml` entry of their `COMPOSE_FILE` and the operator CA disagree, in either direction |
| `gremion-fw-proof` | the firewall drill: egress TCP/25 refused off the mail subnet, allowed on it, the observed source address after SNAT, and Docker's own NAT table still present |
| `gremion-hostd --socket \| --ssh` | the restricted agent of section 5 |
| `gremion-dns-check --domain D --edge-ip A --mail-ip B [--edit N]` | verify the published record set for one edit of the DNS table, one line per record |
| `gremion-mail-bringup [--assert N\|all]` | the mail asserts in their required order, refusing to run out of order. With `MAIL_TRANSPORT=relay`: `--assert relay\|r1\|r2\|r3\|r4` (relay reachable, STARTTLS and certificate, an authenticated test message to `--external-to`, the delivered headers via `--results-file`); asserts 1-6b are refused by name, never skipped as passes |
| `gremion-vendor-mail <subcommand>` | the vendor mail tooling of `ops/vendor-mail` (TASK-015): `principals issue\|revoke\|list`, `realm-smtp` (no argument: `master` -> `system@`; `--realm platform`: the ops realm -> `system@`; `--realm <r> --tenant <token> [--rotate\|--revoke]`: a customer realm -> its own `kc-<token>@` principal, issued, stamped and read back, TASK-043 G2; `--revoke` empties the realm's sender and reads it back BEFORE deleting the principal, and a rerun converges, TASK-043c), `collect` and the vendor-mail checks, each `.mjs` run as `docker run --rm` of the digest-pinned `VENDOR_MAIL_NODE_IMAGE` (the host carries no Node). Runs from `current/infra/host/bin` or installed in `<root>/bin`, where it takes `ops/vendor-mail` from `<root>/current`; see `ops/vendor-mail/RUNBOOK.md` |
| `gremion-calendar-move [--release DIR] [--container NAME] [--admin-user ROLE] [--db-prefix PREFIX] [--apply --backup-dir DIR]` | the one-time move of each customer's `calendar_<slug>` database into the lifecycle database `t_<hex32>__calendar` ([pilot-services.md](pilot-services.md), "Calendar: move to the lifecycle database"): runs `modules/calendar/scripts/move-to-lifecycle-db.mjs` as `docker run --rm` of the digest-pinned `VENDOR_MAIL_NODE_IMAGE` (the host carries no Node), with a docker CLI mounted read-only and the docker socket read-write for that one capability-less, network-less container (the script reaches the database by `docker exec`). The CLI is not the host's own binary: it is copied (`docker create` + `docker cp`, removed again afterwards) out of a digest-pinned docker CLI image named in the program, so the first run pulls that image; a preflight refuses a CLI that does not run in the node image. Dry run by default; `--apply` needs `--backup-dir` (a host directory mounted at `/backup`: created `0700` when absent; an existing one keeps its mode and must be owned by the caller, whose uid the container runs as). `--release DIR` names the release clone that carries the script and is the only place looked at: give it for the move before the deploy, when `<root>/current` is still the previous release and has no script (a bare run of the installed program is then refused, exit 2, pointing at `--release`). `--admin-user` defaults to `calendar`; an install with another `CALENDAR_PG_USER` passes it. Exit codes are the script's, 2 also for a precondition of the launcher. Without `--release` it runs from `<release>/infra/host/bin` or installed in `<root>/bin`, where it takes the script from `<root>/current` |
| `gremion-services wire <slug>` | wire the pilot's services to one customer's realm after its create request succeeded: the Synapse issuer and client secret, the post-realm `messaging` profile, the admin bot (bootstrap mode, token recorded once), Nextcloud's `user_oidc` provider and apps, then `gremion-ui` recreated; idempotent, post-conditions read from the running stack ([pilot-services.md](pilot-services.md)) |
| `gremion-services align-apps [--allow-downgrade]` | put every pinned Nextcloud app that drifted (older, newer, disabled or absent) back at the version the running image pins, from the copy baked into the image (the app store is off), then `occ upgrade` and a read-back, with `nextcloud-cron` stopped in the meantime; logged; an app newer than its pin moves back only with `--allow-downgrade`; `wire` never does this ([pilot-services.md](pilot-services.md)) |
| `gremion-files-namespace [--slug S] \| --apply --backed-up --reason T [--slug S] \| --key-of ID \| --fragment-of UNIT-ID` | move the Nextcloud group folders and groups of every customer into the per-customer namespace (`<unit name> (<key>-<fragment>)`, `ou-<key>-<unit id>`; the name is the unit's current name): a dry run by default that lists every move and changes nothing; `--apply` needs a backup taken first and a reason, takes `runtime/hostd.lock`, writes an access record per customer and the pre-change state to `runtime/files-namespace/`, and is idempotent. A folder it cannot move without guessing is a `PROBLEM` (exit 1). Exit 0 ok, 1 a step failed or a problem, 2 usage, 3 host lock held ([pilot-services.md](pilot-services.md#moving-existing-group-folders-into-the-customer-namespace)) |
| `gremion-tenant <verb>` | the host half of the customer lifecycle (TASK-043): `init [--realm-only] [--keycloak-container K] [--panel-origin O]`, `create <slug> --host H --config F --it-admin E --council-admin E [--enable a,b]`, `suspend|resume <slug>`, `reconcile <slug> [--apply]`, `adopt-kernel-roster <slug> --reason <text>` (move an active customer to the new user management, [tenant lifecycle](../runbooks/tenant-lifecycle.md#the-new-user-management-at-the-end-of-a-creation)), `status <slug>`, `panel`, `operator add <email> [--no-mail] [--keycloak-container K]` |
| `gremion-isolation run [--out DIR] \| record <file>` | the cross-customer isolation evidence of the release tip (pilot wave 2): `run` starts the kernel's pinned postgres as `gremion-iso-<tip8>` with no published port, joins a toolchain container (`test/isolation/tenant/Dockerfile`, no repository content) to its network namespace, clones the clean release tree there, installs with `--frozen-lockfile`, runs `verify --only isolation:tenant` and moves the stamped file to `<root>/data/isolation-evidence/<tip>.json` (0644); both containers and the temp directory are removed on every exit path. `record` refuses a file that is not a clean verify stamp for this tip, carries a `scratch-fixture:` reference or does not name exactly the proven modules (the pilot modules and the opt-in module `handover`), imports it through `tenant-create isolation-record`, then reads `plt.isolation_test_result` and fails unless each module's LATEST `cross_customer` row is a pass on this tip. Exit 0 ok, 1 a step or post-condition failed, 2 usage or precondition (dirty tree, no tip, another tip's file), 3 blocked by a container of an earlier run. See [Isolation evidence](https://github.com/Hello-N00del/gremion/wiki/Isolation-evidence) |
| `gremion-isolation-live <slugA> <slugB> [--unit NAME] [--user NAME]` | the live two-customer isolation probe: on an install with two wired customers it acts as one fixture user per customer (the same username in both realms, always starting with `isoprobe`) and proves, in both directions, that a user of one customer cannot read the other's chat rooms, files, office documents, calendar, polls or call on the shared Synapse and Nextcloud, and that a token of one customer is refused (401) on the other's host. The fixture is made by the operator first (header of the program). A password is set on the fixture user and a temporary direct-grant client is created per realm with the realm admin client, both through curl's stdin config (nothing on an argv); the client is deleted in an EXIT, INT and TERM trap. Every denial needs a positive control on the own resource; a folder is identified by its group-folder id, never by the unit name; save and close of the office editor stay unproven until a manual open. Report-only: it does not feed the module enable gate. Exit codes, exactly: 0 all sections PASS, 1 any FAIL (only ever a finding), 2 usage (the arguments, nothing after them), 3 any NOT-ENABLED or NOT-READY (fixture, token or host precondition missing, an unreadable env file, or the host lock held or unopenable) with no FAIL, a stop before the verdict whatever the code of the failing command (`RESULT: ABORTED`), or an all-PASS run whose temporary client could not be confirmed deleted (`RESULT: CLEANUP-FAILED`; delete it by hand); 130 or 143 when stopped by a signal (the clean-up still runs). No secret is on any argv, jq's included. The office section PASSes only on a release that maps a missing document to 404 and a refused one to 403 on the edit-token route; an answer of 500 or 502 there reads as FAIL |
| `gremion-executor --loop \| --once` | the host-side executor of the control panel's provisioning requests (TASK-043d-1): pulls each request from the platform database (it opens no socket and listens on nothing), takes `runtime/hostd.lock` without blocking so a deploy, switch or rollback in progress skips the cycle, has `tenant-create request-verify` decide the request, runs the kind's handler (`create`, `suspend`, `resume`, `enable_module`, `disable_module`, `record_dpia`, `reconcile`, `import_members`, `seed_vertical`; a council is operated from the panel's customer page, TRD-044) and records every output line as an event (credential lines withheld) and in `runtime/executor/audit.log`. `--loop` is the daemon (`gremion-executor.service`); `--once` claims at most one request and exits (0 ok or nothing queued, 1 failed or refused, 2 usage, 3 blocked by the host lock) |
| `gremion-verify [--colour c] [--hosts FILE] [--reboot]` | the verification contract: enumerate every router from the Traefik API that belongs to the kernel's own compose projects (`<stack>-state`, `<stack>-app-blue`, `<stack>-app-green`), classify it, assert certificates, health, the host pin and the ACME path; docker-provider routers and middlewares of any other compose project that the stack-scoped edge serves are listed as one informational line each (`foreign` in `last-verify.json`) and refused when they claim a host of the platform, the control panel or a customer (a fully-qualified spelling with a trailing dot counts as the same host), when their rule is not confined to a host in every branch, when the rule cannot be parsed, when the router asks for a rule syntax other than v3, or when it serves anything but a service a foreign container declares (a kernel backend, the active colour or an internal service); with `--colour c` it reads the colour's own `gremion-ui` and requires that every leaf service the colour is told to call (a `*_SERVICE_URL` naming `<leaf>-service-<c>`, or a `*_BACKEND=service`) and every `<leaf>-service` its compose project runs resolves from inside it, so a leaf that is not part of the install is not asked for while a configured one that does not resolve fails naming its env key (an explicit `GREMION_LEAVES="a b"` replaces that derivation; with no leaf configured or running the output says so); asks for the sign-in page of every customer's realm and of the operators' realm and fails when it is not 200 with a form (see "The sign-in page" below); for every host it probes over HTTPS, in every mode (the live edge, not the colour), runs a TLS 1.3 handshake through the edge that offers only the hybrid group `X25519MLKEM768` and fails when that group is not negotiated (see "Post-quantum key exchange" below), or prints `NOT CHECKED` when the host's openssl cannot speak the group; print the six P4 waivers of `docs/ops/release-1-waivers.md` as `WAIVED`; writes `runtime/last-verify.json`. **Refuses to run without that ledger** — see below |
| `gremion-switch <colour> [--no-evict]` | fan the eviction out, rewrite `etc/edge/active.yml` atomically, wait for Traefik to serve the new target, record `runtime/active-colour` |
| `gremion-deploy <tag>` | the release procedure, twelve steps, token on stdin; logs `STEP n <name> ok\|fail` to `runtime/deploy.log`. Step 5 is `gremion-migration-dump preflight --release <tag>`; step 12 records the release (`current-tag`, `previous-tag`, `current`), step 12b runs `switched --release <tag>` (a failure there exits 1 with `DUMP-NOT-DELETED` and `STEP 12b dump-delete fail`, the release already recorded, before the soak), step 12c is the soak |
| `gremion-migration-dump preflight\|switched\|discard\|restore\|status` | the pre-migration dump (TASK-075, TRD-206): ONE dump of each database a release's migrations alter, in `GREMION_MIGRATION_DUMP_DIR` (0700), recorded in its `ledger.jsonl` and `journalctl -t premigration-dump`; deleted, logged, once that release's switch succeeded. `preflight` refuses while another release's dump is live and prints the `restore`/`discard` commands; `restore --release R --db D --accept-loss-since <time>`; `discard --release R --reason <text>` is the logged operator exit |
| `gremion-rollback [--to-tag T]` | switch back while the old colour is up, otherwise redeploy the previous tag; a live pre-migration dump refuses a redeploy (exit 3, naming `status`/`restore`/`discard`); after a succeeded switch it says no dump exists |
| `gremion-backup [--label L] [--class daily\|snapshot]` | enumerate from the running system, archive, restic, mirror to the remote, report; writes `runtime/last-backup.json`. `offsite` is true only when the remote is not of type `local`; for a `local` remote it is false, `copyOnSameHost` is true, the `BACKUP:` line says `copy=same-host` and the run still counts as ok. While the volume that Nextcloud's job service (`nextcloud-cron`) mounts is archived, that service is stopped, and it is started again however the run ends, short of the process being killed outright; a run after which it is not seen running fails and names the `docker start` command. A `nextcloud-cron` that is already not running (stopped, only created, or paused) is left as it is: the backup is made in full and the run then fails, naming the command, unless the service runs by then. A volume archive that fails is made again from the start, at most twice more. Besides the databases, volumes and `etc/` it stages the host data directories of `BACKUP_HOST_DATA_DIRS` (today `data/module-exports`, the kept module exports) at the same relative path under `backups/current` (read through a root container like the volumes, because tenant-create writes them as root with mode 0700), and fails the run when the staged file names or sizes differ from the directory |
| `gremion-snapshot <tag>` | `gremion-backup --label <tag> --class snapshot`, plus the artefact-class floor. No longer run by `gremion-deploy` (TASK-075 replaced step 5); kept for an operator's manual snapshot until TASK-089 |
| `gremion-backup-verify [--snapshot ID\|latest] [--read-data-subset N%]` | read the stored restic snapshot back against the running system (TASK-089b): one dump per database of every running Postgres server of the state project, `<db>.sql.gz` for the kernel's three and `<service>__<db>.sql.gz` for every other pair, each missing or unexpected one named; every dump a complete gzip stream above a floor, streamed through `restic dump`; the state and mail volume archives; no `buckets/` tree; `runtime/last-backup.json` ok and younger than `BACKUP_VERIFY_MAX_AGE_HOURS` (default 26). Read-only (restic `snapshots`, `ls`, `dump`, `check`, all `--no-lock`), `RESTIC_REPOSITORY` and `RESTIC_PASSWORD` read per key from `state.env`; writes `runtime/last-backup-verify.json` on every outcome; exit 3 when the repository cannot be read. The drill that uses it is [runbook/backup-drill.md](runbook/backup-drill.md) |
| `gremion-restore-into --stack S --snapshot ID\|latest [--rto]` | restore a snapshot into a *different* stack, never into `etc/`, then neuter and prove by content |
| `gremion-neuter --stack S` | point every SMTP host at a null sink and blank the publish tokens in stack `S` — env files, tenant `config.json`, the control registry and every Keycloak realm's `smtpServer` — asserted through `docker exec … env` and a kcadm read-back |
| `gremion-operator-ca create\|issue\|verify\|install\|status` | the operator's device-certificate authority for the control panel's client-certificate gate (`docs/runbooks/control-panel-access.md`): `create` and `issue` run on the operator's own machine (the CA key never reaches the host; 90-day device certificates as PKCS#12), `install` places the CA certificate at `etc/edge/mtls/operator-ca.pem` and makes Traefik re-read it, `status` and `verify` read |
| `gremion-cd <verb>` | continuous deployment of the host (CD stage 1). A timer starts `tick` every five minutes; it picks up the newest merged and green commit of the main branch, classifies it, and releases an application-only change by building the idle colour, dumping and migrating, switching, watching and committing, or holds it and mails the one command that applies it. Verbs: `help`, `version`, `status [--json]`, `hold`, `resume [--discard-dump] [--accept-descendants]`, `release-now <sha12\|main> [--with-state] [--force-blocked] [--accept-range --reason TEXT]`, `rollback`, `reconcile`, `adopt [--re-adopt --reason TEXT]`, `selftest`, `tick`, `watchdog`, `poll`, `classify`; exit codes 0 ok, 1 a failed assertion, 2 usage or a bad config, 3 busy or blocked. The kill switch is the file `etc/cd.disabled`. The operator document is [continuous-deployment.md](continuous-deployment.md): holds and their way out, the dump set, the lock span, adoption, applying host programs in a window, the hand procedures and the release-cadence amendment |

### Forgetting a release snapshot

Retention is scoped to `class=daily`, so nothing forgets a snapshot taken with
`--class snapshot` (a `gremion-snapshot <label>` run, or `gremion-backup --class
snapshot --label <label>`): those stay until the operator removes them. `gremion-backup` counts them
on every run and, past `BACKUP_SNAPSHOT_CLASS_WARN` (default 20), prints a
`BACKUP-WARN` line with the command that forgets one; the backlog never fails the
run. The command is the one `gremion-backup` prints, with `RESTIC_REPOSITORY` and
`RESTIC_PASSWORD` from `state.env` in the environment:

```sh
restic -r "$RESTIC_REPOSITORY" forget --tag class=snapshot --tag label=<label> --prune
```

It is destructive. List first with `restic -r "$RESTIC_REPOSITORY" snapshots --tag
class=snapshot` and check that the listing shows only what is meant to go.

### The release tip of an enable (`GREMION_RELEASE_TIP`)

Enabling a module for a customer is refused unless the module's latest
cross-customer isolation result passed on the release being run (TASK-044,
TRD-060/063). `gremion-tenant` derives that release tip itself: every
`tenant-create` one-shot gets `-e GREMION_RELEASE_TIP=<sha>`, where `<sha>` is
`HEAD` of the release tree (`GREMION_RELEASE_DIR`, default `<root>/current`),
the checkout `gremion-deploy` authenticated against the allowed signers. It is
never read from the caller's environment or from a request payload. A release
tree that is not a git checkout of its own, or a value that is not a full
lowercase commit id, gives an empty tip; only an enable verb then refuses
(`NO_RELEASE_TIP`), `status` and `suspend` are unaffected. An isolation pass
recorded for another commit (a re-tag, a docs-only commit after the verify run)
is refused as `ISOLATION_STALE_TIP`; re-run the isolation harness on the tip.

### The isolation evidence (`gremion-isolation`)

The gate above reads `plt.isolation_test_result`; on a host built from one pinned
commit nothing else fills it. Run `gremion-isolation run`, then
`gremion-isolation record <file>`, AFTER the host build of the commit you will
run: any later commit, a docs-only commit included, makes the pass
`ISOLATION_STALE_TIP`. The stamp is forgeable by hand until TASK-046 signs it, and
the evidence supports a single-customer install only (the app-layer proofs run
against one shared Nextcloud and one shared Synapse). [Isolation evidence](https://github.com/Hello-N00del/gremion/wiki/Isolation-evidence)
states the cases, what they prove and what they do not.

### The Grafana sign-in secret (`etc/secrets/grafana/client_secret`)

Grafana (the operator-only observability project) signs operators in through the
`grafana` client of the ops realm, and it needs that client's secret in
`etc/secrets/grafana/client_secret` (0600). Who writes the file depends on how
the realm was made, and `render-ops.sh` reports the outcome as `grafana-sso=pending`
(file absent: Grafana starts, nobody can sign in) or `grafana-sso=ready` (file
present). Three cases, as in `compose/observability/README.md`:

- `gremion-tenant init --realm-only --keycloak-container <kc>` writes the file
  itself, 0600, after it has read the realm back.
- `gremion-tenant init` on the pooled stack (the default) does not write it:
  `tenant-create` creates the realm and Keycloak generates the secret, so the
  operator reads it once with block **A** of that README. The pooled-path write
  belongs to TASK-043d, which replaces `gremion-tenant` as the operator surface.
- an ops realm made before TASK-039 has no `grafana` client. `gremion-tenant init`
  on the pooled stack adds it with the rest of the template (upgrade runbook step
  8a); a realm made with `--keycloak-container` gets it with block **B**. Then
  read the secret (block **A**).

Then re-run `render-ops.sh` and restart Grafana. The secret is never printed,
copied into a provisioning file or put on a command line.

### `gremion-verify` and the signed waiver ledger

`gremion-verify` will not run without `docs/ops/release-1-waivers.md`, the
signed ledger of the six release-1 waivers. A release tree that cannot say what
it did **not** prove must not report green, so an absent ledger is exit 2 — a
missing precondition, not a failed assertion.

It looks for the ledger in this order:

1. `$GREMION_WAIVER_LEDGER`, if set. `gremion-deploy` sets it for its two verify
   steps, so the release being deployed is verified against its own ledger; an
   operator can set it by hand for a one-off run, and an **exported** value wins
   over the deploy's own default (see below).
2. `docs/ops/release-1-waivers.md` relative to the verifier's own checkout, when
   it is run out of a release tree rather than from `/opt/gremion/bin`.
3. `/opt/gremion/current/docs/ops/release-1-waivers.md` — what the installed
   copy and the reboot gate read.

If you meet `FAIL signed waiver ledger absent from the release tree: …`, the
tree `current` points at carries no ledger (a rollback to a release cut before
the ledger existed does that). Name a ledger explicitly to get past it:

```bash
GREMION_WAIVER_LEDGER=/opt/gremion/releases/<tag>/docs/ops/release-1-waivers.md \
  gremion-verify
```

### The sign-in page in `gremion-verify`

Healthy containers do not show that a person can sign in, so `gremion-verify` asks for the page
itself. Through the edge, for every customer's realm router the
edge has loaded and for the operators' realm on the platform domain (where the edge has its
router), the authorization page has to answer 200 with a form. Nobody signs in. A host without a
customer asks for no customer page.

| answer | verdict |
|---|---|
| 200 with a form | OK |
| any other status, 200 without a form, no answer | FAIL, naming the class (`http_<status>`, `no_form`, `no_answer`) |
| 403 from a customer's realm | `NOT CHECKED`: what a disabled realm answers, a suspended customer |
| 404 from the operators' realm | `NOT CHECKED`: the realm is not there yet, `gremion-tenant init` makes it |

A release program (the gates of `gremion-cd`, both verify steps of `gremion-deploy`) sets
`GREMION_VERIFY_SIGNIN=report`: a wrong page is printed and not counted, so that a page that was
wrong before a release does not stop the release that repairs it. A run by hand and the reboot gate
count it. The reboot gate answers a failure by restarting the active colour once, which does not
restart the sign-in service.

### Post-quantum key exchange in `gremion-verify`

The edge negotiates the hybrid key exchange `X25519MLKEM768` with clients that
offer it. `gremion-verify` holds that: for each host it checks over HTTPS (the
platform domain and every line of `etc/tenant-hosts.txt`, or the `--hosts` file)
it runs `openssl s_client -tls1_3 -groups X25519MLKEM768` against
`EDGE_BIND_IP:EDGE_HTTPS_PORT` with the host as SNI, so the handshake completes
on the hybrid group or not at all, and reads the `Negotiated TLS1.3 group:` line.
The probe does not depend on `--colour`: it always talks to the live edge.

| Outcome | Printed | Counts as |
|---|---|---|
| the group is negotiated | `OK   <host> negotiated X25519MLKEM768 through the edge` | a pass |
| no handshake, another group, or no answer within `HTTP_TIMEOUT` | `FAIL TLS key exchange for <host> did not negotiate X25519MLKEM768 …` | a failure (exit 1; `failures` in `last-verify.json`) |
| the host's openssl does not list the group | `NOT CHECKED …` once per run, with the reason | neither: not printed as `OK`, kept in `notChecked` of `last-verify.json`, and the last line reads `all checks passed (1 not checked, listed above)` |

A host openssl lists the group when it is OpenSSL 3.5 or newer (`openssl list
-kem-algorithms` names `X25519MLKEM768`). On an older openssl the probe cannot be
made, which is a statement about the client and says nothing about the edge, so it
is reported `NOT CHECKED` rather than as a pass; upgrading openssl on the host
turns the check on. The client-certificate control host is not probed: a
connection to it without a certificate is expected to be refused, and that refusal
is already asserted.

Because it is an assertion like the others, a failure here also fails
`gremion-deploy` steps 9 and 11 and starts the reboot gate's single restart; look
at the edge's TLS options (the curve preferences of the default and the
per-router TLS options) rather than at the application containers.

### The same ledger in `gremion-deploy` and `gremion-rollback`

`gremion-deploy` treats the ledger as a **release-tree contract**, checked at
step 2 beside `docker-compose.app.yml`, `docker-compose.pins.yml`,
`docker-compose.state-pins.yml` and `release.json`. A tag whose tree carries no ledger is refused there:

```
BLOCKED: docs/ops/release-1-waivers.md absent (spec B): /opt/gremion/releases/<tag>/docs/ops/release-1-waivers.md
```

— exit 3, `STEP 2 checkout fail`, before the deploy token is spent on a pull
and **before** step 6 stops the old colour or step 7 applies migrations. It is
checked there rather than at step 9, the first step that runs `gremion-verify`,
precisely so the failure cannot land on a half-deployed host. That matters for
`gremion-rollback` class (b), which redeploys the previous tag with
`--no-switch`: that skips steps 10–12 but **not** step 9.

To redeploy a tag cut before the ledger existed, export the ledger **before**
invoking the deploy. The export is honoured by the step-2 check and by both
verify steps:

```bash
export GREMION_WAIVER_LEDGER=/opt/gremion/current/docs/ops/release-1-waivers.md
echo "TOKEN $GHCR_TOKEN" | gremion-deploy <tag> --no-switch
```

Reading a ledger from outside the tree being deployed is a deliberate, recorded
exception: the printed `WAIVED` table then describes the ledger you named, not
the tag. Write down which ledger you used.

In the reboot gate that same exit 2 is reported as
`REBOOT-GATE: verify=precondition-failure restarted=0` and alerts with the
verifier's own message. It deliberately does **not** restart the app project:
restarting containers cannot make a missing file appear.

## 5. The deploy channel

```
the operator's deploy client (a manual step; the deploy.yml workflow that did this was retired)
    │  ssh, forced command, key-only, no pty
    ▼
gremion-hostd --ssh          allow-list + argument validation
    │
    ▼
gremion-deploy <tag>         token on stdin, docker logout in a trap
```

The host's `authorized_keys` entry for the deploy key is
`command="/opt/gremion/bin/gremion-hostd --ssh",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty`,
so the key can do nothing but talk to the agent. The agent accepts exactly
`noop`, `deploy <tag>`, `switch <colour>`, `rollback`, `snapshot <label>`,
`verify [--colour c]` and `backup`; a tag must match
`dist-vX.Y.Z`, a colour must be `blue` or `green`, and anything else is
answered `EXIT 2`. Every invocation is appended to
`/opt/gremion/logs/hostd.log`.

**One host operation at a time.** `deploy`, `switch`, `rollback`, `snapshot` and
`backup` are mutating: each takes a non-blocking `flock` on
`/opt/gremion/runtime/hostd.lock` before its program starts, and a second one
answers `busy` with `EXIT 3` instead of racing the first on the colours, the
migrations or the staged backup tree. `noop` and `verify` are read-only and are
never blocked. The program inherits the lock (and `GREMION_HOST_LOCK_HELD=1`),
so `gremion-backup`, which the systemd timer starts directly and which takes the
same lock itself, does not wait on its own parent. `gremion-deploy`,
`gremion-rollback` and `gremion-tenant`, started directly at the host rather than
through `gremion-hostd`, take the same lock the same way and answer `busy`
(`EXIT 3`) when it is held. A deploy requested while the
nightly backup runs is therefore answered `busy`; retry it when the backup has
finished.

**The backup trigger's result line.** A started `gremion-backup` run ends, on
every exit path, with one machine-readable line printed last, before the
agent's `EXIT <code>` trailer:

```
BACKUP-RESULT {"state":"finished","startedAt":"<ISO>","finishedAt":"<ISO>","exitCode":0}
```

`state` is `finished` for exit 0 and `failed` otherwise (`exitCode` is the code
the run really exits with, 3 when it was `busy`). The settings API reads it
from the `backup` verb's output; `runtime/last-backup.json` remains the report
of the run itself.

**The wire format.** The client writes lines and reads lines; the response
always ends with an `EXIT <code>` trailer:

```
→ TOKEN ghs_xxxxxxxxxxxxxxxxxxxx
→ deploy dist-v1.4.0
← STEP 1 login ok
← …
← EXIT 0
```

**The agent's `EXIT` trailer, not the ssh exit status, is the verdict:**
the deploy client reads the last `EXIT <code>` line, fails the run on any non-zero
code, and fails the run when the response carries no `EXIT` trailer at all —
a connection dropped just after a success line must never read as a green
deploy. A zero trailer together with a non-zero ssh status also fails.

The registry token is passed on stdin, never as an argument and never to
disk. `gremion-deploy` runs `docker login ghcr.io -u x-access-token
--password-stdin`, logs out in a trap on every exit path, and then asserts
that no `auths` entry survives in either Docker config. With the token on
stdin the host holds no standing registry credential between deploys; the
alternative, a token file on the host, is described in "The registry token on
the host" below. Either way no `auths` entry survives a deploy.

`deploy.yml` is retired (TRD-364: no CI runner holds a deploy credential);
`.github/workflows/release-images.yml` builds and pins the images keylessly and
`scripts/release/cut-dist-tag.sh` signs and tags on the operator workstation.
Before a tag is pushed, `scripts/release/release-tag-check.sh` proves it is
annotated, matches
`dist-vX.Y.Z`, and carries a `release.json` naming that same tag with an
explicit boolean `overlap`, an array of `migrations` and a `sha256:` manifest
digest, plus a `docker-compose.pins.yml`, at its tree root. (`gremion-deploy`
itself also requires the state layer `docker-compose.state-pins.yml` at its
step 2; `release-tag-check.sh` checks only the app layer, a dormant residual.)

### What the operator must create before the first dispatch

These belong to the retired `deploy.yml` (items 1 to 3 are now dead and the
operator removes them; item 4 is still how a deploy client reaches the host).
None of them is in this repository, and none of them can be created by the
tooling:

1. **Actions enabled on the repository.** A repository setting
   (`gh api -X PUT repos/<owner>/<repo>/actions/permissions -F enabled=true`);
   the retired workflow no longer needs it, the CI workflows do.
2. **A GitHub environment named exactly `production`** — Settings →
   Environments → New environment → `production` — with a **required
   reviewer** so an unreviewed dispatch waits there and never reaches SSH.
3. **Three environment secrets on that environment** (Settings →
   Environments → `production` → Environment secrets → Add secret). They are
   environment secrets, not repository secrets: a repository secret would be
   readable by every workflow in the repository.

   | Secret | Value |
   |---|---|
   | `DEPLOY_HOST` | the host's FQDN or address, used as `gremion@<value>` |
   | `DEPLOY_SSH_KEY` | the deploy key's **private** half, whole file including the `BEGIN`/`END` lines |
   | `DEPLOY_HOST_KEY` | one `known_hosts` line for that host, taken from the host itself (`ssh-keyscan -t ed25519 <host>` run **on** the host, or read from `/etc/ssh/ssh_host_ed25519_key.pub`), never from the client's cache |

4. **The deploy key's public half installed on the host**, as the forced
   command line of section 5, rendered by `bootstrap.sh` (`authorized_keys_line`).

Prove the channel with the `noop` of section 6 before the first real dispatch.

### Authenticating the release tree: `etc/allowed_signers` (H10)

`gremion-deploy` runs code and config from the release tree it checks out
(render, snapshot, restore-into, the compose files). It therefore authenticates
the tree **before anything in it is read or run**: the `dist-vX.Y.Z` tag must be
an **annotated tag with a valid ssh signature** from a key listed in the host
file `/opt/gremion/etc/allowed_signers` (`git verify-tag`, ssh signing), and the
checked-out commit must be the one that tag names. A fresh clone is staged in
`releases/.incoming-*` and only a tree that passed is moved to `releases/<tag>`;
an existing `releases/<tag>` checkout is verified again on every deploy. The
check fails closed (exit 1, step 2) on: no `allowed_signers` (or an empty one),
an unsigned or lightweight tag, a tag signed by a key that is not listed, and a
tag whose signature is not exactly one ssh signature (an OpenPGP or x509
signature would be checked against the deploy user's gpg keyring or gpgsm trust
store, never against this file). A copy of `allowed_signers` inside the tree is
never consulted. This is the
tree's half of the gate; the image half is `etc/cosign.pub` (TRD-441).

Create the trust anchor once, on a workstation that holds the release-signing
key, and copy only the **public** half to the host by a channel that does not
pass through the release repository:

```bash
# release signer's workstation (a key of its own; not the cosign image key)
ssh-keygen -t ed25519 -C "gremion release signing" -f ~/.ssh/gremion-release-signing
printf 'release-signer namespaces="git" %s\n' \
  "$(cut -d' ' -f1,2 ~/.ssh/gremion-release-signing.pub)" > allowed_signers
# host, as root: install the file through the bootstrap stage (one line per accepted
# signer; remove a line and run it again to revoke). root:root 0644, like etc/cosign.pub:
# the deploy user reads the anchor and must not be able to rewrite it.
bash infra/host/bootstrap.sh --allowed-signers allowed_signers signers
stat -c '%U:%G %a %n' /opt/gremion/etc/allowed_signers      # root:root 644
```

Sign a release as an annotated tag, push it, and check it the way the host will:

```bash
git -c gpg.format=ssh -c user.signingkey=~/.ssh/gremion-release-signing.pub \
  tag -s -m "Release dist-vX.Y.Z" dist-vX.Y.Z
git push origin dist-vX.Y.Z
git -c gpg.format=ssh -c gpg.ssh.allowedSignersFile=allowed_signers verify-tag dist-vX.Y.Z   # Good "git" signature
```

A tag cut before this check existed is unsigned and is refused, also on a
`gremion-rollback` redeploy of it; re-create it signed on the same commit
before deploying it again. A new host gets the anchor from the install runbook
(step 10, `bootstrap.sh signers`); `gremion-deploy` refuses its first deploy
without it.

### The registry token on the host

`gremion-deploy` needs exactly one GitHub credential: a token that lets
`docker login ghcr.io` pull the release images (step 1; step 3 proves it with
`docker manifest inspect` over every pinned reference). Nothing else on the host
needs one:

- The release-pins artefact (`release-pins-<sha>`) is downloaded by
  `scripts/release/cut-dist-tag.sh` on the operator workstation, with the
  operator's own `gh` login, and reaches the host inside the signed tag's tree
  (`docker-compose.pins.yml`, `docker-compose.state-pins.yml`, `release.json`).
  The host therefore needs no `actions:read`, and no scope that reads Actions.
- The release tree is cloned from `GREMION_SOURCE_URL`, anonymously, while that
  repository is public. A private source repository would need a read
  credential for the clone; this procedure does not provide one.

**Open decision: public packages or a pull token.** Whether the GHCR packages
are made public or the host pulls with a token is not decided. This section is
written for the pull token and stays correct either way. If the packages become
public, no credential is needed to pull, but `gremion-deploy` still requires a
token today and always logs in, so making the login optional would be a change
to the program first. Until that is decided, a pull token is required.

**Which token.** Read-only on the release packages, nothing more: the scope
`read:packages`, and no `repo`, `write:packages`, `delete:packages` or
`workflow` scope.

- At the time of writing, GitHub's container registry accepts a personal access
  token (classic) for `docker login` and does not accept a fine-grained token or
  a GitHub App installation token. Check GitHub's current documentation for the
  container registry before creating the credential. If that has changed, prefer
  a fine-grained token or an app installation token with the permission
  `packages: read`, restricted to the release repository.
- A classic token cannot be restricted to one repository, so the limit comes
  from the identity that owns it: a dedicated machine account that has been given
  the Read role on the release packages (each package's settings, "Manage
  access") and holds nothing else. Never the token of a person's own account.
- It has an expiry, at most 90 days. A token without an expiry is not issued.
  Put the rotation date in the operator calendar two weeks before the expiry.

**Where it lives.** One file, `/opt/gremion/etc/registry-token`, holding the
token on a single line and nothing else, owned by the deploy user `gremion`,
mode 0600 (0400 is accepted), inside `etc/` (0700), like every other secret of
this host. `gremion-deploy` runs as `gremion`: a root-owned file would be
unreadable to it, and the program refuses a file its own user does not own.
The token is never put in an `.env` file, in any file of a repository, in a
shell history, in an environment variable or on a command line.

**How it is enabled.** The path, not the token, is named by
`GREMION_REGISTRY_TOKEN_FILE=/opt/gremion/etc/registry-token` in
`/opt/gremion/etc/env/state.env`; `gremion-deploy` reads that file from the
environment too. Set, the file is the **only** source and stdin is not read;
unset or empty, the token is read from stdin as before.

**How `gremion-deploy` treats the file.** It fails closed with exit 2, at the
start of the run, before step 1 (nothing is pulled and nothing is changed), and
the message names the variable, the path and a mode, never the content. It
refuses: a path that is not absolute; a missing file; a symbolic link; anything
that is not a regular file; a file owned by another user; a file that group or
others can read (any mode bit in `077`); an empty file; and a file that is not
exactly one token (one line of 8 to 512 characters from `A-Z a-z 0-9 _ . : -`).
The token reaches `docker login` on its stdin only, and the existing guard
still asserts that no `auths` entry survives the logout.

**How it gets to the host.** Over SSH, on stdin, never as an argument. The value
is typed at a prompt, so it is in no history; `printf` is a shell builtin, so it
is on no command line; the remote command carries no secret, and it creates the
file private (`umask 077`) under a temporary name and moves it into place:

```bash
# operator workstation
read -rs GHCR_TOKEN
printf '%s\n' "$GHCR_TOKEN" | ssh root@<host> \
  'umask 077 && cat > /opt/gremion/etc/registry-token.new && chown gremion:gremion /opt/gremion/etc/registry-token.new && mv /opt/gremion/etc/registry-token.new /opt/gremion/etc/registry-token'
unset GHCR_TOKEN
# host, once: name the file in state.env (the path only; tee -a keeps the owner and the mode)
printf 'GREMION_REGISTRY_TOKEN_FILE=/opt/gremion/etc/registry-token\n' | sudo -u gremion tee -a /opt/gremion/etc/env/state.env >/dev/null
stat -c '%U:%G %a %n' /opt/gremion/etc/registry-token      # gremion:gremion 600
```

A copy with `scp` of a token file that is mode 0600 on the workstation works as
well, provided the file is then chowned to `gremion` and its mode checked with
the `stat` above; the stdin form leaves no copy behind on the workstation.

**Rotation.** Create the new token, install it with the commands above (the
`mv` replaces the file in one step), then prove it from the host with a login
into a throwaway Docker config, so that nothing lands in the deploy user's own
`~/.docker`, and a manifest read of one pinned image of the running release:

```bash
sudo -u gremion bash -c 'export DOCKER_CONFIG="$(mktemp -d)"; trap "rm -rf \"$DOCKER_CONFIG\"" EXIT
  docker login ghcr.io -u x-access-token --password-stdin < /opt/gremion/etc/registry-token >/dev/null &&
  docker manifest inspect ghcr.io/hello-n00del/gremion-ui@sha256:<64 hex of the running release> >/dev/null && echo pull-ok'
```

Revoke the old token at GitHub only after `pull-ok`. A token that leaked, or a
host that may have been read by someone else, is revoked at once and replaced.
An expired or revoked token surfaces as a failed login at step 1 or a failed
manifest read at step 3 of the next deploy, before any colour is stopped.

**Through `gremion-hostd`.** The `deploy` verb of section 5 still requires a
`TOKEN` line and forwards it to `gremion-deploy` on stdin; with
`GREMION_REGISTRY_TOKEN_FILE` set that stdin is not read and the file wins. A
`deploy` that needs no `TOKEN` line when the file is configured is not built
yet, so the deploy channel keeps sending one. The `rollback` verb forwards no
token at all: a class (b) rollback started through the channel (it redeploys the
previous tag) can only pull when the file is configured, and a deploy started by
hand on the host needs no stdin either.

### The Settings "Backup jetzt erstellen" button (F1-FIX-10-K, D-4)

The button in Settings -> Backups is wired to the same allow-list: the app's
settings API opens hostd's unix socket and sends the verb `backup` (no new verb,
no new transport). The socket path comes from `GREMION_HOSTD_SOCKET` (no default in the app; the
host daemon itself listens on `/run/gremion/hostd.sock`); `GREMION_HOSTD_BACKUP_TIMEOUT_MS` bounds one run
(default 6 h).

- The API answers `started` only after hostd accepted the connection and the
  request line was sent. It records the run (`started`, then `finished` or
  `failed`, with times) under the tenant's `backup/runs/` directory.
- A run is `finished` only when hostd answers `EXIT 0` and, when present, the
  final `BACKUP-RESULT {"state":"finished","startedAt":ISO,"finishedAt":ISO,"exitCode":0}`
  line that `gremion-backup` prints before hostd's `EXIT` line says so too. No
  `EXIT` line, a dropped connection or a timeout is `failed`.
- `config.backups.last_backup_at` is stamped from a finished run only.
- The host daemon is optional for the app, and only `GREMION_HOSTD_SOCKET` says
  that an installation uses it. The app looks at no built-in path, so a daemon
  that happens to run on the host changes nothing, and a daemon that stops cannot
  turn an installation that uses it into one that does not. Three states are
  told apart:
  - **not configured**: `GREMION_HOSTD_SOCKET` is unset or blank. The tab says
    that backups are not managed from the app and that the operator runs them
    outside it; it offers neither the backup nor the integrity-check action, and
    the API refuses both with `503` and `code: "not_configured"`. The retention
    field is not shown either: the tab says that the operator sets retention (on
    the host, `BACKUP_RETENTION_DAILY/WEEKLY/MONTHLY`).
  - **unreachable**: `GREMION_HOSTD_SOCKET` is set but the socket is missing
    (the daemon is stopped, or the socket is not mounted into the app
    container). This is an error: the tab shows it and disables both actions,
    and the API refuses both with `503` and `code: "unavailable"`. The message
    names no path. A socket that exists but refuses the connection is only found
    out when a backup is requested; that request then fails with the same code.
  - **available**: the named socket exists.
  The app container must have the socket mounted, and `GREMION_HOSTD_SOCKET` set
  to where it is mounted (for example `/run/gremion/hostd.sock`), for the button
  to work. An installation that mounted the socket at that path without setting
  the variable now reads as not configured: set the variable.
- A `started` record left by a dead app process is shown as failed (interrupted);
  the host's own `runtime/last-backup.json` remains the record of what really ran.

Trigger contract shared with F1-FIX-09: R29-F1-WAVE2/addendum.md ("D-4 trigger contract").

## 6. The noop dry-run

Before the first real deploy, prove the whole channel with the one command
that changes nothing. From a machine holding the deploy key:

```
printf 'noop\n' | ssh -T \
    -o StrictHostKeyChecking=yes \
    -o BatchMode=yes \
    gremion@<host>
```

Expected output — the agent's own reply, then the trailer:

```
noop ok
EXIT 0
```

Then read the post-condition from the host rather than from the exit code —
the agent must have logged the call:

```
ssh gremion@<host> 'tail -n 1 /opt/gremion/logs/hostd.log'
```

And prove the allow-list by asking for something that is not on it. This must
answer `EXIT 2` and must not run anything:

```
printf 'shutdown now\n' | ssh -T -o BatchMode=yes gremion@<host>
```

## 7. Running the tests

```
make test-unit       # every test/host/*.bats file, no Docker, no host
make lint-sh         # shellcheck over infra/host/**
```

The unit tests never touch a real `docker`, `nft` or `ssh`: they put recording
shims first on `PATH` through `test/host/test_helper/host.bash` and assert on
what the program tried to do. The steps that need Docker or a host are
separate scripts under `test/host/integration/`, and they assert from the
running system — `docker inspect`, `docker exec … env`, `nft list ruleset`,
`openssl s_client`, the served asset — never from an exit code.

## 8. What is deliberately not here

Addresses, hostnames, PTR records, registrar procedure, the cloud-firewall
toggles and the operator's account details. They belong to one deployment, not
to the distribution, and they live in that operator's private runbook and in
the host's own `etc/env/*.env`. `test/host/no-host-literals.bats` fails the
build if any of them appears in this repository.

## 9. Two stacks on one Docker daemon

Several stacks (a proof stack, a second kernel unit, a consumer env) may share
one Docker daemon **only because the edge Traefik is constrained to its own
stack**. Its docker provider reads the whole daemon through the socket proxy;
`docker/traefik/traefik.yml` therefore carries

    constraints: "Label(`org.gremion.stack`,`@STACK@`)"

(`@STACK@` is rendered from the traefik container's `STACK` at start-up, with
the same empty/metacharacter refusal as the other markers) and **every
container that carries a `traefik.*` label also carries
`org.gremion.stack=${STACK}`**: the state tier's keycloak, legal, fallback and
traefik containers, the app colours, the standalone control panel
(`PANEL_STACK` = the `STACK` of the edge Traefik that routes it) and every
fixture overlay that adds a router. Router and middleware names are unchanged
and stay stack-local.

Without the constraint, two stacks load each other's routers and middlewares;
identical names (`hsts`, `kc-admin-allowlist`, `gremion-ui*`, `edge-*`) collide,
Traefik drops the conflicting definitions and disables every router that uses
them, and the **other stack answers 404** (incident 2026-10-29: a proof stack
run beside a live stack took the live stack's routes down). The constraint is also the
reason the routed containers of a different stack are invisible rather than
merely unused. `org.gremion.stack` prevents accidental collisions between
cooperating stacks; it is self-asserted, not a security boundary, so an untrusted
workload needs a separate Docker daemon or host.

Rules for a host that runs more than one stack:

- Two stacks never share a `STACK` value; the value is the isolation key.
- A Traefik that predates this constraint (an unmirrored consumer tree) must not
  run beside another stack until it has it.
- Watch the live stack while anything else runs beside it (a health request in
  the same monitor loop), not only the experiment.

`make lint-traefik-stack-scope` (`scripts/check-traefik-stack-scope.mjs`) fails
the build when a service with a `traefik.*` label lacks the label, or when
`traefik.yml` lacks the constraint.
