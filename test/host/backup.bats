#!/usr/bin/env bats
# Tests for infra/host/bin/gremion-backup and infra/host/bin/gremion-snapshot.
# Run: bats test/host/backup.bats
load 'test_helper/host'

PROJECT_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../.." && pwd)"
BACKUP="${PROJECT_ROOT}/infra/host/bin/gremion-backup"
SNAPSHOT="${PROJECT_ROOT}/infra/host/bin/gremion-snapshot"
BOOTSTRAP="${PROJECT_ROOT}/infra/host/bootstrap.sh"
UNIT_DIR="${PROJECT_ROOT}/infra/host/templates/systemd"
INIT_SECRETS="${PROJECT_ROOT}/infra/host/bin/gremion-init-secrets"
STATE_TMPL="${PROJECT_ROOT}/infra/host/templates/env/state.env.tmpl"

# ---------------------------------------------------------------------------
# bootstrap base stage: the backup tooling is a host package, not a container
# ---------------------------------------------------------------------------

@test "bootstrap base stage installs restic and rclone" {
    grep -qE '^\s+restic rclone' "$BOOTSTRAP"
}

@test "bootstrap base stage asserts restic and rclone on PATH and restic runs" {
    grep -qF 'assert "restic on PATH"' "$BOOTSTRAP"
    grep -qF 'assert "rclone on PATH"' "$BOOTSTRAP"
    grep -qF 'assert "restic version runs"' "$BOOTSTRAP"
}

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

write_state_env() {
    mkdir -p "${GREMION_ROOT}/etc/env"
    cat >"${GREMION_ROOT}/etc/env/state.env" <<'ENV'
STACK=staging
COMPOSE_PROJECT_NAME=staging-state
COMPOSE_FILE=docker-compose.yml:docker-compose.pins.yml
POSTGRES_USER=postgres
RESTIC_REPOSITORY=__ROOT__/backups/repo
RESTIC_PASSWORD=test-restic-passphrase-not-a-real-secret
RCLONE_REMOTE=backup
RCLONE_BUCKET=gremion-test
RCLONE_REMOTE_PATH=gremion-restic
RCLONE_CONFIG_BACKUP_TYPE=s3
RCLONE_CONFIG_BACKUP_ACCESS_KEY_ID=test-access-key-id
RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY=test-secret-access-key
RCLONE_CONFIG_BACKUP_ENDPOINT=https://objects.example.org
RCLONE_CONFIG_BACKUP_REGION=eu-central-1
BACKUP_RETENTION_DAILY=14
BACKUP_RETENTION_WEEKLY=8
BACKUP_RETENTION_MONTHLY=6
ALERT_WEBHOOK_URL=https://alerts.example.org/hook
ENV
    sed -i "s|__ROOT__|${GREMION_ROOT}|g" "${GREMION_ROOT}/etc/env/state.env"
}

drop_state_key() {   # $1 = key to remove from the fixture state.env
    local f="${GREMION_ROOT}/etc/env/state.env"
    grep -v "^${1}=" "$f" >"${f}.new"
    mv "${f}.new" "$f"
}

# A release tree whose scripts/backup.sh behaves like the kernel's: it reads
# .env from its own root, honours BACKUP_DIR/POSTGRES_USER, writes the three
# kernel dumps, and records the environment it was handed.
make_release_fixture() {
    RELEASE_DIR="${GREMION_ROOT}/current"
    mkdir -p "${RELEASE_DIR}/scripts"
    cat >"${RELEASE_DIR}/scripts/backup.sh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "kernel-backup: .env not found" >&2; exit 1; }
# shellcheck disable=SC1091
. ./.env
{
  echo "kernel-backup BACKUP_DIR=${BACKUP_DIR}"
  echo "kernel-backup POSTGRES_USER=${POSTGRES_USER}"
  echo "kernel-backup RESTIC_REPOSITORY=${RESTIC_REPOSITORY}"
  echo "kernel-backup RCLONE_BUCKET=[${RCLONE_BUCKET}]"
  echo "kernel-backup COMPOSE_FILE=${COMPOSE_FILE}"
} >>"$SHIM_LOG"
# The real script dumps with `docker compose exec -T postgres pg_dump …`
# (kernel scripts/backup.sh:141). That line is the FACT gremion-backup reads to
# learn which compose service the kernel zone belongs to, so the fixture carries
# it verbatim. Defined and never called: this stub writes its dumps directly,
# without an engine.
kernel_dump_target() {
    : "the compose service the kernel zone belongs to"
    docker compose exec -T postgres pg_dump -U "${POSTGRES_USER}" "$1"
}
mkdir -p "${BACKUP_DIR}/current"
for db in keycloak gremion control; do
    printf 'dump-of-%s' "$db" | gzip >"${BACKUP_DIR}/current/${db}.sql.gz"
done
STUB
    chmod +x "${RELEASE_DIR}/scripts/backup.sh"
    export GREMION_RELEASE_DIR="$RELEASE_DIR"
}

# TASK 9, review round 5. The two fixture mutations the kernel-zone rule is
# proven against. Each asserts its own post-condition on the fixture, because a
# sed that matched nothing would otherwise turn the test that uses it into a
# test of the unmodified fixture.
rename_kernel_stub_exec_service() {   # $1 = service the stub's dump command names
    local f="${RELEASE_DIR}/scripts/backup.sh"
    sed -i "s|^\(    docker compose exec -T \)postgres |\1${1} |" "$f"
    grep -qE "^    docker compose exec -T ${1} " "$f"
}

strip_kernel_stub_exec_line() {
    local f="${RELEASE_DIR}/scripts/backup.sh"
    sed -i '/docker compose exec -T/d' "$f"
    run grep -qF 'compose exec -T' "$f"
    [ "$status" -ne 0 ]
    bash -n "$f"
}

# TASK 9 DEVIATION FROM THE BRIEF, deliberate: docker, restic, rclone and curl
# are NOT installed in the bats runner container, and docker IS installed on the
# Windows box. Without an inert recording stub for each, the same test file
# would die in need_cmd here and drive a REAL docker there — the one thing this
# suite's house rule forbids. Every test that cares about a tool's behaviour
# overwrites its stub; these only make the environment the same everywhere.
shim_absent_tools() {
    local c
    for c in docker restic rclone rsync curl; do shim "$c"; done
}

setup() {
    setup_host_root
    shim_absent_tools
    write_state_env
    make_release_fixture
}

# setup_host_root mints a fresh mktemp -d per test; without this every run of
# this file leaves 60-odd directories behind in the system temp.
teardown() {
    teardown_host_root
}

# ---------------------------------------------------------------------------
# Shape and argument validation
# ---------------------------------------------------------------------------

@test "gremion-backup exists and is executable" {
    [ -x "$BACKUP" ]
}

@test "gremion-backup has strict mode set" {
    grep -q 'set -euo pipefail' "$BACKUP"
}

@test "gremion-backup declares its common.sh source for shellcheck" {
    # Task 14's lint gate requires the bare `source=` directive on every
    # infra/host script that sources common.sh through $SCRIPT_DIR.
    grep -qF '# shellcheck source=../lib/common.sh' "$BACKUP"
}

@test "gremion-backup rejects an unknown class with exit 2" {
    run "$BACKUP" --class weekly
    [ "$status" -eq 2 ]
    [[ "$output" == *"invalid --class: weekly"* ]]
}

@test "gremion-backup rejects a label with a path separator with exit 2" {
    run "$BACKUP" --label 'dist-v1.0.0/../etc'
    [ "$status" -eq 2 ]
    [[ "$output" == *"invalid --label"* ]]
}

@test "gremion-backup rejects an unknown flag with exit 2" {
    run "$BACKUP" --prune-everything
    [ "$status" -eq 2 ]
    [[ "$output" == *"unknown argument: --prune-everything"* ]]
}

@test "gremion-backup --label without a value exits 2" {
    run "$BACKUP" --label
    [ "$status" -eq 2 ]
    [[ "$output" == *"--label needs a value"* ]]
}

# ---------------------------------------------------------------------------
# Shims — no test in this file touches a real docker, restic, rclone or rsync
# ---------------------------------------------------------------------------

shim_df_plenty() {
    shim df 'echo "Filesystem 1B-blocks Used Available Use% Mounted on"
echo "/dev/vda4 1000000000000 1000000000 990000000000 1% /"'
}

shim_rclone_ok() {
    shim rclone 'case "$1" in
  lsd)    [ -f "$GREMION_ROOT/.offsite-down" ] && exit 1 ; exit 0 ;;
  lsjson) echo "[{\"Name\":\"config\"},{\"Name\":\"data\"}]" ;;
  sync)   exit 0 ;;
esac
exit 0'
}

shim_curl_ok() { shim curl 'exit 0'; }

shim_baseline() {
    shim_df_plenty
    shim_rclone_ok
    shim_curl_ok
}

# ---------------------------------------------------------------------------
# Preconditions
# ---------------------------------------------------------------------------

@test "a missing state.env is a precondition failure (exit 2)" {
    shim_baseline
    rm -f "${GREMION_ROOT}/etc/env/state.env"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"missing ${GREMION_ROOT}/etc/env/state.env"* ]]
}

@test "a state.env without ALERT_WEBHOOK_URL is a precondition failure (exit 2)" {
    shim_baseline
    drop_state_key ALERT_WEBHOOK_URL
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"missing required keys: ALERT_WEBHOOK_URL"* ]]
}

@test "a half-configured rclone remote fails at the start, not at the sync (exit 2)" {
    shim_baseline
    drop_state_key RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"missing required keys: RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY"* ]]
    # Nothing was written: the failure is a precondition, not a partial run.
    [ ! -d "${GREMION_ROOT}/backups/current/volumes" ]
}

@test "an unreachable off-site remote stops the run before anything is written (exit 2)" {
    shim_baseline
    touch "${GREMION_ROOT}/.offsite-down"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"offsite remote unreachable: backup:gremion-test"* ]]
    [ ! -d "${GREMION_ROOT}/backups/current/volumes" ]
}

@test "an absent release tree is a precondition failure (exit 2)" {
    shim_baseline
    rm -rf "${GREMION_ROOT}/current"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"release tree absent"* ]]
}

# ---------------------------------------------------------------------------
# T1 <-> T9: require_keys vs the state.env the render path ACTUALLY produces
#
# write_state_env above is a HAND-BUILT baseline, and a hand-built baseline is
# free to declare a key templates/env/state.env.tmpl does not. It did: it set
# RCLONE_CONFIG_BACKUP_REGION directly, so every test in this file passed while
# gremion-init-secrets could not render that key at all and every real run
# refused at the precondition. Nothing in the render/test chain surfaced it.
#
# Three tests close the seam: two drive the program against the RENDERED file,
# and the third compares require_keys' own list against the template so the
# next drift in either direction goes red without a live host.
# ---------------------------------------------------------------------------

# render_real_state_env — throw the hand-built fixture away, put the state.env
# gremion-init-secrets actually renders in its place, then do the one thing the
# operator does before the first run: give every CHANGE_ME_OPERATOR_ sentinel a
# value. It only ever REPLACES a value, never adds a key, so a key the template
# does not declare stays undeclared and require_keys gets to say so.
render_real_state_env() {
    "$INIT_SECRETS" --root "$GREMION_ROOT" --stack staging --force >/dev/null
    local f="${GREMION_ROOT}/etc/env/state.env"
    [ -f "$f" ]
    sed -i 's/^\([A-Za-z_][A-Za-z0-9_]*\)=CHANGE_ME_OPERATOR_[A-Za-z0-9_]*$/\1=operator-filled/' "$f"
    # Post-condition on the fixture itself, scoped to KEY=VALUE lines the way
    # load_env's own gate is: with a sentinel left in a VALUE the tests below
    # would be assertions about that gate rather than about require_keys. The
    # template's prose explains the sentinel shapes and mentions CHANGE_ME_ in
    # comments, which is why this cannot be a bare grep for the token.
    ! grep -qE '^[A-Za-z_][A-Za-z0-9_]*=.*CHANGE_ME_' "$f"
}

# require_keys_list — the key list require_keys itself iterates, read out of
# the program text so the guard cannot hold a stale copy of it.
require_keys_list() {
    sed -n '/^require_keys() {/,/^}/p' "$BACKUP" \
        | sed -n '/for k in /,/; do$/p' \
        | grep -oE '\b[A-Z][A-Z0-9_]*\b' \
        | sort -u
}

@test "the precondition passes against the state.env gremion-init-secrets renders" {
    shim_baseline
    render_real_state_env
    run "$BACKUP"
    [[ "$output" != *"missing required keys"* ]] || { echo "$output"; return 1; }
    # A POSITIVE post-condition, not just the absence of a message: this line
    # comes from assert_offsite_reachable, the first phase after require_keys,
    # so it is proof the precondition was both reached and passed. Without it
    # the assertion above would also pass for a program that died earlier.
    [[ "$output" == *"offsite remote reachable: backup:"* ]] || { echo "$output"; return 1; }
}

@test "a key dropped from the RENDERED state.env is named by the precondition" {
    # Keeps the test above honest from the other side: require_keys is reached
    # with the rendered file as the fixture, and it still fails loudly there.
    shim_baseline
    render_real_state_env
    drop_state_key RCLONE_REMOTE_PATH
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"missing required keys: RCLONE_REMOTE_PATH"* ]]
}

@test "every key require_keys demands is declared by state.env.tmpl" {
    local keys anchor key
    keys="$(require_keys_list)"
    # Extraction self-check FIRST: a range sed that matched nothing would leave
    # the loop below iterating an empty list and passing without asserting a
    # thing. STACK is the first token of require_keys' list and
    # ALERT_WEBHOOK_URL the last, so matching both proves the whole loop header
    # was captured, not a prefix of it.
    for anchor in STACK ALERT_WEBHOOK_URL RESTIC_REPOSITORY; do
        printf '%s\n' "$keys" | grep -qx "$anchor" \
            || { echo "extraction broke: no ${anchor} in require_keys' list"; return 1; }
    done
    # A floor, not the exact count — the list holds 18 keys today and may
    # legitimately gain one; a partial extraction is what this catches.
    [ "$(printf '%s\n' "$keys" | wc -l)" -ge 15 ]
    for key in $keys; do
        grep -qE "^${key}=" "$STATE_TMPL" \
            || { echo "require_keys demands ${key}; state.env.tmpl never declares it"; return 1; }
    done
}

# ---------------------------------------------------------------------------
# Free space (§J: "Both scripts assert free space before writing")
# ---------------------------------------------------------------------------

write_last_backup_json() {   # $1 = bytes, $2 = ok(true|false), $3 = class
    mkdir -p "${GREMION_ROOT}/runtime"
    jq -n --argjson bytes "$1" --argjson ok "$2" --arg class "$3" \
       '{ts:"2026-09-01T02:00:00Z", ok:$ok, label:"prev", class:$class,
         artefacts:{databases:5, volumes:4, buckets:0},
         offsite:true, bytes:$bytes}' \
       >"${GREMION_ROOT}/runtime/last-backup.json"
}

@test "free space below 1.5x the last successful backup fails with both numbers" {
    shim_rclone_ok; shim_curl_ok
    # 100 GB free, previous repository 80 GB -> needs 120 GB.
    shim df 'echo "Filesystem 1B-blocks Used Available Use% Mounted on"
echo "/dev/vda4 1000000000000 900000000000 100000000000 90% /"'
    write_last_backup_json 80000000000 true daily
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"free space 100000000000B below required 120000000000B"* ]]
}

@test "the first run uses the 10 GiB floor, not zero" {
    shim_rclone_ok; shim_curl_ok
    shim df 'echo "Filesystem 1B-blocks Used Available Use% Mounted on"
echo "/dev/vda4 1000000000000 999000000000 1000000000 99% /"'
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"below required 10737418240B"* ]]
}

@test "a failed previous run is not used as the free-space baseline" {
    shim_rclone_ok; shim_curl_ok
    shim df 'echo "Filesystem 1B-blocks Used Available Use% Mounted on"
echo "/dev/vda4 1000000000000 999000000000 1000000000 99% /"'
    write_last_backup_json 80000000000 false daily
    run "$BACKUP"
    [ "$status" -eq 1 ]
    # ok:false -> its .bytes is meaningless, so the floor applies.
    [[ "$output" == *"below required 10737418240B"* ]]
}

# ---------------------------------------------------------------------------
# Volume enumeration (§J: refuses to run if the enumeration fails)
# ---------------------------------------------------------------------------

# The running-server discovery (assert_postgres_server_coverage) asks the engine
# `docker ps --filter label=org.gremion.postgres --filter
# label=com.docker.compose.project=<stack>-state`. Every docker shim in this file
# is built through shim_docker_engine, which answers that query from a fixture
# before handing every other call to the shim's own body: one line per labelled
# running container, "<compose project> <compose service>". The default is the
# kernel server alone. The project filter is honoured, so a container of another
# stack on the same engine is only returned when the query names its project.
# A file named .ps-fails makes the query itself fail. A file named .pg-users
# gives servers their OWN superuser, one "<service> <user>" per line (the kernel
# server is `postgres`, every module and service server has its own, as
# POSTGRES_USER in the container): for such a server the engine answers
# `printenv` with that user, refuses `psql` without `-d postgres` (a role's
# default database is named after it) and refuses any `-U` that is not that user.
# Servers not named there accept any user, as before.
set_running_pg() {   # $@ = "<project> <service>" lines
    printf '%s\n' "$@" > "${GREMION_ROOT}/.pg-containers"
}

