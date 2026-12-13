#!/usr/bin/env bats
# Unit tests for infra/host/bin/gremion-restore-into.
# restic, docker and scripts/restore.sh are all shimmed: this file never
# restores anything real. The real restore is test/host/integration/restore-proof.sh.

load 'test_helper/host'

KERNEL_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../.." && pwd)"
RESTORE_INTO="${KERNEL_ROOT}/infra/host/bin/gremion-restore-into"

setup() {
    setup_host_root
    write_target_env
    write_release_tree
    stub_neuter
    shim_restic_ok
    shim_docker_ok
}

teardown() {
    teardown_host_root
}

write_target_env() {
    cat >"${GREMION_ROOT}/etc/env/state.env" <<'EOF'
STACK=stg
COMPOSE_PROJECT_NAME=stg-state
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
PLATFORM_DOMAIN=example.org
TRAEFIK_CERT_RESOLVER=
POSTGRES_USER=postgres
CONTROL_DB_NAME=control
RESTIC_REPOSITORY=/opt/gremion/backups/repo
RESTIC_PASSWORD=fixturepw
EOF
    chmod 600 "${GREMION_ROOT}/etc/env/state.env"
}

# A release tree whose restore.sh has the current case arms. The unreachable
# `docker compose exec -T postgres` line is the shape of the real kernel script
# (scripts/restore.sh execs its Postgres by name, twice); gremion-restore-into
# reads the SERVICE the script restores into out of that line, exactly the way
# gremion-backup reads the service its dumps came FROM out of scripts/backup.sh.
write_release_tree() {
    mkdir -p "${GREMION_ROOT}/current/scripts"
    cat >"${GREMION_ROOT}/current/scripts/restore.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
read -r CONFIRM
[[ "$CONFIRM" == "yes" ]] || exit 9
if [[ "${RESTORE_SH_NEVER:-}" == "1" ]]; then
    docker compose exec -T postgres psql -U postgres
fi
case "$1" in
    keycloak|gremion|control)
        echo "restored $1 from $2" >>"${GREMION_ROOT}/runtime/restore-sh.log"
        ;;
    *) exit 1 ;;
esac
EOF
    chmod 755 "${GREMION_ROOT}/current/scripts/restore.sh"
}

stub_neuter() {
    cat >"${GREMION_ROOT}/bin/neuter-stub" <<'EOF'
#!/usr/bin/env bash
echo "NEUTER-STUB $*" >>"${GREMION_ROOT}/runtime/neuter.log"
EOF
    chmod 755 "${GREMION_ROOT}/bin/neuter-stub"
    export NEUTER_BIN="${GREMION_ROOT}/bin/neuter-stub"
}

# The per-module restore helper of the release tree (scripts/backup/). A stub:
# it records the argv it was given and the confirmation it read from stdin, the
# way the real helper reads one, and restores nothing.
write_release_helper() {
    mkdir -p "${GREMION_ROOT}/current/scripts/backup"
    cat >"${GREMION_ROOT}/current/scripts/backup/restore-module-db.sh" <<'HELPER'
#!/usr/bin/env bash
set -euo pipefail
# --check is the pre-flight mode: no confirmation, nothing changed. A database
# listed in runtime/check-fail is refused the way the real helper refuses a dump
# that names a role the server does not have (exit 3).
if [[ "${1:-}" == --check ]]; then
    echo "check svc=$2 db=$3 dump=$(basename "$4")" >>"${GREMION_ROOT}/runtime/helper-check.log"
    if [[ -f "${GREMION_ROOT}/runtime/check-fail" ]] && grep -qx "$3" "${GREMION_ROOT}/runtime/check-fail"; then
        echo "[restore-module-db] ERROR: BLOCKED: $(basename "$4") names role(s) 'tenant_owner' that do not exist on service '$2'; nothing dropped" >&2
        exit 3
    fi
    exit 0
fi
read -r CONFIRM
echo "helper svc=$1 db=$2 dump=$(basename "$3") confirm=${CONFIRM}" >>"${GREMION_ROOT}/runtime/helper.log"
HELPER
    chmod 755 "${GREMION_ROOT}/current/scripts/backup/restore-module-db.sh"
}

# The Postgres servers the engine reports as running in the target project
# (label org.gremion.postgres), one compose service per line.
set_pg_running() {
    printf '%s\n' "$@" >"${GREMION_ROOT}/runtime/pg-running"
}

# restic shim staging exactly the dumps named (basenames without .sql.gz).
shim_restic_dumps() {
    local names="$*"
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
s="$target/opt/gremion/backups/current"
mkdir -p "$s/volumes" "$target/opt/gremion/etc/env"
for n in '"$names"'; do
  case "$n" in
    *:tables) printf "CREATE TABLE public.t (a integer);\n" | gzip >"$s/${n%:tables}.sql.gz" ;;
    *:empty) printf -- "--\n-- PostgreSQL database dump\n--\nSET statement_timeout = 0;\n" | gzip >"$s/${n%:empty}.sql.gz" ;;
    *:objects) printf "SET statement_timeout = 0;\nCREATE FUNCTION public.f() RETURNS integer LANGUAGE sql AS 1;\n" | gzip >"$s/${n%:objects}.sql.gz" ;;
    *:corrupt) printf "this is not gzip" >"$s/${n%:corrupt}.sql.gz" ;;
    *__postgres) printf -- "--\n-- PostgreSQL database dump\n--\nSET statement_timeout = 0;\n" | gzip >"$s/$n.sql.gz" ;;
    *__*) printf "CREATE TABLE public.t (a integer);\n" | gzip >"$s/$n.sql.gz" ;;
    *) : | gzip >"$s/$n.sql.gz" ;;
  esac
done
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
exit 0'
}

