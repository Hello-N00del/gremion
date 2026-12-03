#!/usr/bin/env bats
# Tests for infra/host/bin/gremion-calendar-move, the host launcher of the calendar move script
# (modules/calendar/scripts/move-to-lifecycle-db.mjs). The host carries no Node, so the launcher runs the script as
# `docker run --rm` of the digest-pinned node image, with a docker CLI and the docker socket mounted for that one
# run (the script reaches the database by `docker exec`). The CLI is the one of a digest-pinned docker CLI image,
# copied out with `docker create` + `docker cp` into a private temp directory: the build of the host's own docker
# package is not assumed to run in the image. Unit only: docker is a recording shim, and the "release" is a
# throwaway copy laid out the way <root>/current is on a host.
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
    # create, cp and rm are the extraction of the docker CLI from its pinned image (`cp` writes the destination
    # file the way the real one does); `run ... --version` is the preflight; any other `run` is the move itself
    shim docker 'case "$1" in
    create) if [[ "${CREATE_RC:-0}" -ne 0 ]]; then echo "pull access denied" >&2; exit "$CREATE_RC"; fi
            echo 0123456789abcdef; exit 0 ;;
    cp) if [[ "${CP_RC:-0}" -ne 0 ]]; then exit "$CP_RC"; fi
        printf "#!/bin/sh\n" > "${@: -1}"; chmod 755 "${@: -1}"; exit 0 ;;
    rm) exit 0 ;;
esac
case "$*" in *" --version"*) exit "${PREFLIGHT_RC:-0}" ;; esac
exit "${MOVE_RC:-0}"'
    CLI_IMAGE="$(sed -n "s/^CLI_IMAGE='\(.*\)'\$/\1/p" "${HOST_SRC}/bin/gremion-calendar-move")"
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

cli_copy() {   # the host path the docker CLI was copied to: the last word of the recorded `docker cp` line
    grep '^docker cp ' "$SHIM_LOG" | head -n1 | awk '{print $NF}'
}

