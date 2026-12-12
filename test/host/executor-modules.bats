#!/usr/bin/env bats
# Tests for the TRD-044 module and reconcile handlers (infra/host/lib/executor/
# handlers/enable_module.sh, disable_module.sh, record_dpia.sh, reconcile.sh) and
# the customer_* library functions they call. Unit only: the tenant-create
# one-shot (tc), the mail front and the TRD-440 fingerprint are stubs that
# record what the handler TRIED to do, in order.
# Run: bats test/host/executor-modules.bats

load 'test_helper/host'

REQ='0192f0c4-aaaa-7000-8000-00000000000d'
OPERATOR='8d6b9c7e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'

setup() {
    setup_host_root
    WORK="${GREMION_ROOT}/work"
    mkdir -p "$WORK"
    ORDER="${GREMION_ROOT}/order.log"
    : > "$ORDER"
    export ORDER GREMION_ROOT
    echo blue > "${GREMION_ROOT}/runtime/active-colour"
    echo 'fp-A' > "${GREMION_ROOT}/fingerprint"
    cat > "${GREMION_ROOT}/stubs.sh" <<'STUB'
ROOT="$GREMION_ROOT"
active_colour() { COLOUR=blue; }
container_fingerprint() { cat "${GREMION_ROOT}/fingerprint"; }
mail_realm_smtp() { printf 'mail %s\n' "$*" >> "$ORDER"; [ ! -f "${GREMION_ROOT}/mail-fails" ]; }
mail_sender_args() { MAIL_SENDER_ARGS=(); }
# the control registry's primary host of the customer (customer_registered_host reads it from postgres):
# the file registered-host says where the customer lives, the switches say the registry has no row or cannot be read
customer_registered_host() {
    printf 'registered-host %s\n' "$1" >> "${GREMION_ROOT}/host-reads.log"
    [ ! -f "${GREMION_ROOT}/registry-no-row" ] || return 4
    [ ! -f "${GREMION_ROOT}/registry-fails" ] || { echo "the registered host could not be read" >&2; exit 1; }
    cat "${GREMION_ROOT}/registered-host" 2>/dev/null || printf 'rat.pilot.example'
}
tc() {
    printf 'tc %s\n' "$*" >> "$ORDER"
    # keep what a --dpia-json file said at the moment of the call (the workdir is removed after the run)
    local prev="" a
    for a in "$@"; do
        # the argv carries the CONTAINER path; the file is what the mount names (-v <host>:/run/gremion/dpia.json:ro)
        [ "$prev" != "--dpia-json" ] || cp "${TC_MOUNT[1]%:/run/gremion/dpia.json:ro}" "${GREMION_ROOT}/dpia-seen.json"
        prev="$a"
    done
    if [ "$1" = reconcile ]; then
        if [ "${2:-}" = "--verify-only" ]; then
            echo '[tenant-create] reconcile realm "alpha-rat" - verify-only'
            [ ! -f "${GREMION_ROOT}/verify-crash" ] || { echo 'Error: cannot connect to the database'; return 3; }
            [ ! -f "${GREMION_ROOT}/drift" ] || { echo 'FAIL smtp-server: repair: host'; return 1; }
            [ ! -f "${GREMION_ROOT}/still-drift" ] || { echo 'FAIL smtp-server: repair: host'; return 1; }
            return 0
        fi
        [ ! -f "${GREMION_ROOT}/reconcile-crash" ] || return 3
        if [ -f "${GREMION_ROOT}/drift" ]; then
            echo '{"ok":false,"repairHost":["smtp-server"]}'
            rm -f "${GREMION_ROOT}/drift"
            return 1
        fi
        echo '{"ok":true,"repairHost":[]}'
        return 0
    fi
    [ ! -f "${GREMION_ROOT}/fail-$1" ] || return 1
    [ ! -f "${GREMION_ROOT}/drift-$1" ] || echo 'fp-B' > "${GREMION_ROOT}/fingerprint"
    return 0
}
STUB
    SRC="${HOST_SRC}/lib"
}

teardown() {
    teardown_host_root
}

# drive <handler function> [slug] — the handler the way the executor runs it.
drive() {
    run bash -c '
        set -euo pipefail
        . "$1/common.sh"; . "$1/customer-ops.sh"
        for h in enable_module disable_module record_dpia reconcile; do . "$1/executor/handlers/${h}.sh"; done
        . "$2/stubs.sh"
        ( set -e; "$3" "$4" "$6" "$7" "$5/args.json" "$5" ) 2>&1
    ' _ "$SRC" "$GREMION_ROOT" "$1" "$REQ" "$WORK" "${2:-alpha-rat}" "$OPERATOR"
}
order() { cat "$ORDER"; }

