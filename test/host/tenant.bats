#!/usr/bin/env bats
# Tests for infra/host/bin/gremion-tenant (TASK-043 TDD 13), the host half of
# the customer lifecycle. Unit only: docker is a recording shim that plays the
# tenant-create one-shot, and the sibling gremion-vendor-mail is a recording
# stub. The release is laid out the way <root>/current is on a host.
# Run: bats test/host/tenant.bats

load 'test_helper/host'

OP='8d6b9c7e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'
CUSTOMER='0192f0c4-0000-7000-8000-00000000c001'

setup() {
    setup_host_root
    REL="${GREMION_ROOT}/current"
    mkdir -p "${REL}/infra/host/bin" "${REL}/infra/host/lib/executor" "${REL}/docker/keycloak"
    cp "${HOST_SRC}/lib/customer-ops.sh" "${REL}/infra/host/lib/"
    cp "${HOST_SRC}/lib/executor/db.sh" "${REL}/infra/host/lib/executor/"
    # TRD-092: the host verbs record the access first (lib/access-log.sh -> oac.record_access)
    cp "${HOST_SRC}/lib/access-log.sh" "${REL}/infra/host/lib/"
    export GREMION_EXECUTOR_PG_CONTAINER=t092-pg-fixture
    cp "${HOST_SRC}/bin/gremion-tenant" "${REL}/infra/host/bin/"
    cp "${HOST_SRC}/lib/common.sh" "${REL}/infra/host/lib/"
    cp "${KERNEL_ROOT}/docker/keycloak/realm-export.ops.json" "${REL}/docker/keycloak/"
    LAUNCHER="${REL}/infra/host/bin/gremion-tenant"
    ORDER="${GREMION_ROOT}/order.log"
    : > "$ORDER"
    export ORDER
    # The sibling vendor-mail launcher: records its arguments in the step order.
    cat > "${REL}/infra/host/bin/gremion-vendor-mail" <<'STUB'
#!/usr/bin/env bash
printf 'vendor-mail %s\n' "$*" >> "$ORDER"
[ -f "${GREMION_ROOT}/vendor-mail-fails" ] && exit 1
# a ledger-like stub (the real launcher lists first and issues only when absent, G2): it
# creates the principal on its first call and records that; created.log is append-only
grep -qx principal "${GREMION_ROOT}/done.ledger" 2>/dev/null || { echo principal >> "${GREMION_ROOT}/created.log"; echo principal >> "${GREMION_ROOT}/done.ledger"; }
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
BOARD_PG_PASSWORD=unit-board-secret
CALENDAR_PG_PASSWORD=unit-calendar-secret
CONTENT_PG_PASSWORD=unit-content-secret
FINANCE_PG_PASSWORD=unit-finance-secret
HANDOVER_PG_PASSWORD=unit-handover-secret
NEWSLETTER_PG_PASSWORD=unit-newsletter-secret
VAULT_PG_PASSWORD=unit-vault-secret
GOVERNANCE_PG_PASSWORD=unit-governance-secret
KEYCLOAK_ADMIN=admin
KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-state-secret
TRAEFIK_CERT_RESOLVER=le-http
EDGE_BIND_IP=192.0.2.10
EDGE_BIND_IP6=2001:db8::a
ENV
    printf 'STACK=guardstack\nCOLOUR=blue\nTENANT_SECRETS_DIR=%s/tenant-secrets\n' "$GREMION_ROOT" > "${GREMION_ROOT}/etc/env/app-blue.env"
    printf '{"brand":{"product":"Rat","org_short":"MS"}}\n' > "${GREMION_ROOT}/tenant-config.json"
    shim_docker
}

teardown() {
    teardown_host_root
}

# shim_docker — `docker compose ... run ... tenant-create <verb> ...` appends
# `tc <verb> <slug>` to the step order and answers as the container would;
# the two kernel-api runs append `run kernel-migrate|catalogue-sync <id>` and
# keep their whole argv in run-argv.log; `ps -q` and `compose config
# --services` are stable unless a test says not. stop-after-<step> kills the
# creating shell right after that step (a stop, not a failed step);
# hang-<kernel step> makes that run last until `docker kill` stops the
# container that `docker ps` finds by the run's own label.
shim_docker() {
    shim docker '
stop_after() {
  [ -f "$GREMION_ROOT/stop-after-$1" ] || return 0
  rm -f "$GREMION_ROOT/stop-after-$1"
  kill -KILL "$(cat "$GREMION_ROOT/create.pid")"
}
kernel_run() {
  key="$1"; shift
  id="$*"; id="${id##*--customer }"; id="${id%% *}"
  printf "run %s %s\n" "$key" "$id" >> "$ORDER"
  printf "%s\n" "$*" >> "$GREMION_ROOT/run-argv.log"
  [ -f "$GREMION_ROOT/fail-$key" ] && exit 1
  if [ -f "$GREMION_ROOT/hang-$key" ]; then
    prev=""; for a in "$@"; do [ "$prev" = --label ] && case "$a" in gremion.kernel-run=*) printf "%s" "$a" > "$GREMION_ROOT/running-label" ;; esac; prev="$a"; done
    i=0; while [ ! -f "$GREMION_ROOT/stopped" ] && [ "$i" -lt 100 ]; do sleep 0.2; i=$((i + 1)); done
    [ -f "$GREMION_ROOT/stopped" ] && exit 137
    touch "$GREMION_ROOT/hang-completed"; exit 0
  fi
  echo "$key done $id" >> "$GREMION_ROOT/kernel.ledger"
  stop_after "$key"
  exit 0
}
case " $* " in
  *" exec "*" psql "*)
    # oac.record_access (TRD-092): the record id
    cat > /dev/null; echo "0192f0c4-0000-7000-8000-0000000000ac"; exit 0 ;;
  *" ps -q --filter label=gremion.kernel-run="*)
    if [ -f "$GREMION_ROOT/running-label" ] && [ ! -f "$GREMION_ROOT/stopped" ]; then
      case " $* " in *" label=$(cat "$GREMION_ROOT/running-label") "*) echo c0ffee ;; esac
    fi
    exit 0 ;;
  *" kill c0ffee "*) printf "%s\n" "$*" >> "$GREMION_ROOT/kills.log"; touch "$GREMION_ROOT/stopped"; exit 0 ;;
  *" run "*" kernel-api-migrate "*) kernel_run kernel-migrate "$@" ;;
  *" run "*" kernel-api "*) kernel_run catalogue-sync "$@" ;;
  *" run "*" tenant-create "*)
    all="$*"
    # the bootstrap-provisioner scratch mount (TASK-043b F1), before the args go
    od=""; for a in "$@"; do case "$a" in *:/run/secrets/provisioner-out) od="${a%:/run/secrets/provisioner-out}" ;; esac; done
    rest="${all##* tenant-create }"
    set -- $rest
    verb="$1"; slug="${2:-}"
    printf "tc %s %s\n" "$verb" "$slug" >> "$ORDER"
    # the state of the credential directory when the container starts: a bind source that is missing then is made by the daemon, as root
    if [ -d "$GREMION_ROOT/etc/secrets/governance" ]; then echo "$verb present $(stat -c %a "$GREMION_ROOT/etc/secrets/governance")" >> "$GREMION_ROOT/gov-dir-at-run"; else echo "$verb absent" >> "$GREMION_ROOT/gov-dir-at-run"; fi
    # the same for the per-customer secrets directory (TENANT_SECRETS_DIR of app-blue.env, #85)
    if [ -d "$GREMION_ROOT/tenant-secrets" ]; then echo "$verb present $(stat -c %a "$GREMION_ROOT/tenant-secrets")" >> "$GREMION_ROOT/ts-dir-at-run"; else echo "$verb absent" >> "$GREMION_ROOT/ts-dir-at-run"; fi
    [ -f "$GREMION_ROOT/fail-$verb" ] && exit 1
    case "$verb" in
      phase-a|phase-b)
        # a stand-in for runPhase: done.ledger lists the steps already done; a step is
        # created (appended to created.log, unconditionally) only when absent from it,
        # and phase B / activate refuse to run out of order like the real ledger does
        if [ "$verb" = phase-b ]; then
          for r in realm database broker mail_principal_issued; do
            grep -qx "$r" "$GREMION_ROOT/done.ledger" 2>/dev/null || { echo "STEP_OUT_OF_ORDER: $r not done" >&2; exit 1; }
          done
        fi
        for r in $([ "$verb" = phase-a ] && echo "realm database broker" || echo accounts); do
          grep -qx "$r" "$GREMION_ROOT/done.ledger" 2>/dev/null && continue
          echo "$r" >> "$GREMION_ROOT/created.log"; echo "$r" >> "$GREMION_ROOT/done.ledger"
        done
        # phase B activates unless the host defers it to after the router (H3)
        if [ "$verb" = phase-b ]; then case " $all " in *" --defer-activation "*) ;; *) touch "$GREMION_ROOT/active" ;; esac; fi ;;
      record-step) grep -qx mail_principal_issued "$GREMION_ROOT/done.ledger" 2>/dev/null || echo mail_principal_issued >> "$GREMION_ROOT/done.ledger" ;;
      activate)
        grep -qx accounts "$GREMION_ROOT/done.ledger" 2>/dev/null || { echo "STEP_OUT_OF_ORDER: accounts not done" >&2; exit 1; }
        touch "$GREMION_ROOT/active" ;;
      bootstrap-provisioner)
        # docker copies a name-only -e from its caller: the admin credential
        # must be in THIS process environment, and the one-shot writes the SA
        # secret where TENANT_PROVISIONER_SECRET_FILE points (the scratch mount).
        case " $all " in *" -e KEYCLOAK_ADMIN_PASSWORD "*) ;; *) echo "no name-only -e KEYCLOAK_ADMIN_PASSWORD" >&2; exit 1 ;; esac
        case " $all " in *" -e TENANT_PROVISIONER_SECRET_FILE=/run/secrets/provisioner-out/tenant_provisioner "*) ;; *) echo "no scratch TENANT_PROVISIONER_SECRET_FILE" >&2; exit 1 ;; esac
        # The image runs as root: without --user the 0600 secret lands root-owned and the deploy user cannot move it.
        case " $all " in *" --user "*) ;; *) echo "bootstrap-provisioner must run as the deploy user" >&2; exit 1 ;; esac
        [ -n "${KEYCLOAK_ADMIN:-}" ] && [ -n "${KEYCLOAK_ADMIN_PASSWORD:-}" ] || { echo "no admin credential in the environment" >&2; exit 1; }
        printf "%s" "$KEYCLOAK_ADMIN_PASSWORD" > "$GREMION_ROOT/kc-pw-seen"
        [ -n "$od" ] && [ -d "$od" ] || { echo "no scratch mount" >&2; exit 1; }
        [ -f "$GREMION_ROOT/bootstrap-writes-nothing" ] || printf "unit-provisioner-sa-secret\n" > "$od/tenant_provisioner"
        # an operator interrupt DURING the one-shot: the secret is already in the
        # scratch directory when the launcher receives the signal (r2 verifier)
        if [ -f "$GREMION_ROOT/bootstrap-signal" ]; then
          i=0; while [ ! -s "$GREMION_ROOT/launcher.pid" ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
          kill -s "$(cat "$GREMION_ROOT/bootstrap-signal")" "$(cat "$GREMION_ROOT/launcher.pid")"
        fi ;;
      status)
        if [ -f "$GREMION_ROOT/customer-status" ]; then st="$(cat "$GREMION_ROOT/customer-status")"
        elif [ -f "$GREMION_ROOT/active" ]; then st=active; else st=provisioning; fi
        printf "{\"slug\":\"%s\",\"customerId\":\"0192f0c4-0000-7000-8000-00000000c001\",\"status\":\"%s\"}\n" "$slug" "$st" ;;
      adopt-kernel-roster)
        if [ -f "$GREMION_ROOT/adopt-answer" ]; then cat "$GREMION_ROOT/adopt-answer"
        else
          # idempotent like the real verb: a customer that is there already answers already_kernel
          if grep -qx roster "$GREMION_ROOT/kernel.ledger" 2>/dev/null; then st=already_kernel; else st=adopted; echo roster >> "$GREMION_ROOT/kernel.ledger"; fi
          printf "{\"verb\":\"adopt-kernel-roster\",\"slug\":\"%s\",\"roster\":{\"status\":\"%s\",\"projection\":{\"projected\":2,\"failed\":0,\"totpRequired\":0}}}\n" "$slug" "$st"
        fi
        [ -f "$GREMION_ROOT/adopt-exit-1" ] && exit 1
        stop_after adopt ;;
      render-router)
        printf "# tenant-%s.yml\nhttp:\n  routers:\n    tenant-%s:\n      rule: \"Host(\`x\`)\"\n    tenant-%s.kc:\n      rule: \"x\"\n" "$slug" "$slug" "$slug" ;;
      init)
        # the container writes the ops client secret beside the tenant secrets (first run only)
        mkdir -p "$GREMION_ROOT/tenant-secrets"
        [ -s "$GREMION_ROOT/etc/secrets/control-panel/client_secret" ] || [ -f "$GREMION_ROOT/no-ops-secret" ] \
          || echo unit-ops-client-secret > "$GREMION_ROOT/tenant-secrets/platform_client_control-panel" ;;
      export)
        # the container writes into the bind source (the host dir behind -v <dir>:/export)
        xd=""; for a in $all; do case "$a" in *:/export) xd="${a%:/export}" ;; esac; done
        printf "%s\n" "$all" > "$GREMION_ROOT/export-argv"
        if [ -n "$xd" ] && [ -f "$GREMION_ROOT/export-badmode" ]; then : > "$xd/manifest.json"; chmod 644 "$xd/manifest.json"; fi ;;
      reconcile)
        if [ -f "$GREMION_ROOT/smtp-drift" ] && [ "$2" != --verify-only ]; then echo "{\"repairHost\":[\"smtp-server\"]}"; else echo "{\"repairHost\":[]}"; fi ;;
    esac
    exit 0 ;;
  *" ps -q "*)
    n=3; [ -f "$GREMION_ROOT/extra-container" ] && [ -f "$GREMION_ROOT/after" ] && n=4
    i=0; while [ "$i" -lt "$n" ]; do echo "c$i"; i=$((i + 1)); done; exit 0 ;;
  *" config --services "*) echo gremion-ui; echo control-panel; exit 0 ;;
