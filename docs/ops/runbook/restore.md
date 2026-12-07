# Restore: three arms

- Version: 2.0.0
- Implements: TRD-200 (restore), TRD-174 and TRD-175 (the provider drill), TRD-170's timed restore, TRD-180 (the reboot measurement), FLOW-OPS-005

Three separately testable arms, each with its own preconditions, steps and
post-condition:

| Arm | What is restored | Where | Run by | Gate |
|---|---|---|---|---|
| A | the hosting provider's host backup | onto this same host | the operator (R21-26), TASK-089 | re-init |
| B | the platform's own backup (the one verification run) | into a neutered non-production stack, never the live one | TASK-089 | re-init |
| C | nothing: the host is rebooted and the recovery measured | this host | TASK-123 | before the first paid offer |

Arm A is the one sanctioned same-host restore. `gremion-restore-into` never
restores into the production stack and never into `etc/`: it refuses a stack
whose env names a public certificate resolver, and it re-reads a digest of
`etc/` after the restore.

## Arm A — provider host-backup restore onto the same host (TRD-174)

This drill is performed by the operator (R21-26); R12-11 rules out the council's
own IT deputy for server-side work. It is the one verification of the provider's
backup product; once it passes, that product is switched off for the pilot
([backup.md](backup.md), step 5, R13-4, R15-1).

- Wall-clock budget: one working day from the start of the restore to the host answering (TRD-175); a miss is recorded with its cause.

### Preconditions

- [install.md](install.md) passed and the provider's backup product is on.
- The operator holds the provider panel login.
- One row and one uploaded file are chosen whose content will prove the restore
  (E12): a database, a query with a one-value answer, and the container path of
  one real uploaded file in the compose service that stores it.

### Steps

1. **Record the expected data**, just before the provider backup is taken. The
   file `/root/drill-expected.txt` is part of that backup, so the restored host
   carries the values it is compared with. `pg` is the state project's server
   that holds the database: `postgres` for the kernel's databases, `<id>-postgres`
   for a module's (the pooled layout, [pooled-stack-layout.md](../pooled-stack-layout.md)).
   Write the values down: the post-condition types them again in a new shell.

```bash
. /opt/gremion/lib/common.sh && load_env /opt/gremion/etc/env/state.env
cd /opt/gremion/current
env_file="/opt/gremion/etc/env/<project>.env"; svc="<service>"; file="<container path>"
pg="postgres"; db="<database>"; sql="<query with a one-value answer>"
docker compose --env-file "$env_file" exec -T "$svc" sha256sum "$file" | tee /root/drill-expected.txt
docker compose --env-file /opt/gremion/etc/env/state.env exec -T "$pg" \
  psql -U postgres -d "$db" -tAc "$sql" | tee -a /root/drill-expected.txt
```

2. **Take the host backup.** MANUAL: at the provider panel, take a host backup
   of this server (or select the one taken after step 1). Record its timestamp.

3. **Restore it onto the same server.** MANUAL: at the provider panel, restore
   that backup onto this same server. Record the time the restore starts: it is
   the start of the measured interval.

4. **Record when the host is available again**, from the first root shell after
   the restore: the end of the measured interval.

```bash
date -u +%Y-%m-%dT%H:%M:%SZ
journalctl --list-boots | tail -n 2
```

### Post-condition

The restored host holds the expected data, and the reboot gate passed on it.
The restore replaced the shell of step 1, so the same values are typed again
here and the fresh readings are compared with the recorded ones:

```bash
. /opt/gremion/lib/common.sh && load_env /opt/gremion/etc/env/state.env
cd /opt/gremion/current
env_file="/opt/gremion/etc/env/<project>.env"; svc="<service>"; file="<container path>"   # as in step 1
pg="postgres"; db="<database>"; sql="<query with a one-value answer>"                      # as in step 1
{ docker compose --env-file "$env_file" exec -T "$svc" sha256sum "$file"
  docker compose --env-file /opt/gremion/etc/env/state.env exec -T "$pg" \
    psql -U postgres -d "$db" -tAc "$sql"; } | diff /root/drill-expected.txt -   # no output: file and row unchanged
test -s /root/drill-expected.txt && wc -l < /root/drill-expected.txt             # 2: the comparison had something to compare
systemctl show gremion-verify.service -p Result --value                          # success
jq -r '.ts, .ok' /opt/gremion/runtime/last-verify.json                           # after the restore, true
host="$(grep -vE '^[[:space:]]*(#|$)' /opt/gremion/etc/tenant-hosts.txt | head -n 1)"
curl -s -o /dev/null -w '%{http_code}\n' "https://${host}/api/health"            # 200
```

