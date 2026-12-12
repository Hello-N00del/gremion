#!/usr/bin/env bats
# Tests for infra/host/bin/gremion-backup-verify (TASK-089b): the on-demand check
# of what the restic repository really holds, and the drill page that uses it.
# Run: bats test/host/backup-verify.bats
#
# docker and restic are SHIMMED, as in every host suite: nothing here opens a
# real repository or touches a real engine. The program is found through
# HOST_SRC so a watch-the-guard-fail drill can point the whole file at a
# deliberately mutilated copy of infra/host.
#
# The shim models what the program sees of a real host:
#   - docker ps          the running Postgres servers ("<container> <service>"
#                        per line in .pg-containers), project filter honoured
#   - docker exec        printenv POSTGRES_USER and psql, per container, and a
#                        server refuses any -U that is not its own superuser
#   - docker volume ls   the state and mail project volumes
#   - restic             takes repository and password FROM THE ENVIRONMENT only
#                        (and fails like restic when either is absent or wrong),
#                        answers snapshots / ls / dump / check from a fixture
#                        tree, and fails on every other verb (exit 97), so a
#                        write verb cannot pass by accident.
load 'test_helper/host'

PROJECT_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../.." && pwd)"
VERIFY="${HOST_SRC}/bin/gremion-backup-verify"
RUNBOOK_DIR="${PROJECT_ROOT}/docs/ops/runbook"
DRILL="${RUNBOOK_DIR}/backup-drill.md"

# The path the snapshot was taken OF (the staged tree on the host), virtual
# here: the program must read it from the snapshot, never from gremion_root.
SNAP_ROOT="/srv/stage/backups/current"
SNAP_ID="aaaaaaaa00000000000000000000000000000000000000000000000000000001"
OLD_ID="bbbbbbbb00000000000000000000000000000000000000000000000000000002"
RESTIC_PW="fixture-restic-passphrase-not-a-real-secret"
# A repository location that carries credentials in its userinfo part, which
# restic accepts for REST and SFTP backends. Documentation values only.
CRED_REPO="rest:https://backup-user:repo-credential-marker@backup.example.org/repo"

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

write_state_env() {
    mkdir -p "${GREMION_ROOT}/etc/env"
    cat >"${GREMION_ROOT}/etc/env/state.env" <<ENV
STACK=staging
COMPOSE_PROJECT_NAME=staging-state
POSTGRES_USER=postgres
RESTIC_REPOSITORY=${GREMION_ROOT}/backups/repo
RESTIC_PASSWORD=${RESTIC_PW}
ENV
    printf '%s' "$RESTIC_PW" > "${GREMION_ROOT}/.restic-pw"
}

drop_state_key() {   # $1 = key to remove from the fixture state.env
    local f="${GREMION_ROOT}/etc/env/state.env"
    grep -v "^${1}=" "$f" >"${f}.new"
    mv "${f}.new" "$f"
}

# A release tree whose scripts/backup.sh has the shape of the kernel's: it execs
# the Postgres service by name and dumps the three kernel databases. The
# verifier reads both facts out of it, as gremion-backup does.
make_release_fixture() {
    mkdir -p "${GREMION_ROOT}/current/scripts"
    cat >"${GREMION_ROOT}/current/scripts/backup.sh" <<'STUB'
#!/usr/bin/env bash
dump_postgres() {
    docker compose exec -T postgres pg_dump -U "${POSTGRES_USER}" "$1"
}
dump_postgres keycloak
dump_postgres gremion
dump_postgres control
STUB
    export GREMION_RELEASE_DIR="${GREMION_ROOT}/current"
}

SNAP_TREE=""
make_dump() {   # $1 = path under the staged root
    local f="${SNAP_TREE}${SNAP_ROOT}/$1"
    mkdir -p "$(dirname "$f")"
    # incompressible enough that cutting the file at 40 bytes cuts the stream
    seq 1000 1400 | gzip >"$f"
}

make_file() {   # $1 = path under the staged root, $2 = content
    local f="${SNAP_TREE}${SNAP_ROOT}/$1"
    mkdir -p "$(dirname "$f")"
    printf '%s' "$2" >"$f"
}

drop_dump() { rm -f "${SNAP_TREE}${SNAP_ROOT}/$1"; }