enable_args() { jq -nc '{slug:"alpha-rat", module:"votes", dpia:{requiresDpia:"no", reasonCodes:["operator_decision"], documentRef:"TOM-3"}}' > "${WORK}/args.json"; }

# ---------------------------------------------------------------------------

@test "the four kinds are registered, and the handler files are strict-mode-free libraries" {
    run bash -c '
        set -euo pipefail
        . "$1/common.sh"; . "$1/customer-ops.sh"; . "$1/executor/registry.sh"
        [ "$(handler_for enable_module)" = handle_enable_module ]
        [ "$(handler_for disable_module)" = handle_disable_module ]
        [ "$(handler_for record_dpia)" = handle_record_dpia ]
        [ "$(handler_for reconcile)" = handle_reconcile ]
    ' _ "$SRC"
    [ "$status" -eq 0 ]
    for h in enable_module disable_module record_dpia reconcile; do
        assert_absent '^set -e' "${SRC}/executor/handlers/${h}.sh" 'strict mode in a sourced handler'
    done
}

@test "enable_module: the container verb with the DPIA decision as a 0600 file" {
    enable_args
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc enable-module alpha-rat votes --operator ${OPERATOR} --dpia-json /run/gremion/dpia.json" ]
    [ "${#lines[@]}" -eq 1 ]
    [ "$(jq -c . "${GREMION_ROOT}/dpia-seen.json")" = '{"requiresDpia":"no","reasonCodes":["operator_decision"],"documentRef":"TOM-3"}' ]
    [ "$(stat -c %a "${WORK}/dpia.json")" = 600 ]
}

# drive_real_tc <handler> -- like drive, but through the REAL tc() and the docker
# shim (test/host/fixtures/executor/docker-shim): what the handler hands to
# `docker compose run tenant-create` (argv and mounts) is what is asserted.
drive_real_tc() {
    printf 'STACK=guardstack
COLOUR=blue
TENANT_SECRETS_DIR=%s/tenant-secrets
' "$GREMION_ROOT" > "${GREMION_ROOT}/etc/env/app-blue.env"
    shim docker "exec bash '${HOST_TEST_DIR}/fixtures/executor/docker-shim' \"\$@\""
    mkdir -p "${GREMION_ROOT}/current"
    run bash -c '
        set -euo pipefail
        export GREMION_RELEASE_DIR="$2/current"
        . "$1/common.sh"; . "$1/customer-ops.sh"
        for h in enable_module; do . "$1/executor/handlers/${h}.sh"; done
        setup_paths
        active_colour() { COLOUR=blue; }
        container_fingerprint() { cat "${GREMION_ROOT}/fingerprint"; }
        ( set -e; "$3" "$4" "$6" "$7" "$5/args.json" "$5" ) 2>&1
    ' _ "$SRC" "$GREMION_ROOT" "$1" "$REQ" "$WORK" "${2:-alpha-rat}" "$OPERATOR"
}

@test "enable_module: through the real tc() the DPIA file is MOUNTED and the container-side path is in argv (not the host path)" {
    enable_args
    drive_real_tc handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    assert_present 'tenant-create enable-module alpha-rat votes --operator '"${OPERATOR}"' --dpia-json /run/gremion/dpia\.json' "${GREMION_ROOT}/tc-argv.log"
    assert_absent "--dpia-json ${WORK}" "${GREMION_ROOT}/tc-argv.log" 'the host path must not reach the container'
    # the shim saw a -v <host>:/run/gremion/dpia.json:ro and read the decision through it
    [ "$(sed -n 2p "${GREMION_ROOT}/dpia-seen" | jq -c .)" = '{"requiresDpia":"no","reasonCodes":["operator_decision"],"documentRef":"TOM-3"}' ]
}

@test "enable_module without a decision mounts nothing for it" {
    jq -nc '{slug:"alpha-rat", module:"votes", dpia:null}' > "${WORK}/args.json"
    drive_real_tc handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    assert_absent 'dpia' "${GREMION_ROOT}/tc-argv.log" 'no decision was carried'
}

@test "enable_module without a carried decision passes no --dpia-json (the recorded one is used by the gate)" {
    jq -nc '{slug:"alpha-rat", module:"votes", dpia:null}' > "${WORK}/args.json"
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc enable-module alpha-rat votes --operator ${OPERATOR}" ]
    assert_absent 'dpia-json' "$ORDER" 'no decision was carried'
}

