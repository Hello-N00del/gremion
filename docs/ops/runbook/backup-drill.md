# Backup drill: verify the stored snapshot, restore it, record it

- Version: 1.0.0
- Wall-clock budget: one working day, from step 1 to the asserted post-condition (PRD-PLAT-005)
- Implements: TRD-170 and TRD-174 in their pilot form (R15-1), TASK-089b; it joins [backup.md](backup.md) step 3 and [restore.md](restore.md) arm B into one dated record
- First run: owed. The drill runs on the host, on the rebuilt installation before any council data exists, and **has not been run**: this page holds the procedure and an empty record template, never a dated record
- Restore half: **BLOCKED today**, see [The restore half stops at BLOCKED today](#the-restore-half-stops-at-blocked-today). Steps 1 and 2 (verify) can run now; steps 3 and 4 record the stop until the tenant databases on the kernel server have a restore path (owed under TASK-089)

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
   values recorded in arm B, step 1. **Today this ends in `BLOCKED:` (exit 3)
   before anything is restored**, see the section after the post-condition; keep
   the `BLOCKED:` line for the record.

```bash
grep -E '^(STACK|TRAEFIK_CERT_RESOLVER)=' /opt/gremion/etc/env/state.env
sudo -u gremion /opt/gremion/bin/gremion-restore-into --stack staging --snapshot "$snap" --rto \
  --proof-file "${file}:${sha}" --proof-row "db=${db}" "sql=${sql}" "want=${want}" \
  --proof-file-service "$svc"
```

4. **Read the restore record.** `gremion-restore-into` writes
   `runtime/last-restore.json` on every outcome; its `rtoSeconds` is the timed
   restore and its `proofs` are the file, row and certificate proofs by content.
   While the restore is BLOCKED, `ok` is `false`, `exit` is `3` and the proofs
   are zero: that is the finding to record, not a fault of the unit.

```bash
jq '{ts, ok, exit, stack, snapshot, rtoSeconds, artefacts, proofs}' /opt/gremion/runtime/last-restore.json
```

5. **Write the drill record** from the template below, in the deployment's
   private annex ([run-record.md](run-record.md)), never in this repository.

```bash
date -u +%Y-%m-%dT%H:%M:%SZ
```

## Post-condition

The verify half is reachable today; the restore half is not, and says so. On the
host that holds the repository, the stored snapshot is complete and was verified
against the running system:

```bash
jq -e '.ok == true and (.missing | length) == 0 and (.unexpected | length) == 0 and (.failures | length) == 0' \
  /opt/gremion/runtime/last-backup-verify.json
jq -e '.ok == true and .artefacts.databases > 0' /opt/gremion/runtime/last-backup.json
```

On the non-production unit, while the restore is BLOCKED, the record says
exactly that and nothing was restored (this is the passing reading of the
restore half today; it is **not** a passed restore, and no RTO exists):

```bash
jq -e '.ok == false and .exit == 3 and .artefacts.databases == 0 and .rtoSeconds != null' \
  /opt/gremion/runtime/last-restore.json
```

Once those tenant databases have a restore path, the restore of that same snapshot
must prove itself by content and be timed, and this replaces the reading above:

```bash
jq -e '.ok == true and .rtoSeconds != null and .proofs.files >= 1 and .proofs.rows >= 1 and .proofs.acme == true' \
  /opt/gremion/runtime/last-restore.json
```

## The restore half stops at BLOCKED today

`gremion-backup` stages a dump for every database of every running PostgreSQL
server, so a snapshot the verifier passes always holds `postgres__postgres.sql.gz`
(the kernel server's maintenance database), one `postgres__<database>.sql.gz` per
tenant database on that server, and one `<service>__<database>.sql.gz` per module
server database, next to the kernel's `keycloak`, `gremion` and `control` dumps.
`gremion-restore-into` skips and announces the empty maintenance databases, and it
restores a module or service server's dump through
`scripts/backup/restore-module-db.sh`. A dump of the kernel server goes through the
release's `scripts/restore.sh`, which has arms for the three kernel databases only.
`gremion-restore-into` resolves every dump before it drops the first database and
stops with `BLOCKED:` (exit 3), naming the first dump it cannot target, so **no
snapshot that holds a `postgres__<database>.sql.gz` of a tenant can be restored
through arm B today**: arm B's proofs and the post-condition `.ok == true` of
[restore.md](restore.md) are out of reach, and so is an RTO. Nothing is restored
or dropped when it stops. The restore half becomes reachable when the release's
restore path can address every database a snapshot holds (owed under TASK-089,
`scripts/backup/`); this page, its post-condition and its test change then.

## The drill record

One record per drill, dated, filed in the annex. This template is the shape; a
filled one is never committed here.

```text
drill date (UTC):
snapshot id (the full id from step 2):
verify result: ok, expected / found / missing / unexpected counts, bytes
restore: ok, stack restored into, RTO seconds (rtoSeconds in last-restore.json); while BLOCKED, the BLOCKED line verbatim and exit 3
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
- any database restored by `gremion-restore-into` while the snapshot holds a tenant
  database of the kernel server: it stops with `BLOCKED:` before the first restore,
  because `scripts/restore.sh` has no arm for that dump, so the kernel's three and
  the module servers' databases are not restored either, and for all of them the
  drill proves the dump is stored and a complete gzip stream, not that it restores
  (owed under TASK-089, `scripts/backup/`);
- the contents of a dump beyond its gzip stream: a stream can decompress and
  still hold the wrong rows; arm B's proof row is the only content check;
- the app tier's external volumes (for example the Traefik certificate volume
  `<stack>_traefik_acme`): `gremion-backup` archives them, but the verifier asks
  only for the archive of every volume the state and mail projects label, so
  their presence in the snapshot is not asserted; nor are the directories under
  `etc/` and `data/`;
- the repository's data beyond the 5% subset `restic check` read.

## Changelog

- 1.0.0 (2026-12-06): first version (TASK-089b). The drill is owed; no run is recorded. The restore half is documented as BLOCKED until the release restore path addresses every dumped database.
