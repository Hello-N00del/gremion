#!/usr/bin/env bats
# docker/nextcloud: Nextcloud's background jobs. The service nextcloud-cron runs the image's /cron.sh
# (cron.php every 5 minutes); cron-health.sh is its healthcheck and reads the time of the last
# completed run that Nextcloud records (core lastcron); the before-starting hook background-cron.sh
# sets Nextcloud's background job mode to cron.
#
# Both scripts are run against stand-ins for php, runuser, date and getconf, so no Nextcloud and no
# Docker are needed. That the jobs really run is a property of a running host.

REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)"
HEALTH="$REPO_ROOT/docker/nextcloud/cron-health.sh"
HOOK="$REPO_ROOT/docker/nextcloud/hooks/before-starting/background-cron.sh"
DOCKERFILE="$REPO_ROOT/docker/nextcloud/Dockerfile"

NOW=2000000000

setup() {
    STUB_DIR="$(mktemp -d)"
    export PHP_LOG="$STUB_DIR/php.log"
    : >"$PHP_LOG"
    cat >"$STUB_DIR/php" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$PHP_LOG"
case "${2:-}" in
    status) echo "  - installed: ${NC_INSTALLED:-true}" ;;
    # As occ: the default when there is no value, an error text on a failure.
    config:app:get)
        [ "${NC_GET_RC:-0}" -eq 0 ] || { printf '\n  the database does not answer\n'; exit "$NC_GET_RC"; }
        [ "$3" = --default-value=0 ] || exit 1
        printf '%s\n' "${NC_LASTCRON:-0}" ;;
    background:cron) exit "${NC_MODE_RC:-0}" ;;
esac
exit 0
STUB
    # runuser -u <user> -- <command...>: record the user, run the command.
    cat >"$STUB_DIR/runuser" <<'STUB'
#!/bin/sh
printf 'as %s\n' "$2" >>"$PHP_LOG"
shift 3
exec "$@"
STUB
    printf '#!/bin/sh\necho %s\n' "$NOW" >"$STUB_DIR/date"
    printf '#!/bin/sh\necho 100\n' >"$STUB_DIR/getconf"
    chmod +x "$STUB_DIR/php" "$STUB_DIR/runuser" "$STUB_DIR/date" "$STUB_DIR/getconf"
    export PROC="$STUB_DIR/proc"
    mkdir -p "$PROC/1"
}

teardown() {
    rm -rf "$STUB_DIR"
}

# container_age <seconds>: the machine is up 100000 s, process 1 started <seconds> ago (field 22 of
# /proc/1/stat is its start in clock ticks after boot, 100 a second here).
container_age() {
    printf '100000.42 1.00\n' >"$PROC/uptime"
    printf '1 (busy box) S 0 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 %s 0 0\n' "$(( (100000 - $1) * 100 ))" >"$PROC/1/stat"
}

run_health() {
    PATH="$STUB_DIR:$PATH" run sh "$HEALTH"
}

@test "cron health: a run within the last 2 hours is healthy, read as the web server's user" {
    container_age 86400
    NC_LASTCRON=$(( NOW - 7200 )) run_health
    [ "$status" -eq 0 ]
    grep -qxF 'as www-data' "$PHP_LOG"
    grep -qxF '/var/www/html/occ config:app:get --default-value=0 core lastcron' "$PHP_LOG"
}

@test "cron health: a last run older than 2 hours is unhealthy and says how old" {
    container_age 86400
    NC_LASTCRON=$(( NOW - 7201 )) run_health
    [ "$status" -eq 1 ]
    [[ "$output" == *"7201 s ago"* ]]
}

@test "cron health: no recorded run is unhealthy" {
    container_age 86400
    run_health
    [ "$status" -eq 1 ]
    [[ "$output" == *"no completed background run"* ]]
}

@test "cron health: an occ that cannot answer is unhealthy from the first minute and says why" {
    for age in 60 86400; do
        container_age "$age"
        NC_GET_RC=1 NC_LASTCRON="$NOW" run_health
        [ "$status" -eq 1 ]
        [[ "$output" == *"Nextcloud does not answer:"*"the database does not answer"* ]]
        [[ "$output" != *"no completed"* ]]
    done
}

@test "cron health: for 30 minutes after the container started it is healthy without a run" {
    container_age 1799
    run_health
    [ "$status" -eq 0 ]
    container_age 1800
    run_health
    [ "$status" -eq 1 ]
}

@test "cron health: a start time that cannot be read gives no grace" {
    rm -f "$PROC/uptime" "$PROC/1/stat"
    run_health
    [ "$status" -eq 1 ]
}

@test "hook sets the background job mode to cron through occ" {
    PATH="$STUB_DIR:$PATH" run sh "$HOOK"
    [ "$status" -eq 0 ]
    grep -qxF '/var/www/html/occ background:cron' "$PHP_LOG"
    [[ "$output" == *"background-cron: ensured"* ]]
}

@test "hook does nothing before Nextcloud is installed, and a failing occ never blocks the start" {
    NC_INSTALLED=false PATH="$STUB_DIR:$PATH" run sh "$HOOK"
    [ "$status" -eq 0 ]
    run grep -c 'background:cron' "$PHP_LOG"
    [ "$output" = 0 ]
    NC_MODE_RC=1 PATH="$STUB_DIR:$PATH" run sh "$HOOK"
    [ "$status" -eq 0 ]
    [[ "$output" == *"background-cron: WARNING"* ]]
}

@test "image: the healthcheck program is installed under its name and is executable" {
    grep -qxF 'COPY cron-health.sh /usr/local/bin/gremion-cron-health' "$DOCKERFILE"
    grep -qE '^RUN chmod 0755 .*/usr/local/bin/gremion-cron-health' "$DOCKERFILE"
}
