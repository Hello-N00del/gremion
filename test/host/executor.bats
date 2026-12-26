#!/usr/bin/env bats
# Tests for infra/host/bin/gremion-executor (TASK-043d-1 TDD 12, A5, A6, A7):
# the host-side executor of the control panel's requests. Unit only: docker
# is test/host/fixtures/executor/docker-shim (the request functions of
# gremion_platform behind `docker exec ... psql`, and the tenant-create
# one-shot), flock and the sibling gremion-vendor-mail are recording stubs.
# The executor is INSTALLED the way bootstrap's `executor` stage installs it
# (<root>/bin + <root>/lib/common.sh) and sources its handlers from the
# release at <root>/current.
# Run: bats test/host/executor.bats

load 'test_helper/host'

OP='8d6b9c7e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'
CUSTOMER='0192f0c4-0000-7000-8000-00000000c001'
REQ='0192f0c4-0000-7000-8000-00000000000a'
FIX="${HOST_TEST_DIR}/fixtures/executor"
UNIT="${HOST_SRC}/templates/systemd/gremion-executor.service"

setup() {
    setup_host_root
    REL="${GREMION_ROOT}/current"
    mkdir -p "${REL}/infra/host/bin" "${REL}/infra/host/lib/executor/handlers" "${GREMION_ROOT}/lib"
    cp "${HOST_SRC}/lib/common.sh" "${REL}/infra/host/lib/"
    cp "${HOST_SRC}/lib/customer-ops.sh" "${HOST_SRC}/lib/access-log.sh" "${REL}/infra/host/lib/"
    cp "${HOST_SRC}/lib/executor/db.sh" "${HOST_SRC}/lib/executor/registry.sh" "${REL}/infra/host/lib/executor/"
    cp "${HOST_SRC}/lib/executor/handlers/"*.sh "${REL}/infra/host/lib/executor/handlers/"
    # the installed layout (bootstrap.sh executor)
    cp "${HOST_SRC}/bin/gremion-executor" "${GREMION_ROOT}/bin/"
    cp "${HOST_SRC}/lib/common.sh" "${GREMION_ROOT}/lib/"
    EXEC="${GREMION_ROOT}/bin/gremion-executor"
    ORDER="${GREMION_ROOT}/order.log"
    : > "$ORDER"
    export ORDER
    cat > "${REL}/infra/host/bin/gremion-vendor-mail" <<'STUB'
#!/usr/bin/env bash
printf 'vendor-mail %s\n' "$*" >> "$ORDER"
[ -f "${GREMION_ROOT}/vendor-mail-fails" ] && exit 1
exit 0
STUB
    chmod +x "${REL}/infra/host/bin/gremion-vendor-mail"
    # the transport front (PLAN-mail-transport M2): every realm-smtp call goes through it
    cp "${HOST_SRC}/bin/gremion-mail" "${REL}/infra/host/bin/"
    export MAIL_TRANSPORT=stalwart
    echo blue > "${GREMION_ROOT}/runtime/active-colour"
    cat > "${GREMION_ROOT}/etc/env/state.env" <<'ENV'
STACK=guardstack
POSTGRES_USER=postgres
POSTGRES_PASSWORD=unit-pg-root-secret
KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-state-secret
TRAEFIK_CERT_RESOLVER=le-http
EDGE_BIND_IP=192.0.2.10
EDGE_BIND_IP6=2001:db8::a
ENV
    printf 'STACK=guardstack\nCOLOUR=blue\nTENANT_SECRETS_DIR=%s/tenant-secrets\n' "$GREMION_ROOT" > "${GREMION_ROOT}/etc/env/app-blue.env"
    cp "${FIX}/verdict-create-ok.json" "${GREMION_ROOT}/verdict.json"
    shim docker "exec bash '${FIX}/docker-shim' \"\$@\""
    shim flock '[ -f "$GREMION_ROOT/lock-held" ] && exit 1; exit 0'
    export GREMION_EXECUTOR_HOST=h1.example GREMION_EXECUTOR_PG_CONTAINER=t043d-pg-fixture
}

teardown() {
    # nothing of a test may outlive it: the fake containers, a hung step
    local f
    for f in "${GREMION_ROOT}/containers/"* "${GREMION_ROOT}/hang.pid"; do
        [ -f "$f" ] || continue
        if [[ "$f" == */hang.pid ]]; then kill -KILL "$(cat "$f")" 2>/dev/null || true; else kill -KILL "${f##*/}" 2>/dev/null || true; fi
    done
    teardown_host_root
}

queue() {   # <kind> [slug]
    printf '%s|%s|%s|panel|%s|0\n' "$REQ" "$1" "${2:-alpha-rat}" "$OP" > "${GREMION_ROOT}/queue"
}
steps() { cat "$ORDER"; }
outcome() { cat "${GREMION_ROOT}/outcome" 2>/dev/null || true; }

@test "gremion-executor exists, is executable and sets strict mode" {
    [ -x "${HOST_SRC}/bin/gremion-executor" ]
    assert_present '^set -euo pipefail$' "${HOST_SRC}/bin/gremion-executor"
}

@test "A5: the executor carries no listener primitive (it PULLS; nothing reaches it)" {
    assert_absent '(^|[^a-z])(socat|ncat|nc )|ListenStream|/dev/tcp|/dev/udp' "${HOST_SRC}/bin/gremion-executor" 'a listener primitive in the executor'
    local f
    for f in "${HOST_SRC}/lib/customer-ops.sh" "${HOST_SRC}/lib/executor/"*.sh "${HOST_SRC}/lib/executor/handlers/"*.sh; do
        assert_absent '(^|[^a-z])(socat|ncat|nc )|ListenStream|/dev/tcp|/dev/udp' "$f" 'a listener primitive in an executor library'
    done
}

@test "A5: the unit has the hostd hardening and no Listen*, socket or RuntimeDirectory" {
    assert_present '^Type=exec$' "$UNIT"
    assert_present '^User=\$\{DEPLOY_USER\}$' "$UNIT"
    assert_present '^SupplementaryGroups=docker$' "$UNIT"
    assert_present '^NoNewPrivileges=true$' "$UNIT"
    assert_present '^PrivateTmp=true$' "$UNIT"
    assert_present '^ProtectSystem=full$' "$UNIT"
    assert_present '^ReadWritePaths=\$\{GREMION_ROOT\}$' "$UNIT"
    assert_present '^Restart=on-failure$' "$UNIT"
    assert_present '^ExecStart=\$\{GREMION_ROOT\}/bin/gremion-executor --loop$' "$UNIT"
    assert_absent '^[[:space:]]*(Listen[A-Za-z]*|Sockets|RuntimeDirectory[A-Za-z]*|Accept)=' "$UNIT" 'a listener directive in the unit'
    [ ! -e "${HOST_SRC}/templates/systemd/gremion-executor.socket" ]
}

@test "no request queued: exit 0, a heartbeat, a claim, nothing run" {
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run steps
    [ "$output" = "psql claim" ] || { echo "$output"; return 1; }
    grep -qx 'beat h1.example 043d-1' "${GREMION_ROOT}/beats.log"
    # the database is reached as gremion_executor only
    [ "$(sort -u "${GREMION_ROOT}/psql-roles.log")" = gremion_executor ]
}

@test "create: verify, mark verified, phase A, the mail step, record-step, phase B, the new user management, the router, finish succeeded -- in that order" {
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run steps
    local want=("psql claim" "tc request-verify ${REQ}" "psql mark-verified" "tc phase-a alpha-rat"
                "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat" "tc record-step alpha-rat"
                "tc phase-b alpha-rat" "tc status alpha-rat" "run kernel-migrate ${CUSTOMER}" "run catalogue-sync ${CUSTOMER}"
                "tc adopt-kernel-roster alpha-rat" "tc render-router alpha-rat" "tc activate alpha-rat" "psql finish succeeded")
    [ "${#lines[@]}" -eq "${#want[@]}" ] || { echo "$output"; return 1; }
    local i
    for i in "${!want[@]}"; do [ "${lines[$i]}" = "${want[$i]}" ] || { echo "line $i: '${lines[$i]}' want '${want[$i]}'"; echo "$output"; return 1; }; done
    grep -qF '    tenant-alpha-rat.kc:' "${GREMION_ROOT}/etc/edge/tenant-alpha-rat.yml"
    # the VERIFIED args drive the engine: operator, admins, modules, body
    assert_present "--operator ${OP}" "${GREMION_ROOT}/tc-argv.log"
    assert_present '--it-admin it@alpha.example --council-admin rat@alpha.example' "${GREMION_ROOT}/tc-argv.log"
    assert_present '--enable calendar,votes' "${GREMION_ROOT}/tc-argv.log"
    assert_present '--body-name Stadtrat' "${GREMION_ROOT}/tc-argv.log"
    # ordered events for each step, the lease renewed at each
    run awk '{print $2}' "${GREMION_ROOT}/events.log"
    # (H4 LOW-7: activate and the TRD-440 measurement before and after are
    # steps of their own)
    [[ "$(uniq <<< "$output" | tr '\n' ' ')" == "claim verify trd-440 phase-a mail record-step phase-b kernel-migrate catalogue-sync roster router activate trd-440 " ]] || { cat "${GREMION_ROOT}/events.log"; return 1; }
    # 11 step markers + the real renewal before the handler starts (MED-3)
    [ "$(grep -c "^renew ${REQ} h1.example$" "${GREMION_ROOT}/renews.log")" -eq 12 ]
    [[ "$(outcome)" == "create alpha-rat: succeeded (last step trd-440)" ]] || { outcome; return 1; }
}

