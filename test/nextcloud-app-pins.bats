#!/usr/bin/env bats
# docker/nextcloud: the four Nextcloud apps (user_oidc, groupfolders, polls, richdocuments) are pinned by
# version AND sha256 in docker/nextcloud/apps.lock and baked into the image at build time
# (bake-apps.sh), instead of being downloaded unpinned by `occ app:install` at the first start.
#
#   bake-apps.sh         build step: fetch, verify the checksum, check the archive layout and the version
#                        the archive itself declares, extract into <dest>/<id>
#   enable-pinned-app.sh install hooks: enable an app that is already on disk; NEVER fall back to the
#                        app store (that is an unpinned download); say so when the version is not the pin
#
# curl and php are stubs: the tests assert which files landed and which occ calls were made, not an exit
# code. No Nextcloud, no Docker and no network are needed.

REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)"
NC_DIR="$REPO_ROOT/docker/nextcloud"
BAKE="$NC_DIR/bake-apps.sh"
ENABLE="$NC_DIR/enable-pinned-app.sh"
LOCK="$NC_DIR/apps.lock"
DOCKERFILE="$NC_DIR/Dockerfile"

setup() {
    WORK="$(mktemp -d)"
    STUB_DIR="$WORK/stub"
    FIXTURES="$WORK/fixtures"
    DEST="$WORK/dest"
    mkdir -p "$STUB_DIR" "$FIXTURES" "$DEST"
    export PHP_LOG="$WORK/php.log"
    : >"$PHP_LOG"
    # curl: a copy from FIXTURES by the file name of the URL, into the -o path; a missing fixture is a 404
    cat >"$STUB_DIR/curl" <<'STUB'
#!/bin/sh
out=""; url=""
while [ $# -gt 0 ]; do
    case "$1" in
        -o) out="$2"; shift ;;
        https://*) url="$1" ;;
    esac
    shift
done
printf '%s\n' "$url" >>"$CURL_LOG"
src="$FIXTURES/${url##*/}"
[ -f "$src" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }
cp "$src" "$out"
STUB
    chmod +x "$STUB_DIR/curl"
    export CURL_LOG="$WORK/curl.log"
    : >"$CURL_LOG"
    export FIXTURES
    # php: records the occ call line
    cat >"$STUB_DIR/php" <<'STUB'
#!/bin/sh
shift
printf '%s\n' "$*" >>"$PHP_LOG"
exit "${OCC_RC:-0}"
STUB
    chmod +x "$STUB_DIR/php"
}

teardown() {
    rm -rf "$WORK"
}

# make_archive <id> <declared-version> [<top-dir>] -- FIXTURES/<id>-v<declared-version>.tar.gz
make_archive() {
    local id="$1" ver="$2" top="${3:-$1}" src
    src="$(mktemp -d "$WORK/src.XXXXXX")"
    mkdir -p "$src/$top/appinfo"
    printf '<?xml version="1.0"?>\n<info>\n  <id>%s</id>\n  <version>%s</version>\n  <dependencies><nextcloud min-version="33" max-version="33"/></dependencies>\n</info>\n' \
        "$id" "$ver" >"$src/$top/appinfo/info.xml"
    tar -czf "$FIXTURES/${id}-v${ver}.tar.gz" -C "$src" "$top"
}

# write_lock <id> <version> <sha256> -- a one-line lock in WORK
write_lock() {
    printf '# id version sha256 url\n%s %s %s https://example.org/releases/%s-v%s.tar.gz\n' \
        "$1" "$2" "$3" "$1" "$2" >"$WORK/apps.lock"
}

sha_of() { sha256sum "$1" | cut -d' ' -f1; }

run_bake() {
    PATH="$STUB_DIR:$PATH" run sh "$BAKE" "$WORK/apps.lock" "$DEST"
}

# ---------------------------------------------------------------------------
# the committed lock
# ---------------------------------------------------------------------------

