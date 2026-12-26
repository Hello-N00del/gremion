#!/usr/bin/env bats
# Guards on test/host/integration/audit-delivery-proof.sh. The proof itself needs a running pooled stack; what it
# judges with can be watched failing here: the script is sourced and nothing reaches an engine.

setup() {
    REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
    PROOF="$REPO_ROOT/test/host/integration/audit-delivery-proof.sh"
    T="$BATS_TEST_TMPDIR"
    export PROOF_STACK=t043-aaaaaaaa PROOF_OUT="$T/out"
    unset POOLED_STACK POOLED_ENV_DIR
}

sourced() { # <bash code run after sourcing the proof>
    run bash -c 'set -euo pipefail; . "$1"; '"$1" _ "$PROOF"
}

# two customers, one change of a person in each, and one row without a person
expected_rows() {
    cat > "$T/expected" <<'EOF'
x|row-1|calendar.event.create|person-1|committee-1|event-1|-
y|row-2|calendar.event.delete|person-2|committee-2|event-2|-
x|row-3|calendar.event.update|calendar-service|whole-x|event-3|unknown
EOF
}
good_entries() {
    cat > "$T/actual" <<'EOF'
x|row-1|person-1|calendar.event.create|committee-1:event-1:t1700000000:ok
y|row-2|person-2|calendar.event.delete|committee-2:event-2:t1700000001:ok
x|row-3|calendar-service|calendar.event.update|whole-x:event-3:by_unknown:t1700000002:ok
EOF
}
judge() { sourced 'judge_entries "'"$T"'/expected" "'"$T"'/actual" "${KNOWN_FILE:-}"'; }

# ── the entries of the audit log ────────────────────────────────────────────

@test "entries: one per row in the right customer is GREEN (positive control)" {
    expected_rows; good_entries
    judge
    [ "$status" -eq 0 ]
    [[ "$output" == *"3 row(s): exactly one entry each"* ]]
}

@test "entries: a row without its entry is RED" {
    expected_rows; good_entries
    sed -i '/row-2/d' "$T/actual"
    judge
    [ "$status" -eq 1 ]
    [[ "$output" == *"row row-2"*"0 entries, want 1"* ]]
}

@test "entries: a row written twice is RED" {
    expected_rows; good_entries
    sed -n '1p' "$T/actual" >> "$T/actual"
    judge
    [ "$status" -eq 1 ]
    [[ "$output" == *"row row-1"*"2 entries, want 1"* ]]
}

@test "entries: an entry that also stands in the other customer is RED" {
    expected_rows; good_entries
    echo 'y|row-1|person-1|calendar.event.create|committee-1:event-1:t1700000000:ok' >> "$T/actual"
    judge
    [ "$status" -eq 1 ]
    [[ "$output" == *"row row-1"*"in the other customer"* ]]
}

@test "entries: another actor, committee, object or act is RED, each by name" {
    local change
    for change in 's/person-1|calendar.event.create/person-9|calendar.event.create/:actor' \
                  's/committee-1:/committee-9:/:scope or object' \
                  's/:event-1:/:event-9:/:scope or object' \
                  's/person-1|calendar.event.create/person-1|calendar.event.update/:act'; do
        expected_rows; good_entries
        sed -i "${change%:*}" "$T/actual"
        judge
        [ "$status" -eq 1 ] || { echo "$change passed: $output"; return 1; }
        [[ "$output" == *"row row-1"*"${change##*:}"* ]] || { echo "$change: $output"; return 1; }
    done
}

@test "entries: a person's entry that says why no person is named, and a service's that does not, are RED" {
    expected_rows; good_entries
    sed -i 's/event-1:t1700000000/event-1:by_unknown:t1700000000/' "$T/actual"
    judge
    [ "$status" -eq 1 ]
    [[ "$output" == *"row row-1"*"the rest of the value"* ]]
    expected_rows; good_entries
    sed -i 's/event-3:by_unknown:/event-3:/' "$T/actual"
    judge
    [ "$status" -eq 1 ]
    [[ "$output" == *"row row-3"*"the rest of the value"* ]]
}