shim_docker_engine() {   # $1 = the shim body for every call that is not `docker ps`
    local prelude
    prelude='if [ "$1" = ps ]; then
  [ -f "$GREMION_ROOT/.ps-fails" ] && exit 1
  proj=""
  for a in "$@"; do
    case "$a" in label=com.docker.compose.project=*) proj="${a#label=com.docker.compose.project=}" ;; esac
  done
  case "$*" in *"label=com.docker.compose.service=nextcloud-cron"*)
    # As docker ps: .nc-cron holds the id of a running container, .nc-cron-idle
    # "<id> <state>" lines of others, newest first. Without -a and without a
    # status filter only running, restarting and paused ones are listed.
    [ "$proj" = staging-state ] || exit 0
    all=""; states=""
    for a in "$@"; do
      case "$a" in
        -a|-aq|--all) all=yes ;;
        status=*) states="$states ${a#status=} " ;;
      esac
    done
    if [ -n "$all" ] && [ -f "$GREMION_ROOT/.ps-all-fails" ]; then exit 1; fi
    { if [ -f "$GREMION_ROOT/.nc-cron" ]; then echo "$(cat "$GREMION_ROOT/.nc-cron") running"; fi
      if [ -f "$GREMION_ROOT/.nc-cron-idle" ]; then cat "$GREMION_ROOT/.nc-cron-idle"; fi
    } | while read -r id st; do
      if [ -n "$states" ]; then
        case "$states" in *" $st "*) ;; *) continue ;; esac
      elif [ -z "$all" ]; then
        case "$st" in running|restarting|paused) ;; *) continue ;; esac
      fi
      case "$*" in *.State*) echo "$id $st" ;; *) echo "$id" ;; esac
    done
    exit 0 ;;
  esac
  if [ -f "$GREMION_ROOT/.pg-containers" ]; then fixture="$(cat "$GREMION_ROOT/.pg-containers")"
  else fixture="staging-state postgres"; fi
  printf "%s\n" "$fixture" | while read -r p s; do
    [ "$p" = "$proj" ] && [ -n "$s" ] && printf "%s\n" "$s"
  done
  exit 0
fi
case "$*" in *" exec -T "*)
  svc=""; usr=""; prev=""
  for a in "$@"; do
    [ "$prev" = "-T" ] && svc="$a"
    [ "$prev" = "-U" ] && usr="$a"
    prev="$a"
  done
  want=""
  if [ -f "$GREMION_ROOT/.pg-users" ]; then
    want="$(while read -r s u; do if [ "$s" = "$svc" ]; then printf "%s" "$u"; fi; done < "$GREMION_ROOT/.pg-users")"
  fi
  if [ -n "$want" ]; then
    case "$*" in
      *printenv*) printf "%s\n" "$want"; exit 0 ;;
      *psql*) case "$*" in *" -d postgres "*) ;; *) echo "psql: FATAL: database does not exist" >&2; exit 2 ;; esac ;;
    esac
    case "$*" in
      *" -U "*) [ "$usr" = "$want" ] || { echo "FATAL: role ${usr} does not exist" >&2; exit 2; } ;;
    esac
  fi ;;
esac'
    shim docker "${prelude}"$'\n'"$1"
}

shim_docker_ok() {
    shim_docker_engine 'case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\nstaging-state_nats\n" ;;
       *"project=staging-mail"*)  printf "staging-mail_spool\n" ;;
     esac ;;
  "volume inspect")
     [ -f "$GREMION_ROOT/.volume-missing-$3" ] && exit 1
     exit 0 ;;
esac
exit 0'
}

@test "enumeration unions both project queries and the seven external volumes" {
    shim_baseline; shim_docker_ok
    run "$BACKUP"
    [[ "$output" == *"volumes enumerated: 10"* ]]
    # Repeated --filter label= is ANDed by docker, so the two projects MUST be
    # two calls; one call with both filters returns nothing.
    assert_recorded docker "volume ls -q --filter label=com.docker.compose.project=staging-state"
    assert_recorded docker "volume ls -q --filter label=com.docker.compose.project=staging-mail"
}

@test "an enumeration that returns zero volumes refuses to back up" {
    shim_baseline
    shim docker 'exit 0'
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"volume enumeration returned zero volumes"* ]]
}

@test "a declared external volume that is absent fails by name" {
    shim_baseline; shim_docker_ok
    touch "${GREMION_ROOT}/.volume-missing-staging_tenant_secrets"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"enumerated volume absent: staging_tenant_secrets"* ]]
}

# ---------------------------------------------------------------------------
# Kernel dump driver
# ---------------------------------------------------------------------------

@test "the kernel dump script is handed BACKUP_DIR and POSTGRES_USER" {
    shim_baseline; shim_docker_ok
    run "$BACKUP"
    grep -qF "kernel-backup BACKUP_DIR=${GREMION_ROOT}/backups" "$SHIM_LOG"
    grep -qF "kernel-backup POSTGRES_USER=postgres" "$SHIM_LOG"
    # The staged tree is …/backups/current — the path Task 10 searches for.
    [ -s "${GREMION_ROOT}/backups/current/keycloak.sql.gz" ]
    [ ! -d "${GREMION_ROOT}/backups/staging" ]
}

@test "the kernel dump script never gets this repository or the off-site bucket" {
    shim_baseline; shim_docker_ok
    run "$BACKUP"
    # Its own `restic forget --keep-within 30d --prune` must not be able to
    # reach the real repository, and its rclone phase must be skipped.
    [ -s "$SHIM_LOG" ]
    # refute_recorded, not `! grep`: mid-body, a !-negated grep cannot fail.
    refute_recorded kernel-backup "RESTIC_REPOSITORY=${GREMION_ROOT}/backups/repo"
    grep -qF "kernel-backup RESTIC_REPOSITORY=${GREMION_ROOT}/runtime/kernel-backup/scratch-repo" "$SHIM_LOG"
    grep -qF "kernel-backup RCLONE_BUCKET=[]" "$SHIM_LOG"
}

@test "the kernel dump script gets an absolute COMPOSE_FILE" {
    shim_baseline; shim_docker_ok
    run "$BACKUP"
    grep -qF "kernel-backup COMPOSE_FILE=${GREMION_ROOT}/current/docker-compose.yml:${GREMION_ROOT}/current/docker-compose.pins.yml" "$SHIM_LOG"
}

@test "the driver leaves no generated .env and no scratch repository behind" {
    shim_baseline; shim_docker_ok
    run "$BACKUP"
    [ ! -f "${GREMION_ROOT}/runtime/kernel-backup/.env" ]
    [ ! -d "${GREMION_ROOT}/runtime/kernel-backup/scratch-repo" ]
}

@test "an absent kernel dump script is a precondition failure (exit 2)" {
    shim_baseline; shim_docker_ok
    rm -f "${GREMION_ROOT}/current/scripts/backup.sh"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"kernel dump script absent"* ]]
}

# ---------------------------------------------------------------------------
# Database coverage (§J: enumerated from the running system)
# ---------------------------------------------------------------------------

shim_docker_with_pg() {   # $1 = extra databases beyond the kernel three
    local extra="${1:-t_pilot}"
    shim_docker_engine "case \"\$1 \$2\" in
  \"volume ls\")
     case \"\$*\" in
       *\"project=staging-state\"*) printf \"staging-state_pgdata\nstaging-state_nats\n\" ;;
       *\"project=staging-mail\"*)  printf \"staging-mail_spool\n\" ;;
     esac ;;
  \"volume inspect\") exit 0 ;;
  \"compose exec\"|\"compose \"*)
     case \"\$*\" in
       *count*)       printf \"5\n\" ;;
       *pg_database*) printf \"control\ngremion\nkeycloak\npostgres\n${extra}\n\" ;;
       *pg_dump*)     [ -f \"\$GREMION_ROOT/.empty-dump\" ] || printf \"PGDUMP\" ;;
     esac ;;
  \"image inspect\") echo \"alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001\" ;;
  run) exit 0 ;;
esac
exit 0"
}

@test "every database the running Postgres reports is dumped, not just the kernel three" {
    shim_baseline; shim_docker_with_pg "t_pilot"
    run "$BACKUP"
    [[ "$output" == *"every enumerated database has a non-empty dump (5)"* ]]
    [ -s "${GREMION_ROOT}/backups/current/postgres__t_pilot.sql.gz" ]
    [ -s "${GREMION_ROOT}/backups/current/postgres__postgres.sql.gz" ]
}

@test "the kernel three are not dumped twice" {
    shim_baseline; shim_docker_with_pg "t_pilot"
    run "$BACKUP"
    # keycloak/gremion/control came from the kernel script; pg_dump must only
    # have been asked for the databases it did not produce.
    # NOT `! assert_recorded`: a !-negated command is exempt from the ERR trap
    # bats detects a failure with, so mid-body it asserts nothing at all. Drill
    # D4 (review round 4) proved it — the kernel three WERE re-dumped and this
    # test stayed green. refute_recorded (Task 1) is the real negative.
    refute_recorded docker "pg_dump -U postgres keycloak"
    assert_recorded docker "pg_dump -U postgres t_pilot"
}

@test "an empty dump for an enumerated database fails by name" {
    shim_baseline; shim_docker_with_pg "t_pilot"
    touch "${GREMION_ROOT}/.empty-dump"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"no dump for enumerated database: postgres"* ]]
}

@test "an enumeration that returns zero databases refuses to back up" {
    shim_baseline
    shim_docker_engine 'case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
esac
exit 0'
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"database enumeration returned zero databases"* ]]
}

# ---------------------------------------------------------------------------
# Volume archives
# ---------------------------------------------------------------------------

shim_docker_full() {   # everything above plus a `docker run … tar` that writes
    shim_docker_engine 'out="$GREMION_ROOT/backups/current/volumes"
# The job service of a test that declares one (.nc-cron, or .nc-cron-idle for
# one that is not running):
# .nc-stopped is its state, and the switches make a stop or a start fail.
case "$1" in
  stop)
     # .stop-interrupted: the program gets SIGTERM while its stop is under way.
     # The client ends; the engine finishes the stop on its own a little later
     # (.nc-stopping until then), and a start in between changes nothing.
     if [ -f "$GREMION_ROOT/.stop-interrupted" ]; then
       rm -f "$GREMION_ROOT/.stop-interrupted"
       : > "$GREMION_ROOT/.nc-stopping"
       ( sleep 5; : > "$GREMION_ROOT/.nc-stopped"; rm -f "$GREMION_ROOT/.nc-stopping" ) >/dev/null 2>&1 3>&- &
       kill -TERM "$PPID"
       sleep 1
       exit 143
     fi
     # a further stop returns when the container is down
     while [ -f "$GREMION_ROOT/.nc-stopping" ]; do sleep 0.2; done
     # .stop-waits-for-reader: the stop returns once the reader of the output of
     # the run has gone and left .reader-gone
     if [ -f "$GREMION_ROOT/.stop-waits-for-reader" ]; then
       for _ in $(seq 100); do [ -f "$GREMION_ROOT/.reader-gone" ] && break; sleep 0.1; done
     fi
     : > "$GREMION_ROOT/.nc-stopped"
     [ -f "$GREMION_ROOT/.stop-fails" ] && exit 1
     exit 0 ;;
  start)
     [ -f "$GREMION_ROOT/.start-signals" ] && kill -TERM "$PPID"
     [ -f "$GREMION_ROOT/.start-does-nothing" ] || rm -f "$GREMION_ROOT/.nc-stopped"
     exit 0 ;;
  inspect)
     case "$*" in
       *.Mounts*)        printf "staging-state_nextcloud-data\n\n" ;;
       *.State.Running*) if [ -f "$GREMION_ROOT/.nc-stopped" ]; then echo false; else echo true; fi ;;
     esac
     exit 0 ;;
esac
case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\nstaging-state_nats\n"
          if [ -f "$GREMION_ROOT/.nc-cron" ] || [ -f "$GREMION_ROOT/.nc-cron-idle" ]; then
            printf "staging-state_nextcloud-data\n"
          fi ;;
       *"project=staging-mail"*)  printf "staging-mail_spool\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
  "image inspect") echo "alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001" ;;
  "compose exec"|"compose "*)
     case "$*" in
       *count*)       printf "5\n" ;;
       *pg_database*) printf "control\ngremion\nkeycloak\npostgres\nt_pilot\n" ;;
       *pg_dump*)     [ -f "$GREMION_ROOT/.empty-dump" ] || printf "PGDUMP" ;;
     esac ;;
  pull*) [ -f "$GREMION_ROOT/.pull-fails" ] && exit 1 ; exit 0 ;;
  run*)
     case "$*" in
     *":/out "*)
        prev=""; tarfile=""
        for a in "$@"; do [ "$prev" = "-cf" ] && tarfile="$a"; prev="$a"; done
        mkdir -p "$out"
        # .tar-signal holds "<volume> <signal>": the program that started the
        # archive of that volume gets the signal while the archive runs.
        if [ -f "$GREMION_ROOT/.tar-signal" ]; then
          read -r sv sg < "$GREMION_ROOT/.tar-signal"
          case "$*" in *"-v ${sv}:/v:ro "*) kill "-${sg}" "$PPID"; sleep 1; exit 1 ;; esac
        fi
        # .tar-fails holds "<volume> <count>": that many archive runs of the
        # volume leave a partial file and exit 1.
        if [ -f "$GREMION_ROOT/.tar-fails" ]; then
          read -r fv fn < "$GREMION_ROOT/.tar-fails"
          case "$*" in *"-v ${fv}:/v:ro "*)
            if [ "$fn" -gt 0 ]; then
              printf "%s %s\n" "$fv" "$((fn - 1))" > "$GREMION_ROOT/.tar-fails"
              printf "partial" > "${out}/${tarfile#/out/}"
              echo "tar: cannot read a file" >&2
              exit 1
            fi ;;
          esac
        fi
        printf "tar-stub" > "${out}/${tarfile#/out/}"
        # .nc-comes-up: a job service container runs from this archive run on
        if [ -f "$GREMION_ROOT/.nc-comes-up" ]; then
          cp "$GREMION_ROOT/.nc-comes-up" "$GREMION_ROOT/.nc-cron"
        fi
        ;;
     *)
        # A read-only container read of a host directory (the kept exports):
        # `docker run --rm -v <dir>:/v:ro <image> <command using /v>`. The command
        # runs here with /v swapped for <dir>; when ROOT_RUN is set it runs
        # through that prefix, which stands for the container being root.
        if [ -f "$GREMION_ROOT/.run-copies-nothing" ]; then
          case "$*" in *"tar -cf - "*) tar -cf - -T /dev/null; exit 0 ;; esac
        fi
        shift
        src=""
        while [ $# -gt 0 ]; do
          case "$1" in --rm) shift ;; -v) src="${2%%:/v:ro}"; shift 2 ;; *) break ;; esac
        done
        shift
        args=(); for a in "$@"; do args+=("${a//\/v/$src}"); done
        if [ -f "$GREMION_ROOT/.run-copies-short" ] && [ "$1" = tar ]; then
          t="$(mktemp -d)"; tar -cf - -C "$src" . | tar -xf - -C "$t"
          find "$t" -type f -exec truncate -s 1 {} +
          tar -cf - -C "$t" .; rm -rf "$t"; exit 0
        fi
        exec ${ROOT_RUN:-} "${args[@]}"
        ;;
     esac
     ;;
esac
exit 0'
}

@test "one archive is written per enumerated volume" {
    shim_baseline; shim_docker_full
    run "$BACKUP"
    local d="${GREMION_ROOT}/backups/current/volumes"
    [ -s "${d}/staging-state_pgdata.tar" ]
    [ -s "${d}/staging-state_nats.tar" ]
    [ -s "${d}/staging-mail_spool.tar" ]
    [ -s "${d}/staging_traefik_acme.tar" ]
    [ -s "${d}/staging_tenant_secrets.tar" ]
    [ -s "${d}/staging_mail_data.tar" ]
    # TASK-040: the app tier's two external config volumes
    [ -s "${d}/staging_config_data.tar" ]
    [ -s "${d}/staging_tenant_config_data.tar" ]
    # TASK-024 (G7): the NATS seeds and the rendered accounts file
    [ -s "${d}/staging_nats_secrets.tar" ]
    [ -s "${d}/staging_nats_accounts.tar" ]
    [[ "$output" == *"archived 10 volume(s) with alpine@sha256:00000000"* ]]
}

@test "the archive container mounts each volume read-only" {
    shim_baseline; shim_docker_full
    run "$BACKUP"
    assert_recorded docker "-v staging-state_pgdata:/v:ro"
}

@test "an archive image that cannot be pulled fails the run" {
    shim_baseline; shim_docker_full
    touch "${GREMION_ROOT}/.pull-fails"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"cannot pull archive image alpine:3.22"* ]]
}

archive_runs_of() {   # $1 = volume: how often its archive container was started
    grep -c -- "-v ${1}:/v:ro " "$SHIM_LOG" || true
}

@test "a volume archive that fails is run again from the start and the run is ok" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    echo "staging-state_nats 2" >"${GREMION_ROOT}/.tar-fails"
    run "$BACKUP"
    [ "$status" -eq 0 ]
    [ "$(archive_runs_of staging-state_nats)" -eq 3 ]
    [ "$(archive_runs_of staging-state_pgdata)" -eq 1 ]
    [[ "$output" == *"BACKUP-WARN: archive of volume staging-state_nats failed (try 1 of 3)"* ]]
    [[ "$output" == *"BACKUP-WARN: archive of volume staging-state_nats failed (try 2 of 3)"* ]]
    [ "$(cat "${GREMION_ROOT}/backups/current/volumes/staging-state_nats.tar")" = "tar-stub" ]
}