@test "enable_module: a refusal of the container verb fails the request; a container set that moved fails it (TRD-440)" {
    enable_args
    touch "${GREMION_ROOT}/fail-enable-module"
    drive handle_enable_module
    [ "$status" -ne 0 ]
    [[ "$output" == *"enable of votes for alpha-rat failed in the container"* ]]
    rm "${GREMION_ROOT}/fail-enable-module"
    touch "${GREMION_ROOT}/drift-enable-module"
    drive handle_enable_module
    [ "$status" -ne 0 ]
    [[ "$output" == *"TRD-440"* ]]
}

@test "enable_module is idempotent: a rerun runs the same verb and succeeds" {
    enable_args
    drive handle_enable_module
    [ "$status" -eq 0 ]
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(grep -c '^tc enable-module' "$ORDER")" -eq 2 ]
}

@test "disable_module: only the container verb, fingerprint around it; no router or mail step" {
    jq -nc '{slug:"alpha-rat", module:"votes"}' > "${WORK}/args.json"
    drive handle_disable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc disable-module alpha-rat votes --operator ${OPERATOR}" ]
    [ "${#lines[@]}" -eq 1 ]
    assert_absent 'render-router|mail|suspend' "$ORDER" 'disable touches the module only'
}

@test "disable_module reports the database as blocked until the Karenz ends, not dropped" {
    jq -nc '{slug:"alpha-rat", module:"votes"}' > "${WORK}/args.json"
    drive handle_disable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [[ "$output" == *"disabled for alpha-rat (exported, database blocked until the Karenz ends"* ]]
    [[ "$output" != *"before it was dropped"* ]]
    assert_absent 'only then dropped' "${SRC}/executor/handlers/disable_module.sh" 'the handler header no longer promises an immediate drop'
    assert_absent 'before it was dropped' "${SRC}/customer-ops.sh" 'the success line no longer promises an immediate drop'
}

@test "disable_module: a failing verb (no export volume, export failed) fails the request; drift fails it (TRD-440)" {
    jq -nc '{slug:"alpha-rat", module:"votes"}' > "${WORK}/args.json"
    touch "${GREMION_ROOT}/fail-disable-module"
    drive handle_disable_module
    [ "$status" -ne 0 ]
    [[ "$output" == *"disable of votes for alpha-rat failed in the container"* ]]
    rm "${GREMION_ROOT}/fail-disable-module"
    touch "${GREMION_ROOT}/drift-disable-module"
    drive handle_disable_module
    [ "$status" -ne 0 ]
    [[ "$output" == *"TRD-440"* ]]
}

@test "enable_module forwards --actor-kind person when the verified args say so" {
    jq -nc '{slug:"alpha-rat", module:"votes", dpia:null, actorKind:"person"}' > "${WORK}/args.json"
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc enable-module alpha-rat votes --operator ${OPERATOR} --actor-kind person" ]
    [ "${#lines[@]}" -eq 1 ]
}

@test "enable_module keeps --actor-kind person in front of --dpia-json, and an operator request (no actorKind in the args) keeps the old argv" {
    jq -nc '{slug:"alpha-rat", module:"votes", dpia:{requiresDpia:"no", reasonCodes:["council_decision"], documentRef:"TOM-3"}, actorKind:"person"}' > "${WORK}/args.json"
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc enable-module alpha-rat votes --operator ${OPERATOR} --actor-kind person --dpia-json /run/gremion/dpia.json" ]
    : > "$ORDER"
    enable_args
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc enable-module alpha-rat votes --operator ${OPERATOR} --dpia-json /run/gremion/dpia.json" ]
    assert_absent 'actor-kind' "$ORDER" 'an operator request keeps the argv byte-identical to before'
}

@test "enable_module: an actorKind in the verified args that is neither operator nor person fails before the verb runs" {
    jq -nc '{slug:"alpha-rat", module:"votes", dpia:null, actorKind:"system"}' > "${WORK}/args.json"
    drive handle_enable_module
    [ "$status" -ne 0 ]
    [[ "$output" == *"actor kind"* ]] || { echo "$output"; return 1; }
    [ ! -s "$ORDER" ]
}

