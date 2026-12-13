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

@test "the Dockerfile installs the align helper next to the enable helper, executable" {
    grep -qE '^COPY align-pinned-app\.sh /usr/local/bin/gremion-align-app' "$DOCKERFILE"
    grep -E '^RUN chmod 0755 ' "$DOCKERFILE" | grep -qF '/usr/local/bin/gremion-align-app'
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

@test "no hook or helper enables an app by a bare occ app:enable (the pinned helper is the one way)" {
    run grep -rnE 'app:enable' "$NC_DIR/hooks"
    # the only mention allowed is a comment
    [ -z "$(grep -vE '^[^:]+:[0-9]+:[[:space:]]*#' <<<"$output" || true)" ]
}

# ---------------------------------------------------------------------------
# align-pinned-app.sh: a drifted app goes back to exactly its pin, from the copy baked into the image
# ---------------------------------------------------------------------------

ALIGN="$NC_DIR/align-pinned-app.sh"

# baked_app <id> <version> -- the image's copy (<WORK>/baked/<id>), with a file only this version has
baked_app() {
    mkdir -p "$WORK/baked/$1/appinfo" "$WORK/baked/$1/lib"
    printf '<info><id>%s</id><version>%s</version></info>\n' "$1" "$2" >"$WORK/baked/$1/appinfo/info.xml"
    printf '%s\n' "$2" >"$WORK/baked/$1/lib/from-$2.php"
}

# volume_app <id> <version> -- the data volume's copy, with a file only this version has
volume_app() {
    install_on_volume "$1" "$2"
    mkdir -p "$WORK/html/custom_apps/$1/lib"
    printf '%s\n' "$2" >"$WORK/html/custom_apps/$1/lib/from-$2.php"
}

# gremion-enable-app stub: records the call next to the occ calls, so the order is visible
install_enable_stub() {
    cat >"$STUB_DIR/gremion-enable-app" <<'STUB'
#!/bin/sh
printf 'enable-app %s\n' "$*" >>"$PHP_LOG"
exit "${ENABLE_RC:-0}"
STUB
    chmod +x "$STUB_DIR/gremion-enable-app"
}

run_align() {
    install_enable_stub
    GREMION_NC_ROOT="$WORK/html" GREMION_NC_APPS_LOCK="$WORK/apps.lock" GREMION_NC_BAKED="$WORK/baked" \
        GREMION_ENABLE_APP="$STUB_DIR/gremion-enable-app" OCC="php /var/www/html/occ" \
        PATH="$STUB_DIR:$PATH" run sh "$ALIGN" "$@"
}

@test "align: an app older than the pin is replaced wholesale by the baked copy, then enabled" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.3.0
    volume_app polls 9.1.0
    run_align polls
    [ "$status" -eq 0 ]
    grep -q '<version>9.3.0</version>' "$WORK/html/custom_apps/polls/appinfo/info.xml"
    [ -f "$WORK/html/custom_apps/polls/lib/from-9.3.0.php" ]
    # a file only the old version had does not survive
    [ ! -e "$WORK/html/custom_apps/polls/lib/from-9.1.0.php" ]
    [[ "$output" == *"polls"*"9.1.0"*"9.3.0"* ]]
    # disabled before the swap, enabled by the pinned helper after it
    [ "$(cat "$PHP_LOG")" = "$(printf 'app:disable polls\nenable-app polls')" ]
}

@test "align: no staging or backup directory is left inside custom_apps or beside it" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.3.0
    volume_app polls 9.1.0
    run_align polls
    [ "$status" -eq 0 ]
    [ "$(ls -A "$WORK/html/custom_apps")" = "polls" ]
    [ "$(ls -A "$WORK/html")" = "custom_apps" ]
}

@test "align: an app NEWER than the pin is refused without --allow-downgrade, naming the flag; nothing is touched" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.3.0
    volume_app polls 9.4.0
    run_align polls
    [ "$status" -ne 0 ]
    [[ "$output" == *"--allow-downgrade"* ]]
    [[ "$output" == *"9.4.0"* ]]
    [ -f "$WORK/html/custom_apps/polls/lib/from-9.4.0.php" ]
    [ ! -s "$PHP_LOG" ]
}

@test "align: with --allow-downgrade a newer app goes back to the pin, and the warning says its database changes stay" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.3.0
    volume_app polls 9.4.0
    run_align --allow-downgrade polls
    [ "$status" -eq 0 ]
    grep -q '<version>9.3.0</version>' "$WORK/html/custom_apps/polls/appinfo/info.xml"
    [ ! -e "$WORK/html/custom_apps/polls/lib/from-9.4.0.php" ]
    [[ "$output" == *"WARNING"*"database"* ]]
}

@test "align: an app already at the pin on disk is not touched, only enabled" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.3.0
    volume_app polls 9.3.0
    printf keep >"$WORK/html/custom_apps/polls/local-marker"
    run_align polls
    [ "$status" -eq 0 ]
    [ -f "$WORK/html/custom_apps/polls/local-marker" ]
    [ "$(cat "$PHP_LOG")" = "enable-app polls" ]
}

@test "align: an app that is not on the volume is put there from the baked copy" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.3.0
    run_align polls
    [ "$status" -eq 0 ]
    [ -f "$WORK/html/custom_apps/polls/lib/from-9.3.0.php" ]
    [ "$(cat "$PHP_LOG")" = "enable-app polls" ]
}

