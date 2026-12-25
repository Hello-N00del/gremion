# Backup: installed, verified once, then off

- Version: 1.1.0
- Wall-clock budget: one working day, from step 1 to the asserted post-condition (PRD-PLAT-005)
- Implements: TRD-200 (backup), TRD-170 and TRD-174 in their pilot form (R15-1), FLOW-OPS-005
- First run: TASK-089, on the rebuilt host, before any council data exists

**The pilot posture (R15-1).** The platform's own backup job is installed and
verified exactly once, by a full backup and a timed restore of it, and is then
disabled for the whole pilot; the hosting provider's backup product is switched
off with it once its own drill has passed ([restore.md](restore.md), arm A). No
backup of any kind runs for the rest of the pilot. That means the 24-hour
recovery point is **not** met during the pilot: a host, disk or migration failure
or an operator mistake loses the customer's data, and the customer's own exports
are the only continuity left. The job stays installed, so turning it back on is
a configuration change, not a build.

**The one exception (R18-4, TRD-206).** Before each schema migration one dump of
the database it alters is taken, and deleted once the blue/green switch has
succeeded. It is a short-lived safety copy, not a backup regime, and it lives in
[upgrade.md](upgrade.md), step 3, not here.

**Off-site.** The off-site mirror is in code and off: `gremion-backup` mirrors
its restic repository to the remote named by `RCLONE_REMOTE`, `RCLONE_BUCKET` and
`RCLONE_REMOTE_PATH` and reads it back, but in the pilot that happens only in the
verification run. A remote of type `local` (`RCLONE_CONFIG_BACKUP_TYPE=local`) is a
folder on the same host, so it is not an off-site copy: the run still succeeds, its
report says `offsite` false and `copyOnSameHost` true, and the `BACKUP:` line says
`copy=same-host`. A current off-site copy at a second provider is the north
star for the 12-month form, once paying councils exist (R13-4, TRD-171).

## Preconditions

- [install.md](install.md) passed: `gremion-backup.service` and
  `gremion-backup.timer` are installed from
  `infra/host/templates/systemd/gremion-backup.timer` and its service, and the
  timer is disabled.
- The state project and the serving colour are up, so the backup enumerates
  every database, volume and bucket from the running system.
- `BACKUP_POSTGRES_SERVICES` (every PostgreSQL server of the state project,
  see Known gaps), `RESTIC_REPOSITORY`, `RESTIC_PASSWORD` and the three
  `RCLONE_*` keys are filled in `/opt/gremion/etc/env/state.env`, and the remote
  answers for this one run (see Known gaps).
- A non-production unit is ready for [restore.md](restore.md), arm B, which is
  the timed-restore half of this verification.

## Steps

1. **Confirm the job is installed and off.**

```bash
systemctl cat gremion-backup.service | grep -E '^ExecStart='
systemctl is-enabled gremion-backup.timer          # disabled
```

2. **Run the one verification through the installed unit.** Starting the
   service, not the program, proves the unit as installed. The unit is a
   oneshot, so the command returns when the run ends; the run writes
   `runtime/last-backup.json` and appends to `logs/backup.log`.

```bash
systemctl start gremion-backup.service
tail -n 20 /opt/gremion/logs/backup.log
jq '{ts, ok, label, class, artefacts, offsite, copyOnSameHost, bytes}' /opt/gremion/runtime/last-backup.json
```

While the volume that Nextcloud's job service mounts is archived, the service
`nextcloud-cron` is stopped, and the run starts it again. A volume archive that
fails is made again from the start, at most twice more (`BACKUP-WARN` names the
volume and the try). A `nextcloud-cron` that is there but does not run when the
backup reaches the volumes (stopped, only created, or paused) is left as it is.
The backup is made in full, and then the run fails unless the service runs by
then: the report says `ok` false, and the log names `docker start` with the
container, or `docker unpause` for a paused one. A stack without such a container
is not affected. Check after the run that the service runs:

```bash
docker ps --filter label=com.docker.compose.service=nextcloud-cron --format '{{.Names}} {{.Status}}'
```