# Two servers: the kernel's `postgres` (the kernel zone keeps bare names for the
# three databases scripts/backup.sh dumps; every other database on it, the
# maintenance database and a tenant one, is <service>__<db>) and a module server
# with its own superuser. `postgres` exists on both: one database NAME on two
# servers is two artefacts.
make_world() {
    SNAP_TREE="${GREMION_ROOT}/.snap/tree"
    mkdir -p "${GREMION_ROOT}/.snap"
    printf 'c-pg postgres\nc-nc nextcloud-postgres\n' > "${GREMION_ROOT}/.pg-containers"
    printf 'postgres\n' > "${GREMION_ROOT}/.pguser-c-pg"
    printf 'nc_admin\n' > "${GREMION_ROOT}/.pguser-c-nc"
    printf 'control\ngremion\nkeycloak\npostgres\nt_pilot\n' > "${GREMION_ROOT}/.dbs-c-pg"
    printf 'nextcloud\npostgres\n' > "${GREMION_ROOT}/.dbs-c-nc"
    printf 'staging-state_pgdata\nstaging-state_nats\n' > "${GREMION_ROOT}/.vols-state"
    printf 'staging-mail_spool\n' > "${GREMION_ROOT}/.vols-mail"
    local d
    for d in control gremion keycloak postgres__postgres postgres__t_pilot \
             nextcloud-postgres__nextcloud nextcloud-postgres__postgres; do
        make_dump "${d}.sql.gz"
    done
    make_file volumes/staging-state_pgdata.tar "tar-bytes-pgdata"
    make_file volumes/staging-state_nats.tar "tar-bytes-nats"
    make_file volumes/staging-mail_spool.tar "tar-bytes-mail"
    make_file etc/env/state.env "STACK=staging"
    # Deeper dumps are not the staged databases: a kept module export must not
    # read as an unexpected dump.
    make_dump data/module-exports/old-module.sql.gz
    cat >"${GREMION_ROOT}/.snap/snapshots.json" <<JSON
[
 {"time":"2026-12-01T02:00:00.000000000Z","paths":["${SNAP_ROOT}"],"hostname":"h","id":"${OLD_ID}","short_id":"bbbbbbbb"},
 {"time":"2026-12-05T02:00:00.000000000Z","paths":["${SNAP_ROOT}"],"hostname":"h","id":"${SNAP_ID}","short_id":"aaaaaaaa"}
]
JSON
}

fresh_last_backup() {   # $1 = age in seconds (default 600), $2 = ok (default true)
    local age="${1:-600}" okv="${2:-true}"
    mkdir -p "${GREMION_ROOT}/runtime"
    jq -n --arg ts "$(date -u -d "@$(( $(date +%s) - age ))" +%Y-%m-%dT%H:%M:%SZ)" --argjson ok "$okv" \
       '{ts:$ts, ok:$ok, label:"auto", class:"daily", artefacts:{databases:7, volumes:3, buckets:0}, offsite:true, bytes:1234}' \
       >"${GREMION_ROOT}/runtime/last-backup.json"
}

shim_docker_world() {
    shim docker 'case "$1" in
  ps)
    [ -f "$GREMION_ROOT/.ps-fails" ] && exit 1
    case "$*" in *"label=com.docker.compose.project=staging-state"*) ;; *) exit 0 ;; esac
    [ -f "$GREMION_ROOT/.pg-containers" ] && cat "$GREMION_ROOT/.pg-containers"
    exit 0 ;;
  exec)
    cid="$2"; usr=""; prev=""
    for a in "$@"; do [ "$prev" = "-U" ] && usr="$a"; prev="$a"; done
    case "$*" in
      *printenv*) [ -f "$GREMION_ROOT/.pguser-$cid" ] || exit 1; cat "$GREMION_ROOT/.pguser-$cid"; exit 0 ;;
      *psql*)
        [ -f "$GREMION_ROOT/.dbs-$cid" ] || exit 1
        case "$*" in *" -d postgres "*) ;; *) echo "psql: FATAL: database does not exist" >&2; exit 2 ;; esac
        want="$(cat "$GREMION_ROOT/.pguser-$cid" 2>/dev/null || true)"
        [ -z "$want" ] || [ "$usr" = "$want" ] || { echo "FATAL: role $usr does not exist" >&2; exit 2; }
        case "$*" in
          *count*) if [ -f "$GREMION_ROOT/.count-lie" ]; then echo 99; else wc -l < "$GREMION_ROOT/.dbs-$cid" | tr -d " "; fi ;;
          *)       cat "$GREMION_ROOT/.dbs-$cid" ;;
        esac
        exit 0 ;;
    esac ;;
  volume)
    [ "$2" = ls ] || exit 97
    [ -f "$GREMION_ROOT/.volls-fails" ] && exit 1
    case "$*" in
      *"project=staging-state"*) cat "$GREMION_ROOT/.vols-state" 2>/dev/null || true ;;
      *"project=staging-mail"*)  cat "$GREMION_ROOT/.vols-mail" 2>/dev/null || true ;;
    esac
    exit 0 ;;
esac
echo "docker shim: unexpected call: $*" >&2
exit 97'
}