# restic restore materialises the REAL Task 9 layout: backups/current.
#
# The shim also MODELS restic itself: restic takes its repository and password
# from the environment and fails when either is missing, and sudo env_reset
# drops whatever the operator exported in their own shell. A shim that ignored
# both keys is what let the host path ship unable to run at all, so this one
# fails the way restic does and records what it actually saw.
shim_restic_ok() {
    shim restic '
if [ -z "${RESTIC_REPOSITORY:-}" ]; then
  echo "Fatal: Please specify repository location (-r or --repository-file)" >&2
  exit 1
fi
if [ -z "${RESTIC_PASSWORD:-}" ]; then
  echo "Fatal: resolving password failed: exhausted configured password sources" >&2
  exit 1
fi
echo "repo=$RESTIC_REPOSITORY pass=$RESTIC_PASSWORD" >>"$GREMION_ROOT/runtime/restic-env.log"
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
[ -n "$target" ] || exit 1
s="$target/opt/gremion/backups/current"
mkdir -p "$s/volumes" "$target/opt/gremion/etc/env"
: | gzip >"$s/control.sql.gz"
: | gzip >"$s/keycloak.sql.gz"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
printf "x" >"$s/volumes/alpha-state_pg-data.tar"
printf "x" >"$s/volumes/alpha-state_files-data.tar"
exit 0'
}

shim_docker_ok() {
    shim docker '
args="$*"
case "$args" in
  "volume inspect stg_traefik_acme") exit 0 ;;
  *"ps -q nextcloud"*) echo cid-nc; exit 0 ;;
  *"ps -q postgres"*)  echo cid-pg; exit 0 ;;
  *"label=org.gremion.postgres"*)
      cat "$GREMION_ROOT/runtime/pg-running" 2>/dev/null || true; exit 0 ;;
  "exec cid-nc sha256sum /files/proof.txt")
      echo "d0be2dc421be4fcd0172e5afceea3970e2f3d940  /files/proof.txt"; exit 0 ;;
  *"FROM proof_row"*) echo ratified; exit 0 ;;
  *"find /v -type f | wc -l"*) echo 2; exit 0 ;;
  *) exit 0 ;;
esac'
}

PROOF_FILE="/files/proof.txt:d0be2dc421be4fcd0172e5afceea3970e2f3d940"
PROOF_ROW="control:SELECT v FROM proof_row WHERE k='seed':ratified"

@test "gremion-restore-into exists and is executable" {
    [ -x "$RESTORE_INTO" ]
}

@test "gremion-restore-into is strict-mode bash sourcing the host common library" {
    grep -q '^#!/usr/bin/env bash$' "$RESTORE_INTO"
    grep -q '^set -euo pipefail$' "$RESTORE_INTO"
    grep -q '\. "\$SCRIPT_DIR/\.\./lib/common\.sh"' "$RESTORE_INTO"
}

@test "gremion-restore-into carries the shellcheck source directive" {
    grep -q '^# shellcheck source=\.\./lib/common\.sh$' "$RESTORE_INTO"
}

@test "gremion-restore-into uses no forbidden compose flag" {
    run grep -nE 'docker compose (-f|-p|--profile| [^-])' "$RESTORE_INTO"
    [ "$status" -ne 0 ]
    grep -q 'docker compose --env-file' "$RESTORE_INTO"
}

@test "gremion-restore-into without arguments exits 2 with usage" {
    run "$RESTORE_INTO"
    [ "$status" -eq 2 ]
    [[ "$output" == *"usage: gremion-restore-into --stack S --snapshot ID|latest"* ]]
}

@test "gremion-restore-into demands both proof kinds" {
    run "$RESTORE_INTO" --stack stg --snapshot latest
    [ "$status" -eq 2 ]
    [[ "$output" == *"restore proof requires at least one --proof-file and one --proof-row"* ]]
}

# WATCH IT FAIL: the public-unit refusal.
@test "gremion-restore-into refuses a target with a public certificate resolver" {
    sed -i 's/^TRAEFIK_CERT_RESOLVER=$/TRAEFIK_CERT_RESOLVER=le-http/' \
        "${GREMION_ROOT}/etc/env/state.env"
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 2 ]
    [[ "$output" == *"refusing to restore into stg: TRAEFIK_CERT_RESOLVER=le-http"* ]]
}

@test "gremion-restore-into refuses a --stack that does not match STACK" {
    run "$RESTORE_INTO" --stack other --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 2 ]
    [[ "$output" == *"--stack other does not match STACK=stg"* ]]
}

# WATCH IT FAIL: a restore step that writes into etc/ must be caught.
@test "gremion-restore-into exits 1 when etc/ changed during the restore" {
    shim docker '
args="$*"
case "$args" in
  "run --rm -v"*tar*) printf "leak\n" >>"$GREMION_ROOT/etc/env/state.env"; exit 0 ;;
  "volume inspect stg_traefik_acme") exit 0 ;;
  *) exit 0 ;;
esac'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 1 ]
    [[ "$output" == *"etc/ changed during the restore"* ]]
}

@test "gremion-restore-into runs restore.sh for every dump, confirmed, in the target project" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    grep -q "restored control from " "${GREMION_ROOT}/runtime/restore-sh.log"
    grep -q "restored keycloak from " "${GREMION_ROOT}/runtime/restore-sh.log"
    [[ "$output" == *"databases restored: 2"* ]]
}

@test "gremion-restore-into exits 3 when restore.sh cannot target a dump" {
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
s="$target/opt/gremion/backups/current"
mkdir -p "$s/volumes" "$target/opt/gremion/etc/env"
: | gzip >"$s/t_pilot.sql.gz"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
exit 0'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: restore.sh cannot target 't_pilot'"* ]]
}

@test "gremion-restore-into renames every volume into the target stack and skips the database volume" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    assert_recorded docker "volume create stg_traefik_acme"
    assert_recorded docker "volume create stg-state_files-data"
    [[ "$output" == *"SKIP volume alpha-state_pg-data"* ]]
    [[ "$output" == *"volumes restored: 2 (1 skipped)"* ]]
    # the source stack's names never reach docker, and the pg data dir is not written
    run grep -c "volume create alpha" "$SHIM_LOG"
    [ "$status" -ne 0 ]
    run grep -c "volume create stg-state_pg-data" "$SHIM_LOG"
    [ "$status" -ne 0 ]
}