3. **Check the snapshot holds every database.** One dump per database of the
   kernel and of every enabled module (TRD-170's inspection); a missing one fails
   the verification.

```bash
. /opt/gremion/lib/common.sh && load_env /opt/gremion/etc/env/state.env
restic snapshots --latest 1
restic ls latest | grep -E '\.sql\.gz$'
```

4. **Restore it, timed, into the non-production unit.** Follow
   [restore.md](restore.md), arm B, with this snapshot. On that unit:

```bash
jq -e '.ok == true and .rtoSeconds != null and .proofs.files >= 1 and .proofs.rows >= 1' \
  /opt/gremion/runtime/last-restore.json
```

5. **Switch the provider's backup product off.** MANUAL: at the provider panel,
   once [restore.md](restore.md) arm A has passed, disable the provider-side
   host backup product (TRD-174, R13-4). Record the time and the panel's own
   confirmation in the run record.

## Post-condition

The one verification succeeded and nothing is scheduled to run again:

```bash
jq -e '.ok == true and .artefacts.databases > 0' /opt/gremion/runtime/last-backup.json
systemctl is-enabled gremion-backup.timer          # disabled
systemctl is-active gremion-backup.timer           # inactive
systemctl show gremion-backup.service -p ExecMainStartTimestamp -p ExecMainExitTimestamp
```

The size (`bytes`) and the duration (the two timestamps) of this run are the
figures TRD-383 publishes per council and per module. The provider product's
state is not visible from the host; the run record carries the panel's
confirmation instead.

## Turning it back on

The 12-month form runs the job nightly with an off-site copy (TRD-170,
TRD-171). Turning it on is one command, and its post-condition is a real next
run, not "enabled":

```bash
systemctl enable --now gremion-backup.timer
systemctl show gremion-backup.timer -p NextElapseUSecRealtime --value      # a date, not n/a
```

## Known gaps

- `gremion-backup` refuses without a reachable off-site remote, while the pilot keeps off-site copies off; the verification run therefore needs a remote for that one run.
- The pooled layout (TASK-040, [pooled-stack-layout.md](../pooled-stack-layout.md)) puts the kernel's databases on the state project's `postgres` and each enabled module's on its own `<id>-postgres` (D14). `BACKUP_POSTGRES_SERVICES` must name every one of them for step 3 to find one dump per database; the release's `scripts/restore.sh` restores into `postgres` only and has arms for `keycloak`, `gremion` and `control` only, so `gremion-restore-into` restores a module or service server's dump (`<service>__<database>.sql.gz`), and every other database of the kernel server itself (`postgres__gremion_platform.sql.gz`, each customer's `postgres__t_<hex32>__kernel.sql.gz`), through `scripts/backup/restore-module-db.sh` of the same release tree ([restore.md](restore.md), arm B); the three kernel databases stay with `restore.sh`, whether staged as `<database>.sql.gz` or as `postgres__<database>.sql.gz`, and a database staged under both names is `BLOCKED:`. Before the first drop it requires that helper in the release tree and every needed service to be a running `org.gremion.postgres` container of the target compose project; otherwise it stops with `BLOCKED:` (exit 3) naming the helper or the service, and nothing is restored. The helper also needs every role the dump names (object owners, grantees and the roles of row-level-security policies, all of which `gremion-backup`'s plain `pg_dump` keeps) to exist on the target server (the roles of a tenant database come from provisioning that tenant, not from the server's first start); `gremion-restore-into` has the helper check every dump before the first drop, so a missing role refuses the whole run. The dump carries no `CREATE DATABASE`, so the helper keeps the database's owner, its encoding, collation, ctype and locale provider (the `synapse` database is C, and Synapse's boot check refuses any other), its database-level ACL (the tenant lock-down) and its `ALTER DATABASE` settings across the drop and recreate itself, reads them back after the load, and is `BLOCKED:` for a database that does not exist on the target server (a fresh target needs those databases provisioned first, see [restore.md](restore.md), arm B). The database's connection limit, allow-connections flag and tablespace are not carried. Dumps with nothing to restore (the maintenance database `postgres` of each server, and the empty database a server's image creates under the name of `POSTGRES_USER`) are skipped and announced; a staged dump that is not valid gzip is `BLOCKED:`. The timed drill of this path on the host is still owed.
- `BACKUP_POSTGRES_SERVICES` is filled in by hand, and `gremion-backup` cross-checks it against the running system (K-21, TASK-232, spec B27). Before anything is staged it asks the engine for every running container that carries the `org.gremion.postgres` label in the `<stack>-state` compose project and takes its `com.docker.compose.service` name; a server that runs but is not in the list (for example `nextcloud-postgres`, `messaging-postgres` or `governance-postgres`) refuses the run with exit 1 and the error names it. Containers of another stack on the same engine do not carry that project and are not counted. The check fails closed: a query that errors, or that finds no server although the kernel's `postgres` always runs in the state project, refuses the run instead of passing. A listed server that is not running is not refused here; its dump fails by name at the enumeration.
- Every listed server is enumerated and dumped as its own superuser. Only the kernel's `postgres` runs as `POSTGRES_USER`; each module and service server (`governance-postgres`, `nextcloud-postgres`, `messaging-postgres`, the `<id>-postgres` of each module) is created with its own `POSTGRES_USER` and has no `postgres` role. `gremion-backup` therefore reads the user from the server's own container environment, connects to the maintenance database `postgres` with it, and falls back to the kernel's `POSTGRES_USER` only when the container reports none.
- Fresh installs: the rendered `state.env` carries no `BACKUP_POSTGRES_SERVICES` line, so the list defaults to `postgres` alone and the first backup on a fresh install is refused until the list is set by hand (the assembler is to write it from the module catalogue, spec D G-D17, PENDING). Hosts that predate this check: `gremion-backup` runs from the nightly `gremion-backup.timer`, from the `backup` and `snapshot` verbs of `gremion-hostd` (`gremion-snapshot` is `gremion-backup` with a release label) and in the TASK-089 verification run, and each of them refuses while the host's `BACKUP_POSTGRES_SERVICES` leaves out a running server; `gremion-deploy` itself does not run it, but it requires the `runtime/last-backup.json` that a successful run writes. So before the first run on such a host, list every running server in `state.env` (`docker ps --filter label=org.gremion.postgres --filter label=com.docker.compose.project=<stack>-state --format '{{.Label "com.docker.compose.service"}}'`) and set `BACKUP_POSTGRES_SERVICES` to that full set. This is a blocking prerequisite of TASK-084-b: no governance data is written on a host whose list leaves out `governance-postgres`.
- The stored snapshot is verified by `gremion-backup-verify` (one dump per database of every running server, D14; [backup-drill.md](backup-drill.md)). Still owed under TASK-089: the timed restore drill on the host. The per-module restore path above is covered by unit tests with shimmed Docker, and the helper was run once by hand on a throwaway PostgreSQL 17 server for a customer's kernel database and `gremion_platform` ([restore.md](restore.md), arm B, says what that did and did not cover); it has not yet been run against the host's real backup. TASK-089 also runs this procedure first.
- A run that is killed outright (SIGKILL, for example when a service stop runs past its timeout, or a power loss) cannot start `nextcloud-cron` again, and a stopped container stays stopped. The next run leaves it so, makes the backup and fails with the `docker start` command; until someone runs it, no background job runs.
- A `nextcloud-cron` that is stopped on purpose makes every backup run fail, although the copy is made, and there is no setting that says it is meant. The same holds for a container left behind by a service the install no longer uses, until it is removed (`docker rm`). A service whose container was removed is not noticed: such a stack counts as one without the service.

