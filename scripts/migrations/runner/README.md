# scripts/migrations/runner: expand/contract and the pre-migration dump (TASK-075)

Two guarantees, TRD-361 and TRD-206:

1. **The serving colour survives the next release's migrations.** During a
   blue/green release the new colour's migrations run while the old colour
   still serves. A migration that would break the old colour is refused before
   merge by the required `expand-contract` verify suite
   (`node scripts/verify/verify.mjs --only expand-contract`). verify runs it
   as its own process (`suite-cli.mjs`, last stdout line
   `EXPAND-CONTRACT-SUITE <json>`), never by importing `suite.mjs`: a copy of
   `scripts/verify` must load alone.
2. **One dump before DDL, deleted after the switch.** Before a schema migration
   is applied, one dump of the database it alters is taken. It is deleted, and
   the deletion logged, only once the blue/green switch shipping the migration
   has succeeded.

## The phase header

The first line of every new migration file:

```sql
-- gremion:phase expand            -- additive only; the old colour keeps working
-- gremion:phase migrate           -- data moves, after the tenant context is set
-- gremion:phase contract          -- removes what an older release still read
-- gremion:contract-after dist-vX.Y.Z   (contract only)
-- gremion:manual-dump <runbook step>   (unadopted and module-upgrade chains, see below)
```

Files locked before the header existed are never re-hashed to gain one: their
phase comes from `expand-contract-baseline.json` (written once at the TASK-075
merge; its digest is pinned in `suite.mjs`, like `legacyFloor`; every entry
must still hash to `applied.lock.json`, else `LOCKED_FILE_CHANGED`). A file
with neither a header nor a baseline entry is `PHASE_MISSING`: the runner
refuses it before any hook, dump or DDL.