@test "the tenant config is the brand identity only, 0600, and gone after the run (no host path from the request)" {
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{}}' ] || { echo "$output"; return 1; }
    if fs_carries_modes "$GREMION_ROOT"; then
        [ "$(head -n 1 "${GREMION_ROOT}/config-seen")" = 600 ]
    fi
    [ ! -e "${GREMION_ROOT}/runtime/executor/${REQ}" ] || { find "${GREMION_ROOT}/runtime/executor"; return 1; }
    [ ! -e "${GREMION_ROOT}/dpia-seen" ]
}

@test "the semester start months of the verified args reach the tenant config as brand.term_months, and nothing else is added" {
    jq -c '.args.brand.termMonths = {winter: 10, summer: 4}' "${FIX}/verdict-create-ok.json" > "${GREMION_ROOT}/verdict.json"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR","term_months":{"winter":10,"summer":4}},"modules":{}}' ] || { echo "$output"; return 1; }
}

@test "C13: DPIA decisions in the verified args reach both phases as a read-only 0600 file" {
    jq -c '.args.dpia = {votes: {requires_dpia: false, reason_codes: ["no_special_category"], document_ref: null}}' "${FIX}/verdict-create-ok.json" > "${GREMION_ROOT}/verdict.json"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(grep -c -- '--dpia-json /run/gremion/dpia.json' "${GREMION_ROOT}/tc-argv.log")" -eq 2 ]
    run sed -n 2p "${GREMION_ROOT}/dpia-seen"
    [ "$output" = '{"votes":{"requires_dpia":false,"reason_codes":["no_special_category"],"document_ref":null}}' ] || { echo "$output"; return 1; }
}

@test "G7 (TASK-044 re-applied): tenant-create gets the release tip DERIVED from the release tree, and the scratch/production flags by name" {
    command -v git >/dev/null || skip "git absent"
    git -C "$REL" init -q
    git -C "$REL" -c user.email=t@e.x -c user.name=t commit -q --allow-empty -m tip
    local tip; tip="$(git -C "$REL" rev-parse HEAD)"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(grep -c -- "-e GREMION_RELEASE_TIP=${tip}" "${GREMION_ROOT}/tc-argv.log")" -eq "$(wc -l < "${GREMION_ROOT}/tc-argv.log")" ] || { cat "${GREMION_ROOT}/tc-argv.log"; return 1; }
    assert_present '-e GREMION_SCRATCH_FIXTURES -e GREMION_PRODUCTION_STACK' "${GREMION_ROOT}/tc-argv.log"
}

@test "mail_step seam (mail-transport M1): customer_create reaches the mail only through mail_step; the executor announces step mail through it" {
    local body
    body="$(awk '/^customer_create\(\) \{/{f=1} f{print} f && /^\}/{exit}' "${HOST_SRC}/lib/customer-ops.sh")"
    [ -n "$body" ]
    [[ "$body" == *'mail_step '* ]] || { echo "customer_create does not call mail_step"; return 1; }
    [[ "$body" != *vendor_mail* ]] || { echo "customer_create still calls vendor_mail directly"; return 1; }
    [[ "$body" != *mail_principal_issued* ]] || { echo "the record-step moved into the seam"; return 1; }
    assert_present '^mail_step\(\) \{' "${HOST_SRC}/lib/customer-ops.sh"
    assert_present '^[[:space:]]+executor_step mail$' "${HOST_SRC}/bin/gremion-executor"
}

@test "mail_step seam: an unknown MAIL_TRANSPORT fails create at the mail step, phase B does not run, no mail principal is issued" {
    queue create
    MAIL_TRANSPORT=carrier-pigeon run "$EXEC" --once
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    run steps
    [[ "$output" != *"vendor-mail"* && "$output" != *"phase-b"* && "$output" != *"record-step"* ]] || { echo "$output"; return 1; }
    [[ "$(outcome)" == *"failed in mail"* ]] || { outcome; return 1; }
    grep -q 'MAIL_TRANSPORT' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "a refused verdict: finished refused with the reason, no phase runs, nothing is marked verified" {
    printf '{"verdict":"refused","reason":"evidence: the ID token has acr loa1, loa2 is required"}\n' > "${GREMION_ROOT}/verdict.json"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    run steps
    [ "$output" = $'psql claim\ntc request-verify '"${REQ}"$'\npsql finish refused' ] || { echo "$output"; return 1; }
    [[ "$(outcome)" == "refused: evidence: the ID token has acr loa1, loa2 is required" ]]
}

@test "request-verify that cannot decide (exit 1): finished failed, nothing ran" {
    touch "${GREMION_ROOT}/fail-request-verify"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 1 ]
    run steps
    [ "$output" = $'psql claim\ntc request-verify '"${REQ}"$'\npsql finish failed' ] || { echo "$output"; return 1; }
    [[ "$(outcome)" == *"could not decide"* ]]
}

@test "a kind without a handler: refused 'no handler for <kind>', nothing runs" {
    jq -c '.kind = "import_isolation"' "${FIX}/verdict-create-ok.json" > "${GREMION_ROOT}/verdict.json"
    queue import_isolation
    run "$EXEC" --once
    [ "$status" -eq 1 ]
    run steps
    [ "$output" = $'psql claim\ntc request-verify '"${REQ}"$'\npsql mark-verified\npsql finish refused' ] || { echo "$output"; return 1; }
    [ "$(outcome)" = "no handler for import_isolation" ]
}

# ---------------------------------------------------------------------------
# The new user management at the end of a creation (kernel-api migration of this
# customer, catalogue sync, adopt-kernel-roster). A step that does not get there
# leaves the creation running to the end: the request says what is open.

REPEAT='repeat with: gremion-tenant adopt-kernel-roster alpha-rat --reason <text>'