@test "entries: an entry that no change accounts for is RED; an earlier phase's row is accounted for" {
    expected_rows; good_entries
    echo 'x|row-0|person-1|calendar.event.create|committee-1:event-0:t1700000000:ok' >> "$T/actual"
    judge
    [ "$status" -eq 1 ]
    [[ "$output" == *"no change accounts for"* ]]
    echo row-0 > "$T/known"
    KNOWN_FILE="$T/known" judge
    [ "$status" -eq 0 ]
}

@test "entries: nothing expected is RED, not vacuously green" {
    : > "$T/expected"; : > "$T/actual"
    judge
    [ "$status" -eq 1 ]
    [[ "$output" == *"nothing was judged"* ]]
}

@test "entries: what the databases hold reaches the judge whole: an entry under an unknown id, or without one, is RED" {
    # q() stands in for the state postgres: it answers per customer from a file and keeps the SQL it was asked
    expected_rows
    local stubs='mkdir -p "$AUDIT_LEDGER"; : > "$KNOWN"; EXPECTED="'"$T"'/expected"; kernel_db() { echo "kernel-$1"; }
        q() { printf "%s\n" "$2" >> "'"$T"'/sql"; grep "^${1#kernel-}|" "'"$T"'/actual"; }'
    good_entries
    PROOF_SETTLE=0 sourced "$stubs"'; settle_and_judge; echo "RED=$RED"'
    [[ "$output" == *"RED=0" ]] || { echo "$output"; return 1; }
    local extra
    for extra in 'x|row-9|person-1|calendar.event.create|committee-1:event-9:t1700000009:ok' \
                 'x||person-1|calendar.event.create|committee-1:event-9:t1700000009:ok'; do
        good_entries; echo "$extra" >> "$T/actual"
        PROOF_SETTLE=0 sourced "$stubs"'; settle_and_judge; echo "RED=$RED"'
        [[ "$output" == *"1 finding(s)"*"no change accounts for"*"RED=1" ]] || { echo "$extra: $output"; return 1; }
    done
    # the query narrows by the kind of act alone, never by the ids the proof knows
    grep -q 'WHERE field LIKE' "$T/sql"
    [ "$(grep -c 'WHERE.*correlation_id' "$T/sql")" -eq 0 ]
}

@test "entries: a row that was expected is remembered for the later phases" {
    sourced 'mkdir -p "$AUDIT_LEDGER"; EXPECTED="'"$T"'/e"; expect x row-7 calendar.event.create p s o -; cat "$EXPECTED" "$KNOWN"'
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = 'x|row-7|calendar.event.create|p|s|o|-' ]
    [ "${lines[1]}" = 'row-7' ]
}

# ── reads and logs ──────────────────────────────────────────────────────────

@test "reads: answered and quick is GREEN; a wrong status, a slow answer or no read at all is RED" {
    printf '200 12\n200 40\n' > "$T/reads"
    sourced 'judge_reads "'"$T"'/reads" 200 3000'
    [ "$status" -eq 0 ]
    [[ "$output" == *"2 read(s), 0 not 200, slowest 40 ms"* ]]
    printf '200 12\n000 20000\n' > "$T/reads"
    sourced 'judge_reads "'"$T"'/reads" 200 3000'
    [ "$status" -eq 1 ]
    printf '200 12\n200 3001\n' > "$T/reads"
    sourced 'judge_reads "'"$T"'/reads" 200 3000'
    [ "$status" -eq 1 ]
    : > "$T/reads"
    sourced 'judge_reads "'"$T"'/reads" 200 3000'
    [ "$status" -eq 1 ]
}

@test "logs: a title, subject or payload key in a log line is RED; an empty or foreign log is RED" {
    printf 'proof-marker-abc\nsubject-1\nchangedFields\n' > "$T/values"
    printf '[audit-relay] calendar: row r of customer c was not taken: timeout\n' > "$T/log"
    sourced 'judge_logs "'"$T"'/log" "'"$T"'/values" "[audit-relay]"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"1 line(s), none holds any of the 3 value(s)"* ]]
    echo 'payload {"changedFields":["title"]}' >> "$T/log"
    sourced 'judge_logs "'"$T"'/log" "'"$T"'/values" "[audit-relay]"'
    [ "$status" -eq 1 ]
    [[ "$output" == *"1 line(s) hold a title, a subject or a payload value"* ]]
    echo 'listening' > "$T/log"
    sourced 'judge_logs "'"$T"'/log" "'"$T"'/values" "[audit-relay]"'
    [ "$status" -eq 1 ]
    : > "$T/log"
    sourced 'judge_logs "'"$T"'/log" "'"$T"'/values"'
    [ "$status" -eq 1 ]
    printf 'listening\n' > "$T/log"; : > "$T/values"
    sourced 'judge_logs "'"$T"'/log" "'"$T"'/values"'
    [ "$status" -eq 1 ]
}