The runtime reads the baseline from `packages/tenant-store/src/phase-baseline.ts`
(`PINNED_BASELINE`: the baseline joined with the lock's sha256), because the
tenant-create image that runs `migratePlatform` and `enableModule` (the
`gremion-ui/Dockerfile` builder stage) carries `packages/*` and the module
migration dirs but never `scripts/`. It is generated, never edited:
`node scripts/migrations/runner/baseline.mjs --write-pinned`. The suite
checks it byte for byte against its rendering from the two files and names
that command when it drifts.

## Waivers (`lint-waivers.json`)

The baseline maps only files locked before the header existed and is never
edited. A file that is locked, carries its header, yet trips the expand lint
(platform 0009 / 0010: SECURITY DEFINER functions, `REVOKE .. FROM PUBLIC`,
`OR REPLACE`, no `lock_timeout`) gets a **waiver** instead: one entry per file
naming the chain, file, its sha256 (must equal `applied.lock.json`), the rules
waived (only `WAIVABLE_RULES` in `suite.mjs`) and a reason of at least 40
characters. The suite fails on a waiver whose file is unlocked, edited, absent,
in the baseline, or whose waived rule no longer fires (stale). Fix a new file
while it is still unlocked rather than waiving it. A file another branch adds
(e.g. platform 0011) adds its own waiver entry with its own sha256 in that
branch.

A trigger or an index on an existing table (`trigger-on-existing-table`,
`index-on-existing-table`) is waivable since the user management migrations
(kernel-api 0006 to 0009, kernel-data 0068 and 0069). The reason must say which
lock the statement takes and what the colour that is still serving notices.
Row security and a policy on an existing table (`rls-on-existing-table`,
`policy-on-existing-table`) are waivable under the same two conditions
(kernel-data 0071). The reason must also say which rows the colour that is
still serving gets back afterwards.
Continuous deployment does not upgrade to a release with a new waiver on its
own: it holds it as `waived_migration` and the release goes out by a hand
upgrade.

## What each phase may contain (`lint.mjs`)

A dependency-free, fail-closed allow-list (Q6, TRD-444). Anything it cannot
parse fails, naming the file, the statement number and the rule.

- **expand** (bounded by SCHEMA section 0.10): `CREATE TABLE` / `SCHEMA`;
  `CREATE INDEX` (not `CONCURRENTLY`, Q5), `CREATE TRIGGER`,
  `ENABLE|FORCE ROW LEVEL SECURITY`, `CREATE POLICY`, `INSERT` only on a table
  the same file creates; `CREATE FUNCTION` / `VIEW` of a new name (no
  `OR REPLACE`); `ADD COLUMN` nullable, or with a literal, `now()` or
  `CURRENT_TIMESTAMP` default; `ADD CONSTRAINT .. CHECK (..) NOT VALID`;
  `ADD CONSTRAINT <name> FOREIGN KEY .. REFERENCES <t> .. NOT VALID` only
  when `<t>` is a table the same file creates (TASK-044: no existing row is
  read, and the serving colour neither locks nor reads a table that did not
  exist; any other `FOREIGN KEY` is refused); `VALIDATE CONSTRAINT`;
  `COMMENT`; `GRANT`; `SET [LOCAL] lock_timeout`. Every file sets
  `lock_timeout` (SCHEMA:4784). A `CREATE FUNCTION`/`VIEW` name is compared
  schema-qualified (TASK-044: `ops.touch_row` is new beside `plt.touch_row`;
  an unqualified name still collides with any earlier routine of that name).
- **migrate**: `UPDATE` / `INSERT` only after a statement that sets the tenant
  context (`set_config(.., true)` or `SET LOCAL` of the tenant-store GUC).
  Whether a migrate file is **batched** is a database-lens review item: the
  lint does not claim it.
- **contract**: passes only with `-- gremion:contract-after dist-vX.Y.Z` naming
  the NEWEST `dist-v*` tag reachable from HEAD, a tag that does not contain the
  file, and with no `git grep -w` hit for any dropped or tightened identifier in
  that tag's tree outside migration dirs and fixtures. **There is no `dist-v*`
  tag yet, so every contract file fails until the first release is tagged.**

## Which runner takes the dump (`chain-runners.json`)

It covers `ranges.json` exactly (the suite fails on a gap, an extra chain or an
unknown class). Five classes:

| class | chains | who dumps |
|---|---|---|
| `tenant-store` | `platform`, `kernel-api` | `platform`: `packages/tenant-store/src/dump/cli.ts migrate --chain <id> --release <R>`: `composePreApply(chainPreApply, dumpHook)`. `kernel-api`: its own migrate runner (`services/kernel-api/src/migrate/migrate.ts`) composes the same `chainPreApply` and dump hook once per customer database |
| `legacy-boot` | `kernel-data`, `control` | `gremion-migration-dump preflight --release <T>` (gremion-deploy step 5) takes the host-side dump when a chain's `dirs[]` gains a file (Q11) |
| `module-upgrade` | `module-calendar`, `module-content`, `module-finance`, `module-publishing`, `module-vault` | the `module-upgrade --all` verb of the tenant-create one-shot (`upgradeModuleDatabase`), applied to the enable-gate database of every customer that has the module enabled, after a host dump set of the same release and before the new colour starts. A leaf-backed module's own databases are migrated by the leaf, not by this verb. A new file still must carry `-- gremion:manual-dump <runbook step>`: gremion-deploy, upgrade.sh and a hand upgrade run no module step and take no module dump |
| `unadopted` | `module-board`, `mail` | nobody: `module-board` has no customer database and `mail` has no chain files; a new file must carry `-- gremion:manual-dump <runbook step>` |
| `fresh-only` | `governance` | applied by the tenant-store runner through `migrateGovernanceDatabase`, only on a database created in the same step: nothing to lose, no dump, no marker. Flips to `tenant-store` together with the `governance-migrate` runner, before any `0002`: the suite refuses a second file in a `fresh-only` chain (TASK-084-a) |

An adopter flips its chain's class. A `module-*` database is created by
`enableModule` (the tenant-store runner; since R29 the board leaf never
migrates, B21). Enabling a module for a customer creates a fresh database,
which has nothing to lose, so `enableModule` passes no dump hook there; an
existing database (a resumed enable or an upgrade) runs `deps.upgradeHooks`.
An enabled database is brought up to date by the `module-upgrade --all` verb
(`tenant-provision-modules.ts`, built on `upgradeModuleDatabase`), so the
calendar, content, finance, publishing and vault chains are `module-upgrade`.
The verb takes no dump itself: it relies on the host's dump set of the same
release, which exists only on the continuous-delivery path. The deploy script,
`upgrade.sh` and a hand upgrade never run it, which is why `module-upgrade`
keeps the `-- gremion:manual-dump` marker (`MANUAL_DUMP_CLASSES` in
`suite.mjs`: `unadopted` and `module-upgrade`). The class is read from the live
tree by the release classifier, so flipping a chain's class is itself a held
change. `init` and phase B record `release_ref` from `GREMION_RELEASE_REF` (the
colour's `IMAGE_TAG`). The suite, `chain-runners.json` and the table above must
name the same five classes (a drift test in `suite.test.mjs`).

## The dump

- `cli.ts migrate` composes the runner's one `preApply` slot as TASK-029's
  `chainPreApply` over `chainFileNames(id)` **first**, then the dump hook. Both
  act once per run, on the first pending file, under the migration lock and
  before the first `BEGIN`. A chain refusal (`LEDGER_NAME_NOT_IN_CHAIN`,
  `BELOW_HIGH_WATER`) therefore takes no dump; nothing pending, no dump.
- `takeDump` writes `<dir>/<release>/<db>.<uuidv7>.dump` with TASK-021's
  `pgDumpExporter` (`pg_dump -Fc --no-owner`), 0600 in a 0700 directory owned
  by the running uid (no encryption, Q4: that disk holds the live database in
  clear). It fsyncs the file and both directories, checks bytes > 0 and that
  `pg_restore --list` names the database, and appends one `created` line with
  sha256 and bytes to `<dir>/ledger.jsonl`.
- **Never a series.** Refused before any DDL: another release's live dump for
  that database (`DUMP_SERIES`, printing the `restore`/`discard` commands); a
  pg_dump that exits non-zero; the dir unset, not 0700 or not owned by the uid;
  free space < 1.2 x `pg_database_size`; pg_dump older than the server. The
  same release reuses its live dump.
- The ledger (`ledger.jsonl`, append-only, fsynced, ids only) maps 1:1 onto
  DB-OPS-MIGRATION-DUMP; TASK-086 imports it. Both writers (node and
  `infra/host/bin/gremion-migration-dump`) take `ledger.lock` with O_EXCL; a
  stale lock refuses and is never broken automatically.
- `gremion-migration-dump switched --release R` (gremion-deploy step 12b: after
  step 11 passes and step 12 records R as the current release, before the soak;
  Q2) deletes every live dump of R: unlink, fsync the
  directory, re-stat, then one `deleted` line, one stdout audit line and one
  `logger -t premigration-dump` line. An unwritable ledger exits non-zero and
  keeps the file. A failure makes gremion-deploy exit 1 with `DUMP-NOT-DELETED`
  and `STEP 12b dump-delete fail`; R stays recorded, the soak does not run.
- A release that fails before its switch: `restore --release R --db D
  --accept-loss-since <time>` then `discard --release R --reason <text>` (Q9),
  both logged. `gremion-rollback` refuses a class (b) redeploy while a dump is
  live (exit 3) and, after a succeeded switch, says that no dump exists.

## Data jobs (TASK-031's member import)

```sh
GREMION_MIGRATE_URL=... GREMION_MIGRATION_DUMP_DIR=... \
  tsx packages/tenant-store/src/dump/cli.ts take --release import-<job> --db <D>
# ... run the import, re-run its check ...
gremion-migration-dump discard --release import-<job> --reason import-verified
```

Same checks, same ledger: exactly one `created` and one `deleted` line (Q10,
GDPR Art. 5(1)(e)).

## Not here (residuals)

- `CREATE INDEX CONCURRENTLY` is refused (one transaction per file, G-078; Q5).
- The union runner for multi-dir chains and the content app's `manifest.json`
  are TASK-077's; this unit only lints those files.
- The `gremion-migrate` image carries no dump mount, tenant-store or pg_dump 18
  yet (TASK-077 / TASK-084); `db.ts` ledger columns and kernel-data-plane
  `chainPreApply` wiring: TASK-084 / TASK-038.
- `ops.migration_dump` import and `migrationdump.*.v1` events: TASK-086.
- `contract_after` is an [A] deviation from SCHEMA 148-160 (Q8), filed for a
  doc patch.