# F1-FIX-09 (K6#1). The default skip pattern required an UNDERSCORE before
# `pg-data`, so the module Postgres volumes of docker-compose.yml (board-pg-data,
# calendar-pg-data, ... -- compose names them <project>_<volume>) were not skipped:
# a leaf's live data directory was wiped and re-untarred under a running server and
# carried the SOURCE instance's roles into the target. Every `*-pg-data` volume of
# the compose file is listed here, and the proof is on the docker calls the program
# actually made, not on its summary line.
@test "gremion-restore-into skips every -pg-data volume, module Postgres volumes included" {
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
s="$target/opt/gremion/backups/current"
mkdir -p "$s/volumes" "$target/opt/gremion/etc/env"
: | gzip >"$s/control.sql.gz"
: | gzip >"$s/keycloak.sql.gz"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
printf "x" >"$s/volumes/alpha-state_files-data.tar"
printf "x" >"$s/volumes/alpha_pg_data.tar"
for v in pg-data board-pg-data calendar-pg-data content-pg-data finance-pg-data newsletter-pg-data vault-pg-data; do
  printf "x" >"$s/volumes/alpha-state_${v}.tar"
done
exit 0'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    local v
    for v in pg-data board-pg-data calendar-pg-data content-pg-data finance-pg-data newsletter-pg-data vault-pg-data; do
        [[ "$output" == *"SKIP volume alpha-state_${v}"* ]]
        refute_recorded docker "volume create stg-state_${v}"
    done
    # the non-database volumes are still restored
    assert_recorded docker "volume create stg_traefik_acme"
    assert_recorded docker "volume create stg-state_files-data"
    # gremion_pg_data is the kernel's fixed volume name (underscores throughout)
    [[ "$output" == *"SKIP volume alpha_pg_data"* ]]
    refute_recorded docker "volume create stg_pg_data"
    [[ "$output" == *"volumes restored: 2 (8 skipped)"* ]]
}

@test "gremion-restore-into refuses a snapshot carrying buckets/ (exit 3) before restoring anything (TRD-066/354)" {
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
s="$target/opt/gremion/backups/current"
mkdir -p "$s/volumes" "$s/buckets/nextcloud" "$target/opt/gremion/etc/env"
: | gzip >"$s/control.sql.gz"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
exit 0'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: snapshot latest carries buckets/"* ]]
    # refused, never skipped, and nothing restored: restore.sh never ran and
    # no volume was created or unpacked
    [ ! -e "${GREMION_ROOT}/runtime/restore-sh.log" ]
    run grep -cE "volume create|tar -xf" "$SHIM_LOG"
    [ "$status" -ne 0 ]
}

@test "gremion-restore-into refuses a snapshot whose buckets is a dangling symlink (refused, never skipped)" {
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
s="$target/opt/gremion/backups/current"
mkdir -p "$s/volumes" "$target/opt/gremion/etc/env"
ln -s /nonexistent-bucket-store "$s/buckets"
: | gzip >"$s/control.sql.gz"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
exit 0'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: snapshot latest carries buckets/"* ]]
    [ ! -e "${GREMION_ROOT}/runtime/restore-sh.log" ]
}

# The flat disaster-recovery layout stays supported.
@test "gremion-restore-into also finds the flat backups tree" {
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
s="$target/opt/gremion/backups"
mkdir -p "$s/volumes" "$target/opt/gremion/etc/env"
: | gzip >"$s/control.sql.gz"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
exit 0'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"databases restored: 1"* ]]
}

# WATCH IT FAIL: a stale flat tree beside the staged one must not win.
@test "gremion-restore-into prefers the deepest backups tree when both layouts are present" {
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
old="$target/opt/gremion/backups"
new="$target/opt/gremion/backups/current"
mkdir -p "$old/volumes" "$new/volumes" "$target/opt/gremion/etc/env"
: | gzip >"$old/gremion.sql.gz"
printf "x" >"$old/volumes/alpha_traefik_acme.tar"
: | gzip >"$new/control.sql.gz"
: | gzip >"$new/keycloak.sql.gz"
printf "x" >"$new/volumes/alpha_traefik_acme.tar"
printf "x" >"$new/volumes/alpha-state_files-data.tar"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
exit 0'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"databases restored: 2"* ]]
    grep -q "restored keycloak from " "${GREMION_ROOT}/runtime/restore-sh.log"
    run grep -c "restored gremion from " "${GREMION_ROOT}/runtime/restore-sh.log"
    [ "$status" -ne 0 ]
}

# Task 9 stages a NON-kernel dump as <service>__<database>.sql.gz, split at the
# FIRST '__'. A dump of the service restore.sh itself restores into is restorable
# under its database name — the case gremion-backup's header calls out, where the
# kernel script did not write a dump it enumerated.
@test "gremion-restore-into splits a service__database staged name at the first __" {
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
s="$target/opt/gremion/backups/current"
mkdir -p "$s/volumes" "$target/opt/gremion/etc/env"
: | gzip >"$s/postgres__control.sql.gz"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
exit 0'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"postgres__control.sql.gz -> service postgres database control"* ]]
    grep -q "restored control from " "${GREMION_ROOT}/runtime/restore-sh.log"
    [[ "$output" == *"databases restored: 1"* ]]
}

# A dump taken from a SECOND Postgres server (a module's own <id>-postgres) is
# restored through the helper of the release tree (scripts/backup/
# restore-module-db.sh), into the compose service named in the staged name.
# This is the revised meaning of the old "exits 3 for a dump from a Postgres
# service restore.sh cannot address" test: exit 3 now only happens when the
# helper or the server is missing, see the tests after this one.
@test "gremion-restore-into restores a module-server dump through the helper into the right service" {
    write_release_helper
    set_pg_running postgres analytics
    shim_restic_dumps control analytics__metrics
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"analytics__metrics.sql.gz -> service analytics database metrics"* ]]
    [[ "$output" == *"databases restored: 2"* ]]
    grep -qx "helper svc=analytics db=metrics dump=analytics__metrics.sql.gz confirm=yes" \
        "${GREMION_ROOT}/runtime/helper.log"
    grep -q "restored control from " "${GREMION_ROOT}/runtime/restore-sh.log"
    # the kernel dump never goes through the helper, the module dump never through restore.sh
    run grep -c "svc=postgres" "${GREMION_ROOT}/runtime/helper.log"
    [ "$status" -ne 0 ]
    run grep -c "restored metrics" "${GREMION_ROOT}/runtime/restore-sh.log"
    [ "$status" -ne 0 ]
    # the servers were asked of the TARGET project, by label
    assert_recorded docker "label=org.gremion.postgres"
    assert_recorded docker "label=com.docker.compose.project=stg-state"
}