@test "a volume archive that fails three times fails the run and names the volume" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    echo "staging-state_nats 9" >"${GREMION_ROOT}/.tar-fails"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [ "$(archive_runs_of staging-state_nats)" -eq 3 ]
    [[ "$output" == *"archive failed for volume staging-state_nats"* ]]
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
}

@test "a run ended by SIGTERM is reported as failed, not as ok, and is not retried" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    echo "staging-state_nats TERM" >"${GREMION_ROOT}/.tar-signal"
    run "$BACKUP"
    [ "$status" -eq 143 ]
    [ "$(archive_runs_of staging-state_nats)" -eq 1 ]
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
    [ ! -f "${GREMION_ROOT}/runtime/last-backup-daily.json" ]
    [[ "$output" == *'BACKUP-RESULT {"state":"failed"'*'"exitCode":143}'* ]]
}

# ---------------------------------------------------------------------------
# Nextcloud's job service is held stopped while the volume it mounts is archived
# ---------------------------------------------------------------------------

with_job_service() {   # a stack that runs nextcloud-cron, container id cron0001
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    echo cron0001 >"${GREMION_ROOT}/.nc-cron"
}

# The recorded stops, starts and archive runs from the stop to the start, one
# word each: "stop:<id> <volume>... start:<id> ".
job_service_window() {
    awk '/^docker (stop|start) / { print $2 ":" $3; next }
         /^docker run / && /:\/out / { for (i = 1; i <= NF; i++) if ($i ~ /:\/v:ro$/) { v = $i; sub(/:\/v:ro$/, "", v); print v } }' "$SHIM_LOG" \
        | tr '\n' ' ' | grep -o 'stop:cron0001 .*start:cron0001 ' || true
}

@test "the job service is stopped while the Nextcloud volume is archived, and only then" {
    with_job_service
    run "$BACKUP"
    [ "$status" -eq 0 ]
    [ "$(job_service_window)" = "stop:cron0001 staging-state_nextcloud-data start:cron0001 " ]
    [ "$(grep -c '^docker stop ' "$SHIM_LOG")" -eq 1 ]
    [ "$(grep -c '^docker start ' "$SHIM_LOG")" -eq 1 ]
    [ "$(archive_runs_of staging-state_nats)" -eq 1 ]
    [[ "$output" == *"nextcloud-cron runs again"* ]]
}

@test "the job service stays stopped over the retries and is started when the last one fails" {
    with_job_service
    echo "staging-state_nextcloud-data 9" >"${GREMION_ROOT}/.tar-fails"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    local d=staging-state_nextcloud-data
    [ "$(job_service_window)" = "stop:cron0001 $d $d $d start:cron0001 " ]
    [[ "$output" == *"archive failed for volume $d"* ]]
}

@test "the job service is started when a signal ends the run, and a second signal does not cut the report" {
    with_job_service
    echo "staging-state_nextcloud-data TERM" >"${GREMION_ROOT}/.tar-signal"
    touch "${GREMION_ROOT}/.start-signals"
    run "$BACKUP"
    [ "$status" -eq 143 ]
    [ "$(job_service_window)" = "stop:cron0001 staging-state_nextcloud-data start:cron0001 " ]
    [ ! -e "${GREMION_ROOT}/.nc-stopped" ]
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
    assert_recorded curl "https://alerts.example.org/hook"
}

@test "a job service that cannot be stopped fails the run and is started all the same" {
    with_job_service
    touch "${GREMION_ROOT}/.stop-fails"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"cannot stop nextcloud-cron (cron0001)"* ]]
    assert_recorded docker "start cron0001"
    [ ! -e "${GREMION_ROOT}/.nc-stopped" ]
    # no stop was seen to end, so the log does not vouch for the service
    [[ "$output" == *"a stop of nextcloud-cron did not end cleanly"* ]]
    [[ "$output" != *"nextcloud-cron runs again"* ]]
}

@test "a stop of the job service that is under way when the run is ended is waited for before the start" {
    with_job_service
    touch "${GREMION_ROOT}/.stop-interrupted"
    run "$BACKUP"
    local i
    for i in $(seq 100); do [ -e "${GREMION_ROOT}/.nc-stopping" ] || break; sleep 0.1; done
    [ ! -e "${GREMION_ROOT}/.nc-stopping" ]
    [ ! -e "${GREMION_ROOT}/.nc-stopped" ]
    [ "$status" -eq 143 ]
    [[ "$output" == *"nextcloud-cron runs again"* ]]
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
}

# Runs the backup into a reader that goes away at the line "stopping
# nextcloud-cron", so the next line is written with the service stopped. $1 =
# what env does with SIGPIPE before the program starts; the output of the test is
# the status of the program.
run_until_the_reader_goes() {
    touch "${GREMION_ROOT}/.stop-waits-for-reader"
    run bash -c 'env "$1" "$2" 2>&1 \
        | { grep -m1 -qF "stopping nextcloud-cron"; exec 0<&-; : >"$GREMION_ROOT/.reader-gone"; }
        echo "status=${PIPESTATUS[0]}"' _ "$1" "$BACKUP"
}

reported_failed_and_job_service_started() {
    [ "$(job_service_window)" = "stop:cron0001 staging-state_nextcloud-data start:cron0001 " ]
    [ ! -e "${GREMION_ROOT}/.nc-stopped" ]
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
    [ ! -f "${GREMION_ROOT}/runtime/last-backup-daily.json" ]
    assert_recorded curl "https://alerts.example.org/hook"
}

# No archive fails here: the last status before the broken write is 0, so only
# the trap on PIPE keeps the run from being recorded as good.
@test "a run ended by SIGPIPE, its output reader gone, is reported as failed and the job service is started" {
    with_job_service
    run_until_the_reader_goes --default-signal=PIPE
    [ "$output" = "status=141" ]
    reported_failed_and_job_service_started
}

@test "where the caller ignores SIGPIPE, a run whose output reader is gone is reported as failed too" {
    with_job_service
    echo "staging-state_nextcloud-data 1" >"${GREMION_ROOT}/.tar-fails"
    run_until_the_reader_goes --ignore-signal=PIPE
    [ "$output" = "status=1" ]
    reported_failed_and_job_service_started
}

@test "a job service that does not run again fails the run by name, after the copy was made" {
    with_job_service
    touch "${GREMION_ROOT}/.start-does-nothing"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"docker start cron0001"* ]]
    [[ "$output" != *"nextcloud-cron runs again"* ]]
    assert_recorded rclone "sync "
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
}

idle_job_service() {   # $@ = "<id> <state>" lines of containers that are not running
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    printf '%s\n' "$@" >"${GREMION_ROOT}/.nc-cron-idle"
}

@test "a job service that is there but not running is left as it is, and the run fails by name after the copy was made" {
    idle_job_service "cron0001 exited"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-WARN: nextcloud-cron is not running (exited) and is left as it is"*"docker start cron0001"* ]]
    [[ "$output" == *"nextcloud-cron did not run during this backup"*"docker start cron0001"* ]]
    [[ "$output" != *"ok=true"* ]]
    refute_recorded docker "docker stop "
    refute_recorded docker "docker start "
    [ "$(archive_runs_of staging-state_nextcloud-data)" -eq 1 ]
    assert_recorded rclone "sync "
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
    [ ! -f "${GREMION_ROOT}/runtime/last-backup-daily.json" ]
    [[ "$output" == *'BACKUP-RESULT {"state":"failed"'*'"exitCode":1}'* ]]
}

@test "a paused job service stays paused, and the run fails with the command that ends the pause" {
    idle_job_service "cron0001 paused"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"nextcloud-cron did not run during this backup"*"docker unpause cron0001"* ]]
    [[ "$output" != *"docker start cron0001"* ]]
    refute_recorded docker "docker stop "
    refute_recorded docker "docker start "
}

# A recreate that did not finish: the old container has exited, the new one was
# only created. docker ps lists the newest first.
@test "of several job service containers that do not run, the newest is named" {
    idle_job_service "cron0002 created" "cron0001 exited"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"nextcloud-cron did not run during this backup"*"docker start cron0002"* ]]
    [[ "$output" != *"cron0001"* ]]
}

@test "a run that fails for another reason names the job service that does not run too" {
    idle_job_service "cron0001 exited"
    echo "staging-state_nats 9" >"${GREMION_ROOT}/.tar-fails"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"docker start cron0001"* ]]
    [[ "$output" == *"archive failed for volume staging-state_nats"* ]]
}

@test "an old job service container beside the running one is not counted" {
    with_job_service
    echo "cron0000 exited" >"${GREMION_ROOT}/.nc-cron-idle"
    run "$BACKUP"
    [ "$status" -eq 0 ]
    [ "$(job_service_window)" = "stop:cron0001 staging-state_nextcloud-data start:cron0001 " ]
    [[ "$output" != *"cron0000"* ]]
    [[ "$output" != *"is not running"* ]]
}

@test "a job service that is restarting is stopped and started like a running one" {
    idle_job_service "cron0001 restarting"
    run "$BACKUP"
    [ "$status" -eq 0 ]
    [ "$(job_service_window)" = "stop:cron0001 staging-state_nextcloud-data start:cron0001 " ]
}

# A container that is being recreated while the backup runs.
@test "a job service that runs again by the end of the backup does not fail the run" {
    idle_job_service "cron0001 exited"
    echo cron0002 >"${GREMION_ROOT}/.nc-comes-up"
    run "$BACKUP"
    [ "$status" -eq 0 ]
    [[ "$output" == *"ok=true"* ]]
    refute_recorded docker "docker stop "
    refute_recorded docker "docker start "
}

@test "a docker ps that cannot say whether a job service exists fails the run" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    touch "${GREMION_ROOT}/.ps-all-fails"
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"docker ps failed while looking for nextcloud-cron"* ]]
}

@test "a stack without the job service stops and starts nothing" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP"
    [ "$status" -eq 0 ]
    assert_recorded docker "label=com.docker.compose.service=nextcloud-cron"
    refute_recorded docker "docker stop "
    refute_recorded docker "docker start "
}

@test "the archive container of a job service volume and of any other runs under an init" {
    with_job_service
    run "$BACKUP"
    [ "$status" -eq 0 ]
    assert_recorded docker "run --rm --init -v staging-state_nextcloud-data:/v:ro"
    assert_recorded docker "run --rm --init -v staging-state_pgdata:/v:ro"
}

# ---------------------------------------------------------------------------
# Object storage: none on the pilot (TRD-066), plumbing removed (TRD-354)
# ---------------------------------------------------------------------------

@test "the bucket class is always zero and no object-storage client runs" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP"
    [ "$status" -eq 0 ]
    [ "$(jq -r '.artefacts.buckets' "${GREMION_ROOT}/runtime/last-backup.json")" = "0" ]
    [ -s "$SHIM_LOG" ]
    run grep -wE 'mc|minio' "$SHIM_LOG"
    [ "$status" -eq 1 ]
}

@test "a MINIO_* key left in state.env is refused (exit 2, TRD-066) and its value is never printed" {
    shim_baseline; shim_docker_full
    {
        echo 'MINIO_ENDPOINT=http://127.0.0.1:9000'
        echo 'MINIO_SECRET_KEY=leftoversecretvalue'
    } >>"${GREMION_ROOT}/etc/env/state.env"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"object-storage key(s) in"*"MINIO_ENDPOINT"*"MINIO_SECRET_KEY"* ]]
    [[ "$output" != *"leftoversecretvalue"* ]]
    # refused before any work: nothing was staged
    [ ! -e "${GREMION_ROOT}/backups/current" ]
    # ...but reported on the alert channel and in the report, as every other
    # failed run is: a nightly that stops on a stale key must not go quiet
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
    grep -q '^curl .*-X POST' "$SHIM_LOG"
    ! grep -q leftoversecretvalue "${GREMION_ROOT}/runtime/last-backup.json" "$SHIM_LOG"
}

@test "a *_S3_* key left in state.env is refused (exit 2)" {
    shim_baseline; shim_docker_full
    echo 'SYNAPSE_MEDIA_S3_ENDPOINT=http://127.0.0.1:9000' >>"${GREMION_ROOT}/etc/env/state.env"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"object-storage key(s) in"*"SYNAPSE_MEDIA_S3_ENDPOINT"* ]]
}

# ---------------------------------------------------------------------------
# etc copy + the N21 backup-key guard
# ---------------------------------------------------------------------------

plant_etc_tree() {
    mkdir -p "${GREMION_ROOT}/etc/secrets/tenants/pilot"
    echo 'platform-secret' >"${GREMION_ROOT}/etc/secrets/platform.env"
    echo 'tenant-key'      >"${GREMION_ROOT}/etc/secrets/tenants/pilot.backup-key"
    echo 'nested-key'      >"${GREMION_ROOT}/etc/secrets/tenants/pilot/rotated.backup-key"
}

# assert_rsync_excludes PATTERN -- some recorded rsync call has PATTERN as the word right after an
# --exclude, whole. A substring test is not enough here: '*_backup_key' is a prefix of
# '*_backup_key.tmp-*', so it would pass with the shorter pattern gone.
assert_rsync_excludes() {
    if grep '^rsync ' "$SHIM_LOG" 2>/dev/null | awk -v p="$1" '{ for (i = 1; i < NF; i++) if ($i == "--exclude" && $(i + 1) == p) found = 1 } END { exit !found }'; then
        return 0
    fi
    echo "FAIL: no recorded rsync call excludes exactly: $1" >&2
    grep '^rsync ' "$SHIM_LOG" >&2 || true
    return 1
}

# An rsync that ignores every --exclude: the guard, not rsync, is under test.
# `*backup-key*` is skipped with the flags because the EXCLUDE PATTERNS are
# passed as their own argv words; without that this shim would mistake the
# first pattern for the source path and fail before the guard ever ran.
shim_rsync_ignoring_excludes() {
    shim rsync 'src=""; dst=""
for a in "$@"; do case "$a" in -*|*backup-key*|*backup_key*) ;; *) if [ -z "$src" ]; then src="$a"; else dst="$a"; fi ;; esac; done
mkdir -p "$dst"
cp -a "${src%/}/." "$dst/"'
}

shim_rsync_honouring_excludes() {
    shim rsync 'src=""; dst=""
for a in "$@"; do case "$a" in -*|--exclude|*backup-key*|*backup_key*) ;; *) if [ -z "$src" ]; then src="$a"; else dst="$a"; fi ;; esac; done
mkdir -p "$dst"
( cd "${src%/}" && find . -type f ! -name "*.backup-key*" ! -name "*_backup_key*" -exec cp --parents {} "$dst" \; )'
}

@test "a backup-key that reaches the staged tree fails the run (guard watched RED)" {
    shim_baseline; shim_docker_full; plant_etc_tree
    shim_rsync_ignoring_excludes
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"backup-key present in staged tree"* ]]
    [[ "$output" == *"per-tenant backup keys must never enter a backup (N21)"* ]]
}

@test "an etc tree with the keys excluded passes the guard" {
    shim_baseline; shim_docker_full; plant_etc_tree
    shim_rsync_honouring_excludes
    run "$BACKUP"
    [[ "$output" == *"no per-tenant backup key file in the staged etc tree"* ]]
    [ -s "${GREMION_ROOT}/backups/current/etc/secrets/platform.env" ]
}

@test "the etc copy excludes backup-keys at any depth, not only directly under tenants/" {
    shim_baseline; shim_docker_full
    # `--exclude 'secrets/tenants/*.backup-key'` alone leaves nested keys in;
    # both patterns must be passed.
    run "$BACKUP"
    assert_rsync_excludes 'secrets/tenants/*.backup-key'
    assert_rsync_excludes '*.backup-key'
}

# The key files the provisioner writes are tenant_<slug>_backup_key (secretName in
# the provisioner's customer adapters), with underscores. The etc copy excludes
# that spelling as well as *.backup-key, and the guard looks for both and reads
# the whole staged tree, not just etc/.
plant_provisioner_key() {
    mkdir -p "${GREMION_ROOT}/etc/secrets/tenants"
    echo 'platform-secret' >"${GREMION_ROOT}/etc/secrets/platform.env"
    echo 'KEYMATERIAL-9f3a' >"${GREMION_ROOT}/etc/secrets/tenants/tenant_acme_backup_key"
}

@test "a provisioner-named tenant key that reaches the staged etc tree fails the run and is named, not printed" {
    shim_baseline; shim_docker_full; plant_provisioner_key
    shim_rsync_ignoring_excludes
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"backup-key present in staged tree"* ]]
    [[ "$output" == *"etc/secrets/tenants/tenant_acme_backup_key"* ]]
    [[ "$output" != *"KEYMATERIAL-9f3a"* ]]
}

@test "the etc copy excludes the provisioner-named tenant key files" {
    shim_baseline; shim_docker_full
    run "$BACKUP"
    assert_rsync_excludes '*_backup_key'
}