# ── the script around the judges ────────────────────────────────────────────

@test "a generated id has the form the services and the audit log take" {
    sourced 'uuid_new'
    [ "$status" -eq 0 ]
    [[ "$output" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$ ]]
}

@test "every phase the proof knows stands in AUDIT_PHASES and in its header, and the reverse" {
    sourced 'printf "%s\n" "${AUDIT_PHASES[@]}" | sort'
    [ "$status" -eq 0 ]
    local listed="$output" cased
    cased="$(sed -n '/^run_phase() {/,/^}/s/^ *\(audit-[a-z-]*\)).*/\1/p' "$PROOF" | sort)"
    [ -n "$cased" ] && [ "$listed" = "$cased" ]
    local ph
    while IFS= read -r ph; do grep -qE "^#   ${ph} " "$PROOF" || { echo "not in the header: $ph"; return 1; }; done <<< "$listed"
}

@test "the header says of a refused row what audit-logs checks, in the same words" {
    local header
    header="$(sed -n '/^#   audit-logs /,/^#$/p' "$PROOF" | sed 's/^# *//' | tr '\n' ' ')"
    [[ "$header" == *"is marked failed and stays in the outbox"* ]] || { echo "$header"; return 1; }
    [[ "$header" != *"tried again"* ]] || { echo "$header"; return 1; }
    grep -qF 'ok "the refused row is marked failed and stays in the outbox"' "$PROOF"
}

@test "an unknown phase ends the run, and no verdict is printed" {
    run bash "$PROOF" audit-nothing
    [ "$status" -eq 2 ]
    [[ "$output" == *"unknown phase 'audit-nothing'"* ]]
    [[ "$output" != *"GREEN"* ]]
}

@test "a phase that runs no check is RED, and the run log names the phase and its checks" {
    sourced 'run_phase() { :; }; main audit-changes'
    [ "$status" -eq 1 ]
    [[ "$output" == *"RED: zero checks ran"* ]]
    grep -qE ' phases \[audit-changes\] checks=0 RED=0$' "$PROOF_OUT/ledger/run.log"
}

@test "a database that a phase freezes is thawed when the phase ends early" {
    # docker stand-in: logs its calls; the trap of the phase's shell must unpause what it paused
    mkdir -p "$T/bin"
    printf '#!/usr/bin/env bash\necho "$*" >> "%s"\n' "$T/docker.log" > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    PATH="$T/bin:$PATH" sourced 'freeze some-container; false; thaw'
    [ "$status" -ne 0 ]
    grep -qx 'pause some-container' "$T/docker.log"
    grep -qx 'unpause some-container' "$T/docker.log"
    # no phase pauses anything by another way
    [ "$(grep -cE '^[^#]*docker pause' "$PROOF")" -eq 1 ]
}

@test "containers: the same start times and restart counts are GREEN; a restart, or nothing to compare, is RED" {
    printf '/app-ui 2027-01-01T10:00:00Z 0\n/calendar 2027-01-01T10:00:01Z 0\n' > "$T/before"
    cp "$T/before" "$T/after"
    sourced 'judge_unchanged "'"$T"'/before" "'"$T"'/after"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"2 container(s), none restarted"* ]]
    sed -i 's/10:00:01Z 0/10:05:00Z 1/' "$T/after"
    sourced 'judge_unchanged "'"$T"'/before" "'"$T"'/after"'
    [ "$status" -eq 1 ]
    [[ "$output" == *"/calendar"* ]]
    : > "$T/before"; : > "$T/after"
    sourced 'judge_unchanged "'"$T"'/before" "'"$T"'/after"'
    [ "$status" -eq 1 ]
}