# left_open <step> -- the customer is created and live, the request succeeded WITH the open point naming the step and
# the command, and an error event stands at that step
left_open() {
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    grep -qx 'tc render-router alpha-rat' "$ORDER" || { echo "no router"; steps; return 1; }
    grep -qx 'tc activate alpha-rat' "$ORDER" || { echo "not activated"; steps; return 1; }
    [[ "$(outcome)" == "create alpha-rat: succeeded, open: "*"$1"*"; ${REPEAT}" ]] || { outcome; return 1; }
    grep -q "^error $1 " "${GREMION_ROOT}/events.log" || { echo "no error event at step $1"; cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "roster: the two kernel-api runs carry the whole node command for exactly this customer, the request label, the active colour and no secret" {
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    local argv="${GREMION_ROOT}/run-argv.log"
    [ "$(wc -l < "$argv")" -eq 2 ] || { cat "$argv"; return 1; }
    assert_present "--env-file ${GREMION_ROOT}/etc/env/app-blue.env run --rm --no-deps --pull never -T --label gremion.request=${REQ} --label gremion\.kernel-run=[0-9-]+ kernel-api-migrate node services/kernel-api/dist/index.js migrate --customer ${CUSTOMER}\$" "$argv"
    # the events collector skips the one-off: its label of the service is emptied
    assert_present "--label gremion.request=${REQ} --label org.gremion.events-metrics= --label gremion\.kernel-run=[0-9-]+ kernel-api node services/kernel-api/dist/index.js authz sync --customer ${CUSTOMER}\$" "$argv"
    assert_absent 'secret|password|PASSWORD|SECRET' "$argv" 'a secret on a kernel-api argv'
}

@test "roster: a migration that fails: no sync, no adoption, the customer goes live with the open point" {
    touch "${GREMION_ROOT}/fail-kernel-migrate"
    queue create
    run "$EXEC" --once
    left_open kernel-migrate
    ! grep -q 'catalogue-sync\|adopt-kernel-roster' "$ORDER" || { steps; return 1; }
}

@test "roster: a catalogue sync that fails: no adoption, the customer goes live with the open point" {
    touch "${GREMION_ROOT}/fail-catalogue-sync"
    queue create
    run "$EXEC" --once
    left_open catalogue-sync
    ! grep -q 'adopt-kernel-roster' "$ORDER" || { steps; return 1; }
}

@test "roster: an adoption verb that fails is an open point" {
    touch "${GREMION_ROOT}/fail-adopt-kernel-roster"
    queue create
    run "$EXEC" --once
    left_open roster
}

# adoption_answers <roster json> -- the verb exits 0 (only `failed` is non-zero in the real one): the answer decides
adoption_answers() {
    printf '{"verb":"adopt-kernel-roster","slug":"alpha-rat","roster":%s}\n' "$1" > "${GREMION_ROOT}/adopt-answer"
    queue create
    run "$EXEC" --once
    left_open roster
}

@test "roster: pending is not success" { adoption_answers '{"status":"pending","code":"catalogue_not_synced","next":"x"}'; }
@test "roster: refused is not success" { adoption_answers '{"status":"refused","code":"no_council_admin","quarantined":0}'; }
@test "roster: failed is not success" { adoption_answers '{"status":"failed","code":"error"}'; }
@test "roster: adopted with an administrator whose realm roles did not follow is not success: the open point says the customer IS on the new one" {
    echo '{"verb":"adopt-kernel-roster","slug":"alpha-rat","roster":{"status":"adopted","runId":"r1","admins":{},"projection":{"projected":1,"failed":1,"totpRequired":0}}}' > "${GREMION_ROOT}/adopt-answer"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    grep -qx 'tc activate alpha-rat' "$ORDER" || { echo "not activated"; steps; return 1; }
    [[ "$(outcome)" == "create alpha-rat: succeeded, open: the customer is on the new user management, but the realm roles of 1 administrator(s) did not follow; ${REPEAT}" ]] || { outcome; return 1; }
    grep -q "^error roster " "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "roster: a verb that prints no JSON line is not success" {
    echo 'nothing to see' > "${GREMION_ROOT}/adopt-answer"
    queue create
    run "$EXEC" --once
    left_open roster
}

@test "roster: already_kernel is success" {
    echo '{"verb":"adopt-kernel-roster","slug":"alpha-rat","roster":{"status":"already_kernel"}}' > "${GREMION_ROOT}/adopt-answer"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [[ "$(outcome)" == "create alpha-rat: succeeded (last step trd-440)" ]] || { outcome; return 1; }
}

@test "roster: a note left in the workdir by a killed attempt is not the next run's: a clean create ends without one" {
    mkdir -p "${GREMION_ROOT}/runtime/executor/${REQ}"
    printf 'open: the note of an attempt that was killed' > "${GREMION_ROOT}/runtime/executor/${REQ}/note"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [[ "$(outcome)" == "create alpha-rat: succeeded (last step trd-440)" ]] || { outcome; return 1; }
}

ACTIVE_NOTE='the customer was already active, so its user management was not changed; if it is not on the new one yet: gremion-tenant adopt-kernel-roster alpha-rat --reason <text>'

@test "roster: a rerun of the creation of an ACTIVE customer runs no migration, sync or adoption; the note names the command" {
    echo active > "${GREMION_ROOT}/customer-status"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    ! grep -q '^run \|adopt-kernel-roster' "$ORDER" || { steps; return 1; }
    # a note, not an open point: the panel cannot tell the two apart by anything but the outcome's word
    [[ "$(outcome)" == "create alpha-rat: succeeded, note: ${ACTIVE_NOTE}" ]] || { outcome; return 1; }
    # nothing failed, and the progress list of an earlier run is not turned into an open one
    assert_absent '^error |^[a-z]+ (kernel-migrate|catalogue-sync|roster) ' "${GREMION_ROOT}/events.log" 'an error or a roster step event on a rerun of an active customer'
}

@test "roster: an unreadable customer state is an open point, never taken as active" {
    echo 'not json' > "${GREMION_ROOT}/status-answer"
    queue create
    run "$EXEC" --once
    left_open roster
    ! grep -q '^run \|adopt-kernel-roster' "$ORDER" || { steps; return 1; }
    [[ "$(outcome)" != *"already active"* ]] || { outcome; return 1; }
}

@test "roster: a failing status verb is an open point and the creation still ends" {
    touch "${GREMION_ROOT}/fail-status"
    queue create
    run "$EXEC" --once
    left_open roster
}

@test "roster: under an older release library without kernel_api_once the executor still runs its requests" {
    sed -i '/^kernel_api_once()/,/^}/d' "${REL}/infra/host/lib/customer-ops.sh"
    echo active > "${GREMION_ROOT}/customer-status"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
}

# ---------------------------------------------------------------------------
# The structure of a creation request (units and offices): apply-structure, after the new user management and before the
# router. A request without one runs no such step (the order test at the head of this file pins that).

TREE='{"start":null,"units":[{"name":"Stadtrat","kind":"council","parent":null}],"offices":[]}'
SKIPPED_NOTE='the customer has been live, so this run did not check or write the units and offices of the request; compare them in the app.'
KEPT_EXTRA='the units and offices of this request were not written: the customer already holds others that do not match it (unit_extra). Set up the structure in the app.'

# queue_with_structure -- a create whose verified args carry a tree, as request-verify prints it
queue_with_structure() {
    jq -c --argjson s "$TREE" '.args.structure = $s' "${FIX}/verdict-create-ok.json" > "${GREMION_ROOT}/verdict.json"
    queue create
}
structure_answers() { printf '%s\n' "$1" > "${GREMION_ROOT}/structure-answer"; }
# stopped_in_structure -- the request failed in that step, before the router: the customer is not live
stopped_in_structure() {
    [ "$status" -eq 1 ] || { echo "status=$status $output"; steps; return 1; }
    grep -qx 'tc apply-structure alpha-rat' "$ORDER" || { echo "not asked"; steps; return 1; }
    ! grep -q 'tc render-router\|tc activate' "$ORDER" || { echo "went on"; steps; return 1; }
    [ ! -e "${GREMION_ROOT}/etc/edge/tenant-alpha-rat.yml" ]
    [[ "$(outcome)" == "create alpha-rat: failed in structure (exit 1); a new request resumes from the ledger" ]] || { outcome; return 1; }
}

@test "structure: written after the new user management and before the router, from the verified args, as a file that is gone afterwards" {
    queue_with_structure
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run steps
    [[ "$output" == *$'tc adopt-kernel-roster alpha-rat\ntc apply-structure alpha-rat\ntc render-router alpha-rat\ntc activate alpha-rat\npsql finish succeeded' ]] || { echo "$output"; return 1; }
    [ "$(sed -n 2p "${GREMION_ROOT}/structure-seen")" = "$TREE" ] || { cat "${GREMION_ROOT}/structure-seen"; return 1; }
    if fs_carries_modes "$GREMION_ROOT"; then
        [ "$(head -n 1 "${GREMION_ROOT}/structure-seen")" = 600 ]
    fi
    assert_present ':/run/gremion/structure.json:ro tenant-create apply-structure alpha-rat --structure-json /run/gremion/structure.json$' "${GREMION_ROOT}/tc-argv.log"
    # request-verify is told that this program applies a structure; without that the image refuses one
    assert_present "GREMION_HOST_APPLIES_STRUCTURE=1 .*tenant-create request-verify ${REQ}\$" "${GREMION_ROOT}/tc-argv.log"
    [ ! -e "${GREMION_ROOT}/runtime/executor/${REQ}" ] || { find "${GREMION_ROOT}/runtime/executor"; return 1; }
    grep -q '^info structure .*"status":"applied"' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    [[ "$(outcome)" == "create alpha-rat: succeeded (last step trd-440)" ]] || { outcome; return 1; }
}

@test "structure: a tree that is kept ends the creation with an open point" {
    structure_answers '{"status":"kept","difference":{"code":"unit_differs","unit":2,"setting":"kind"}}'
    queue_with_structure
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    grep -qx 'tc activate alpha-rat' "$ORDER" || { echo "not activated"; steps; return 1; }
    [[ "$(outcome)" == "create alpha-rat: succeeded, open: the units and offices of this request were not written: the customer already holds others that do not match it (unit_differs). Set up the structure in the app." ]] || { outcome; return 1; }
    grep -q '^error structure ' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "structure: kept for the top unit's name says that an earlier request named it" {
    structure_answers '{"status":"kept","difference":{"code":"top_name","unit":0}}'
    queue_with_structure
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    [[ "$(outcome)" == "create alpha-rat: succeeded, open: the units and offices of this request were not written: the top unit already has another name, from an earlier request. Set up the structure in the app." ]] || { outcome; return 1; }
}

@test "structure: skipped (the customer has been live) goes on, and the outcome says that nothing was checked or written" {
    echo active > "${GREMION_ROOT}/customer-status"
    structure_answers '{"status":"skipped"}'
    queue_with_structure
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    grep -qx 'tc activate alpha-rat' "$ORDER" || { echo "not activated"; steps; return 1; }
    # one line holds both notes: the executor keeps only one for the outcome
    [[ "$(outcome)" == "create alpha-rat: succeeded, note: ${SKIPPED_NOTE} Also: ${ACTIVE_NOTE}" ]] || { outcome; return 1; }
    grep -q '^info structure .*has been live' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    assert_absent '^error ' "${GREMION_ROOT}/events.log" 'an error event for a customer that has been live'
}

@test "structure: a request repeated after a failure behind the activation still says what became of the tree" {
    structure_answers '{"status":"kept","difference":{"code":"unit_extra","unit":1}}'
    touch "${GREMION_ROOT}/extra-container"
    queue_with_structure
    run "$EXEC" --once
    [[ "$(outcome)" == *"failed in trd-440"* ]] || { echo "status=$status"; outcome; return 1; }
    # the repeat: the customer is active by now
    rm "${GREMION_ROOT}/extra-container" "${GREMION_ROOT}/after"
    structure_answers '{"status":"skipped"}'
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    [[ "$(outcome)" == "create alpha-rat: succeeded, note: ${SKIPPED_NOTE} Also: ${ACTIVE_NOTE}" ]] || { outcome; return 1; }
}

@test "structure: an open point of the user management stays when the tree is written" {
    touch "${GREMION_ROOT}/fail-kernel-migrate"
    queue_with_structure
    run "$EXEC" --once
    left_open kernel-migrate
    grep -qx 'tc apply-structure alpha-rat' "$ORDER" || { echo "not asked"; steps; return 1; }
}

@test "structure: an open point of the user management and a kept tree are both in the one line of the outcome" {
    touch "${GREMION_ROOT}/fail-kernel-migrate"
    structure_answers '{"status":"kept","difference":{"code":"unit_extra","unit":1}}'
    queue_with_structure
    run "$EXEC" --once
    left_open kernel-migrate
    # the command comes last, so that it can be copied
    [[ "$(outcome)" == "create alpha-rat: succeeded, open: ${KEPT_EXTRA} Also: the new user management is not complete (step kernel-migrate did not finish); ${REPEAT}" ]] || { outcome; return 1; }
    grep -q '^error structure ' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "structure: an open point of the user management keeps the joined line open, at its own step" {
    echo 'not json' > "${GREMION_ROOT}/status-answer"
    structure_answers '{"status":"skipped"}'
    queue_with_structure
    run "$EXEC" --once
    left_open roster
    [[ "$(outcome)" == "create alpha-rat: succeeded, open: ${SKIPPED_NOTE} Also: the new user management is not complete (step roster: the state of the customer could not be read); ${REPEAT}" ]] || { outcome; return 1; }
    assert_absent '^error structure ' "${GREMION_ROOT}/events.log" 'an error at the structure step, which opened nothing'
}

@test "structure: a refused tree stops the creation before the router" {
    structure_answers '{"status":"refused","problems":[{"code":"kind_place","unit":1}]}'
    echo 1 > "${GREMION_ROOT}/structure-exit"
    queue_with_structure
    run "$EXEC" --once
    stopped_in_structure
    grep -q '"code":"kind_place"' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "structure: a verb that exits non-zero is not success, whatever it prints" {
    echo 1 > "${GREMION_ROOT}/structure-exit"
    queue_with_structure
    run "$EXEC" --once
    stopped_in_structure
    grep -q '"status":"applied"' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "structure: a verb that fails stops the creation before the router" {
    touch "${GREMION_ROOT}/fail-apply-structure"
    queue_with_structure
    run "$EXEC" --once
    stopped_in_structure
}

@test "structure: a verb that exits 0 without an answer is not success" {
    echo 'nothing to see' > "${GREMION_ROOT}/structure-answer"
    queue_with_structure
    run "$EXEC" --once
    stopped_in_structure
}

@test "a phase B failure: finished failed naming phase-b; the events carry its lines; no router" {
    touch "${GREMION_ROOT}/fail-phase-b"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    run steps
    [ "${lines[-1]}" = "psql finish failed" ]
    [[ "$output" != *"render-router"* ]]
    [[ "$(outcome)" == "create alpha-rat: failed in phase-b (exit 1); a new request resumes from the ledger" ]] || { outcome; return 1; }
    grep -q '^error phase-b .*FAILED: phase-b (fixture)' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    grep -q '^error phase-b .*phase B of alpha-rat failed' "${GREMION_ROOT}/events.log"
    [ ! -e "${GREMION_ROOT}/etc/edge/tenant-alpha-rat.yml" ]
}

@test "create host tie: a host other than PILOT_TENANT_HOST fails before phase A and the events name both hosts" {
    echo 'PILOT_TENANT_HOST=rat.other.example' >> "${GREMION_ROOT}/etc/env/state.env"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 1 ] || { echo "status=$status $output"; steps; return 1; }
    run steps
    [[ "$output" != *"phase-a"* && "$output" != *"vendor-mail"* && "$output" != *"phase-b"* ]] || { echo "$output"; return 1; }
    [ "${lines[-1]}" = "psql finish failed" ]
    grep -q '^error .*rat\.alpha\.example.*rat\.other\.example' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "create host tie: the same host (any case) runs the create; an unset or placeholder PILOT_TENANT_HOST ties nothing" {
    local v
    for v in 'PILOT_TENANT_HOST=Rat.Alpha.Example' 'PILOT_TENANT_HOST=' 'PILOT_TENANT_HOST=CHANGE_ME_OPERATOR_pilot_tenant_host'; do
        echo "$v" >> "${GREMION_ROOT}/etc/env/state.env"
        queue create
        run "$EXEC" --once
        [ "$status" -eq 0 ] || { echo "value ${v}: status=$status $output"; steps; return 1; }
        run steps
        [[ "$output" == *"tc phase-a alpha-rat"* ]] || { echo "value ${v}: $output"; return 1; }
        : > "$ORDER"
        sed -i '/^PILOT_TENANT_HOST=/d' "${GREMION_ROOT}/etc/env/state.env"
    done
}

@test "a line carrying a credential never reaches an event or the audit log" {
    touch "${GREMION_ROOT}/leak"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    ! grep -q 'unit-app-secret-t043d' "${GREMION_ROOT}/events.log" "${GREMION_ROOT}/runtime/executor/audit.log" || { echo "a credential reached a log"; return 1; }
    grep -qF 'phase-a [a line carrying a credential was withheld]' "${GREMION_ROOT}/events.log"
    grep -qF '[a line carrying a credential was withheld]' "${GREMION_ROOT}/runtime/executor/audit.log"
}

@test "the audit log records the claim, every event and the finish (append-only file under runtime/executor)" {
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ]
    local a="${GREMION_ROOT}/runtime/executor/audit.log"
    grep -q "host=h1.example .* req=${REQ} event info claim: claimed by h1.example: create alpha-rat" "$a"
    grep -q "req=${REQ} finish succeeded: create alpha-rat: succeeded" "$a"
    queue create
    run "$EXEC" --once
    [ "$(grep -c "req=${REQ} finish succeeded" "$a")" -eq 2 ]
}

@test "the host lock held (a deploy, switch or rollback): no claim, exit 3" {
    touch "${GREMION_ROOT}/lock-held"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 3 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"busy"* ]]
    run steps
    [ -z "$output" ] || { echo "claimed under a held lock: $output"; return 1; }
    [ -s "${GREMION_ROOT}/queue" ]
}

@test "TRD-440 still runs in the handler (deletion-aware): a container that appears fails the request" {
    touch "${GREMION_ROOT}/extra-container"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    grep -q 'TRD-440: the container set moved' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    # LOW-7: named for the measurement that failed, not the step before it
    [[ "$(outcome)" == *"failed in trd-440"* ]] || { outcome; return 1; }
}

@test "no secret on any recorded argv, and no token: the executor never handles one" {
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ]
    local v
    for v in unit-pg-root-secret unit-kc-admin-state-secret eyJ; do
        ! grep -qF -- "$v" "$SHIM_LOG" || { echo "${v} on an argv"; return 1; }
    done
}

@test "--loop: at start its own orphaned requests are re-queued before the first claim (crash-resume)" {
    command -v timeout >/dev/null 2>&1 || skip "timeout(1) is not installed"
    GREMION_EXECUTOR_POLL_SECONDS=1 run timeout 4 "$EXEC" --loop
    run steps
    [ "${lines[0]}" = "psql requeue-own h1.example" ] || { echo "$output"; return 1; }
    [ "${lines[1]}" = "psql claim" ]
}

@test "usage: no mode, a bad host id, or a release without the executor library is exit 2" {
    run "$EXEC"
    [ "$status" -eq 2 ]
    GREMION_EXECUTOR_HOST='Bad Host!' run "$EXEC" --once
    [ "$status" -eq 2 ] || { echo "$output"; return 1; }
    rm -f "${REL}/infra/host/lib/executor/registry.sh"
    run "$EXEC" --once
    [ "$status" -eq 2 ]
    [[ "$output" == *"carries no executor library"* ]]
    run steps
    [ -z "$output" ]
}

# A7 (last case): customers are created and operated in the panel. No guarded
# document names a gremion-tenant customer verb as an operator step outside
# the ONE decommission note (docs/runbooks/tenant-lifecycle.md). `reconcile`
# is exempt: it is the supported operator verb the upgrade runbook runs (step 8).
@test "A7 docs guard: no gremion-tenant (create|suspend|resume|status) outside the decommission note" {
    local root="${KERNEL_ROOT}" hits f
    local -a files=()
    while IFS= read -r f; do files+=("$f"); done < <(find "${root}/docs" -name '*.md' -type f)
    files+=("${root}/infra/host/README.md" "${root}/ops/vendor-mail/RUNBOOK.md")
    hits=""
    for f in "${files[@]}"; do
        [ -f "$f" ] || { echo "guarded file missing: ${f#"${root}"/}"; return 1; }
        hits+="$(awk -v F="${f#"${root}"/}" '
            /<!-- gremion-tenant decommission note \(R31-I4\) -->/ { inside = 1; next }
            /<!-- \/gremion-tenant decommission note -->/ { inside = 0; next }
            !inside && /gremion-tenant (create|suspend|resume|status)/ { printf "%s:%d: %s\n", F, NR, $0 }' "$f")"
    done
    [ -z "$hits" ] || { echo "$hits"; return 1; }
    # the note exists exactly once
    [ "$(grep -rl --include='*.md' 'gremion-tenant decommission note (R31-I4)' "${root}/docs" | wc -l)" -eq 1 ]
}

# Kernel #103 review: `reconcile --apply` repairs an account only when its check reports a gap, and that check never
# looks at JetStream streams, so after a JetStream loss it reports ok and recreates nothing. The dead-letter
# runbook's rebuild section must keep the explicit `nats-auth ensure` step and must not hand the step to reconcile.
@test "docs guard: the JetStream rebuild runbook keeps the explicit ensure step and does not delegate it to reconcile" {
    local sec
    sec="$(awk '/^## 4\. Rebuild after JetStream was lost/ { on = 1; next } on && /^## / { exit } on' "${KERNEL_ROOT}/docs/runbooks/dead-letter.md" | tr -d '\r' | tr '\n' ' ')"
    [ -n "$sec" ]
    [[ "$sec" == *"nats-auth ensure <slug> --modules <modules>"* ]]
    [[ "$sec" == *"does not replace this step"* ]]
    [[ "$sec" != *"reconcile <slug> --apply\` does this"* ]]
    [[ "$sec" != *"needs no hand-written one"* ]]
}

# ---------------------------------------------------------------------------
# TASK-031 fix round (house review MED 1): `gremion-tenant request` for a kind
# that carries a member list.

big_args() { # <file> <rows>: an import_members args file well over 128 KiB
    local i
    { printf 'name,email,body,role\n'; for ((i = 0; i < $2; i++)); do printf 'Erika Mustermann%d,erika.mustermann%d@example.org,Rat,member\n' "$i" "$i"; done; } > "${GREMION_ROOT}/list.csv"
    jq -nc --rawfile c "${GREMION_ROOT}/list.csv" '{slug:"alpha-rat",phase:"validate",vertical:"stura",csv:$c}' > "$1"
    chmod 600 "$1"
}

@test "request: the args (a member list) travel on STDIN inside the SQL, never in the docker argv (E2BIG above 128 KiB, process table)" {
    cp "${HOST_SRC}/bin/gremion-tenant" "${REL}/infra/host/bin/"
    local f="${GREMION_ROOT}/big-args.json"
    big_args "$f" 5000
    [ "$(wc -c < "$f")" -gt 262144 ]
    run "${REL}/infra/host/bin/gremion-tenant" request import_members --operator "$OP" --args-file "$f" --reason "bulk import without the panel"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [[ "$output" == *"0192f0c4-0000-7000-8000-000000000001"* ]]
    # the shim recorded every exec's whole argv: it names no row and is small
    [ -s "${GREMION_ROOT}/exec-argv.log" ]
    assert_absent 'Mustermann' "${GREMION_ROOT}/exec-argv.log" 'a row name reached the docker argv'
    assert_absent 'example\.org' "${GREMION_ROOT}/exec-argv.log" 'an address reached the docker argv'
    [ "$(wc -c < "${GREMION_ROOT}/exec-argv.log")" -lt 2000 ]
    # ...and the whole JSON still reached the queue, byte for byte
    [ "$(cat "${GREMION_ROOT}/submitted-args")" = "$(jq -c . "$f")" ]
}

@test "request: args with quotes, backslashes, dollar signs and psql-variable look-alikes arrive unchanged (dollar quoting)" {
    cp "${HOST_SRC}/bin/gremion-tenant" "${REL}/infra/host/bin/"
    local f="${GREMION_ROOT}/odd-args.json"
    jq -nc '{slug:"alpha-rat",phase:"validate",vertical:"stura",csv:"name,email,body,role\nO'"'"'Neil $$ :'"'"'kind'"'"' \\ $g1$ \"q\",o@example.org,Rat,member\n"}' > "$f"
    chmod 600 "$f"
    run "${REL}/infra/host/bin/gremion-tenant" request import_members --operator "$OP" --args-file "$f" --reason "odd characters in the list"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(cat "${GREMION_ROOT}/submitted-args")" = "$(jq -c . "$f")" ]
    ! grep -q 'Neil' "${GREMION_ROOT}/exec-argv.log"
}

# ---------------------------------------------------------------------------
# create-harden H4 (a lost lease aborts the handler loudly) and H7 (the event
# level follows the step's exit status, not only the text "FAIL").

# MED-4: the hung step must have RUN (hang.pid), be DEAD, and NOT have run its
# sleep to the end (hang-completed): a test that only waited the shim's
# `sleep 60` out, or whose step never hung, proves nothing.
handler_killed() {
    [ -s "${GREMION_ROOT}/hang.pid" ] || { echo "the hung step never ran (no hang.pid)"; return 1; }
    ! kill -0 "$(cat "${GREMION_ROOT}/hang.pid")" 2>/dev/null || { echo "the hung step survived"; return 1; }
    [ ! -e "${GREMION_ROOT}/hang-completed" ] || { echo "the hung step ran to completion: nothing killed it"; return 1; }
}
# HIGH-1: the labelled container of the hung step ran, and is dead.
container_killed() {
    local f n=0
    for f in "${GREMION_ROOT}/containers/"*; do
        [ -f "$f" ] || continue
        n=$((n + 1))
        ! kill -0 "${f##*/}" 2>/dev/null || { echo "the request's container ${f##*/} survived"; cat "${GREMION_ROOT}/timeline.log"; return 1; }
    done
    [ "$n" -ge 1 ] || { echo "no labelled container ran"; return 1; }
    [ ! -e "${GREMION_ROOT}/container-completed" ] || { echo "the container ran to completion"; return 1; }
}
# timeline_confirmed_before <line> <label> -- a `docker kill`, then a
# `docker ps --filter label=...` that found nothing, both BEFORE <line>.
timeline_confirmed_before() {
    awk -v ev="$1" -v want="ps label=$2 -> none" '
        /^kill ctr-/ { k = 1 }
        $0 == want && k { c = 1 }
        $0 == ev { print (c ? "ok" : "unconfirmed"); found = 1; exit }
        END { if (!found) print "no " ev }' "${GREMION_ROOT}/timeline.log" | grep -qx ok \
        || { echo "not killed-and-confirmed before '$1':"; cat "${GREMION_ROOT}/timeline.log"; return 1; }
}
# fake_container <label> -- a labelled container left behind (a crashed run)
fake_container() {
    mkdir -p "${GREMION_ROOT}/containers"
    setsid bash -c 'printf "%s" "$2" > "$1/containers/$$"; exec sleep 60' _ "$GREMION_ROOT" "$1" < /dev/null > /dev/null 2>&1 3>&- &
    local i
    for ((i = 0; i < 50; i++)); do [ -n "$(ls "${GREMION_ROOT}/containers")" ] && return 0; sleep 0.1; done
    return 1
}
wait_for() {   # <file> <tenths>
    local i
    for ((i = 0; i < $2; i++)); do [ -e "$1" ] && return 0; sleep 0.1; done
    return 1
}
executor_procs() { pgrep -f "${GREMION_ROOT}/bin/gremion-executor" || true; }

@test "H4: a definitively refused lease renewal aborts the handler (process group killed), records an error event, exits non-zero" {
    touch "${GREMION_ROOT}/refuse-renew-when-hung" "${GREMION_ROOT}/hang-phase-a"
    queue create
    local t0=$SECONDS
    GREMION_EXECUTOR_RENEW_SECONDS=1 run "$EXEC" --once
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    (( SECONDS - t0 < 30 )) || { echo "took $((SECONDS - t0)) s: the hang was waited out, not killed"; return 1; }
    grep -q '^error .*lease' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    assert_present 'lease' "${GREMION_ROOT}/runtime/executor/audit.log"
    handler_killed
    run steps
    [[ "$output" != *"tc phase-b"* && "$output" != *"render-router"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"finish succeeded"* ]] || { echo "$output"; return 1; }
}

@test "H4: the background renewer detects a lease lost DURING a long step (no step marker needed)" {
    touch "${GREMION_ROOT}/hang-phase-b" "${GREMION_ROOT}/refuse-renew-when-hung"
    queue create
    local t0=$SECONDS
    GREMION_EXECUTOR_RENEW_SECONDS=1 run "$EXEC" --once
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    (( SECONDS - t0 < 30 )) || { echo "took $((SECONDS - t0)) s: the hang was waited out, not killed"; return 1; }
    handler_killed
    grep -q '^error .*lease' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "H4: renewals that cannot reach the database past the local fence deadline abort the handler (self-fence before the lease can lapse)" {
    touch "${GREMION_ROOT}/hang-phase-b" "${GREMION_ROOT}/renew-unreachable-when-hung"
    queue create
    local t0=$SECONDS
    GREMION_EXECUTOR_RENEW_SECONDS=1 GREMION_EXECUTOR_FENCE_SECONDS=3 run "$EXEC" --once
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    (( SECONDS - t0 < 30 )) || { echo "took $((SECONDS - t0)) s: the hang was waited out, not killed"; return 1; }
    handler_killed
    assert_present 'fence' "${GREMION_ROOT}/runtime/executor/audit.log"
}

@test "H4 MED-3: the lease is RENEWED (not assumed) before the handler starts; refused there, nothing runs" {
    touch "${GREMION_ROOT}/renew-refused"
    queue create
    run "$EXEC" --once
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    run steps
    [[ "$output" != *"tc phase-a"* ]] || { echo "the handler ran on a refused lease: $output"; return 1; }
    [[ "$output" != *"finish succeeded"* ]]
    grep -q '^error .*lease' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "H4 MED-3: a renewal that never answers is timed out; the fence still fires (monotonic clock, timestamp before the call)" {
    touch "${GREMION_ROOT}/hang-phase-b" "${GREMION_ROOT}/renew-hangs-when-hung"
    queue create
    local t0=$SECONDS
    GREMION_EXECUTOR_RENEW_SECONDS=1 GREMION_EXECUTOR_FENCE_SECONDS=4 GREMION_EXECUTOR_SQL_TIMEOUT=2 run "$EXEC" --once
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    (( SECONDS - t0 < 30 )) || { echo "took $((SECONDS - t0)) s"; return 1; }
    handler_killed
    assert_present 'fence' "${GREMION_ROOT}/runtime/executor/audit.log"
    assert_present '/proc/uptime' "${HOST_SRC}/bin/gremion-executor"
}

@test "H4 HIGH-1: every tenant-create run carries the request's label (the container is findable after its client dies)" {
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(grep -c -- "--label gremion.request=${REQ} " "${GREMION_ROOT}/tc-argv.log")" -eq "$(wc -l < "${GREMION_ROOT}/tc-argv.log")" ] \
        || { cat "${GREMION_ROOT}/tc-argv.log"; return 1; }
    # the one-shot runs under an init (PID 1 that forwards TERM to node)
    awk '/^  tenant-create:$/{f=1; next} f && /^  [a-z]/{exit} f' "${KERNEL_ROOT}/docker-compose.app.yml" | grep -qx '    init: true'
}

@test "H4 HIGH-1: a lost lease kills the request's CONTAINER too, and confirms it gone before the request is finished" {
    touch "${GREMION_ROOT}/refuse-renew-when-hung" "${GREMION_ROOT}/hang-phase-a"
    queue create
    local t0=$SECONDS
    GREMION_EXECUTOR_RENEW_SECONDS=1 run "$EXEC" --once
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    (( SECONDS - t0 < 30 )) || { echo "took $((SECONDS - t0)) s"; return 1; }
    handler_killed
    container_killed
    timeline_confirmed_before "finish failed" "$REQ"
}

# hung_run_is_killed <hang file> -- the kernel-api runs carry the request's label like every tenant-create run
hung_run_is_killed() {
    touch "${GREMION_ROOT}/refuse-renew-when-hung" "${GREMION_ROOT}/$1"
    queue create
    local t0=$SECONDS
    GREMION_EXECUTOR_RENEW_SECONDS=1 run "$EXEC" --once
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    (( SECONDS - t0 < 30 )) || { echo "took $((SECONDS - t0)) s"; return 1; }
    handler_killed
    container_killed
    timeline_confirmed_before "finish failed" "$REQ"
}

@test "H4 HIGH-1: a lost lease kills the kernel-migrate container too" { hung_run_is_killed hang-kernel-migrate; }
@test "H4 HIGH-1: a lost lease kills the catalogue-sync container too" { hung_run_is_killed hang-catalogue-sync; }

@test "H4 HIGH-1: a container that cannot be confirmed gone: the request is NOT finished (no early retry), loud, non-zero" {
    touch "${GREMION_ROOT}/refuse-renew-when-hung" "${GREMION_ROOT}/hang-phase-a" "${GREMION_ROOT}/container-unkillable"
    queue create
    local t0=$SECONDS
    GREMION_EXECUTOR_RENEW_SECONDS=1 GREMION_EXECUTOR_CONTAINER_WAIT=2 run "$EXEC" --once
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    (( SECONDS - t0 < 30 )) || { echo "took $((SECONDS - t0)) s"; return 1; }
    [[ "$output" == *"still running"* ]] || { echo "$output"; return 1; }
    run steps
    [[ "$output" != *"psql finish"* ]] || { echo "finished although its container may still run: $output"; return 1; }
    assert_present 'still running' "${GREMION_ROOT}/runtime/executor/audit.log"
}

@test "H4 HIGH-1: --loop kills and confirms gone every labelled container of this host BEFORE it re-queues its orphaned requests" {
    command -v timeout >/dev/null 2>&1 || skip "timeout(1) is not installed"
    fake_container "$REQ"
    GREMION_EXECUTOR_POLL_SECONDS=1 run timeout 6 "$EXEC" --loop
    container_killed
    timeline_confirmed_before "requeue-own" '*'
}

# signal_parent <SIG> <want-status> -- the executor (--once, the REAL host lock)
# gets <SIG> while phase B hangs: the handler group, the renewer and the
# container are gone within a bound, the lock is free, the exit is non-zero.
signal_parent() {
    rm -f "${SHIM_DIR}/flock"
    touch "${GREMION_ROOT}/hang-phase-b"
    queue create
    set -m
    GREMION_EXECUTOR_RENEW_SECONDS=1 "$EXEC" --once > "${GREMION_ROOT}/exec.out" 2>&1 3>&- &
    local pid=$! st=0 i
    set +m
    wait_for "${GREMION_ROOT}/hang.pid" 200 || { cat "${GREMION_ROOT}/exec.out"; kill -KILL "$pid"; return 1; }
    kill "-$1" "$pid"
    for ((i = 0; i < 300; i++)); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    wait "$pid" || st=$?
    if [ "$2" != any ]; then
        [ "$st" -eq "$2" ] || { echo "exit $st, want $2"; cat "${GREMION_ROOT}/exec.out"; return 1; }
    fi
    # the dead-man renewer (KILL case) works on its own; give it the bound
    for ((i = 0; i < 300; i++)); do [ -z "$(executor_procs)" ] && break; sleep 0.1; done
    [ -z "$(executor_procs)" ] || { echo "executor processes left:"; ps -o pid,pgid,args -p "$(executor_procs | paste -sd,)"; return 1; }
    handler_killed
    container_killed
    flock -n "${GREMION_ROOT}/runtime/hostd.lock" true || { echo "runtime/hostd.lock is still held"; return 1; }
}

@test "H4 HIGH-2: TERM to the executor kills the handler group, the renewer and the container; the lock is free; exit 143" {
    command -v flock >/dev/null && command -v setsid >/dev/null || skip "flock/setsid absent"
    signal_parent TERM 143
    assert_present 'signal' "${GREMION_ROOT}/runtime/executor/audit.log"
}

@test "H4 HIGH-2: Ctrl-C (INT) on --once reaches the handler again (its own process group): all gone, exit 130" {
    command -v flock >/dev/null && command -v setsid >/dev/null || skip "flock/setsid absent"
    signal_parent INT 130
}

@test "H4 HIGH-2: the executor KILLed (no trap runs): the renewer is a dead-man switch -- handler group and container killed, renewer gone, lock free" {
    command -v flock >/dev/null && command -v setsid >/dev/null || skip "flock/setsid absent"
    signal_parent KILL 137
}

@test "H4 HIGH-2: the executor KILLed while a renewal hangs: the renewer still fires (its calls are timed out)" {
    command -v flock >/dev/null && command -v setsid >/dev/null || skip "flock/setsid absent"
    touch "${GREMION_ROOT}/renew-hangs-when-hung"
    GREMION_EXECUTOR_SQL_TIMEOUT=2 signal_parent KILL 137
}

@test "H4 LOW-7: an activate failure is reported as 'failed in activate', not router" {
    touch "${GREMION_ROOT}/fail-activate"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$(outcome)" == *"failed in activate"* ]] || { outcome; return 1; }
}

@test "H4: a second --loop executor on the same host is refused (its requeue-own would re-queue the first one's running request)" {
    command -v flock >/dev/null || skip "flock absent"
    rm -f "${SHIM_DIR}/flock"
    local lockf="${GREMION_ROOT}/runtime/executor/executor.lock"
    mkdir -p "$(dirname "$lockf")"
    exec 8>>"$lockf"
    flock -n 8
    run "$EXEC" --loop
    exec 8>&-
    [ "$status" -eq 3 ] || { echo "status=$status $output"; return 1; }
    printf '%s\n' "$(steps)" > "${GREMION_ROOT}/steps.txt"
    assert_absent 'requeue-own' "${GREMION_ROOT}/steps.txt" 'requeue-own ran under a second daemon'
}

@test "H4: the SQL grants the lapsed lease a grace before attempt + 1 and refuses to revive it" {
    local f; f="$(ls "${KERNEL_ROOT}"/packages/tenant-store/src/lifecycle/platform-migrations/0011_*.sql)"
    assert_present 'lease_until < now\(\) - interval' "$f"
    assert_present 'lease_until >= now\(\)' "$f"
}

@test "H7: a step that exits non-zero without the text FAIL is recorded at level error" {
    touch "${GREMION_ROOT}/fail-silent-phase-b"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    grep -q '^error phase-b .*exited 3' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "H7: a clean run records no error event" {
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ]
    assert_absent '^error ' "${GREMION_ROOT}/events.log" 'an error event on a clean run'
}

# ---------------------------------------------------------------------------
# SECONDARY_TENANT_HOSTS (state.env): a second, core-only customer on an explicitly allowed host
# ---------------------------------------------------------------------------
# The verdict fixture creates alpha-rat on rat.alpha.example with enable calendar and votes.

# secondary_install <pilot host> <secondary list> -- the install's customer host and its allow-list, in state.env
secondary_install() {
    printf 'PILOT_TENANT_HOST=%s\nSECONDARY_TENANT_HOSTS=%s\nPLATFORM_DOMAIN=plat.example.org\n' "$1" "$2" >> "${GREMION_ROOT}/etc/env/state.env"
}

# verdict_enable <module> ... -- the create verdict's module list
verdict_enable() {
    local list
    list="$(printf '%s\n' "$@" | jq -R . | jq -sc .)"
    jq -c --argjson e "$list" '.args.enable = $e' "${FIX}/verdict-create-ok.json" > "${GREMION_ROOT}/verdict.json"
}

# create_ran / create_refused_before_phase_a -- what the run did, read from the step order
create_ran() { run steps; [[ "$output" == *"tc phase-a alpha-rat"* ]]; }
create_refused_before_phase_a() {
    [ "$status" -eq 1 ] || { echo "status=$status"; steps; return 1; }
    run steps
    [[ "$output" != *"phase-a"* && "$output" != *"vendor-mail"* && "$output" != *"phase-b"* && "$output" != *"render-router"* ]] || { echo "$output"; return 1; }
    [ "${lines[-1]}" = "psql finish failed" ]
}

@test "secondary host: a host named in SECONDARY_TENANT_HOSTS runs the create with core modules" {
    secondary_install rat.pilot.example 'rat.alpha.example,other.example.org'
    verdict_enable calendar board
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    create_ran || { steps; return 1; }
}

@test "secondary host: the host as the request writes it may differ in case from the list" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    jq -c '.args.host = "Rat.Alpha.Example" | .args.enable = ["board"]' "${FIX}/verdict-create-ok.json" > "${GREMION_ROOT}/verdict.json"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    create_ran || { steps; return 1; }
}

@test "secondary host: a host that is neither PILOT_TENANT_HOST nor in the list is refused before phase A, and the events name what is allowed" {
    secondary_install rat.pilot.example 'rat.beta.example,other.example.org'
    verdict_enable calendar
    queue create
    run "$EXEC" --once
    create_refused_before_phase_a
    grep -q '^error .*rat\.alpha\.example.*rat\.pilot\.example.*rat\.beta\.example' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    grep -q 'SECONDARY_TENANT_HOSTS' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "secondary host: a request host that merely resembles a listed one (prefix, suffix, glob, comma list) is refused" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    local h
    for h in 'rat.alpha.exampl' 'xrat.alpha.example' 'rat.alpha.example.evil.example' '*' 'rat.alpha.example,rat.pilot.example' 'rat.alpha.example ' ''; do
        jq -c --arg h "$h" '.args.host = $h | .args.enable = ["calendar"]' "${FIX}/verdict-create-ok.json" > "${GREMION_ROOT}/verdict.json"
        : > "$ORDER"
        queue create
        run "$EXEC" --once
        create_refused_before_phase_a || { echo "host '${h}' was not refused"; return 1; }
    done
}

@test "secondary host: the module allow-set is core only: votes, files, messaging, anything unknown is refused BEFORE phase A, naming the module" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    local m
    for m in votes files messaging publishing newsletter content elections finance some-new-module; do
        verdict_enable calendar "$m"
        : > "$ORDER"
        queue create
        run "$EXEC" --once
        create_refused_before_phase_a || { echo "module ${m} was not refused"; return 1; }
        grep -q "^error .*${m}.*secondary host" "${GREMION_ROOT}/events.log" || { echo "no reason for ${m}"; cat "${GREMION_ROOT}/events.log"; return 1; }
    done
}

@test "secondary host: the primary host keeps every module: with the list set, a create on PILOT_TENANT_HOST with votes, files and messaging ticked is not stopped" {
    secondary_install rat.alpha.example 'canary.example.org'
    verdict_enable calendar votes files messaging
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    create_ran || { steps; return 1; }
    run steps
    [[ "$output" == *"tc phase-b alpha-rat"* ]] || { echo "$output"; return 1; }
}

@test "secondary host: the primary host is never judged by the list: a malformed list does not stop a create on PILOT_TENANT_HOST" {
    secondary_install rat.alpha.example 'https://nonsense,'
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    create_ran || { steps; return 1; }
}

@test "secondary host: a malformed list refuses a create on any other host, outright (nothing is created)" {
    local bad
    for bad in 'https://rat.alpha.example' 'rat.alpha.example,' 'Rat.Alpha.Example' 'rat.alpha.example,rat.alpha.example' 'rat.pilot.example,rat.alpha.example' 'plat.example.org,rat.alpha.example' 'control.plat.example.org,rat.alpha.example'; do
        sed -i '/^PILOT_TENANT_HOST=/d; /^SECONDARY_TENANT_HOSTS=/d; /^PLATFORM_DOMAIN=/d' "${GREMION_ROOT}/etc/env/state.env"
        secondary_install rat.pilot.example "$bad"
        verdict_enable calendar
        : > "$ORDER"
        queue create
        run "$EXEC" --once
        create_refused_before_phase_a || { echo "list '${bad}' was accepted"; return 1; }
        grep -q 'SECONDARY_TENANT_HOSTS.*nothing was created' "${GREMION_ROOT}/events.log" || { echo "no reason for '${bad}'"; cat "${GREMION_ROOT}/events.log"; return 1; }
    done
}

@test "secondary host: a list without a usable PILOT_TENANT_HOST refuses the create (a secondary host is an addition), and no list keeps today's message" {
    printf 'PILOT_TENANT_HOST=\nSECONDARY_TENANT_HOSTS=rat.alpha.example\n' >> "${GREMION_ROOT}/etc/env/state.env"
    verdict_enable calendar
    queue create
    run "$EXEC" --once
    create_refused_before_phase_a
    grep -q 'SECONDARY_TENANT_HOSTS.*PILOT_TENANT_HOST' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    # no list: the refusal is the one that always was (the install's customer host is named, no list is mentioned)
    sed -i '/^PILOT_TENANT_HOST=/d; /^SECONDARY_TENANT_HOSTS=/d' "${GREMION_ROOT}/etc/env/state.env"
    printf 'PILOT_TENANT_HOST=rat.pilot.example\nSECONDARY_TENANT_HOSTS=\n' >> "${GREMION_ROOT}/etc/env/state.env"
    : > "$ORDER"
    : > "${GREMION_ROOT}/events.log"
    queue create
    run "$EXEC" --once
    create_refused_before_phase_a
    grep -q 'is not this install.s customer host rat\.pilot\.example (PILOT_TENANT_HOST); nothing was created\. Request the create again with rat\.pilot\.example' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    run grep -c 'SECONDARY_TENANT_HOSTS' "${GREMION_ROOT}/events.log"
    [ "$output" = 0 ]
}

# A customer's config.json reads every toggleable module as ON until it says otherwise, so refusing the ENABLE of a
# module is not enough: the create of a secondary-host customer writes the shared-service modules OFF into its
# tenant config (the manifest ids), and the config of a primary customer stays exactly as before.
@test "secondary host: the tenant config of a core-only customer carries every non-core module OFF, the primary customer's config stays modules {}" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    verdict_enable calendar board
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{"content":false,"elections":false,"files":false,"handover":false,"messages":false,"newsletter":false,"vault":false,"votes":false},"pinned_off_modules":["content","elections","files","handover","messages","newsletter","vault","votes"]}' ] || { echo "$output"; return 1; }
    # the primary host, the same install: no module is written
    sed -i '/^PILOT_TENANT_HOST=/d; /^SECONDARY_TENANT_HOSTS=/d; /^PLATFORM_DOMAIN=/d' "${GREMION_ROOT}/etc/env/state.env"
    secondary_install rat.alpha.example 'canary.example.org'
    verdict_enable calendar votes
    : > "$ORDER"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{}}' ] || { echo "$output"; return 1; }
}

