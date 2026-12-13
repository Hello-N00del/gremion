# Backup drill: verify the stored snapshot, restore it, record it

- Version: 1.0.0
- Wall-clock budget: one working day, from step 1 to the asserted post-condition (PRD-PLAT-005)
- Implements: TRD-170 and TRD-174 in their pilot form (R15-1), TASK-089b; it joins [backup.md](backup.md) step 3 and [restore.md](restore.md) arm B into one dated record
- First run: owed. The drill runs on the host, on the rebuilt installation before any council data exists, and **has not been run**: this page holds the procedure and an empty record template, never a dated record
- Restore half: `gremion-restore-into` has a restore path for every database a snapshot holds (the kernel server's per-customer and platform databases go through the per-module helper), but nothing here has been run on the host. A target without the tenants provisioned still stops with `BLOCKED:`, see [What the restore half needs](#what-the-restore-half-needs). Steps 1 and 2 (verify) and steps 3 and 4 (restore) can run once the target is prepared

backup.md step 3 used to be a look at `restic ls latest | grep sql.gz`, and
`gremion-backup` checks coverage only inside its own run, from the staging tree
it has just written. Neither reads back what the repository really holds.
`gremion-backup-verify` does: it enumerates the running PostgreSQL servers and
their databases from the running system, as `gremion-backup` does, and asserts
that one chosen snapshot carries the matching dump of each, a complete non-empty
gzip stream per dump, the volume archives of the state and mail projects, no
`buckets/` tree, and that `runtime/last-backup.json` says `ok` and is recent. It
is read-only toward the host and the repository, and it writes
`runtime/last-backup-verify.json` on every outcome, a failed one included.

The verifier compares the snapshot with the system **as it runs now**. A database
created after the backup reads as missing, which is true, so run the drill right
after the backup it checks.

## Preconditions

- [backup.md](backup.md) preconditions hold: the state project and the serving
  colour are up, `BACKUP_POSTGRES_SERVICES`, `RESTIC_REPOSITORY` and
  `RESTIC_PASSWORD` are set in `/opt/gremion/etc/env/state.env`, and the remote
  answers for the one backup run.
- A snapshot taken by [backup.md](backup.md) step 2 less than a day ago. The
  verifier refuses a `runtime/last-backup.json` older than
  `BACKUP_VERIFY_MAX_AGE_HOURS` (default 26) or one that says `ok: false`.
- A non-production unit is ready for [restore.md](restore.md), arm B, with its
  proof values recorded on the production host before the backup (arm B, step 1:
  that step runs on the production host ahead of the backup, it is not a step of
  this drill).
- The program is installed beside the other host programs:
  `/opt/gremion/bin/gremion-backup-verify`.

## Steps

1. **Check the stored snapshot against the running system.** Run it as the
   deploy user, with a 5% read of the repository's data on top of the structure
   checks. It prints one `BACKUP-VERIFY:` line; exit 1 names every missing and
   every unexpected dump, exit 3 means the repository could not be read.

```bash
sudo -u gremion /opt/gremion/bin/gremion-backup-verify --snapshot latest --read-data-subset 5%
jq '{ts, ok, snapshot, missing, unexpected, bytes, failures}' /opt/gremion/runtime/last-backup-verify.json
```

2. **Name the snapshot the drill uses.** The full id the verifier resolved
   `latest` to is the one restore.md arm B restores, so the record never says
   "latest".

```bash
snap="$(jq -r '.snapshot' /opt/gremion/runtime/last-backup-verify.json)"
printf 'snapshot id: %s\n' "$snap"
jq '{expected: (.expected | length), found: (.found | length)}' /opt/gremion/runtime/last-backup-verify.json
```

3. **Restore that snapshot, timed, into the non-production unit.** On that unit,
   confirm it is not the production stack, then run [restore.md](restore.md),
   arm B, step 2, with `--snapshot "$snap"` instead of `latest` and the proof
   values recorded in arm B, step 1. On a target that does not carry the
   snapshot's tenants and their roles yet, it ends in `BLOCKED:` (exit 3) before
   anything is restored, see the section after the post-condition; keep the
   `BLOCKED:` line for the record.

```bash
grep -E '^(STACK|TRAEFIK_CERT_RESOLVER)=' /opt/gremion/etc/env/state.env
sudo -u gremion /opt/gremion/bin/gremion-restore-into --stack staging --snapshot "$snap" --rto \
  --proof-file "${file}:${sha}" --proof-row "db=${db}" "sql=${sql}" "want=${want}" \
  --proof-file-service "$svc"
```

4. **Read the restore record.** `gremion-restore-into` writes
   `runtime/last-restore.json` on every outcome; its `rtoSeconds` is the timed
   restore and its `proofs` are the file, row and certificate proofs by content.
   A restore that stops on `BLOCKED:` leaves `ok` `false`, `exit` `3` and the
   proofs at zero: that is the finding to record, not a fault of the unit.

```bash
jq '{ts, ok, exit, stack, snapshot, rtoSeconds, artefacts, proofs}' /opt/gremion/runtime/last-restore.json
```

5. **Write the drill record** from the template below, in the deployment's
   private annex ([run-record.md](run-record.md)), never in this repository.

```bash
date -u +%Y-%m-%dT%H:%M:%SZ
```

## Post-condition

On the host that holds the repository, the stored snapshot is complete and was
verified against the running system:

```bash
jq -e '.ok == true and (.missing | length) == 0 and (.unexpected | length) == 0 and (.failures | length) == 0' \
  /opt/gremion/runtime/last-backup-verify.json
jq -e '.ok == true and .artefacts.databases > 0' /opt/gremion/runtime/last-backup.json
```

On the non-production unit, the restore of that same snapshot must prove itself
by content and be timed:

```bash
jq -e '.ok == true and .rtoSeconds != null and .proofs.files >= 1 and .proofs.rows >= 1 and .proofs.acme == true' \
  /opt/gremion/runtime/last-restore.json
```

## What the restore half needs

`gremion-backup` stages a dump for every database of every running PostgreSQL
server, so a snapshot the verifier passes always holds `postgres__postgres.sql.gz`
(the kernel server's maintenance database), `postgres__gremion_platform.sql.gz`,
one `postgres__t_<hex32>__kernel.sql.gz` per customer on that server, and one
`<service>__<database>.sql.gz` per module server database, next to the kernel's
`keycloak`, `gremion` and `control` dumps. `gremion-restore-into` skips and
announces the empty maintenance databases, restores the three kernel databases
through the release's `scripts/restore.sh` (which has arms for those three only),
and restores every other dump through `scripts/backup/restore-module-db.sh`.
It resolves and checks every dump before it drops the first database. The helper
never creates a database or a role, so the target must already carry every
tenant and module database of the snapshot, with the roles the dumps name
([restore.md](restore.md), arm B, preconditions); where one is missing the run
stops with `BLOCKED:` (exit 3), names the first, and nothing is restored or
dropped. A snapshot cannot be restored onto a bare stack in one run. The helper
was run once by hand on a throwaway server ([restore.md](restore.md) says what
that covered); the drill on the host is the first timed run.

## The drill record

One record per drill, dated, filed in the annex. This template is the shape; a
filled one is never committed here.

```text
drill date (UTC):
snapshot id (the full id from step 2):
verify result: ok, expected / found / missing / unexpected counts, bytes
restore: ok, stack restored into, RTO seconds (rtoSeconds in last-restore.json); if it stopped, the BLOCKED line verbatim and exit 3
proofs (from last-restore.json): files (count), rows (count), acme (true or false)
done by (a pseudonymous id, never a name, R12-11):
what was NOT covered (see below, plus anything this run skipped):
provider-product step (backup.md step 5, restore.md arm A): switched off yes or no, time, the panel's own confirmation:
procedure version: backup-drill.md@1.0.0 + commit
```

## What the drill does not cover

Say so in the record. None of these is proven by a passing drill:

- the provider's own host backup: that is [restore.md](restore.md) arm A and
  [backup.md](backup.md) step 5, a step at the provider's panel;
- the off-site copy: `gremion-backup-verify` reads the repository named by
  `RESTIC_REPOSITORY`, not the mirror at the remote;
- a restore onto a bare stack: the helper restores into databases that already
  exist, so a target without the snapshot's tenants provisioned stops on
  `BLOCKED:` before the first restore and the drill then proves only that the
  dumps are stored and complete gzip streams, not that they restore;
- a tenant's login after the restore: a role's password is in no dump, so whether
  the app role's password on the target matches the secret file restored from the
  snapshot is not proven by arm B's proofs;
- the contents of a dump beyond its gzip stream: a stream can decompress and
  still hold the wrong rows; arm B's proof row is the only content check;
- the app tier's external volumes (for example the Traefik certificate volume
  `<stack>_traefik_acme`): `gremion-backup` archives them, but the verifier asks
  only for the archive of every volume the state and mail projects label, so
  their presence in the snapshot is not asserted; nor are the directories under
  `etc/` and `data/`;
- the repository's data beyond the 5% subset `restic check` read.

## Changelog

- 1.0.0 (2026-12-12, amended in place; the version is unchanged because the README table is edited separately): the restore half is no longer documented as blocked on the kernel server's tenant databases: `gremion-restore-into` restores them and `gremion_platform` through the per-module helper. The drill is still owed on the host.
- 1.0.0 (2026-12-06): first version (TASK-089b). The drill is owed; no run is recorded. The restore half is documented as BLOCKED until the release restore path addresses every dumped database.