@test "containers: the snapshot covers the state project beside both app colours" {
    mkdir -p "$T/bin"
    # docker stand-in: one container per project, named after it
    printf '#!/usr/bin/env bash\nif [[ "$1" == ps ]]; then echo "${4##*=}"; else echo "/${4} 2027-01-01T10:00:00Z 0"; fi\n' > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    PATH="$T/bin:$PATH" POOLED_STACK=t040-shim sourced 'snapshot_containers'
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq 3 ]
    [[ "$output" == *"/t040-shim-state "* && "$output" == *"/t040-shim-app-blue "* && "$output" == *"/t040-shim-app-green "* ]]
}

@test "containers: a restart that comes after the thaw, while the waiting rows go out, turns audit-freeze RED" {
    # the phase with stand-ins: the restart count of one container is what it is once the entries are judged
    local stubs='mkdir -p "$AUDIT_LEDGER"; EXPECTED="'"$T"'/e"
        phase_begin() { :; }; svc() { echo container; }; docker() { echo true; }; freeze() { :; }; thaw() { :; }
        three_changes() { EVENT_ID=event; }; record_three() { :; }; leaf_call() { :; }; waiting() { echo 3; }
        judge_reads() { :; }; await_entries() { :; }; settle_and_judge() { restarts="$RESTARTS_LATER"; }
        snapshot_containers() { echo "/app-ui 2027-01-01T10:00:00Z ${restarts:-0}"; }'
    RESTARTS_LATER=0 PROOF_FREEZE=0 sourced "$stubs"'; phase_audit_freeze; echo "RED=$RED"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"RED=0" ]] || { echo "$output"; return 1; }
    RESTARTS_LATER=1 PROOF_FREEZE=0 sourced "$stubs"'; phase_audit_freeze; echo "RED=$RED"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"a container restarted"*"RED=1" ]] || { echo "$output"; return 1; }
}

@test "backlog: the clock runs from the start of the services, and the start-up time stands beside it" {
    # stand-ins: each service takes 20 s to become healthy (bash lets SECONDS be set), and then no row waits
    local stubs='mkdir -p "$AUDIT_LEDGER"; EXPECTED="'"$T"'/e"; started="'"$T"'/started"
        phase_begin() { : > "$EXPECTED"; }; calendar_stop() { :; }; judge_reads() { :; }; settle_and_judge() { :; }
        calendar_start() { SECONDS=$(( SECONDS + 20 )); : > "$started"; }
        waiting() { if [[ -e "$started" ]]; then echo 0; else echo 2; fi; }
        outbox_q() { printf "%s\n" "row-1|event-1" "row-2|event-2"; }
        app_read() { REQ_STATUS=404 REQ_MS=5; }'
    PROOF_BACKLOG=2 sourced "$stubs"'; phase_audit_backlog'
    [ "$status" -eq 0 ]
    [[ "$output" =~ delivered\ 4[0-9]\ s\ after\ the\ first\ service\ was\ started ]] || { echo "$output"; return 1; }
    [[ "$output" =~ both\ healthy\ after\ 4[0-9]\ s ]] || { echo "$output"; return 1; }
}

@test "the services start with the module role's password from the scratch root, handed over by environment only" {
    mkdir -p "$T/bin" "$T/root/etc/secrets/tenant-create" "$T/env"
    printf '#!/usr/bin/env bash\necho "argv: $*" >> "%s"\necho "env: ${CALENDAR_APP_PASSWORD:-none}" >> "%s"\n' \
        "$T/docker.log" "$T/docker.log" > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    printf 'role-password-of-the-file\n' > "$T/root/etc/secrets/tenant-create/module_app_password_calendar"
    echo "GREMION_ROOT=$T/root" > "$T/env/state.env"
    PATH="$T/bin:$PATH" POOLED_ENV_DIR="$T/env" CALENDAR_APP_PASSWORD=from-the-caller \
        sourced 'mkdir -p "$AUDIT_LEDGER"; leaf_compose blue up -d calendar-service'
    [ "$status" -eq 0 ]
    grep -qx 'env: role-password-of-the-file' "$T/docker.log"
    grep -q '^argv: compose .*app-blue\.env .*--profile calendar .*up -d calendar-service$' "$T/docker.log"
    run grep -c 'role-password' <(grep '^argv:' "$T/docker.log")
    [ "$output" = 0 ]
    # without the file the services do not start at all
    rm "$T/root/etc/secrets/tenant-create/module_app_password_calendar" "$T/docker.log"
    PATH="$T/bin:$PATH" POOLED_ENV_DIR="$T/env" sourced 'mkdir -p "$AUDIT_LEDGER"; leaf_compose blue up -d calendar-service'
    [ "$status" -ne 0 ]
    [ ! -e "$T/docker.log" ]
}