esac
exit 0'
}

steps() { cat "$ORDER"; }

refute_state_secrets() {
    local v
    for v in unit-pg-root-secret unit-board-secret unit-calendar-secret unit-vault-secret unit-governance-secret \
             unit-kc-admin-state-secret unit-provisioner-sa-secret; do
        ! grep -qF -- "$v" "$SHIM_LOG" || { echo "secret ${v} on a docker argv"; cat "$SHIM_LOG"; return 1; }
        [[ "$output" != *"$v"* ]] || { echo "secret ${v} printed"; return 1; }
    done
}

# TASK-043d-1 (D10): the create path is customer_create in lib/customer-ops.sh,
# the function the executor's handler calls; the verb `gremion-tenant create`
# is decommissioned (A7 below). These cases drive the library function itself.
lib_create() {   # <customer_create args...>
    run bash -c 'set -euo pipefail; . "$1/common.sh"; . "$1/customer-ops.sh"; shift; setup_paths; echo $$ > "${GREMION_ROOT}/create.pid"; customer_create "$@"' _ \
        "${REL}/infra/host/lib" "$@"
}
create() {
    lib_create alpha-rat --host rat.alpha.example --config "${GREMION_ROOT}/tenant-config.json" \
        --it-admin it@alpha.example --council-admin rat@alpha.example --enable calendar,vault --operator "$OP"
}

@test "A7: gremion-tenant create is refused with exit 2 before anything runs: no docker call, no row, no ledger step" {
    run "$LAUNCHER" create alpha-rat --host rat.alpha.example --config "${GREMION_ROOT}/tenant-config.json" \
        --it-admin it@alpha.example --council-admin rat@alpha.example --operator "$OP"
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"decommissioned"* ]]
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
    [ ! -s "$ORDER" ]
}

@test "gremion-tenant exists and is executable" {
    [ -x "${HOST_SRC}/bin/gremion-tenant" ]
}

@test "create runs phase A, the host mail step, record-step, phase B, then the router, in that order" {
    create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run steps
    [ "${lines[0]}" = "tc phase-a alpha-rat" ]
    [ "${lines[1]}" = "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat" ]
    [ "${lines[2]}" = "tc record-step alpha-rat" ]
    [ "${lines[3]}" = "tc phase-b alpha-rat" ]
    [ "${lines[4]}" = "tc status alpha-rat" ]
    [ "${lines[5]}" = "run kernel-migrate ${CUSTOMER}" ]
    [ "${lines[6]}" = "run catalogue-sync ${CUSTOMER}" ]
    [ "${lines[7]}" = "tc adopt-kernel-roster alpha-rat" ]
    [ "${lines[8]}" = "tc render-router alpha-rat" ]
    [ "${lines[9]}" = "tc activate alpha-rat" ]
    [ "${#lines[@]}" -eq 10 ]
    [[ "$output" != *"@@executor-"* ]]
    grep -qF '    tenant-alpha-rat.kc:' "${GREMION_ROOT}/etc/edge/tenant-alpha-rat.yml"
    assert_recorded docker '--operator 8d6b9c7e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'
    assert_recorded docker '--enable calendar,vault'
    assert_recorded docker ':/run/gremion/tenant-config.json:ro'
}

# PLAN-mail-transport M2: relay mode. gremion-mail is a recording stub here (its
# own behaviour is test/host/mail-transport.bats); these cases prove the WIRING:
# no vendor-mail call at all, the same 8-step order, and the relay descriptor on
# the container calls that read the stamp back.
relay_front() {
    cat > "${REL}/infra/host/bin/gremion-mail" <<'STUB'
#!/usr/bin/env bash
case "$1" in
  transport) echo relay ;;
  sender-json) echo '{"mode":"relay","host":"relay.example.net","port":587,"fromAddress":"no-reply@example.org","user":"u@example.org"}' ;;
  realm-smtp) printf 'mail %s
' "$*" >> "$ORDER"; [ -f "${GREMION_ROOT}/mail-fails" ] && exit 1 ;;
esac
exit 0
STUB
    chmod +x "${REL}/infra/host/bin/gremion-mail"
}

@test "relay create: phase A, the shared relay sender, record-step, phase B -- the same order, no vendor-mail call, the descriptor on record-step and phase B" {
    relay_front
    create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run steps
    [ "${lines[0]}" = "tc phase-a alpha-rat" ]
    [ "${lines[1]}" = "mail realm-smtp --realm alpha-rat --tenant alpha_rat" ]
    [ "${lines[2]}" = "tc record-step alpha-rat" ]
    [ "${lines[3]}" = "tc phase-b alpha-rat" ]
    [ "${lines[4]}" = "tc status alpha-rat" ]
    [ "${lines[5]}" = "run kernel-migrate ${CUSTOMER}" ]
    [ "${lines[6]}" = "run catalogue-sync ${CUSTOMER}" ]
    [ "${lines[7]}" = "tc adopt-kernel-roster alpha-rat" ]
    [ "${lines[8]}" = "tc render-router alpha-rat" ]
    [ "${lines[9]}" = "tc activate alpha-rat" ]
    [ "${#lines[@]}" -eq 10 ]
    [[ "$output" != *"vendor-mail"* ]]
    # the descriptor rides record-step and phase B (the container reads no mail.env) -- and ONLY those
    [ "$(grep -c -- '--sender-json' "$SHIM_LOG")" -eq 2 ] || { cat "$SHIM_LOG"; return 1; }
    grep -E 'record-step.*--sender-json' "$SHIM_LOG" >/dev/null
    grep -E 'phase-b.*--sender-json' "$SHIM_LOG" >/dev/null
}

@test "H3: a router failure leaves the customer NOT active: activate runs only after the router is written" {
    touch "${GREMION_ROOT}/fail-render-router"
    create
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    run steps
    [[ "$output" == *"tc phase-b alpha-rat"* ]] || { steps; return 1; }
    assert_absent 'tc activate' "$ORDER" "activate must not run when the router failed"
    [ ! -e "${GREMION_ROOT}/active" ] || { echo "customer marked active without a route"; return 1; }
    [ ! -e "${GREMION_ROOT}/etc/edge/tenant-alpha-rat.yml" ]
}

@test "H6: a create whose phase B failed re-runs to success and creates nothing twice" {
    touch "${GREMION_ROOT}/fail-phase-b"
    create
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/active" ]
    rm -f "${GREMION_ROOT}/fail-phase-b"
    create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    [ -e "${GREMION_ROOT}/active" ]
    grep -qF '    tenant-alpha-rat.kc:' "${GREMION_ROOT}/etc/edge/tenant-alpha-rat.yml"
    # the host re-ran the WHOLE sequence in order (phase B refuses to run otherwise)...
    [ "$(grep -c '^tc phase-a ' "$ORDER")" -eq 2 ] && [ "$(grep -c '^tc phase-b ' "$ORDER")" -eq 2 ] || { steps; return 1; }
    # ...and keycloak realm, kernel database, broker account, mail principal, first accounts exist once each
    [ "$(sort "${GREMION_ROOT}/created.log" | uniq -c | awk '$1 != 1' | wc -l)" -eq 0 ] || { cat "${GREMION_ROOT}/created.log"; return 1; }
    [ "$(sort "${GREMION_ROOT}/created.log" | tr '\n' ' ')" = "accounts broker database principal realm " ] || { cat "${GREMION_ROOT}/created.log"; return 1; }
    # the router already in place is replaced, not duplicated, and no temp file is left
    create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(find "${GREMION_ROOT}/etc/edge" -name '*tenant-alpha-rat*' | wc -l)" -eq 1 ]
}

# stopped_then_rerun <step> -- the creating shell is killed right after <step>; the same create run again ends
# active, on the new user management, with every step of the block run again and nothing made twice.
stopped_then_rerun() {
    touch "${GREMION_ROOT}/stop-after-$1"
    create
    [ "$status" -ne 0 ] || { echo "the create was not stopped: $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/active" ] || { echo "active after a stop"; return 1; }
    : > "$ORDER"
    create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    [ -e "${GREMION_ROOT}/active" ]
    [[ "$output" != *"@@executor-"* ]] || { echo "an open point after the rerun: $output"; return 1; }
    [ "$(grep -c -e '^run kernel-migrate ' -e '^run catalogue-sync ' -e '^tc adopt-kernel-roster ' "$ORDER")" -eq 3 ] || { steps; return 1; }
    [ "$(grep -cx roster "${GREMION_ROOT}/kernel.ledger")" -eq 1 ]
    [ "$(sort "${GREMION_ROOT}/created.log" | tr '\n' ' ')" = "accounts broker database principal realm " ] || { cat "${GREMION_ROOT}/created.log"; return 1; }
}

@test "a create stopped after the kernel migration re-runs to the same state" { stopped_then_rerun kernel-migrate; }
@test "a create stopped after the catalogue sync re-runs to the same state" { stopped_then_rerun catalogue-sync; }
@test "a create stopped after the adoption re-runs to the same state (the adoption answers already_kernel)" { stopped_then_rerun adopt; }