# ---------------------------------------------------------------------------
# SECONDARY_TENANT_MODULES (state.env, optional): the opt-in that lets a secondary-host customer have files, votes
# or messaging. Key absent = every test above (default deny); the create reads it from state.env alone.
# ---------------------------------------------------------------------------

# secondary_optin <ids> -- the opt-in key in state.env (after secondary_install)
secondary_optin() {
    printf 'SECONDARY_TENANT_MODULES=%s\n' "$1" >> "${GREMION_ROOT}/etc/env/state.env"
}

# chat_switches -- the messaging prerequisites: Synapse's JWT login off, the namespaced identity on both colours
chat_switches() {
    printf 'SYNAPSE_JWT_LOGIN=off\n' >> "${GREMION_ROOT}/etc/env/state.env"
    printf 'MATRIX_IDENTITY=namespaced\n' >> "${GREMION_ROOT}/etc/env/app-blue.env"
    printf 'MATRIX_IDENTITY=namespaced\n' >> "${GREMION_ROOT}/etc/env/app-green.env"
}

@test "secondary opt-in: with files opted in the create enables files, writes NO files pin or switch, and still pins messages and every other shared-service module" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'files'
    verdict_enable calendar files
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    create_ran || { steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{"content":false,"elections":false,"handover":false,"messages":false,"newsletter":false,"vault":false,"votes":false},"pinned_off_modules":["content","elections","handover","messages","newsletter","vault","votes"]}' ] || { echo "$output"; return 1; }
    run steps
    [[ "$output" == *"tc phase-b alpha-rat"* ]] || { echo "$output"; return 1; }
}