@test "compose gets the checked stack and project, nothing of that kind from the caller's environment or directory" {
    mkdir -p "$T/bin" "$T/env" "$T/root/etc/secrets/tenant-create"
    # docker stand-in: logs its arguments and every variable compose would prefer to the env file
    printf '#!/usr/bin/env bash\necho "argv: $*" >> "%s"\nenv | grep -E "^(STACK|COMPOSE_[A-Z_]+)=" >> "%s"\ntrue\n' \
        "$T/docker.log" "$T/docker.log" > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    echo 'role-password-of-the-file' > "$T/root/etc/secrets/tenant-create/module_app_password_calendar"
    echo "GREMION_ROOT=$T/root" > "$T/env/state.env"
    cd "$T"
    PATH="$T/bin:$PATH" POOLED_STACK=t040-aaaaaaaa POOLED_ENV_DIR=env PROOF_OUT=outrel STACK=example-stack COMPOSE_PROJECT_NAME=example-stack-app-blue \
        COMPOSE_FILE=docker-compose.yml COMPOSE_PROFILES=example COMPOSE_PATH_SEPARATOR=';' COMPOSE_ENV_FILES=example.env \
        sourced 'mkdir -p "$AUDIT_LEDGER"; leaf_compose blue stop calendar-service'
    [ "$status" -eq 0 ]
    # the env file that was read and the log that was written are the ones of the caller's directory, although compose runs from the repository
    [ -e "$T/outrel/ledger/audit/compose.log" ]
    grep -q '^argv: compose --env-file [^ ]*/env/app-blue\.env ' "$T/docker.log" || { cat "$T/docker.log"; return 1; }
    run bash -c 'grep -v "^argv:" "$1" | sort' _ "$T/docker.log"
    [ "$output" = $'COMPOSE_PROJECT_NAME=t040-aaaaaaaa-app-blue\nSTACK=t040-aaaaaaaa' ] || { echo "$output"; return 1; }
}

@test "the old-style row goes into the outbox of all three services" {
    # docker stand-in: like the engine's `exec -i` it reads its stdin away, and only then
    mkdir -p "$T/bin"
    printf '#!/usr/bin/env bash\n[[ " $* " != *" -i "* ]] || cat >/dev/null\necho "$*" >> "%s"\necho 00000000-0000-4000-8000-000000000001\n' \
        "$T/docker.log" > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    PATH="$T/bin:$PATH" sourced 'mkdir -p "$AUDIT_LEDGER"
        phase_begin() { : > "$EXPECTED"; }; svc() { echo container; }; q() { echo whole; }
        kernel_db() { echo kernel; }; outbox_db() { echo "outbox-of-$1"; }
        await_entries() { :; }; settle_and_judge() { cut -d"|" -f3,4 "$EXPECTED"; }
        phase_audit_old_row'
    [ "$status" -eq 0 ]
    [[ "$output" == *"calendar.event.update|calendar-service"* ]]
    [[ "$output" == *"content.publish|content-service"* ]]
    [[ "$output" == *"newsletter.send|newsletter-service"* ]]
    [ "$(grep -c 'INSERT INTO outbox' "$T/docker.log")" -eq 3 ]
}

@test "a read of the app counts only when the answer is the route's own, which comes after its database query" {
    echo 'PLATFORM_DOMAIN=proof.test' > "$T/state.env"
    local stub='req() { REQ_STATUS=404; REQ_BODY="$BODY"; }; app_read blue x; echo "status=$REQ_STATUS"'
    local body
    for body in '{"message":"PDF not available"}' '{"message":"PDF nicht verfügbar","errId":"e"}'; do
        BODY="$body" POOLED_ENV_DIR="$T" sourced "$stub"
        [ "$status" -eq 0 ]
        [[ "$output" == *"status=404" ]] || { echo "$body: $output"; return 1; }
    done
    # the same status from somewhere before the route: an unknown host, an unknown path, a module gate
    for body in 'Not Found' '{"message":"Not found"}' ''; do
        BODY="$body" POOLED_ENV_DIR="$T" sourced "$stub"
        [ "$status" -eq 0 ]
        [[ "$output" != *"status=404" ]] || { echo "counted: $body"; return 1; }
    done
}