The dated result, with the wall-clock time from step 3 to step 4, is published
(TRD-174) and recorded as described in [run-record.md](run-record.md).

## Arm B — the platform backup into a non-production stack

This is the timed-restore half of the one backup verification (TRD-170,
[backup.md](backup.md) step 4). `gremion-restore-into` restores the databases,
volumes and buckets of a restic snapshot into a different stack, neuters it
(every SMTP host pointed at a null sink, the publish tokens blanked) and proves
the restore by content: one real uploaded file by checksum and one database row
by value (E12). It prints `RESTORE-PROOF:` and, with `--rto`, `RTO-SECONDS=`.

- Wall-clock budget: one working day from step 1 to the asserted post-condition (PRD-PLAT-005)

### Preconditions

- A non-production unit: a host (or a second root) whose
  `/opt/gremion/etc/env/state.env` has `STACK=staging`, an empty
  `TRAEFIK_CERT_RESOLVER` and `GREMION_PRODUCTION_STACK=none`; the program
  refuses anything else.
- Its `RESTIC_REPOSITORY` and `RESTIC_PASSWORD` reach the repository that holds
  the verification snapshot of [backup.md](backup.md), step 2.
- Its `/opt/gremion/current` is the release tree of the same tag.
- The proof values were recorded on the production host at backup time. The
  proof row is a kernel database on the state project's `postgres`:
  `gremion-restore-into` proves rows there only. A dump of a module's own
  `<id>-postgres` server (or any other service server, staged as
  `<service>__<database>.sql.gz`) is restored through
  `scripts/backup/restore-module-db.sh` of the same release tree, into that
  service of the target project. Before the first drop the program requires the
  helper in the release tree and every needed service to be a running
  `org.gremion.postgres` container of the target compose project, else it stops
  with `BLOCKED:` (exit 3), names the helper or the service and restores nothing.
  The helper terminates the sessions, drops and recreates the database, loads
  the dump in one transaction (a failed load leaves an empty database, the helper
  says so and exits 1) and proves the result by reading the restored database
  (more than zero tables). Every role the dump names (object owners, grantees and
  the roles of row-level-security policies) must exist on that server. A module
  server creates only its own superuser at first start; the owner, app and purger
  roles of a tenant database come from provisioning that tenant and its modules,
  so a stack that does not carry those tenants yet stops on `BLOCKED:`.
  The database itself must already exist on that server: the dump carries no
  `CREATE DATABASE`, so its owner, its encoding, collation, ctype and locale
  provider (the `synapse` database is created from template0 with locale C and
  Synapse's boot check refuses any other), its lock-down (the database-level ACL
  that keeps `PUBLIC` out and lets only the module's app role connect, and that a
  Karenz block takes away) and its `ALTER DATABASE` / `ALTER ROLE ... IN DATABASE`
  settings (timezone) are not in the file. The helper reads those from the
  existing database before the drop, recreates it from template0 with the same
  owner, encoding, collation, ctype and locale provider, puts the ACL and the
  settings back, and reads them again after the load: a difference fails the run.
  A database that does not exist, or a setting or locale provider it cannot write
  back faithfully, is `BLOCKED:` before anything is dropped. The connection
  limit, the allow-connections flag and the tablespace of the database are not
  carried.
  A fresh target is therefore not restored in one run from nothing: the helper
  never creates a database (it would have to invent the owner, the lock-down and
  the locale), and the pre-flight refuses the whole run, before the kernel dumps
  are restored, while one module database of the snapshot is missing on the
  target. Prepare the target first: provision the same tenants and modules on the
  non-production unit ([tenant-lifecycle.md](../../runbooks/tenant-lifecycle.md))
  so that every database below exists with its roles, then compare the two lists
  before the run:

  ```bash
  # the module-server databases the snapshot holds: <service>__<database>.sql.gz
  restic ls latest | grep -E '/[^/]+__[^/]+\.sql\.gz$'
  # the databases each running server of the target already has
  docker ps --filter label=org.gremion.postgres --filter label=com.docker.compose.project=staging-state \
    --format '{{.Names}} {{.Label "com.docker.compose.service"}}' | while read -r c svc; do
    docker exec "$c" sh -c 'psql -U "$POSTGRES_USER" -d postgres -tAc "SELECT datname FROM pg_database WHERE NOT datistemplate"' \
      | sed "s/^/${svc}__/"
  done
  ```

  Every `<service>__<database>` of the first list that the second does not show
  has to be provisioned before the run; whatever gap is left, the run names the
  first one (`BLOCKED:`, the service and the database or the role) and restores
  nothing. This order, and whether the kernel dumps restored afterwards leave the
  provisioned tenants intact, are part of the timed drill on the host, which is
  still owed.
  Before the first drop `gremion-restore-into` also asks the helper to check
  every such dump (`--check`: names, dump and roles against the live server,
  nothing changed), so a missing role refuses the whole run instead of stopping
  it after earlier databases were replaced.
  `gremion-backup` stages every non-template database of every server. Two kinds
  of dump therefore hold nothing to restore and are skipped and announced, not
  counted and without needing their server: the maintenance database `postgres`
  of each server, and the empty database the Postgres image creates under the
  name of `POSTGRES_USER` on a server whose `POSTGRES_DB` is unset (for example
  `board`, `calendar`, `messaging`). The module servers keep their data in
  per-tenant databases (`t_<hex>__<module>`) and Synapse in `synapse`. A dump of
  the maintenance database that holds content is `BLOCKED:` (it cannot be dropped
  and recreated), and so is a module dump that holds objects but no table. A staged
  dump that is not valid gzip is `BLOCKED:` whatever its name. All of these, and
  a check that every service and database name fits the identifier pattern the
  helper accepts, run before the first drop. The proof row stays a kernel
  database. The timed drill of the module path on the host is still owed.