@test "a step of the user management that fails does not fail the creation: router and activation run, one line names the step and the command" {
    touch "${GREMION_ROOT}/fail-catalogue-sync"
    create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    [ -e "${GREMION_ROOT}/active" ]
    [ "$(grep -c '^@@executor-open catalogue-sync .*repeat with: gremion-tenant adopt-kernel-roster alpha-rat --reason <text>$' <<< "$output")" -eq 1 ] || { echo "$output"; return 1; }
    assert_absent 'adopt-kernel-roster' "$ORDER" "no adoption after a failed sync"
}

@test "a second create of a customer that is active runs no migration, sync or adoption" {
    touch "${GREMION_ROOT}/fail-kernel-migrate"
    create
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    rm -f "${GREMION_ROOT}/fail-kernel-migrate"
    : > "$ORDER"
    create
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    assert_absent '^run |adopt-kernel-roster' "$ORDER" "an existing customer was switched by a rerun of its creation"
    [[ "$output" == *"@@executor-note "*"already active"* ]] || { echo "$output"; return 1; }
}

# ── gremion-tenant adopt-kernel-roster: the repeat command ──────────────────
ADOPT_REASON="unit-test reason text"
adopt_verb() {   # [verb args...]
    shim flock '[ -f "$GREMION_ROOT/lock-held" ] && exit 1; exit 0'
    echo "${CUSTOMER_IS:-active}" > "${GREMION_ROOT}/customer-status"
    run "$LAUNCHER" adopt-kernel-roster alpha-rat "$@"
}

@test "adopt-kernel-roster: --reason is required (exit 2) and nothing runs" {
    adopt_verb
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"adopt-kernel-roster needs --reason"* ]] || { echo "$output"; return 1; }
    [ ! -s "$ORDER" ]
}

@test "adopt-kernel-roster: the access is recorded before any container starts, then status, migration, sync, adoption" {
    adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run steps
    [ "${lines[0]}" = "tc status alpha-rat" ]
    [ "${lines[1]}" = "run kernel-migrate ${CUSTOMER}" ]
    [ "${lines[2]}" = "run catalogue-sync ${CUSTOMER}" ]
    [ "${lines[3]}" = "tc adopt-kernel-roster alpha-rat" ]
    [ "${#lines[@]}" -eq 4 ]
    local record run_line
    record="$(grep -n 'action=host_adopt_kernel_roster' "$SHIM_LOG" | head -n 1)"
    run_line="$(grep -n ' run --rm ' "$SHIM_LOG" | head -n 1)"
    [ -n "$record" ] && [ -n "$run_line" ] || { cat "$SHIM_LOG"; return 1; }
    [ "${record%%:*}" -lt "${run_line%%:*}" ] || { echo "a container ran before the access record"; cat "$SHIM_LOG"; return 1; }
}

@test "adopt-kernel-roster: the two kernel-api runs carry the whole node command, --retire-dump on the migration, and no secret" {
    adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    local argv="${GREMION_ROOT}/run-argv.log"
    [ "$(wc -l < "$argv")" -eq 2 ] || { cat "$argv"; return 1; }
    assert_present "--env-file ${GREMION_ROOT}/etc/env/app-blue.env run --rm --no-deps --pull never -T --label gremion\.kernel-run=[0-9-]+ kernel-api-migrate node services/kernel-api/dist/index.js migrate --customer ${CUSTOMER} --retire-dump\$" "$argv"
    assert_present "--label org.gremion.events-metrics= --label gremion\.kernel-run=[0-9-]+ kernel-api node services/kernel-api/dist/index.js authz sync --customer ${CUSTOMER}\$" "$argv"
    assert_absent 'secret|password|PASSWORD|SECRET' "$argv" 'a secret on a kernel-api argv'
    refute_state_secrets
}

@test "adopt-kernel-roster: a migration that does not end is stopped at the time limit by its own label, and is a failed step" {
    touch "${GREMION_ROOT}/hang-kernel-migrate"
    GREMION_KERNEL_RUN_LIMIT_SECONDS=2 adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 1 ] || { echo "status=$status $output"; steps; return 1; }
    [ ! -e "${GREMION_ROOT}/hang-completed" ] || { echo "the run was waited out: $output"; return 1; }
    [ "$(cat "${GREMION_ROOT}/kills.log")" = "kill c0ffee" ] || { cat "${GREMION_ROOT}/kills.log"; return 1; }
    [[ "$output" == *"did not end within 2 s"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"stopped at step kernel-migrate"* ]] || { echo "$output"; return 1; }
    assert_absent 'catalogue-sync|adopt-kernel-roster' "$ORDER" "a step ran after the stopped migration"
}

@test "a create whose catalogue sync does not end goes on at the time limit, with the open point" {
    touch "${GREMION_ROOT}/hang-catalogue-sync"
    GREMION_KERNEL_RUN_LIMIT_SECONDS=2 create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    [ ! -e "${GREMION_ROOT}/hang-completed" ] || { echo "the run was waited out: $output"; return 1; }
    [ -e "${GREMION_ROOT}/active" ]
    [ "$(cat "${GREMION_ROOT}/kills.log")" = "kill c0ffee" ] || { cat "${GREMION_ROOT}/kills.log"; return 1; }
    [[ "$output" == *"@@executor-open catalogue-sync "* ]] || { echo "$output"; return 1; }
    assert_absent 'adopt-kernel-roster' "$ORDER" "adopted after a stopped sync"
}

@test "the run watchdog ends with the shell that started the run, also when the script itself lives on" {
    local flag="${GREMION_ROOT}/limit-flag" t0=$SECONDS
    # `sleep 2` stands for the shell of the run; this script lives on, waiting for the watchdog
    run timeout 45 bash -c 'set -euo pipefail; . "$1/common.sh"; . "$1/customer-ops.sh"
        sleep 2 > /dev/null 2>&1 3>&- & p=$!
        kernel_run_watchdog unit-label 30 "$2" "$p" < /dev/null > /dev/null 2>&1 3>&- & w=$!
        wait "$w"' _ "${REL}/infra/host/lib" "$flag"
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    (( SECONDS - t0 < 20 )) || { echo "it ran on for $((SECONDS - t0)) s"; return 1; }
    [ ! -s "$flag" ]
}

@test "adopt-kernel-roster takes the host lock: busy -> exit 3, nothing recorded, nothing run" {
    touch "${GREMION_ROOT}/lock-held"
    adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 3 ] || { echo "status=$status $output"; return 1; }
    [ ! -s "$ORDER" ]
    assert_absent 'host_adopt_kernel_roster' "$SHIM_LOG" "recorded while the host was busy"
}

# refused_for <status> -- only an active customer is switched by this verb
refused_for() {
    CUSTOMER_IS="$1" adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 2 ] || { echo "status=$status $output"; steps; return 1; }
    [[ "$output" == *"$2"* ]] || { echo "$output"; return 1; }
    assert_absent '^run |adopt-kernel-roster' "$ORDER" "a $1 customer was switched"
}
@test "adopt-kernel-roster refuses a customer that is still being created and says to repeat the creation" { refused_for provisioning 'repeat its creation'; }
@test "adopt-kernel-roster refuses a suspended customer" { refused_for suspended 'suspended'; }

# stops_at <step> -- exit 1 naming the step
stops_at() {
    adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 1 ] || { echo "status=$status $output"; steps; return 1; }
    [[ "$output" == *"stopped at step $1"* ]] || { echo "$output"; return 1; }
}
@test "adopt-kernel-roster: a failed migration exits 1 naming the step; no sync, no adoption" {
    touch "${GREMION_ROOT}/fail-kernel-migrate"
    stops_at kernel-migrate
    assert_absent 'catalogue-sync|adopt-kernel-roster' "$ORDER" "a step ran after the failed migration"
}
@test "adopt-kernel-roster: a failed catalogue sync exits 1 naming the step; no adoption" {
    touch "${GREMION_ROOT}/fail-catalogue-sync"
    stops_at catalogue-sync
    assert_absent 'adopt-kernel-roster' "$ORDER" "adopted after a failed sync"
}
@test "adopt-kernel-roster: an answer of pending exits 1 although the container verb exits 0" {
    echo '{"verb":"adopt-kernel-roster","slug":"alpha-rat","roster":{"status":"pending","code":"catalogue_not_synced","next":"x"}}' > "${GREMION_ROOT}/adopt-answer"
    stops_at roster
    [[ "$output" == *"pending catalogue_not_synced"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"the customer works as before"* ]] || { echo "$output"; return 1; }
}
# roles_left <roster json> <whose roles> -- the customer IS on the new user management: said so, never "as before"
roles_left() {
    printf '{"verb":"adopt-kernel-roster","slug":"alpha-rat","roster":%s}\n' "$1" > "${GREMION_ROOT}/adopt-answer"
    adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"alpha-rat is on the new user management, but the realm roles of $2 did not follow. Repeat: gremion-tenant adopt-kernel-roster alpha-rat --reason <text>"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"works as before"* ]] || { echo "$output"; return 1; }
}
@test "adopt-kernel-roster: a move whose realm roles did not follow says the customer is on the new user management" {
    roles_left '{"status":"adopted","projection":{"projected":1,"failed":1}}' '1 administrator(s)'
}
@test "adopt-kernel-roster: a repeat that reaches not every administrator says the same, with the count" {
    roles_left '{"status":"already_kernel","projection":{"projected":0,"failed":2}}' '2 administrator(s)'
}
@test "adopt-kernel-roster: a repeat whose projection fails as a whole (verb exit 1) says the same, without a count" {
    touch "${GREMION_ROOT}/adopt-exit-1"
    roles_left '{"status":"failed","code":"error","onKernel":true}' 'its administrators'
}
@test "adopt-kernel-roster: a verb that gives no answer: whether the customer was switched is not known" {
    echo 'nothing to see' > "${GREMION_ROOT}/adopt-answer"
    adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"stopped at step roster without an answer; whether alpha-rat is on the new user management is not known"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"works as before"* ]] || { echo "$output"; return 1; }
}
@test "adopt-kernel-roster: already_kernel is exit 0" {
    echo '{"verb":"adopt-kernel-roster","slug":"alpha-rat","roster":{"status":"already_kernel"}}' > "${GREMION_ROOT}/adopt-answer"
    adopt_verb --reason "$ADOPT_REASON"
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
}

@test "stalwart create: the container calls carry NO --sender-json (byte-identical to before)" {
    create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    assert_absent '--sender-json' "$SHIM_LOG" "stalwart mode must not pass --sender-json"
    run steps
    [ "${lines[1]}" = "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat" ]
}

@test "an unresolved MAIL_TRANSPORT fails create at the mail step: phase B does not run (the real front, no default)" {
    unset MAIL_TRANSPORT
    create
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    run steps
    [ "${lines[0]}" = "tc phase-a alpha-rat" ]
    [[ "$output" != *"vendor-mail"* && "$output" != *"phase-b"* && "$output" != *"record-step"* ]] || { steps; return 1; }
}

# The tenant-create container bind-mounts etc/secrets/governance read-write. A source that does not exist when
# the container starts is created by the daemon as root:root, and the deploy user can then neither chmod it nor
# rely on it: the host makes the directory first, on EVERY verb that starts the container, not only on `init`
# (an upgraded host runs reconcile before it ever runs init).
@test "every tenant-create run finds etc/secrets/governance made by the host beforehand, mode 700" {
    rm -rf "${GREMION_ROOT}/etc/secrets/governance"
    run "$LAUNCHER" reconcile alpha-rat
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ -s "${GREMION_ROOT}/gov-dir-at-run" ] || { echo "the container shim saw no run"; return 1; }
    ! grep -q absent "${GREMION_ROOT}/gov-dir-at-run" || { cat "${GREMION_ROOT}/gov-dir-at-run"; return 1; }
    grep -qx 'reconcile present 700' "${GREMION_ROOT}/gov-dir-at-run" || { cat "${GREMION_ROOT}/gov-dir-at-run"; return 1; }
}

