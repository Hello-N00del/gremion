# Upgrade: one release onto a running installation

- Version: 9.5.2
- Status: provisional (see Known gaps)
- Wall-clock budget: one working day, from step 1 to the asserted post-condition (PRD-PLAT-005)
- Implements: TRD-200 (upgrade), TRD-206 (the pre-migration dump, R18-4), TRD-189 (blue/green as the deploy path)

An upgrade is one run of `gremion-deploy <tag>`: twelve steps, each logged as
`<timestamp> STEP <n> <name> ok|fail` to `runtime/deploy.log`, the new colour
started, verified and switched to while the old colour is kept for rollback. The
procedure around it adds what the program does not do: the check before, the
short-lived pre-migration dump of TRD-206 (R18-4) of a database the program does
not dump itself and its deletion after a succeeded switch, and the read of the
result. The program's step 5 (`gremion-migration-dump preflight`, TASK-075)
dumps the kernel and control databases when the release migrates them, and
deletes that dump, logged, at its step 12b (`switched`), after step 11 passed
and step 12 recorded the release. The program's own reference is
[host-tooling.md](../host-tooling.md), section 4.

This procedure is provisional: where the program and a requirement disagree it
follows the program, and each divergence is a Known gap below.

Every bash step assumes this preamble:

```bash
export TAG=dist-vX.Y.Z                       # the release being deployed (cut by scripts/release/cut-dist-tag.sh)
export REL="/opt/gremion/releases/${TAG}"
export GREMION_SOURCE_URL="<the release source repository>"
export PATH="/opt/gremion/bin:$PATH"
. /opt/gremion/lib/common.sh && load_env /opt/gremion/etc/env/state.env
host="$(grep -vE '^[[:space:]]*(#|$)' /opt/gremion/etc/tenant-hosts.txt | head -n 1)"
```

## Preconditions

- The installation passed [install.md](install.md), and its last verification is
  green: `runtime/last-verify.json` has `ok: true`.
- `runtime/last-backup.json` exists with `ok: true` (the install baseline or the
  one verification run of [backup.md](backup.md)); `gremion-deploy` sizes its
  free-space check from it and refuses without it.
- The new tag's tree carries `release.json` (the tag, a boolean `overlap`, the
  `migrations` array, a manifest digest), `docker-compose.pins.yml` and
  `docker-compose.state-pins.yml` with every image pinned by digest, and `docs/ops/release-1-waivers.md`. A missing contract
  stops the deploy at STEP 2, before any colour is touched.
- Every migration in the release is expand/contract (TRD-361): the colour still
  serving can run against the migrated schema.
- Every migration claimed its number from its database chain's register,
  `scripts/migrations/ranges.json` (TRD-344), and was frozen with its sha256 in
  `scripts/migrations/applied.lock.json`. `scripts/migrations/register.mjs check`
  refuses a renumbered, edited or deleted locked migration; it runs in `make lint`
  and in verify's carve-lint, not on the host, which has no node. Step 1 therefore
  reads the running and the new release's lock with `jq`, and the post-condition
  reads them again. At boot the kernel data plane checks every migration file
  against its manifest before any runs (TRD-353, the file half); the applied-row
  half, `verifyApplied` in `scripts/migrations/verify-applied.mjs`, is not yet
  called by any service (see Known gaps).
- The running installation's kernel database was created at or after the
  migration renumber of the register (TASK-029): nothing in the kernel data plane
  refuses a ledger that still records the old three-digit names (see Known gaps).