@test "gremion-restore-into counts helper and restore.sh databases together" {
    write_release_helper
    set_pg_running postgres analytics billing
    shim_restic_dumps control keycloak analytics__metrics billing__ledger
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"databases restored: 4"* ]]
    [ "$(grep -c . "${GREMION_ROOT}/runtime/helper.log")" -eq 2 ]
    jq -e '.artefacts.databases == 4' "${GREMION_ROOT}/runtime/last-restore.json"
}

# WATCH IT FAIL: the exact shape Task 9's round-5 finding was about: ONE
# database name present on TWO Postgres servers. Keyed on the database name
# alone the two dumps collapse onto one target and one server's data is lost
# without a word; here each stays its own (service, database) pair, and the
# module server's copy reaches ITS service through the helper, never the kernel
# server's restore.sh.
@test "gremion-restore-into keeps two same-named databases from different services distinct" {
    write_release_helper
    set_pg_running postgres analytics
    shim_restic_dumps postgres__control analytics__control
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"postgres__control.sql.gz -> service postgres database control"* ]]
    [[ "$output" == *"analytics__control.sql.gz -> service analytics database control"* ]]
    [ "$(grep -c "restored control from " "${GREMION_ROOT}/runtime/restore-sh.log")" -eq 1 ]
    grep -q "restored control from .*postgres__control.sql.gz" "${GREMION_ROOT}/runtime/restore-sh.log"
    [ "$(grep -c . "${GREMION_ROOT}/runtime/helper.log")" -eq 1 ]
    grep -qx "helper svc=analytics db=control dump=analytics__control.sql.gz confirm=yes" \
        "${GREMION_ROOT}/runtime/helper.log"
}

# WATCH IT FAIL: the helper is part of the all-or-nothing pre-flight. A release
# tree without it blocks the whole restore, naming the helper, before the kernel
# dump that WOULD have been restorable is touched.
@test "gremion-restore-into exits 3 naming the helper when the release tree lacks it" {
    set_pg_running postgres analytics
    shim_restic_dumps control analytics__metrics
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"scripts/backup/restore-module-db.sh"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    run grep -cE "volume create|tar -xf" "$SHIM_LOG"
    [ "$status" -ne 0 ]
}

# WATCH IT FAIL: a needed server that is not a running container of the target
# project blocks the restore up front, so the kernel dump staged BEFORE it
# (control sorts first) is untouched.
@test "gremion-restore-into exits 3 naming a service that is not running and restores nothing" {
    write_release_helper
    set_pg_running postgres
    shim_restic_dumps control analytics__metrics
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"'analytics'"* ]]
    # The old refusal ("restore.sh cannot target ...") also named the service
    # and also exited 3; only the new pre-flight says WHY: not running in the
    # TARGET project.
    [[ "$output" == *"is not a running PostgreSQL server"* ]]
    [[ "$output" == *"target project stg-state"* ]]
    [[ "$output" != *"restore.sh cannot target"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

# WATCH IT FAIL: a staged name outside the identifier pattern the helper accepts
# would be refused by the helper with exit 2, but only AFTER the dumps sorted
# before it were replaced. The pre-flight applies the same pattern, so nothing
# is touched.
@test "gremion-restore-into exits 3 for a module dump whose name the helper would refuse and restores nothing" {
    write_release_helper
    set_pg_running postgres analytics
    shim_restic_dumps control analytics__-lead analytics__template1
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"identifier"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

# The two programs carry the same pattern text; one drifting from the other is
# the failure above again.
@test "gremion-restore-into and the helper carry the same identifier patterns" {
    local f
    for f in SERVICE_RE DATABASE_RE; do
        [ -n "$(grep "^${f}=" "$RESTORE_INTO")" ]
        [ "$(grep "^${f}=" "$RESTORE_INTO")" = "$(grep "^${f}=" "${KERNEL_ROOT}/scripts/backup/restore-module-db.sh")" ]
    done
}

@test "gremion-restore-into exits 3 when the engine cannot list the running servers" {
    write_release_helper
    shim docker '
case "$*" in
  *"label=org.gremion.postgres"*) exit 1 ;;
  *) exit 0 ;;
esac'
    shim_restic_dumps control analytics__metrics
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: cannot list the running PostgreSQL servers of stg-state"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

# A kernel-only snapshot never needs the helper, so a release tree without it
# (an older tag) still restores, and the engine is not even asked.
@test "gremion-restore-into does not need the helper or the engine listing for kernel-zone dumps" {
    shim_restic_dumps control keycloak
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    refute_recorded docker "label=org.gremion.postgres"
}

# When the release's restore.sh names no readable service nothing says which
# <service>__<database> dump is the kernel zone's (restore.sh's, with its arms)
# and which belongs to a module server (the helper's): the old behaviour stands,
# every such dump is BLOCKED and nothing is restored. In particular a kernel
# database is never sent through the helper, which would bypass restore.sh.
# WATCH IT FAIL: the dump used to go through the helper.
@test "gremion-restore-into stays BLOCKED for a service dump when restore.sh names no service" {
    write_release_helper
    set_pg_running postgres analytics
    sed -i '/docker compose exec -T postgres/d' "${GREMION_ROOT}/current/scripts/restore.sh"
    shim_restic_dumps postgres__control analytics__metrics
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"RESTORE-WARN"* ]]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"names no readable compose service"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
}