@test "apps.lock pins exactly the four apps, each by version and a 64-hex sha256, from an https URL naming that app and version" {
    [ -f "$LOCK" ]
    local ids n=0
    while read -r id version sha url extra; do
        n=$((n + 1))
        [ -z "$extra" ]
        [[ "$id" =~ ^[a-z_]+$ ]]
        [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
        [[ "$sha" =~ ^[0-9a-f]{64}$ ]]
        [[ "$url" == https://* ]]
        [[ "$url" == *"/${id}-v${version}.tar.gz" ]]
        ids="$ids $id"
    done < <(grep -Ev '^[[:space:]]*(#|$)' "$LOCK")
    [ "$n" -eq 4 ]
    for app in groupfolders polls richdocuments user_oidc; do
        [[ "$ids" == *" $app"* ]]
    done
}

@test "the Dockerfile bakes the apps from the lock at build time and ships the lock for the running container" {
    grep -qE '^COPY .*apps\.lock' "$DOCKERFILE"
    grep -qE 'bake-apps\.sh' "$DOCKERFILE"
    grep -qF '/usr/src/nextcloud/custom_apps' "$DOCKERFILE"
    grep -qF '/usr/local/share/gremion/nextcloud-apps.lock' "$DOCKERFILE"
}

@test "no install hook downloads an app from the store: occ app:install is gone from the post-installation hooks" {
    run grep -rn 'app:install' "$NC_DIR/hooks"
    [ "$status" -ne 0 ]
}

# ---------------------------------------------------------------------------
# bake-apps.sh
# ---------------------------------------------------------------------------

@test "bake: a verified archive lands in <dest>/<id> with its info.xml" {
    make_archive polls 9.3.0
    write_lock polls 9.3.0 "$(sha_of "$FIXTURES/polls-v9.3.0.tar.gz")"
    run_bake
    [ "$status" -eq 0 ]
    [ -f "$DEST/polls/appinfo/info.xml" ]
    grep -q '<version>9.3.0</version>' "$DEST/polls/appinfo/info.xml"
    grep -qF 'https://example.org/releases/polls-v9.3.0.tar.gz' "$CURL_LOG"
}

@test "bake: a wrong checksum fails the build and leaves nothing in <dest>" {
    make_archive polls 9.3.0
    write_lock polls 9.3.0 "$(printf '0%.0s' $(seq 1 64))"
    run_bake
    [ "$status" -ne 0 ]
    [[ "$output" == *"polls"* ]]
    [[ "$output" == *"checksum"* ]]
    [ ! -e "$DEST/polls" ]
}

@test "bake: an archive whose info.xml declares another version than the pin fails the build" {
    make_archive polls 9.2.0
    cp "$FIXTURES/polls-v9.2.0.tar.gz" "$FIXTURES/polls-v9.3.0.tar.gz"
    write_lock polls 9.3.0 "$(sha_of "$FIXTURES/polls-v9.3.0.tar.gz")"
    run_bake
    [ "$status" -ne 0 ]
    [[ "$output" == *"9.2.0"* ]]
    [[ "$output" == *"9.3.0"* ]]
    [ ! -e "$DEST/polls" ]
}

@test "bake: an archive with a member outside <id>/ fails the build" {
    # a well-formed polls/ plus one stray top-level file
    make_archive polls 9.3.0
    local stray
    stray="$(mktemp -d "$WORK/stray.XXXXXX")"
    mkdir -p "$stray/polls/appinfo"
    cp "$WORK"/src.*/polls/appinfo/info.xml "$stray/polls/appinfo/info.xml"
    printf x >"$stray/stray.txt"
    tar -czf "$FIXTURES/polls-v9.3.0.tar.gz" -C "$stray" polls stray.txt
    write_lock polls 9.3.0 "$(sha_of "$FIXTURES/polls-v9.3.0.tar.gz")"
    run_bake
    [ "$status" -ne 0 ]
    [[ "$output" == *"outside polls/"* ]]
    [ ! -e "$DEST/polls" ]
    [ ! -e "$DEST/stray.txt" ]
}

@test "bake: a download failure fails the build naming the app" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    run_bake
    [ "$status" -ne 0 ]
    [[ "$output" == *"polls"* ]]
    [[ "$output" == *"download failed"* ]]
    [ ! -e "$DEST/polls" ]
}

@test "bake: a malformed lock line (short checksum) is refused before anything is downloaded" {
    make_archive polls 9.3.0
    write_lock polls 9.3.0 abc123
    run_bake
    [ "$status" -ne 0 ]
    [[ "$output" == *"sha256"* ]]
    [ ! -s "$CURL_LOG" ]
}

@test "bake: a lock without any app line fails (an empty lock must not bake an empty image)" {
    printf '# nothing\n' >"$WORK/apps.lock"
    run_bake
    [ "$status" -ne 0 ]
}

@test "bake: every app of a lock is baked; one bad app fails the whole build" {
    make_archive polls 9.3.0
    make_archive groupfolders 21.0.16
    {
        printf 'polls 9.3.0 %s https://example.org/r/polls-v9.3.0.tar.gz\n' "$(sha_of "$FIXTURES/polls-v9.3.0.tar.gz")"
        printf 'groupfolders 21.0.16 %s https://example.org/r/groupfolders-v21.0.16.tar.gz\n' "$(printf 'b%.0s' $(seq 1 64))"
    } >"$WORK/apps.lock"
    run_bake
    [ "$status" -ne 0 ]
    [[ "$output" == *"groupfolders"* ]]
}

# ---------------------------------------------------------------------------
# enable-pinned-app.sh
# ---------------------------------------------------------------------------

# an installed volume: <root>/custom_apps/<id>/appinfo/info.xml with a version
install_on_volume() {
    mkdir -p "$WORK/html/custom_apps/$1/appinfo"
    printf '<info><id>%s</id><version>%s</version></info>\n' "$1" "$2" >"$WORK/html/custom_apps/$1/appinfo/info.xml"
}

run_enable() {
    GREMION_NC_ROOT="$WORK/html" GREMION_NC_APPS_LOCK="$WORK/apps.lock" OCC="php /var/www/html/occ" \
        PATH="$STUB_DIR:$PATH" run sh "$ENABLE" "$1"
}

@test "enable: an app on disk at the pinned version is enabled through occ app:enable, and nothing else is called" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    install_on_volume polls 9.3.0
    run_enable polls
    [ "$status" -eq 0 ]
    [ "$(cat "$PHP_LOG")" = "app:enable polls" ]
}

@test "enable: an app that is not on disk is NOT downloaded: no occ call, a warning naming the app, a failure" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    run_enable polls
    [ "$status" -ne 0 ]
    [[ "$output" == *"polls"* ]]
    [ ! -s "$PHP_LOG" ]
}