# #85: the per-customer secrets directory (TENANT_SECRETS_DIR). The default, ./secrets/tenants, lies INSIDE the
# release tree: a redeploy replaces the tree and a build context copies it. app.env.tmpl therefore sets it outside
# the tree, and the host makes it, 0700 and the deploy user's, before EVERY run of the container (a bind source the
# daemon creates is root-owned), refusing a place that is inside the release tree, relative, or not a leaf apart
# from the tenant-create credential directory (gremion-ui/scripts/check-tenant-secrets-dir.mjs).
@test "every tenant-create run finds TENANT_SECRETS_DIR made by the host beforehand, mode 700" {
    rm -rf "${GREMION_ROOT}/tenant-secrets"
    run "$LAUNCHER" reconcile alpha-rat
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ -s "${GREMION_ROOT}/ts-dir-at-run" ] || { echo "the container shim saw no run"; return 1; }
    ! grep -q absent "${GREMION_ROOT}/ts-dir-at-run" || { cat "${GREMION_ROOT}/ts-dir-at-run"; return 1; }
    grep -qx 'reconcile present 700' "${GREMION_ROOT}/ts-dir-at-run" || { cat "${GREMION_ROOT}/ts-dir-at-run"; return 1; }
}

@test "a missing TENANT_SECRETS_DIR in the colour's env file is a precondition failure naming it (exit 2), before the container starts" {
    sed -i '/^TENANT_SECRETS_DIR=/d' "${GREMION_ROOT}/etc/env/app-blue.env"
    run "$LAUNCHER" reconcile alpha-rat
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"TENANT_SECRETS_DIR"* ]]
    [ ! -s "${GREMION_ROOT}/ts-dir-at-run" ] || { echo "the container ran anyway"; return 1; }
}

@test "a TENANT_SECRETS_DIR inside the release tree, a relative one, and one that contains a credential directory are each refused (exit 2)" {
    local bad
    for bad in "${REL}/secrets/tenants" "secrets/tenants" "${GREMION_ROOT}/etc/secrets" "${GREMION_ROOT}/etc/secrets/tenant-create" "${GREMION_ROOT}/etc/secrets/governance" "${GREMION_ROOT}/etc"; do
        sed -i '/^TENANT_SECRETS_DIR=/d' "${GREMION_ROOT}/etc/env/app-blue.env"
        printf 'TENANT_SECRETS_DIR=%s\n' "$bad" >> "${GREMION_ROOT}/etc/env/app-blue.env"
        : > "${GREMION_ROOT}/ts-dir-at-run"
        run "$LAUNCHER" reconcile alpha-rat
        [ "$status" -eq 2 ] || { echo "${bad}: status=$status $output"; return 1; }
        [[ "$output" == *"TENANT_SECRETS_DIR"* ]] || { echo "${bad}: $output"; return 1; }
        [ ! -s "${GREMION_ROOT}/ts-dir-at-run" ] || { echo "${bad}: the container ran anyway"; return 1; }
    done
}

@test "app.env.tmpl sets TENANT_SECRETS_DIR under etc/secrets, a leaf apart from tenant-create and the release tree" {
    local tmpl="${HOST_SRC}/templates/env/app.env.tmpl"
    [ "$(grep -c '^TENANT_SECRETS_DIR=' "$tmpl")" = 1 ]
    grep -qx 'TENANT_SECRETS_DIR=/opt/gremion/etc/secrets/tenants' "$tmpl"
    rm -f "${GREMION_ROOT}/etc/env/"*.env
    run "${HOST_SRC}/bin/gremion-init-secrets" --root "$GREMION_ROOT" --stack guardstack
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    local f
    for f in app-blue.env app-green.env; do
        [ "$(sed -n 's/^TENANT_SECRETS_DIR=//p' "${GREMION_ROOT}/etc/env/${f}")" = "/opt/gremion/etc/secrets/tenants" ]
    done
}

@test "relay suspend, resume and reconcile go through the front and hand the container the descriptor" {
    relay_front
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run "$LAUNCHER" resume alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run "$LAUNCHER" reconcile alpha-rat
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run steps
    [[ "$output" == *"mail realm-smtp --realm alpha-rat --tenant alpha_rat --revoke"* ]]
    [[ "$output" == *"mail realm-smtp --realm alpha-rat --tenant alpha_rat"$'
'* || "$output" == *"mail realm-smtp --realm alpha-rat --tenant alpha_rat" ]]
    [[ "$output" != *"vendor-mail"* ]]
    grep -E 'resume.*--sender-json' "$SHIM_LOG" >/dev/null
    grep -E 'reconcile.*--sender-json' "$SHIM_LOG" >/dev/null
}

@test "a failed host mail step stops before phase B and writes no router" {
    touch "${GREMION_ROOT}/vendor-mail-fails"
    create
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    run steps
    [ "${lines[0]}" = "tc phase-a alpha-rat" ]
    [[ "$output" != *"phase-b"* && "$output" != *"record-step"* && "$output" != *"render-router"* ]] || { steps; return 1; }
    [ ! -e "${GREMION_ROOT}/etc/edge/tenant-alpha-rat.yml" ]
}

@test "a failed phase A stops everything after it" {
    touch "${GREMION_ROOT}/fail-phase-a"
    create
    [ "$status" -eq 1 ]
    run steps
    [ "$output" = "tc phase-a alpha-rat" ]
}

@test "a kill between the temp file and the rename leaves no tenant-*.yml (and no temp file)" {
    shim mv 'exit 137'
    create
    [ "$status" -ne 0 ]
    run find "${GREMION_ROOT}/etc/edge" -name 'tenant-*.yml'
    [ -z "$output" ] || { echo "left: $output"; return 1; }
    run find "${GREMION_ROOT}/etc/edge" -name '.tenant-*'
    [ -z "$output" ] || { echo "temp left: $output"; return 1; }
}

@test "TRD-440: a container that appears during create fails it" {
    shim_docker
    # the fingerprint after phase B sees one more container
    shim mv 'touch "$GREMION_ROOT/after"; touch "$GREMION_ROOT/extra-container"; exec /bin/mv "$@"'
    create
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"TRD-440"* ]]
}

@test "no secret reaches an argv or the output" {
    create
    [ "$status" -eq 0 ]
    refute_state_secrets
}

@test "suspend: the container first, then the principal revoked" {
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run steps
    [ "${lines[0]}" = "tc suspend alpha-rat" ]
    [ "${lines[1]}" = "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat --revoke" ]
}

@test "resume: a fresh principal first (never --rotate), then the container" {
    run "$LAUNCHER" resume alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run steps
    [ "${lines[0]}" = "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat" ]
    [ "${lines[1]}" = "tc resume alpha-rat" ]
}

@test "suspend and resume take runtime/hostd.lock: busy host -> exit 3, nothing runs (TRD-044)" {
    command -v flock >/dev/null || skip "flock not installed"
    exec 8>>"${GREMION_ROOT}/runtime/hostd.lock"
    flock -n 8
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 3 ] || { echo "$status $output"; return 1; }
    [[ "$output" == *"busy"* ]]
    run "$LAUNCHER" resume alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 3 ]
    exec 8>&-
    run steps
    [ -z "$output" ]
}

@test "suspend and resume skip the lock when gremion-hostd already holds it" {
    command -v flock >/dev/null || skip "flock not installed"
    exec 8>>"${GREMION_ROOT}/runtime/hostd.lock"
    flock -n 8
    GREMION_HOST_LOCK_HELD=1 run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    exec 8>&-
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
}

@test "a failed revoke fails suspend, and the failure names the rerun that converges (TASK-043c)" {
    touch "${GREMION_ROOT}/vendor-mail-fails"
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 1 ]
    [[ "$output" == *"could not be revoked"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"rerun gremion-tenant suspend alpha-rat"* ]] || { echo "$output"; return 1; }
}

@test "suspend rerun after a failed host step: the container step runs again harmlessly and the rerun exits 0 (TASK-043c)" {
    touch "${GREMION_ROOT}/vendor-mail-fails"
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 1 ]
    rm -f "${GREMION_ROOT}/vendor-mail-fails"
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run steps
    [ "${lines[0]}" = "tc suspend alpha-rat" ]
    [ "${lines[1]}" = "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat --revoke" ]
    [ "${lines[2]}" = "tc suspend alpha-rat" ]
    [ "${lines[3]}" = "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat --revoke" ]
    [ "${#lines[@]}" -eq 4 ]
}

@test "resume after a half suspend (host step failed): a fresh issue, never --rotate, then the container (TASK-043c)" {
    touch "${GREMION_ROOT}/vendor-mail-fails"
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 1 ]
    rm -f "${GREMION_ROOT}/vendor-mail-fails"
    : > "$ORDER"
    run "$LAUNCHER" resume alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run steps
    [ "${lines[0]}" = "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat" ]
    [ "${lines[1]}" = "tc resume alpha-rat" ]
    [[ "$output" != *"--rotate"* && "$output" != *"--revoke"* ]]
}

@test "suspend and resume put no app password and no secret on an argv or in the output (TASK-043c)" {
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ]
    refute_state_secrets
    [[ "$output" != *"APP-PASSWORD"* ]]
    run "$LAUNCHER" resume alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ]
    refute_state_secrets
    [[ "$output" != *"APP-PASSWORD"* ]]
    ! grep -q 'APP-PASSWORD' "$SHIM_LOG"
}

@test "reconcile --apply rotates on the host when smtp-server is repair: host, then re-verifies" {
    touch "${GREMION_ROOT}/smtp-drift"
    run "$LAUNCHER" reconcile alpha-rat --apply --reason "unit-test reason text"
    [ "$status" -eq 0 ] || { echo "$output"; steps; return 1; }
    run steps
    [ "${lines[0]}" = "tc reconcile alpha-rat" ]
    [ "${lines[1]}" = "vendor-mail realm-smtp --realm alpha-rat --tenant alpha_rat --rotate" ]
    [ "${lines[2]}" = "tc reconcile --verify-only" ]
}

@test "reconcile without --apply only verifies, and never rotates" {
    touch "${GREMION_ROOT}/smtp-drift"
    run "$LAUNCHER" reconcile alpha-rat
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run steps
    [ "$output" = "tc reconcile --verify-only" ] || { echo "$output"; return 1; }
    [[ "$output" != *"vendor-mail"* ]]
}

@test "reconcile --apply: a crashed apply (no report) fails loudly and never rotates (review C, r2)" {
    touch "${GREMION_ROOT}/smtp-drift" "${GREMION_ROOT}/fail-reconcile"
    run "$LAUNCHER" reconcile alpha-rat --apply --reason "unit-test reason text"
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"no parseable report"* ]] || { echo "$output"; return 1; }
    run steps
    [[ "$output" != *"vendor-mail"* ]]
}

@test "usage: no operator, a bad slug, platform, and no active colour are exit 2" {
    run "$LAUNCHER" suspend alpha-rat
    [ "$status" -eq 2 ]
    run "$LAUNCHER" suspend 1ab --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 2 ]
    run "$LAUNCHER" suspend platform --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 2 ]
    rm -f "${GREMION_ROOT}/runtime/active-colour"
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 2 ]
    run steps
    [ -z "$output" ]
}

@test "operator add --no-mail is refused on a host with vendor mail (Q23)" {
    : > "${GREMION_ROOT}/etc/env/mail.env"
    run "$LAUNCHER" operator add ops@platform.example --no-mail
    [ "$status" -eq 2 ] || { echo "$output"; return 1; }
    run steps
    [ -z "$output" ]
}