@test "secondary opt-in: files and votes opted in leave only their two ids out of the switches and the pins" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'files votes'
    verdict_enable calendar votes files
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{"content":false,"elections":false,"handover":false,"messages":false,"newsletter":false,"vault":false},"pinned_off_modules":["content","elections","handover","messages","newsletter","vault"]}' ] || { echo "$output"; return 1; }
}

@test "secondary opt-in: with content and publishing opted in the create enables both and writes NO content or newsletter pin or switch, while the others stay pinned" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'content publishing'
    verdict_enable calendar content publishing
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    create_ran || { steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{"elections":false,"files":false,"handover":false,"messages":false,"vault":false,"votes":false},"pinned_off_modules":["elections","files","handover","messages","vault","votes"]}' ] || { echo "$output"; return 1; }
    run steps
    [[ "$output" == *"tc phase-b alpha-rat"* ]] || { echo "$output"; return 1; }
}

@test "secondary opt-in: with handover opted in the create writes NO handover pin or switch, while the others stay pinned" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'handover'
    verdict_enable calendar
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    create_ran || { steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{"content":false,"elections":false,"files":false,"messages":false,"newsletter":false,"vault":false,"votes":false},"pinned_off_modules":["content","elections","files","messages","newsletter","vault","votes"]}' ] || { echo "$output"; return 1; }
}