### Steps

1. **Record the proof values on the production host**, before backup.md's step 2.

```bash
cd /opt/gremion/current
env_file="/opt/gremion/etc/env/<project>.env"; svc="<service>"; file="<container path>"
db="<database>"; sql="<query with a one-value answer>"
docker compose --env-file "$env_file" exec -T "$svc" sha256sum "$file"
docker compose --env-file /opt/gremion/etc/env/state.env exec -T postgres psql -U postgres -d "$db" -tAc "$sql"
```

2. **Restore into the non-production stack, timed**, on the non-production unit,
   with the two values printed in step 1 as `sha` and `want`.

```bash
sudo -u gremion /opt/gremion/bin/gremion-restore-into --stack staging --snapshot latest --rto \
  --proof-file "${file}:${sha}" --proof-row "db=${db}" "sql=${sql}" "want=${want}" \
  --proof-file-service "$svc"
```

### Post-condition

On the non-production unit: the restore proved itself by content, it was timed,
and the restored stack sends no mail. The mail reading is scoped to the restored
stack (`staging`, the `STACK` of the precondition; its compose projects are
`staging-<project>`), so a production container on a shared host is never
listed. It is counted, so an empty list is not a pass, and an exec that fails
prints `EXEC-FAILED` instead of vanishing:

```bash
jq -e '.ok == true and .stack == "staging" and .proofs.files >= 1 and .proofs.rows >= 1 and .proofs.acme == true' \
  /opt/gremion/runtime/last-restore.json
jq -r '.rtoSeconds' /opt/gremion/runtime/last-restore.json                       # the timed restore, in seconds
docker ps --format '{{.Label "com.docker.compose.project"}} {{.Names}}' | awk '$1 ~ /^staging-/' | wc -l   # > 0: the restored stack runs
for c in $(docker ps --format '{{.Label "com.docker.compose.project"}} {{.Names}}' | awk '$1 ~ /^staging-/ {print $2}'); do
  v="$(docker exec "$c" sh -c 'printenv SMTP_HOST || true' 2>&1)" || v="EXEC-FAILED ${v}"; printf '%s SMTP_HOST=%s\n' "$c" "${v:-<unset>}"
done   # one line per staging container; every mail-capable service shows the null sink; no line says EXEC-FAILED
```

## Arm C — the reboot measurement (TRD-180)

After a full host reboot: the time from boot to every always-on service healthy,
and to a member signing in, measured and published before the first paid
offer. The runner is TASK-123. With no backup running in the pilot this is the
only recovery figure a council can weigh (R15-1).

- Wall-clock budget: one working day for the session; the figure itself is measured and recorded, not bounded.

### Preconditions

- [install.md](install.md) passed; `gremion-verify.service` (the reboot gate) is
  enabled, and its output goes to `logs/reboot-gate.log`.
- A machine outside the hosting provider runs the off-host probe.
- A member of the pilot customer is ready to sign in when asked.
- [A] TRD-180 also wants the operator's fallback page shown throughout. While
  the host itself reboots, nothing on it can serve that page; where it is served
  from is TASK-123's to settle. Until then this arm records what can be
  observed: the boot, the gate's pass, the first sign-in and the off-host probe.

### Steps

1. **Start the off-host probe**, on the machine outside the provider: one line
   every 5 seconds, until step 5.

```bash
host="<tenant host>"
while :; do
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    "$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 "https://${host}/api/health")"
  sleep 5
done >> probe.log
```