@test "customer_enable_module and customer_disable_module reject --actor-kind other, nothing runs" {
    local fn
    for fn in customer_enable_module customer_disable_module; do
        : > "$ORDER"
        run bash -c '
            set -euo pipefail
            . "$1/common.sh"; . "$1/customer-ops.sh"
            . "$2/stubs.sh"
            ( set -e; "$3" alpha-rat votes --operator "$4" --actor-kind other ) 2>&1
        ' _ "$SRC" "$GREMION_ROOT" "$fn" "$OPERATOR"
        [ "$status" -ne 0 ] || { echo "$fn: $output"; return 1; }
        [[ "$output" == *"--actor-kind must be operator or person"* ]] || { echo "$fn: $output"; return 1; }
        [ ! -s "$ORDER" ]
        : > "$ORDER"
        run bash -c '
            set -euo pipefail
            . "$1/common.sh"; . "$1/customer-ops.sh"
            . "$2/stubs.sh"
            ( set -e; "$3" alpha-rat votes --operator "$4" --actor-kind person ) 2>&1
        ' _ "$SRC" "$GREMION_ROOT" "$fn" "$OPERATOR"
        [ "$status" -eq 0 ] || { echo "$fn: $output"; return 1; }
        grep -q -- '--actor-kind person' "$ORDER"
    done
}

@test "disable_module forwards --actor-kind person; without it the argv is the old one" {
    jq -nc '{slug:"alpha-rat", module:"votes", actorKind:"person"}' > "${WORK}/args.json"
    drive handle_disable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc disable-module alpha-rat votes --operator ${OPERATOR} --actor-kind person" ]
    [ "${#lines[@]}" -eq 1 ]
    : > "$ORDER"
    jq -nc '{slug:"alpha-rat", module:"votes"}' > "${WORK}/args.json"
    drive handle_disable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc disable-module alpha-rat votes --operator ${OPERATOR}" ]
}

@test "disable_module: an actorKind in the verified args that is neither operator nor person fails before the verb runs" {
    jq -nc '{slug:"alpha-rat", module:"votes", actorKind:"system"}' > "${WORK}/args.json"
    drive handle_disable_module
    [ "$status" -ne 0 ]
    [[ "$output" == *"actor kind"* ]] || { echo "$output"; return 1; }
    [ ! -s "$ORDER" ]
}

@test "disable_module: verified args without a module fail before the verb runs" {
    jq -nc '{slug:"alpha-rat"}' > "${WORK}/args.json"
    drive handle_disable_module
    [ "$status" -ne 0 ]
    [[ "$output" == *"no module"* ]] || { echo "$output"; return 1; }
    [ ! -s "$ORDER" ]
}

@test "enable_module: verified args without a module fail before the verb runs" {
    jq -nc '{slug:"alpha-rat", dpia:null}' > "${WORK}/args.json"
    drive handle_enable_module
    [ "$status" -ne 0 ]
    [[ "$output" == *"no module"* ]] || { echo "$output"; return 1; }
    [ ! -s "$ORDER" ]
}

@test "record_dpia refuses --actor-kind (the dpia-record verb has no actor kind), nothing runs" {
    run bash -c '
        set -euo pipefail
        . "$1/common.sh"; . "$1/customer-ops.sh"
        . "$2/stubs.sh"
        ( set -e; customer_record_dpia alpha-rat votes --operator "$3" --actor-kind person --requires-dpia no --reason-codes operator_decision --document-ref TOM-9 ) 2>&1
    ' _ "$SRC" "$GREMION_ROOT" "$OPERATOR"
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    [[ "$output" == *"record_dpia: unknown argument: --actor-kind"* ]] || { echo "$output"; return 1; }
    [ ! -s "$ORDER" ]
}

@test "through the real tc() the actor kind reaches the container argv" {
    jq -nc '{slug:"alpha-rat", module:"votes", dpia:null, actorKind:"person"}' > "${WORK}/args.json"
    drive_real_tc handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    assert_present 'tenant-create enable-module alpha-rat votes --operator '"${OPERATOR}"' --actor-kind person' "${GREMION_ROOT}/tc-argv.log"
}