# gremion-backup enumerates every non-template database of every server, the
# maintenance database `postgres` included, so a real snapshot carries a
# <service>__postgres.sql.gz for EACH server (the kernel's too). That database is
# the one every restore session connects through: it cannot be dropped, and it
# holds nothing a restore has to bring back. An empty one is announced and
# skipped, and its server need not even be running; it is not counted as restored.
@test "gremion-restore-into skips an empty maintenance-database dump of every server" {
    shim_restic_dumps control postgres__postgres analytics__postgres
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"SKIP dump postgres__postgres.sql.gz"* ]]
    [[ "$output" == *"SKIP dump analytics__postgres.sql.gz"* ]]
    [[ "$output" == *"databases restored: 1"* ]]
    [ "$(grep -c "restored " "${GREMION_ROOT}/runtime/restore-sh.log")" -eq 1 ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

# A maintenance database that DOES carry tables is data the restore cannot put
# back (it cannot drop the database it connects through): refused up front,
# before anything else is touched, never skipped.
@test "gremion-restore-into exits 3 for a maintenance-database dump that holds tables" {
    write_release_helper
    set_pg_running postgres analytics
    shim_restic_dumps control analytics__postgres:tables
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"maintenance database"* ]]
    [[ "$output" == *"analytics__postgres.sql.gz"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

# The postgres image creates a database named after POSTGRES_USER when
# POSTGRES_DB is unset (board, calendar, newsletter, messaging, ... servers), and
# gremion-backup stages every non-template database, so a real snapshot carries a
# header-only <service>__<user>.sql.gz for those servers. Like the empty
# maintenance database it is announced and skipped, never counted, and its server
# need not run. WATCH IT FAIL: it used to be BLOCKED and refused the whole
# snapshot of every stack with a board, calendar, newsletter or messaging server.
@test "gremion-restore-into skips an empty module-server database and announces it" {
    write_release_helper
    set_pg_running postgres analytics
    shim_restic_dumps control analytics__metrics billing__billing:empty
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"SKIP dump billing__billing.sql.gz"* ]]
    [[ "$output" == *"databases restored: 2"* ]]
    [ "$(grep -c . "${GREMION_ROOT}/runtime/helper.log")" -eq 1 ]
    run grep -c "svc=billing" "${GREMION_ROOT}/runtime/helper.log"
    [ "$status" -ne 0 ]
}

# Empty is decided on the content, not on the size: a dump with no table that
# still defines other objects is data the helper cannot prove (its post-condition
# is a table count), so it is refused up front, not skipped.
@test "gremion-restore-into exits 3 for a module dump with objects but no table and restores nothing" {
    write_release_helper
    set_pg_running postgres analytics
    shim_restic_dumps control analytics__metrics:objects
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: dump analytics__metrics.sql.gz holds no CREATE TABLE"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

# WATCH IT FAIL: a dump that cannot be decompressed read as "no tables", was
# skipped on the maintenance-database path and the run went green. A corrupt
# staged dump of ANY kind is refused before the first drop.
@test "gremion-restore-into exits 3 for a staged dump that is not gzip, whatever its name, and restores nothing" {
    write_release_helper
    set_pg_running postgres analytics
    local n
    for n in analytics__postgres:corrupt analytics__metrics:corrupt zz_kernel:corrupt; do
        shim_restic_dumps control "$n"
        run "$RESTORE_INTO" --stack stg --snapshot latest \
            --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
        [ "$status" -eq 3 ]
        [[ "$output" == *"BLOCKED:"* ]]
        [[ "$output" == *"not a valid gzip"* ]]
        [[ "$output" == *"${n%:corrupt}.sql.gz"* ]]
        [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
        [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    done
}

# The helper refuses a dump that names a role its server lacks, but only per
# database and only when called, after the dumps sorted before it were replaced.
# The pre-flight asks the helper to check every one first (--check changes
# nothing), so a snapshot that cannot be restored in full leaves the target alone.
@test "gremion-restore-into exits 3 when the helper's check refuses a later dump and restores nothing" {
    write_release_helper
    set_pg_running postgres analytics
    printf 'ledger\n' >"${GREMION_ROOT}/runtime/check-fail"
    shim_restic_dumps control analytics__metrics analytics__ledger
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"analytics__ledger.sql.gz"* ]]
    [[ "$output" == *"tenant_owner"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

@test "gremion-restore-into runs the helper's check for every helper dump before the first restore" {
    write_release_helper
    set_pg_running postgres analytics
    shim_restic_dumps control analytics__metrics analytics__ledger
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    grep -qx "check svc=analytics db=metrics dump=analytics__metrics.sql.gz" "${GREMION_ROOT}/runtime/helper-check.log"
    grep -qx "check svc=analytics db=ledger dump=analytics__ledger.sql.gz" "${GREMION_ROOT}/runtime/helper-check.log"
    [ "$(grep -c . "${GREMION_ROOT}/runtime/helper.log")" -eq 2 ]
}

# A real snapshot, in the shape of the compose topology: kernel dumps; the
# maintenance database of every server (empty); the empty database each module
# server gets from its POSTGRES_USER (board, messaging); the per-tenant module
# database and Synapse's, which do have tables.
@test "gremion-restore-into restores a real-shaped snapshot: kernel dumps and module databases restored, empty ones skipped" {
    write_release_helper
    set_pg_running postgres board-postgres messaging-postgres
    shim_restic_dumps control keycloak postgres__postgres \
        board-postgres__postgres board-postgres__board:empty board-postgres__t_0a1b__board \
        messaging-postgres__postgres messaging-postgres__messaging:empty messaging-postgres__synapse
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"databases restored: 4"* ]]
    [[ "$output" == *"SKIP dump board-postgres__board.sql.gz"* ]]
    [[ "$output" == *"SKIP dump messaging-postgres__messaging.sql.gz"* ]]
    [ "$(grep -c . "${GREMION_ROOT}/runtime/helper.log")" -eq 2 ]
    grep -qx "helper svc=board-postgres db=t_0a1b__board dump=board-postgres__t_0a1b__board.sql.gz confirm=yes" \
        "${GREMION_ROOT}/runtime/helper.log"
    grep -qx "helper svc=messaging-postgres db=synapse dump=messaging-postgres__synapse.sql.gz confirm=yes" \
        "${GREMION_ROOT}/runtime/helper.log"
}

# A full pilot snapshot, in the shape gremion-backup stages the kernel server
# (service `postgres`): the three kernel databases under their bare names (the
# release's scripts/backup.sh), the maintenance database, and every other
# database the server reports under <service>__<database>: gremion_platform and
# one t_<hex32>__kernel per customer. restore.sh has arms for the first three
# only, so the rest used to stop the whole restore with BLOCKED (exit 3).
# WATCH IT FAIL on the base: exit 3, "restore.sh cannot target 'gremion_platform'".
@test "gremion-restore-into routes the kernel server's tenant and platform databases to the helper" {
    write_release_helper
    set_pg_running postgres
    shim_restic_dumps control gremion keycloak postgres__postgres \
        postgres__gremion_platform postgres__t_0a1b__kernel
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"postgres__t_0a1b__kernel.sql.gz -> service postgres database t_0a1b__kernel"* ]]
    [[ "$output" == *"databases restored: 5"* ]]
    grep -qx "helper svc=postgres db=t_0a1b__kernel dump=postgres__t_0a1b__kernel.sql.gz confirm=yes" \
        "${GREMION_ROOT}/runtime/helper.log"
    grep -qx "helper svc=postgres db=gremion_platform dump=postgres__gremion_platform.sql.gz confirm=yes" \
        "${GREMION_ROOT}/runtime/helper.log"
    [ "$(grep -c . "${GREMION_ROOT}/runtime/helper.log")" -eq 2 ]
    grep -qx "check svc=postgres db=t_0a1b__kernel dump=postgres__t_0a1b__kernel.sql.gz" "${GREMION_ROOT}/runtime/helper-check.log"
    # the kernel databases stay restore.sh's, and restore.sh never sees a tenant
    [ "$(grep -c . "${GREMION_ROOT}/runtime/restore-sh.log")" -eq 3 ]
    run grep -c "restored t_0a1b\|restored gremion_platform" "${GREMION_ROOT}/runtime/restore-sh.log"
    [ "$status" -ne 0 ]
    # the kernel server is asked of the TARGET project, by label
    assert_recorded docker "label=com.docker.compose.project=stg-state"
}