- The administrator holds a registry read token, typed at a prompt and never
  written to disk, or installed once as the host's token file
  (`/opt/gremion/etc/registry-token`, named by `GREMION_REGISTRY_TOKEN_FILE` in
  `state.env`; [host-tooling.md](../host-tooling.md), "The registry token on the
  host"). A token near its expiry is replaced before the upgrade, not during it.
- The deploy user is in a group with gid 70, the gid the PgBouncer container
  reads its userlist as: `id -G gremion | tr ' ' '\n' | grep -x 70` prints `70`.
  The deploy's step 4 re-renders the userlist 0640 group 70 as the deploy user,
  and under `gremion-hostd` (`NoNewPrivileges`) only a group the user already
  belongs to can be set. A host installed before this requirement runs
  `bootstrap.sh user` once as root (it adds the user to the group) and then
  `systemctl restart gremion-hostd`, because a running agent keeps the groups it
  started with; without both, the deploy fails at its step 4 with `cannot hand`
  naming the group and leaves the previous userlist in place.
- No other deploy, rollback or switch is running on the host; the agent's log,
  `logs/hostd.log`, names the last call it served.

## Steps

1. **Read the running state and the new release.** `gremion-deploy` reuses a
   checkout at the same tag, so cloning it here costs nothing later. The deploy
   user clones it: `gremion-deploy` runs as `gremion` and runs git in this
   checkout, which git refuses ("dubious ownership") when root owns it. Then
   compare the two releases' migration locks: every migration the running
   release locked must be locked in the new release under the same chain, name
   and sha256, so no applied migration was renumbered, edited or deleted
   (TRD-344). A non-empty list stops the upgrade here. The kernel database's
   ledger must record the four-digit names of the register (the first kernel
   migration is `0001_governance_schema.sql`); a count of 0 means the database
   predates the renumber and stops the upgrade (see Known gaps).

```bash
cat /opt/gremion/runtime/current-tag /opt/gremion/runtime/active-colour
sudo -u gremion git clone --depth 1 --branch "$TAG" "$GREMION_SOURCE_URL" "$REL"
sudo -u gremion git -C "$REL" -c gpg.format=ssh -c gpg.ssh.allowedSignersFile=/opt/gremion/etc/allowed_signers \
  verify-tag "refs/tags/$TAG"                                     # Good "git" signature; read nothing from the tree before it
stat -c '%U %n' "$REL"                                            # gremion
jq '{tag, overlap, migrations}' "$REL/release.json"
jq -s 'map([.chains | to_entries[] | .key + " " + (.value.files | to_entries[] | .key + " " + .value)]) | .[0] - .[1]' \
  /opt/gremion/current/scripts/migrations/applied.lock.json "$REL/scripts/migrations/applied.lock.json"   # []
kdb="<the kernel database>"
cd /opt/gremion/current
docker compose --env-file /opt/gremion/etc/env/state.env exec -T postgres \
  psql -U postgres -d "$kdb" -tAc "SELECT count(*) FROM schema_migrations WHERE filename = '0001_governance_schema.sql'"   # 1
```

2. **Refresh the host programs, then validate the env files against the new tree
   (E1).** The programs under `/opt/gremion/bin` are copies, and nothing in a
   deploy replaces them: `gremion-deploy` runs the installed sibling programs
   only. A program that this release changed (the `--init-legal-env` flag of
   `gremion-render` below, the legal env staging in `gremion-deploy`'s step 2)
   does not exist on the host until it is copied in, so copy them first, with the
   same command as install.md step 5.

```bash
install -m 0755 -o gremion -g gremion "$REL"/infra/host/bin/* /opt/gremion/bin/
install -m 0644 -o gremion -g gremion "$REL/infra/host/lib/common.sh" /opt/gremion/lib/common.sh
```

   Once per host, then: a `state.env` rendered before the pins layer was split per project (TASK-048b)
   still layers the app pins `docker-compose.pins.yml` onto the state project.
   `gremion-deploy` refuses it at STEP 2 (exit 2, nothing pulled). Edit only the
   `COMPOSE_FILE` line; do not re-render the env files: `gremion-init-secrets
   --force` regenerates every secret they hold. An `app-<colour>.env` never names
   `docker-compose.state-pins.yml`; if one does, remove that entry the same way.
   The file holds secrets: run the edit as `gremion`, its owner (GNU `sed -i`
   writes a new file that keeps the mode but takes the owner of whoever runs it),
   and check owner and mode afterwards.

```bash
f=/opt/gremion/etc/env/state.env
stat -c '%U %a %n' "$f"            # gremion 600
grep -n '^COMPOSE_FILE=' "$f"      # ...:docker-compose.pins.yml means rendered before the split
sudo -u gremion sed -i '/^COMPOSE_FILE=/s/docker-compose\.pins\.yml/docker-compose.state-pins.yml/' "$f"
stat -c '%U %a %n' "$f"            # still gremion 600
grep -n '^COMPOSE_FILE=' "$f"      # docker-compose.yml:docker-compose.prod.yml:docker-compose.state-pins.yml
grep -n 'state-pins' /opt/gremion/etc/env/app-blue.env /opt/gremion/etc/env/app-green.env   # nothing
```

   Once per host (the board leaf): `docker-compose.app.yml` now starts a `board-service`
   leaf behind the `board` profile and marks two values of it required, for both colours:
   `INTERNAL_BOARD_SECRET` and `BOARD_APP_PASSWORD`. An `app-<colour>.env` rendered before
   this change lacks both, and `gremion-validate-env` below fails closed naming them. Do not
   re-render with `gremion-init-secrets --force` (it rotates every secret). Add the two keys
   by hand, as `gremion`: the secret is a fresh hex value, the password is the content of the
   module password file the board role `m_board_app` is set from, so the leaf and the role
   have one source. If that file does not exist yet, run `gremion-tenant init` first; it
   writes it and keeps one that is there. Run `gremion-validate-env` again afterwards: it
   compares the key with the file and says which side to change.

```bash
pwf=/opt/gremion/etc/secrets/tenant-create/module_app_password_board
test -s "$pwf" && stat -c '%U %a %n' "$pwf"                        # gremion 600
sec="$(openssl rand -hex 32)"
for c in blue green; do
  f="/opt/gremion/etc/env/app-${c}.env"
  grep -q '^INTERNAL_BOARD_SECRET=' "$f" || printf 'INTERNAL_BOARD_SECRET=%s
' "$sec" | sudo -u gremion tee -a "$f" >/dev/null
  grep -q '^BOARD_APP_PASSWORD=' "$f" || printf 'BOARD_APP_PASSWORD=%s
' "$(tr -d '[:space:]' < "$pwf")" | sudo -u gremion tee -a "$f" >/dev/null
  stat -c '%U %a %n' "$f"                                           # still gremion 600
done
```

   Once per host (the calendar leaf now opens the lifecycle database): `calendar-service` opens each
   customer's calendar as the module app role `m_calendar_app` (`t_<tenant>__calendar`) and no longer
   creates a `calendar_<slug>` database of its own, and `docker-compose.app.yml` marks one more value
   required, for both colours: `CALENDAR_APP_PASSWORD`. Add it the same way as the board password: the
   content of the module password file the role is set from.
   Move the data of every customer with the operator script and follow its order (stop
   `calendar-service`, run the script, start the new release; a release that starts first answers
   `503 move_pending` for each customer not yet moved, it never serves or writes an empty database):
   `docs/ops/pilot-services.md`, section "Calendar: move to the lifecycle database". The move runs before
   the deploy, when `/opt/gremion/current` is still the previous release without the script, so the
   program is run as `gremion-calendar-move --release "$REL"` (the release clone of step 1), never bare.

```bash
pwf=/opt/gremion/etc/secrets/tenant-create/module_app_password_calendar
test -s "$pwf" && stat -c '%U %a %n' "$pwf"                        # gremion 600
for c in blue green; do
  f="/opt/gremion/etc/env/app-${c}.env"
  grep -q '^CALENDAR_APP_PASSWORD=' "$f" || printf 'CALENDAR_APP_PASSWORD=%s
' "$(tr -d '[:space:]' < "$pwf")" | sudo -u gremion tee -a "$f" >/dev/null
  stat -c '%U %a %n' "$f"                                           # still gremion 600
done
```

   Once per host (the handover module's database server): the module declares its own server,
   `handover-postgres`, and `state.env` is not re-rendered on an installed host, so an older one lacks
   its two keys `HANDOVER_PG_USER` and `HANDOVER_PG_PASSWORD`. `gremion-validate-env` below fails closed
   on both, plain `gremion-tenant init` stops on the empty password, and a customer create exits 2 on
   the admin login file `etc/secrets/tenant-create/module_pg_admin_handover` even where the module is
   never enabled. Do not re-render with `gremion-init-secrets --force` (it rotates every secret). Append
   the two keys as `gremion`, once, then run `gremion-tenant init`: it derives that admin login file from
   `state.env` and keeps every credential file it already wrote. The server itself starts with the
   `handover` profile and is created after the deploy, in step 11, not here. The password is generated inside the
   command and never printed.

```bash
f=/opt/gremion/etc/env/state.env
grep -q '^HANDOVER_PG_PASSWORD=.' "$f" || sudo -u gremion sh -c 'umask 077; printf "\nHANDOVER_PG_USER=handover\nHANDOVER_PG_PASSWORD=%s\n" "$(openssl rand -hex 16)" >> /opt/gremion/etc/env/state.env'
grep -c '^HANDOVER_PG_PASSWORD=.' "$f"        # 1
stat -c '%U %a %n' "$f"                       # still gremion 600
gremion-tenant init                           # renders etc/secrets/tenant-create/module_pg_admin_handover
```

   Once per host (the handover leaf): `docker-compose.app.yml` now starts a `handover-service` leaf behind
   the `handover` profile, tells gremion-ui to call it (`HANDOVER_SERVICE_URL`, always set) and marks two values
   required, for both colours: `INTERNAL_HANDOVER_SECRET` and `HANDOVER_APP_PASSWORD`. An `app-<colour>.env`
   rendered before this change lacks both, and the compose render refuses them by variable name whether or not
   the profile is on: the continuous deployment stops at its render stage (`compose config of the <colour>
   colour failed`, exit 2) and `gremion-deploy` at its image-set resolution (exit 1), both before any container
   is started, so the serving colour is untouched; `gremion-validate-env` below fails closed naming the keys.
   The profile is not optional: a gremion-ui that is told to call `handover-service-<colour>` while the leaf
   does not run fails the colour's `gremion-verify` (`handover-service-<colour> does not resolve`, named by
   `HANDOVER_SERVICE_URL`), so every host adds `handover` to `COMPOSE_PROFILES` of both colour files before the
   deploy, exactly as the board leaf is on every host. `state.env` is the exception and is left alone here: the
   continuous deployment refuses a release while the state project is unhealthy (`state_unhealthy`, exit 3), and a
   service of the profile set with no container counts as unhealthy, so a `state.env` that names `handover` before
   the `handover-postgres` container exists stops every release, and step 11, which would create it, is never
   reached. The profile goes into `state.env` in step 11, after the container exists. The order in which a release
   does not break is: the `state.env` keys and
   `gremion-tenant init` of the block above (it writes the password file
   `etc/secrets/tenant-create/module_app_password_handover` the role `m_handover_app` is set from, and keeps one
   that is there), then this block, then `gremion-validate-env`, then the deploy, then step 11. Do not
   re-render with `gremion-init-secrets --force` (it rotates every secret). The block, run as `gremion`, adds to
   each colour file the secret (a fresh hex value, one for both colours), the password (the content of that
   module password file, so the leaf and the role have one source; validation compares them and names the side
   to change) and the leaf URL the template declares, and adds `handover` to `COMPOSE_PROFILES` of both colour
   files. Between this block and step 11 the leaf runs without its database server: the leaf opens a customer's
   database only when it is asked for one and no customer has the module enabled yet, so nothing asks for it, and
   the state project stays healthy because its profile set does not name the service yet. Both parts are safe to run twice, and the password part refuses to run without the file. The
   values are generated or read inside the command and never printed.

```bash
pwf=/opt/gremion/etc/secrets/tenant-create/module_app_password_handover
if test -s "$pwf"; then
  stat -c '%U %a %n' "$pwf"                                          # gremion 600
  sec="$(openssl rand -hex 32)"
  for c in blue green; do
    f="/opt/gremion/etc/env/app-${c}.env"
    grep -q '^INTERNAL_HANDOVER_SECRET=.' "$f" || { sudo -u gremion sed -i '/^INTERNAL_HANDOVER_SECRET=$/d' "$f"; printf '\nINTERNAL_HANDOVER_SECRET=%s\n' "$sec" | sudo -u gremion tee -a "$f" >/dev/null; }
    grep -q '^HANDOVER_APP_PASSWORD=.' "$f" || { sudo -u gremion sed -i '/^HANDOVER_APP_PASSWORD=$/d' "$f"; printf 'HANDOVER_APP_PASSWORD=%s\n' "$(tr -d '[:space:]' < "$pwf")" | sudo -u gremion tee -a "$f" >/dev/null; }
    grep -q '^HANDOVER_SERVICE_URL=.' "$f" || { sudo -u gremion sed -i '/^HANDOVER_SERVICE_URL=$/d' "$f"; printf 'HANDOVER_SERVICE_URL=http://handover-service-%s:8080\n' "$c" | sudo -u gremion tee -a "$f" >/dev/null; }
    grep -c '^\(INTERNAL_HANDOVER_SECRET\|HANDOVER_APP_PASSWORD\|HANDOVER_SERVICE_URL\)=.' "$f"   # 3
  done
  unset sec
else
  echo "no $pwf yet: run the block above (gremion-tenant init) first"
fi
for p in app-blue app-green; do
  f="/opt/gremion/etc/env/${p}.env"
  grep -qE '^COMPOSE_PROFILES=(.*,)?handover(,|$)' "$f" || sudo -u gremion sed -i '/^COMPOSE_PROFILES=/s/$/,handover/' "$f"
  grep '^COMPOSE_PROFILES=' "$f"                                     # ends with ,handover
  stat -c '%U %a %n' "$f"                                            # still gremion 600
done
```

   Once per host (gremion-ui's enablement reader, TASK-044-b): the module enablement is read per request
   as the database role `gremion_ui_enablement`, which `gremion-tenant init` makes with column grants on five
   columns of `gremion_platform` and nothing else (step 10, after the deploy). `state.env` and the two colour
   files are not re-rendered on an installed host, so older ones lack its two keys `UI_ENABLEMENT_DB_USER` and
   `UI_ENABLEMENT_DB_PASSWORD`. Until they are there, `gremion-validate-env` below fails closed on both in all
   three files and `gremion-tenant init` exits 2 naming the key. Nothing else stops: the compose treats the keys
   as optional, so every container still starts. While the keys are empty the colour's
   `PLATFORM_ENABLEMENT_DATABASE_URL` is empty, and an empty URL means level 1 is **not enforced**: the council's
   own module switch alone decides, as before. Filling the keys fills the URL from the next colour start on, and a
   gremion-ui that reads level 1 turns enforcement on exactly then, so the order of the whole change is: this
   release, step 10, and only then the release of that gremion-ui (step 10 says why and what it costs). Do not
   re-render with `gremion-init-secrets --force` (it rotates every secret). The block below
   appends the two keys as `gremion`, once per file, with ONE generated value in `state.env`, `app-blue.env` and
   `app-green.env` (a value one of them already holds is reused; an empty `KEY=` line is replaced, never doubled,
   because `load_env` refuses a duplicate key). It is safe to run twice. The password is generated inside the
   command and never printed. It runs NO `gremion-tenant init`: that launcher runs the image of the colour that is
   live now, which is the old one and cannot make the role. Step 10 does, once the deploy has switched.

```bash
d=/opt/gremion/etc/env
pw="$(sudo -u gremion cat "$d/state.env" "$d/app-blue.env" "$d/app-green.env" | sed -n 's/^UI_ENABLEMENT_DB_PASSWORD=//p' | grep -m1 .)" || pw="$(openssl rand -hex 16)"
for p in state app-blue app-green; do
  f="$d/${p}.env"
  grep -q '^UI_ENABLEMENT_DB_USER=.' "$f" || { sudo -u gremion sed -i '/^UI_ENABLEMENT_DB_USER=$/d' "$f"; printf '
UI_ENABLEMENT_DB_USER=gremion_ui_enablement
' | sudo -u gremion tee -a "$f" >/dev/null; }
  grep -q '^UI_ENABLEMENT_DB_PASSWORD=.' "$f" || { sudo -u gremion sed -i '/^UI_ENABLEMENT_DB_PASSWORD=$/d' "$f"; printf '
UI_ENABLEMENT_DB_PASSWORD=%s
' "$pw" | sudo -u gremion tee -a "$f" >/dev/null; }
  grep -c '^UI_ENABLEMENT_DB_' "$f"             # 2
  stat -c '%U %a %n' "$f"                       # still gremion 600
done
unset pw
```

   Then validate:

```bash
for p in state app-blue app-green; do
  gremion-validate-env --env-file "/opt/gremion/etc/env/${p}.env" --release "$REL"
done
```

   Once per host (kernel #84): the state project's `legal` service reads
   `legal/legal.env` from the release tree, and `gremion-deploy` now writes it
   there from `/opt/gremion/etc/legal.env` in its step 2. A host installed
   before this change has no such file, and the deploy stops at step 2 (exit 2,
   nothing pulled or stopped) until it exists and holds no placeholder. Create
   it from the release's example and fill it with the values the running
   release's own `legal/legal.env` holds; `--init-legal-env` keeps a file that
   is already there.

```bash
sudo -u gremion /opt/gremion/bin/gremion-render --release "$REL" --init-legal-env   # LEGAL-ENV: file=... unfilled=5
sudo -u gremion "${EDITOR:-vi}" /opt/gremion/etc/legal.env
grep -c '=CHANGE_ME_OPERATOR_' /opt/gremion/etc/legal.env                          # 0
sudo -u gremion /opt/gremion/bin/gremion-render --release "$REL" --legal-env-only   # RENDER: outputs=1 ... legal-env-only=yes
```

3. **Take the pre-migration dump (TRD-206, R18-4).** Only when `migrations` is
   not empty: one dump of each database the migration alters, kept until the
   switch has succeeded and not a day longer. The kernel and control databases
   are not dumped here: `gremion-deploy` step 5 runs `gremion-migration-dump`
   preflight, which dumps them itself (from `scripts/migrations/runner/` of the
   new tree) and refuses while another release's dump is still live. This
   step takes, by hand, the dump of every other database the release migrates
   (a module database `<id>-postgres` holds, or `gremion_platform` on `postgres`);
   a new migration of such a chain names this step in its
   `-- gremion:manual-dump` line (see Known gaps). The dump
   is personal data, so its file is created private (`umask 077`) and is only
   ever written under a `.part` name: it takes its final name when `pg_dump` has
   finished, so a failed dump leaves no file that looks restorable. Every
   attempt writes its own file, named by the UTC second it started. A
   `pre-migration-${TAG}-${db}-*.dump` from an earlier attempt is the state the
   old colour was serving when that attempt began: keep it. No step here removes
   or overwrites one (`noclobber` refuses a `.part` of the same second), and step
   5 deletes them only after a switch has succeeded.

```bash
db="<the database the migration alters>"
svc="postgres"          # the state project's server holding it: <id>-postgres (module) or postgres (gremion_platform)
dumpdir=/opt/gremion/backups
dump="${dumpdir}/pre-migration-${TAG}-${db}-$(date -u +%Y%m%dT%H%M%SZ).dump"
cd /opt/gremion/current
( umask 077; set -o noclobber; docker compose --env-file /opt/gremion/etc/env/state.env exec -T "$svc" \
  pg_dump -U postgres -Fc "$db" > "${dump}.part" ) && mv -- "${dump}.part" "$dump" && sha256sum "$dump"
stat -c '%a %U' "$dump" && logger -t premigration-dump "taken ${dump} before ${TAG}"   # 600 root; logged only for a dump that exists
```

4. **Deploy.** The token goes to the program on standard input; the program logs
   out of the registry on every exit path and asserts that no credential
   survives. Where the host's token file is installed, the program reads the
   token from it instead and stdin is not read; a token file that is missing,
   not owned by `gremion`, readable by group or others, empty or not one token
   stops the run at once with exit 2, before step 1 of the deploy, with nothing
   pulled and no colour touched.

```bash
read -rs GHCR_TOKEN
printf 'TOKEN %s\n' "$GHCR_TOKEN" | sudo -u gremion /opt/gremion/bin/gremion-deploy "$TAG"
unset GHCR_TOKEN
```

   With the token file installed instead:

```bash
stat -c '%U:%G %a %n' /opt/gremion/etc/registry-token                                                    # gremion:gremion 600
grep -c '^GREMION_REGISTRY_TOKEN_FILE=/opt/gremion/etc/registry-token$' /opt/gremion/etc/env/state.env   # 1
sudo -u gremion /opt/gremion/bin/gremion-deploy "$TAG" </dev/null
```

5. **Delete the dumps once the switch has succeeded, and log each.** The switch
   succeeded when `runtime/current-tag` names the new tag and this run logged
   `STEP 12 record ok` (step 12 records the release right after step 11
   verified the public edge; 12b deletes the program's own dump, 12c is the
   soak). It deletes every `pre-migration-${TAG}-*.dump`
   and `.dump.part` of this tag: the dump of this attempt and those of earlier
   attempts, whose state the switch has now made obsolete. If the switch did
   not succeed, keep them all and follow the failure path below. The dump
   `gremion-deploy` took at its step 5 is not touched here: the program deleted
   it at its step 12b, one `deleted` line each. A failure there ends the deploy
   with exit 1, a `DUMP-NOT-DELETED` line and `STEP 12b dump-delete fail`; the
   new release is already recorded and serving, the soak (12c) did not run, so
   the old colour is still up: `gremion-migration-dump` status names what is
   left, rerun `gremion-migration-dump switched --release "$TAG"`, then stop the
   old colour once rollback to it is no longer wanted (`docker compose
   --env-file /opt/gremion/etc/env/app-<old>.env down` from
   `/opt/gremion/current`, then remove `runtime/colour-<old>-tag`, which is
   what the soak does), or let the next deploy's step 8 do it.

```bash
tail -n 3 /opt/gremion/runtime/deploy.log
if grep -Fxq "$TAG" /opt/gremion/runtime/current-tag; then
  for f in "${dumpdir}"/pre-migration-"${TAG}"-*; do [ -e "$f" ] || continue; rm -f -- "$f"; logger -t premigration-dump "deleted ${f} after the switch to ${TAG} succeeded"; done
fi
```

6. **Adopt each realm the provisioner did not create (existing installs, once
   per realm; kernel #48).** The provisioner service account
   (`tenant-provisioner`) holds only master `create-realm`, and Keycloak gives
   it admin on the realms it created. A realm created before the account
   existed, or by another admin, answers it 403, so reconcile can neither
   verify nor repair it (the step-up gate, the password policy, PKCE, the
   bearer `sub` mapper, the audit REVOKE). A reconcile request (the control
   panel, or the break-glass `gremion-tenant request reconcile`) then fails
   with `was most likely not created by the provisioner service account` and
   names the realm. For each realm it names, grant the account the roles
   Keycloak gives a realm's creator, exactly: the 17 roles of
   `AdminRoles.ALL_REALM_ROLES` on the master client `<realm>-realm`, never
   `impersonation`, `view-system` or master `admin`
   (`REALM_CREATOR_ROLES` in
   `gremion-ui/src/lib/server/tenant/provisioner/kc-admin-api.ts`). The step
   uses the Keycloak admin credential (from `state.env`, through name-only
   `-e`, never an argv), touches only master, leaves the provisioner's secret
   file alone, and refuses `master`. A rerun grants nothing and says so.
   Skip this step when reconcile passes for every customer.

```bash
realm="<the realm reconcile named>"
colour="$(cat /opt/gremion/runtime/active-colour)"
cd /opt/gremion/current
KEYCLOAK_ADMIN="$KEYCLOAK_ADMIN" KEYCLOAK_ADMIN_PASSWORD="$KEYCLOAK_ADMIN_PASSWORD" \
  docker compose --env-file "/opt/gremion/etc/env/app-${colour}.env" run --rm -T \
  -e KEYCLOAK_ADMIN -e KEYCLOAK_ADMIN_PASSWORD tenant-create bootstrap-provisioner --adopt-realm "$realm"
# [tenant-create] bootstrap-provisioner --adopt-realm <realm>: ... GRANTED [create-client, ...] (a rerun: nothing to grant)
```

   Then reconcile the realm's customer again (the control panel's reconcile
   request): its checks run, without the 403, and apply repairs the drift they
   report.

7. **Recreate PgBouncer from the new release (installations first brought up
   before kernel #83, once).** PgBouncer belongs to the state project, and the
   deploy only pulls that project's images (its step 3): nothing in the twelve
   steps recreates a state container. A running PgBouncer therefore keeps the
   `userlist.txt` it was started with. On an installation that predates #83 that
   is the file of the release tree it was created from, mode 0600 owned by the
   deploy user, which the container's uid 70 cannot open; the new file the
   deploy's step 4 rendered (0640, group 70) is in the NEW tree and is never
   seen by the running container, and a restart of the container re-mounts the
   same file. Every login routed through PgBouncer then fails with `password
   authentication failed for user "pgbouncer_auth"`, and the first customer
   create stops in its first phase. Recreate the container from the new tree,
   after the deploy has recorded the release (`current` names it). Only
   `pgbouncer` is recreated (`--no-deps`; no other state container is touched);
   the app's database connections through it reset and reconnect, a matter of
   seconds. The step is idempotent: run it when in doubt, skip it only on an
   installation whose first `up` of the state project already ran with a
   release that renders the userlist 0640 group 70 (an install by install.md
   5.0.0 or later). The post-condition's PgBouncer lines observe the result.

```bash
cd /opt/gremion/current
stat -c '%a %g %n' docker/pgbouncer/userlist.txt                       # 640 70: the file the deploy rendered
docker compose --env-file /opt/gremion/etc/env/state.env up -d --force-recreate --no-deps pgbouncer
docker compose --env-file /opt/gremion/etc/env/state.env ps pgbouncer  # running, then healthy within about a minute
```

8. **Reconcile every customer (every upgrade; kernel #88, #89).** A release can
   extend what creating a customer provisions, and the deploy migrates databases
   but does not re-run customer creation, so a customer created by an earlier
   release lacks the extension until reconcile re-applies it. Three such pieces
   exist today: the purger role's access to the customer's kernel database
   (`CONNECT`, `USAGE` on schema `public`, `SELECT` and `DELETE` on the purge
   tables; without `CONNECT` the scheduled purge fails for that customer with
   `permission denied for database`, and with `CONNECT` alone it is refused on
   every table) and the customer's NATS seed for the kernel API
   (`kernel-api/tenant_<slug>.nk`; without it the kernel API's event relay fails
   every pass for that customer, forever, while its health check stays green) and
   the app role's explicit grants on the kernel model (`idt`: `SELECT` on the
   roster tables, `INSERT` and `UPDATE` on the system writer's, never `DELETE`; a
   customer whose kernel database predates them shows the check
   `kernel-app-reader` RED until an apply). `reconcile --apply` re-ensures all
   three, idempotently, from the registry's current state (the customer's real
   module set, never a list typed by hand), and the report names them as the
   checks `purger-connect`, `kernel-api-nats-seed` and `kernel-app-reader`.
   The same apply sets a realm's e-mail theme to `gremion` (check `email-theme`,
   one partial realm update that sends nothing else): a realm made before the
   template selected it keeps Keycloak's stock formal e-mails until then, and a
   plain `reconcile` without `--apply` shows that check RED.
   Run it for every customer after the switch (the control panel's reconcile
   request does the same), and again whenever a later release names a new check.
   A customer that is suspended is ensured without its modules (reconcile does
   not resume it); a repair that does not take leaves its check RED and the
   command exits non-zero.

```bash
slug="<the customer's slug>"
gremion-tenant reconcile "$slug" --apply --reason "upgrade to ${TAG}: re-ensure what customer creation added since"
# [tenant-create] reconcile realm "<realm>" ... ok  purger-connect ... ok  kernel-api-nats-seed ... applied repairs: purger-connect, kernel-api-nats-seed (a rerun: no repairs)
```

8a. **Bring the ops realm up to the release's template (installations whose ops
   realm `platform` was made by an earlier template, once).** `gremion-tenant
   init` (step 9, and any later run) compares the realm's stored fingerprint
   with the release's `docker/keycloak/realm-export.ops.json` and the panel
   origin, and refuses a realm that differs ("realm platform differs from
   realm-export.ops.json for panel origin <origin>", then the cause: the origin, the
   template, both, or a client it could not read), opted in or not. This release changed the template
   in four places, so a realm made before it is refused until it is brought up by
   hand and re-stamped: no self-service password reset (`resetPasswordAllowed`
   false), the required actions the realm has no use for switched off
   (`webauthn-register`, `webauthn-register-passwordless`,
   `CONFIGURE_RECOVERY_AUTHN_CODES`; the other three the template turns off,
   `TERMS_AND_CONDITIONS`, `delete_account` and `UPDATE_EMAIL`, are already off in
   a realm Keycloak made from the old one), the `control-panel` client's
   `minimum.acr.value` and `default.acr.values` set to `loa2`, and that client's
   description, which the template words differently now. There is no
   program for it: a clean install needs none of this, and the steps below are
   exactly those changes, run against a scratch Keycloak that had imported
   the previous template (the settings read back as the new template has them).

   **Precondition, run it first and act on its answer.** The re-stamp at the end
   declares the realm equal to the new template, so it is only true for a realm that
   the release **before** this change created, unchanged since. A realm that differs
   for any other reason (made for another origin, edited by hand, made by some
   other template) would be declared equal too, and `init` would then skip it
   instead of refusing it. The realm carries the fingerprint it was made with, and
   `init` computes it from the template text, a newline and the panel origin, so the
   check is: the stored fingerprint must equal the fingerprint of the **previous**
   release's template for **this** install's origin. The previous template is the
   `docker/keycloak/realm-export.ops.json` of the last release before this change; the
   release tree on the host carries no git history, so it is read from a clone of the
   repository (any workstation) with `git show`:

```bash
# on a workstation with a clone of the repository: the previous release's template, same recipe as init
prev="<the tag or commit of the last release before this change>"
origin="<the install's CONTROL_PANEL_ORIGIN from state.env, or http://127.0.0.1:3043 when it has none>"
prev_fp="$( { git show "${prev}:docker/keycloak/realm-export.ops.json"; printf '\n%s' "$origin"; } | sha256sum | cut -d' ' -f1)"
echo "previous template: ${prev_fp}"
```

   The block below, run on the host as a script (`bash -e`, so that its guard stops
   it), reads what the realm carries and compares it with that value, which you
   paste in. Only when they are **equal** does it apply the changes and re-stamp. On
   **any other value it stops**: if `stored` equals the fingerprint of this release's own template
   (`{ cat /opt/gremion/current/docker/keycloak/realm-export.ops.json; printf '\n%s' "$origin"; } | sha256sum`)
   the realm is already current and `init` will not refuse it; otherwise the realm
   was not made by the previous template for this origin (for another origin it
   cannot be changed in place, see the control panel runbook; for anything else find
   out what changed it before touching it), and this step does not apply. Skip the
   step when `gremion-tenant init` does not refuse the realm, and on an install whose
   ops realm does not exist yet.

```bash
# run as a script: bash -e step-8a.sh
set -euo pipefail
prev_fp="<the value the workstation printed above>"
kc="$(cd /opt/gremion/current && docker compose --env-file /opt/gremion/etc/env/state.env ps -q keycloak)"
kcadm() { docker exec "$kc" /opt/keycloak/bin/kcadm.sh "$@"; }
trap 'docker exec "$kc" rm -f /opt/keycloak/.keycloak/kcadm.config' EXIT   # the login is not left behind, on a stop either
KC_CLI_PASSWORD="$KEYCLOAK_ADMIN_PASSWORD" docker exec -e KC_CLI_PASSWORD "$kc" /opt/keycloak/bin/kcadm.sh config credentials \
  --server http://127.0.0.1:8080/auth --realm master --user "$KEYCLOAK_ADMIN"
# the precondition: the realm's stored fingerprint must be the previous template's for this origin
stored="$(kcadm get realms/platform --fields 'attributes(*)' | jq -r '.attributes["gremion.ops-realm.sha256"] // ""' | tr -d '\r')"
if [ "$stored" != "$prev_fp" ]; then
  echo "STOP: the realm carries ${stored:-no fingerprint}, not the previous template's ${prev_fp}: this step does not apply" >&2
  exit 1
fi
kcadm update realms/platform -s resetPasswordAllowed=false
for a in TERMS_AND_CONDITIONS delete_account UPDATE_EMAIL webauthn-register webauthn-register-passwordless CONFIGURE_RECOVERY_AUTHN_CODES; do
  kcadm update "authentication/required-actions/${a}" -r platform -s enabled=false
done
cid="$(kcadm get clients -r platform -q clientId=control-panel --fields id --format csv --noquotes | tr -d '\r')"
desc="$(jq -r '.clients[] | select(.clientId == "control-panel") | .description' /opt/gremion/current/docker/keycloak/realm-export.ops.json)"
kcadm update "clients/${cid}" -r platform -s 'attributes."minimum.acr.value"=loa2' -s 'attributes."default.acr.values"=loa2' -s "description=${desc}"
# the re-stamp: the fingerprint is what init computes, the template's text, a newline, the panel origin
origin="${CONTROL_PANEL_ORIGIN:-http://127.0.0.1:3043}"
fp="$( { cat /opt/gremion/current/docker/keycloak/realm-export.ops.json; printf '\n%s' "$origin"; } | sha256sum | cut -d' ' -f1)"
kcadm update realms/platform -s "attributes.\"gremion.ops-realm.sha256\"=${fp}"
gremion-tenant init --realm-only             # the ops realm is now "present and equal"
```

   The last line is `init --realm-only`, not the plain `init`: the plain one also
   renders the customer-create credentials and stops on the governance keys
   (`GOVERNANCE_PG_PASSWORD`) of a host that still needs step 9, so step 8a would
   end on a refusal that has nothing to do with the realm. `--realm-only` reads
   only what the ops realm needs; step 9's own `gremion-tenant init` then does the rest.
   On a host that does not need step 9 nothing else is owed after it.

   `kcadm update` merges into what the realm and the client already carry, so
   nothing else is touched (the redirect URIs, the secret, the realm's other
   attributes stay). The three required actions the old template already had off
   are set again on purpose: the command is idempotent and the realm then equals
   the template without an assumption about what Keycloak made it with. The panel
   origin in the fingerprint is `CONTROL_PANEL_ORIGIN` from `state.env` (the preamble
   loads it), the loopback origin on an install that has not opted in. A realm made
   for another origin stays refused, as before, and `init` says so: an origin
   mismatch is not this step's business.

9. **Bring the governance server up (installations first brought up before
   TASK-084-a, once).** Creating a customer makes it a governance database on
   its own server, `governance-postgres`, and deleting one drops it. That server
   belongs to the state project, which the deploy never recreates, and
   `state.env.tmpl` feeds only new installs, so an older host has none of the
   four things the two verbs read: the keys `GOVERNANCE_PG_USER` and
   `GOVERNANCE_PG_PASSWORD` in `state.env`, the running container, the admin
   login file `etc/secrets/tenant-create/governance_pg_admin` and the credential
   directory `etc/secrets/governance` (0700). Without them `gremion-tenant`
   exits 2 on a customer create or delete, naming `GOVERNANCE_PG_ADMIN_FILE`;
   suspend, resume, the Karenz timer, module enable and disable and imports do
   not read the governance server and keep running (`governance-ensure`, Known
   gap (g), reads it). Run it after the deploy has
   recorded the release (`current` names it); it adds only these things, apart
   from the executor restart and the ops-realm template check `init` always
   does, and is idempotent: a key that is there is kept, `gremion-tenant init`
   keeps every credential file it already wrote and derives the admin login
   from `state.env`, and `up -d --no-deps` creates the one missing container.
   Keep the key lines out of the shell history: the password is generated
   inside the command and never printed.

   Ownership matters here. The directory `etc/secrets/governance` is bind-mounted
   into every customer-create container, and a bind source that does not exist
   when a container starts is made by the docker daemon as `root:root`, which the
   deploy user can neither chmod nor write credential files into. Two host
   programs make it first (0700, the deploy user) so the daemon never does:
   `gremion-deploy` at the start of its step 4, before the `nats-auth init` run
   (the first `tenant-create` container of a deploy, which also covers a host
   upgraded from a release that never made the directory), and `gremion-tenant`
   before every later `tenant-create` run, including the reconcile of step 8.
   `bootstrap.sh` makes it on a new host. The credential files `tenant-create`
   writes into it are handed to the deploy user's uid and gid (0600), which is
   what lets the nightly `gremion-backup` copy `etc/` as the deploy user.

   A directory that already exists and is not owned by the deploy user (the
   daemon made it, or an earlier release's run did) makes `gremion-deploy` stop
   at step 4 with exit 1, before it renders anything, naming the path. Nothing
   has been switched; repair it once and run the deploy again:
   `sudo chown gremion: /opt/gremion/etc/secrets/governance && sudo chmod 700 /opt/gremion/etc/secrets/governance`.

```bash
f=/opt/gremion/etc/env/state.env
grep -c '^GOVERNANCE_PG_PASSWORD=.' "$f"      # 1: the keys are already there, skip the next line
sudo -u gremion sh -c 'umask 077; printf "\nGOVERNANCE_PG_USER=governance\nGOVERNANCE_PG_PASSWORD=%s\n" "$(openssl rand -hex 16)" >> /opt/gremion/etc/env/state.env'
stat -c '%U %a %n' "$f"                       # still gremion 600
cd /opt/gremion/current
docker compose --env-file "$f" up -d --no-deps governance-postgres
docker compose --env-file "$f" ps governance-postgres                    # running, then healthy within about a minute
gremion-tenant init                           # renders etc/secrets/tenant-create/governance_pg_admin and etc/secrets/governance
```

   Customers made before this step have no governance database yet: once the
   release that ships `governance-ensure` is live, run it once (Known gap (g)).

10. **Make gremion-ui's enablement reader (installations first brought up before TASK-044-b, once).**
    Run it right after the deploy has recorded the release (`runtime/current-tag` names the new tag), not
    before: `gremion-tenant init` runs the image of the colour that is live, and only the new release has
    `ensureEnablementReader`. Before the deploy it succeeds and makes no role. It reads the two keys from step 2 in
    the env file of the live colour, `etc/env/app-<colour>.env` (init exits 2 naming the one that is missing: a
    step 2 that skipped that file), makes the role `gremion_ui_enablement` with the password of that file (a rerun
    sets it again and changes nothing else), and refuses a role of that name which holds any privilege beyond its
    five columns, in any database, before it alters anything. Nothing needs a restart afterwards: the next request
    connects as the role.

    What happens until it ran, because it fixes the order. The keys of step 2 fill the gremion-ui's
    `PLATFORM_ENABLEMENT_DATABASE_URL` from the next colour start on. The first release with this step
    does not read it: between the switch and this step nothing changes for users. Every later release does. An
    installation that goes straight to a later release has no such gap: its toggleable modules answer 503 from the
    switch until this step ran, so make the row check before the deploy and run `gremion-tenant init` right after it.
    The gremion-ui that reads
    level 1 (the consuming change of TASK-044-b) turns enforcement on exactly when the URL is filled: from then on a
    toggleable module is served only where the platform holds an enabled row for the customer and the council's own
    switch is on, and while the role does not exist (its login is refused) every toggleable module of every customer
    answers 503, on pages and `/api`; the other routes and the other database connections of gremion-ui are
    unaffected. **Hold the release of the gremion-ui that reads level 1 until this step ran and the two checks below
    print what is expected**, in that order: the role release, this step, then that release. An unattended release of
    it with the keys filled and no role is a module outage for every customer.

    The second check is owed too: a module without an enabled row goes off once level 1 is enforced, so before that
    release list the enabled rows and compare them with the modules each live customer's council has switched on;
    a module that is on in the council's settings but has no row here needs its enablement (the operator's isolation
    test and DPIA) first, or it disappears.

```bash
gremion-tenant init                           # "init: enablement reader gremion_ui_enablement created" (a rerun: "present")
```

Then, still before the gremion-ui that reads level 1 is released:

```bash
cd /opt/gremion/current
docker compose --env-file /opt/gremion/etc/env/state.env exec -T postgres psql -U postgres -d gremion_platform -tAc "SELECT has_column_privilege('gremion_ui_enablement', 'plt.module_enablement', 'state', 'SELECT') AND NOT has_table_privilege('gremion_ui_enablement', 'plt.module_enablement', 'SELECT')"   # t: the role reads the column and holds no table-level grant
docker compose --env-file /opt/gremion/etc/env/state.env exec -T postgres psql -U postgres -d gremion_platform -tAc "SELECT e.customer_id, m.module_key FROM plt.module_enablement e JOIN plt.module m ON m.module_id = e.module_id WHERE e.state = 'enabled' ORDER BY 1, 2"   # one line per enabled module of each customer: compare with what each council has on
```

11. **Start the handover server (installations first brought up before the handover module, once).**
    Run it after the deploy has recorded the release (`runtime/current-tag` names the new tag) and after the
    step 2 block added `handover` to `COMPOSE_PROFILES` of both colour files. The deploy never recreates the state
    project, so the server container of a new profile is created by hand, from the release's compose file. It starts
    the module's database server and nothing else: a customer's handover database is created when the module is
    enabled for that customer, and the leaf started with the new colour only opens it. Until this step ran, the
    module cannot be enabled for a customer. The order inside the block matters: the container is created first and
    `handover` is written into the `COMPOSE_PROFILES` of `state.env` only after that succeeded, because a
    `state.env` that names the profile while the container is absent makes the next release's precheck refuse with
    `state_unhealthy` (the state project is not healthy), and makes the watch of a running release mark
    `shared.state_ok` false and pause (the watch emits no refusal code of its own). The profile reaches the compose
    call as an environment prefix, not as a flag, and `--wait` makes the create return only once the server reports
    healthy (at most 120 seconds), so the profile is never written for a server that merely started. If the create
    or the wait fails, `state.env` stays as it was and the block can be run again. A host that skipped the profile in
    step 2 never gets here: its colour fails verification (see step 2).

    The new server must also join `BACKUP_POSTGRES_SERVICES` in `state.env`, in the same sitting. That list is
    kept by hand (see `backup.md`), and from the first night the server runs, `gremion-backup` refuses the whole
    backup (a running PostgreSQL server of the state project is "missing from BACKUP_POSTGRES_SERVICES:
    handover-postgres") until it is listed. The edit adds the name once, keeps any quotes around the value, and
    changes nothing where the name is already there. A `state.env` without that line backs up `postgres` alone
    and is refused the same way: set the full list as `install.md` step 13 describes. Afterwards run
    `gremion-backup --class daily` once (as the backup unit does) and read its `BACKUP:` line: `ok=true`.

```bash
f=/opt/gremion/etc/env/state.env
cd /opt/gremion/current
COMPOSE_PROFILES=handover docker compose --env-file "$f" up -d --wait --wait-timeout 120 --no-deps handover-postgres &&
  { grep -qE '^COMPOSE_PROFILES=(.*,)?handover(,|$)' "$f" || sudo -u gremion sed -i '/^COMPOSE_PROFILES=/s/$/,handover/' "$f"; } &&
  sudo -u gremion sed -i -E "/^BACKUP_POSTGRES_SERVICES=/{/[= '\"]handover-postgres([ '\"]|\$)/!s/(['\"]?)\$/ handover-postgres\1/}" "$f"
grep '^COMPOSE_PROFILES=' "$f"                                            # ends with ,handover
grep '^BACKUP_POSTGRES_SERVICES=' "$f"                                    # names handover-postgres
docker compose --env-file "$f" ps handover-postgres                       # running (healthy)
```

## Post-condition

The new release serves, the deploy logged fourteen good lines (steps 1-12,
12b, 12c) and no failed one, every customer's reconcile report is green,
the serving release keeps every migration the previous one locked, no dump
is left on the host, and PgBouncer reads the userlist the release rendered
(observed in the container, as its own user, and by a login routed through it):

```bash
grep -Fx "$TAG" /opt/gremion/runtime/current-tag
prev="$(cat /opt/gremion/runtime/previous-tag)"
jq -s 'map([.chains | to_entries[] | .key + " " + (.value.files | to_entries[] | .key + " " + .value)]) | .[0] - .[1]' \
  "/opt/gremion/releases/${prev}/scripts/migrations/applied.lock.json" /opt/gremion/current/scripts/migrations/applied.lock.json   # []
tail -n 14 /opt/gremion/runtime/deploy.log | grep -cE ' STEP [0-9]+[a-z]? [a-z-]+ ok$'     # 14 (1-12, 12b, 12c)
tail -n 14 /opt/gremion/runtime/deploy.log | grep -cE ' STEP [0-9]+[a-z]? [a-z-]+ fail$'   # 0
jq -r '.ts, .ok, (.failures | length)' /opt/gremion/runtime/last-verify.json        # now, true, 0
curl -s -o /dev/null -w '%{http_code}\n' "https://${host}/api/health"               # 200
find /opt/gremion/backups -maxdepth 1 -name 'pre-migration-*' | wc -l               # 0
slug="<each customer's slug, in turn>"
report="$(gremion-tenant reconcile "$slug")" && printf '%s\n' "$report" | grep '^{' | jq -es 'length > 0 and all(.[]; .ok == true and (.checks | type == "array" and length > 0) and all(.checks[]; .ok == true) and any(.checks[]; .name == "purger-connect") and any(.checks[]; .name == "kernel-app-reader") and any(.checks[]; .name == "kernel-api-nats-seed"))'     # true; a failed reconcile, no report line, a check not ok:true or a report without the checks purger-connect, kernel-app-reader and kernel-api-nats-seed (an active customer has all three) is no pass
cd /opt/gremion/current
docker compose --env-file /opt/gremion/etc/env/state.env exec -T pgbouncer head -c1 /etc/pgbouncer/userlist.txt   # ": PgBouncer's own user (uid 70) reads the file; "Permission denied" means step 7 is owed
PGPASSWORD="$PGBOUNCER_AUTH_PASSWORD" docker compose --env-file /opt/gremion/etc/env/state.env exec -T -e PGPASSWORD postgres \
  psql -h pgbouncer -p 6432 -U pgbouncer_auth -d postgres -Atc 'SELECT current_user'                             # pgbouncer_auth: a login routed through PgBouncer succeeds
grep -c '^GOVERNANCE_PG_PASSWORD=.' /opt/gremion/etc/env/state.env                   # 1: the governance server's key exists (step 9)
docker compose --env-file /opt/gremion/etc/env/state.env exec -T postgres psql -U postgres -d postgres -tAc "SELECT rolname FROM pg_roles WHERE rolname = 'gremion_ui_enablement' AND rolconnlimit = 8 AND NOT rolsuper"   # gremion_ui_enablement: the enablement reader exists (step 10)
sec=/opt/gremion/etc/secrets
stat -c '%U %a %n' "$sec/tenant-create/governance_pg_admin" "$sec/governance"    # gremion 600 ...governance_pg_admin, then gremion 700 ...secrets/governance (root as owner: the daemon made the directory, chown it as step 9 says)
docker compose --env-file /opt/gremion/etc/env/state.env ps --format '{{.Service}} {{.State}} {{.Health}}' governance-postgres   # governance-postgres running healthy
journalctl -t premigration-dump --since today                                       # one taken/created line per dump, one deleted line per file (step 3 and gremion-migration-dump)
for f in /root/.docker/config.json /home/gremion/.docker/config.json; do
  [ -f "$f" ] && jq -e '(.auths // {}) | length == 0' "$f"                          # no registry credential left
done
```

## Failure path

When the deploy stopped before or at the switch, traffic is still on the old
colour or `gremion-rollback` returns it there (`gremion-rollback`, section 4 of
[host-tooling.md](../host-tooling.md)). The dumps are kept. Where the migration
left its database unusable for the old colour, restore that database from the
dump the failing attempt took (`$dump` of its step 3): that file is the state
the old colour was serving when the attempt began. Dumps of earlier attempts are
kept as well; `ls` lists them all, oldest first. Then run the verification
contract:

```bash
cd /opt/gremion/current
ls -1 "${dumpdir}"/pre-migration-"${TAG}"-"${db}"-*.dump    # every attempt's dump, oldest first; $dump is the failing attempt's
docker compose --env-file /opt/gremion/etc/env/state.env exec -T "$svc" \
  pg_restore -U postgres --clean --if-exists -d "$db" < "$dump"
sudo -u gremion /opt/gremion/bin/gremion-verify
jq -e '.ok == true' /opt/gremion/runtime/last-verify.json
```

The dumps are deleted, and each deletion logged as in step 5, only after a later
switch has succeeded.

The kernel or control database is restored from the dump `gremion-deploy` took
at its step 5 instead: `gremion-migration-dump` status names it, restore with
`--release`, `--db` and `--accept-loss-since` (the attempt's start: everything
written since is lost, stated explicitly) recreates the database, and the dump
stays live until the operator's logged discard with `--reason`. While it is
live, a deploy of any other tag stops at its step 5 and prints both commands.

## Known gaps

- (a) TRD-348: `gremion-deploy` pulls digest-pinned, signature-verified images from the registry and refuses a `build:` key in production; TRD-348 keeps building from source at redeploy time until the build-versus-registry decision is taken. TASK-123 measures build and redeploy time and decides TRD-348/TRD-349.
- (b) R15-1 and TRD-206: since TASK-075 (`scripts/migrations/runner/`) the deploy's step 5 is `gremion-migration-dump` preflight, no longer `gremion-snapshot` (no restic snapshot, no off-site remote). It dumps only the databases of the `legacy-boot` chains (kernel, control) of `scripts/migrations/runner/chain-runners.json`. The module chains and `gremion_platform` are migrated by `enableModule` / `gremion-tenant` init, which take no dump on the host yet, so step 3 still dumps those databases by hand (TASK-077/084 wire the runner's dump hook there).
- (d) TRD-344 and TRD-353: the migration register (`scripts/migrations/ranges.json`, `scripts/migrations/applied.lock.json`) is enforced by `scripts/migrations/register.mjs check` in `make lint`, not on the host, so step 1 compares the two releases' locks with `jq`. A running release older than the register has no lock to compare; its upgrade compares the two releases' `migrations` arrays by hand instead. At boot the kernel data plane checks every migration file against its manifest (the file half of TRD-353), but its ledger has no sha256 column, so the applied-row half, `verifyApplied` (`scripts/migrations/verify-applied.mjs`), runs in no service yet ([Migration register](https://github.com/Hello-N00del/gremion/wiki/Migration-register#known-limits-residuals), Known limits).
- (e) The register renumbered the kernel chain from three to four digits. The kernel data plane compares its ledger by name only and refuses no ledger that still records the old names: on a kernel database created before the renumber it treats every migration as pending and stops at the first `already exists` error without naming the cause. Such a database is re-initialised, not upgraded; step 1's ledger count observes it.
- (c) TRD-189: a release with `overlap: false` makes the deploy's step 6 stop the old colour before the migration, so that release has downtime, where TRD-189 asks for a zero-downtime switch. The idle-colour test against live council data with its records marked as test data and removed afterwards (TRD-179) is not done by `gremion-deploy`, whose step 9 checks health and the verification contract only.
- (f) Kernel #47: whether the GHCR packages are public or the host pulls with a token is not decided; this procedure is written for the token. `gremion-deploy` logs in whatever the answer, and the `deploy` verb of `gremion-hostd` still takes a `TOKEN` line even where the token file is configured ([host-tooling.md](../host-tooling.md), "The registry token on the host").
- (g) TASK-084-a: a customer made before the governance server existed has no governance database and no ledger row of the kind `governance_database_created`, so the control panel counts its setup as eight of nine kinds. Reconcile (step 8) does not create it; `governance-ensure` does, once, after step 9 and after the release that ships the verb is live (`<colour>` is the live colour, `<uuid>` the operator's ops-realm user id): `cd /opt/gremion/current && docker compose --env-file /opt/gremion/etc/env/app-<colour>.env run --rm tenant-create governance-ensure --all --operator <uuid>`, then the same command with `--check`; both exit 0 and print one `pass` line per active or suspended customer ([tenant-lifecycle.md](../../runbooks/tenant-lifecycle.md#the-governance-database-of-an-existing-customer)). The database has to exist before TASK-084-b, the first consumer of it, can serve such a customer. Deleting such a customer is not affected (the drop is a no-op and the log line says `no governance database was present`).

## Changelog

- 9.5.2 (2026-12-24): the command `tenant-create governance-ensure` (Known gap (g)) makes the governance database of a customer created before the governance server existed, and with `--check` reads it; step 9 now ends with a pointer to it. Patch: one command and its check added to an existing procedure.
- 9.5.1 (2026-12-13): step 11 adds `handover-postgres` to `BACKUP_POSTGRES_SERVICES` in `state.env` once the server runs, and says to run one backup afterwards. Without it every nightly backup is refused from the first night on (the registry check of `gremion-backup`). Patch: one command and its check added to an existing step. Since 2026-12-23 the post-condition also asks every customer's reconcile report for the check `kernel-app-reader`, which step 8 already names.
- 9.5.0 (2026-12-09): the handover leaf. Step 2 gains a conditional, once-per-host block after the handover server keys: an `app-<colour>.env` rendered before the `handover-service` leaf lacks the two required keys `INTERNAL_HANDOVER_SECRET` and `HANDOVER_APP_PASSWORD` (required by the compose render whether or not the profile is on: the continuous deployment stops at its render stage and `gremion-deploy` at its image-set resolution, before any container is started, and `gremion-validate-env` fails closed); they are added by hand (no `--force` re-render), the password from the module password file `gremion-tenant init` writes, with the leaf URL the template declares, and `handover` is appended to `COMPOSE_PROFILES` of both colour files (not optional: gremion-ui is told to call the leaf, so a colour without it fails `gremion-verify`). `state.env` does not name the profile before the container exists: a state project with a profile service and no container is unhealthy: the release precheck refuses every release (`state_unhealthy`) and the watch of a running release marks `shared.state_ok` false and pauses. The order that does not break a release: the `state.env` keys and `gremion-tenant init`, this block, the validation, the deploy, then the new step 11, which creates the `handover-postgres` container after the deploy (the deploy never recreates the state project; the create waits for healthy with `--wait`) and only then appends `handover` to the `COMPOSE_PROFILES` of `state.env`. Minor: a conditional step part and a once-per-host step added that an install already carrying them skips.
- 9.4.0 (2026-12-08): gremion-ui's enablement reader (TASK-044-b). Step 2 gains a conditional, once-per-host block: a `state.env` and an `app-<colour>.env` rendered before the role lack the two keys `UI_ENABLEMENT_DB_USER` and `UI_ENABLEMENT_DB_PASSWORD`; both are appended by hand (no `--force` re-render), ONE generated value in all three files. New step 10, after the deploy: `gremion-tenant init` (it reads the live colour's env file) makes the role (before the deploy it runs the old image and makes none), with its post-condition line and a check of the enabled rows. Nothing fails to start without the keys (the compose treats them as optional); until step 2 ran, `gremion-validate-env` fails closed on them and `gremion-tenant init` exits 2 naming the key. An empty URL means level 1 is not enforced; filled keys turn it on for a gremion-ui that reads level 1, and then every toggleable module of every customer answers 503 until the role exists and a module without an enabled row goes off: the role (step 10) and the row check come before the gremion-ui that reads level 1 is released, so hold that release. Minor: a step added that an install already carrying the role skips.
- 9.3.0 (2026-12-06): the handover module's database server. Step 2 gains a conditional, once-per-host block: a `state.env` rendered before the module lacks the two required keys `HANDOVER_PG_USER` and `HANDOVER_PG_PASSWORD`; they are appended by hand (no `--force` re-render) and `gremion-tenant init` renders the admin login file the customer create reads. A release that declares a new module database also changes the declared module chains, so the CD holds it (`release-now --with-state` refuses) and it goes on by hand, with this step. Minor: a conditional step part added that an install already carrying the keys skips.
- 9.2.0 (2026-11-18): the board leaf. Step 2 gains a conditional, once-per-host block: an `app-<colour>.env` rendered before the `board-service` leaf lacks the two required keys `INTERNAL_BOARD_SECRET` and `BOARD_APP_PASSWORD`; they are added by hand (no `--force` re-render), the password from the module password file. Minor: a conditional step part added that an install already carrying the keys skips.
- 9.1.1 (2026-11-14): step 8a ends with `gremion-tenant init --realm-only` (the plain `init` stops on the governance keys of a host that also needs step 9, so the step could not complete) and quotes the init refusal as it now reads. Patch: a command and a quotation corrected, no step added or removed.
- 9.1.0 (2026-11-13): the operator control panel behind a client certificate. New step 8a, before the governance step whose `gremion-tenant init` would otherwise refuse it: an ops realm made by the previous template is brought up to the current one by hand with kcadm (no self-service password reset, the unused required actions off, `loa2` as the control-panel client's default and minimum ACR) and re-stamped, because `init` refuses a realm whose fingerprint is not the release's. Step 8a opens with a precondition (the realm's stored fingerprint must be the previous template's for this origin, else stop) and also sets the control-panel client's description; the init refusals tell an origin mismatch from a template mismatch. New optional key `CONTROL_PANEL_HOST` (state.env): the panel on a host outside the platform domain, empty or absent keeps `control.<PLATFORM_DOMAIN>`. Minor: a step added that an install whose ops realm is current skips, and a key every existing install can leave unset.
- 9.0.0 (2026-11-08): TASK-084-a. New step 9, after the reconcile: bring the governance server up on an installation first brought up before it existed (the two `GOVERNANCE_PG_*` keys in `state.env`, the `governance-postgres` container of the state project, and `gremion-tenant init` for the admin login file and the credential directory), with its post-condition lines. Only a customer create and delete read the governance server; every other `gremion-tenant` verb runs without it. Major: a step added and the post-condition changed.
- 8.0.0 (2026-11-03): kernel #88, #89, on top of 7.0.0. New step 8, after the PgBouncer recreate: `gremion-tenant reconcile <slug> --apply` for every customer after the switch, which re-ensures what customer creation added since the customer was made (the purger role's `CONNECT` on its kernel database, `USAGE` on schema `public` and `SELECT` + `DELETE` on the purge tables, and the kernel API NATS seed) and reports it as the checks `purger-connect` and `kernel-api-nats-seed`. The post-condition keeps the PgBouncer observations and reads every customer's reconcile report, failing closed: a reconcile that exits non-zero, prints no report line, reports a check without `ok: true` or lacks the checks `purger-connect` and `kernel-api-nats-seed` is no pass. Major: a step added and the post-condition changed.
- 7.0.0 (2026-11-03): kernel #84, on top of 6.3.0. Step 2 creates, fills and renders `etc/legal.env` once per host, the file `gremion-deploy` now copies into every release tree as `legal/legal.env` (the state project's `legal` service reads it for every compose command); an existing host stops at that step until the file is filled, with values copied by hand from the running release. Major: an existing step changed.
- 6.3.0 (2026-11-02): kernel #83. A precondition: the deploy user is in a group with gid 70 (PgBouncer's gid), because the deploy's render step now writes the pgbouncer userlist 0640 group 70 as the deploy user; an older host runs `bootstrap.sh user` once and restarts `gremion-hostd`. Step 7 (existing installs, once): the deploy pulls but never recreates the state project, so a running PgBouncer keeps the unreadable 0600 userlist of the release it was created from; `up -d --force-recreate --no-deps pgbouncer` from the new tree replaces it. The post-condition observes, in the container, that PgBouncer's own user reads the userlist and that a login routed through PgBouncer succeeds. Minor: a conditional step and post-condition observations added, no existing step changed.
- 6.2.0 (2026-10-30): kernel #47 decision (a). Step 4 (and the registry-token precondition) names the optional host token file `etc/registry-token` that `gremion-deploy` reads when `GREMION_REGISTRY_TOKEN_FILE` is set, with the commands that observe it; the prompt stays the default. Minor: an alternative added to a step, no post-condition changed.
- 6.1.0 (2026-10-29): kernel #48. Step 6 (existing installs, once per realm): a realm the provisioner service account did not create (older than the account, or made by another admin) is adopted with `tenant-create bootstrap-provisioner --adopt-realm <realm>`, which grants the account exactly the realm-creator roles on master `<realm>-realm`; reconcile names the step when it meets such a realm. Minor: a conditional step added, no post-condition changed.
- 6.0.0 (2026-10-03): TASK-075. `gremion-deploy` step 5 is `gremion-migration-dump` preflight (no longer `gremion-snapshot`): it dumps the kernel and control databases a release migrates and deletes that dump, logged, at step 12b (`switched`), after step 11 passed and step 12 recorded the release; a failed deletion exits 1 with `DUMP-NOT-DELETED` before the soak (12c). The post-condition counts fourteen step lines. Step 3 now dumps by hand only the other databases a release migrates (module databases, `gremion_platform`); step 5 leaves the deploy's own dump to the program; the failure path restores the kernel or control database from it (restore, then a logged discard). Known gap (b) describes what landed. Major: a step changed.
- 5.0.0 (2026-10-03): H10 (F1 sweep K6#19, TASK-048b relay). Step 1 verifies the release tag with `git verify-tag` against the host anchor `/opt/gremion/etc/allowed_signers` before anything in the clone is read (`gremion-deploy` STEP 2 repeats the check, and also refuses a tag whose signature is not an ssh signature). Major: a step changed.
- 4.0.0 (2026-09-30): TASK-048b. Step 2 first moves a `state.env` rendered before the pins layer split onto `docker-compose.state-pins.yml` by editing its `COMPOSE_FILE` line only (never `gremion-init-secrets --force`, which rotates every live secret); `gremion-deploy` STEP 2 refuses the old layering and names this step. Major: a step changed.
- 3.0.0 (2026-09-30): R29-MAIN-DEFECTS (R29-MD-A). Step 3 creates the pre-migration dump private from its first byte (`umask 077` in the subshell that holds the redirect, `.part` then `mv`) and writes one UTC-stamped file per attempt, so no attempt overwrites the dump an earlier one took; step 5 deletes every dump of the tag after the success check, one logged line per file; the failure path restores the dump the failing attempt took. Major: a step and the post-condition changed (Q9).
- 2.0.0 (2026-09-28): the migration register landed (TASK-029). Step 1 compares the running and the new release's `applied.lock.json` and reads the kernel ledger's naming; the post-condition compares the previous and the serving release's locks. Preconditions and Known gaps (d), (e) describe the landed register instead of a PENDING one. Major: a step and the post-condition changed (Q8).
- 1.0.0 (2026-09-27): first version, provisional (TASK-037).