@test "the request helper does what the proof relies on (node --test)" {
    command -v node >/dev/null || skip "node not on PATH"
    run node --test "$REPO_ROOT/test/host/fixtures/audit-delivery/request.test.mjs"
    [ "$status" -eq 0 ] || { printf '%s\n' "$output" | tail -30; return 1; }
    [[ "$output" =~ pass\ ([0-9]+) ]] && [ "${BASH_REMATCH[1]}" -ge 3 ]
}

# ── which stack the proof may touch ─────────────────────────────────────────

# the env files of a pooled stack in $T/env, as far as the proof reads them
env_files() { # <stack>
    local p
    mkdir -p "$T/env" "$T/root"
    for p in state app-blue app-green; do
        printf 'STACK=%s\nCOMPOSE_PROJECT_NAME=%s-%s\n' "$1" "$1" "$p" > "$T/env/$p.env"
    done
    echo "GREMION_ROOT=$T/root" >> "$T/env/state.env"
}

# a docker stand-in that logs every call, the env dir of a pooled stack and a complete ledger made for <stack>
ready_for() { # <stack of the ledger> [stack of the env files, else the same]
    local ledger="$PROOF_OUT/ledger/audit"
    mkdir -p "$T/bin" "$ledger"
    printf '#!/usr/bin/env bash\necho "$*" >> "%s"\n' "$T/docker.log" > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    env_files "${2:-$1}"
    echo 00000000-0000-4000-8000-00000000000a > "$ledger/customer-x"
    echo 00000000-0000-4000-8000-00000000000b > "$ledger/customer-y"
    echo proofmark-1 > "$ledger/marker"
    echo "$1" > "$ledger/stack"
}

on_stack() { # <POOLED_STACK> <command...> -- with an operator, and with no waiting times
    PATH="$T/bin:$PATH" POOLED_STACK="$1" POOLED_ENV_DIR="$T/env" PROOF_OPERATOR_ID=00000000-0000-4000-8000-000000000001 \
        PROOF_SETTLE=0 PROOF_FREEZE=0 "${@:2}"
}

# every phase on <POOLED_STACK>: status 2, the given text, and the stand-in never called
every_phase_refuses() { # <POOLED_STACK> <pattern of the output>
    local ph phases
    phases="$(bash -c '. "$1"; printf "%s\n" "${AUDIT_PHASES[@]}"' _ "$PROOF")"
    [ -n "$phases" ]
    for ph in $phases; do
        on_stack "$1" run bash "$PROOF" "$ph"
        [[ "$status" -eq 2 && "$output" == $2 ]] || { echo "$ph: status $status: $output"; return 1; }
        [ ! -e "$T/docker.log" ] || { echo "$ph called the engine: $(head -n 3 "$T/docker.log")"; return 1; }
    done
}

@test "a stack that is no scratch stack: every phase ends before the engine is called" {
    ready_for example-stack
    every_phase_refuses example-stack '*scratch pooled stacks only*POOLED_STACK=example-stack*'
    # a scratch name with a host's root given is no scratch stack either
    ready_for t040-aaaaaaaa
    PROOF_GREMION_ROOT="$T/root" every_phase_refuses t040-aaaaaaaa '*scratch pooled stacks only*POOLED_STACK=t040-aaaaaaaa*'
}

@test "a ledger of another scratch stack: every phase ends before the engine is called" {
    ready_for t040-aaaaaaaa t040-bbbbbbbb
    every_phase_refuses t040-bbbbbbbb '*made for the stack t040-aaaaaaaa*scratch pooled stacks only*POOLED_STACK=t040-bbbbbbbb*'
    [ "$(cat "$PROOF_OUT/ledger/audit/stack")" = t040-aaaaaaaa ]
}

