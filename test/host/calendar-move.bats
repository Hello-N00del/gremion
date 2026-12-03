#!/usr/bin/env bats
# Tests for infra/host/bin/gremion-calendar-move, the host launcher of the calendar move script
# (modules/calendar/scripts/move-to-lifecycle-db.mjs). The host carries no Node, so the launcher runs the script as
# `docker run --rm` of the digest-pinned node image, with the host's docker CLI and the docker socket mounted for
# that one run (the script reaches the database by `docker exec`). Unit only: docker is a recording shim, and the
# "release" is a throwaway copy laid out the way <root>/current is on a host.
# Run: bats test/host/calendar-move.bats

load 'test_helper/host'

NODE_DIGEST_IMAGE='docker.io/library/node@sha256:3333333333333333333333333333333333333333333333333333333333333333'

setup() {
    setup_host_root
    REL="${GREMION_ROOT}/current"
    mkdir -p "${REL}/infra/host/bin" "${REL}/infra/host/lib" "${REL}/modules/calendar/scripts"
    cp "${HOST_SRC}/bin/gremion-calendar-move" "${REL}/infra/host/bin/" 2>/dev/null || true
    cp "${HOST_SRC}/lib/common.sh" "${REL}/infra/host/lib/"
    : > "${REL}/modules/calendar/scripts/move-to-lifecycle-db.mjs"
    LAUNCHER="${REL}/infra/host/bin/gremion-calendar-move"
    write_mail_env "$NODE_DIGEST_IMAGE"
    SOCK="${GREMION_ROOT}/docker.sock"
    make_socket "$SOCK"
    export GREMION_DOCKER_SOCKET="$SOCK"
    shim docker 'case "$*" in *" --version"*) exit "${PREFLIGHT_RC:-0}" ;; esac
exit "${MOVE_RC:-0}"'
}

teardown() {
    teardown_host_root
}

# a real unix socket (the launcher requires one); the file outlives the process that bound it
make_socket() {
    perl -MIO::Socket::UNIX -e 'IO::Socket::UNIX->new(Local => $ARGV[0], Listen => 1) or die "socket: $!"' "$1"
}

# write_mail_env <node image line value, or __absent__>
write_mail_env() {
    local f="${GREMION_ROOT}/etc/env/mail.env"
    {
        printf 'GREMION_ROOT=%s\n' "$GREMION_ROOT"
        printf 'STACK=guardstack\n'
        printf 'PLATFORM_DOMAIN=example.org\n'
        printf 'STALWART_ADMIN_PASSWORD=unit-admin-secret-value\n'
        if [[ "$1" != "__absent__" ]]; then
            printf 'VENDOR_MAIL_NODE_IMAGE=%s\n' "$1"
        fi
    } > "$f"
}

run_args() {   # the recorded docker run line (the one that is not the preflight)
    grep '^docker run ' "$SHIM_LOG" | grep -v -- ' --version' | head -n1
}