shim_restic_world() {
    shim restic 'S="$GREMION_ROOT/.snap"
if [ -z "${RESTIC_REPOSITORY:-}" ] || [ -z "${RESTIC_PASSWORD:-}" ]; then
  echo "Fatal: please specify repository location (-r)" >&2; exit 1
fi
if [ "$RESTIC_PASSWORD" != "$(cat "$GREMION_ROOT/.restic-pw")" ]; then
  echo "Fatal: wrong password or no key found" >&2; exit 1
fi
[ -f "$GREMION_ROOT/.repo-down" ] && { echo "Fatal: unable to open repository" >&2; exit 1; }
verb="$1"; shift
known() { grep -q "\"id\": *\"$1\"" "$S/snapshots.json"; }
case "$verb" in
  snapshots) cat "$S/snapshots.json" ;;
  ls)
    id=""; for a in "$@"; do case "$a" in -*) ;; *) id="$a" ;; esac; done
    known "$id" || { echo "Fatal: no matching ID found for prefix \"$id\"" >&2; exit 1; }
    printf "{\"time\":\"2026-12-05T02:00:00Z\",\"id\":\"%s\",\"struct_type\":\"snapshot\"}\n" "$id"
    ( cd "$S/tree" && find . -mindepth 1 | LC_ALL=C sort ) | while read -r p; do
      p="${p#.}"
      if [ -d "$S/tree$p" ]; then
        printf "{\"name\":\"%s\",\"type\":\"dir\",\"path\":\"%s\",\"struct_type\":\"node\"}\n" "${p##*/}" "$p"
      else
        sz="$(stat -c %s "$S/tree$p")"
        if [ "$sz" = 0 ]; then
          printf "{\"name\":\"%s\",\"type\":\"file\",\"path\":\"%s\",\"struct_type\":\"node\"}\n" "${p##*/}" "$p"
        else
          printf "{\"name\":\"%s\",\"type\":\"file\",\"path\":\"%s\",\"size\":%s,\"struct_type\":\"node\"}\n" "${p##*/}" "$p" "$sz"
        fi
      fi
    done ;;
  dump)
    args=(); for a in "$@"; do case "$a" in -*) ;; *) args+=("$a") ;; esac; done
    known "${args[0]}" || { echo "Fatal: no matching ID found" >&2; exit 1; }
    [ -f "$S/tree${args[1]}" ] || { echo "Fatal: path ${args[1]} not found in snapshot" >&2; exit 1; }
    cat "$S/tree${args[1]}" ;;
  check)
    [ -f "$GREMION_ROOT/.check-fails" ] && { echo "Fatal: pack is damaged" >&2; exit 1; }
    echo "no errors were found" ;;
  *) echo "restic shim: write or unknown verb: $verb" >&2; exit 97 ;;
esac'
}

setup() {
    setup_host_root
    write_state_env
    make_release_fixture
    make_world
    fresh_last_backup
    shim_docker_world
    shim_restic_world
}

teardown() {
    teardown_host_root
}

report() { cat "${GREMION_ROOT}/runtime/last-backup-verify.json"; }

# The drill page without carriage returns. A Windows checkout (autocrlf) turns
# every line end into CRLF, which breaks every anchored pattern and the awk
# equality tests below; test/host/runbook.bats strips CR for the same reason
# (norm_copy). Sets DRILL_LF to the stripped copy.
drill_lf() {
    DRILL_LF="${BATS_TEST_TMPDIR:-${GREMION_ROOT}}/backup-drill.lf.md"
    sed 's/[[:cntrl:]]$//' "$DRILL" > "$DRILL_LF"
}

report_field() { jq -c "$1" "${GREMION_ROOT}/runtime/last-backup-verify.json"; }

# The restic verbs the program called, one per line, from the shim log.
restic_verbs() { awk '$1 == "restic" { print $2 }' "$SHIM_LOG" | sort -u; }

# ---------------------------------------------------------------------------
# Shape
# ---------------------------------------------------------------------------

@test "gremion-backup-verify exists, is executable, is strict and declares its common.sh source" {
    [ -x "$VERIFY" ]
    grep -q '^set -euo pipefail$' "$VERIFY"
    grep -q '^# shellcheck source=../lib/common.sh$' "$VERIFY"
    grep -q '^\. "\$SCRIPT_DIR/\.\./lib/common\.sh"$' "$VERIFY"
}

@test "an unknown flag, a bad snapshot id and a bad subset are usage errors (exit 2)" {
    run "$VERIFY" --prune-everything
    [ "$status" -eq 2 ]
    [[ "$output" == *"unknown argument: --prune-everything"* ]]
    run "$VERIFY" --snapshot 'x/../y'
    [ "$status" -eq 2 ]
    [[ "$output" == *"invalid --snapshot"* ]]
    run "$VERIFY" --read-data-subset lots
    [ "$status" -eq 2 ]
    [[ "$output" == *"invalid --read-data-subset"* ]]
    run "$VERIFY" --snapshot
    [ "$status" -eq 2 ]
}