@test "env files of another stack: every phase ends before the engine is called" {
    ready_for t040-aaaaaaaa example-stack
    mkdir -p "$T/root/etc/secrets/tenant-create"
    echo 'role-password-of-the-file' > "$T/root/etc/secrets/tenant-create/module_app_password_calendar"
    every_phase_refuses t040-aaaaaaaa '*scratch pooled stacks only*state.env does not name it*POOLED_STACK=t040-aaaaaaaa*'
}

@test "each of the three env files has to be there and to name the stack and its own project" {
    local case file
    for case in 'state:rm "$T/env/state.env"' 'state:rm -r "$T/env"' 'app-green:rm "$T/env/app-green.env"' \
                'state:sed -i /^STACK=/d "$T/env/state.env"' \
                'app-blue:sed -i s/^STACK=.*/STACK=example-stack/ "$T/env/app-blue.env"' \
                'app-green:sed -i s/^COMPOSE_PROJECT_NAME=.*/COMPOSE_PROJECT_NAME=example-stack-app-green/ "$T/env/app-green.env"'; do
        file="${case%%:*}"
        ready_for t040-aaaaaaaa
        eval "${case#*:}"
        on_stack t040-aaaaaaaa run bash "$PROOF" audit-backlog
        [[ "$status" -eq 2 && "$output" == *"scratch pooled stacks only"*"/$file.env does not name it"*"POOLED_STACK=t040-aaaaaaaa"* ]] \
            || { echo "$case: status $status: $output"; return 1; }
        [[ "$output" != *"No such file"* ]] || { echo "$case: $output"; return 1; }
        [ ! -e "$T/docker.log" ] || { echo "$case called the engine: $(head -n 3 "$T/docker.log")"; return 1; }
    done
}

@test "the root has to be the one beside the env files: every phase ends before the engine is called" {
    local case
    mkdir -p "$T/other/root"
    for case in "s|^GREMION_ROOT=.*|GREMION_ROOT=$T/other/root|" '/^GREMION_ROOT=/d' 's|^GREMION_ROOT=.*|GREMION_ROOT=|' "s|^GREMION_ROOT=.*|GREMION_ROOT=$T/nowhere|"; do
        ready_for t040-aaaaaaaa
        sed -i "$case" "$T/env/state.env"
        every_phase_refuses t040-aaaaaaaa '*scratch pooled stacks only*root folder beside*POOLED_STACK=t040-aaaaaaaa*' || { echo "case: $case"; return 1; }
    done
}

@test "compose is given the stack and the project that were checked, whatever else the env file holds" {
    ready_for t040-aaaaaaaa
    mkdir -p "$T/root/etc/secrets/tenant-create"
    echo 'role-password-of-the-file' > "$T/root/etc/secrets/tenant-create/module_app_password_calendar"
    printf 'export STACK=example-stack\nexport COMPOSE_PROJECT_NAME=example-stack-app-blue\n' >> "$T/env/app-blue.env"
    printf '#!/usr/bin/env bash\necho "$STACK $COMPOSE_PROJECT_NAME" >> "%s"\n' "$T/docker.log" > "$T/bin/docker"
    PATH="$T/bin:$PATH" POOLED_STACK=t040-aaaaaaaa POOLED_ENV_DIR="$T/env" sourced 'require_scratch_stack; leaf_compose blue stop calendar-service'
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(cat "$T/docker.log")" = 't040-aaaaaaaa t040-aaaaaaaa-app-blue' ] || { cat "$T/docker.log"; return 1; }
}

@test "the env files render-env writes are the ones a phase accepts" {
    mkdir -p "$T/bin"
    printf '#!/usr/bin/env bash\ntrue\n' > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    PATH="$T/bin:$PATH" POOLED_STACK=t040-aaaaaaaa POOLED_OUT="$T/pooled" POOLED_NO_HEAD_PIN=1 POOLED_AUDIT=1 \
        run bash "$REPO_ROOT/test/host/integration/pooled-stack-proof.sh" render-env
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    mkdir -p "$T/pooled/root"  # `prepare` makes it before any phase
    PATH="$T/bin:$PATH" POOLED_STACK=t040-aaaaaaaa POOLED_ENV_DIR="$T/pooled/env" sourced 'require_scratch_stack; echo accepted'
    [[ "$status" -eq 0 && "$output" == *accepted ]] || { echo "status $status: $output"; return 1; }
}