# keycloak, gremion and control are restore.sh's in either naming form, and are
# never sent to the helper (which would bypass restore.sh's own post-condition).
@test "gremion-restore-into keeps keycloak, gremion and control on restore.sh in the prefixed form too" {
    write_release_helper
    set_pg_running postgres
    shim_restic_dumps postgres__control postgres__gremion postgres__keycloak
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [ "$(grep -c . "${GREMION_ROOT}/runtime/restore-sh.log")" -eq 3 ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper-check.log" ]
}

# A release whose restore.sh has no arm for one of the three names does not turn
# it into a helper dump: the name decides, so it stays BLOCKED.
@test "gremion-restore-into never hands a kernel database to the helper, even when restore.sh has no arm for it" {
    write_release_helper
    set_pg_running postgres
    sed -i 's/keycloak|gremion|control)/keycloak|control)/' "${GREMION_ROOT}/current/scripts/restore.sh"
    shim_restic_dumps control postgres__gremion
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: restore.sh cannot target 'gremion'"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
}

# The tenant dump goes through the same pre-flight as a module-server dump: the
# helper's check (a role the dump names that the server lacks) refuses the whole
# run before the kernel dumps sorted ahead of it are touched.
@test "gremion-restore-into blocks a tenant dump the helper's check refuses and restores nothing" {
    write_release_helper
    set_pg_running postgres
    printf 't_0a1b__kernel\n' >"${GREMION_ROOT}/runtime/check-fail"
    shim_restic_dumps control keycloak postgres__t_0a1b__kernel
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"postgres__t_0a1b__kernel.sql.gz"* ]]
    [[ "$output" == *"tenant_owner"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

@test "gremion-restore-into blocks a kernel-server tenant dump when the release tree has no helper" {
    set_pg_running postgres
    shim_restic_dumps control postgres__t_0a1b__kernel
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: the snapshot carries dumps of module or service Postgres servers (postgres)"* ]]
    [[ "$output" == *"no scripts/backup/restore-module-db.sh"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
}

@test "gremion-restore-into blocks a kernel-server tenant dump when the kernel server is not running" {
    write_release_helper
    set_pg_running analytics
    shim_restic_dumps control postgres__t_0a1b__kernel
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"compose service 'postgres' is not a running PostgreSQL server"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

# The helper's content rules apply to a kernel-server tenant dump as to any
# other: an empty database is skipped and announced, one with objects but no
# table is refused, and a template database is refused, all before the first drop.
@test "gremion-restore-into applies the content and identifier rules to a kernel-server tenant dump" {
    write_release_helper
    set_pg_running postgres
    shim_restic_dumps control postgres__t_0a1b__kernel:empty postgres__t_0c2d__kernel
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"SKIP dump postgres__t_0a1b__kernel.sql.gz"* ]]
    [[ "$output" == *"databases restored: 2"* ]]
    [ "$(grep -c . "${GREMION_ROOT}/runtime/helper.log")" -eq 1 ]

    rm -f "${GREMION_ROOT}/runtime/helper.log" "${GREMION_ROOT}/runtime/restore-sh.log"
    shim_restic_dumps control postgres__t_0a1b__kernel:objects
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"holds no CREATE TABLE statement but other objects or rows"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]

    shim_restic_dumps control postgres__template1
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"outside the identifier pattern"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
}

# A name without '__' is unprefixed: it is never a <service>__<database> dump, so
# it never reaches the helper. Without an arm in restore.sh it is BLOCKED even
# when the helper is there and the kernel server runs.
@test "gremion-restore-into keeps an unprefixed dump without an arm BLOCKED when a helper is present" {
    write_release_helper
    set_pg_running postgres
    shim_restic_dumps control gremion_platform
    run "$RESTORE_INTO" --stack stg --snapshot latest         --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: restore.sh cannot target 'gremion_platform'"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
}

# A bare name that contains '__' is NOT unprefixed: it is read as
# <service>__<database>, here service t_0a1b and database kernel. That service is
# not a running compose service, so the running-server pre-flight blocks it
# (not the restore.sh arm check) and nothing is restored.
@test "gremion-restore-into reads a bare name containing '__' as service and database and blocks it in the pre-flight" {
    write_release_helper
    set_pg_running postgres
    shim_restic_dumps control t_0a1b__kernel
    run "$RESTORE_INTO" --stack stg --snapshot latest         --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"t_0a1b"* ]]
    [[ "$output" != *"restore.sh cannot target"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
}

# An arm list that cannot be read is not "restore.sh has no arm for it": nothing
# of the kernel server goes to the helper then, tenant dumps included.
@test "gremion-restore-into blocks a kernel-server tenant dump when restore.sh's arm list is unreadable" {
    write_release_helper
    set_pg_running postgres
    sed -i '/keycloak|gremion|control)/d' "${GREMION_ROOT}/current/scripts/restore.sh"
    shim_restic_dumps postgres__t_0a1b__kernel
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"RESTORE-WARN: cannot read the case arms"* ]]
    [[ "$output" == *"BLOCKED: restore.sh cannot target 't_0a1b__kernel'"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper-check.log" ]
}

# gremion-backup writes one artefact per (service, database) pair, except when
# it cannot read the kernel script's service name: then the kernel's dumps stay
# under their bare names AND every enumerated database is staged again as
# <service>__<database> (its BACKUP-WARN calls that duplicated work). Restoring
# both would replace the database twice, silently, the later one winning, and
# they were taken at different moments: refused. The program restores from a
# temporary copy of the snapshot that it deletes on exit and takes no edited
# tree, so the message must not send the operator to edit the staged tree: it
# says the snapshot cannot be restored by this program and what to do instead.
@test "gremion-restore-into blocks a database staged under both its bare and its prefixed name" {
    write_release_helper
    set_pg_running postgres
    shim_restic_dumps control postgres__control keycloak
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: database control of service postgres is staged under two names (control.sql.gz and postgres__control.sql.gz)"* ]]
    [[ "$output" == *"this snapshot cannot be restored by gremion-restore-into"* ]]
    [[ "$output" == *"take a new backup"* ]]
    [[ "$output" != *"remove one"* ]]
    [[ "$output" != *"staged tree"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
    [ ! -f "${GREMION_ROOT}/runtime/helper.log" ]
}

@test "gremion-restore-into does not mistake a module database of the same name for a double staging" {
    write_release_helper
    set_pg_running postgres analytics
    shim_restic_dumps control analytics__control
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" == *"databases restored: 2"* ]]
}

# WATCH IT FAIL: every dump name is resolved and checked BEFORE the first one is
# restored, so a snapshot that cannot be fully restored leaves the target
# untouched rather than half-restored.
@test "gremion-restore-into restores nothing when a later dump is unaddressable" {
    shim restic '
target=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--target" ]; then target="$a"; fi
  prev="$a"
done
s="$target/opt/gremion/backups/current"
mkdir -p "$s/volumes" "$target/opt/gremion/etc/env"
: | gzip >"$s/control.sql.gz"
: | gzip >"$s/zz_unsupported.sql.gz"
printf "STACK=alpha\n" >"$target/opt/gremion/etc/env/state.env"
printf "x" >"$s/volumes/alpha_traefik_acme.tar"
exit 0'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED: restore.sh cannot target 'zz_unsupported'"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/restore-sh.log" ]
}

@test "gremion-restore-into neuters the target before it proves anything" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    # --release is handed on: gremion-neuter runs its own compose calls from the
    # release tree, and it has no way to know which one this restore used.
    grep -q -- "NEUTER-STUB --stack stg --root ${GREMION_ROOT} --release ${GREMION_ROOT}/current" \
        "${GREMION_ROOT}/runtime/neuter.log"
}

@test "gremion-restore-into asserts the file checksum, the row and the ACME volume" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    assert_recorded docker "exec cid-nc sha256sum /files/proof.txt"
    assert_recorded docker "volume inspect stg_traefik_acme"
    [[ "$output" == *"PROOF-FILE /files/proof.txt"* ]]
    [[ "$output" == *"PROOF-ROW control ratified"* ]]
    [[ "$output" == *"PROOF-ACME stg_traefik_acme carries 2 file(s)"* ]]
    [[ "$output" == *"RESTORE-PROOF: stack=stg snapshot=latest databases=2 volumes=2 buckets=0 files=1 rows=1 acme=present"* ]]
}

# The keyed grammar must carry a cast through untouched.
@test "gremion-restore-into accepts a keyed --proof-row whose SQL carries a cast" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" \
        --proof-row db=control "sql=SELECT v::text FROM proof_row WHERE k='seed'" want=ratified
    [ "$status" -eq 0 ]
    assert_recorded docker "SELECT v::text FROM proof_row"
    [[ "$output" == *"PROOF-ROW control ratified"* ]]
}

# WATCH IT FAIL: the colon form must REFUSE a cast rather than truncate it.
@test "gremion-restore-into refuses a colon-form --proof-row carrying a cast" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" \
        --proof-row "control:SELECT v::text FROM proof_row WHERE k='seed':ratified"
    [ "$status" -eq 2 ]
    [[ "$output" == *"contains '::'"* ]]
    [[ "$output" == *"--proof-row db=<db> sql=<sql> want=<v>"* ]]
}