@test "align: a baked copy at another version than the pin fails and leaves the volume as it was" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.2.0
    volume_app polls 9.1.0
    run_align polls
    [ "$status" -ne 0 ]
    [[ "$output" == *"9.2.0"* ]]
    [[ "$output" == *"9.3.0"* ]]
    [ -f "$WORK/html/custom_apps/polls/lib/from-9.1.0.php" ]
    [ ! -s "$PHP_LOG" ]
}

@test "align: an image without the baked copy fails and leaves the volume as it was" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    volume_app polls 9.1.0
    run_align polls
    [ "$status" -ne 0 ]
    [[ "$output" == *"polls"* ]]
    [ -f "$WORK/html/custom_apps/polls/lib/from-9.1.0.php" ]
}

@test "align: an app without a pin and an id that is no plain name are refused before any file or occ access" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app circles 1.0.0
    run_align circles
    [ "$status" -ne 0 ]
    [[ "$output" == *"no pin"* ]]
    run_align '../polls'
    [ "$status" -ne 0 ]
    [[ "$output" == *"not a plain app id"* ]]
    [ ! -s "$PHP_LOG" ]
}

@test "align: a copy that fails leaves the live app enabled and untouched (it is never disabled first)" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.3.0
    volume_app polls 9.1.0
    printf '#!/bin/sh\nexit 1\n' >"$STUB_DIR/cp"
    chmod +x "$STUB_DIR/cp"
    run_align polls
    [ "$status" -ne 0 ]
    [[ "$output" == *"polls"* ]]
    ! grep -q 'app:disable' "$PHP_LOG" || { echo "unexpected: 'app:disable'"; return 1; }
    [ -f "$WORK/html/custom_apps/polls/lib/from-9.1.0.php" ]
    [ "$(ls -A "$WORK/html")" = "custom_apps" ]
}

@test "align: an enable that fails after the swap is a failure (the app is not live at its pin)" {
    write_lock polls 9.3.0 "$(printf 'a%.0s' $(seq 1 64))"
    baked_app polls 9.3.0
    volume_app polls 9.1.0
    ENABLE_RC=1 run_align polls
    [ "$status" -ne 0 ]
    [[ "$output" == *"polls"* ]]
}

# ---------------------------------------------------------------------------
# the app store is off: an update from the admin page cannot move a pinned app
# ---------------------------------------------------------------------------

APPSTORE_HOOK="$NC_DIR/hooks/before-starting/disable-appstore.sh"
CUSTOM_CONFIG="$NC_DIR/config/custom.config.php"

# a php stub that answers `status` and `config:system:get appstoreenabled`; what a set stores depends on --type
install_occ_stub() {
    cat >"$STUB_DIR/php" <<'STUB'
#!/bin/sh
shift
printf '%s\n' "$*" >>"$PHP_LOG"
case "$1" in
    status) echo "  - installed: ${NC_INSTALLED:-true}" ;;
    config:system:set)
        [ -n "${SET_FAILS:-}" ] && { echo "refused" >&2; exit 1; }
        case " $* " in *" --type=boolean "*) printf 'false\n' >"$WORK/appstore.value" ;; *) printf '"false"\n' >"$WORK/appstore.value" ;; esac ;;
    config:system:get) cat "$WORK/appstore.value" 2>/dev/null || exit 1 ;;
esac
exit 0
STUB
    chmod +x "$STUB_DIR/php"
    export WORK
}

run_appstore_hook() {
    PATH="$STUB_DIR:$PATH" run sh "$APPSTORE_HOOK"
}

@test "appstore: a fresh install carries appstoreenabled=false in the shipped config (a boolean, not a string)" {
    grep -qE "'appstoreenabled'[[:space:]]*=>[[:space:]]*false," "$CUSTOM_CONFIG"
}

@test "appstore: the before-starting hook sets appstoreenabled to the boolean false, with the exact occ call" {
    install_occ_stub
    run_appstore_hook
    [ "$status" -eq 0 ]
    grep -qxF 'config:system:set appstoreenabled --value=false --type=boolean' "$PHP_LOG"
    [[ "$output" == *"appstoreenabled=false"* ]]
    [[ "$output" != *"WARNING"* ]]
}

@test "appstore: a value that reads back as anything but the boolean false is a warning (the string trap)" {
    install_occ_stub
    # the volume holds the string "false" and the set is silently ignored: the read-back must not pass it
    printf '"false"\n' >"$WORK/appstore.value"
    cat >"$STUB_DIR/php" <<'STUB'
#!/bin/sh
shift
printf '%s\n' "$*" >>"$PHP_LOG"
case "$1" in
    status) echo "  - installed: true" ;;
    config:system:get) cat "$WORK/appstore.value" ;;
esac
exit 0
STUB
    run_appstore_hook
    [ "$status" -eq 0 ]
    [[ "$output" == *"WARNING"* ]]
}

@test "appstore: before Nextcloud is installed the hook changes nothing" {
    install_occ_stub
    NC_INSTALLED=false run_appstore_hook
    [ "$status" -eq 0 ]
    ! grep -q 'config:system:set' "$PHP_LOG" || { echo "unexpected: 'config:system:set'"; return 1; }
}

@test "appstore: an occ that cannot set the key is a warning, never a failure of the start" {
    install_occ_stub
    SET_FAILS=1 run_appstore_hook
    [ "$status" -eq 0 ]
    [[ "$output" == *"WARNING"* ]]
}