@test "defence in depth: only the two module kinds have a council path; no other handler reads the actor kind" {
    run bash -c '
        set -euo pipefail
        . "$1/common.sh"; . "$1/customer-ops.sh"; . "$1/executor/registry.sh"
        for k in create suspend resume reconcile record_dpia import_members seed_vertical; do
            h="$(handler_for "$k")" || { echo "unregistered kind: $k"; exit 1; }
            [[ "$h" != handle_enable_module && "$h" != handle_disable_module ]] || { echo "$k -> $h"; exit 1; }
        done
    ' _ "$SRC"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    local f
    for f in "${SRC}"/executor/handlers/*.sh; do
        case "$(basename "$f")" in enable_module.sh|disable_module.sh) continue ;; esac
        assert_absent 'actorKind|actor-kind|ACTOR_KIND' "$f" "$(basename "$f") must not carry a council path"
    done
    assert_present 'actorKind' "${SRC}/executor/handlers/enable_module.sh"
    assert_present 'actorKind' "${SRC}/executor/handlers/disable_module.sh"
}

@test "record_dpia: the decision as dpia-record flags (reuse-identical in the verb)" {
    jq -nc '{slug:"alpha-rat", module:"votes", requiresDpia:"yes", reasonCodes:["operator_decision"], documentRef:"TOM-9 / DSFA 2026-03"}' > "${WORK}/args.json"
    drive handle_record_dpia
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc dpia-record alpha-rat votes --operator ${OPERATOR} --requires-dpia yes --reason-codes operator_decision --document-ref TOM-9 / DSFA 2026-03" ]
    [ "${#lines[@]}" -eq 1 ]
}

@test "record_dpia: a failing verb fails the request" {
    jq -nc '{slug:"alpha-rat", module:"votes", requiresDpia:"no", reasonCodes:["operator_decision"], documentRef:"TOM-9"}' > "${WORK}/args.json"
    touch "${GREMION_ROOT}/fail-dpia-record"
    drive handle_record_dpia
    [ "$status" -ne 0 ]
    [[ "$output" == *"DPIA decision for votes of alpha-rat could not be recorded"* ]]
}

@test "reconcile dry-run: verify-only only; green passes with the report in the output" {
    jq -nc '{slug:"alpha-rat", apply:false}' > "${WORK}/args.json"
    drive handle_reconcile
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [[ "$output" == *"verify-only"* && "$output" == *"in sync"* ]]
    run order
    [ "${lines[0]}" = "tc reconcile --verify-only alpha-rat" ]
    [ "${#lines[@]}" -eq 1 ]
    assert_absent '^mail ' "$ORDER" 'a dry run rotates nothing'
}

@test "reconcile dry-run: drift fails the request, the report is in the events, nothing is repaired" {
    jq -nc '{slug:"alpha-rat", apply:false}' > "${WORK}/args.json"
    touch "${GREMION_ROOT}/drift"
    drive handle_reconcile
    [ "$status" -ne 0 ]
    [[ "$output" == *"FAIL smtp-server: repair: host"* && "$output" == *"drift"* ]]
    assert_absent 'reconcile alpha-rat$|rotate' "$ORDER" 'a dry run must not apply'
}

@test "reconcile dry-run: a crash of the verify (exit 3, not 1) is a failure of the verify, never reported as drift" {
    jq -nc '{slug:"alpha-rat", apply:false}' > "${WORK}/args.json"
    touch "${GREMION_ROOT}/verify-crash"
    drive handle_reconcile
    [ "$status" -ne 0 ]
    [[ "$output" == *"verify-only failed in the container (exit 3)"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"drift found"* ]] || { echo "$output"; return 1; }
}

@test "reconcile apply: the repair, the host principal rotated when smtp-server is repair: host, then a verify-only that must be green" {
    jq -nc '{slug:"alpha-rat", apply:true}' > "${WORK}/args.json"
    touch "${GREMION_ROOT}/drift"
    drive handle_reconcile
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run order
    [ "${lines[0]}" = "tc reconcile alpha-rat" ]
    [ "${lines[1]}" = "mail --realm alpha-rat --tenant alpha_rat --rotate" ]
    [ "${lines[2]}" = "tc reconcile --verify-only alpha-rat" ]
    [ "${#lines[@]}" -eq 3 ]
}

@test "reconcile apply on a green realm: no rotation; a second apply is the same and succeeds (idempotent)" {
    jq -nc '{slug:"alpha-rat", apply:true}' > "${WORK}/args.json"
    drive handle_reconcile
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    drive handle_reconcile
    [ "$status" -eq 0 ]
    assert_absent '^mail ' "$ORDER" 'no drift, no rotation'
}

@test "reconcile apply: a crash fails the request without rotating; a verify that stays red fails it" {
    jq -nc '{slug:"alpha-rat", apply:true}' > "${WORK}/args.json"
    touch "${GREMION_ROOT}/reconcile-crash"
    drive handle_reconcile
    [ "$status" -ne 0 ]
    [[ "$output" == *"failed in the container"* ]]
    assert_absent '^mail ' "$ORDER" 'nothing was rotated after a crash'
    rm "${GREMION_ROOT}/reconcile-crash"
    touch "${GREMION_ROOT}/still-drift"
    drive handle_reconcile
    [ "$status" -ne 0 ]
}

@test "every handler refuses args naming another customer or no args, before anything runs" {
    local h
    for h in enable_module disable_module record_dpia reconcile; do
        : > "$ORDER"
        jq -nc '{slug:"other-rat", module:"votes", apply:true}' > "${WORK}/args.json"
        drive "handle_${h}"
        [ "$status" -ne 0 ] || { echo "$h: $output"; return 1; }
        [[ "$output" == *"another customer"* ]] || { echo "$h: $output"; return 1; }
        [ ! -s "$ORDER" ]
        rm "${WORK}/args.json"
        drive "handle_${h}"
        [ "$status" -ne 0 ]
        [[ "$output" == *"no verified args"* ]]
        [ ! -s "$ORDER" ]
    done
}

@test "gremion-tenant reconcile delegates to the library function (one copy of the logic)" {
    # cmd_reconcile only records the access (TRD-092) and then hands over.
    assert_present '^    customer_reconcile "\$slug" ' "${HOST_SRC}/bin/gremion-tenant" 'gremion-tenant delegates reconcile to customer-ops.sh'
    assert_absent 'repairHost' "${HOST_SRC}/bin/gremion-tenant" 'the reconcile body moved to customer-ops.sh'
}

# ---------------------------------------------------------------------------
# a customer on a SECONDARY host (state.env SECONDARY_TENANT_HOSTS) is core-only: the enable of a module that
# lives on the shared Synapse or Nextcloud is refused BEFORE the container verb runs
# ---------------------------------------------------------------------------

# secondary_state [list] -- state.env of an install with a customer host and (optionally) secondary hosts
secondary_state() {
    printf 'STACK=guardstack\nPILOT_TENANT_HOST=rat.pilot.example\nSECONDARY_TENANT_HOSTS=%s\n' "${1-rat.alpha.example}" > "${GREMION_ROOT}/etc/env/state.env"
}

# module_args <module> -- verified args of an enable request for the module
module_args() { jq -nc --arg m "$1" '{slug:"alpha-rat", module:$m, dpia:null}' > "${WORK}/args.json"; }

# registered <host> -- where the registry says the customer lives
registered() { printf '%s' "$1" > "${GREMION_ROOT}/registered-host"; }

enable_ran() { grep -q '^tc enable-module' "$ORDER"; }

@test "secondary host: enabling votes, files or messaging for a customer on a secondary host is refused before the container verb, naming the module and the reason" {
    secondary_state
    registered rat.alpha.example
    local m
    for m in votes files messaging publishing newsletter content elections some-new-module; do
        : > "$ORDER"
        module_args "$m"
        drive handle_enable_module
        [ "$status" -ne 0 ] || { echo "${m} was enabled: ${output}"; return 1; }
        [[ "$output" == *"${m}"* && "$output" == *"core-only"* && "$output" == *"secondary host"* ]] || { echo "${m}: ${output}"; return 1; }
        if enable_ran; then echo "the container verb ran for ${m}"; return 1; fi
    done
}

@test "secondary host: the core modules (board, calendar) are enabled for a customer on a secondary host, without a registry read" {
    secondary_state
    registered rat.alpha.example
    local m
    for m in board calendar; do
        : > "$ORDER"
        module_args "$m"
        drive handle_enable_module
        [ "$status" -eq 0 ] || { echo "${m}: status=${status} ${output}"; return 1; }
        enable_ran || { echo "the container verb did not run for ${m}"; return 1; }
    done
    [ ! -e "${GREMION_ROOT}/host-reads.log" ]
}

@test "secondary host: a customer registered on PILOT_TENANT_HOST keeps every module, the list set or not" {
    secondary_state
    registered rat.pilot.example
    local m
    for m in votes files messaging; do
        : > "$ORDER"
        module_args "$m"
        drive handle_enable_module
        [ "$status" -eq 0 ] || { echo "${m}: status=${status} ${output}"; return 1; }
        enable_ran || { echo "the container verb did not run for ${m}"; return 1; }
    done
}

@test "secondary host: with no SECONDARY_TENANT_HOSTS (or no state.env) the guard is inert: it reads nothing from the registry and the enable is what it always was" {
    secondary_state ''
    registered rat.alpha.example
    module_args votes
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    enable_ran
    rm -f "${GREMION_ROOT}/etc/env/state.env"
    : > "$ORDER"
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    enable_ran
    [ ! -e "${GREMION_ROOT}/host-reads.log" ]
}

@test "secondary host: fail closed: a customer with no registry row, one with no primary host, and an unreadable registry are each refused for a non-core module" {
    secondary_state
    module_args votes
    touch "${GREMION_ROOT}/registry-no-row"
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "no row: enabled"; return 1; }
    [[ "$output" == *"no customer row"* ]] || { echo "$output"; return 1; }
    rm "${GREMION_ROOT}/registry-no-row"
    registered ''
    : > "$ORDER"
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "no host: enabled"; return 1; }
    [[ "$output" == *"not registered"* ]] || { echo "$output"; return 1; }
    touch "${GREMION_ROOT}/registry-fails"
    : > "$ORDER"
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "unreadable registry: enabled"; return 1; }
    if enable_ran; then echo "the container verb ran after a refusal"; return 1; fi
}

@test "secondary host: the break-glass function customer_enable_module is guarded too (the guard lives in the library, not in one handler)" {
    secondary_state
    registered rat.alpha.example
    run bash -c '
        set -euo pipefail
        . "$1/common.sh"; . "$1/customer-ops.sh"
        . "$2/stubs.sh"
        customer_enable_module alpha-rat files --operator "$3" 2>&1
    ' _ "$SRC" "$GREMION_ROOT" "$OPERATOR"
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    [[ "$output" == *"files"* && "$output" == *"core-only"* ]] || { echo "$output"; return 1; }
    if enable_ran; then echo "the container verb ran"; return 1; fi
}

# ---------------------------------------------------------------------------
# SECONDARY_TENANT_MODULES (state.env, optional): the opted-in modules pass the guard for a secondary-host customer
# ---------------------------------------------------------------------------

# optin <ids> -- the opt-in key, appended to the state.env secondary_state wrote
optin() { printf 'SECONDARY_TENANT_MODULES=%s\n' "$1" >> "${GREMION_ROOT}/etc/env/state.env"; }

@test "secondary opt-in: enabling files for a customer on a secondary host passes only when files is opted in, without a registry read; votes and messaging stay refused" {
    secondary_state
    registered rat.alpha.example
    # no key: refused (default deny)
    : > "$ORDER"
    module_args files
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "files was enabled without the opt-in: ${output}"; return 1; }
    [[ "$output" == *"core-only"* && "$output" == *"secondary host"* ]] || { echo "$output"; return 1; }
    if enable_ran; then echo "the container verb ran without the opt-in"; return 1; fi
    # the key names files: files passes, nothing else joins
    rm -f "${GREMION_ROOT}/host-reads.log"
    optin files
    : > "$ORDER"
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "files refused with the opt-in: ${output}"; return 1; }
    enable_ran || { echo "the container verb did not run for files"; return 1; }
    [ ! -e "${GREMION_ROOT}/host-reads.log" ]
    local m
    for m in votes messaging publishing newsletter content; do
        : > "$ORDER"
        module_args "$m"
        drive handle_enable_module
        [ "$status" -ne 0 ] || { echo "${m} was enabled with only files opted in: ${output}"; return 1; }
        if enable_ran; then echo "the container verb ran for ${m}"; return 1; fi
    done
}

@test "secondary opt-in: content and publishing pass the guard only when opted in, each for itself alone, and the newsletter manifest id never does" {
    secondary_state
    registered rat.alpha.example
    local m
    for m in content publishing; do
        : > "$ORDER"
        module_args "$m"
        drive handle_enable_module
        [ "$status" -ne 0 ] || { echo "${m} was enabled without the opt-in: ${output}"; return 1; }
        if enable_ran; then echo "the container verb ran for ${m}"; return 1; fi
    done
    optin content
    : > "$ORDER"
    module_args content
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "content refused with the opt-in: ${output}"; return 1; }
    enable_ran || { echo "the container verb did not run for content"; return 1; }
    for m in publishing newsletter; do
        : > "$ORDER"
        module_args "$m"
        drive handle_enable_module
        [ "$status" -ne 0 ] || { echo "${m} was enabled with only content opted in"; return 1; }
        if enable_ran; then echo "the container verb ran for ${m}"; return 1; fi
    done
    sed -i '/^SECONDARY_TENANT_MODULES=/d' "${GREMION_ROOT}/etc/env/state.env"
    optin 'content publishing'
    : > "$ORDER"
    module_args publishing
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "publishing refused with the opt-in: ${output}"; return 1; }
    enable_ran || { echo "the container verb did not run for publishing"; return 1; }
    : > "$ORDER"
    module_args newsletter
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "newsletter was enabled through the opt-in"; return 1; }
    if enable_ran; then echo "the container verb ran for newsletter"; return 1; fi
}

@test "secondary opt-in: handover passes the guard only when opted in, for itself alone; the other opted-in ids never carry it" {
    secondary_state
    registered rat.alpha.example
    # no key: refused (default deny), and the refusal names the opt-in set with handover in it
    : > "$ORDER"
    module_args handover
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "handover was enabled without the opt-in: ${output}"; return 1; }
    [[ "$output" == *"secondary host"* && "$output" == *"handover"* ]] || { echo "$output"; return 1; }
    if enable_ran; then echo "the container verb ran for handover"; return 1; fi
    # every other id opted in: handover is still refused
    optin 'files votes content publishing'
    : > "$ORDER"
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "handover was enabled through the other ids"; return 1; }
    if enable_ran; then echo "the container verb ran for handover through the other ids"; return 1; fi
    # handover named: it passes, and so only it
    sed -i '/^SECONDARY_TENANT_MODULES=/d' "${GREMION_ROOT}/etc/env/state.env"
    optin handover
    : > "$ORDER"
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "handover refused with the opt-in: ${output}"; return 1; }
    enable_ran || { echo "the container verb did not run for handover"; return 1; }
    : > "$ORDER"
    module_args files
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "files was enabled with only handover opted in"; return 1; }
    if enable_ran; then echo "the container verb ran for files"; return 1; fi
}

@test "secondary opt-in: votes opted in passes for votes alone" {
    secondary_state
    registered rat.alpha.example
    optin votes
    : > "$ORDER"
    module_args votes
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    enable_ran
    : > "$ORDER"
    module_args files
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "files was enabled with only votes opted in"; return 1; }
}

@test "secondary opt-in: messaging opted in passes only with SYNAPSE_JWT_LOGIN=off and MATRIX_IDENTITY=namespaced on both colours, and names the missing switch otherwise" {
    secondary_state
    registered rat.alpha.example
    optin messaging
    module_args messaging
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "messaging was enabled without its switches"; return 1; }
    [[ "$output" == *"SYNAPSE_JWT_LOGIN"* ]] || { echo "$output"; return 1; }
    if enable_ran; then echo "the container verb ran"; return 1; fi
    printf 'SYNAPSE_JWT_LOGIN=off\n' >> "${GREMION_ROOT}/etc/env/state.env"
    printf 'MATRIX_IDENTITY=namespaced\n' >> "${GREMION_ROOT}/etc/env/app-blue.env"
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "messaging was enabled with one colour unswitched"; return 1; }
    [[ "$output" == *"MATRIX_IDENTITY"* && "$output" == *"app-green.env"* ]] || { echo "$output"; return 1; }
    printf 'MATRIX_IDENTITY=namespaced\n' >> "${GREMION_ROOT}/etc/env/app-green.env"
    : > "$ORDER"
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    enable_ran
}

@test "secondary opt-in: a malformed opt-in refuses a non-core enable for a secondary customer, naming the key, while the core modules and the primary customer are untouched" {
    secondary_state
    optin bogus
    registered rat.alpha.example
    module_args files
    drive handle_enable_module
    [ "$status" -ne 0 ] || { echo "files was enabled under a malformed opt-in"; return 1; }
    [[ "$output" == *"SECONDARY_TENANT_MODULES"* ]] || { echo "$output"; return 1; }
    if enable_ran; then echo "the container verb ran"; return 1; fi
    : > "$ORDER"
    module_args board
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    enable_ran
    registered rat.pilot.example
    : > "$ORDER"
    module_args files
    drive handle_enable_module
    [ "$status" -eq 0 ] || { echo "the primary customer was stopped: ${output}"; return 1; }
    enable_ran
}

@test "secondary opt-in: the opt-in is read from state.env, never from the caller's environment (the break-glass function included)" {
    secondary_state
    registered rat.alpha.example
    run bash -c '
        set -euo pipefail
        export SECONDARY_TENANT_MODULES="files votes"
        . "$1/common.sh"; . "$1/customer-ops.sh"
        . "$2/stubs.sh"
        customer_enable_module alpha-rat files --operator "$3" 2>&1
    ' _ "$SRC" "$GREMION_ROOT" "$OPERATOR"
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    [[ "$output" == *"files"* && "$output" == *"core-only"* ]] || { echo "$output"; return 1; }
    if enable_ran; then echo "the container verb ran"; return 1; fi
}