@test "a tenant key outside etc/ that reaches the staged tree fails the run (the guard reads the whole tree)" {
    shim_baseline; shim_docker_full; shim_restic_ok; plant_etc_tree
    shim_rsync_honouring_excludes
    local rel; rel="$(compose_export_dir_rel)"
    mkdir -p "${GREMION_ROOT}/${rel}/acme"
    echo 'KEYMATERIAL-9f3a' >"${GREMION_ROOT}/${rel}/acme/tenant_acme_backup_key"
    run "$BACKUP" --label nightly-k
    [ "$status" -eq 1 ]
    [[ "$output" == *"backup-key present in staged tree"* ]]
    [[ "$output" == *"${rel}/acme/tenant_acme_backup_key"* ]]
    [[ "$output" != *"KEYMATERIAL-9f3a"* ]]
}

# A writer that was killed between creating its temp file and renaming it leaves
# <key file>.tmp-<pid> behind; that file holds the same key material.
@test "a leftover temp file of a tenant key that reaches the staged etc tree fails the run and is named" {
    shim_baseline; shim_docker_full
    mkdir -p "${GREMION_ROOT}/etc/secrets/tenants"
    echo 'platform-secret' >"${GREMION_ROOT}/etc/secrets/platform.env"
    echo 'KEYMATERIAL-9f3a' >"${GREMION_ROOT}/etc/secrets/tenants/tenant_acme_backup_key.tmp-123"
    shim_rsync_ignoring_excludes
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"etc/secrets/tenants/tenant_acme_backup_key.tmp-123"* ]]
    [[ "$output" != *"KEYMATERIAL-9f3a"* ]]
}

@test "a leftover temp file of a hyphenated tenant key that reaches the staged etc tree fails the run" {
    shim_baseline; shim_docker_full
    mkdir -p "${GREMION_ROOT}/etc/secrets/tenants"
    echo 'platform-secret' >"${GREMION_ROOT}/etc/secrets/platform.env"
    echo 'KEYMATERIAL-9f3a' >"${GREMION_ROOT}/etc/secrets/tenants/pilot.backup-key.tmp-77"
    shim_rsync_ignoring_excludes
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"etc/secrets/tenants/pilot.backup-key.tmp-77"* ]]
}

@test "the etc copy excludes the temp files of both tenant key spellings" {
    shim_baseline; shim_docker_full
    run "$BACKUP"
    assert_rsync_excludes '*_backup_key.tmp-*'
    assert_rsync_excludes '*.backup-key.tmp-*'
}

@test "the exclude assertion matches a whole pattern, not a pattern that only starts with it" {
    printf 'rsync -a --exclude *_backup_key.tmp-* /a /b\n' >"$SHIM_LOG"
    run assert_rsync_excludes '*_backup_key'
    [ "$status" -eq 1 ]
    run assert_rsync_excludes '*_backup_key.tmp-*'
    [ "$status" -eq 0 ]
}

# A run that finds a great many key files names five of them and refuses: the listing must not
# end the run early (a pipe closed by the reader is a failed pipeline under pipefail).
@test "a staged tree with a great many tenant key files is refused with the guard's own message, not a signal exit" {
    shim_baseline; shim_docker_full
    mkdir -p "${GREMION_ROOT}/etc/secrets/tenants"
    echo 'platform-secret' >"${GREMION_ROOT}/etc/secrets/platform.env"
    local i pad
    pad="$(printf 'k%.0s' $(seq 1 120))"
    for i in $(seq 1 900); do
        echo 'KEYMATERIAL-9f3a' >"${GREMION_ROOT}/etc/secrets/tenants/tenant_${pad}_${i}_backup_key"
    done
    shim_rsync_ignoring_excludes
    run "$BACKUP"
    [ "$status" -eq 1 ] || { echo "status $status" >&2; return 1; }
    [[ "$output" == *"per-tenant backup keys must never enter a backup (N21)"* ]]
    [[ "$output" != *"KEYMATERIAL-9f3a"* ]]
    [ "$(printf '%s\n' "$output" | grep -c '_backup_key$')" -le 5 ]
}

@test "a tenant key check whose own find fails refuses the run instead of reporting a clean tree" {
    shim_baseline; shim_docker_full; plant_provisioner_key
    shim_rsync_honouring_excludes; shim_restic_ok
    # Fails only for the key-name search (the rsync stand-in's own find carries
    # -exec); every other find in the run still works.
    shim find 'case "$*" in *-exec*) ;; *backup_key*) echo "find: simulated read error" >&2; exit 1 ;; esac
exec /usr/bin/find "$@"'
    run "$BACKUP" --label find-key-1
    [ "$status" -eq 1 ]
    [[ "$output" == *"cannot inspect the staged etc tree for tenant backup keys"* ]]
    [[ "$output" != *"no per-tenant backup key file"* ]]
}

# ---------------------------------------------------------------------------
# kept module exports are on the backup path (BD2b)
# ---------------------------------------------------------------------------

# The host path the compose file bind-mounts at TENANT_EXPORT_DIR, relative to
# the root ("data/module-exports"). Read from the compose file, never typed here.
compose_export_dir_rel() {
    local f="${PROJECT_ROOT}/docker-compose.app.yml" cpath
    cpath="$(sed -n 's/^[[:space:]]*TENANT_EXPORT_DIR:[[:space:]]*//p' "$f" | tr -d '\r' | head -n 1)"
    [ -n "$cpath" ] || { echo "no TENANT_EXPORT_DIR in docker-compose.app.yml" >&2; return 1; }
    sed -n "s#^[[:space:]]*-[[:space:]]*\${GREMION_ROOT:-/opt/gremion}/\([^:]*\):${cpath}\$#\1#p" "$f" | tr -d '\r'
}

# The entries of BACKUP_HOST_DATA_DIRS in gremion-backup, one per line.
backup_host_data_dirs() {
    sed -n 's/^BACKUP_HOST_DATA_DIRS=(\(.*\))[[:space:]]*$/\1/p' "$BACKUP" | tr -s ' ' '\n' | grep -v '^$'
}

@test "TENANT_EXPORT_DIR is bind-mounted from exactly one host path, and that path is on the backup path" {
    local rel
    rel="$(compose_export_dir_rel)"
    [ -n "$rel" ]
    [ "$(printf '%s\n' "$rel" | wc -l)" -eq 1 ]
    backup_host_data_dirs | grep -Fxq -- "$rel" \
        || { echo "bind source '${rel}' is not in BACKUP_HOST_DATA_DIRS: $(backup_host_data_dirs | tr '\n' ' ')" >&2; return 1; }
}

@test "a kept module export is staged into the snapshot tree with its content" {
    shim_baseline; shim_docker_full; shim_restic_ok; plant_etc_tree
    shim_rsync_honouring_excludes
    local rel; rel="$(compose_export_dir_rel)"
    mkdir -p "${GREMION_ROOT}/${rel}/acme/board"
    printf 'dump-bytes' >"${GREMION_ROOT}/${rel}/acme/board/20261101.dump"
    printf 'abc  20261101.dump\n' >"${GREMION_ROOT}/${rel}/acme/board/20261101.dump.sha256"
    run "$BACKUP" --label nightly-x
    [ "$status" -eq 0 ]
    cmp "${GREMION_ROOT}/${rel}/acme/board/20261101.dump" "${GREMION_ROOT}/backups/current/${rel}/acme/board/20261101.dump"
    [ -s "${GREMION_ROOT}/backups/current/${rel}/acme/board/20261101.dump.sha256" ]
    [[ "$output" == *"staged ${rel}: 2 file(s)"* ]]
}

@test "a host with no export directory yet still backs up, staging the path empty" {
    shim_baseline; shim_docker_full; shim_restic_ok; plant_etc_tree
    shim_rsync_honouring_excludes
    run "$BACKUP" --label nightly-y
    [ "$status" -eq 0 ]
    [ -d "${GREMION_ROOT}/backups/current/$(compose_export_dir_rel)" ]
    [ -z "$(find "${GREMION_ROOT}/backups/current/$(compose_export_dir_rel)" -type f)" ]
}

@test "an export file that does not reach the staged tree fails the run (post-condition read from the trees)" {
    shim_baseline; shim_docker_full; shim_restic_ok; plant_etc_tree
    shim_rsync_honouring_excludes
    # The export copy exits 0 and delivers nothing.
    touch "${GREMION_ROOT}/.run-copies-nothing"
    local rel; rel="$(compose_export_dir_rel)"
    mkdir -p "${GREMION_ROOT}/${rel}/acme/board"
    printf 'dump-bytes' >"${GREMION_ROOT}/${rel}/acme/board/20261101.dump"
    run "$BACKUP" --label nightly-z
    [ "$status" -eq 1 ]
    [[ "$output" == *"staged ${rel} differs from the host directory"* ]]
}

@test "a staged export file of the wrong size fails the run (names alone are not the post-condition)" {
    shim_baseline; shim_docker_full; shim_restic_ok; plant_etc_tree
    shim_rsync_honouring_excludes
    local rel; rel="$(compose_export_dir_rel)"
    mkdir -p "${GREMION_ROOT}/${rel}/acme/board"
    printf 'dump-bytes' >"${GREMION_ROOT}/${rel}/acme/board/20261101.dump"
    # The container's tar delivers a truncated file under the right name.
    touch "${GREMION_ROOT}/.run-copies-short"
    run "$BACKUP" --label nightly-s
    [ "$status" -eq 1 ]
    [[ "$output" == *"staged ${rel} differs from the host directory"* ]]
}

# BD2b review HIGH: the export tree is written by tenant-create as root (0700 dirs,
# 0600 files) and the backup runs as the deploy user. Every other test here runs as
# the test user and so cannot see ownership. This one runs the program as the deploy uid (1000, or on a sudo runner the calling user)
# against a root-owned 0700 tree, as the host has it after the first module
# switch-off; the container reads of the shim stand for root through a setuid copy
# of setpriv.
@test "a root-owned 0700 export tree is staged by a deploy-user run, and the run reaches restic" {
    if [ "$(id -u)" -ne 0 ]; then
        # The CI runner is not root but has passwordless sudo: run this one test as
        # root in a nested bats, so it runs there instead of being skipped. A box
        # with neither cannot run it.
        sudo -n true 2>/dev/null || skip "needs root or passwordless sudo to plant a root-owned tree"
        # BATS_ROOT/bin/bats, not `bats`: inside a test PATH leads to the libexec copy,
        # which needs the outer run's environment, and sudo starts a clean one.
        run sudo -n env -i "PATH=${PATH}" "HOME=/root" "DEPLOY_UID=$(id -u)" "DEPLOY_GID=$(id -g)" "${BATS_ROOT}/bin/bats" -f '^a root-owned 0700 export tree is staged' "$BATS_TEST_FILENAME"
        [ "$status" -eq 0 ] || { echo "$output"; return 1; }
        [[ "$output" == *"ok 1 a root-owned 0700 export tree"* ]] || { echo "$output"; return 1; }
        [[ "$output" != *"# skip"* ]] || { echo "the nested root run skipped: $output"; return 1; }
        return 0
    fi
    command -v setpriv >/dev/null 2>&1 || skip "setpriv (util-linux) is not installed"
    shim_baseline; shim_docker_full; shim_restic_ok; plant_etc_tree
    shim_rsync_honouring_excludes
    local rel tree; rel="$(compose_export_dir_rel)"
    tree="${GREMION_ROOT}/${rel}/acme/board"
    mkdir -p "$tree"
    printf 'dump-bytes' >"${tree}/20261101.dump"
    printf 'abc  20261101.dump\n' >"${tree}/20261101.dump.sha256"
    local du="${DEPLOY_UID:-1000}" dg="${DEPLOY_GID:-1000}"
    chown -R "${du}:${dg}" "$GREMION_ROOT"
    # exactly what exportDatabase leaves: root:root, directories 0700, files 0600
    chown -R root:root "${GREMION_ROOT}/${rel}/acme"
    find "${GREMION_ROOT}/${rel}/acme" -type d -exec chmod 700 {} +
    find "${GREMION_ROOT}/${rel}/acme" -type f -exec chmod 600 {} +
    cp "$(command -v setpriv)" "${SHIM_DIR}/rootpriv"
    chown root:root "${SHIM_DIR}/rootpriv"
    chmod 4755 "${SHIM_DIR}/rootpriv"
    export ROOT_RUN="${SHIM_DIR}/rootpriv --reuid=0 --regid=0 --clear-groups"
    # the premise: the deploy user really cannot read that tree
    run setpriv --reuid="$du" --regid="$dg" --clear-groups ls "${GREMION_ROOT}/${rel}/acme"
    [ "$status" -ne 0 ]
    run setpriv --reuid="$du" --regid="$dg" --clear-groups "$BACKUP" --label nightly-u
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    local staged="${GREMION_ROOT}/backups/current/${rel}/acme/board"
    cmp "${tree}/20261101.dump" "${staged}/20261101.dump"
    [ -s "${staged}/20261101.dump.sha256" ]
    # the staged copy belongs to the deploy user, so restic (same user) can read it
    [ "$(stat -c %u "${staged}/20261101.dump")" -eq "$du" ]
    assert_recorded restic "backup"
}

# ---------------------------------------------------------------------------
# restic
# ---------------------------------------------------------------------------

# `.release-snap`   -> one class=snapshot snapshot exists before the forget
# `.keeps-tag`      -> the shim's forget is class-scoped and spares it
# `.snapclass-count`-> N class=snapshot snapshots exist, stable across forget
shim_restic_ok() {
    shim restic 'json_ids() { n="$1"; i=1; sep=""; printf "["
  while [ "$i" -le "$n" ]; do printf "%s{\"short_id\":\"rel%05d\"}" "$sep" "$i"; sep=","; i=$((i+1)); done
  printf "]\n"; }
case "$1" in
  snapshots)
     [ -f "$RESTIC_REPOSITORY/.inited" ] || exit 1
     case "$*" in
       *"class=snapshot"*)
          if [ -f "$GREMION_ROOT/.release-snap" ]; then
            if [ -f "$GREMION_ROOT/.forgot" ] && [ ! -f "$GREMION_ROOT/.keeps-tag" ]; then
              json_ids 0
            else
              json_ids 1
            fi
          elif [ -f "$GREMION_ROOT/.snapclass-count" ]; then
            json_ids "$(cat "$GREMION_ROOT/.snapclass-count")"
          else
            json_ids 0
          fi ;;
       *"label="*) echo "[{\"short_id\":\"aaaaaaaa\"}]" ;;
       *)          echo "[]" ;;
     esac ;;
  init)   mkdir -p "$RESTIC_REPOSITORY"; : > "$RESTIC_REPOSITORY/.inited" ;;
  forget) touch "$GREMION_ROOT/.forgot" ;;
esac
exit 0'
}

@test "the restic snapshot carries label= and class= and its presence is read back" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --label dist-v1.2.3 --class snapshot
    assert_recorded restic "--tag label=dist-v1.2.3"
    assert_recorded restic "--tag class=snapshot"
    [[ "$output" == *"restic snapshot present for label=dist-v1.2.3"* ]]
}

@test "class=daily forgets only class=daily, with the env retention" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --class daily
    assert_recorded restic "forget --tag class=daily"
    assert_recorded restic "--keep-daily 14"
    assert_recorded restic "--keep-weekly 8"
    assert_recorded restic "--keep-monthly 6"
}

@test "class=snapshot runs no forget at all" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --label dist-v1.2.3 --class snapshot
    # refute_recorded, NOT `run assert_recorded`: `run` would overwrite the
    # $output the next line reads, and `! assert_recorded` could not fail here.
    refute_recorded restic "forget"
    [[ "$output" == *"retention untouched"* ]]
}

@test "retention that drops a release snapshot fails the run (guard watched RED)" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    touch "${GREMION_ROOT}/.release-snap"        # rel00001 exists before forget
    run "$BACKUP" --class daily                  # and the shim's forget drops it
    [ "$status" -eq 1 ]
    [[ "$output" == *"retention dropped release snapshot(s): rel00001"* ]]
}

@test "a class-scoped forget leaves release snapshots alone" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    touch "${GREMION_ROOT}/.release-snap" "${GREMION_ROOT}/.keeps-tag"
    run "$BACKUP" --class daily
    [[ "$output" == *"every class=snapshot restic snapshot survived retention"* ]]
}

@test "restic check runs with the 5% read-data subset" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP"
    assert_recorded restic "check --read-data-subset=5%"
}

# ---------------------------------------------------------------------------
# Off-site mirror (N14)
# ---------------------------------------------------------------------------

@test "the off-site copy is verified by reading the remote, not by rclone's exit code" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP"
    assert_recorded rclone "sync ${GREMION_ROOT}/backups/repo backup:gremion-test/gremion-restic"
    [[ "$output" == *"offsite copy verified at backup:gremion-test/gremion-restic"* ]]
}

@test "a sync that reports success but leaves no repository config fails the run" {
    shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    shim_df_plenty; shim_curl_ok
    shim rclone 'case "$1" in
  lsd)    exit 0 ;;
  lsjson) echo "[]" ;;
  sync)   exit 0 ;;
esac
exit 0'
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"offsite copy has no restic config object after sync"* ]]
}

@test "a remote of type local is a copy on the same host: report, BACKUP line and log say so, offsite is false" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    set_state_key RCLONE_CONFIG_BACKUP_TYPE local
    run "$BACKUP" --label nightly-local
    [ "$status" -eq 0 ]
    local f="${GREMION_ROOT}/runtime/last-backup.json"
    [ "$(jq -r '.ok'             "$f")" = "true" ]
    [ "$(jq -r '.offsite'        "$f")" = "false" ]
    [ "$(jq -r '.copyOnSameHost' "$f")" = "true" ]
    [[ "$output" == *"the copy is on the same host"* ]]
    [[ "$output" == *"BACKUP: label=nightly-local class=daily databases=5 volumes=10 buckets=0 offsite=false copy=same-host ok=true"* ]]
    [[ "$output" != *"offsite copy verified"* ]]
    [[ "$output" == *"local remote reachable: backup:gremion-test"* ]]
    [[ "$output" != *"offsite remote"* ]]
    # the copy is still made and still read back
    assert_recorded rclone "sync ${GREMION_ROOT}/backups/repo backup:gremion-test/gremion-restic"
    assert_recorded rclone "lsjson backup:gremion-test/gremion-restic"
}