# WATCH IT FAIL: a wrong checksum must fail the restore proof.
@test "gremion-restore-into exits 1 on a proof-file mismatch" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "/files/proof.txt:0000000000000000000000000000000000000000" \
        --proof-row "$PROOF_ROW"
    [ "$status" -eq 1 ]
    [[ "$output" == *"PROOF-FILE mismatch /files/proof.txt"* ]]
}

# WATCH IT FAIL: a wrong row value must fail the restore proof.
@test "gremion-restore-into exits 1 on a proof-row mismatch" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" \
        --proof-row "control:SELECT v FROM proof_row WHERE k='seed':rejected"
    [ "$status" -eq 1 ]
    [[ "$output" == *"PROOF-ROW mismatch control"* ]]
}

# WATCH IT FAIL: an empty ACME volume is not a restored ACME volume.
@test "gremion-restore-into exits 1 when the ACME volume restored empty" {
    shim docker '
args="$*"
case "$args" in
  "volume inspect stg_traefik_acme") exit 0 ;;
  *"ps -q nextcloud"*) echo cid-nc; exit 0 ;;
  *"ps -q postgres"*)  echo cid-pg; exit 0 ;;
  "exec cid-nc sha256sum /files/proof.txt")
      echo "d0be2dc421be4fcd0172e5afceea3970e2f3d940  /files/proof.txt"; exit 0 ;;
  *"FROM proof_row"*) echo ratified; exit 0 ;;
  *"find /v -type f | wc -l"*) echo 0; exit 0 ;;
  *) exit 0 ;;
