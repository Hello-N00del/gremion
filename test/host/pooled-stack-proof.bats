#!/usr/bin/env bats
# Unit tests for test/host/integration/pooled-stack-proof.sh (TASK-040).
#
# The proof's own checks must be able to go RED. Nothing here reaches a real
# docker engine: `docker` is test/host/fixtures/pooled-stack/docker-shim/docker,
# which answers the app-wait and cold-state phases for one app-blue colour and
# a three-container state tier and logs every stop/start/restart it sees. Its
# gremion-ui answers /api/health the way the real resolver does (403 without
# x-proxy-trust, 404 without a registered forwarded host), so a probe that
# would fail on a running stack fails here too.
# The running proof itself is `bash test/host/integration/pooled-stack-proof.sh all`.

REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../.." && pwd)"
PROOF="${REPO_ROOT}/test/host/integration/pooled-stack-proof.sh"

setup() {
    local bin="${BATS_TEST_TMPDIR}/bin"
    mkdir -p "$bin"
    # A copy with an executable bit, whatever the checkout's file mode is.
    tr -d '\r' < "${REPO_ROOT}/test/host/fixtures/pooled-stack/docker-shim/docker" > "${bin}/docker"
    chmod +x "${bin}/docker"
    export PATH="${bin}:${PATH}"
    export SHIM_STACK=t040-shim
    export SHIM_DIR="${BATS_TEST_TMPDIR}/shim"
    export SHIM_PROXY_SECRET="shim-secret-$RANDOM$RANDOM"
    export POOLED_STACK=t040-shim
    export POOLED_OUT="${BATS_TEST_TMPDIR}/out"
    # the directories prepare would have made before any later phase runs
    mkdir -p "${POOLED_OUT}/ledger"
    # cold-state budgets, in seconds, kept short for the shim
    export POOLED_COLD_HOLD=0
    export POOLED_COLD_BUDGET=3
    export POOLED_POLL=1
    # the bats runner's container cannot read a Windows worktree's .git: an
    # unreadable HEAD runs unpinned here (fake_git tests unset it)
    export POOLED_NO_HEAD_PIN=1
    unset SHIM_ALIAS_STATE SHIM_READY SHIM_READY_DOWN SHIM_REGISTER SHIM_PS SHIM_COMPOSE_LS
}

# ── app-wait: the per-colour isolation checks ────────────────────────────────

@test "app-wait: a correctly aliased colour is GREEN (positive control for the shim)" {
    run bash "$PROOF" app-wait blue
    [ "$status" -eq 0 ]
    [[ "$output" == *"ok   app-blue: 2 container(s)"* ]]
    [[ "$output" == *"[pooled-proof] GREEN"* ]]
    [[ "$output" != *"FAIL"* ]]
}