@test "a remote of another type is off-site and nothing says same host" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    set_state_key RCLONE_CONFIG_BACKUP_TYPE sftp
    run "$BACKUP"
    [ "$status" -eq 0 ]
    local f="${GREMION_ROOT}/runtime/last-backup.json"
    [ "$(jq -r '.offsite'        "$f")" = "true" ]
    [ "$(jq -r '.copyOnSameHost' "$f")" = "false" ]
    [[ "$output" != *"same host"* ]]
    [[ "$output" != *"same-host"* ]]
}

# ---------------------------------------------------------------------------
# class=snapshot backlog: nothing forgets these, so say so out loud
# ---------------------------------------------------------------------------

@test "a class=snapshot backlog past the threshold names the exact forget command" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    echo 21 >"${GREMION_ROOT}/.snapclass-count"
    run "$BACKUP" --class daily
    [ "$status" -eq 0 ]
    [[ "$output" == *"BACKUP-WARN: 21 class=snapshot restic snapshots retained (threshold 20)"* ]]
    [[ "$output" == *"restic -r ${GREMION_ROOT}/backups/repo forget --tag class=snapshot --tag label=<label> --prune"* ]]
}

@test "a backlog under the threshold reports the count and does not warn" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    echo 3 >"${GREMION_ROOT}/.snapclass-count"
    run "$BACKUP" --class daily
    [ "$status" -eq 0 ]
    [[ "$output" == *"class=snapshot snapshots retained: 3 (threshold 20)"* ]]
    [[ "$output" != *"BACKUP-WARN:"* ]]
}

@test "the threshold is configurable and the warning never fails the run" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    echo 4 >"${GREMION_ROOT}/.snapclass-count"
    echo 'BACKUP_SNAPSHOT_CLASS_WARN=3' >>"${GREMION_ROOT}/etc/env/state.env"
    run "$BACKUP" --class daily
    [ "$status" -eq 0 ]
    [[ "$output" == *"BACKUP-WARN: 4 class=snapshot restic snapshots retained (threshold 3)"* ]]
}

# ---------------------------------------------------------------------------
# Report + alert
# ---------------------------------------------------------------------------

@test "a successful daily writes the full report and the daily baseline" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --label nightly-1
    [ "$status" -eq 0 ]
    local f="${GREMION_ROOT}/runtime/last-backup.json"
    [ "$(jq -r '.ok'                  "$f")" = "true" ]
    [ "$(jq -r '.label'               "$f")" = "nightly-1" ]
    [ "$(jq -r '.class'               "$f")" = "daily" ]
    [ "$(jq -r '.artefacts.databases' "$f")" = "5" ]
    [ "$(jq -r '.artefacts.volumes'   "$f")" = "10" ]
    [ "$(jq -r '.artefacts.buckets'   "$f")" = "0" ]
    [ "$(jq -r '.offsite'             "$f")" = "true" ]
    [ -f "${GREMION_ROOT}/runtime/last-backup-daily.json" ]
    [[ "$output" == *"BACKUP: label=nightly-1 class=daily databases=5 volumes=10 buckets=0 offsite=true ok=true"* ]]
}

@test "a failed run still writes ok:false and still alerts" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    touch "${GREMION_ROOT}/.empty-dump"
    run "$BACKUP" --label nightly-2
    [ "$status" -eq 1 ]
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "false" ]
    assert_recorded curl "https://alerts.example.org/hook"
}

@test "a failed run does not become the daily baseline" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    touch "${GREMION_ROOT}/.empty-dump"
    run "$BACKUP" --class daily
    [ ! -f "${GREMION_ROOT}/runtime/last-backup-daily.json" ]
}

@test "a class=snapshot run does not overwrite the daily baseline" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --class daily --label nightly-3
    run "$BACKUP" --class snapshot --label dist-v1.2.3
    [ "$(jq -r '.label' "${GREMION_ROOT}/runtime/last-backup-daily.json")" = "nightly-3" ]
    [ "$(jq -r '.label' "${GREMION_ROOT}/runtime/last-backup.json")" = "dist-v1.2.3" ]
}

@test "an undeliverable alert makes the run exit 1 even when the backup succeeded" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    shim curl 'exit 7'
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-ALERT: delivery failed to ALERT_WEBHOOK_URL"* ]]
    # The report itself still records the successful backup.
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "true" ]
}

# ---------------------------------------------------------------------------
# Two alert sinks (TASK-089c): the run is reported to every CONFIGURED sink,
# the webhook (ALERT_WEBHOOK_URL) and a mail (ALERT_EMAIL_TO) sent through the
# host's own mail transport (gremion-mail, the path gremion-cd uses). A sink
# that is empty, a CHANGE_ME_ sentinel or on the .invalid TLD is "not
# configured", not a failed delivery. The run is alerted when at least one
# configured sink accepted it; it fails closed when none did or none exists.
# ---------------------------------------------------------------------------

RELAY_PW="relay-password-not-a-real-secret-9z"

write_relay_mail_env() {   # [transport, default relay]
    mkdir -p "${GREMION_ROOT}/etc/secrets/mail"
    printf '%s\n' "$RELAY_PW" >"${GREMION_ROOT}/etc/secrets/mail/relay-password"
    chmod 600 "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    {
        printf 'STACK=staging\nPLATFORM_DOMAIN=example.org\n'
        printf 'MAIL_TRANSPORT=%s\n' "${1:-relay}"
        printf 'RELAY_SMTP_HOST=relay.example.net\nRELAY_SMTP_PORT=587\n'
        printf 'RELAY_SMTP_USER=relay-user@example.org\n'
        printf 'RELAY_SMTP_PASSWORD_REF=secret:mail/relay-password\n'
    } >"${GREMION_ROOT}/etc/env/mail.env"
}

set_state_key() {   # $1 key, $2 value: replace or add it in the fixture state.env
    drop_state_key "$1"
    printf '%s=%s\n' "$1" "$2" >>"${GREMION_ROOT}/etc/env/state.env"
}

# One curl for both sinks. The mail leg is `curl ... -K -` (the config comes on
# stdin and names the message file); the webhook leg is `curl -X POST url`.
# .mail-down / .hook-down make the respective leg fail with curl's exit 7.
shim_curl_sinks() {
    shim curl "$(cat <<'SH'
case " $* " in
  *" -K "*)
    cfg="$(cat)"
    printf '%s\n' "$cfg" >>"$GREMION_ROOT/.mail-cfgs"
    [ -f "$GREMION_ROOT/.mail-down" ] && exit 7
    up="$(printf '%s\n' "$cfg" | sed -n 's/^upload-file = "\(.*\)"$/\1/p')"
    n="$(ls "$GREMION_ROOT"/.mail-sent.* 2>/dev/null | wc -l)"
    cp "$up" "$GREMION_ROOT/.mail-sent.$n"
    exit 0 ;;
  *)
    cat >/dev/null
    [ -f "$GREMION_ROOT/.hook-down" ] && exit 7
    exit 0 ;;
esac
SH
)"
}

# leak_absent NEEDLE FILE -- fail the calling test when FILE contains NEEDLE.
# Explicit `if`, because a bare negated grep does not fail a test unless it is
# the last command (SC2314). The failure message never prints the needle.
leak_absent() {
    if grep -qF -- "$1" "$2"; then
        echo "leak: a forbidden value is present in $2"
        return 1
    fi
}

mail_count() { ls "${GREMION_ROOT}"/.mail-sent.* 2>/dev/null | wc -l; }
post_count() { grep -c '^curl .*-X POST' "$SHIM_LOG" || true; }
mail_attempts() { grep -c '^curl .* -K ' "$SHIM_LOG" || true; }

alert_run_fixture() {   # a green backup environment with both sinks' tooling in place
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    write_relay_mail_env
    shim_curl_sinks
}

@test "alert sinks: a placeholder webhook with a mail configured exits 0 and queues exactly one mail, no POST" {
    alert_run_fixture
    set_state_key ALERT_WEBHOOK_URL https://hook.invalid/x
    set_state_key ALERT_EMAIL_TO ops@example.org
    run "$BACKUP" --label sink-1
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(mail_count)" -eq 1 ]
    [ "$(post_count)" -eq 0 ]
    [[ "$output" == *"alert webhook not configured"* ]]
    [[ "$output" == *"alert delivered by mail"* ]]
    [[ "$output" != *"BACKUP-ALERT: delivery failed"* ]]
}

@test "alert sinks: a real webhook and a mail are both delivered" {
    alert_run_fixture
    set_state_key ALERT_EMAIL_TO ops@example.org
    run "$BACKUP" --label sink-2
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(mail_count)" -eq 1 ]
    [ "$(post_count)" -eq 1 ]
    [[ "$output" == *"alert delivered by webhook"* ]]
    [[ "$output" == *"alert delivered by mail"* ]]
}

@test "alert sinks: both configured sinks failing exits 1 and names both" {
    alert_run_fixture
    set_state_key ALERT_EMAIL_TO ops@example.org
    : >"${GREMION_ROOT}/.mail-down"; : >"${GREMION_ROOT}/.hook-down"
    run "$BACKUP" --label sink-3
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-ALERT: delivery failed to ALERT_WEBHOOK_URL, ALERT_EMAIL_TO"* ]]
    # The backup itself was fine and its report says so.
    [ "$(jq -r '.ok' "${GREMION_ROOT}/runtime/last-backup.json")" = "true" ]
    [[ "${lines[-1]}" == "BACKUP-RESULT {"*'"state":"failed"'*'"exitCode":1}' ]]
}

@test "alert sinks: one failing sink is reported but the run counts as alerted by the other" {
    alert_run_fixture
    set_state_key ALERT_EMAIL_TO ops@example.org
    : >"${GREMION_ROOT}/.hook-down"
    run "$BACKUP" --label sink-4
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"BACKUP-ALERT: delivery failed to ALERT_WEBHOOK_URL"* ]]
    [ "$(mail_count)" -eq 1 ]
    rm -f "${GREMION_ROOT}/.hook-down" "${GREMION_ROOT}"/.mail-sent.*
    : >"${GREMION_ROOT}/.mail-down"
    run "$BACKUP" --label sink-4b
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"BACKUP-ALERT: delivery failed to ALERT_EMAIL_TO"* ]]
    [ "$(post_count)" -ge 1 ]
}

@test "alert sinks: no configured sink at all fails closed with a named message" {
    alert_run_fixture
    set_state_key ALERT_WEBHOOK_URL https://hook.invalid/x
    run "$BACKUP" --label sink-5
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-ALERT: no alert sink is configured"* ]]
    [[ "$output" == *"ALERT_WEBHOOK_URL"* && "$output" == *"ALERT_EMAIL_TO"* ]]
    [ "$(post_count)" -eq 0 ]
    [ "$(mail_attempts)" -eq 0 ]
}

@test "alert sinks: a failed run with no configured sink keeps its own exit code" {
    alert_run_fixture
    set_state_key ALERT_WEBHOOK_URL https://hook.invalid/x
    touch "${GREMION_ROOT}/.offsite-down"
    run "$BACKUP" --label sink-6
    [ "$status" -eq 2 ]
    [[ "$output" == *"BACKUP-ALERT: no alert sink is configured"* ]]
}

@test "alert sinks: empty, CHANGE_ME_ and .invalid values are not configured, for the mail key too" {
    alert_run_fixture
    # (an EMPTY ALERT_WEBHOOK_URL never gets this far: require_keys refuses it, exit 2)
    set_state_key ALERT_WEBHOOK_URL CHANGE_ME_OPERATOR_alert_webhook_url
    set_state_key ALERT_EMAIL_TO CHANGE_ME_OPERATOR_alert_email_to
    ALLOW_SENTINELS=1 run "$BACKUP" --label sink-7
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-ALERT: no alert sink is configured"* ]]
    [ "$(post_count)" -eq 0 ]
    [ "$(mail_attempts)" -eq 0 ]
    set_state_key ALERT_EMAIL_TO ""
    ALLOW_SENTINELS=1 run "$BACKUP" --label sink-7a
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-ALERT: no alert sink is configured"* ]]
    set_state_key ALERT_EMAIL_TO ops@mail.invalid
    ALLOW_SENTINELS=1 run "$BACKUP" --label sink-7c
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-ALERT: no alert sink is configured"* ]]
    [ "$(mail_attempts)" -eq 0 ]
    set_state_key ALERT_WEBHOOK_URL CHANGE_ME_OPERATOR_alert_webhook_url
    set_state_key ALERT_EMAIL_TO ops@example.org
    ALLOW_SENTINELS=1 run "$BACKUP" --label sink-7b
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(post_count)" -eq 0 ]
    [ "$(mail_count)" -eq 1 ]
}

@test "alert sinks: only the HOST of the webhook decides whether it is a placeholder" {
    alert_run_fixture
    local url
    for url in 'https://hook.invalid/x' 'https://HOOK.Invalid./x' 'https://user:pw@hook.invalid:8443/x?y=1' 'https://invalid/x'; do
        : >"$SHIM_LOG"
        set_state_key ALERT_WEBHOOK_URL "$url"
        run "$BACKUP" --label sink-8
        [ "$status" -eq 1 ] || { echo "${url}: status=$status"; return 1; }
        [ "$(post_count)" -eq 0 ] || { echo "${url}: a POST went out"; return 1; }
    done
    for url in 'https://example.org/a.invalid' 'https://hook.invalid.example.org/x' 'https://example.org/x?h=hook.invalid'; do
        : >"$SHIM_LOG"
        set_state_key ALERT_WEBHOOK_URL "$url"
        run "$BACKUP" --label sink-8b
        [ "$status" -eq 0 ] || { echo "${url}: status=$status"; return 1; }
        [ "$(post_count)" -eq 1 ] || { echo "${url}: no POST"; return 1; }
    done
}

@test "alert sinks: the mail carries a German du-form subject naming ok, label and exit code, and the JSON facts" {
    alert_run_fixture
    set_state_key ALERT_WEBHOOK_URL https://hook.invalid/x
    set_state_key ALERT_EMAIL_TO ops@example.org
    run "$BACKUP" --label sink-9
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local m="${GREMION_ROOT}/.mail-sent.0"
    grep -qx $'To: ops@example.org\r' "$m"
    grep -qx $'Subject: Backup ok: sink-9 (Exit 0)\r' "$m"
    grep -qE '^From: system@example.org' "$m"
    grep -q 'Dein Backup' "$m"
    grep -qF '"event":"backup"' "$m"
    grep -qF '"ok":true' "$m"
    grep -qF '"label":"sink-9"' "$m"
    grep -qF '"exit":0' "$m"
    # the envelope of the transport is the configured recipient
    grep -qF 'mail-rcpt = "ops@example.org"' "${GREMION_ROOT}/.mail-cfgs"
    # a failed run says failed, with its own exit code
    rm -f "${GREMION_ROOT}"/.mail-sent.*
    touch "${GREMION_ROOT}/.offsite-down"
    run "$BACKUP" --label sink-9b
    [ "$status" -eq 2 ]
    m="${GREMION_ROOT}/.mail-sent.0"
    grep -qx $'Subject: Backup fehlgeschlagen: sink-9b (Exit 2)\r' "$m"
    grep -qF '"ok":false' "$m"
}

@test "alert sinks: the mail Date header is locale independent (English day and month names)" {
    alert_run_fixture
    # A host with a German system locale prints "Mo"/"Mrz" for %a/%b unless the
    # caller pins the locale: this date shim does exactly that, so only a script
    # that runs date under LC_ALL=C gets a valid RFC 5322 header.
    shim date 'if [ "${LC_ALL:-}" != C ]; then
  case "$*" in *%a*) echo "Mo, 01 Mrz 2026 00:00:00 +0000"; exit 0 ;; esac
fi
exec /bin/date "$@"'
    set_state_key ALERT_WEBHOOK_URL https://hook.invalid/x
    set_state_key ALERT_EMAIL_TO ops@example.org
    run "$BACKUP" --label sink-date
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(mail_count)" -eq 1 ]
    local hdr re='^Date: (Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} [+]0000$'
    hdr="$(grep -m1 '^Date:' "${GREMION_ROOT}/.mail-sent.0" | tr -d '[:cntrl:]')"
    [[ "$hdr" =~ $re ]] || { echo "bad Date header: ${hdr}"; return 1; }
}

