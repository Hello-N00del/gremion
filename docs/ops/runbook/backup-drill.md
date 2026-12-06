# Backup drill: verify the stored snapshot, restore it, record it

- Version: 1.0.0
- Wall-clock budget: one working day, from step 1 to the asserted post-condition (PRD-PLAT-005)
- Implements: TRD-170 and TRD-174 in their pilot form (R15-1), TASK-089b; it joins [backup.md](backup.md) step 3 and [restore.md](restore.md) arm B into one dated record
- First run: owed. The drill runs on the host, on the rebuilt installation before any council data exists, and **has not been run**: this page holds the procedure and an empty record template, never a dated record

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
  proof values recorded on the production host before the backup.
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
   confirm it is not the production stack, then follow [restore.md](restore.md),
   arm B, steps 1 and 2, with `--snapshot "$snap"` instead of `latest`.

```bash
grep -E '^(STACK|TRAEFIK_CERT_RESOLVER)=' /opt/gremion/etc/env/state.env
```

4. **Read the restore record.** `gremion-restore-into` writes
   `runtime/last-restore.json`; its `rtoSeconds` is the timed restore and its
   `proofs` are the file, row and certificate proofs by content.

```bash
jq '{ts, ok, stack, snapshot, rtoSeconds, artefacts, proofs}' /opt/gremion/runtime/last-restore.json
```

5. **Write the drill record** from the template below, in the deployment's
   private annex ([run-record.md](run-record.md)), never in this repository.

```bash
date -u +%Y-%m-%dT%H:%M:%SZ
```

## Post-condition

Both halves of the drill read as passed on the hosts that ran them. On the host
that holds the repository, the stored snapshot is complete and was verified
against the running system:

```bash
jq -e '.ok == true and (.missing | length) == 0 and (.unexpected | length) == 0 and (.failures | length) == 0' \
  /opt/gremion/runtime/last-backup-verify.json
jq -e '.ok == true and .artefacts.databases > 0' /opt/gremion/runtime/last-backup.json
```

On the non-production unit, the restore of that same snapshot proved itself by
content and was timed:

```bash
jq -e '.ok == true and .rtoSeconds != null and .proofs.files >= 1 and .proofs.rows >= 1' \
  /opt/gremion/runtime/last-restore.json
```

## The drill record

One record per drill, dated, filed in the annex. This template is the shape; a
filled one is never committed here.

```text
drill date (UTC):
snapshot id (the full id from step 2):
verify result: ok, expected / found / missing / unexpected counts, bytes
restore: ok, stack restored into, RTO seconds (rtoSeconds in last-restore.json)
proofs (counts from last-restore.json): files, rows, acme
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
- module databases restored by `gremion-restore-into`: it restores into the
  kernel's `postgres` only and stops with `BLOCKED:` on a module server's dump,
  so for those the drill proves the dump is stored and a complete gzip stream,
  not that it restores (PENDING TASK-089, `scripts/backup/`);
- the contents of a dump beyond its gzip stream: a stream can decompress and
  still hold the wrong rows; arm B's proof row is the only content check;
- the app tier's external config volumes, which no compose project labels (the
  verifier asks for the archive of every volume the state and mail projects
  label), and the directories under `etc/` and `data/`;
- the repository's data beyond the 5% subset `restic check` read.

## Changelog

- 1.0.0 (2026-12-06): first version (TASK-089b). The drill is owed; no run is recorded.