@test "enable: an app at another version than the pin is still enabled (never lose a live app) and the drift is said out loud" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    install_on_volume polls 9.1.0
    run_enable polls
    [ "$status" -eq 0 ]
    [[ "$output" == *"9.1.0"* ]]
    [[ "$output" == *"9.3.0"* ]]
    [ "$(cat "$PHP_LOG")" = "app:enable polls" ]
}

@test "enable: an app without a pin is refused (no occ call)" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    install_on_volume circles 1.0.0
    run_enable circles
    [ "$status" -ne 0 ]
    [[ "$output" == *"no pin"* ]]
    [ ! -s "$PHP_LOG" ]
}

@test "enable: an app id that is not a plain name is refused before any file or occ access" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    run_enable '../polls'
    [ "$status" -ne 0 ]
    [[ "$output" == *"not a plain app id"* ]]
    [ ! -s "$PHP_LOG" ]
}

@test "enable: a failing occ app:enable is a failure the hook can warn about" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    install_on_volume polls 9.3.0
    OCC_RC=1 run_enable polls
    [ "$status" -ne 0 ]
    [[ "$output" == *"app:enable polls failed"* ]]
}

@test "every post-installation hook enables its app through the pinned helper" {
    for app in groupfolders polls richdocuments user_oidc; do
        grep -rqE "enable-pinned-app\.sh|gremion-enable-app" "$NC_DIR/hooks/post-installation" || false
        grep -rlE "(enable-pinned-app\.sh|gremion-enable-app) $app" "$NC_DIR/hooks/post-installation" | grep -q .
    done
}