@test "init renders the tenant-create credential files 0600 without an argv secret, then runs the container init" {
    run "$LAUNCHER" init
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    local d="${GREMION_ROOT}/etc/secrets/tenant-create" f
    for f in kernel_pg_admin module_pg_admin_calendar module_pg_admin_newsletter module_app_password_vault; do
        [ -s "${d}/${f}" ] || { echo "missing ${f}"; return 1; }
    done
    grep -qx 'postgresql://postgres:unit-pg-root-secret@postgres-guardstack:5432/postgres' "${d}/kernel_pg_admin"
    grep -qx 'postgresql://calendar:unit-calendar-secret@calendar-postgres:5432/postgres' "${d}/module_pg_admin_calendar"
    assert_mode_600 "${d}/kernel_pg_admin"
    # TASK-084-a: the governance server's admin credential (a file, never an argv) and the per-customer directory
    grep -qx 'postgresql://governance:unit-governance-secret@governance-postgres:5432/postgres' "${d}/governance_pg_admin"
    assert_mode_600 "${d}/governance_pg_admin"
    [ -d "${GREMION_ROOT}/etc/secrets/governance" ] || { echo "no etc/secrets/governance"; return 1; }
    [ "$(stat -c %a "${GREMION_ROOT}/etc/secrets/governance")" = 700 ] || { echo "etc/secrets/governance is mode $(stat -c %a "${GREMION_ROOT}/etc/secrets/governance")"; return 1; }
    run steps
    [ "${lines[0]}" = "tc bootstrap-provisioner " ] || { steps; return 1; }
    [ "${lines[1]}" = "tc init --panel-origin" ]
    refute_state_secrets
    # the ops client secret moved into the panel's directory, 0600, and left the tenant secrets
    [ "$(cat "${GREMION_ROOT}/etc/secrets/control-panel/client_secret")" = unit-ops-client-secret ]
    [ ! -e "${GREMION_ROOT}/tenant-secrets/platform_client_control-panel" ]
}

# TASK-084-a: the governance admin credential is derived from state.env on every
# init (byte-identical on a rerun); a missing password is a named exit-2 failure
# before anything is written; the per-customer files in etc/secrets/governance are
# tenant-create's and are never touched here.
@test "init keeps governance_pg_admin byte-identical on a rerun and never touches the per-customer files (TASK-084-a)" {
    run "$LAUNCHER" init
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local f="${GREMION_ROOT}/etc/secrets/tenant-create/governance_pg_admin" before
    before="$(sha256sum "$f")"
    printf 'postgresql://g_x_app:unit-customer-credential@governance-postgres:5432/t_x__governance\n' > "${GREMION_ROOT}/etc/secrets/governance/0192f1a23b4c7d5e8f60718293a4b5c6"
    : > "$ORDER"
    run "$LAUNCHER" init
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(sha256sum "$f")" = "$before" ] || { echo "governance_pg_admin changed"; return 1; }
    grep -q 'unit-customer-credential' "${GREMION_ROOT}/etc/secrets/governance/0192f1a23b4c7d5e8f60718293a4b5c6"
    ! grep -qF -- 'unit-governance-secret' "$SHIM_LOG" || { echo "the governance secret reached a docker argv"; return 1; }
    ! grep -qF -- 'governance_pg_admin' "$SHIM_LOG" || { echo "the governance admin file reached a docker argv"; return 1; }
}

@test "init without GOVERNANCE_PG_PASSWORD dies exit 2 naming it (TASK-084-a)" {
    sed -i '/^GOVERNANCE_PG_PASSWORD=/d' "${GREMION_ROOT}/etc/env/state.env"
    run "$LAUNCHER" init
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"GOVERNANCE_PG_PASSWORD is empty in"* ]] || { echo "$output"; return 1; }
}

# TASK-043b F1: every tenant-create verb reads the provisioner credential from
# the read-only etc/secrets/tenant-create mount; init is what puts it there.
@test "init bootstraps the provisioner ONCE: the SA secret lands in etc/secrets/tenant-create/tenant_provisioner 0600, the admin password only by a name-only -e (TASK-043b F1)" {
    run "$LAUNCHER" init
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; cat "$SHIM_LOG"; return 1; }
    local f="${GREMION_ROOT}/etc/secrets/tenant-create/tenant_provisioner"
    [ "$(cat "$f")" = unit-provisioner-sa-secret ] || { echo "credential: $(cat "$f" 2>&1)"; return 1; }
    assert_mode_600 "$f"
    # the admin credential came from state.env and reached the one-shot's environment, never an argv
    [ "$(cat "${GREMION_ROOT}/kc-pw-seen")" = unit-kc-admin-state-secret ]
    assert_recorded docker '-e KEYCLOAK_ADMIN_PASSWORD tenant-create bootstrap-provisioner'
    refute_state_secrets
    # the scratch directory is gone, and nothing but the credential was moved
    run find "${GREMION_ROOT}/etc/secrets" -maxdepth 1 -name '.tenant-provisioner.*'
    [ -z "$output" ] || { echo "scratch left: $output"; return 1; }
    # a rerun keeps the credential and never bootstraps again
    : > "$ORDER"
    run "$LAUNCHER" init
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run steps
    [ "$output" = "tc init --panel-origin" ] || { echo "$output"; return 1; }
    [ "$(cat "$f")" = unit-provisioner-sa-secret ]
}

@test "init --realm-only on a pooled host bootstraps the provisioner too, before the container init (TASK-043b F1)" {
    run "$LAUNCHER" init --realm-only
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    run steps
    [ "${lines[0]}" = "tc bootstrap-provisioner " ] || { steps; return 1; }
    [ "${lines[1]}" = "tc init --panel-origin" ]
    [ -s "${GREMION_ROOT}/etc/secrets/tenant-create/tenant_provisioner" ]
}

@test "init without the provisioner credential and without a Keycloak admin credential is exit 2, named, before any container (TASK-043b F1)" {
    sed -i '/^KEYCLOAK_ADMIN/d' "${GREMION_ROOT}/etc/env/state.env"
    run env -u KEYCLOAK_ADMIN -u KEYCLOAK_ADMIN_PASSWORD "$LAUNCHER" init
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"KEYCLOAK_ADMIN"* && "$output" == *"bootstrap-provisioner"* ]] || { echo "$output"; return 1; }
    run steps
    [ -z "$output" ] || { echo "a container ran: $output"; return 1; }
}

@test "a failed or empty bootstrap-provisioner fails init (exit 1) before the container init, and leaves no credential and no scratch (TASK-043b F1)" {
    touch "${GREMION_ROOT}/fail-bootstrap-provisioner"
    run "$LAUNCHER" init
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    run steps
    [ "$output" = "tc bootstrap-provisioner " ] || { echo "$output"; return 1; }
    [ ! -e "${GREMION_ROOT}/etc/secrets/tenant-create/tenant_provisioner" ]
    rm -f "${GREMION_ROOT}/fail-bootstrap-provisioner"
    touch "${GREMION_ROOT}/bootstrap-writes-nothing"
    : > "$ORDER"
    run "$LAUNCHER" init
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"wrote no credential"* ]] || { echo "$output"; return 1; }
    run steps
    [ "$output" = "tc bootstrap-provisioner " ] || { echo "$output"; return 1; }
    [ ! -e "${GREMION_ROOT}/etc/secrets/tenant-create/tenant_provisioner" ]
    run find "${GREMION_ROOT}/etc/secrets" -maxdepth 1 -name '.tenant-provisioner.*'
    [ -z "$output" ] || { echo "scratch left: $output"; return 1; }
}

# TASK-043b r2 (verifier LOW): a SIGTERM while the one-shot runs -- the SA
# secret already sits in the scratch directory -- must not leave that directory
# behind. (SIGINT takes the same trap; a background job of a non-interactive
# shell starts with SIGINT ignored, so only TERM is deliverable from here.)
@test "a SIGTERM during bootstrap-provisioner fails init and leaves no scratch directory holding the SA secret, and no credential (TASK-043b r2)" {
    printf 'TERM' > "${GREMION_ROOT}/bootstrap-signal"
    local rc=0 pid
    "$LAUNCHER" init > "${GREMION_ROOT}/bg.out" 2>&1 &
    pid=$!
    echo "$pid" > "${GREMION_ROOT}/launcher.pid"
    wait "$pid" || rc=$?
    [ "$rc" -ne 0 ] || { echo "init exited 0 after SIGTERM"; cat "${GREMION_ROOT}/bg.out"; return 1; }
    run steps
    [ "$output" = "tc bootstrap-provisioner " ] || { echo "steps: $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/etc/secrets/tenant-create/tenant_provisioner" ]
    run find "${GREMION_ROOT}/etc/secrets" -maxdepth 1 -name '.tenant-provisioner.*'
    [ -z "$output" ] || { echo "scratch left after SIGTERM (rc=${rc}): $output"; return 1; }
}

@test "a failing mktemp for the bootstrap scratch directory fails init by name, before any container (TASK-043b r2)" {
    local real
    real="$(command -v mktemp)"
    shim mktemp "case \"\$*\" in *.tenant-provisioner.*) exit 1 ;; esac; exec '${real}' \"\$@\""
    run "$LAUNCHER" init
    [ "$status" -ne 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"scratch directory"* ]] || { echo "unnamed failure: $output"; return 1; }
    run steps
    [ -z "$output" ] || { echo "a container ran: $output"; return 1; }
}

# TASK-043b F5: init reads <ID>_PG_PASSWORD for every module server from
# state.env. Proven against a state.env RENDERED from the shipped template by
# gremion-init-secrets (the host's own path), never a hand-written fixture.
@test "init passes its own credential check on a state.env rendered from the shipped template: all seven <ID>_PG_PASSWORD keys exist (TASK-043b F5)" {
    rm -f "${GREMION_ROOT}/etc/env/"*.env
    run "${HOST_SRC}/bin/gremion-init-secrets" --root "$GREMION_ROOT" --stack guardstack
    [ "$status" -eq 0 ] || { echo "render: status=$status $output"; return 1; }
    # the template now sets TENANT_SECRETS_DIR itself (under /opt/gremion): point it at this test's root
    sed -i "s|^TENANT_SECRETS_DIR=.*|TENANT_SECRETS_DIR=${GREMION_ROOT}/tenant-secrets|" "${GREMION_ROOT}/etc/env/app-blue.env"
    # init's own check first: it dies "<ID>_PG_PASSWORD is empty in state.env".
    run "$LAUNCHER" init
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"kernel, 7 module and governance server credential file(s)"* ]] || { echo "$output"; return 1; }
    local id up
    for id in board calendar content finance handover newsletter vault; do
        up="$(printf '%s' "$id" | tr '[:lower:]' '[:upper:]')"
        grep -qE "^${up}_PG_PASSWORD=[A-Za-z0-9]{32}$" "${GREMION_ROOT}/etc/env/state.env" \
            || { echo "state.env carries no generated ${up}_PG_PASSWORD"; return 1; }
        grep -qx "${up}_PG_USER=${id}" "${GREMION_ROOT}/etc/env/state.env" \
            || { echo "state.env carries no ${up}_PG_USER=${id}"; return 1; }
        [ -s "${GREMION_ROOT}/etc/secrets/tenant-create/module_pg_admin_${id}" ] || { echo "no module_pg_admin_${id}"; return 1; }
    done
    # TASK-084-a: the governance server's login, generated like the others; its admin file is rendered from it.
    grep -qE '^GOVERNANCE_PG_PASSWORD=[A-Za-z0-9]{32}$' "${GREMION_ROOT}/etc/env/state.env" \
        || { echo "state.env carries no generated GOVERNANCE_PG_PASSWORD"; return 1; }
    grep -qx 'GOVERNANCE_PG_USER=governance' "${GREMION_ROOT}/etc/env/state.env" || { echo "state.env carries no GOVERNANCE_PG_USER=governance"; return 1; }
    [ -s "${GREMION_ROOT}/etc/secrets/tenant-create/governance_pg_admin" ] || { echo "no governance_pg_admin"; return 1; }
    # TASK-198: Synapse's own PostgreSQL server adds MESSAGING_PG_PASSWORD (generated, no tenant-create admin file).
    grep -qE '^MESSAGING_PG_PASSWORD=[A-Za-z0-9]{32}$' "${GREMION_ROOT}/etc/env/state.env" \n        || { echo "state.env carries no generated MESSAGING_PG_PASSWORD"; return 1; }
    # Every <ID>_PG_PASSWORD DISTINCT: one server's credential never opens another (8 servers since the handover module).
    local keys distinct
    keys="$(grep -cE '^[A-Z]+_PG_PASSWORD=' "${GREMION_ROOT}/etc/env/state.env")"
    distinct="$(grep -E '^[A-Z]+_PG_PASSWORD=' "${GREMION_ROOT}/etc/env/state.env" | cut -d= -f2 | sort -u | wc -l)"
    [ "$keys" -ge 9 ] && [ "$distinct" -eq "$keys" ] || { echo "keys=$keys distinct=$distinct"; return 1; }
}