# ---------------------------------------------------------------------------
# The passing run
# ---------------------------------------------------------------------------

@test "every expected dump present: exit 0, one summary line, a complete report" {
    run "$VERIFY"
    echo "$output"
    [ "$status" -eq 0 ]
    [[ "$output" == *"BACKUP-VERIFY: snapshot=${SNAP_ID} ok=true expected=7 found=7 missing=0 unexpected=0"* ]]
    [ "$(report_field '.ok')" = true ]
    [ "$(report_field '.snapshot')" = "\"${SNAP_ID}\"" ]
    [ "$(report_field '.missing')" = '[]' ]
    [ "$(report_field '.unexpected')" = '[]' ]
    [ "$(report_field '.expected')" = "$(report_field '.found')" ]
    # the three naming zones: kernel bare, kernel server's others and every other server prefixed
    [ "$(report_field '.expected | index("keycloak.sql.gz") != null')" = true ]
    [ "$(report_field '.expected | index("postgres__t_pilot.sql.gz") != null')" = true ]
    [ "$(report_field '.expected | index("postgres__postgres.sql.gz") != null')" = true ]
    [ "$(report_field '.expected | index("nextcloud-postgres__postgres.sql.gz") != null')" = true ]
    [ "$(report_field '.bytes > 0')" = true ]
    [ "$(report_field 'has("ts")')" = true ]
}

@test "the newest snapshot is chosen for latest and used for every later call" {
    run "$VERIFY"
    [ "$status" -eq 0 ]
    assert_recorded restic "ls --no-lock --json ${SNAP_ID}"
    refute_recorded restic "$OLD_ID"
}

@test "--snapshot ID verifies that snapshot, an unknown one is a precondition failure (exit 2)" {
    run "$VERIFY" --snapshot "$OLD_ID"
    [ "$status" -eq 0 ]
    [ "$(report_field '.snapshot')" = "\"${OLD_ID}\"" ]
    run "$VERIFY" --snapshot bbbbbbbb
    [ "$status" -eq 0 ]
    [ "$(report_field '.snapshot')" = "\"${OLD_ID}\"" ]
    run "$VERIFY" --snapshot cccccccc
    [ "$status" -eq 2 ]
    [[ "$output" == *"no snapshot matches"* ]]
}

# ---------------------------------------------------------------------------
# Missing and unexpected dumps
# ---------------------------------------------------------------------------

@test "a module database whose dump is absent fails (exit 1) and is named" {
    drop_dump nextcloud-postgres__nextcloud.sql.gz
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"nextcloud-postgres__nextcloud.sql.gz"* ]]
    [ "$(report_field '.ok')" = false ]
    [ "$(report_field '.missing')" = '["nextcloud-postgres__nextcloud.sql.gz"]' ]
}

@test "a kernel-zone dump that is absent fails and is named by its bare name" {
    drop_dump keycloak.sql.gz
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [ "$(report_field '.missing')" = '["keycloak.sql.gz"]' ]
}

@test "one database name on two servers is two artefacts: losing one of them is still named" {
    drop_dump nextcloud-postgres__postgres.sql.gz
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [ "$(report_field '.missing')" = '["nextcloud-postgres__postgres.sql.gz"]' ]
    [ "$(report_field '.found | index("postgres__postgres.sql.gz") != null')" = true ]
}

@test "a dump nothing running accounts for is named as unexpected (exit 1)" {
    make_dump ghost__dropped.sql.gz
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"ghost__dropped.sql.gz"* ]]
    [ "$(report_field '.unexpected')" = '["ghost__dropped.sql.gz"]' ]
    [ "$(report_field '.missing')" = '[]' ]
}

@test "dumps kept deeper in the tree (module exports) are not staged databases" {
    run "$VERIFY"
    [ "$status" -eq 0 ]
    [ "$(report_field '.found | index("old-module.sql.gz")')" = null ]
}

# ---------------------------------------------------------------------------
# Dump content
# ---------------------------------------------------------------------------

@test "a dump that decompresses to nothing fails (exit 1) and is named" {
    printf '' | gzip >"${SNAP_TREE}${SNAP_ROOT}/postgres__t_pilot.sql.gz"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"postgres__t_pilot.sql.gz"* ]]
    [ "$(report_field '.ok')" = false ]
}