@test "alert sinks: the mail carries no secret (restic password, webhook URL, relay password)" {
    alert_run_fixture
    set_state_key ALERT_WEBHOOK_URL https://hook.example.org/services/hook-token-s3cr3t
    set_state_key ALERT_EMAIL_TO ops@example.org
    run "$BACKUP" --label sink-10
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(mail_count)" -eq 1 ]
    local m="${GREMION_ROOT}/.mail-sent.0"
    # Each check is an explicit `if ...; then return 1`: a bare `! grep` only
    # fails the test while it is the LAST command in the body (SC2314), and
    # these are not. The message names the file, never the secret.
    leak_absent 'test-restic-passphrase-not-a-real-secret' "$m"
    leak_absent 'RESTIC_PASSWORD' "$m"
    leak_absent 'hook-token-s3cr3t' "$m"
    leak_absent "$RELAY_PW" "$m"
    leak_absent 'test-secret-access-key' "$m"
    # the relay password reaches curl on stdin only, never in an argument or the log
    leak_absent "$RELAY_PW" "$SHIM_LOG"
    if [[ "$output" == *"$RELAY_PW"* ]]; then echo "leak: relay password in the output"; return 1; fi
    # and the message file does not outlive the run
    [ -z "$(find "${GREMION_ROOT}/runtime" -name '.alert-mail*' 2>/dev/null)" ]
}

@test "alert sinks: a mail on a transport that cannot send is a named mail failure" {
    alert_run_fixture
    write_relay_mail_env stalwart
    set_state_key ALERT_WEBHOOK_URL https://hook.invalid/x
    set_state_key ALERT_EMAIL_TO ops@example.org
    run "$BACKUP" --label sink-11
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-ALERT: delivery failed to ALERT_EMAIL_TO"* ]]
    [ "$(mail_attempts)" -eq 0 ]
}

@test "alert sinks: an ALERT_EMAIL_TO that is not one plain address is a named mail failure, never a header" {
    alert_run_fixture
    set_state_key ALERT_WEBHOOK_URL https://hook.invalid/x
    set_state_key ALERT_EMAIL_TO 'ops@example.org, other@example.org'
    run "$BACKUP" --label sink-12
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-ALERT: delivery failed to ALERT_EMAIL_TO"* ]]
    [ "$(mail_attempts)" -eq 0 ]
}

# ---------------------------------------------------------------------------
# The trigger contract's result line (F1-FIX-09, D-4)
#
# Contract pinned in R29-F1-WAVE2/addendum.md ("D-4 trigger contract"): the
# settings API triggers `backup` through gremion-hostd and reads the outcome from
# ONE machine-readable line that gremion-backup prints last, before hostd's own
# `EXIT <code>`:
#   BACKUP-RESULT {"state":"finished"|"failed","startedAt":ISO,"finishedAt":ISO,"exitCode":N}
# It is printed on EVERY exit path of a started run (success, a failed
# post-condition, a precondition failure), and exitCode is the code the process
# really exits with, not the one the failing step first chose.
# ---------------------------------------------------------------------------

result_line() {   # the last line of $output, which must be the BACKUP-RESULT line
    local last="${lines[${#lines[@]}-1]}"
    [[ "$last" == "BACKUP-RESULT {"* ]] || {
        echo "last output line is not a BACKUP-RESULT line: ${last}" >&2
        return 1
    }
    printf '%s' "${last#BACKUP-RESULT }"
}

@test "a successful run ends with exactly one BACKUP-RESULT finished line" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --label nightly-r1
    [ "$status" -eq 0 ]
    local json
    json="$(result_line)"
    [ "$(printf '%s\n' "$output" | grep -c '^BACKUP-RESULT ')" -eq 1 ]
    [ "$(jq -r '.state'    <<<"$json")" = "finished" ]
    [ "$(jq -r '.exitCode' <<<"$json")" = "0" ]
    [[ "$(jq -r '.startedAt'  <<<"$json")" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]
    [[ "$(jq -r '.finishedAt' <<<"$json")" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]
    # ISO-8601 UTC sorts lexically: the run cannot have finished before it started
    [[ ! "$(jq -r '.finishedAt' <<<"$json")" < "$(jq -r '.startedAt' <<<"$json")" ]]
    # nothing but the key set the contract names
    [ "$(jq -c 'keys' <<<"$json")" = '["exitCode","finishedAt","startedAt","state"]' ]
}

@test "a run that fails a post-condition ends with BACKUP-RESULT failed and the real exit code" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    touch "${GREMION_ROOT}/.empty-dump"
    run "$BACKUP" --label nightly-r2
    [ "$status" -eq 1 ]
    local json
    json="$(result_line)"
    [ "$(jq -r '.state'    <<<"$json")" = "failed" ]
    [ "$(jq -r '.exitCode' <<<"$json")" = "1" ]
}

@test "a precondition failure (exit 2) still ends with BACKUP-RESULT failed exitCode 2" {
    shim_baseline
    touch "${GREMION_ROOT}/.offsite-down"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    local json
    json="$(result_line)"
    [ "$(jq -r '.state'    <<<"$json")" = "failed" ]
    [ "$(jq -r '.exitCode' <<<"$json")" = "2" ]
}

@test "a precondition that fails before the report trap exists (no state.env) still reports" {
    shim_baseline
    rm -f "${GREMION_ROOT}/etc/env/state.env"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    local json
    json="$(result_line)"
    [ "$(jq -r '.state'    <<<"$json")" = "failed" ]
    [ "$(jq -r '.exitCode' <<<"$json")" = "2" ]
}

@test "the result line carries the exit code the process really exits with (undeliverable alert -> 1)" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    shim curl 'exit 7'
    run "$BACKUP"
    [ "$status" -eq 1 ]
    local json
    json="$(result_line)"
    [ "$(jq -r '.state'    <<<"$json")" = "failed" ]
    [ "$(jq -r '.exitCode' <<<"$json")" = "1" ]
}

@test "--help and a usage error do not claim a run: no BACKUP-RESULT line" {
    run "$BACKUP" --help
    [ "$status" -eq 0 ]
    [[ "$output" != *"BACKUP-RESULT"* ]]
    run "$BACKUP" --class weekly
    [ "$status" -eq 2 ]
    [[ "$output" != *"BACKUP-RESULT"* ]]
}

# ---------------------------------------------------------------------------
# One host operation at a time (F1-FIX-09, K6#26): the timer starts gremion-backup
# directly, so it takes the same lock gremion-hostd takes for its mutating verbs.
# ---------------------------------------------------------------------------

@test "gremion-backup started while another host operation holds the lock is busy (exit 3) and stages nothing" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    hold_host_lock 20
    run "$BACKUP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"busy"* ]]
    [ ! -d "${GREMION_ROOT}/backups/current/volumes" ]
    local json
    json="$(result_line)"
    [ "$(jq -r '.state'    <<<"$json")" = "failed" ]
    [ "$(jq -r '.exitCode' <<<"$json")" = "3" ]
}

@test "gremion-backup started by gremion-hostd (lock already held by its parent) does not wait on it" {
    shim_baseline
    hold_host_lock 20
    rm -rf "${GREMION_ROOT}/current"
    GREMION_HOST_LOCK_HELD=1 run "$BACKUP"
    # it got past the lock stage: the next precondition is what stopped it
    [ "$status" -eq 2 ]
    [[ "$output" == *"release tree absent"* ]]
    [[ "$output" != *"busy"* ]]
}

@test "gremion-backup releases the host lock when it ends" {
    command -v flock >/dev/null 2>&1 || skip "flock (util-linux) is not installed"
    shim_baseline
    rm -rf "${GREMION_ROOT}/current"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    # the failed run left no holder behind: the lock can be taken straight away
    run flock -n "${GREMION_ROOT}/runtime/hostd.lock" true
    [ "$status" -eq 0 ]
}

# ---------------------------------------------------------------------------
# gremion-snapshot
# ---------------------------------------------------------------------------

@test "gremion-snapshot exists and is executable" {
    [ -x "$SNAPSHOT" ]
}

@test "gremion-snapshot declares its common.sh source for shellcheck" {
    grep -qF '# shellcheck source=../lib/common.sh' "$SNAPSHOT"
}

@test "gremion-snapshot requires exactly one label (exit 2)" {
    run "$SNAPSHOT"
    [ "$status" -eq 2 ]
    [[ "$output" == *"exactly one <label> argument required"* ]]
}

@test "gremion-snapshot rejects a malformed label (exit 2)" {
    run "$SNAPSHOT" 'dist v1.2.3'
    [ "$status" -eq 2 ]
    [[ "$output" == *"invalid label"* ]]
}

@test "gremion-snapshot runs gremion-backup with class snapshot and the label" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$SNAPSHOT" dist-v1.2.3
    [ "$status" -eq 0 ]
    assert_recorded restic "--tag label=dist-v1.2.3"
    assert_recorded restic "--tag class=snapshot"
    [ "$(jq -r '.class' "${GREMION_ROOT}/runtime/last-backup.json")" = "snapshot" ]
    [[ "$output" == *"SNAPSHOT: label=dist-v1.2.3 ok=true"* ]]
}

@test "gremion-snapshot without a prior daily proceeds and says the comparison was skipped" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$SNAPSHOT" dist-v1.2.3
    [ "$status" -eq 0 ]
    [[ "$output" == *"no prior daily backup: artefact-class comparison skipped"* ]]
}

@test "gremion-snapshot fails when an artefact class is below the last daily (guard watched RED)" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    # A daily that saw 10 volumes...
    run "$BACKUP" --class daily --label nightly-4
    [ "$(jq -r '.artefacts.volumes' "${GREMION_ROOT}/runtime/last-backup-daily.json")" = "10" ]
    # ...then a snapshot taken while the mail project's volumes are gone.
    shim_docker_engine 'out="$GREMION_ROOT/backups/current/volumes"
case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
  "image inspect") echo "alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001" ;;
  "compose exec"|"compose "*)
     case "$*" in
       *count*)       printf "5\n" ;;
       *pg_database*) printf "control\ngremion\nkeycloak\npostgres\nt_pilot\n" ;;
       *pg_dump*)     printf "PGDUMP" ;;
     esac ;;
  pull*) exit 0 ;;
  run*)
     prev=""; tarfile=""
     for a in "$@"; do [ "$prev" = "-cf" ] && tarfile="$a"; prev="$a"; done
     mkdir -p "$out"; printf "tar-stub" > "${out}/${tarfile#/out/}" ;;
esac
exit 0'
    run "$SNAPSHOT" dist-v1.2.4
    [ "$status" -eq 1 ]
    [[ "$output" == *"snapshot artefact class volumes: 8 < last daily 10"* ]]
}

# ---------------------------------------------------------------------------
# systemd wiring (templates created by Task 2, rendered by its `timers` stage)
# ---------------------------------------------------------------------------

@test "gremion-backup.service is a template that runs the daily class as the deploy user" {
    local u="${UNIT_DIR}/gremion-backup.service"
    [ -f "$u" ]
    grep -qF 'Type=oneshot'                                            "$u"
    grep -qF 'User=${DEPLOY_USER}'                                     "$u"
    grep -qF 'ExecStart=${GREMION_ROOT}/bin/gremion-backup --class daily' "$u"
    grep -qF 'After=docker.service'                                    "$u"
    # No literal root may be baked in: Task 2 renders it per stack.
    ! grep -qF 'ExecStart=/opt/gremion' "$u"
}

@test "gremion-backup.service allows a run longer than the default timeout" {
    # A full run copies volumes, dumps the databases and reads 5% of the
    # repository back; systemd's 90 s default would kill it mid-restic.
    grep -qE '^TimeoutStartSec=(6h|21600)$' "${UNIT_DIR}/gremion-backup.service"
}

@test "gremion-backup.timer is a template with the OnCalendar token" {
    local u="${UNIT_DIR}/gremion-backup.timer"
    [ -f "$u" ]
    grep -qF 'OnCalendar=${BACKUP_ONCALENDAR}' "$u"
    grep -qF 'Persistent=true'                 "$u"
    grep -qF 'Unit=gremion-backup.service'     "$u"
    grep -qF 'WantedBy=timers.target'          "$u"
}

@test "the backup service logs where the runbook and gremion-hostd look for it" {
    # Task 15's runbook and the RED drill of Step 26 both read
    # ${GREMION_ROOT}/logs/backup.log; a unit that logs only to the journal
    # makes both of them a lie.
    local u="${UNIT_DIR}/gremion-backup.service"
    grep -qF 'StandardOutput=append:${GREMION_ROOT}/logs/backup.log' "$u"
    grep -qF 'StandardError=append:${GREMION_ROOT}/logs/backup.log'  "$u"
}

@test "render_unit substitutes a staging root into both backup units" {
    # Task 2's render_unit <unit-name> <dest>, with its documented default
    # DEPLOY_USER=gremion. BACKUP_ONCALENDAR's default is Task 2's to own, so
    # it is read back from the sourced script rather than hard-coded here.
    export DEPLOY_USER=gremion-staging
    # shellcheck disable=SC1090
    source "$BOOTSTRAP"
    render_unit gremion-backup.service "${GREMION_ROOT}/gremion-backup.service"
    render_unit gremion-backup.timer   "${GREMION_ROOT}/gremion-backup.timer"
    grep -qF "ExecStart=${GREMION_ROOT}/bin/gremion-backup --class daily" \
             "${GREMION_ROOT}/gremion-backup.service"
    grep -qF "User=gremion-staging" "${GREMION_ROOT}/gremion-backup.service"
    grep -qF "StandardOutput=append:${GREMION_ROOT}/logs/backup.log" \
             "${GREMION_ROOT}/gremion-backup.service"
    grep -qF "OnCalendar=${BACKUP_ONCALENDAR}" "${GREMION_ROOT}/gremion-backup.timer"
    # Nothing unsubstituted survives in either rendered unit. The .service
    # check is mid-body, where a !-negated grep cannot fail; the .timer one is
    # the body's last statement, which is the only position where it can.
    assert_absent '[$][{]' "${GREMION_ROOT}/gremion-backup.service" \
        'an unsubstituted placeholder survived render_unit'
    ! grep -q '\${' "${GREMION_ROOT}/gremion-backup.timer"
}

@test "neither unit carries a prune" {
    # §K: no automated prune, ever. restic's own forget --prune inside
    # gremion-backup is scoped to class=daily and is not a docker prune.
    #
    # NOT `! grep -q …`: a !-negated command is exempt from the ERR trap bats
    # detects a failure with, so only the LAST statement of a test body can ever
    # fail that way — the .service check was mid-body and asserted nothing at
    # all, which is precisely the file §K's rule is about. `run` + an explicit
    # status check makes each file's check fail on its own. The -f test comes
    # first because a negated grep is vacuously true on a missing file.
    local u
    for u in "${UNIT_DIR}/gremion-backup.service" "${UNIT_DIR}/gremion-backup.timer"; do
        [ -f "$u" ]
        run grep -qE 'docker (system|volume|image) prune' "$u"
        [ "$status" -ne 0 ]
    done
}

# ---------------------------------------------------------------------------
# Regressions found by the Step 25 integration run (real docker, real psql)
# ---------------------------------------------------------------------------

# The first integration run enumerated four of the five databases that existed
# on the server and still reported ok: `docker compose exec -T` had handed back
# its last name WITHOUT a trailing newline, and a plain `while read` drops an
# unterminated final line. The coverage guard could not see it, because it only
# checks the set the enumeration produced.
shim_docker_pg_no_trailing_newline() {
    shim_docker_engine 'out="$GREMION_ROOT/backups/current/volumes"
case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\nstaging-state_nats\n" ;;
       *"project=staging-mail"*)  printf "staging-mail_spool\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
  "image inspect") echo "alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001" ;;
  "compose exec"|"compose "*)
     case "$*" in
       *count*)       printf "5\n" ;;
       *pg_database*) printf "control\ngremion\nkeycloak\npostgres\nt_pilot" ;;
       *pg_dump*)     printf "PGDUMP" ;;
     esac ;;
  pull*) exit 0 ;;
  run*)
     prev=""; tarfile=""
     for a in "$@"; do [ "$prev" = "-cf" ] && tarfile="$a"; prev="$a"; done
     mkdir -p "$out"; printf "tar-stub" > "${out}/${tarfile#/out/}" ;;
esac
exit 0'
}

# The same shim, but the server's own count disagrees with the names it listed:
# four names for a server that reports five databases.
shim_docker_pg_count_mismatch() {
    shim_docker_engine 'out="$GREMION_ROOT/backups/current/volumes"
case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\nstaging-state_nats\n" ;;
       *"project=staging-mail"*)  printf "staging-mail_spool\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
  "image inspect") echo "alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001" ;;
  "compose exec"|"compose "*)
     case "$*" in
       *count*)       printf "5\n" ;;
       *pg_database*) printf "control\ngremion\nkeycloak\npostgres\n" ;;
       *pg_dump*)     printf "PGDUMP" ;;
     esac ;;
  pull*) exit 0 ;;
  run*)
     prev=""; tarfile=""
     for a in "$@"; do [ "$prev" = "-cf" ] && tarfile="$a"; prev="$a"; done
     mkdir -p "$out"; printf "tar-stub" > "${out}/${tarfile#/out/}" ;;
esac
exit 0'
}

@test "a name list without a trailing newline still backs up its last database" {
    shim_baseline; shim_docker_pg_no_trailing_newline
    shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --label trunc-1
    [ "$status" -eq 0 ]
    [[ "$output" == *"every enumerated database has a non-empty dump (5)"* ]]
    [ -s "${GREMION_ROOT}/backups/current/postgres__t_pilot.sql.gz" ]
    [ "$(jq -r '.artefacts.databases' "${GREMION_ROOT}/runtime/last-backup.json")" = "5" ]
}

@test "an enumeration shorter than the server's own count fails by number" {
    shim_baseline; shim_docker_pg_count_mismatch
    shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"database enumeration truncated: 4 name(s) for service postgres, server reports 5"* ]]
}