first_line_of() {   # the number of the first recorded line that starts with the given text
    grep -n -m1 -F -- "$1" "$SHIM_LOG" | cut -d: -f1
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
    [[ "$output" == *"does not run inside ${NODE_DIGEST_IMAGE}"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"${CLI_IMAGE}"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"statically linked"* ]] || { echo "$output"; return 1; }
    [ -z "$(run_args)" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "the docker CLI image is pinned by digest in the launcher" {
    [[ "$CLI_IMAGE" =~ ^[a-z0-9][a-z0-9._/:-]*@sha256:[0-9a-f]{64}$ ]] || { echo "CLI_IMAGE='${CLI_IMAGE}'"; return 1; }
}

@test "the docker CLI is taken from its pinned image by create and cp, never from the host's own binary" {
    run "$LAUNCHER"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    create="$(grep '^docker create ' "$SHIM_LOG" | head -n1)"
    [[ "$create" == *"--name guardstack-calendar-move-cli-"* ]] || { echo "$create"; return 1; }
    [[ "$create" == *" ${CLI_IMAGE}" ]] || { echo "$create"; return 1; }
    cp_line="$(grep '^docker cp ' "$SHIM_LOG" | head -n1)"
    [[ "$cp_line" == *"guardstack-calendar-move-cli-"*":/usr/local/bin/docker "* ]] || { echo "$cp_line"; return 1; }
    dest="$(cli_copy)"
    [[ "$dest" != "${SHIM_DIR}/docker" ]] || { echo "the copy is the host binary: $dest"; return 1; }
    line="$(run_args)"
    [[ "$line" == *"-v ${dest}:/usr/local/bin/docker:ro"* ]] || { echo "$line"; return 1; }
    pre="$(grep -- ' --version' "$SHIM_LOG" | head -n1)"
    [[ "$pre" == *"-v ${dest}:/usr/local/bin/docker:ro"* ]] || { echo "$pre"; return 1; }
}

@test "the copied CLI and the helper container are gone when the run ends; create, cp, preflight, move, rm in that order" {
    run "$LAUNCHER"
    [ "$status" -eq 0 ]
    dest="$(cli_copy)"
    [ -n "$dest" ]
    [ ! -e "$dest" ] || { echo "left behind: $dest"; return 1; }
    [ ! -e "$(dirname "$dest")" ] || { echo "temp directory left behind: $(dirname "$dest")"; return 1; }
    rm_line="$(grep '^docker rm ' "$SHIM_LOG" | head -n1)"
    [[ "$rm_line" == *"guardstack-calendar-move-cli-"* ]] || { echo "$rm_line"; return 1; }
    n_create="$(first_line_of 'docker create ')"
    n_cp="$(first_line_of 'docker cp ')"
    n_pre="$(grep -n -m1 -- ' --version' "$SHIM_LOG" | cut -d: -f1)"
    n_move="$(awk '/^docker run / && !/ --version/ { print NR; exit }' "$SHIM_LOG")"
    n_rm="$(first_line_of 'docker rm ')"
    [[ "$n_create" -lt "$n_cp" && "$n_cp" -lt "$n_pre" && "$n_pre" -lt "$n_move" && "$n_move" -lt "$n_rm" ]] \
        || { cat "$SHIM_LOG"; return 1; }
}

@test "the copy and the helper container are cleaned up when the run is refused after the copy" {
    PREFLIGHT_RC=127 run "$LAUNCHER"
    [ "$status" -eq 2 ]
    dest="$(cli_copy)"
    [ -n "$dest" ]
    [ ! -e "$(dirname "$dest")" ] || { echo "temp directory left behind"; return 1; }
    [[ "$(grep -c '^docker rm ' "$SHIM_LOG")" -ge 1 ]] || { cat "$SHIM_LOG"; return 1; }
}

@test "a docker CLI image that cannot be created is a named refusal before the move starts" {
    CREATE_RC=1 run "$LAUNCHER" --apply --backup-dir "${GREMION_ROOT}/backups/nocreate"
    [ "$status" -eq 2 ]
    [[ "$output" == *"docker CLI"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"${CLI_IMAGE}"* ]] || { echo "$output"; return 1; }
    [ -z "$(run_args)" ] || { cat "$SHIM_LOG"; return 1; }
    [ ! -d "${GREMION_ROOT}/backups/nocreate" ] || { echo "a backup directory was created"; return 1; }
}

@test "a failed copy of the CLI is a named refusal, the helper container is removed and nothing runs" {
    CP_RC=1 run "$LAUNCHER"
    [ "$status" -eq 2 ]
    [[ "$output" == *"docker CLI"* ]] || { echo "$output"; return 1; }
    [[ "$(grep -c '^docker rm ' "$SHIM_LOG")" -ge 1 ]] || { cat "$SHIM_LOG"; return 1; }
    [ "$(grep -c '^docker run ' "$SHIM_LOG" || true)" = 0 ] || { cat "$SHIM_LOG"; return 1; }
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

# --- before the deploy: <root>/current is still the PREVIOUS release, which carries no move script -------------
# The one-time move runs between "stop calendar-service" and "start the new release", so the installed program
# takes the script from the release clone it is told about (--release), not from <root>/current.

older_current_and_new_release() {
    rm -f "${REL}/modules/calendar/scripts/move-to-lifecycle-db.mjs"
    NEWREL="${GREMION_ROOT}/releases/dist-vnew"
    mkdir -p "${NEWREL}/modules/calendar/scripts"
    : > "${NEWREL}/modules/calendar/scripts/move-to-lifecycle-db.mjs"
    cp "$LAUNCHER" "${GREMION_ROOT}/bin/gremion-calendar-move"
    mkdir -p "${GREMION_ROOT}/lib"
    cp "${HOST_SRC}/lib/common.sh" "${GREMION_ROOT}/lib/common.sh"
    INSTALLED="${GREMION_ROOT}/bin/gremion-calendar-move"
}

@test "an installed copy while <root>/current is an older release without the script is refused by name and points at --release" {
    older_current_and_new_release
    run "$INSTALLED"
    [ "$status" -eq 2 ]
    [[ "$output" == *"--release"* ]] || { echo "$output"; return 1; }
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "an installed copy with --release runs the script of that release while <root>/current is an older one" {
    older_current_and_new_release
    run "$INSTALLED" --release "$NEWREL"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    line="$(run_args)"
    [[ "$line" == *"-v ${NEWREL}/modules/calendar/scripts:/release/modules/calendar/scripts:ro"* ]] || { echo "$line"; return 1; }
    [[ "$line" != *" --release"* ]] || { echo "the flag of the launcher reached the script: $line"; return 1; }
}

@test "--release wins over the live release, even when the live release carries a script" {
    older_current_and_new_release
    : > "${REL}/modules/calendar/scripts/move-to-lifecycle-db.mjs"
    run "$INSTALLED" --release "$NEWREL"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    line="$(run_args)"
    [[ "$line" == *"-v ${NEWREL}/modules/calendar/scripts:/release/"* ]] || { echo "$line"; return 1; }
    [[ "$line" != *"-v ${REL}/modules/calendar/scripts"* ]] || { echo "the live release was used: $line"; return 1; }
}

@test "--release naming a directory without the script, or no directory, is a named refusal before any docker call" {
    older_current_and_new_release
    run "$INSTALLED" --release "${GREMION_ROOT}/releases"
    [ "$status" -eq 2 ]
    [[ "$output" == *"move-to-lifecycle-db.mjs"* ]] || { echo "$output"; return 1; }
    run "$INSTALLED" --release "${GREMION_ROOT}/releases/does-not-exist"
    [ "$status" -eq 2 ]
    [[ "$output" == *"does-not-exist"* ]] || { echo "$output"; return 1; }
    run "$INSTALLED" --release
    [ "$status" -eq 2 ]
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

# --- the backup directory ------------------------------------------------------------------------------------

@test "an existing backup directory keeps its mode: only a directory the launcher creates is made 0700" {
    d="${GREMION_ROOT}/backups/existing"
    mkdir -p "$d"
    chmod 755 "$d"
    run "$LAUNCHER" --apply --backup-dir "$d"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(stat -c %a "$d")" = "755" ] || { echo "mode is now $(stat -c %a "$d")"; return 1; }
}

@test "an existing backup directory owned by another user is refused by name before the move runs" {
    # the move container runs as the caller's uid without capabilities: it could not write into it. A shim of
    # stat reports another owner for this one directory (an unprivileged test cannot chown), whoever runs the suite.
    d="${GREMION_ROOT}/backups/foreign"
    mkdir -p "$d"
    chmod 777 "$d"
    export FOREIGN_DIR="$d" FOREIGN_UID="$(( $(id -u) + 1 ))"
    shim stat 'if [[ "$1" == "-c" && "$2" == "%u" && "$3" == "$FOREIGN_DIR" ]]; then echo "$FOREIGN_UID"; exit 0; fi
exec /usr/bin/stat "$@"'
    run "$LAUNCHER" --apply --backup-dir "$d"
    [ "$status" -eq 2 ]
    [[ "$output" == *"owned by"* ]] || { echo "$output"; return 1; }
    [ -z "$(run_args)" ] || { cat "$SHIM_LOG"; return 1; }
    [ "$(/usr/bin/stat -c %a "$d")" = "777" ]
}

# --- the admin login ------------------------------------------------------------------------------------------

@test "the usage text and the operator document say that a changed CALENDAR_PG_USER needs --admin-user" {
    run "$LAUNCHER" --help
    [ "$status" -eq 0 ]
    [[ "$output" == *"CALENDAR_PG_USER"* ]] || { echo "$output"; return 1; }
    sed -n '/^## Calendar: move to the lifecycle database/,/^## Named residuals/p' "${KERNEL_ROOT}/docs/ops/pilot-services.md" | tr -d '\r' > "${GREMION_ROOT}/section.txt"
    grep -q 'CALENDAR_PG_USER' "${GREMION_ROOT}/section.txt"
    grep -q -- '--admin-user' "${GREMION_ROOT}/section.txt"
}

@test "the operator document runs the move with --release before the deploy, never the bare installed program" {
    sed -n '/^## Calendar: move to the lifecycle database/,/^## Named residuals/p' "${KERNEL_ROOT}/docs/ops/pilot-services.md" | tr -d '\r' > "${GREMION_ROOT}/section.txt"
    grep -q 'gremion-calendar-move --release "\$REL"$' "${GREMION_ROOT}/section.txt"
    grep -q 'gremion-calendar-move --release "\$REL" --apply --backup-dir' "${GREMION_ROOT}/section.txt"
    grep -c '^ *gremion-calendar-move' "${GREMION_ROOT}/section.txt" > "${GREMION_ROOT}/count.txt"
    grep -q '^2$' "${GREMION_ROOT}/count.txt"
}