@test "a truncated gzip stream fails (exit 1) and is named" {
    # cut in the middle of the stream, well above any size floor: only reading the
    # stream to its end (the gzip integrity test) can see it
    [ "$(stat -c %s "${SNAP_TREE}${SNAP_ROOT}/gremion.sql.gz")" -gt 400 ]
    head -c 300 "${SNAP_TREE}${SNAP_ROOT}/gremion.sql.gz" >"${GREMION_ROOT}/.cut"
    mv "${GREMION_ROOT}/.cut" "${SNAP_TREE}${SNAP_ROOT}/gremion.sql.gz"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"gremion.sql.gz"* ]]
}

@test "a dump that is not gzip at all fails (exit 1)" {
    printf 'this is plain text, not a dump stream' >"${SNAP_TREE}${SNAP_ROOT}/control.sql.gz"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"control.sql.gz"* ]]
}

# ---------------------------------------------------------------------------
# Enumeration from the running system
# ---------------------------------------------------------------------------

@test "a database added to a running server since the backup is missing from the snapshot" {
    printf 'nextcloud\npostgres\nnewcomer\n' > "${GREMION_ROOT}/.dbs-c-nc"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [ "$(report_field '.missing')" = '["nextcloud-postgres__newcomer.sql.gz"]' ]
}

@test "each server is asked as its own superuser, on the maintenance database" {
    run "$VERIFY"
    [ "$status" -eq 0 ]
    assert_recorded docker "exec c-nc psql -U nc_admin -d postgres"
    assert_recorded docker "exec c-pg psql -U postgres -d postgres"
}

@test "no running PostgreSQL server fails closed (exit 1), never vacuously" {
    : > "${GREMION_ROOT}/.pg-containers"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"no running PostgreSQL server"* ]]
    [ "$(report_field '.ok')" = false ]
}

@test "a docker ps that fails is a failed verification (exit 1)" {
    : > "${GREMION_ROOT}/.ps-fails"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"cannot list the running PostgreSQL servers"* ]]
}

@test "a truncated name list (count disagrees) is a failed verification (exit 1)" {
    : > "${GREMION_ROOT}/.count-lie"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"enumeration truncated"* ]]
}

# ---------------------------------------------------------------------------
# Volumes, buckets, the last backup report
# ---------------------------------------------------------------------------

@test "a state volume without its archive in the snapshot fails and is named" {
    rm -f "${SNAP_TREE}${SNAP_ROOT}/volumes/staging-state_nats.tar"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"staging-state_nats"* ]]
}

@test "an object-storage tree in the snapshot fails (exit 1)" {
    make_file buckets/media/object-1 "bytes"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"buckets/"* ]]
}

@test "a stale last-backup.json fails (exit 1) and a fresh one passes" {
    fresh_last_backup $(( 27 * 3600 ))
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"last-backup.json"* ]]
    fresh_last_backup $(( 25 * 3600 ))
    run "$VERIFY"
    [ "$status" -eq 0 ]
}

@test "BACKUP_VERIFY_MAX_AGE_HOURS moves the limit" {
    fresh_last_backup $(( 30 * 3600 ))
    BACKUP_VERIFY_MAX_AGE_HOURS=48 run "$VERIFY"
    [ "$status" -eq 0 ]
    fresh_last_backup $(( 3 * 3600 ))
    BACKUP_VERIFY_MAX_AGE_HOURS=2 run "$VERIFY"
    [ "$status" -eq 1 ]
}

@test "a last-backup.json that says ok:false, or is absent, fails (exit 1)" {
    fresh_last_backup 600 false
    run "$VERIFY"
    [ "$status" -eq 1 ]
    rm -f "${GREMION_ROOT}/runtime/last-backup.json"
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [[ "$output" == *"last-backup.json"* ]]
}

# ---------------------------------------------------------------------------
# Preconditions, and the report on every outcome
# ---------------------------------------------------------------------------

@test "a state.env without RESTIC_PASSWORD or RESTIC_REPOSITORY is a precondition failure (exit 2)" {
    drop_state_key RESTIC_PASSWORD
    run "$VERIFY"
    [ "$status" -eq 2 ]
    [[ "$output" == *"RESTIC_PASSWORD"* ]]
    write_state_env
    drop_state_key RESTIC_REPOSITORY
    run "$VERIFY"
    [ "$status" -eq 2 ]
    [[ "$output" == *"RESTIC_REPOSITORY"* ]]
}

@test "a sentinel left in RESTIC_PASSWORD is a precondition failure (exit 2)" {
    sed -i 's/^RESTIC_PASSWORD=.*/RESTIC_PASSWORD=CHANGE_ME_GEN_alnum32_restic_repo/' "${GREMION_ROOT}/etc/env/state.env"
    run "$VERIFY"
    [ "$status" -eq 2 ]
    [[ "$output" == *"sentinel"* ]]
}