# The integration's RED step (off-site remote removed) exited 1, not 2: the
# undeliverable alert overwrote the precondition code. An alert that cannot be
# delivered must not hide WHY the run stopped.
@test "an undeliverable alert does not overwrite a precondition exit code" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    shim curl 'exit 7'
    touch "${GREMION_ROOT}/.offsite-down"
    run "$BACKUP"
    [ "$status" -eq 2 ]
    [[ "$output" == *"offsite remote unreachable"* ]]
    [[ "$output" == *"BACKUP-ALERT: delivery failed to ALERT_WEBHOOK_URL"* ]]
}

@test "the enumerated database names are printed, not only their count" {
    # The integration run reported four databases for a server that had five.
    # A count alone cannot be triaged after the fact; the names can.
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP"
    [[ "$output" == *"databases enumerated for postgres: control gremion keycloak postgres t_pilot"* ]]
}

# The real cause of the integration run's "databases=4 for a five-database
# server": `docker compose exec -T` forwards ITS STDIN to the container, and
# inside `while read -r db; do … done <<<"$names"` that stdin is the list of
# databases still to process. The first database that actually needed a dump
# (postgres — the kernel script had already produced the other three) swallowed
# the rest of the list, and t_pilot was never backed up. The run still reported
# ok, because every database it still knew about had a dump.
shim_docker_pg_stdin_eater() {
    shim_docker_engine 'out="$GREMION_ROOT/backups/current/volumes"
case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\nstaging-state_nats\n" ;;
       *"project=staging-mail"*)  printf "staging-mail_spool\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
  "image inspect") echo "alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001" ;;
  "compose exec"|"compose "*)
     case "$*" in
       *count*)       printf "5\n" ;;
       *pg_database*) printf "control\ngremion\nkeycloak\npostgres\nt_pilot\n" ;;
       *pg_dump*)     cat >/dev/null 2>&1; printf "PGDUMP" ;;
     esac ;;
  pull*) exit 0 ;;
  run*)
     prev=""; tarfile=""
     for a in "$@"; do [ "$prev" = "-cf" ] && tarfile="$a"; prev="$a"; done
     mkdir -p "$out"; printf "tar-stub" > "${out}/${tarfile#/out/}" ;;
esac
exit 0'
}

@test "a dump that reads stdin cannot swallow the rest of the database list" {
    shim_baseline; shim_docker_pg_stdin_eater
    shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --label stdin-1
    [ "$status" -eq 0 ]
    [[ "$output" == *"every enumerated database has a non-empty dump (5)"* ]]
    [ -s "${GREMION_ROOT}/backups/current/postgres__t_pilot.sql.gz" ]
    [ "$(jq -r '.artefacts.databases' "${GREMION_ROOT}/runtime/last-backup.json")" = "5" ]
}

# ---------------------------------------------------------------------------
# The report write must never take the alert with it (review round 2)
#
# on_exit called write_report as a bare statement under `set -euo pipefail`, and
# write_report's own `mkdir -p` and `jq | atomic_write` were unguarded. A report
# that cannot be written (disk full, an unwritable runtime/, a stale file where
# the directory belongs, a jq that cannot run) therefore ended the EXIT trap AT
# THAT LINE: post_alert never ran — violating §J's "reports to the alert channel
# on BOTH outcomes" — and the process exited with mkdir's or cat's status
# instead of the backup's, which is the code systemd and Task 15's runbook read.
# ---------------------------------------------------------------------------

shim_jq_that_cannot_build_json() {
    # `jq -n` is used by write_report and by post_alert and by nothing else in
    # either program, so failing only on -n reproduces "jq cannot build the
    # report" without breaking the snapshot and rclone readings the run makes
    # on its way there.
    local real
    real="$(command -v jq)"
    shim jq "case \"\$1\" in -n) exit 1 ;; esac
exec ${real} \"\$@\""
}

@test "a runtime path that is not a directory still alerts and keeps the exit code" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    rm -rf "${GREMION_ROOT}/runtime"
    : >"${GREMION_ROOT}/runtime"            # a stale file where the directory belongs
    touch "${GREMION_ROOT}/.offsite-down"   # and the run itself stops with 2
    # F1-FIX-09: this case is about the REPORT write, not the host lock. Run as
    # gremion-hostd runs it (lock already held by the parent), because a runtime
    # path that is a file also makes the lock file uncreatable, which is its own
    # refusal (exit 2) before any report exists to fail.
    GREMION_HOST_LOCK_HELD=1 run "$BACKUP" --label report-1
    # The precondition's code survives a report that could not be written.
    [ "$status" -eq 2 ]
    [[ "$output" == *"offsite remote unreachable"* ]]
    [[ "$output" == *"BACKUP-REPORT: cannot create"* ]]
    assert_recorded curl "https://alerts.example.org/hook"
}

@test "a runtime path that is not a directory refuses the run at the host lock (exit 2), never unserialised" {
    command -v flock >/dev/null 2>&1 || skip "flock (util-linux) is not installed"
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    rm -rf "${GREMION_ROOT}/runtime"
    : >"${GREMION_ROOT}/runtime"
    run "$BACKUP" --label lock-1
    [ "$status" -eq 2 ]
    [[ "$output" == *"cannot create ${GREMION_ROOT}/runtime"* ]]
    [ ! -d "${GREMION_ROOT}/backups/current/volumes" ]
    [[ "${lines[-1]}" == "BACKUP-RESULT {"*'"state":"failed"'*'"exitCode":2}' ]]
}

@test "a report the filesystem refuses still alerts and fails the run loudly" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    # atomic_write writes <path>.tmp first, so a directory there makes its `cat`
    # fail: the `jq | atomic_write` pipeline fails on an otherwise good run.
    mkdir -p "${GREMION_ROOT}/runtime/last-backup.json.tmp"
    run "$BACKUP" --label report-2
    [[ "$output" == *"BACKUP: label=report-2"*"ok=true"* ]]
    [[ "$output" == *"BACKUP-REPORT: cannot write ${GREMION_ROOT}/runtime/last-backup.json"* ]]
    assert_recorded curl "https://alerts.example.org/hook"
    # Nothing may masquerade as the report: atomic_write once renamed the
    # .tmp directory into place, and whether the message above appeared then
    # depended on a race between jq's write and the closing pipe (green in
    # the local runner, red on the CI runner).
    [ ! -e "${GREMION_ROOT}/runtime/last-backup.json" ]
    [ ! -e "${GREMION_ROOT}/runtime/last-backup-daily.json" ]
    # A run whose report never landed is not a success: the next run's
    # free-space baseline and gremion-snapshot both read that file.
    [ "$status" -eq 1 ]
}

@test "a jq that cannot build the report still delivers a non-empty alert" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    shim curl 'cat >"$GREMION_ROOT/.alert-body"; exit 0'
    shim_jq_that_cannot_build_json
    run "$BACKUP" --label report-3
    [ "$status" -eq 1 ]
    [[ "$output" == *"BACKUP-REPORT: cannot write ${GREMION_ROOT}/runtime/last-backup.json"* ]]
    [[ "$output" == *"alert delivered"* ]]
    # The alert that reports the broken report is itself still readable JSON.
    grep -qF '"event":"backup"' "${GREMION_ROOT}/.alert-body"
    grep -qF '"label":"report-3"' "${GREMION_ROOT}/.alert-body"
    # and it carries the code the process actually exits with.
    grep -qF '"exit":1' "${GREMION_ROOT}/.alert-body"
}

# ---------------------------------------------------------------------------
# The staged tree is produced by the run that reports it (review round 3)
#
# $(gremion_root)/backups/current is a PERSISTENT host path and no phase ever
# cleared it, so `dump_has_content … || dump_database …` was a cross-RUN cache,
# not a same-run one. The kernel script rewrites keycloak/gremion/control every
# night unconditionally, so those three were safe — but every OTHER database,
# i.e. exactly the per-tenant t_* databases and the leaf databases §J requires,
# was dumped ONCE on the first successful run and skipped on every run after it,
# forever, while the run printed `databases=N ok=true` and the alert channel
# reported success. assert_dump_coverage uses the same predicate, so it could
# only ever fail on total absence, never on staleness. From night two onwards
# every restic snapshot carried night one's tenant data under tonight's label.
# ---------------------------------------------------------------------------

@test "a second run dumps the non-kernel databases again" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --class daily --label night-1
    [ "$status" -eq 0 ]
    assert_recorded docker "pg_dump -U postgres t_pilot"
    : >"$SHIM_LOG"                     # only the SECOND run is under test
    run "$BACKUP" --class daily --label night-2
    [ "$status" -eq 0 ]
    assert_recorded docker "pg_dump -U postgres t_pilot"
    assert_recorded docker "pg_dump -U postgres postgres"
}

@test "a dump left behind by an earlier run is replaced, not adopted" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    mkdir -p "${GREMION_ROOT}/backups/current"
    printf 'STALE-FROM-AN-EARLIER-RUN' \
        | gzip >"${GREMION_ROOT}/backups/current/postgres__t_pilot.sql.gz"
    run "$BACKUP" --label fresh-1
    [ "$status" -eq 0 ]
    # Read back from the staged tree, not from the program's exit code.
    [ "$(gzip -dc "${GREMION_ROOT}/backups/current/postgres__t_pilot.sql.gz")" = "PGDUMP" ]
}

@test "an artefact the running system no longer has does not survive into the staged tree" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    mkdir -p "${GREMION_ROOT}/backups/current/volumes" \
             "${GREMION_ROOT}/backups/current/buckets/gone"
    printf 'dropped tenant' | gzip >"${GREMION_ROOT}/backups/current/t_dropped.sql.gz"
    printf 'removed volume'        >"${GREMION_ROOT}/backups/current/volumes/staging_gone.tar"
    printf 'removed object'        >"${GREMION_ROOT}/backups/current/buckets/gone/object"
    run "$BACKUP" --label fresh-2
    [ "$status" -eq 0 ]
    [ ! -e "${GREMION_ROOT}/backups/current/t_dropped.sql.gz" ]
    [ ! -e "${GREMION_ROOT}/backups/current/volumes/staging_gone.tar" ]
    [ ! -e "${GREMION_ROOT}/backups/current/buckets/gone" ]
    # and everything this run really did produce is there
    [ -s "${GREMION_ROOT}/backups/current/postgres__t_pilot.sql.gz" ]
    [ -s "${GREMION_ROOT}/backups/current/volumes/staging-state_pgdata.tar" ]
    [ -s "${GREMION_ROOT}/backups/current/keycloak.sql.gz" ]
}

# A dump killed mid-stream (TimeoutStartSec=6h, OOM, power loss) used to be
# written straight to its FINAL name by `… | gzip >"${DUMP_DIR}/$2.sql.gz"`, so
# a truncated-but-decompressible file was left sitting exactly where a finished
# dump belongs — and dump_has_content adopts it.
shim_docker_pg_dump_dies() {
    shim_docker_engine 'out="$GREMION_ROOT/backups/current/volumes"
case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\nstaging-state_nats\n" ;;
       *"project=staging-mail"*)  printf "staging-mail_spool\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
  "image inspect") echo "alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001" ;;
  "compose exec"|"compose "*)
     case "$*" in
       *count*)       printf "5\n" ;;
       *pg_database*) printf "control\ngremion\nkeycloak\npostgres\nt_pilot\n" ;;
       *"pg_dump -U postgres t_pilot"*) printf "PARTIAL-DUMP"; exit 1 ;;
       *pg_dump*)     printf "PGDUMP" ;;
     esac ;;
  pull*) exit 0 ;;
  run*)
     prev=""; tarfile=""
     for a in "$@"; do [ "$prev" = "-cf" ] && tarfile="$a"; prev="$a"; done
     mkdir -p "$out"; printf "tar-stub" > "${out}/${tarfile#/out/}" ;;
esac
exit 0'
}

@test "a pg_dump that dies mid-stream leaves no file at the final dump name" {
    shim_baseline; shim_docker_pg_dump_dies
    shim_rsync_honouring_excludes; shim_restic_ok
    run "$BACKUP" --label partial-1
    [ "$status" -eq 1 ]
    # The load-bearing half: nothing decompressible is left where a FINISHED
    # dump belongs, so no later run can adopt a killed one.
    [ ! -e "${GREMION_ROOT}/backups/current/postgres__t_pilot.sql.gz" ]
    [[ "$output" == *"pg_dump failed for database t_pilot on service postgres"* ]]
}

@test "a reset whose own inspection fails does not report an empty staged tree" {
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    # A guard whose own command failed would report an empty tree for every
    # tree there is, and the wholesale clear would be back to trusting rm.
    shim find 'exit 1'
    run "$BACKUP" --label find-1
    [ "$status" -eq 1 ]
    [[ "$output" == *"cannot inspect the staged tree: ${GREMION_ROOT}/backups/current"* ]]
}

# ---------------------------------------------------------------------------
# TASK 9, review round 4 — multi-Postgres-server dump naming
#
# The staged artefact used to be keyed on the DATABASE NAME alone
# (`${DUMP_DIR}/${db}.sql.gz`), while the enumeration runs per (service,
# database) pair. A database name that exists on two of the servers listed in
# BACKUP_POSTGRES_SERVICES therefore resolved to ONE path: the first server's
# dump was staged, the second server's was skipped by the very same-run cache
# check that keeps the kernel three from being dumped twice, and
# assert_dump_coverage — sharing the predicate — was vacuously satisfied. The
# run reported `databases=2 … ok=true` and exit 0 with one server's database
# missing from the staged tree and from the restic snapshot. §J requires every
# database on EVERY Postgres server, and this task's brief requires
# BACKUP_POSTGRES_SERVICES' behaviour to be asserted, never silently skipped.
# ---------------------------------------------------------------------------

# Two Postgres services, pg1 and pg2, each reporting exactly one database and
# both calling it `postgres`. Each server's pg_dump prints its OWN marker, so
# the staged files prove WHICH server each dump came from — a path check alone
# would pass on two copies of the same server's data.
shim_docker_two_pg_servers() {
    set_running_pg 'staging-state pg1' 'staging-state pg2'
    shim_docker_engine 'out="$GREMION_ROOT/backups/current/volumes"
case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\nstaging-state_nats\n" ;;
       *"project=staging-mail"*)  printf "staging-mail_spool\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
  "image inspect") echo "alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001" ;;
  "compose exec"|"compose "*)
     svc=""
     for a in "$@"; do case "$a" in pg1|pg2) svc="$a" ;; esac; done
     case "$*" in
       *count*)       printf "1\n" ;;
       *pg_database*) printf "postgres\n" ;;
       *pg_dump*)     printf "PGDUMP-FROM-%s" "$svc" ;;
     esac ;;
  pull*) exit 0 ;;
  run*)
     prev=""; tarfile=""
     for a in "$@"; do [ "$prev" = "-cf" ] && tarfile="$a"; prev="$a"; done
     mkdir -p "$out"; printf "tar-stub" > "${out}/${tarfile#/out/}" ;;
esac
exit 0'
}

@test "a database name that exists on two Postgres servers is dumped once per server" {
    shim_baseline; shim_docker_two_pg_servers
    shim_rsync_honouring_excludes; shim_restic_ok
    export BACKUP_POSTGRES_SERVICES='pg1 pg2'
    run "$BACKUP" --class daily --label two-servers
    [ "$status" -eq 0 ]
    # Both servers were really asked for the dump…
    assert_recorded docker "exec -T pg1 pg_dump -U postgres postgres"
    assert_recorded docker "exec -T pg2 pg_dump -U postgres postgres"
    # …and the staged tree carries one artefact per (service, database) pair,
    # each holding ITS OWN server's bytes. Read back from the filesystem.
    local d="${GREMION_ROOT}/backups/current"
    [ "$(gzip -dc "${d}/pg1__postgres.sql.gz")" = "PGDUMP-FROM-pg1" ]
    [ "$(gzip -dc "${d}/pg2__postgres.sql.gz")" = "PGDUMP-FROM-pg2" ]
    [[ "$output" == *"every enumerated database has a non-empty dump (2)"* ]]
    [[ "$output" == *"databases=2"* ]]
}

@test "the staged dump count is read from the filesystem, not from the pair count" {
    shim_baseline; shim_docker_two_pg_servers
    shim_rsync_honouring_excludes; shim_restic_ok
    export BACKUP_POSTGRES_SERVICES='pg1 pg2'
    run "$BACKUP" --class daily --label two-servers-count
    [ "$status" -eq 0 ]
    # Exactly two NON-kernel dumps, one per pair: a naming rule that collapsed
    # both pairs onto one path would leave one file here and still satisfy the
    # per-pair existence check.
    local n
    n="$(find "${GREMION_ROOT}/backups/current" -maxdepth 1 -type f -name '*__*.sql.gz' | wc -l)"
    [ "$n" -eq 2 ]
    # The kernel zone is untouched: scripts/backup.sh's own three dumps keep
    # their bare names, which is the contract Task 10 consumes.
    [ -s "${GREMION_ROOT}/backups/current/keycloak.sql.gz" ]
    [ ! -e "${GREMION_ROOT}/backups/current/pg1__keycloak.sql.gz" ]
}

@test "a Postgres service name that would break the dump naming rule is refused" {
    shim_baseline; shim_docker_with_pg "t_pilot"
    # `<service>__<database>.sql.gz` is split at the FIRST '__', so a service
    # name carrying '__' is ambiguous for Task 10's gremion-restore-into.
    set_running_pg 'staging-state pg__odd'
    export BACKUP_POSTGRES_SERVICES='pg__odd'
    run "$BACKUP" --class daily --label odd-service
    [ "$status" -eq 2 ]
    [[ "$output" == *"invalid Postgres service name (contains '__'): pg__odd"* ]]
}