@test "init fails loudly when the ops client secret never arrives (review C, r2)" {
    touch "${GREMION_ROOT}/no-ops-secret"
    run "$LAUNCHER" init
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"control-panel client secret"* ]]
}

# shim_kcadm — `docker exec [-i] <kc> kcadm.sh ...` against a fake Keycloak
# whose state is files under GREMION_ROOT; stdin of a create is kept.
shim_kcadm() {
    shim docker '
case " $* " in
  *" config credentials "*) exit 0 ;;
  *" get realms/platform --fields attributes(*) "*)
    [ -f "$GREMION_ROOT/kc-500" ] && { echo "HTTP error - 500 Internal Server Error" >&2; exit 1; }
    [ -f "$GREMION_ROOT/realm.json" ] || { echo "Resource not found for url: http://127.0.0.1:8080/auth/admin/realms/platform" >&2; exit 1; }
    jq "{attributes}" "$GREMION_ROOT/realm.json"; exit 0 ;;
  *" get realms/platform --fields attributes "*)
    # Keycloak 26.6: a bare --fields attributes answers the map EMPTY.
    [ -f "$GREMION_ROOT/realm.json" ] || exit 1
    echo "{\"attributes\":{}}"; exit 0 ;;
  *" get clients -r platform "*)
    # the realm'"'"'s control-panel client: which origin the realm was made for (its one redirect URI)
    [ -f "$GREMION_ROOT/realm.json" ] || exit 1
    [ -f "$GREMION_ROOT/kc-clients-unreadable" ] && { echo "HTTP error - 500 Internal Server Error" >&2; exit 1; }
    [ -f "$GREMION_ROOT/kc-clients-leaky" ] && { echo "connect failed for http://admin:hunter2@kc.internal:8080/auth token=abc123def" >&2; exit 1; }
    [ -f "$GREMION_ROOT/kc-clients-leaky2" ] && { echo "rejected: {\"access_token\":\"tok-1 x\",\"refresh_token\":\"tok2\"} KEYCLOAK_ADMIN_PASSWORD=hunter3 secret = \"pa ss\" Authorization: Basic dXNlcjpwYXNz" >&2; exit 1; }
    [ -f "$GREMION_ROOT/kc-clients-notjson" ] && { echo "<html>login page</html>"; exit 0; }
    [ -f "$GREMION_ROOT/kc-clients-noredirect" ] && { echo "[{\"redirectUris\":[]}]"; exit 0; }
    jq "[.clients[] | select(.clientId == \"control-panel\") | {redirectUris}]" "$GREMION_ROOT/realm.json"; exit 0 ;;
  *" get realms/platform "*)
    [ -f "$GREMION_ROOT/realm.json" ] || [ -f "$GREMION_ROOT/realm-present" ] || exit 1
    echo "{\"realm\":\"platform\"}"; exit 0 ;;
  *" create realms -f - "*) cat > "$GREMION_ROOT/realm.json"; exit 0 ;;
  *" get users -r platform "*)
    if [ -f "$GREMION_ROOT/user.json" ]; then echo "[{\"id\":\"4f1c2a9e-0000-4000-8000-000000000001\"}]"; else echo "[]"; fi; exit 0 ;;
  *" create users -r platform -f - "*) cat > "$GREMION_ROOT/user.json"; exit 0 ;;
  *" add-roles "*) printf "%s\n" "$*" >> "$GREMION_ROOT/roles.log"; exit 0 ;;
esac
exit 0'
}

@test "init --realm-only --keycloak-container: the ops realm by kcadm on stdin, the client exact to --panel-origin, its secret 0600, never on an argv (R29-I3, R29-I11)" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; cat "$SHIM_LOG"; return 1; }
    local f="${GREMION_ROOT}/etc/secrets/control-panel/client_secret" secret
    [ -s "$f" ]
    assert_mode_600 "$f"
    secret="$(tr -d '\n' < "$f")"
    run jq -r '.clients[] | select(.clientId == "control-panel") | [.secret == $s, (.redirectUris | tostring), (.webOrigins | tostring)] | @tsv' --arg s "$secret" "${GREMION_ROOT}/realm.json"
    [ "$output" = $'true\t["https://panel.fixture.example/*"]\t["https://panel.fixture.example"]' ] || { echo "$output"; return 1; }
    ! grep -qF -- "$secret" "$SHIM_LOG" || { echo "client secret on an argv"; return 1; }
    ! grep -qF -- unit-kc-admin-secret "$SHIM_LOG" || { echo "admin password on an argv"; return 1; }
    # A rerun finds the realm equal and creates nothing.
    : > "$SHIM_LOG"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    ! grep -q 'create realms' "$SHIM_LOG" || { echo "a realm was created"; return 1; }
    # Another origin is a DIFFERENT realm: refused, never overwritten.
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://other.fixture.example
    [ "$status" -eq 1 ]
    [[ "$output" == *"differs"* ]]
    # an ORIGIN mismatch says so: the origin cannot change in place, the install needs a new ops realm, and the
    # upgrade runbook's step 8a (a TEMPLATE remedy) is not offered as the way out
    [[ "$output" == *"made for the panel origin https://panel.fixture.example"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"cannot change in place"* ]]
    [[ "$output" == *"needs a new ops realm"* ]]
    [[ "$output" == *"step 8a of docs/ops/runbook/upgrade.md does not apply"* ]]
    [[ "$output" != *"so its template is the difference"* ]]
}

@test "init --realm-only --keycloak-container: a realm made by an earlier TEMPLATE (same origin, another fingerprint) is refused with the upgrade runbook's step 8a and no automatic repair, not as an origin change" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    # the realm as an earlier release's template would have stamped it: same origin, another template hash
    jq '.attributes["gremion.ops-realm.sha256"] = "0000000000000000000000000000000000000000000000000000000000000000"' "${GREMION_ROOT}/realm.json" > "${GREMION_ROOT}/realm.json.new"
    mv "${GREMION_ROOT}/realm.json.new" "${GREMION_ROOT}/realm.json"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 1 ]
    [[ "$output" == *"differs"* ]]
    [[ "$output" == *"the origin is the one it was made for, so its template is the difference"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"docs/ops/runbook/upgrade.md, step 8a"* ]]
    [[ "$output" == *"This --keycloak-container path has no automatic repair"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"applies only to a realm the pooled stack's own init made"* ]]
    [[ "$output" != *"precondition"* ]]
    [[ "$output" != *"cannot change in place"* ]]
    ! grep -q 'update ' "$SHIM_LOG" || { echo "the refusal wrote to the realm"; return 1; }
    # a realm whose client cannot be read: the cause is not known, the error is said (short), and both remedies are named
    touch "${GREMION_ROOT}/kc-clients-unreadable"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 1 ]
    [[ "$output" == *"the realm's control-panel client could not be read (HTTP error - 500 Internal Server Error), so the origin it was made for is not known"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"carries no redirect URI"* ]]
    [[ "$output" == *"cannot change in place"* ]]
    [[ "$output" == *"step 8a"* ]]
}

@test "init --realm-only --keycloak-container: an unreadable control-panel client says why, and the error never carries a credential" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    jq '.attributes["gremion.ops-realm.sha256"] = "0000000000000000000000000000000000000000000000000000000000000000"' "${GREMION_ROOT}/realm.json" > "${GREMION_ROOT}/realm.json.new"
    mv "${GREMION_ROOT}/realm.json.new" "${GREMION_ROOT}/realm.json"
    touch "${GREMION_ROOT}/kc-clients-leaky"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 1 ]
    [[ "$output" == *"could not be read (connect failed for http://***@kc.internal:8080/auth token=***)"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"hunter2"* ]]
    [[ "$output" != *"abc123def"* ]]
}

@test "init --realm-only --keycloak-container: the error is masked for access_token, a *_PASSWORD variable, a quoted value with a space and an Authorization header too" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    jq '.attributes["gremion.ops-realm.sha256"] = "0000000000000000000000000000000000000000000000000000000000000000"' "${GREMION_ROOT}/realm.json" > "${GREMION_ROOT}/realm.json.new"
    mv "${GREMION_ROOT}/realm.json.new" "${GREMION_ROOT}/realm.json"
    touch "${GREMION_ROOT}/kc-clients-leaky2"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 1 ]
    # the same words as scripts/ops-realm-refusal.test.ts holds for the TypeScript side
    [[ "$output" == *'could not be read (rejected: {"access_token":"***","refresh_token":"***"} KEYCLOAK_ADMIN_PASSWORD=*** secret = "***" Authorization: ***)'* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"tok-1"* ]]
    [[ "$output" != *"tok2"* ]]
    [[ "$output" != *"hunter3"* ]]
    [[ "$output" != *"pa ss"* ]]
    [[ "$output" != *"dXNlcjpwYXNz"* ]]
}

@test "init --realm-only --keycloak-container: an answer that is not JSON (a jq error) is unreadable, with its own words" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    jq '.attributes["gremion.ops-realm.sha256"] = "0000000000000000000000000000000000000000000000000000000000000000"' "${GREMION_ROOT}/realm.json" > "${GREMION_ROOT}/realm.json.new"
    mv "${GREMION_ROOT}/realm.json.new" "${GREMION_ROOT}/realm.json"
    touch "${GREMION_ROOT}/kc-clients-notjson"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 1 ]
    [[ "$output" == *"the realm's control-panel client could not be read (the answer could not be parsed), so the origin it was made for is not known"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"carries no redirect URI"* ]]
}

@test "init --realm-only --keycloak-container: a control-panel client that was read and has no redirect URI is 'no redirect URI', not 'unreadable'" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    jq '.attributes["gremion.ops-realm.sha256"] = "0000000000000000000000000000000000000000000000000000000000000000"' "${GREMION_ROOT}/realm.json" > "${GREMION_ROOT}/realm.json.new"
    mv "${GREMION_ROOT}/realm.json.new" "${GREMION_ROOT}/realm.json"
    touch "${GREMION_ROOT}/kc-clients-noredirect"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 1 ]
    [[ "$output" == *"the realm's control-panel client carries no redirect URI of the form <origin>/*, so the origin it was made for is not known"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"could not be read"* ]]
    [[ "$output" == *"cannot change in place"* ]]
    [[ "$output" == *"step 8a"* ]]
}

@test "init --realm-only --keycloak-container: a realm whose origin AND template both differ names the stored origin and says both differ" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    # made for panel.fixture.example by another template: the fingerprint is neither of the current template for that origin
    jq '.attributes["gremion.ops-realm.sha256"] = "0000000000000000000000000000000000000000000000000000000000000000"' "${GREMION_ROOT}/realm.json" > "${GREMION_ROOT}/realm.json.new"
    mv "${GREMION_ROOT}/realm.json.new" "${GREMION_ROOT}/realm.json"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://other.fixture.example
    [ "$status" -eq 1 ]
    [[ "$output" == *"it was made for the panel origin https://panel.fixture.example, and its fingerprint is not the current template's for https://panel.fixture.example either, so the origin and the template both differ"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"cannot change in place"* ]]
    [[ "$output" == *"docs/ops/runbook/upgrade.md, step 8a"* ]]
    [[ "$output" != *"precondition"* ]]
    [[ "$output" != *"does not say which origin"* ]]
    [[ "$output" != *"step 8a of docs/ops/runbook/upgrade.md does not apply"* ]]
}