@test "app-wait: gremion-ui without its <svc>-<colour> alias on _state is RED (verify-r2 HIGH 2)" {
    export SHIM_ALIAS_STATE=wrongalias
    run bash "$PROOF" app-wait blue
    [[ "$output" == *"FAIL /cid-ui on t040-shim_state carries no gremion-ui-blue alias"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
    [ "$status" -eq 1 ]
    # and it does not claim the isolation check passed
    [[ "$output" != *"ok   app-blue: "*" every shared-network alias"* ]]
}

@test "run.log records the phases that ran, not the empty list left after the loop (verify-r2 MEDIUM 2)" {
    run bash "$PROOF" app-wait blue
    [ "$status" -eq 0 ]
    grep -q 'phases \[app-wait blue\] RED=0' "${POOLED_OUT}/ledger/run.log"
}

# ── pgbouncer-routed: the Linux guard of issue #83 ───────────────────────────
# A userlist the PgBouncer container (uid 70) cannot read, or a login routed
# through PgBouncer that fails, must turn the proof RED. The shim answers the
# container's own `id -u`, `head -c1 /etc/pgbouncer/userlist.txt` and the
# routed psql login (the shim never reaches a real engine).

@test "pgbouncer-routed: a readable userlist and a routed login are GREEN (positive control for the shim)" {
    run bash "$PROOF" pgbouncer-routed
    [ "$status" -eq 0 ]
    [[ "$output" == *"ok   pgbouncer: runs as uid 70 and reads /etc/pgbouncer/userlist.txt"* ]]
    [[ "$output" == *"ok   pgbouncer: a login routed through pgbouncer-t040-shim:6432"* ]]
    [[ "$output" == *"[pooled-proof] GREEN"* ]]
    [[ "$output" != *"FAIL"* ]]
}

@test "pgbouncer-routed: a userlist the container user cannot read is RED (#83)" {
    export SHIM_USERLIST=unreadable
    run bash "$PROOF" pgbouncer-routed
    [ "$status" -eq 1 ]
    [[ "$output" == *"FAIL pgbouncer: /etc/pgbouncer/userlist.txt is not readable by the container user"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
    [[ "$output" != *"ok   pgbouncer: runs as uid 70"* ]]
}

@test "pgbouncer-routed: a routed login that PgBouncer refuses is RED (#83: password authentication failed for pgbouncer_auth)" {
    export SHIM_ROUTED=fail
    run bash "$PROOF" pgbouncer-routed
    [ "$status" -eq 1 ]
    [[ "$output" == *"FAIL pgbouncer: a login routed through pgbouncer-t040-shim:6432 failed"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
    [[ "$output" != *"ok   pgbouncer: a login routed"* ]]
}

@test "pgbouncer-routed: a container that does not run as uid 70 is RED, not a vacuous pass (the guard would read the file as the wrong user)" {
    export SHIM_PGB_UID=0
    run bash "$PROOF" pgbouncer-routed
    [ "$status" -eq 1 ]
    [[ "$output" == *"FAIL pgbouncer: the container runs as uid 0, not 70"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
}

@test "pgbouncer-routed: the scratch login role is dropped again, also when the login fails" {
    export SHIM_ROUTED=fail
    run bash "$PROOF" pgbouncer-routed
    [ "$status" -eq 1 ]
    grep -q 'DROP ROLE IF EXISTS' "${SHIM_DIR}/stdin.log"
    [ "$(grep -c 'DROP ROLE IF EXISTS' "${SHIM_DIR}/stdin.log")" -ge 2 ]
}

@test "all: pgbouncer-routed runs right after state-wait, before any app colour comes up" {
    run bash -c 'set -euo pipefail; . "$1"; printf "%s\n" "${ALL_PHASES[@]}"' _ "$PROOF"
    [ "$status" -eq 0 ]
    local sw rt
    sw="$(grep -nx 'state-wait' <<< "$output" | head -n1 | cut -d: -f1)"
    rt="$(grep -nx 'pgbouncer-routed' <<< "$output" | head -n1 | cut -d: -f1)"
    [ -n "$rt" ]
    [ "$rt" -eq $(( sw + 1 )) ]
}

@test "prepare writes the pgbouncer userlist with gremion-render, not a bare printf with the default umask (#83)" {
    # the only running-stack proof must exercise the production writer: a plain
    # printf into docker/pgbouncer/userlist.txt is what hid the defect
    grep -qE 'infra/host/bin/gremion-render"? --release' "$PROOF"
    ! grep -nE "printf .*pgbouncer_auth.*> *\"?\\\$ROOT/docker/pgbouncer/userlist\\.txt" "$PROOF"
}

# ── the shim's resolver model (what the real gremion-ui answers) ─────────────

@test "shim: /api/health is not resolve-exempt -- bare 403, untrusted 403, no/forged/unregistered host 404" {
    export SHIM_READY=ok
    local u=http://127.0.0.1:3000/api/health
    run docker exec cid-ui wget -qO- "$u"
    [ "$status" -ne 0 ]; [[ "$output" == *"403 Forbidden"* ]]
    run docker exec cid-ui wget -qO- --header "x-proxy-trust: wrong" --header "x-forwarded-host: a.example" --header "Host: a.example" "$u"
    [ "$status" -ne 0 ]; [[ "$output" == *"403 Forbidden"* ]]
    run docker exec cid-ui sh -c 'wget -qO- --header "x-proxy-trust: $TENANT_PROXY_SHARED_SECRET" "$1"' sh "$u"
    [ "$status" -ne 0 ]; [[ "$output" == *"404 Not Found"* ]]
    run docker exec cid-ui sh -c 'wget -qO- --header "x-proxy-trust: $TENANT_PROXY_SHARED_SECRET" --header "x-forwarded-host: a.example" --header "Host: a.example" "$1"' sh "$u"
    [ "$status" -ne 0 ]; [[ "$output" == *"404 Not Found"* ]]   # host not registered
    echo a.example > "${SHIM_DIR}/hosts"
    run docker exec cid-ui sh -c 'wget -qO- --header "x-proxy-trust: $TENANT_PROXY_SHARED_SECRET" --header "x-forwarded-host: a.example" --header "Host: b.example" "$1"' sh "$u"
    [ "$status" -ne 0 ]; [[ "$output" == *"404 Not Found"* ]]   # Host != forwarded host
    run docker exec cid-ui sh -c 'wget -qO- --header "x-proxy-trust: $TENANT_PROXY_SHARED_SECRET" --header "x-forwarded-host: a.example" --header "Host: a.example" "$1"' sh "$u"
    [ "$status" -eq 0 ]; [[ "$output" == *'"status":"ok"'* ]]
}

# ── cold-state: the app re-boots against a DOWN state tier ───────────────────

@test "cold-state: the app is restarted while state is down and is ready by /api/health once state is back" {
    export SHIM_READY=ok
    run bash "$PROOF" cold-state
    [ "$status" -eq 0 ]
    [[ "$output" == *"[pooled-proof] GREEN"* ]]
    # order: state stopped, then the app colour restarted, then state started
    local calls="${SHIM_DIR}/calls.log"
    local l_stop l_restart l_start
    l_stop="$(grep -n '^stop ' "$calls" | head -n1 | cut -d: -f1)"
    l_restart="$(grep -n '^restart ' "$calls" | head -n1 | cut -d: -f1)"
    l_start="$(grep -n '^start ' "$calls" | head -n1 | cut -d: -f1)"
    [ -n "$l_stop" ] && [ -n "$l_restart" ] && [ -n "$l_start" ]
    [ "$l_stop" -lt "$l_restart" ]
    [ "$l_restart" -lt "$l_start" ]
    grep -q '^stop .*cid-postgres' "$calls"
    grep -q '^restart .*cid-ui' "$calls"
    # readiness, not liveness: the proof asked /api/health, the way the edge does
    grep -q '/api/health' "$calls"
    grep -q 'x-proxy-trust' "$calls"
    grep -q 'INSERT INTO tenant_domain' "$calls"
    grep -q 'cold-state ready' "${POOLED_OUT}/ledger/cold-state.log"
}

@test "cold-state: the proxy-trust secret never reaches the docker argv, the output or the ledger" {
    export SHIM_READY=ok
    run bash "$PROOF" cold-state
    [ "$status" -eq 0 ]
    [[ "$output" != *"$SHIM_PROXY_SECRET"* ]]
    ! grep -rqF "$SHIM_PROXY_SECRET" "${SHIM_DIR}/calls.log" "${POOLED_OUT}"
}

@test "cold-state: a probe that cannot see ready on the running stack is RED before state is touched (positive control)" {
    export SHIM_READY=no
    run bash "$PROOF" cold-state
    [[ "$output" == *"FAIL cold-state: positive control"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
    [ "$status" -eq 1 ]
    ! grep -q '^stop ' "${SHIM_DIR}/calls.log"
}

@test "cold-state: a proof host the control DB does not register is RED" {
    export SHIM_READY=ok SHIM_REGISTER=fail
    run bash "$PROOF" cold-state
    [[ "$output" == *"FAIL cold-state: could not register"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
    [ "$status" -eq 1 ]
    ! grep -q '^stop ' "${SHIM_DIR}/calls.log"
}

@test "cold-state: an app that never becomes ready after state returns is RED (state held down past the retry budget)" {
    export SHIM_READY=stuck
    run bash "$PROOF" cold-state
    [[ "$output" == *"FAIL cold-state: app-blue gremion-ui not ready"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
    [ "$status" -eq 1 ]
}

@test "cold-state: a readiness probe that answers ok while state is DOWN is RED (negative control)" {
    export SHIM_READY_DOWN=ok
    run bash "$PROOF" cold-state
    [[ "$output" == *"FAIL cold-state: /api/health answers ok with the state tier DOWN"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
    [ "$status" -eq 1 ]
}

# ── render-env: every COMPOSE_FILE entry is a file that exists (TASK-040-FU 1) ─
# prepare's env render, alone: no docker engine, no write under the repo. The
# entries are read the way compose reads them -- split on the file's own
# COMPOSE_PATH_SEPARATOR, a relative entry resolved against the directory the
# proof's compose() runs in -- and every one must be an existing file.

# unresolved_compose_files <env file> <dir compose runs in>: prints every entry
# that does not resolve to an existing file; prints nothing when all resolve.
unresolved_compose_files() {
    local f="$1" dir="$2" files sep e
    files="$(sed -n 's/^COMPOSE_FILE=//p' "$f")"; files="${files#\"}"; files="${files%\"}"
    sep="$(sed -n 's/^COMPOSE_PATH_SEPARATOR=//p' "$f")"; sep="${sep#\"}"; sep="${sep%\"}"
    [[ -n "$files" && -n "$sep" ]] || { echo "$f: no COMPOSE_FILE or COMPOSE_PATH_SEPARATOR"; return 0; }
    local IFS="$sep"
    for e in $files; do
        e="${e#Z:}"   # the fake cygpath's drive letter (see the drive-letter test)
        case "$e" in /*) ;; *) e="${dir}/${e}" ;; esac
        [[ -f "$e" ]] || echo "$f: $e"
    done
}

# assert_env_files_resolve: state and both app colours run compose from the
# repo root, ops from compose/observability (TASK-039) and mail from
# infra/host/mail (the proof's compose()).
assert_env_files_resolve() {
    local env="${POOLED_OUT}/env" bad=""
    local p
    for p in state app-blue app-green; do
        [ -s "${env}/${p}.env" ]
        bad+="$(unresolved_compose_files "${env}/${p}.env" "$REPO_ROOT")"
    done
    [ -s "${env}/ops.env" ]
    bad+="$(unresolved_compose_files "${env}/ops.env" "${REPO_ROOT}/compose/observability")"
    [ -s "${env}/mail.env" ]
    bad+="$(unresolved_compose_files "${env}/mail.env" "${REPO_ROOT}/infra/host/mail")"
    [ -z "$bad" ] || { echo "unresolved COMPOSE_FILE entries: $bad" >&2; return 1; }
}

@test "render-env: POOLED_OUT outside the repo -- every COMPOSE_FILE entry names a file that exists, the overlays the ones written there" {
    case "$POOLED_OUT" in "$REPO_ROOT"/*) skip "BATS_TEST_TMPDIR is under the repo" ;; esac
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    [ -s "${POOLED_OUT}/state.proof.yml" ] && [ -s "${POOLED_OUT}/ops.proof.yml" ] && [ -s "${POOLED_OUT}/mail.proof.yml" ]
    assert_env_files_resolve
    # the overlays named are the ones this run wrote, not a stale in-repo copy
    grep -qF "${POOLED_OUT}/state.proof.yml" "${POOLED_OUT}/env/state.env"
    grep -qF "${POOLED_OUT}/ops.proof.yml" "${POOLED_OUT}/env/ops.env"
    grep -qF "${POOLED_OUT}/mail.proof.yml" "${POOLED_OUT}/env/mail.env"
}

@test "render-env: POOLED_OUT under the repo keeps repo-relative COMPOSE_FILE entries that resolve" {
    export POOLED_OUT="${REPO_ROOT}/.scratch/pooled-stack-proof/t040-shim-bats-${BATS_TEST_NUMBER}-$$"
    IN_REPO_OUT="$POOLED_OUT"
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    assert_env_files_resolve
    local rel=".scratch/pooled-stack-proof/t040-shim-bats-${BATS_TEST_NUMBER}-$$"
    grep -qxF "COMPOSE_FILE=\"docker-compose.yml:docker-compose.prod.yml:test/host/fixtures/pooled-stack/docker-compose.state-pins.yml:${rel}/state.proof.yml\"" "${POOLED_OUT}/env/state.env"
    # TASK-039: ops runs from compose/observability, two levels down.
    grep -qxF "COMPOSE_FILE=\"docker-compose.yml:../../${rel}/ops.proof.yml\"" "${POOLED_OUT}/env/ops.env"
    grep -qxF "COMPOSE_FILE=\"docker-compose.yml:../../../${rel}/mail.proof.yml\"" "${POOLED_OUT}/env/mail.env"
}

@test "render-env: a drive-letter host path (cygpath -m) is not split on ':' and the env file still sources in bash" {
    case "$POOLED_OUT" in "$REPO_ROOT"/*) skip "BATS_TEST_TMPDIR is under the repo" ;; esac
    # a Windows box's cygpath -m: /x/y -> Z:/x/y
    printf '#!/usr/bin/env bash\n[[ "$1" == -m ]] && shift\nprintf "Z:%%s" "$1"\n' > "${BATS_TEST_TMPDIR}/bin/cygpath"
    chmod +x "${BATS_TEST_TMPDIR}/bin/cygpath"
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qF "Z:${POOLED_OUT}/state.proof.yml" "${POOLED_OUT}/env/state.env"
    assert_env_files_resolve
    # state-wait, tenant and tenant-after source state.env: a ';' list must
    # arrive whole, and nothing in it may run as a command
    run bash -c 'set -eu; . "$1"; printf "%s|%s" "$COMPOSE_PATH_SEPARATOR" "$COMPOSE_FILE"' _ "${POOLED_OUT}/env/state.env"
    [ "$status" -eq 0 ]
    [[ "$output" == ";|docker-compose.yml;"*";Z:${POOLED_OUT}/state.proof.yml" ]]
}

# ── render-env: what the audit delivery proof needs (POOLED_AUDIT) ───────────
# One value of each service secret for both colours (the app of a colour checks the secret its own service sends),
# and the database passwords the three services connect with, the same as their servers get from state.env.
env_key_of() { sed -n "s/^$2=//p" "${POOLED_OUT}/env/$1.env" | tr -d '"'; }

@test "render-env: POOLED_AUDIT=1 gives both colours the three service secrets and database passwords, and starts the two other module servers" {
    POOLED_AUDIT=1 run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    local id blue
    for id in CALENDAR CONTENT NEWSLETTER; do
        blue="$(env_key_of app-blue "INTERNAL_${id}_SECRET")"
        [[ "$blue" =~ ^[0-9a-f]{32}$ ]]
        [ "$(env_key_of app-green "INTERNAL_${id}_SECRET")" = "$blue" ]
        [ -n "$(env_key_of state "${id}_PG_PASSWORD")" ]
        [ "$(env_key_of app-blue "${id}_PG_PASSWORD")" = "$(env_key_of state "${id}_PG_PASSWORD")" ]
        [ "$(env_key_of app-green "${id}_PG_PASSWORD")" = "$(env_key_of state "${id}_PG_PASSWORD")" ]
    done
    [ "$(env_key_of app-blue INTERNAL_CALENDAR_SECRET)" != "$(env_key_of app-blue INTERNAL_CONTENT_SECRET)" ]
    [ "$(env_key_of state COMPOSE_PROFILES)" = production,calendar,content,newsletter ]
    # the services stay out of app-up: the proof starts them itself, when their customers are there
    [ "$(env_key_of app-blue COMPOSE_PROFILES)" = production ]
}

@test "render-env: POOLED_AUDIT beside POOLED_CUSTOMER keeps the customer's module servers and passes the rendered database logins on" {
    skip_if_mail_api_port_taken
    # module_pg_keys stands in for the customer render (gremion-init-secrets takes minutes): it names users too
    run bash -c 'set -euo pipefail; . "$1"
        module_pg_keys() { local id; for id in BOARD CALENDAR CONTENT FINANCE HANDOVER NEWSLETTER VAULT; do
            printf "%s_PG_USER=user-%s\n%s_PG_PASSWORD=pw-%s\n" "$id" "$id" "$id" "$id"; done; }
        POOLED_CUSTOMER=1 POOLED_AUDIT=1 PROOF_HOST_GATEWAY_IP=127.0.0.1 phase_render_env' _ "$PROOF"
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "$(env_key_of state COMPOSE_PROFILES)" = production,calendar,vault,content,newsletter ]
    local id
    for id in CALENDAR CONTENT NEWSLETTER; do
        [ "$(env_key_of app-green "${id}_PG_USER")" = "user-${id}" ]
        [ "$(env_key_of app-green "${id}_PG_PASSWORD")" = "pw-${id}" ]
    done
}

@test "render-env: without POOLED_AUDIT no service secret, no module password in an app env and no further module server" {
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    [ "$(env_key_of state COMPOSE_PROFILES)" = production ]
    run grep -nE '^(INTERNAL_(CALENDAR|CONTENT|NEWSLETTER)_SECRET|(CALENDAR|CONTENT|NEWSLETTER)_PG_PASSWORD)=' \
        "${POOLED_OUT}/env/app-blue.env" "${POOLED_OUT}/env/app-green.env"
    [ "$status" -eq 1 ]
}

# ── a failing `compose config` is never silent (TASK-040-FU 2) ────────────────
# names and counts ran `compose config 2>/dev/null` inside $(...) under
# pipefail: a render error either exited the proof with status 1 and no word
# (names) or recorded services=0 on both sides of TRD-440 (counts).

@test "names: positive control -- a clean render under \${STACK} is GREEN" {
    run bash "$PROOF" names
    [ "$status" -eq 0 ]
    [[ "$output" == *"ok   names: every rendered project"* ]]
    [ -f "${POOLED_OUT}/.names-ok" ]
}

@test "names: a failing compose config is a FATAL naming the project and compose's stderr (first 5 lines only)" {
    export SHIM_COMPOSE_CONFIG=fail
    run bash "$PROOF" names
    [ "$status" -ne 0 ]
    [[ "$output" == *"FATAL: "*"t040-shim-state"* ]]
    [[ "$output" == *"shim-compose-error line 1: service \"svc\" refers to undefined network nowhere"* ]]
    [[ "$output" == *"shim-compose-error line 5"* ]]
    [[ "$output" != *"shim-compose-error line 6"* ]]
    [ ! -f "${POOLED_OUT}/.names-ok" ]
    # the captured stderr does not outlive the message
    [ -z "$(find "$POOLED_OUT" -name '*.err' 2>/dev/null)" ]
}

@test "tenant-before: positive control -- the baseline counts the rendered services" {
    run bash "$PROOF" tenant-before
    [ "$status" -eq 0 ]
    grep -qx 'state services=2 running=3' "${POOLED_OUT}/ledger/trd440-before.txt"
}

@test "tenant-before: a failing compose config is a FATAL, never a services=0 baseline" {
    export SHIM_COMPOSE_CONFIG=fail
    run bash "$PROOF" tenant-before
    [ "$status" -ne 0 ]
    [[ "$output" == *"FATAL: "*"t040-shim-state"*"shim-compose-error line 1"* ]]
    [[ "$output" != *"ok   tenant-before"* ]]
    # not `! grep` mid-body: a !-negated command can never fail a bats test (common.bats:160 guard)
    run grep -q 'services=0' "${POOLED_OUT}/ledger/trd440-before.txt"
    [ "$status" -ne 0 ]
    # no half-written baseline for the tenant phase to accept
    [ ! -f "${POOLED_OUT}/ledger/trd440-before.txt" ]
}

# ── a failing docker engine is never a count of 0 (R29-MD-A, TRD-440) ────────
# counts() read `docker ps` and `docker compose ls` inside printf arguments: an
# engine error came out as running=0, an empty compose-ls and stack-containers 0
# on BOTH sides of TRD-440, and the tenant-add "changed nothing" on a dead engine.

@test "tenant-before: a failing docker ps is a FATAL naming the running= reading, never a running=0 baseline" {
    export SHIM_PS=fail
    run bash "$PROOF" tenant-before
    [ "$status" -ne 0 ]
    [[ "$output" == *"FATAL: "*"running="*"t040-shim-state"* ]]
    [[ "$output" != *"ok   tenant-before"* ]]
    [ ! -f "${POOLED_OUT}/ledger/trd440-before.txt" ]
    [ ! -f "${POOLED_OUT}/ledger/trd440-before.txt.part" ]
}

@test "tenant-before: a failing docker compose ls is a FATAL naming compose-ls, never an empty compose-ls baseline" {
    export SHIM_COMPOSE_LS=fail
    run bash "$PROOF" tenant-before
    [ "$status" -ne 0 ]
    [[ "$output" == *"FATAL: "*"compose-ls"* ]]
    [[ "$output" != *"ok   tenant-before"* ]]
    [ ! -f "${POOLED_OUT}/ledger/trd440-before.txt" ]
    [ ! -f "${POOLED_OUT}/ledger/trd440-before.txt.part" ]
}

@test "tenant-after: a failing docker ps against a baseline a failing engine wrote is a FATAL, not 'unchanged'" {
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    # exactly what an unfixed tenant-before wrote under SHIM_PS=fail (fixture)
    tr -d '\r' < "${REPO_ROOT}/test/host/fixtures/pooled-stack/trd440-before-failing-engine.txt" > "${POOLED_OUT}/ledger/trd440-before.txt"
    [ -s "${POOLED_OUT}/env/state.env" ]
    export SHIM_PS=fail
    run bash "$PROOF" tenant-after
    [[ "$output" == *"FATAL: "*"running="* ]] || { echo "no FATAL naming the running= reading; the proof said:" >&2; echo "$output" >&2; return 1; }
    [ "$status" -ne 0 ]
    [[ "$output" != *"ok   TRD-440: services, running containers and compose projects unchanged by the tenant-add"* ]]
}

@test "tenant-before: a failing compose config leaves neither an earlier baseline nor a .part behind" {
    printf 'state services=2 running=3\n' > "${POOLED_OUT}/ledger/trd440-before.txt"
    printf 'half written\n' > "${POOLED_OUT}/ledger/trd440-before.txt.part"
    export SHIM_COMPOSE_CONFIG=fail
    run bash "$PROOF" tenant-before
    [ "$status" -ne 0 ]
    [ ! -f "${POOLED_OUT}/ledger/trd440-before.txt" ]
    [ ! -f "${POOLED_OUT}/ledger/trd440-before.txt.part" ]
}

# ── Linux-vs-Docker-Desktop drift (r33g-proofsh) ─────────────────────────────
# Defects a real Linux host hit: MAIL_TRANSPORT never rendered, host-gateway is
# docker0 (not loopback), the ops binds collide with another ops stack, the
# bind-mounted dirs were created root-owned by the daemon, teardown left a stale
# scratch root, aux-up ran --pull never against images that were not local.

# A `uname` that says Linux, in a directory that is put on PATH for the proof's
# own run only (bats itself must keep the real uname): PATH="$LINUX_PATH".
linux_uname() {
    STUBS="${BATS_TEST_TMPDIR}/stubs"; mkdir -p "$STUBS"
    printf '#!/usr/bin/env bash\necho Linux\n' > "${STUBS}/uname"; chmod +x "${STUBS}/uname"
    LINUX_PATH="${STUBS}:${PATH}"
}

skip_if_mail_api_port_taken() {
    if (exec 3<>/dev/tcp/127.0.0.1/8086) 2>/dev/null; then skip "127.0.0.1:8086 is taken on this box"; fi
}

@test "render-env: mail.env carries MAIL_TRANSPORT=stalwart (mandatory, no default; the proof runs its own Stalwart)" {
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qxF 'MAIL_TRANSPORT=stalwart' "${POOLED_OUT}/env/mail.env"
}

@test "render-env: OPS_BIND_IP and OPS_INGEST_BIND_IP default to 127.0.0.1" {
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qxF 'OPS_BIND_IP=127.0.0.1' "${POOLED_OUT}/env/ops.env"
    grep -qxF 'OPS_INGEST_BIND_IP=127.0.0.1' "${POOLED_OUT}/env/ops.env"
}

@test "render-env: PROOF_OPS_BIND_IP moves both ops binds; a non-IPv4 value is a FATAL" {
    PROOF_OPS_BIND_IP=127.0.0.7 run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qxF 'OPS_BIND_IP=127.0.0.7' "${POOLED_OUT}/env/ops.env"
    grep -qxF 'OPS_INGEST_BIND_IP=127.0.0.7' "${POOLED_OUT}/env/ops.env"
    PROOF_OPS_BIND_IP='0.0.0.0; rm -rf /' run bash "$PROOF" render-env
    [ "$status" -ne 0 ]
    [[ "$output" == *"FATAL: PROOF_OPS_BIND_IP"* ]]
}

@test "render-env: without POOLED_CUSTOMER the mail overlay publishes no 587 at all" {
    PROOF_HOST_GATEWAY_IP=172.17.0.1 run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    ! grep -q ':587:587' "${POOLED_OUT}/mail.proof.yml"
}

@test "render-env: POOLED_CUSTOMER with PROOF_HOST_GATEWAY_IP publishes 587 on loopback AND on the gateway" {
    skip_if_mail_api_port_taken
    POOLED_CUSTOMER=1 PROOF_HOST_GATEWAY_IP=172.17.0.1 run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qF '"127.0.0.1:587:587"' "${POOLED_OUT}/mail.proof.yml"
    grep -qF '"172.17.0.1:587:587"' "${POOLED_OUT}/mail.proof.yml"
}

@test "render-env: PROOF_HOST_GATEWAY_IP=127.0.0.1 adds no second 587 line; a non-IPv4 override is a FATAL" {
    skip_if_mail_api_port_taken
    POOLED_CUSTOMER=1 PROOF_HOST_GATEWAY_IP=127.0.0.1 run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    [ "$(grep -c ':587:587' "${POOLED_OUT}/mail.proof.yml")" -eq 1 ]
    POOLED_CUSTOMER=1 PROOF_HOST_GATEWAY_IP='host.docker.internal' run bash "$PROOF" render-env
    [ "$status" -ne 0 ]
    [[ "$output" == *"FATAL: host-gateway address"* ]]
}

@test "render-env: on Linux the gateway is detected from the default bridge" {
    skip_if_mail_api_port_taken
    linux_uname
    export SHIM_BRIDGE_GW=172.17.0.1
    PATH="$LINUX_PATH" POOLED_CUSTOMER=1 run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qF '"172.17.0.1:587:587"' "${POOLED_OUT}/mail.proof.yml"
}

@test "render-env: Docker Desktop adds no gateway line even under a Linux uname (127.0.0.1 works there)" {
    skip_if_mail_api_port_taken
    linux_uname
    export SHIM_BRIDGE_GW=172.17.0.1 SHIM_OS="Docker Desktop"
    PATH="$LINUX_PATH" POOLED_CUSTOMER=1 run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    [ "$(grep -c ':587:587' "${POOLED_OUT}/mail.proof.yml")" -eq 1 ]
}

@test "render-env: Linux with a bridge that cannot be inspected is a FATAL naming the override, never a silent skip" {
    skip_if_mail_api_port_taken
    linux_uname
    PATH="$LINUX_PATH" POOLED_CUSTOMER=1 run bash "$PROOF" render-env
    [ "$status" -ne 0 ]
    [[ "$output" == *"FATAL: cannot detect the docker0 gateway"*"shim: no such network"*"PROOF_HOST_GATEWAY_IP"* ]]   # docker's own stderr is in the message
}

@test "render-env: state.env carries the governance server's credential (TASK-084-a: governance-postgres is not profile-gated and tenant-create's init dies without it)" {
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qxF 'GOVERNANCE_PG_USER=governance' "${POOLED_OUT}/env/state.env"
    grep -qE '^GOVERNANCE_PG_PASSWORD=[0-9a-f]{16,}$' "${POOLED_OUT}/env/state.env"
}

@test "module_pg_keys: the customer render reads the governance pair from the fresh init-secrets render and dies by name without it (TASK-084-a)" {
    local body; body="$(sed -n '/^module_pg_keys() {/,/^}/p' "$PROOF")"
    grep -q 'GOVERNANCE_PG_USER' <<< "$body"
    grep -q 'GOVERNANCE_PG_PASSWORD' <<< "$body"
    grep -qE 'GOVERNANCE_PG_PASSWORD.*(CHANGE_ME|usable)|usable.*GOVERNANCE_PG' <<< "$body"
}

@test "render-env: state.env carries a password for every module server gremion-tenant init writes an admin file for" {
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    local servers id
    servers="$(sed -n 's/^MODULE_SERVERS="\(.*\)"$/\1/p' "${REPO_ROOT}/infra/host/bin/gremion-tenant" | tr -d '\r')"
    [ "$(wc -w <<< "$servers")" -ge 7 ]
    for id in $servers; do
        grep -qE "^${id^^}_PG_PASSWORD=[0-9a-f]{16,}$" "${POOLED_OUT}/env/state.env" || { echo "state.env: no ${id^^}_PG_PASSWORD" >&2; return 1; }
    done
    # the customer render reads the same list from the init-secrets render
    [ "$(grep -c 'for id in BOARD CALENDAR CONTENT FINANCE HANDOVER NEWSLETTER VAULT; do' "$PROOF")" -eq 2 ]
}

@test "render-env: state.env names the dump directory of the app env files (the customer proof reads the dump ledger through it)" {
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    local want; want="$(grep '^GREMION_MIGRATION_DUMP_DIR=' "${POOLED_OUT}/env/app-blue.env")"
    [ -n "$want" ]
    grep -qxF "$want" "${POOLED_OUT}/env/state.env"
}

# the userlist comes from today's gremion-render, whose other steps ask for more
# than the auth password: run it for real, on a copy of the tree
@test "stage_userlist: today's gremion-render accepts the render root prepare gives it, and the tree's legal.env is put back" {
    command -v openssl >/dev/null || skip "openssl not on PATH"
    if [[ "$(uname -s)" == Linux && "$(id -u)" != 0 ]] && ! sudo -n true 2>/dev/null; then skip "needs root or sudo -n to hand the file to gid 70"; fi
    local tree="${BATS_TEST_TMPDIR}/tree"
    mkdir -p "$tree/infra" "$tree/legal"
    cp -R "${REPO_ROOT}/docker" "$tree/docker"
    cp -R "${REPO_ROOT}/infra/host" "$tree/infra/host"
    cp "${REPO_ROOT}/legal/legal.env.example" "$tree/legal/legal.env.example"
    cp "$tree/legal/legal.env.example" "$tree/legal/legal.env"
    rm -f "$tree/docker/pgbouncer/userlist.txt"
    run bash -c 'set -euo pipefail; . "$1"; ROOT="$2"; SROOT="$3"
        bash "$ROOT/docker/keycloak/certs/gen-internal-ca.sh" >/dev/null 2>&1
        stage_userlist deadbeefdeadbeef' _ "$PROOF" "$tree" "${BATS_TEST_TMPDIR}/sroot"
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "$(tr -d '\r' < "$tree/docker/pgbouncer/userlist.txt")" = '"pgbouncer_auth" "deadbeefdeadbeef"' ]
    cmp "$tree/legal/legal.env" "$tree/legal/legal.env.example"
}

@test "stage_userlist: a render that fails after writing the userlist leaves none behind, so the next prepare renders again" {
    local tree="${BATS_TEST_TMPDIR}/tree"
    mkdir -p "$tree/infra/host/bin" "$tree/legal" "$tree/docker/pgbouncer"
    cp "${REPO_ROOT}/legal/legal.env.example" "$tree/legal/legal.env.example"
    cp "$tree/legal/legal.env.example" "$tree/legal/legal.env"
    printf '#!/usr/bin/env bash\necho written > "$2/docker/pgbouncer/userlist.txt"\necho changed > "$2/legal/legal.env"\nexit 2\n' \
        > "$tree/infra/host/bin/gremion-render"
    run bash -c 'set -euo pipefail; . "$1"; ROOT="$2"; SROOT="$3"
        stage_userlist deadbeefdeadbeef' _ "$PROOF" "$tree" "${BATS_TEST_TMPDIR}/sroot"
    [ "$status" -ne 0 ]
    [[ "$output" == *"gremion-render could not write the pgbouncer userlist"* ]]
    [ ! -e "$tree/docker/pgbouncer/userlist.txt" ]
    cmp "$tree/legal/legal.env" "$tree/legal/legal.env.example"
}

@test "precreate_bind_dirs: as root on Linux the dump directory and etc/secrets go to uid 1000, the host's deploy user" {
    local bin="${BATS_TEST_TMPDIR}/rootbin" log="${BATS_TEST_TMPDIR}/chown.log" sroot="${BATS_TEST_TMPDIR}/sroot"
    mkdir -p "$bin"
    printf '#!/usr/bin/env bash\necho Linux\n' > "$bin/uname"
    printf '#!/usr/bin/env bash\necho 0\n' > "$bin/id"
    printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$@" > "%s"\n' "$log" > "$bin/chown"
    chmod +x "$bin/uname" "$bin/id" "$bin/chown"
    run env "PATH=${bin}:${PATH}" bash -c 'set -euo pipefail; . "$1"; SROOT="$2"; precreate_bind_dirs' _ "$PROOF" "$sroot"
    [ "$status" -eq 0 ]
    [ "$(cat "$log")" = "$(printf '1000:1000\n%s\n%s' "$sroot/migration-dumps" "$sroot/etc/secrets")" ]
    # the compose file declares the same owner to tenant-create
    grep -q 'GREMION_MIGRATION_DUMP_OWNER_UID: "1000"' "${REPO_ROOT}/docker-compose.app.yml"
}

@test "precreate_bind_dirs: the app's bind sources exist, owned by the invoking user, before any container" {
    export SROOT="${BATS_TEST_TMPDIR}/sroot"
    run bash -c 'set -euo pipefail; . "$1"; SROOT="$2"; precreate_bind_dirs' _ "$PROOF" "$SROOT"
    [ "$status" -eq 0 ]
    local d
    for d in etc/secrets/control-panel etc/secrets/tenant-create etc/secrets/governance data/module-exports etc/edge; do
        [ -d "${SROOT}/${d}" ] || { echo "missing ${d}" >&2; return 1; }
        [ -O "${SROOT}/${d}" ] || { echo "${d} not owned by the invoking user" >&2; return 1; }
    done
}

@test "precreate_bind_dirs: every etc/secrets or data/ bind source docker-compose.app.yml names is pre-created" {
    local want src
    want="$(sed -n 's#.*GREMION_ROOT:-/opt/gremion}/\(etc/secrets/[a-z-]*\|data/[a-z-]*\)[:/].*#\1#p' "${REPO_ROOT}/docker-compose.app.yml" | tr -d '\r' | sort -u)"
    [ -n "$want" ]
    for src in $want; do
        grep -qF "/${src}\"" "$PROOF" || { echo "prepare does not pre-create ${src}" >&2; return 1; }
    done
}

@test "scratch_rm: removes a tree under .scratch/**/<STACK>/ and nothing else" {
    local s="t040-shim-rm-$$"
    IN_REPO_OUT="${REPO_ROOT}/.scratch/pooled-stack-proof/${s}"
    local t="${IN_REPO_OUT}/root"
    mkdir -p "$t/etc/secrets/tenant-create"; echo s > "$t/etc/secrets/tenant-create/secret"
    run bash -c 'set -euo pipefail; . "$1"; STACK="$3"; scratch_rm "$2"; echo "RED=$RED"' _ "$PROOF" "$t" "$s"
    [ "$status" -eq 0 ]
    [[ "$output" == *"RED=0"* ]]
    [ ! -e "$t" ]
}

@test "scratch_rm: a path outside .scratch is REFUSED -- left in place, RED, nothing deleted" {
    local t="${BATS_TEST_TMPDIR}/t040-shim/root"
    mkdir -p "$t"; echo keep > "$t/keep"
    run bash -c 'set -uo pipefail; . "$1"; STACK=t040-shim; rc=0; scratch_rm "$2" || rc=$?; echo "rc=$rc RED=$RED"' _ "$PROOF" "$t"
    [[ "$output" == *"refusing"*"outside"* ]]
    [[ "$output" == *"rc=1 RED=1"* ]]
    [ -f "$t/keep" ]
}

@test "scratch_rm: .. traversal, the empty string and a .scratch path without the STACK component are all refused" {
    local s="t040-shim-tr-$$"
    IN_REPO_OUT="${REPO_ROOT}/.scratch/pooled-stack-proof/${s}"
    IN_REPO_OTHER="${REPO_ROOT}/.scratch/other-$$"
    mkdir -p "$IN_REPO_OUT" "$IN_REPO_OTHER"
    local trav="${IN_REPO_OUT}/../../../.."   # climbs out of .scratch
    run bash -c 'set -uo pipefail; . "$1"; STACK="$2"
        r=0; scratch_rm "$3" || r=$?; echo "trav=$r"
        r=0; scratch_rm "" || r=$?; echo "empty=$r"; r=0; scratch_rm "$4" || r=$?; echo "nostack=$r"' \
        _ "$PROOF" "$s" "$trav" "$IN_REPO_OTHER"
    [[ "$output" == *"trav=1"* && "$output" == *"empty=1"* && "$output" == *"nostack=1"* ]]
    [ -d "$IN_REPO_OTHER" ]
    [ -d "$IN_REPO_OUT" ]
}

@test "scratch_rm: a symlink under .scratch pointing outside is refused and its target survives" {
    local s="t040-shim-ln-$$"
    IN_REPO_OUT="${REPO_ROOT}/.scratch/pooled-stack-proof/${s}"
    mkdir -p "$IN_REPO_OUT"
    local victim="${BATS_TEST_TMPDIR}/victim"; mkdir -p "$victim"; echo keep > "$victim/keep"
    ln -s "$victim" "${IN_REPO_OUT}/link" 2>/dev/null && [ -L "${IN_REPO_OUT}/link" ] || skip "no real symlinks here"
    run bash -c 'set -uo pipefail; . "$1"; STACK="$2"; r=0; scratch_rm "$3" || r=$?; echo "link=$r"' _ "$PROOF" "$s" "${IN_REPO_OUT}/link"
    [[ "$output" == *"link=1"* ]]
    [ -f "$victim/keep" ]
}

@test "scratch_rm: a path that does not exist is a no-op, not a failure" {
    run bash -c 'set -uo pipefail; . "$1"; STACK=t040-shim; rc=0; scratch_rm "$2" || rc=$?; echo "rc=$rc RED=$RED"' _ "$PROOF" "${REPO_ROOT}/.scratch/pooled-stack-proof/t040-shim-never/root"
    [[ "$output" == *"rc=0 RED=0"* ]]
}

@test "perm_hint: prints the run-as-root hint for a non-writable path as a non-root Linux user, nothing otherwise" {
    linux_uname
    printf '#!/usr/bin/env bash\necho 1000\n' > "${STUBS}/id"; chmod +x "${STUBS}/id"
    local ro="${BATS_TEST_TMPDIR}/ro"; mkdir -p "$ro"; chmod 555 "$ro"
    [ ! -w "$ro" ] || { chmod 755 "$ro"; skip "directory permissions are not enforced here"; }
    PATH="$LINUX_PATH" run bash -c 'set -euo pipefail; . "$1"; perm_hint "$2/sub"' _ "$PROOF" "$ro"
    chmod 755 "$ro"
    [[ "$output" == *"runs as root, like production"* && "$output" == *"sudo -E"* ]]
    PATH="$LINUX_PATH" run bash -c 'set -euo pipefail; . "$1"; perm_hint "$2"' _ "$PROOF" "$BATS_TEST_TMPDIR"      # writable: no hint
    [ -z "$output" ]
    printf '#!/usr/bin/env bash\necho 0\n' > "${STUBS}/id"                  # root: no hint
    PATH="$LINUX_PATH" run bash -c 'set -euo pipefail; . "$1"; perm_hint "$2/sub"' _ "$PROOF" "$ro"
    [ -z "$output" ]
}

@test "aux-up: a failed compose pull is RED and neither project is started" {
    export POOLED_AUX_SETTLE=0 SHIM_PULL=fail
    run bash "$PROOF" aux-up
    [ "$status" -eq 1 ]
    [[ "$output" == *"FAIL ops: compose pull failed"* ]]
    [[ "$output" == *"shim-pull-error"* ]]
    ! grep -qE 'compose .* up( |$)' "${SHIM_DIR}/calls.log"
}

@test "aux-up: pulls the ops and the mail project BEFORE bringing either up (positive control for the pull guard)" {
    export POOLED_AUX_SETTLE=0
    run bash "$PROOF" aux-up
    [ "$status" -eq 0 ]
    local log; log="$(grep -E 'compose .* (pull|up)( |$)' "${SHIM_DIR}/calls.log" | sed -E 's#.*/(ops|mail)\.env (pull|up).*#\1 \2#' | tr -d '\r')"
    [ "$log" = "$(printf 'ops pull\nmail pull\nops up\nmail up')" ] || { echo "order was: $log" >&2; return 1; }
}


# ── teardown (house review of r33g-proofsh) ──────────────────────────────────

@test "teardown: a supported POOLED_OUT outside .scratch is left in place with an info line, not RED" {
    mkdir -p "${POOLED_OUT}/root/etc"; echo keep > "${POOLED_OUT}/root/etc/keep"
    run bash "$PROOF" teardown
    [ "$status" -eq 0 ]
    [[ "$output" == *"leaving ${POOLED_OUT}/root in place"* ]]
    [[ "$output" != *"FAIL"* ]]
    [[ "$output" == *"[pooled-proof] GREEN"* ]]
    grep -q 'phases \[teardown\] RED=0' "${POOLED_OUT}/ledger/run.log"
    [ -f "${POOLED_OUT}/root/etc/keep" ]
}

@test "teardown: the customer proof's root/ and secrets/ go (for t043-<sha8>, PROOF_STACK and the pooled STACK), its ledger/ stays" {
    local sfx="shim-cp-$$" c
    export POOLED_STACK="t040-${sfx}" SHIM_STACK="t040-${sfx}"
    export POOLED_OUT="${REPO_ROOT}/.scratch/pooled-stack-proof/t040-${sfx}"
    IN_REPO_OUT="$POOLED_OUT"
    CP_DIR="${REPO_ROOT}/.scratch/customer-provision-proof"
    CP_CLEAN=("t043-${sfx}" "t040-${sfx}" "t043-custom-${sfx}")
    mkdir -p "${POOLED_OUT}/ledger" "${POOLED_OUT}/root/etc/secrets/tenant-create"
    for c in "${CP_CLEAN[@]}"; do
        mkdir -p "${CP_DIR}/${c}/root/etc" "${CP_DIR}/${c}/secrets" "${CP_DIR}/${c}/ledger"
        echo s > "${CP_DIR}/${c}/secrets/operator-totp"; echo e > "${CP_DIR}/${c}/ledger/evidence"
    done
    PROOF_STACK="t043-custom-${sfx}" run bash "$PROOF" teardown
    [ "$status" -eq 0 ]
    for c in "${CP_CLEAN[@]}"; do
        [ ! -e "${CP_DIR}/${c}/root" ] || { echo "${c}/root survived" >&2; return 1; }
        [ ! -e "${CP_DIR}/${c}/secrets" ] || { echo "${c}/secrets survived" >&2; return 1; }
        [ -f "${CP_DIR}/${c}/ledger/evidence" ] || { echo "${c}/ledger was deleted" >&2; return 1; }
    done
    [ ! -e "${POOLED_OUT}/root" ]
}

# 'all' runs teardown as its last phase BEFORE the verdict (house review MEDIUM 3):
# from the EXIT trap alone it ran after "GREEN" was printed and run.log written,
# so a teardown failure was invisible and the exit stayed 0. ALL_PHASES is
# emptied so only the teardown (and the verdict) are exercised.
all_in_repo() {
    local sfx="shim-all-$$"
    export POOLED_STACK="t040-${sfx}" SHIM_STACK="t040-${sfx}"
    export POOLED_OUT="${REPO_ROOT}/.scratch/pooled-stack-proof/t040-${sfx}"
    IN_REPO_OUT="$POOLED_OUT"
    mkdir -p "${POOLED_OUT}/ledger" "${POOLED_OUT}/root/etc"
}

@test "all: positive control -- teardown runs once, before the verdict, and the run is GREEN" {
    all_in_repo
    run bash -c 'set -euo pipefail; . "$1"; ALL_PHASES=(); main all' _ "$PROOF"
    [ "$status" -eq 0 ]
    [[ "$output" == *"[pooled-proof] GREEN"* ]]
    [ "$(grep -c 'teardown: no container, network or volume' <<< "$output")" -eq 1 ]
    grep -q 'phases \[all\] RED=0' "${POOLED_OUT}/ledger/run.log"
    [ ! -e "${POOLED_OUT}/root" ]
}

@test "all: a scratch_rm that fails in teardown makes the run RED (verdict, run.log and exit), teardown not repeated by the trap" {
    all_in_repo
    run bash -c 'set -euo pipefail; . "$1"; ALL_PHASES=(); scratch_rm() { bad "forced scratch_rm failure"; return 1; }; main all' _ "$PROOF"
    [ "$status" -eq 1 ]
    [[ "$output" == *"FAIL forced scratch_rm failure"* ]]
    [[ "$output" == *"[pooled-proof] RED"* ]]
    [[ "$output" != *"[pooled-proof] GREEN"* ]]
    grep -q 'phases \[all\] RED=1' "${POOLED_OUT}/ledger/run.log"
    [ "$(grep -c 'teardown: no container, network or volume' <<< "$output")" -eq 1 ]
}

@test "all: a run that aborts before its teardown phase is still torn down once, by the EXIT trap" {
    all_in_repo
    run bash -c 'set -euo pipefail; . "$1"; ALL_PHASES=("no-such-phase"); main all' _ "$PROOF"
    [ "$status" -eq 2 ]
    [[ "$output" == *"FATAL: unknown phase 'no-such-phase'"* ]]
    [ "$(grep -c 'teardown: no container, network or volume' <<< "$output")" -eq 1 ]
    [ ! -e "${POOLED_OUT}/root" ]
}

# ── #50: the images are this sha's and the proof builds them; HEAD is pinned ──
# A fixed t040-proof tag and no build silently reused an earlier sha's images;
# a plain `compose build` skipped the profile-gated gremion-migrate; a HEAD
# moved mid-run renamed the ledger and staled the gate evidence.

# fake_git <sha40>: a git on PATH whose HEAD is <sha40> (move_head changes it).
fake_git() {
    export FAKE_GIT_HEAD="${BATS_TEST_TMPDIR}/fake-head"
    cat > "${BATS_TEST_TMPDIR}/bin/git" <<'EOF'
#!/usr/bin/env bash
short=0 head=0
for a in "$@"; do case "$a" in --short=8) short=1 ;; HEAD) head=1 ;; esac; done
(( head )) || { echo "fake git: unhandled: $*" >&2; exit 1; }
h="$(cat "$FAKE_GIT_HEAD")"; (( short )) && h="${h:0:8}"
echo "$h"
EOF
    chmod +x "${BATS_TEST_TMPDIR}/bin/git"
    printf '%s\n' "$1" > "$FAKE_GIT_HEAD"
    unset POOLED_NO_HEAD_PIN
}
move_head() { printf '%s\n' "$1" > "$FAKE_GIT_HEAD"; }
SHA_A=aaaaaaaa11111111111111111111111111111111
SHA_B=bbbbbbbb22222222222222222222222222222222

@test "render-env: the default image tag is the stack's own (sha-scoped), never a fixed t040-proof (#50 item 1)" {
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    local f
    for f in state app-blue app-green; do
        grep -qx 'IMAGE_TAG=t040-shim' "${POOLED_OUT}/env/${f}.env" || { grep '^IMAGE_TAG=' "${POOLED_OUT}/env/${f}.env" >&2; return 1; }
    done
    ! grep -q 't040-proof' "$PROOF"
}

@test "render-env: POOLED_IMAGE_TAG still names prebuilt images (positive control for the default)" {
    POOLED_IMAGE_TAG=prebuilt-x run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qx 'IMAGE_TAG=prebuilt-x' "${POOLED_OUT}/env/app-blue.env"
}

@test "build: the app project is built with --profile '*' (gremion-migrate is profile-gated), the state project too (#50 items 1, 2)" {
    fake_git "$SHA_A"
    run bash "$PROOF" render-env build
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    grep -qE 'app-blue\.env --profile \* build( |$)' "${SHIM_DIR}/calls.log"
    grep -qE 'state\.env build( |$)' "${SHIM_DIR}/calls.log"
    [[ "$output" == *"ok   build: "*":t040-shim"* ]]
    # the record names the tag AND the pinned commit
    [ "$(cat "${POOLED_OUT}/.build-ok")" = "t040-shim ${SHA_A}" ]
}

@test "build: a failed compose build is a FATAL naming the project, and no build is recorded" {
    export SHIM_BUILD=fail
    run bash "$PROOF" render-env build
    [ "$status" -eq 2 ]
    [[ "$output" == *"FATAL: compose build of t040-shim-"*"failed"* ]]
    [[ "$output" == *"shim-build-error"* ]]
    [ ! -e "${POOLED_OUT}/.build-ok" ]
}

@test "state-up and app-up refuse to start images the build phase did not build at this tag" {
    : > "${POOLED_OUT}/.names-ok"
    run bash "$PROOF" app-up blue
    [ "$status" -eq 2 ]
    [[ "$output" == *"FATAL: no build of :t040-shim at the pinned commit recorded: run the build phase first"* ]]
    run bash "$PROOF" state-up
    [ "$status" -eq 2 ]
    [[ "$output" == *"run the build phase first"* ]]
    # a build of ANOTHER tag does not count
    echo t040-other > "${POOLED_OUT}/.build-ok"
    run bash "$PROOF" app-up blue
    [[ "$output" == *"run the build phase first"* ]]
    ! grep -qE 'compose .* (run|up)( |$)' "${SHIM_DIR}/calls.log" 2>/dev/null
}

@test "app-up: an explicit POOLED_IMAGE_TAG (prebuilt images) is not held to the build record" {
    POOLED_IMAGE_TAG=prebuilt-x run bash "$PROOF" app-up blue
    # it went on to migrate (positive), and was not stopped by the build record
    grep -qE 'app-blue\.env run --rm --pull never migrate' "${SHIM_DIR}/calls.log"
    [[ "$output" != *"run the build phase first"* ]]
}

@test "a build of an earlier commit under the same (named-stack) tag is refused; a new render forgets the old build" {
    fake_git "$SHA_A"
    run bash "$PROOF" render-env build
    [ "$status" -eq 0 ]
    local rec; rec="$(cat "${POOLED_OUT}/.build-ok")"
    move_head "$SHA_B"
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    [ ! -e "${POOLED_OUT}/.build-ok" ]
    # A's own build record put back (as a render that forgot to clear it would
    # leave it): the same tag, but not this commit's build
    printf '%s
' "$rec" > "${POOLED_OUT}/.build-ok"
    run bash "$PROOF" app-up blue
    [ "$status" -eq 2 ]
    [[ "$output" == *"no build of :t040-shim at the pinned commit recorded"* ]]
}

@test "render-env: an unreadable HEAD is a FATAL (the run could not be pinned); POOLED_NO_HEAD_PIN=1 runs it unpinned, loudly" {
    printf '#!/usr/bin/env bash\necho "fatal: not a git repository" >&2; exit 128\n' > "${BATS_TEST_TMPDIR}/bin/git"
    chmod +x "${BATS_TEST_TMPDIR}/bin/git"
    POOLED_NO_HEAD_PIN=0 run bash "$PROOF" render-env
    [ "$status" -eq 2 ]
    [[ "$output" == *"FATAL: cannot read HEAD of "*"the run cannot be pinned"* ]]
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    [[ "$output" == *"POOLED_NO_HEAD_PIN=1: this run is NOT pinned"* ]]
}

@test "all: build runs right after prepare, before anything is brought up" {
    run bash -c 'set -euo pipefail; . "$1"; printf "%s\n" "${ALL_PHASES[@]}"' _ "$PROOF"
    [ "$status" -eq 0 ]
    [ "$(sed -n 1p <<< "$output")" = prepare ]
    [ "$(sed -n 2p <<< "$output")" = build ]
}

@test "render-env records the HEAD the run starts at (PROOF_HEAD_SHA in state.env, #50)" {
    fake_git "$SHA_A"
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    grep -qx "PROOF_HEAD_SHA=${SHA_A}" "${POOLED_OUT}/env/state.env"
}

@test "a phase after HEAD moved since prepare is a FATAL naming both shas, and does nothing" {
    fake_git "$SHA_A"
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    move_head "$SHA_B"
    run bash "$PROOF" names
    [ "$status" -eq 2 ]
    [[ "$output" == *"FATAL: HEAD moved"*"${SHA_A:0:12}"*"${SHA_B:0:12}"* ]]
    [ ! -e "${POOLED_OUT}/.names-ok" ]
}

@test "an unmoved HEAD passes the pin (positive control for the HEAD guard)" {
    fake_git "$SHA_A"
    run bash "$PROOF" render-env names
    [ "$status" -eq 0 ]
    [[ "$output" != *"HEAD moved"* ]]
    [ -f "${POOLED_OUT}/.names-ok" ]
}

@test "teardown is not refused after a HEAD move (the scratch stack must still go)" {
    fake_git "$SHA_A"
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ]
    move_head "$SHA_B"
    run bash "$PROOF" teardown
    [ "$status" -eq 0 ]
    [[ "$output" != *"HEAD moved"* ]]
}

@test "derived stack name: a phase after a HEAD move is refused by the prepare pin, never run as a new t040-<sha8>" {
    unset POOLED_STACK POOLED_OUT
    export POOLED_PIN_DIR="${BATS_TEST_TMPDIR}/pin"
    local a8; a8="$(printf '%08x' "$$")"
    local sha="${a8}11111111111111111111111111111111"
    export SHIM_STACK="t040-${a8}"
    IN_REPO_OUT="${REPO_ROOT}/.scratch/pooled-stack-proof/t040-${a8}"
    IN_REPO_OTHER="${REPO_ROOT}/.scratch/pooled-stack-proof/t040-${SHA_B:0:8}"
    fake_git "$sha"
    run bash "$PROOF" render-env
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "$(cat "${POOLED_PIN_DIR}/head")" = "t040-${a8} ${sha}" ]
    move_head "$SHA_B"
    run bash "$PROOF" names
    [ "$status" -eq 2 ]
    [[ "$output" == *"FATAL: HEAD moved"*"t040-${a8}"*"${SHA_B:0:12}"* ]]
    [ ! -e "$IN_REPO_OTHER" ]
}

@test "teardown: the customer proof's stack named after the pinned sha (t043-<PROOF_HEAD_SHA 8>) loses root/ and secrets/ too" {
    local sfx="shim-pin-$$" p8; p8="$(printf '%08x' "$(( $$ + 7 ))")"
    export POOLED_STACK="t040-${sfx}" SHIM_STACK="t040-${sfx}"
    export POOLED_OUT="${REPO_ROOT}/.scratch/pooled-stack-proof/t040-${sfx}"
    IN_REPO_OUT="$POOLED_OUT"
    CP_DIR="${REPO_ROOT}/.scratch/customer-provision-proof"
    CP_CLEAN=("t043-${p8}")
    mkdir -p "${POOLED_OUT}/env" "${CP_DIR}/t043-${p8}/root" "${CP_DIR}/t043-${p8}/secrets" "${CP_DIR}/t043-${p8}/ledger"
    printf 'PROOF_HEAD_SHA=%s11111111111111111111111111111111\n' "$p8" > "${POOLED_OUT}/env/state.env"
    echo e > "${CP_DIR}/t043-${p8}/ledger/evidence"
    run bash "$PROOF" teardown
    [ "$status" -eq 0 ]
    [ -f "${CP_DIR}/t043-${p8}/ledger/evidence" ]
    [ ! -e "${CP_DIR}/t043-${p8}/root" ]
    [ ! -e "${CP_DIR}/t043-${p8}/secrets" ]
}

teardown() {
    [[ -z "${IN_REPO_OUT:-}" ]] || rm -rf "$IN_REPO_OUT"
    [[ -z "${IN_REPO_OTHER:-}" ]] || rm -rf "$IN_REPO_OTHER"
    # only the directories this test made under the shared customer-provision-proof dir
    local c
    for c in ${CP_CLEAN[@]+"${CP_CLEAN[@]}"}; do [[ -z "${CP_DIR:-}" || -z "$c" ]] || rm -rf "${CP_DIR}/${c}"; done
}