@test "a missing state.env is a precondition failure (exit 2)" {
    rm -f "${GREMION_ROOT}/etc/env/state.env"
    run "$VERIFY"
    [ "$status" -eq 2 ]
    [[ "$output" == *"state.env"* ]]
}

@test "the report is written on a precondition failure too, with ok:false and the reason" {
    drop_state_key RESTIC_PASSWORD
    rm -f "${GREMION_ROOT}/runtime/last-backup-verify.json"
    run "$VERIFY"
    [ "$status" -eq 2 ]
    [ -f "${GREMION_ROOT}/runtime/last-backup-verify.json" ]
    [ "$(report_field '.ok')" = false ]
    [ "$(report_field '.failures | length > 0')" = true ]
}

@test "the report is written on an assertion failure and replaces an earlier ok one" {
    run "$VERIFY"
    [ "$status" -eq 0 ]
    [ "$(report_field '.ok')" = true ]
    drop_dump gremion.sql.gz
    run "$VERIFY"
    [ "$status" -eq 1 ]
    [ "$(report_field '.ok')" = false ]
    [ "$(report_field '.missing')" = '["gremion.sql.gz"]' ]
}

@test "a repository that cannot be read is BLOCKED (exit 3) and still reported" {
    : > "${GREMION_ROOT}/.repo-down"
    run "$VERIFY"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: "* ]]
    [ "$(report_field '.ok')" = false ]
}

@test "a wrong password in state.env is BLOCKED (exit 3), not a pass" {
    sed -i 's/^RESTIC_PASSWORD=.*/RESTIC_PASSWORD=some-other-passphrase/' "${GREMION_ROOT}/etc/env/state.env"
    run "$VERIFY"
    [ "$status" -eq 3 ]
}

# ---------------------------------------------------------------------------
# Read-only toward the host and the repository
# ---------------------------------------------------------------------------

@test "the program calls only restic snapshots, ls, dump and check, each without a repository lock" {
    run "$VERIFY" --read-data-subset 5%
    [ "$status" -eq 0 ]
    local v seen=""
    for v in $(restic_verbs); do
        case "$v" in
            snapshots|ls|dump|check) seen="${seen} ${v}" ;;
            *) echo "restic write or unknown verb called: ${v}" >&2; return 1 ;;
        esac
    done
    [[ "$seen" == *snapshots* && "$seen" == *ls* && "$seen" == *dump* && "$seen" == *check* ]]
    # every restic call takes no lock (a read-only run writes no lock file into the repository)
    local n
    n="$(grep '^restic ' "$SHIM_LOG" | grep -vc -- '--no-lock' || true)"
    [ "$n" = 0 ]
    # and nothing that writes: not on the command line, not as a verb anywhere
    run grep -E '^restic (backup|forget|prune|init|rebuild-index|repair|copy|tag|rewrite|unlock|key|migrate|restore)' "$SHIM_LOG"
    [ "$status" -ne 0 ]
}

@test "the program changes nothing on the host: docker is asked only ps, exec psql/printenv and volume ls" {
    run "$VERIFY"
    [ "$status" -eq 0 ]
    # not vacuous: the three kinds of read were really made
    assert_recorded docker "ps "
    assert_recorded docker "exec c-pg printenv POSTGRES_USER"
    assert_recorded docker "volume ls "
    local line
    while IFS= read -r line; do
        case "$line" in
            "docker ps "*|"docker volume ls "*|"docker exec "*" printenv POSTGRES_USER"|"docker exec "*" psql "*) ;;
            *) echo "unexpected docker call: ${line}" >&2; return 1 ;;
        esac
    done < <(grep '^docker ' "$SHIM_LOG")
    refute_recorded docker " rm "
}

@test "restic gets repository and password from state.env, and neither value is printed or logged" {
    run "$VERIFY"
    [ "$status" -eq 0 ]
    assert_recorded restic "snapshots --no-lock --json"
    [[ "$output" != *"$RESTIC_PW"* ]]
    run grep -F "$RESTIC_PW" "$SHIM_LOG" "${GREMION_ROOT}/runtime/last-backup-verify.json"
    [ "$status" -ne 0 ]
}

@test "--read-data-subset runs restic check with that subset, and a failing check fails (exit 1)" {
    run "$VERIFY" --read-data-subset 5%
    [ "$status" -eq 0 ]
    assert_recorded restic "check --no-lock --read-data-subset=5%"
    : > "${GREMION_ROOT}/.check-fails"
    run "$VERIFY" --read-data-subset 5%
    [ "$status" -eq 1 ]
    [[ "$output" == *"restic check"* ]]
}

@test "without --read-data-subset restic check is not run" {
    run "$VERIFY"
    [ "$status" -eq 0 ]
    assert_recorded restic "ls --no-lock --json"
    refute_recorded restic "check"
}