esac'
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 1 ]
    [[ "$output" == *"ACME volume stg_traefik_acme restored empty"* ]]
}

@test "gremion-restore-into prints RTO-SECONDS and writes runtime/last-restore.json" {
    run "$RESTORE_INTO" --stack stg --snapshot latest --rto \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    [[ "$output" =~ RTO-SECONDS=[0-9]+ ]]
    run cat "${GREMION_ROOT}/runtime/last-restore.json"
    [[ "$output" == *'"ok":true'* ]]
    [[ "$output" == *'"stack":"stg"'* ]]
    [[ "$output" == *'"srcStack":"alpha"'* ]]
    [[ "$output" == *'"databases":2,"volumes":2,"volumesSkipped":1,"buckets":0'* ]]
    [[ "$output" == *'"acme":true'* ]]
}

@test "gremion-restore-into records a failed run in runtime/last-restore.json" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "/files/proof.txt:0000000000000000000000000000000000000000" \
        --proof-row "$PROOF_ROW"
    [ "$status" -eq 1 ]
    run cat "${GREMION_ROOT}/runtime/last-restore.json"
    [[ "$output" == *'"ok":false'* ]]
    [[ "$output" == *'"exit":1'* ]]
}

# WATCH IT FAIL: the colon form cannot tell a MISSING expected value from a cast.
# `control:SELECT v::text` splits into sql='SELECT v:' and want='text' — a proof
# against an expectation nobody wrote, which the `rest != want` check cannot see.
# Refusing every '::' spec is the only split-safe rule.
@test "gremion-restore-into refuses a colon-form --proof-row whose cast hides a missing expected value" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "control:SELECT v::text"
    [ "$status" -eq 2 ]
    [[ "$output" == *"contains '::'"* ]]
}

# ── the restic environment (fix round 3) ──────────────────────────────────
# `restic restore` reads its repository and password FROM THE ENVIRONMENT. The
# host convention is that both live in the instance's own state.env
# (infra/host/templates/env/state.env.tmpl ships RESTIC_REPOSITORY), which is
# what gremion-backup requires and exports and what gremion-rollback dies on;
# sudo's env_reset means an operator who exported them in their own shell loses
# them. load_env is deliberately not used (design note 2), so both keys are read
# per key with this file's own env_value helper.

@test "gremion-restore-into takes the restic repository and password out of state.env" {
    # A WRONG ambient value must not win over the instance's own state.env: the
    # instance names the repository that holds its snapshots.
    run env RESTIC_REPOSITORY=/ambient/wrong-repo RESTIC_PASSWORD=ambient-wrong \
        "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 0 ]
    run cat "${GREMION_ROOT}/runtime/restic-env.log"
    [ "$output" = "repo=/opt/gremion/backups/repo pass=fixturepw" ]
}

# WATCH IT FAIL: without this guard the run dies INSIDE restic with "Please
# specify repository location" (exit 1) and an ok:false last-restore.json, not
# the exit-2 precondition failure the family contract calls for.
@test "gremion-restore-into exits 2 when RESTIC_REPOSITORY is absent from state.env" {
    sed -i '/^RESTIC_REPOSITORY=/d' "${GREMION_ROOT}/etc/env/state.env"
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 2 ]
    [[ "$output" == *"RESTIC_REPOSITORY absent from ${GREMION_ROOT}/etc/env/state.env"* ]]
    # the precondition is checked BEFORE restic is asked to do anything
    refute_recorded restic "restore"
    [ ! -f "${GREMION_ROOT}/runtime/restic-env.log" ]
}

@test "gremion-restore-into exits 2 when RESTIC_PASSWORD is absent from state.env" {
    sed -i '/^RESTIC_PASSWORD=/d' "${GREMION_ROOT}/etc/env/state.env"
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 2 ]
    [[ "$output" == *"RESTIC_PASSWORD absent from ${GREMION_ROOT}/etc/env/state.env"* ]]
    refute_recorded restic "restore"
}

@test "gremion-restore-into documents the restic keys it consumes" {
    run "$RESTORE_INTO"
    [ "$status" -eq 2 ]
    [[ "$output" == *"RESTIC_REPOSITORY"* ]]
    [[ "$output" == *"RESTIC_PASSWORD"* ]]
}

# The release tree is where every compose call is made from, here and in the
# neuter this program hands off to; a missing one is a precondition failure
# before the snapshot is pulled, not a compose error afterwards.
@test "gremion-restore-into exits 2 when the release tree is absent" {
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --release "${GREMION_ROOT}/no-such-release" \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 2 ]
    [[ "$output" == *"release tree absent: ${GREMION_ROOT}/no-such-release"* ]]
    refute_recorded restic "restore"
}

# infra/host/templates/env/state.env.tmpl ships
# RESTIC_PASSWORD=CHANGE_ME_GEN_alnum32_restic_repo, and load_env — which is
# deliberately NOT used here (design note 2) — is what refuses a value still
# holding a CHANGE_ME_ sentinel. The per-key read has to carry that rule itself,
# or a freshly rendered instance exports the sentinel and the run dies inside
# restic with a wrong-password error instead of failing its precondition.
@test "gremion-restore-into refuses a restic key that still holds a CHANGE_ME_ sentinel" {
    sed -i 's/^RESTIC_PASSWORD=.*/RESTIC_PASSWORD=CHANGE_ME_GEN_alnum32_restic_repo/' \
        "${GREMION_ROOT}/etc/env/state.env"
    run "$RESTORE_INTO" --stack stg --snapshot latest \
        --proof-file "$PROOF_FILE" --proof-row "$PROOF_ROW"
    [ "$status" -eq 2 ]
    [[ "$output" == *"still holds a CHANGE_ME_ sentinel"* ]]
    refute_recorded restic "restore"
}