# ---------------------------------------------------------------------------
# Review round 5: the KERNEL ZONE belongs to the kernel's own Postgres service
# ---------------------------------------------------------------------------
# Round 4 keyed the bare-name (kernel) zone on "whichever service happens to be
# FIRST in BACKUP_POSTGRES_SERVICES" — a purely positional, operator-controlled
# value that was never cross-checked against the kernel script's own exec target
# (`docker compose exec -T postgres`, kernel scripts/backup.sh:141). On a host
# that lists a SECOND, independent gremion-family Postgres server first, that
# server's own control/gremion/keycloak databases — the fixed database-name
# convention of every gremion deployment — resolved to the BARE kernel names,
# found the real kernel server's dumps already sitting there, and were never
# dumped at all. Every staged path stayed distinct, so the round-4 collision
# guard held, `every enumerated database has a non-empty dump (N)` printed, and
# the run exited 0 with a whole server's databases silently replaced by an
# unrelated server's bytes.
# ---------------------------------------------------------------------------

# Two Postgres services in the WRONG order: pg2 (a second, independent
# gremion-family stack, with the same fixed database names every gremion
# deployment has) listed FIRST, and `postgres` — the service the kernel's own
# scripts/backup.sh execs — listed second. Each server's pg_dump prints a marker
# naming the server AND the database, so the staged bytes prove which server
# each artefact came from.
shim_docker_kernel_listed_second() {
    set_running_pg 'staging-state pg2' 'staging-state postgres'
    shim_docker_engine 'out="$GREMION_ROOT/backups/current/volumes"
case "$1 $2" in
  "volume ls")
     case "$*" in
       *"project=staging-state"*) printf "staging-state_pgdata\nstaging-state_nats\n" ;;
       *"project=staging-mail"*)  printf "staging-mail_spool\n" ;;
     esac ;;
  "volume inspect") exit 0 ;;
  "image inspect") echo "alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001" ;;
  "compose exec"|"compose "*)
     svc=""; prev=""; last=""
     for a in "$@"; do
       if [ "$prev" = "-T" ]; then svc="$a"; fi
       prev="$a"; last="$a"
     done
     case "$*" in
       *count*)
          if [ "$svc" = pg2 ]; then printf "3\n"; else printf "4\n"; fi ;;
       *pg_database*)
          printf "control\ngremion\nkeycloak\n"
          if [ "$svc" = postgres ]; then printf "t_pilot\n"; fi ;;
       *pg_dump*)
          printf "PGDUMP-FROM-%s-%s" "$svc" "$last" ;;
     esac ;;
  pull*) exit 0 ;;
  run*)
     prev=""; tarfile=""
     for a in "$@"; do [ "$prev" = "-cf" ] && tarfile="$a"; prev="$a"; done
     mkdir -p "$out"; printf "tar-stub" > "${out}/${tarfile#/out/}" ;;
esac
exit 0'
}

@test "the kernel zone belongs to the kernel's own Postgres, not to the service listed first" {
    shim_baseline; shim_docker_kernel_listed_second
    shim_rsync_honouring_excludes; shim_restic_ok
    # The kernel's Postgres listed SECOND — the misordering round 4 dismissed as
    # merely wasteful. pg2 carries the same three database names the kernel
    # script writes, which is what turns it into data loss.
    export BACKUP_POSTGRES_SERVICES='pg2 postgres'
    run "$BACKUP" --class daily --label kernel-second
    [ "$status" -eq 0 ]
    # pg2's own control/gremion/keycloak were really dumped FROM pg2 …
    assert_recorded docker "exec -T pg2 pg_dump -U postgres control"
    assert_recorded docker "exec -T pg2 pg_dump -U postgres gremion"
    assert_recorded docker "exec -T pg2 pg_dump -U postgres keycloak"
    # … and the staged bytes are pg2's, read back from the filesystem.
    local d="${GREMION_ROOT}/backups/current"
    [ "$(gzip -dc "${d}/pg2__control.sql.gz")"  = "PGDUMP-FROM-pg2-control" ]
    [ "$(gzip -dc "${d}/pg2__gremion.sql.gz")"  = "PGDUMP-FROM-pg2-gremion" ]
    [ "$(gzip -dc "${d}/pg2__keycloak.sql.gz")" = "PGDUMP-FROM-pg2-keycloak" ]
    # The bare kernel zone still holds the KERNEL server's dumps, untouched and
    # not re-dumped, whatever order the operator wrote.
    [ "$(gzip -dc "${d}/control.sql.gz")" = "dump-of-control" ]
    refute_recorded docker "exec -T postgres pg_dump -U postgres control"
    [ -s "${d}/postgres__t_pilot.sql.gz" ]
    [[ "$output" == *"every enumerated database has a non-empty dump (7)"* ]]
    [[ "$output" == *"databases=7"* ]]
}

@test "a kernel script whose Postgres service cannot be read gives up the kernel zone" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    # The one fact the zone rests on is gone. Claiming the zone for a guessed
    # service is exactly the aliasing that loses a database, so the run keeps
    # every enumerated database under its own pair name and says so.
    strip_kernel_stub_exec_line
    run "$BACKUP" --class daily --label no-exec-line
    [ "$status" -eq 0 ]
    [[ "$output" == *"BACKUP-WARN: cannot read the Postgres service"* ]]
    local d="${GREMION_ROOT}/backups/current"
    # Every enumerated database has its OWN artefact — including the three whose
    # names collide with the kernel script's.
    [ -s "${d}/postgres__keycloak.sql.gz" ]
    [ -s "${d}/postgres__control.sql.gz" ]
    assert_recorded docker "pg_dump -U postgres keycloak"
    # The kernel script's own dumps are still staged and still backed up.
    [ -s "${d}/keycloak.sql.gz" ]
    [[ "$output" == *"every enumerated database has a non-empty dump (5)"* ]]
}

@test "the kernel zone follows the kernel script's exec target when it is renamed" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    # Spec B may rename the kernel's Postgres service. The zone follows the
    # script — observed, not assumed — and the departure from the contract this
    # program was written against is reported rather than swallowed.
    rename_kernel_stub_exec_service pgkernel
    set_running_pg 'staging-state pgkernel'
    export BACKUP_POSTGRES_SERVICES='pgkernel'
    run "$BACKUP" --class daily --label renamed-kernel-pg
    [ "$status" -eq 0 ]
    [[ "$output" == *"not the expected 'postgres'"* ]]
    local d="${GREMION_ROOT}/backups/current"
    refute_recorded docker "pg_dump -U postgres keycloak"
    [ ! -e "${d}/pgkernel__keycloak.sql.gz" ]
    [ -s "${d}/pgkernel__t_pilot.sql.gz" ]
    [[ "$output" == *"every enumerated database has a non-empty dump (5)"* ]]
}

# ---------------------------------------------------------------------------
# R29-MD-A (A1b): the staged database dumps are personal data. The deploy user
# runs gremion-backup with umask 022 and its own kernel script wrote the three
# kernel dumps under it, so keycloak.sql.gz, gremion.sql.gz and control.sql.gz
# were world-readable inside a 0755 stage tree. Every dump is now created
# private (umask 077) and the stage directory is 0700 (GDPR Art. 32(1)(b)).
# Modes are asserted after a run under an outer umask 022, on the files.
# ---------------------------------------------------------------------------

@test "the staged tree is 0700 and every staged database dump is 0600, the kernel three included" {
    fs_carries_modes "$GREMION_ROOT" || skip "this filesystem does not store POSIX modes (proven in the bats runner)"
    shim_baseline; shim_docker_full; shim_rsync_honouring_excludes; shim_restic_ok
    umask 022
    run "$BACKUP" --class daily --label private-1
    [ "$status" -eq 0 ]
    local d="${GREMION_ROOT}/backups/current" f n=0
    [ "$(stat -c %a "$d")" = 700 ] || { echo "the staged tree is mode $(stat -c %a "$d"), not 700" >&2; return 1; }
    for f in keycloak gremion control; do
        [ -s "${d}/${f}.sql.gz" ] || { echo "the kernel dump ${f}.sql.gz was not staged" >&2; return 1; }
        [ "$(stat -c %a "${d}/${f}.sql.gz")" = 600 ] \
            || { echo "${f}.sql.gz is mode $(stat -c %a "${d}/${f}.sql.gz"), not 600" >&2; return 1; }
    done
    for f in "$d"/postgres__*.sql.gz; do
        [ -e "$f" ] || continue
        n=$((n + 1))
        [ "$(stat -c %a "$f")" = 600 ] || { echo "${f##*/} is mode $(stat -c %a "$f"), not 600" >&2; return 1; }
    done
    [ "$n" -ge 2 ] || { echo "expected dump_database's own outputs (postgres__*.sql.gz), found ${n}" >&2; return 1; }
}

@test "the real kernel scripts/backup.sh writes its three dumps 0600 under umask 022" {
    fs_carries_modes "$GREMION_ROOT" || skip "this filesystem does not store POSIX modes (proven in the bats runner)"
    # The real script in a scratch release tree: a docker shim answers pg_dump
    # with bytes, and a failing restic stops the run at phase 2, after the dumps.
    # The exit code is not asserted; the files are.
    local t="${GREMION_ROOT}/kernel-tree"
    mkdir -p "${t}/scripts"
    cp "${PROJECT_ROOT}/scripts/backup.sh" "${t}/scripts/backup.sh"
    printf 'POSTGRES_USER=postgres\nRESTIC_PASSWORD=scratch-not-a-secret\nBACKUP_DIR=%s/bk\n' "$t" > "${t}/.env"
    shim docker 'case "$*" in *pg_dump*) printf "PGDUMP" ;; esac'
    shim restic 'exit 1'
    umask 022
    run bash "${t}/scripts/backup.sh"
    assert_recorded docker "pg_dump -U postgres keycloak"
    local f
    for f in keycloak gremion control; do
        [ -s "${t}/bk/current/${f}.sql.gz" ] || { echo "${f}.sql.gz was not written: ${output}" >&2; return 1; }
        [ "$(stat -c %a "${t}/bk/current/${f}.sql.gz")" = 600 ] \
            || { echo "${f}.sql.gz is mode $(stat -c %a "${t}/bk/current/${f}.sql.gz"), not 600" >&2; return 1; }
    done
}

# ---------------------------------------------------------------------------
# K-21 / TASK-232 (spec B27 cross-check): every running PostgreSQL server of the
# state project must be in BACKUP_POSTGRES_SERVICES.
#
# assert_dump_coverage only compares the servers it is GIVEN, so a labelled
# server missing from the list (nextcloud-postgres, messaging-postgres,
# governance-postgres) was never enumerated, never dumped and never noticed: the
# run ended ok with a whole server absent from the snapshot. The cross-check
# asks the engine which labelled servers run in `<stack>-state` and refuses the
# run, before anything is staged, when one of them is not in the list.
# ---------------------------------------------------------------------------

# Every file under the staged tree that is a database dump, kernel zone included.
staged_dump_files() {
    find "${GREMION_ROOT}/backups/current" -type f -name '*.sql.gz' 2>/dev/null || true
}

@test "a running labelled server missing from BACKUP_POSTGRES_SERVICES refuses the run and names it" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    set_running_pg 'staging-state postgres' 'staging-state nextcloud-postgres'
    export BACKUP_POSTGRES_SERVICES='postgres'
    run "$BACKUP" --class daily --label missing-server
    [ "$status" -eq 1 ]
    [[ "$output" == *"missing from BACKUP_POSTGRES_SERVICES: nextcloud-postgres"* ]]
    # The listed server is not reported as missing.
    [[ "$output" != *"missing from BACKUP_POSTGRES_SERVICES: postgres"* ]]
    # It was the engine's labelled, state-project containers that were asked.
    assert_recorded docker "ps --filter label=org.gremion.postgres --filter label=com.docker.compose.project=staging-state"
}

@test "the server cross-check refuses before anything is staged or dumped" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    set_running_pg 'staging-state postgres' 'staging-state nextcloud-postgres'
    export BACKUP_POSTGRES_SERVICES='postgres'
    run "$BACKUP" --class daily --label missing-server-early
    [ "$status" -eq 1 ]
    # Read back from the filesystem: no dump of any zone exists, the kernel
    # script never ran, and no database was ever enumerated or dumped.
    [ -z "$(staged_dump_files)" ]
    refute_recorded kernel-backup "BACKUP_DIR="
    refute_recorded docker "pg_dump"
    refute_recorded docker "pg_database"
}

@test "a list that names every running labelled server passes the cross-check and prints the count" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    set_running_pg 'staging-state postgres' 'staging-state nextcloud-postgres'
    export BACKUP_POSTGRES_SERVICES='postgres nextcloud-postgres'
    run "$BACKUP" --class daily --label all-servers
    [ "$status" -eq 0 ]
    [[ "$output" == *"every running PostgreSQL server of staging-state is in BACKUP_POSTGRES_SERVICES (2)"* ]]
    # The two servers were really dumped, not just listed.
    assert_recorded docker "exec -T nextcloud-postgres pg_dump -U postgres t_pilot"
    [ -s "${GREMION_ROOT}/backups/current/nextcloud-postgres__t_pilot.sql.gz" ]
}

@test "a labelled server of another compose project is not counted as a missing server" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    # A second stack on the same engine: its labelled server runs, and is not
    # ours to back up.
    set_running_pg 'staging-state postgres' 'other-state nextcloud-postgres'
    export BACKUP_POSTGRES_SERVICES='postgres'
    run "$BACKUP" --class daily --label other-stack
    [ "$status" -eq 0 ]
    [[ "$output" == *"is in BACKUP_POSTGRES_SERVICES (1)"* ]]
    [[ "$output" != *"nextcloud-postgres"* ]]
}

@test "a server query that fails fails the run closed, before anything is staged" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    touch "${GREMION_ROOT}/.ps-fails"
    run "$BACKUP" --class daily --label discovery-fails
    [ "$status" -eq 1 ]
    [[ "$output" == *"cannot list the running PostgreSQL servers of staging-state"* ]]
    [ -z "$(staged_dump_files)" ]
    refute_recorded docker "pg_dump"
}

@test "a server query that returns no server does not pass vacuously" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    # Only another stack's server is running: the state project has none, yet
    # the kernel's own server is always expected in it.
    set_running_pg 'other-state nextcloud-postgres'
    run "$BACKUP" --class daily --label no-servers
    [ "$status" -eq 1 ]
    [[ "$output" == *"no running PostgreSQL server found in staging-state"* ]]
    [ -z "$(staged_dump_files)" ]
    refute_recorded docker "pg_dump"
}

# ---------------------------------------------------------------------------
# Per-server superuser. Only the kernel's own server runs as `postgres`; every
# module and service server (governance-postgres, nextcloud-postgres,
# messaging-postgres, ...) is created with its OWN POSTGRES_USER and has no
# `postgres` role. Enumerating and dumping every listed server as the kernel's
# user therefore failed on exactly the servers the cross-check above forces into
# the list, and no backup could finish. Each server is now asked for its own
# superuser and connected to as that user, on the maintenance database.
# ---------------------------------------------------------------------------

@test "every listed server is enumerated and dumped as its own superuser, governance-postgres included" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    set_running_pg 'staging-state postgres' 'staging-state governance-postgres' 'staging-state nextcloud-postgres'
    printf '%s\n' 'postgres postgres' 'governance-postgres governance' 'nextcloud-postgres nextcloud' \
        > "${GREMION_ROOT}/.pg-users"
    export BACKUP_POSTGRES_SERVICES='postgres governance-postgres nextcloud-postgres'
    run "$BACKUP" --class daily --label own-superuser
    [ "$status" -eq 0 ]
    [[ "$output" == *"every running PostgreSQL server of staging-state is in BACKUP_POSTGRES_SERVICES (3)"* ]]
    # Enumeration on the maintenance database, as the server's own user.
    assert_recorded docker "exec -T governance-postgres psql -U governance -d postgres"
    assert_recorded docker "exec -T nextcloud-postgres psql -U nextcloud -d postgres"
    # Dumps as the same user, never as the kernel's.
    assert_recorded docker "exec -T governance-postgres pg_dump -U governance t_pilot"
    assert_recorded docker "exec -T nextcloud-postgres pg_dump -U nextcloud t_pilot"
    refute_recorded docker "exec -T governance-postgres pg_dump -U postgres"
    refute_recorded docker "exec -T governance-postgres psql -U postgres"
    [ -s "${GREMION_ROOT}/backups/current/governance-postgres__t_pilot.sql.gz" ]
    [ -s "${GREMION_ROOT}/backups/current/nextcloud-postgres__t_pilot.sql.gz" ]
}

@test "a server whose container cannot be asked for its user is still enumerated as the kernel's user" {
    shim_baseline; shim_docker_full
    shim_rsync_honouring_excludes; shim_restic_ok
    # No .pg-users fixture: `printenv` answers nothing, as a minimal image
    # without the variable would. The kernel's POSTGRES_USER is the fallback.
    run "$BACKUP" --class daily --label user-fallback
    [ "$status" -eq 0 ]
    assert_recorded docker "exec -T postgres pg_dump -U postgres t_pilot"
    # The fallback is not silent: a later "role does not exist" can be traced to
    # the failed lookup.
    [[ "$output" == *"could not read POSTGRES_USER from postgres; using postgres"* ]]
}