2. **Reboot the host**, recording the boot it leaves and the time.

```bash
journalctl --list-boots | tail -n 1
date -u +%Y-%m-%dT%H:%M:%SZ
systemctl reboot
```

3. **Read the boot and the gate's pass**, from the first root shell after the
   reboot.

```bash
journalctl --list-boots | tail -n 2                  # a new boot
uptime -s                                            # the boot time
systemctl show gremion-verify.service -p ExecMainExitTimestamp -p Result
grep -E 'REBOOT-GATE: verify=pass restarted=[01]' /opt/gremion/logs/reboot-gate.log | tail -n 1
```

4. **Have a member sign in**, in a browser, then read the sign-in from the
   identity provider.

```bash
. /opt/gremion/lib/common.sh && load_env /opt/gremion/etc/env/state.env
kc="$(cd /opt/gremion/current && docker compose --env-file /opt/gremion/etc/env/state.env ps -q keycloak)"
KC_CLI_PASSWORD="$KEYCLOAK_ADMIN_PASSWORD" docker exec -e KC_CLI_PASSWORD "$kc" /opt/keycloak/bin/kcadm.sh config credentials \
  --server http://127.0.0.1:8080/auth --realm master --user "$KEYCLOAK_ADMIN"
docker exec "$kc" /opt/keycloak/bin/kcadm.sh get events -r "<customer realm>" -q type=LOGIN -q max=1
docker exec "$kc" rm -f /opt/keycloak/.keycloak/kcadm.config
```

The password reaches kcadm through `KC_CLI_PASSWORD`, handed to `docker exec` by
name, so no command line carries it; the `--server` URL ends in Keycloak's
relative path `/auth`, and the last command removes the token kcadm cached in
the container.

5. **Stop the probe** and read its first answer after the reboot, on the
   off-host machine.

```bash
awk '$2 != 200' probe.log | head -n 1                # the first failed probe: the outage begins
awk -v t="<reboot time>" '$1 > t && $2 == 200' probe.log | head -n 1    # the first good probe after it
```

### Post-condition

The host came back on its own, the reboot gate (not a person) re-verified it,
and the three figures (boot to gate pass, boot to the first good probe, boot to
the first sign-in) are recorded:

```bash
boot="$(date -d "$(uptime -s)" +%s)"
jq -e --argjson boot "$boot" '.ok == true and ((.ts | fromdateiso8601) > $boot)' \
  /opt/gremion/runtime/last-verify.json
grep -E 'REBOOT-GATE: verify=pass restarted=[01]' /opt/gremion/logs/reboot-gate.log | tail -n 1
host="$(grep -vE '^[[:space:]]*(#|$)' /opt/gremion/etc/tenant-hosts.txt | head -n 1)"
curl -s -o /dev/null -w '%{http_code}\n' "https://${host}/api/health"            # 200
docker inspect --format '{{.Name}} {{.State.StartedAt}} {{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' \
  $(docker ps -q)                                                              # every line: started after the boot, healthy
```

A `last-verify.json` older than the boot means the gate did not run, however
green the file reads.

## Pending: tenant-export restore on a clean host

PENDING TASK-119 (`services/kernel-api/export/`): restoring one customer's tenant export on a clean host, by a person who is not the vendor, once per release (PRD-OPS-001, FLOW-OPS-006).

The export unit is the customer with all its bodies, never a single body
(R18-1). The mechanism does not exist yet and is gated at the first paid offer
(R22-13); this arm is written when it lands. Until then no council holds an
export of its data, and both Beschluss texts say so.

## Changelog

- 2.0.0 (2026-12-06, amended in place; the version is unchanged because the README table is edited separately): arm B's preconditions describe the per-module restore (`scripts/backup/restore-module-db.sh`) in place of the `BLOCKED:` on a module server's dump; the helper carries a database's owner, encoding, collation, locale, ACL and settings across the drop and recreate and refuses (`BLOCKED:`) a database that does not exist, and the fresh-target preparation is spelled out; the timed drill on the host is still owed.
- 2.0.0 (2026-09-30): R29-MAIN-DEFECTS (R29-MD-A). Arm B's post-condition lists only the restored stack's (`staging-*`) containers, counts them, and prints one `SMTP_HOST` line per container with `EXEC-FAILED` for an exec that failed, instead of an unscoped loop whose silenced errors let an empty or failing list pass. Arm C's sign-in read passes the Keycloak admin password as `KC_CLI_PASSWORD` by name (no `--password` on a command line), uses `--server` with the `/auth` relative path and removes kcadm's cached token. Major: post-conditions and a step changed (Q9).
- 1.0.0 (2026-09-27): first version (TASK-037).