@test "init --realm-only --keycloak-container: the grafana client's secret goes to etc/secrets/grafana/client_secret 0600, never on an argv; an equal realm without it is refused (TASK-039 G11)" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; cat "$SHIM_LOG"; return 1; }
    local f="${GREMION_ROOT}/etc/secrets/grafana/client_secret" secret panel
    [ -s "$f" ]
    assert_mode_600 "$f"
    secret="$(tr -d '\n' < "$f")"
    panel="$(tr -d '\n' < "${GREMION_ROOT}/etc/secrets/control-panel/client_secret")"
    [ "${#secret}" -ge 32 ] && [ "$secret" != "$panel" ]
    run jq -r --arg s "$secret" '.clients[] | select(.clientId == "grafana") | [.secret == $s, (.redirectUris | tostring)] | @tsv' "${GREMION_ROOT}/realm.json"
    [ "$output" = $'true\t["http://127.0.0.1:3000/login/generic_oauth"]' ] || { echo "$output"; return 1; }
    ! grep -qF -- "$secret" "$SHIM_LOG" || { echo "grafana client secret on an argv"; return 1; }
    [[ "$output" != *"$secret"* ]]
    # The committed template carries no grafana secret at all.
    run jq -e '.clients[] | select(.clientId == "grafana") | has("secret") | not' "${REL}/docker/keycloak/realm-export.ops.json"
    [ "$status" -eq 0 ]
    # Equal realm, grafana secret gone: refused, naming the file.
    rm -f "$f"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"etc/secrets/grafana/client_secret is missing"* ]]
}

@test "init --realm-only --keycloak-container: a transient kcadm error is never 'absent' -- no create, the client secret untouched (review C, r2)" {
    shim_kcadm
    mkdir -p "${GREMION_ROOT}/etc/secrets/control-panel"
    printf 'the-working-secret\n' > "${GREMION_ROOT}/etc/secrets/control-panel/client_secret"
    touch "${GREMION_ROOT}/kc-500"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://panel.fixture.example
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"not known to be absent"* ]] || { echo "$output"; return 1; }
    ! grep -q 'create realms' "$SHIM_LOG" || { echo "a realm was created"; return 1; }
    [ "$(cat "${GREMION_ROOT}/etc/secrets/control-panel/client_secret")" = the-working-secret ]
}

@test "operator add --no-mail --keycloak-container: a platform user with a temporary password on stdin only, the operator role, printed once (Q23, R29-I3)" {
    shim_kcadm
    touch "${GREMION_ROOT}/realm-present"
    rm -f "${GREMION_ROOT}/runtime/active-colour"   # the test env has no colours
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run --separate-stderr "$LAUNCHER" operator add ops@platform.example --no-mail --keycloak-container kc-fixture
    [ "$status" -eq 0 ] || { echo "status=$status $output $stderr"; cat "$SHIM_LOG"; return 1; }
    local pw
    pw="$(jq -r '.credentials[0] | select(.type == "password" and .temporary == true) | .value' "${GREMION_ROOT}/user.json")"
    [ -n "$pw" ] && [ "${#pw}" -ge 20 ]
    run jq -c '[.username, .email, .enabled, (.requiredActions | sort)]' "${GREMION_ROOT}/user.json"
    [ "$output" = '["ops@platform.example","ops@platform.example",true,["CONFIGURE_TOTP","UPDATE_PASSWORD"]]' ] || { echo "$output"; return 1; }
    grep -q -- '--rolename operator' "${GREMION_ROOT}/roles.log"
    ! grep -qF -- "$pw" "$SHIM_LOG" || { echo "temporary password on an argv"; return 1; }
    ! grep -qF -- unit-kc-admin-secret "$SHIM_LOG" || { echo "admin password on an argv"; return 1; }
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run --separate-stderr "$LAUNCHER" operator add ops@platform.example --no-mail --keycloak-container kc-fixture
    # A second run: the user exists, no password is set or printed.
    [ "$status" -eq 0 ]
    [[ "$output" != *"TEMPORARY-PASSWORD"* ]]
    [ "$(grep -c 'create users' "$SHIM_LOG")" -eq 1 ]
}

@test "operator add --no-mail --keycloak-container prints the temporary password exactly once, on stdout" {
    shim_kcadm
    touch "${GREMION_ROOT}/realm-present"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run --separate-stderr "$LAUNCHER" operator add ops@platform.example --no-mail --keycloak-container kc-fixture
    [ "$status" -eq 0 ]
    local pw
    pw="$(jq -r '.credentials[0].value' "${GREMION_ROOT}/user.json")"
    [ "$(grep -c "^TEMPORARY-PASSWORD: ${pw}$" <<< "$output")" -eq 1 ]
    [[ "$stderr" != *"$pw"* ]]
}

@test "operator add --keycloak-container without --no-mail, or without the ops realm, is refused before any user" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=x run "$LAUNCHER" operator add ops@platform.example --keycloak-container kc-fixture
    [ "$status" -eq 2 ] || { echo "$output"; return 1; }
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=x run "$LAUNCHER" operator add ops@platform.example --no-mail --keycloak-container kc-fixture
    [ "$status" -eq 2 ] || { echo "$output"; return 1; }
    [[ "$output" == *"init --realm-only"* ]]
    [ ! -e "${GREMION_ROOT}/user.json" ]
}

@test "init keeps an app password it already wrote (a rerun never rotates a module role)" {
    run "$LAUNCHER" init
    local before; before="$(cat "${GREMION_ROOT}/etc/secrets/tenant-create/module_app_password_calendar")"
    run "$LAUNCHER" init
    [ "$status" -eq 0 ]
    [ "$(cat "${GREMION_ROOT}/etc/secrets/tenant-create/module_app_password_calendar")" = "$before" ]
}

@test "init keeps the board app password file that gremion-init-secrets wrote: the leaf's env value and the role password stay one value" {
    # gremion-init-secrets derives BOARD_APP_PASSWORD from this file (and writes it when absent); the module
    # lifecycle sets the role m_board_app from the same file at every enable. If `init` replaced the file the
    # env value and the role would drift apart and every board request would fail 28P01.
    mkdir -p "${GREMION_ROOT}/etc/secrets/tenant-create"
    chmod 700 "${GREMION_ROOT}/etc/secrets/tenant-create"
    printf '%s
' "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" > "${GREMION_ROOT}/etc/secrets/tenant-create/module_app_password_board"
    chmod 600 "${GREMION_ROOT}/etc/secrets/tenant-create/module_app_password_board"
    run "$LAUNCHER" init
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(cat "${GREMION_ROOT}/etc/secrets/tenant-create/module_app_password_board")" = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" ]
    run "$LAUNCHER" init
    [ "$status" -eq 0 ]
    [ "$(cat "${GREMION_ROOT}/etc/secrets/tenant-create/module_app_password_board")" = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" ]
}

# ── TASK-044 (lane note D4, A5): the release tip reaches tenant-create ────────
# The level-1 gate compares isolation evidence with GREMION_RELEASE_TIP, the
# HEAD of the release tree gremion-deploy authenticated (H10). tc() derives it
# and passes it on EVERY one-shot; it is never typed by the operator.

# release_repo — make the release dir a git checkout with one commit; prints HEAD.
release_repo() {
    git -C "$REL" init -q
    git -C "$REL" -c user.email=t044@example.invalid -c user.name=t044 -c commit.gpgsign=false commit -q --allow-empty -m release
    git -C "$REL" rev-parse HEAD
}

@test "TASK-044: tc passes GREMION_RELEASE_TIP = the release tree's HEAD on every one-shot of create" {
    local tip; tip="$(release_repo)"
    [[ "$tip" =~ ^[0-9a-f]{40}$ ]] || { echo "no commit: $tip"; return 1; }
    create
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local runs with
    runs="$(grep -c ' run .* tenant-create ' "$SHIM_LOG" || true)"
    with="$(grep ' run .* tenant-create ' "$SHIM_LOG" | grep -cF -- "-e GREMION_RELEASE_TIP=${tip} " || true)"
    [ "$runs" -ge 4 ] && [ "$runs" -eq "$with" ] || { echo "runs=$runs with-tip=$with"; cat "$SHIM_LOG"; return 1; }
}

@test "TASK-044: a release dir that is no git checkout passes an EMPTY tip (even inside another repo), and status and suspend still run" {
    git -C "$GREMION_ROOT" init -q    # a parent repository must never lend its HEAD
    git -C "$GREMION_ROOT" -c user.email=t044@example.invalid -c user.name=t044 -c commit.gpgsign=false commit -q --allow-empty -m parent
    run "$LAUNCHER" status alpha-rat
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    assert_recorded docker '-e GREMION_RELEASE_TIP= -e TRAEFIK_CERT_RESOLVER'
    run "$LAUNCHER" suspend alpha-rat --operator "$OP" --reason "unit-test reason text"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    ! grep -E -- '-e GREMION_RELEASE_TIP=[0-9a-f]' "$SHIM_LOG" || { echo "a tip was derived from a tree that is no release checkout"; return 1; }
}

@test "TASK-044: the tip is not an operator input -- a GREMION_RELEASE_TIP in the caller's environment is ignored" {
    local tip; tip="$(release_repo)"
    GREMION_RELEASE_TIP="$(printf 'f%.0s' {1..40})" run "$LAUNCHER" status alpha-rat
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    assert_recorded docker "-e GREMION_RELEASE_TIP=${tip} "
    ! grep -qF -- "GREMION_RELEASE_TIP=ffffffffffffffffffffffffffffffffffffffff" "$SHIM_LOG" || { echo "the caller's tip reached the one-shot"; return 1; }
}

# ── TASK-044 (D2, section 9): create carries the operator's DPIA decisions ────
# The level-1 gate wants a written DPIA decision per --enable module BEFORE the
# customer exists; --dpia-json is the only way a create request carries them.

@test "TASK-044: create --dpia-json mounts the file read-only and passes it to phase A and phase B" {
    printf '{"calendar":{"requiresDpia":"no","reasonCodes":["x"],"documentRef":"TOM-1"}}' > "${GREMION_ROOT}/dpia.json"
    lib_create alpha-rat --host rat.alpha.example --config "${GREMION_ROOT}/tenant-config.json" \
        --it-admin it@alpha.example --council-admin rat@alpha.example --enable calendar --dpia-json "${GREMION_ROOT}/dpia.json" --operator "$OP"
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local mounted passed
    mounted="$(grep -c -- ':/run/gremion/dpia.json:ro' "$SHIM_LOG" || true)"
    passed="$(grep -c -- '--dpia-json /run/gremion/dpia.json' "$SHIM_LOG" || true)"
    [ "$mounted" -eq 2 ] && [ "$passed" -eq 2 ] || { echo "mounted=$mounted passed=$passed"; cat "$SHIM_LOG"; return 1; }
}

@test "TASK-044: create without --dpia-json mounts and passes no decision file; a missing file is a usage error" {
    create
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    ! grep -q 'dpia.json' "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    lib_create alpha-rat --host rat.alpha.example --config "${GREMION_ROOT}/tenant-config.json" \
        --it-admin it@alpha.example --council-admin rat@alpha.example --enable calendar --dpia-json "${GREMION_ROOT}/absent.json" --operator "$OP"
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
}