@test "secondary opt-in: handover without its own opt-in stays refused before phase A, even when the other ids are opted in" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'files votes content publishing'
    verdict_enable calendar handover
    : > "$ORDER"
    queue create
    run "$EXEC" --once
    create_refused_before_phase_a || { echo "handover was not refused"; return 1; }
    grep -q "^error .*handover.*secondary host" "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "secondary opt-in: content opted in frees content alone; publishing without its own opt-in stays refused before phase A, and the newsletter pin is kept" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'content'
    verdict_enable calendar content
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{"elections":false,"files":false,"handover":false,"messages":false,"newsletter":false,"vault":false,"votes":false},"pinned_off_modules":["elections","files","handover","messages","newsletter","vault","votes"]}' ] || { echo "$output"; return 1; }
    verdict_enable calendar publishing
    : > "$ORDER"
    queue create
    run "$EXEC" --once
    create_refused_before_phase_a || { echo "publishing was not refused"; return 1; }
    grep -q "^error .*publishing.*secondary host" "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "secondary opt-in: the refusal of a module outside the opt-in names the current opt-in set" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    verdict_enable calendar content
    queue create
    run "$EXEC" --once
    create_refused_before_phase_a
    grep -q 'files, votes, messaging, content, publishing, handover' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "secondary opt-in: a module that is not opted in stays refused before phase A, even when another one is (votes with only files opted in; messaging; publishing)" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'files'
    local m
    for m in votes messaging publishing newsletter content; do
        verdict_enable calendar "$m"
        : > "$ORDER"
        queue create
        run "$EXEC" --once
        create_refused_before_phase_a || { echo "module ${m} was not refused"; return 1; }
        grep -q "^error .*${m}.*secondary host" "${GREMION_ROOT}/events.log" || { echo "no reason for ${m}"; cat "${GREMION_ROOT}/events.log"; return 1; }
    done
}