## Changelog

- 1.1.0 (2026-12-12, amended in place; the version is unchanged because the README table is edited separately): Known gaps no longer leave the kernel server's per-customer and platform databases without a restore path; `gremion-restore-into` sends them through the per-module helper.
- 1.0.0 (2026-09-27): first version (TASK-037).
- 1.1.0 (2026-11-10): `gremion-backup` refuses a run that leaves a running PostgreSQL server of the state project out of `BACKUP_POSTGRES_SERVICES` (K-21, TASK-232); Known gaps updated, with the upgrade order; every listed server is enumerated and dumped as its own superuser on the maintenance database.
- 1.1.0 (2026-12-06, amended in place; the version is unchanged because the README table is edited separately): Known gaps no longer say the per-module restore is pending. `gremion-restore-into` restores a `<service>__<database>` dump of a module or service server through `scripts/backup/restore-module-db.sh`, with an all-or-nothing pre-flight (helper and running servers present, every dump valid gzip, every helper dump passes the helper's `--check`); empty dumps (maintenance database, image-created empty database) are skipped and announced; the helper carries each database's owner, encoding, collation, locale, ACL and settings across the drop and recreate and refuses a database that does not exist; the timed drill on the host is still owed.
- 1.1.0 (2026-12-25, amended in place; the version is unchanged because the README table is edited separately): a remote of type `local` is reported as a copy on the same host; `nextcloud-cron` is stopped while the volume it mounts is archived; a failed volume archive is made again, at most twice more; a run fails when `nextcloud-cron` is there but does not run.