@test "TASK-044: every tenant-create one-shot forwards GREMION_SCRATCH_FIXTURES by name only (never a value)" {
    GREMION_SCRATCH_FIXTURES=t043-0123abcd run "$LAUNCHER" status alpha-rat
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    assert_recorded docker '-e GREMION_SCRATCH_FIXTURES '
    assert_recorded docker '-e GREMION_PRODUCTION_STACK '
    ! grep -qF -- 'GREMION_SCRATCH_FIXTURES=' "$SHIM_LOG" || { echo "a value was inlined"; return 1; }
}

# ── TRD-149/150/151: gremion-tenant export <slug> <dir> ──────────────────────

@test "export: arguments are validated before any container (exit 2, no tc call)" {
    run "$LAUNCHER" export
    [ "$status" -eq 2 ]
    run "$LAUNCHER" export alpha-rat
    [ "$status" -eq 2 ]
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/o" extra
    [ "$status" -eq 2 ]
    run "$LAUNCHER" export 1ab "${GREMION_ROOT}/o"
    [ "$status" -eq 2 ]
    run "$LAUNCHER" export platform "${GREMION_ROOT}/o"
    [ "$status" -eq 2 ]
    run "$LAUNCHER" export alpha-rat relative/dir
    [ "$status" -eq 2 ]
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/a:b"
    [ "$status" -eq 2 ]
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/../escape"
    [ "$status" -eq 2 ]
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/no-parent/out"
    [ "$status" -eq 2 ]
    run steps
    [ -z "$output" ]
    [ ! -e "${GREMION_ROOT}/o" ]
}

@test "export: a non-empty directory, a file and a symlink are refused (exit 2), nothing is run or touched" {
    mkdir "${GREMION_ROOT}/full"; echo keep > "${GREMION_ROOT}/full/old.csv"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/full"
    [ "$status" -eq 2 ]
    [[ "$output" == *"not empty"* ]]
    [ "$(cat "${GREMION_ROOT}/full/old.csv")" = keep ]
    : > "${GREMION_ROOT}/afile"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/afile"
    [ "$status" -eq 2 ]
    mkdir "${GREMION_ROOT}/real"; ln -s "${GREMION_ROOT}/real" "${GREMION_ROOT}/link"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/link"
    [ "$status" -eq 2 ]
    run steps
    [ -z "$output" ]
}

@test "export: a symlink anywhere in the parent path is refused (exit 2), nothing is created behind it" {
    mkdir "${GREMION_ROOT}/elsewhere"; ln -s "${GREMION_ROOT}/elsewhere" "${GREMION_ROOT}/plink"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/plink/out"
    [ "$status" -eq 2 ]
    [[ "$output" == *"symlink"* ]]
    [ ! -e "${GREMION_ROOT}/elsewhere/out" ]
    mkdir -p "${GREMION_ROOT}/elsewhere/deep"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/plink/deep/out"
    [ "$status" -eq 2 ]
    [ ! -e "${GREMION_ROOT}/elsewhere/deep/out" ]
    run steps
    [ -z "$output" ]
}

@test "export: a trailing slash does not hide a symlinked <dir> (exit 2), nothing is created or written behind it" {
    mkdir "${GREMION_ROOT}/real"; ln -s "${GREMION_ROOT}/real" "${GREMION_ROOT}/link"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/link/"
    [ "$status" -eq 2 ]
    [[ "$output" == *"symlink"* ]]
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/link//"
    [ "$status" -eq 2 ]
    [ -z "$(ls -A "${GREMION_ROOT}/real")" ]
    [ "$(stat -c %a "${GREMION_ROOT}/real")" != 700 ]
    run "$LAUNCHER" export alpha-rat //
    [ "$status" -eq 2 ]
    run steps
    [ -z "$output" ]
}

@test "export: a plain <dir> with a trailing slash is accepted as the same directory" {
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/slashed/"
    [ "$status" -eq 0 ]
    [ -d "${GREMION_ROOT}/slashed" ]
    grep -q -- "${GREMION_ROOT}/slashed:/export" "${GREMION_ROOT}/export-argv"
    ! grep -q -- "slashed/:/export" "${GREMION_ROOT}/export-argv"
}

@test "export takes runtime/hostd.lock: busy host -> exit 3, nothing runs, the directory is not created (two exports race on the shared reader role)" {
    command -v flock >/dev/null || skip "flock not installed"
    exec 8>>"${GREMION_ROOT}/runtime/hostd.lock"
    flock -n 8
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/locked"
    [ "$status" -eq 3 ] || { echo "$status $output"; return 1; }
    [[ "$output" == *"busy"* ]]
    [ ! -e "${GREMION_ROOT}/locked" ]
    exec 8>&-
    run steps
    [ -z "$output" ]
}

@test "export: creates the directory 0700, runs export then a SEPARATE export-verify, bind-mounted, as the invoking user" {
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/out"
    [ "$status" -eq 0 ]
    [ "$(stat -c %a "${GREMION_ROOT}/out")" = 700 ]
    run steps
    [ "${lines[0]}" = "tc export alpha-rat" ]
    [ "${lines[1]}" = "tc export-verify /export" ]
    [ "${#lines[@]}" -eq 2 ]
    grep -q -- "--out /export" "${GREMION_ROOT}/export-argv"
    grep -q -- "--user $(id -u):$(id -g)" "${GREMION_ROOT}/export-argv"
}

@test "export: an empty existing directory is accepted and tightened to 0700" {
    mkdir -m 755 "${GREMION_ROOT}/empty"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/empty"
    [ "$status" -eq 0 ]
    [ "$(stat -c %a "${GREMION_ROOT}/empty")" = 700 ]
}

@test "export: a failed export exits 1 and says the directory is incomplete; the check does not run" {
    : > "${GREMION_ROOT}/fail-export"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/out"
    [ "$status" -eq 1 ]
    [[ "$output" == *INCOMPLETE* ]]
    run steps
    [ "${#lines[@]}" -eq 1 ]
}

@test "export: a failed completeness check exits 1 and says the export is incomplete" {
    : > "${GREMION_ROOT}/fail-export-verify"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/out"
    [ "$status" -eq 1 ]
    [[ "$output" == *INCOMPLETE* ]]
}

@test "export: a file with a mode other than 0600 fails the export" {
    : > "${GREMION_ROOT}/export-badmode"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/out"
    [ "$status" -eq 1 ]
    [[ "$output" == *"unexpected modes"* ]]
}

@test "export: no active colour is exit 2 and runs nothing" {
    rm -f "${GREMION_ROOT}/runtime/active-colour"
    run "$LAUNCHER" export alpha-rat "${GREMION_ROOT}/out"
    [ "$status" -eq 2 ]
    run steps
    [ -z "$output" ]
}

# ── the control panel's public origin (docs/runbooks/control-panel-access.md) ─
# CONTROL_PANEL_ORIGIN in state.env is the install's ONE panel origin. init uses
# it when no --panel-origin is given, refuses a flag that disagrees with it, and
# `panel` says where the panel is instead of printing a tunnel it would refuse.

@test "control panel: init --realm-only follows CONTROL_PANEL_ORIGIN when no --panel-origin is given, and the client is exact to it" {
    shim_kcadm
    printf 'CONTROL_PANEL_ORIGIN=https://control.guard.example\n' >> "${GREMION_ROOT}/etc/env/state.env"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture
    [ "$status" -eq 0 ] || { echo "status=$status $output"; cat "$SHIM_LOG"; return 1; }
    run jq -r '.clients[] | select(.clientId == "control-panel") | [(.redirectUris | tostring), (.webOrigins | tostring)] | @tsv' "${GREMION_ROOT}/realm.json"
    [ "$output" = $'["https://control.guard.example/*"]\t["https://control.guard.example"]' ] || { echo "$output"; return 1; }
}

@test "control panel: CONTROL_PANEL_ORIGIN on two lines of state.env is a refusal for init and for panel: no realm is created, nothing falls back to the loopback" {
    shim_kcadm
    printf 'CONTROL_PANEL_ORIGIN=https://control.guard.example\nCONTROL_PANEL_ORIGIN=https://other.guard.example\n' >> "${GREMION_ROOT}/etc/env/state.env"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"CONTROL_PANEL_ORIGIN is set on 2 lines"* ]] || { echo "$output"; return 1; }
    [ ! -e "${GREMION_ROOT}/realm.json" ] || { echo "a realm was created"; return 1; }
    ! grep -q 'create realms' "$SHIM_LOG" || { echo "a realm was created"; return 1; }
    # an explicit --panel-origin does not read around it either
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin http://127.0.0.1:3043
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/realm.json" ]
    run "$LAUNCHER" panel
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"CONTROL_PANEL_ORIGIN is set on 2 lines"* ]]
}

@test "control panel: a QUOTED CONTROL_PANEL_ORIGIN is the origin for init and for panel, and a quoted empty one is off (the loopback)" {
    shim_kcadm
    printf 'CONTROL_PANEL_ORIGIN="https://control.guard.example"
' >> "${GREMION_ROOT}/etc/env/state.env"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret         run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run jq -r '.clients[] | select(.clientId == "control-panel") | (.redirectUris | tostring)' "${GREMION_ROOT}/realm.json"
    [ "$output" = '["https://control.guard.example/*"]' ] || { echo "$output"; return 1; }
    run "$LAUNCHER" panel
    [ "$status" -eq 0 ]
    [[ "$output" == *"public at https://control.guard.example, behind"* ]]
    sed -i '/^CONTROL_PANEL_ORIGIN=/d' "${GREMION_ROOT}/etc/env/state.env"
    printf 'CONTROL_PANEL_ORIGIN=""
' >> "${GREMION_ROOT}/etc/env/state.env"
    rm -f "${GREMION_ROOT}/realm.json"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret         run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run jq -r '.clients[] | select(.clientId == "control-panel") | (.redirectUris | tostring)' "${GREMION_ROOT}/realm.json"
    [ "$output" = '["http://127.0.0.1:3043/*"]' ] || { echo "$output"; return 1; }
}

@test "control panel: without CONTROL_PANEL_ORIGIN the default origin is still the loopback of the tunnel" {
    shim_kcadm
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    run jq -r '.clients[] | select(.clientId == "control-panel") | (.redirectUris | tostring)' "${GREMION_ROOT}/realm.json"
    [ "$output" = '["http://127.0.0.1:3043/*"]' ] || { echo "$output"; return 1; }
}

@test "control panel: a --panel-origin that disagrees with CONTROL_PANEL_ORIGIN is refused before anything runs (one origin per install)" {
    shim_kcadm
    printf 'CONTROL_PANEL_ORIGIN=https://control.guard.example\n' >> "${GREMION_ROOT}/etc/env/state.env"
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin http://127.0.0.1:3043
    [ "$status" -eq 2 ]
    [[ "$output" == *"differs from CONTROL_PANEL_ORIGIN (https://control.guard.example)"* ]]
    [ ! -e "${GREMION_ROOT}/realm.json" ]
    # the same origin, spelled as a flag, is fine
    KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=unit-kc-admin-secret \
        run "$LAUNCHER" init --realm-only --keycloak-container kc-fixture --panel-origin https://control.guard.example
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
}

@test "control panel: the pooled init passes the install's origin to the container init" {
    printf 'CONTROL_PANEL_ORIGIN=https://control.guard.example\n' >> "${GREMION_ROOT}/etc/env/state.env"
    run "$LAUNCHER" init
    [ "$status" -eq 0 ] || { echo "status=$status $output"; steps; return 1; }
    grep -qF -- 'init --panel-origin https://control.guard.example' "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
}

@test "control panel: panel says where the public panel is, prints no tunnel and asks docker nothing" {
    printf 'CONTROL_PANEL_ORIGIN=https://control.guard.example\n' >> "${GREMION_ROOT}/etc/env/state.env"
    : > "$SHIM_LOG"
    run "$LAUNCHER" panel
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"public at https://control.guard.example, behind the operator client certificate"* ]]
    [[ "$output" != *"ssh -L"* ]]
    ! grep -q '^docker' "$SHIM_LOG"
}