@test "secondary opt-in: messaging opted in without its switches is refused before phase A, naming the missing switch and never a host" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'messaging'
    verdict_enable calendar
    queue create
    run "$EXEC" --once
    create_refused_before_phase_a
    grep -q 'SECONDARY_TENANT_MODULES.*SYNAPSE_JWT_LOGIN.*nothing was created' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
    grep -q 'SECONDARY_TENANT_MODULES.*MATRIX_IDENTITY' "${GREMION_ROOT}/events.log" || { cat "${GREMION_ROOT}/events.log"; return 1; }
}

@test "secondary opt-in: messaging opted in with SYNAPSE_JWT_LOGIN=off and MATRIX_IDENTITY=namespaced on both colours enables messaging and leaves messages unpinned" {
    secondary_install rat.pilot.example 'rat.alpha.example'
    secondary_optin 'messaging'
    chat_switches
    verdict_enable calendar messaging
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{"content":false,"elections":false,"files":false,"handover":false,"newsletter":false,"vault":false,"votes":false},"pinned_off_modules":["content","elections","files","handover","newsletter","vault","votes"]}' ] || { echo "$output"; return 1; }
}

@test "secondary opt-in: a malformed opt-in refuses a create on a secondary host outright, and never stops the primary host" {
    local bad
    for bad in 'bogus' 'newsletter' 'files files' 'files,votes'; do
        sed -i '/^PILOT_TENANT_HOST=/d; /^SECONDARY_TENANT_HOSTS=/d; /^SECONDARY_TENANT_MODULES=/d; /^PLATFORM_DOMAIN=/d' "${GREMION_ROOT}/etc/env/state.env"
        secondary_install rat.pilot.example 'rat.alpha.example'
        secondary_optin "$bad"
        verdict_enable calendar
        : > "$ORDER"
        queue create
        run "$EXEC" --once
        create_refused_before_phase_a || { echo "opt-in '${bad}' was accepted"; return 1; }
        grep -q 'SECONDARY_TENANT_MODULES.*nothing was created' "${GREMION_ROOT}/events.log" || { echo "no reason for '${bad}'"; cat "${GREMION_ROOT}/events.log"; return 1; }
    done
    # the primary host is judged by PILOT_TENANT_HOST alone
    sed -i '/^PILOT_TENANT_HOST=/d; /^SECONDARY_TENANT_HOSTS=/d; /^SECONDARY_TENANT_MODULES=/d; /^PLATFORM_DOMAIN=/d' "${GREMION_ROOT}/etc/env/state.env"
    secondary_install rat.alpha.example 'canary.example.org'
    secondary_optin 'bogus'
    verdict_enable calendar votes
    : > "$ORDER"
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{}}' ] || { echo "$output"; return 1; }
}

@test "secondary opt-in: the opt-in key does not change a create on the primary host or an install without secondary hosts, byte for byte" {
    secondary_install rat.alpha.example 'canary.example.org'
    secondary_optin 'files votes'
    verdict_enable calendar votes files
    queue create
    run "$EXEC" --once
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run sed -n 2p "${GREMION_ROOT}/config-seen"
    [ "$output" = '{"brand":{"product":"Ratsportal","org_short":"AR"},"modules":{}}' ] || { echo "$output"; return 1; }
}