@test "audit-customers writes the stack into the ledger, a phase on that stack begins, and none without it" {
    local stubs='need_pooled() { :; }; seed_gate_fixtures() { :; }; panel_create() { echo rid; }; executor_once() { echo succeeded; }
        customer_id() { if [[ "$1" == "$X" ]]; then echo 00000000-0000-4000-8000-00000000000a; else echo 00000000-0000-4000-8000-00000000000b; fi; }
        dbs_module() { printf "t_%s__calendar\n" 0000000000004000800000000000000a 0000000000004000800000000000000b; }'
    env_files t040-aaaaaaaa
    export POOLED_ENV_DIR="$T/env"
    POOLED_STACK=t040-aaaaaaaa sourced "$stubs"'; phase_audit_customers; phase_begin; echo "begun RED=$RED"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"begun RED=0" ]] || { echo "$output"; return 1; }
    [ "$(cat "$PROOF_OUT/ledger/audit/stack")" = t040-aaaaaaaa ]
    # a ledger that names no stack is not one a phase works from
    rm "$PROOF_OUT/ledger/audit/stack"
    POOLED_STACK=t040-aaaaaaaa sourced "$stubs"'; phase_begin; echo begun'
    [ "$status" -eq 2 ]
    [[ "$output" == *"run audit-customers first"* ]]
    # nor is one whose stack file holds a line break alone
    printf '\n' > "$PROOF_OUT/ledger/audit/stack"
    POOLED_STACK=t040-aaaaaaaa sourced "$stubs"'; phase_begin; echo begun'
    [ "$status" -eq 2 ] || { echo "status $status: $output"; return 1; }
    [[ "$output" == *"run audit-customers first"* ]]
}

# ── stops and starts of a service ───────────────────────────────────────────

@test "a start or stop without the module role's password file says so on the terminal" {
    mkdir -p "$T/bin" "$T/env"
    printf '#!/usr/bin/env bash\necho "$*" >> "%s"\n' "$T/docker.log" > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    echo "GREMION_ROOT=$T/root" > "$T/env/state.env"
    local call
    for call in 'calendar_start blue' 'calendar_stop blue' \
                'phase_begin() { :; }; svc() { echo container; }; phase_audit_up'; do
        PATH="$T/bin:$PATH" POOLED_ENV_DIR="$T/env" sourced 'mkdir -p "$AUDIT_LEDGER"; '"$call"
        [ "$status" -eq 2 ] || { echo "$call: status $status: $output"; return 1; }
        [[ "$output" == *"FATAL: no module role password in $T/root/etc/secrets/tenant-create/module_app_password_calendar"* ]] \
            || { echo "$call: $output"; return 1; }
        [[ "$output" != *"No such file"* ]] || { echo "$call: $output"; return 1; }
    done
    [ ! -e "$T/docker.log" ]
}

@test "a service that does not stop or start shows the end of compose.log and turns the proof RED" {
    mkdir -p "$T/bin" "$T/env" "$T/root/etc/secrets/tenant-create"
    # docker stand-in: compose fails and says why, and no container is listed
    printf '#!/usr/bin/env bash\n[[ "$1" != compose ]] || { echo "stand-in: compose says why" >&2; exit 1; }\n' > "$T/bin/docker"
    chmod +x "$T/bin/docker"
    echo 'role-password-of-the-file' > "$T/root/etc/secrets/tenant-create/module_app_password_calendar"
    echo "GREMION_ROOT=$T/root" > "$T/env/state.env"
    local call
    for call in calendar_stop calendar_start; do
        PATH="$T/bin:$PATH" POOLED_ENV_DIR="$T/env" PROOF_OUT="$T/out-$call" \
            sourced 'mkdir -p "$AUDIT_LEDGER"; run_phase() { '"$call"' blue; }; main audit-changes'
        [ "$status" -eq 1 ] || { echo "$call: status $status: $output"; return 1; }
        [[ "$output" == *"stand-in: compose says why"*"FAIL app-blue"*"[audit-proof] RED"* ]] || { echo "$call: $output"; return 1; }
        [[ "$output" != *"is stopped"* ]]
        grep -qx 'stand-in: compose says why' "$T/out-$call/ledger/audit/compose.log"
    done
}