@test "a dry run runs the script in the pinned node image, with the docker CLI and socket, and no --apply" {
    run "$LAUNCHER"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    line="$(run_args)"
    [[ "$line" == *" ${NODE_DIGEST_IMAGE} node /release/modules/calendar/scripts/move-to-lifecycle-db.mjs "* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--container guardstack-state-calendar-postgres-1"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--admin-user calendar"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--db-prefix calendar_"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"-v ${SOCK}:/var/run/docker.sock"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *":/usr/local/bin/docker:ro"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"-v ${REL}/modules/calendar/scripts:/release/modules/calendar/scripts:ro"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--network none"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--group-add $(stat -c %g "$SOCK")"* ]] || { echo "$line"; return 1; }
    [[ "$line" != *"--apply"* ]] || { echo "$line"; return 1; }
    [[ "$line" != *"--backup-dir"* ]] || { echo "$line"; return 1; }
}

@test "the node container is labelled, named per stack, capability-less and removed on exit" {
    run "$LAUNCHER"
    [ "$status" -eq 0 ]
    line="$(run_args)"
    [[ "$line" == *"--rm --name guardstack-calendar-move-"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--label gremion.stack=guardstack"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--cap-drop ALL"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--security-opt no-new-privileges"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--read-only"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--user $(id -u):$(id -g)"* ]] || { echo "$line"; return 1; }
}

@test "the docker socket is mounted read-write and only into the move container, never into the preflight" {
    run "$LAUNCHER"
    [ "$status" -eq 0 ]
    pre="$(grep -- ' --version' "$SHIM_LOG" | head -n1)"
    [[ "$pre" == *"${NODE_DIGEST_IMAGE}"* ]] || { echo "no preflight recorded: $pre"; return 1; }
    [[ "$pre" != *"docker.sock"* ]] || { echo "$pre"; return 1; }
    [[ "$pre" != *"--apply"* ]] || { echo "$pre"; return 1; }
    line="$(run_args)"
    [[ "$line" != *"docker.sock:ro"* ]] || { echo "socket read-only: $line"; return 1; }
}

@test "--apply needs --backup-dir and says so before any docker call" {
    run "$LAUNCHER" --apply
    [ "$status" -eq 2 ]
    [[ "$output" == *"--backup-dir"* ]]
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "--apply with --backup-dir creates the directory 0700, mounts it read-write and passes the in-container path" {
    d="${GREMION_ROOT}/backups/calendar-move-1"
    run "$LAUNCHER" --apply --backup-dir "$d"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ -d "$d" ]
    [ "$(stat -c %a "$d")" = "700" ]
    line="$(run_args)"
    [[ "$line" == *"-v $(realpath "$d"):/backup "* ]] || { echo "$line"; return 1; }
    [[ "$line" == *" --backup-dir /backup"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *" --apply"* ]] || { echo "$line"; return 1; }
    [[ "$output" == *"$(realpath "$d")"* ]] || { echo "the host path of the backups is not reported: $output"; return 1; }
}

@test "a dry run mounts no backup directory even when one is named" {
    d="${GREMION_ROOT}/backups/dry"
    run "$LAUNCHER" --backup-dir "$d"
    [ "$status" -eq 0 ]
    line="$(run_args)"
    [[ "$line" != *":/backup"* ]] || { echo "$line"; return 1; }
    [ ! -e "$d" ]
}

@test "--container, --admin-user and --db-prefix are passed through" {
    run "$LAUNCHER" --container other-pg-1 --admin-user cal_admin --db-prefix cal_x_
    [ "$status" -eq 0 ]
    line="$(run_args)"
    [[ "$line" == *"--container other-pg-1"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--admin-user cal_admin"* ]] || { echo "$line"; return 1; }
    [[ "$line" == *"--db-prefix cal_x_"* ]] || { echo "$line"; return 1; }
}

@test "the exit code of the script is the exit code of the launcher" {
    MOVE_RC=1 run "$LAUNCHER"
    [ "$status" -eq 1 ]
    MOVE_RC=2 run "$LAUNCHER"
    [ "$status" -eq 2 ]
}

@test "an image that is not pinned by digest is refused before any docker call" {
    write_mail_env 'docker.io/library/node:26-alpine'
    run "$LAUNCHER"
    [ "$status" -eq 2 ]
    [[ "$output" == *"digest"* ]]
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "a mail.env without the node image is refused, and an exported value is not a default" {
    write_mail_env __absent__
    VENDOR_MAIL_NODE_IMAGE="$NODE_DIGEST_IMAGE" run "$LAUNCHER"
    [ "$status" -eq 2 ]
    [[ "$output" == *"VENDOR_MAIL_NODE_IMAGE"* ]]
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "a docker CLI that cannot run inside the image is a named refusal, not a half-run move" {
    PREFLIGHT_RC=127 run "$LAUNCHER" --apply --backup-dir "${GREMION_ROOT}/backups/pf"
    [ "$status" -eq 2 ]
    [[ "$output" == *"docker CLI"* ]]
    [[ "$output" == *"statically linked"* ]]
    [ -z "$(run_args)" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "a missing docker socket is refused by name" {
    rm -f "$SOCK"
    run "$LAUNCHER"
    [ "$status" -eq 2 ]
    [[ "$output" == *"docker socket"* ]]
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "a path that is not a socket is refused" {
    rm -f "$SOCK"
    : > "$SOCK"
    run "$LAUNCHER"
    [ "$status" -eq 2 ]
    [[ "$output" == *"docker socket"* ]]
}

@test "a release without the script is a named precondition failure" {
    rm -f "${REL}/modules/calendar/scripts/move-to-lifecycle-db.mjs"
    run "$LAUNCHER"
    [ "$status" -eq 2 ]
    [[ "$output" == *"move-to-lifecycle-db.mjs"* ]]
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "an installed copy (in <root>/bin) takes the script from the live release" {
    cp "$LAUNCHER" "${GREMION_ROOT}/bin/gremion-calendar-move"
    mkdir -p "${GREMION_ROOT}/lib"
    cp "${HOST_SRC}/lib/common.sh" "${GREMION_ROOT}/lib/common.sh"
    # the program finds lib/ beside its own bin/ directory: <root>/bin/../lib
    run "${GREMION_ROOT}/bin/gremion-calendar-move"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    line="$(run_args)"
    [[ "$line" == *"-v ${REL}/modules/calendar/scripts:/release/modules/calendar/scripts:ro"* ]] || { echo "$line"; return 1; }
}

@test "unknown arguments, a bad container name and a bad admin user are usage errors" {
    run "$LAUNCHER" --nope
    [ "$status" -eq 2 ]
    run "$LAUNCHER" --container 'a b'
    [ "$status" -eq 2 ]
    run "$LAUNCHER" --admin-user 'x;y'
    [ "$status" -eq 2 ]
    run "$LAUNCHER" --db-prefix 'Bad'
    [ "$status" -eq 2 ]
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "nothing of mail.env except STACK and the image reaches the container" {
    run "$LAUNCHER"
    [ "$status" -eq 0 ]
    [ "$(grep -cF 'unit-admin-secret-value' "$SHIM_LOG" || true)" = 0 ] || { echo "a secret reached an argv"; return 1; }
    [[ "$output" != *"unit-admin-secret-value"* ]]
}