# ---------------------------------------------------------------------------
# The drill page and where it is indexed
# ---------------------------------------------------------------------------

@test "backup-drill.md exists and states that the drill runs on the host and is owed" {
    drill_lf
    [ -s "$DRILL_LF" ]
    grep -qiE 'owed' "$DRILL_LF"
    grep -qiE 'runs on the host' "$DRILL_LF"
}

@test "the drill page names the verifier, the restore arm and the figures its record carries" {
    drill_lf
    local t
    for t in gremion-backup-verify gremion-restore-into 'restore.md' 'arm B' \
             last-backup-verify.json last-restore.json rtoSeconds proofs \
             'RTO' 'NOT covered' 'provider' 'snapshot id'; do
        grep -qF -- "$t" "$DRILL_LF" || { echo "backup-drill.md does not carry '${t}'" >&2; return 1; }
    done
}

@test "every gremion-* program the drill page names exists, and no forbidden shape is on it" {
    drill_lf
    local name
    for name in $(grep -oE 'gremion-[a-z0-9-]+' "$DRILL_LF" | sort -u); do
        [ -f "${PROJECT_ROOT}/infra/host/bin/${name}" ] \
            || { echo "backup-drill.md names ${name}, which is not in infra/host/bin" >&2; return 1; }
    done
    assert_absent 'docker compose[^|#]*( -f | --profile | -p )' "$DRILL_LF" "forbidden compose flag"
    assert_absent 'down (-v|--volumes)' "$DRILL_LF" "a volume-removing down"
    assert_absent '(^|[^A-Za-z])prune([^A-Za-z]|$)' "$DRILL_LF" "a prune"
    assert_absent '(^|[^0-9.])([0-9]{1,3}\.){3}[0-9]{1,3}([^0-9.]|$)' "$DRILL_LF" "an address (use documentation values only)"
}

@test "the drill page cites only runtime artefacts the host programs write" {
    drill_lf
    local art n=0
    [ -s "$DRILL_LF" ]
    for art in $(grep -oE 'runtime/[a-z0-9.-]*[a-z0-9]' "$DRILL_LF" | sort -u); do
        n=$((n + 1))
        grep -rqF -- "$art" "${PROJECT_ROOT}/infra/host/bin" \
            || grep -rqF -- "${art#*/}" "${PROJECT_ROOT}/infra/host/bin" \
            || { echo "backup-drill.md cites ${art}, which nothing under infra/host/bin writes" >&2; return 1; }
    done
    [ "$n" -ge 3 ]
}

@test "every drill step is a bash block, and every relative link in the drill page resolves" {
    drill_lf
    local t
    for t in '^## Preconditions$' '^## Steps$' '^## Post-condition$' '^## Changelog$' '^- Version: [0-9]+\.[0-9]+\.[0-9]+$' '^- Wall-clock budget: '; do
        assert_present "$t" "$DRILL_LF" "drill page lacks its shape element"
    done
    # one fenced bash block per numbered step, none left over
    local steps blocks
    steps="$(awk '/^## /{ s = ($0 == "## Steps"); next } /^```/{ f = !f; next } s && !f && /^[0-9]+\. /{ n++ } END { print n + 0 }' "$DRILL_LF")"
    blocks="$(awk '/^## /{ s = ($0 == "## Steps"); next } s && /^```bash[[:space:]]*$/{ n++ } END { print n + 0 }' "$DRILL_LF")"
    [ "$steps" -ge 4 ]
    [ "$steps" -eq "$blocks" ] || { echo "drill page: ${steps} steps but ${blocks} bash blocks" >&2; return 1; }
    local target
    while IFS= read -r target; do
        case "$target" in http://*|https://*|'#'*) continue ;; esac
        [ -e "${RUNBOOK_DIR}/${target%%#*}" ] || { echo "broken link in backup-drill.md: ${target}" >&2; return 1; }
    done < <(grep -oE '\]\([^)[:space:]]+\)' "$DRILL_LF" | sed -E 's/^\]\((.*)\)$/\1/')
}

@test "the runbook README indexes the drill page and the verifier, and no longer calls the verifier pending" {
    assert_present '\| \[backup-drill\.md\]\(backup-drill\.md\) \|' "${RUNBOOK_DIR}/README.md" "README table row"
    assert_present 'gremion-backup-verify' "${RUNBOOK_DIR}/README.md" "README names the verifier"
    assert_absent 'the per-module backup verification that replaces today.s enumeration' "${RUNBOOK_DIR}/README.md" "stale PENDING line"
}

@test "host-tooling.md documents the verifier" {
    assert_present 'gremion-backup-verify' "${PROJECT_ROOT}/docs/ops/host-tooling.md" "host-tooling row"
}

# ---------------------------------------------------------------------------
# Review round 1: usage errors reported, no repository location printed, and the
# drill page tells the truth about what the restore half can reach today
# ---------------------------------------------------------------------------

@test "a usage error replaces an earlier ok report with ok:false, and --help leaves it alone" {
    run "$VERIFY"
    [ "$status" -eq 0 ]
    [ "$(report_field '.ok')" = true ]
    run "$VERIFY" --prune-everything
    [ "$status" -eq 2 ]
    [ "$(report_field '.ok')" = false ]
    [[ "$(report_field '.failures[0]')" == *"unknown argument: --prune-everything"* ]]
    run "$VERIFY" --snapshot 'x/../y'
    [ "$status" -eq 2 ]
    [ "$(report_field '.ok')" = false ]
    [[ "$(report_field '.failures[0]')" == *"invalid --snapshot"* ]]
    run "$VERIFY"
    [ "$status" -eq 0 ]
    local before
    before="$(report)"
    run "$VERIFY" --help
    [ "$status" -eq 0 ]
    [ "$(report)" = "$before" ]
}

@test "a repository location that carries credentials is never printed, logged or reported" {
    sed -i "s|^RESTIC_REPOSITORY=.*|RESTIC_REPOSITORY=${CRED_REPO}|" "${GREMION_ROOT}/etc/env/state.env"
    run "$VERIFY"
    [ "$status" -eq 0 ]
    [[ "$output" != *"repo-credential-marker"* ]]
    : > "${GREMION_ROOT}/.repo-down"
    run "$VERIFY"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: "* ]]
    [[ "$output" != *"repo-credential-marker"* ]]
    run grep -F "repo-credential-marker" "$SHIM_LOG" "${GREMION_ROOT}/runtime/last-backup-verify.json"
    [ "$status" -ne 0 ]
}

@test "the drill page says the restore half needs a provisioned target and no longer calls the kernel server's tenant dumps blocked" {
    drill_lf
    # a snapshot the verifier passes holds the kernel server's tenant and platform dumps
    assert_present 'postgres__t_<hex32>__kernel\.sql\.gz' "$DRILL_LF" "the page names the tenant dump"
    assert_present 'postgres__gremion_platform\.sql\.gz' "$DRILL_LF" "the page names the platform dump"
    # a target that lacks the tenants still stops BLOCKED, and the page says what that leaves behind
    assert_present 'BLOCKED' "$DRILL_LF" "the page says an unprepared target stops BLOCKED"
    assert_present 'exit 3' "$DRILL_LF" "the page gives the exit code"
    assert_present '`ok` `false`' "$DRILL_LF" "the page says what last-restore.json reads"
    # the stale claim is gone, and the post-condition demands a passed, timed restore
    assert_absent 'BLOCKED today' "$DRILL_LF" "the page still calls the restore half blocked today"
    assert_absent 'no snapshot that holds' "$DRILL_LF" "the page still says no snapshot can be restored"
    local post
    post="$(awk '/^## /{ s = ($0 == "## Post-condition"); next } s' "$DRILL_LF")"
    [[ "$post" == *".ok == true and .rtoSeconds != null"* ]] || { echo "the Post-condition section does not demand a passed, timed restore" >&2; return 1; }
    [[ "$post" != *".exit == 3"* ]] || { echo "the Post-condition section still accepts exit 3 as the passing reading" >&2; return 1; }
}

@test "the claim that restore.sh has arms for the kernel's three databases only still holds" {
    # gremion-restore-into sends every other database of the kernel server to the
    # per-module helper (restore-into.bats) and the runbooks say so. When
    # restore.sh gains an arm this fails: the routing and the pages have to be
    # revisited (backup-drill.md, restore.md, backup.md).
    local arms
    arms="$(sed -n 's/^[[:space:]]*\([a-z|_-]*\))[[:space:]]*$/\1/p' "${PROJECT_ROOT}/scripts/restore.sh" | tr '|' '\n' | sort -u | tr '\n' ' ')"
    [ "$arms" = "control gremion keycloak " ] || { echo "restore.sh arms are now: ${arms}; revisit gremion-restore-into's routing and the runbooks" >&2; return 1; }
}

@test "the drill record template calls acme a boolean, and step 3 does not send the operator to arm B step 1" {
    drill_lf
    assert_present 'acme \(true or false\)' "$DRILL_LF" "the template says acme is true or false"
    assert_absent 'counts from last-restore\.json\)?:? *files, rows, acme' "$DRILL_LF" "acme listed as a count"
    assert_absent 'steps 1 and 2' "$DRILL_LF" "arm B step 1 runs on the production host before the backup"
    assert_present 'arm B, step 2' "$DRILL_LF" "step 3 names exactly arm B step 2"
}
