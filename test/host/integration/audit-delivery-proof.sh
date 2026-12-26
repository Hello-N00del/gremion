#!/usr/bin/env bash
# ============================================================
# audit-delivery-proof.sh — the RUNNING proof that the audit entries of the
# calendar, content and newsletter services arrive in the right customer's
# audit_log (docs/ops/pilot-services.md).
#
#   bash test/host/integration/audit-delivery-proof.sh <phase>...
#
# It runs against a running pooled stack rendered with POOLED_AUDIT=1
# (pooled-stack-proof.sh) with BOTH app colours up, after
# customer-provision-proof.sh customer-layout and customer-init. It takes its
# names, settings and helpers from that script (POOLED_STACK, POOLED_ENV_DIR,
# PROOF_OUT), and makes its own two customers, proof-x and proof-y. Scratch
# stacks only: it stops services, pauses a database server and writes rows into
# outbox tables. Every phase asks scratch_stack first and ends without an answer
# from it, and state.env, app-blue.env and app-green.env of POOLED_ENV_DIR have to
# name the same stack and their own compose project. audit-customers writes the
# stack's name into the ledger, and a ledger serves that stack only.
#
# The changes are made by calling a service from inside an app container, with
# the service's own secret and an invented person as subject. Every entry is
# read from the customer's database. The outbox row's id ties the two.
#
# Phases, in order (each is its own call; state lives under ${OUT}):
#   audit-customers proof-x and proof-y, created through the panel's queue with
#                   the calendar
#   audit-up        the calendar, content and newsletter services of both
#                   colours; each answers for each customer, and each colour's
#                   app reads each customer's database
#   audit-changes   create, update and delete of an event per customer: within
#                   two minutes one entry each, person, committee and row id;
#                   none in the other customer
#   audit-freeze    the server of the app's databases paused: changes are made
#                   meanwhile, a calendar read answers quickly; after the thaw
#                   one entry each, and no container of the state or app projects restarted,
#                   looked at after the thaw and again once the entries are judged
#   audit-old-row   a waiting row without a person and without committees, put
#                   into the outbox by hand: written as <service>-service under
#                   the whole customer (calendar; content and newsletter too)
#   audit-colours   each colour's calendar service delivers on its own, and with
#                   both running every change still has one entry
#   audit-backlog   PROOF_BACKLOG (300) rows waiting when the services start:
#                   all delivered; how long it took from the start, how long the
#                   start-up was and how long a read of the app took once both
#                   services were healthy are printed
#   audit-logs      a row the app refuses is named in both logs, is marked failed
#                   and stays in the outbox, and writes no entry; no title, subject
#                   or payload key stands in the log of a service or of the app
#
# One entry per row is judged after a further PROOF_SETTLE (65) seconds, two of
# the relay's rounds, so that the other colour's service has tried too. Zero
# checks run is a FAILURE.
#
# Docker shows the control panel as unhealthy on this stack: customer-init does not
# make its two sign-in secrets (etc/secrets/control-panel), and no phase here uses it.
# ============================================================
# shellcheck source=customer-provision-proof.sh
. "$(dirname "${BASH_SOURCE[0]}")/customer-provision-proof.sh"

AUDIT_PHASES=(audit-customers audit-up audit-changes audit-freeze audit-old-row audit-colours audit-backlog audit-logs)
AUDIT_LEDGER="${OUT}/ledger/audit"
EXPECTED="${AUDIT_LEDGER}/expected"    # the rows of the running phase, and what each must become
KNOWN="${AUDIT_LEDGER}/known"          # the row ids of every phase so far
ACTUAL="${AUDIT_LEDGER}/actual"        # the services' entries of both customers' audit_log
VALUES="${AUDIT_LEDGER}/values"        # what no log may hold
REQUEST_JS="${ROOT}/test/host/fixtures/audit-delivery/request.mjs"
LEAVES=(calendar content newsletter)

info() { printf '[audit-proof] %s\n' "$*"; }

# ── the judges ──────────────────────────────────────────────────────────────
# expect <x|y> <row id> <field> <user_id> <scope> <object id> <origin|->
expect() {
    printf '%s|%s|%s|%s|%s|%s|%s\n' "$1" "$2" "$3" "$4" "$5" "$6" "$7" >> "$EXPECTED"
    printf '%s\n' "$2" >> "$KNOWN"
}

# judge_entries <expected> <actual: customer|row id|user_id|field|new_value> [known row ids]
judge_entries() {
    local out
    out="$(awk -F'|' -v known="${3:-}" '
        BEGIN { if (known != "") while ((getline line < known) > 0) earlier[line] = 1 }
        FILENAME == ARGV[1] { rows++; row[rows] = $2; home[$2] = $1; field[$2] = $3; user[$2] = $4; scope[$2] = $5; object[$2] = $6; origin[$2] = $7; next }
        { total[$2]++; here[$1, $2]++; got_user[$1, $2] = $3; got_field[$1, $2] = $4; got_value[$1, $2] = $5; from[$2] = $1; act[$2] = $4 }
        function fail(text) { print "FAIL " text; failed++ }
        END {
            if (!rows) fail("no row was expected: nothing was judged")
            for (i = 1; i <= rows; i++) {
                r = row[i]; c = home[r]; n = here[c, r] + 0
                if (total[r] - n > 0) fail("row " r ": " total[r] - n " entry in the other customer")
                if (n != 1) { fail("row " r " (customer " c ", " field[r] "): " n " entries, want 1"); continue }
                if (got_user[c, r] != user[r]) fail("row " r ": actor " got_user[c, r] ", want " user[r])
                if (got_field[c, r] != field[r]) fail("row " r ": act " got_field[c, r] ", want " field[r])
                parts = split(got_value[c, r], v, ":")
                if (v[1] != scope[r] || v[2] != object[r]) fail("row " r ": scope or object " v[1] ":" v[2] ", want " scope[r] ":" object[r])
                rest = v[3]; for (p = 4; p <= parts; p++) rest = rest ":" v[p]
                want = "^" (origin[r] == "-" ? "" : "by_" origin[r] ":") "t[0-9]+:ok$"
                if (rest !~ want) fail("row " r ": the rest of the value is " rest ", want " want)
            }
            for (r in total) {
                if (r in home) continue
                if (!(r in earlier)) fail("row " r ": an entry that no change accounts for (customer " from[r] ", " act[r] ")")
                else if (total[r] > 1) fail("row " r " of an earlier phase: " total[r] " entries, want 1")
            }
            if (!failed) print "PASS " rows
        }' "$1" "$2")" || { bad "the entries could not be judged"; return 1; }
    if [[ "$out" == "PASS "* ]]; then
        ok "${out#PASS } row(s): exactly one entry each, in the right customer, with actor, act, scope, object and result"
        return 0
    fi
    bad "$(grep -c '^FAIL ' <<< "$out") finding(s) in the audit entries (the first 20 follow)"
    sed -n 's/^FAIL /       /p' <<< "$out" | head -n 20 >&2
    return 1
}

# judge_reads <file of "status ms"> <wanted status> <limit ms>
judge_reads() {
    local summary n wrong slowest
    summary="$(awk -v want="$2" '{ n++; if ($1 != want) wrong++; if ($2 + 0 > slowest) slowest = $2 + 0 } END { print n + 0, wrong + 0, slowest + 0 }' "$1")"
    read -r n wrong slowest <<< "$summary"
    local text="${n} read(s), ${wrong} not ${2}, slowest ${slowest} ms (limit ${3} ms)"
    if (( n > 0 && wrong == 0 && slowest <= $3 )); then ok "$text"; else bad "$text"; return 1; fi
}

# judge_logs <log> <values, one per line> [a text the log must hold]
judge_logs() {
    local lines values hits
    lines="$(grep -c '' "$1" || true)"
    values="$(grep -c . "$2" || true)"
    (( lines > 0 )) || { bad "${1##*/}: the log is empty, nothing was looked at"; return 1; }
    (( values > 0 )) || { bad "${1##*/}: there is no value to look for"; return 1; }
    if [[ -n "${3:-}" ]] && ! grep -qF -- "$3" "$1"; then
        bad "${1##*/}: the log does not hold '${3}': it is not the log this proof wrote to"; return 1
    fi
    hits="$(grep -cF -f <(grep . "$2") "$1" || true)"
    if (( hits > 0 )); then bad "${1##*/}: ${hits} line(s) hold a title, a subject or a payload value"; return 1; fi
    ok "${1##*/}: ${lines} line(s), none holds any of the ${values} value(s)"
}

# judge_unchanged <before> <after>: lines of "name start-time restart-count"
judge_unchanged() {
    local n; n="$(grep -c . "$1" || true)"
    if (( n > 0 )) && cmp -s "$1" "$2"; then ok "${n} container(s), none restarted"; return 0; fi
    bad "a container restarted, or there was none to compare: $(diff "$1" "$2" | tr '\n' ' ' || true)"
    return 1
}

# ── customers, databases, services ──────────────────────────────────────────
uuid_new() { local h; h="$(gen)"; printf '%s-%s-4%s-8%s-%s' "${h:0:8}" "${h:8:4}" "${h:13:3}" "${h:17:3}" "${h:20:12}"; }
slug_of() { if [[ "$1" == x ]]; then printf '%s' "$X"; else printf '%s' "$Y"; fi; }
# from the ledger, never from the database: audit-freeze needs it while the database does not answer
cust_id() { tr -d '\r\n' < "${AUDIT_LEDGER}/customer-$1"; }
kernel_db() { local id; id="$(cust_id "$1")"; printf 't_%s__kernel' "${id//-/}"; }
outbox_db() { # <service> <x|y>
    local id
    case "$1" in
        calendar) id="$(cust_id "$2")"; printf 't_%s__calendar' "${id//-/}" ;;
        *) printf '%s_%s' "$1" "$(slug_of "$2")" ;;
    esac
}
qdb() { # <module> <database> <sql> -- the module's own server, one database of it
    # no -i: the SQL travels as an argument, and -i would read away the input of a loop around the call
    docker exec "$(svc state "$1-postgres")" psql -v ON_ERROR_STOP=1 -tAqU "$1" -d "$2" -c "$3" | tr -d '\r'
}
outbox_q() { qdb "$1" "$(outbox_db "$1" "$2")" "$3"; } # <service> <x|y> <sql>
waiting() { outbox_q "$1" "$2" "SELECT count(*) FROM outbox WHERE status <> 'ok'"; }

# The services of one colour. The calendar service logs in as the module's app role: its password is the one the
# scratch root's file holds (gremion-tenant wrote it), not the value of the rendered env file. By environment only.
# What compose says goes into compose.log; a die of this function goes to the terminal.
# Stack and project are the ones require_scratch_stack checked: compose prefers the environment to the env file, so
# neither the caller's variables nor another line of that file decides.
leaf_compose() { # <colour> <compose args...>
    local c="$1" file password env="$PENV/app-$1.env"; shift
    # compose runs from the repository, a relative POOLED_ENV_DIR is the caller's
    [[ "$env" == /* || "$env" == [A-Za-z]:* ]] || env="$PWD/$env"
    file="$(croot)/etc/secrets/tenant-create/module_app_password_calendar"
    password="$(tr -d '\r\n' 2>/dev/null < "$file")" || password=""
    [[ -n "$password" ]] || die "no module role password in ${file}: run audit-customers first"
    ( unset COMPOSE_PROFILES COMPOSE_FILE COMPOSE_PATH_SEPARATOR COMPOSE_ENV_FILES
        cd "$ROOT" && export CALENDAR_APP_PASSWORD="$password" STACK="$PSTACK" COMPOSE_PROJECT_NAME="${PSTACK}-app-${c}" \
        && docker compose --env-file "$(host_path "$env")" --profile calendar --profile content --profile newsletter "$@" ) \
        >> "$AUDIT_LEDGER/compose.log" 2>&1  # opened in the caller's directory, a relative PROOF_OUT is its own
}
leaves_healthy() { # <colour> <service...>
    local c="$1" leaf cid; shift
    for leaf in "$@"; do
        cid="$(svc "app-$c" "${leaf}-service")"
        if [[ -n "$cid" ]] && wait_health "$cid" 180; then ok "app-$c ${leaf}-service runs and is healthy"
        else bad "app-$c ${leaf}-service is not healthy"; fi
    done
}
calendar_stop() { # <colour>
    leaf_compose "$1" stop calendar-service \
        || { tail -n 20 "$AUDIT_LEDGER/compose.log" >&2; bad "app-$1: the calendar service did not stop"; return; }
    if [[ -z "$(svc "app-$1" calendar-service)" ]]; then ok "app-$1 calendar-service is stopped"
    else bad "app-$1 calendar-service still runs"; fi
}
calendar_start() { # <colour>
    leaf_compose "$1" start calendar-service \
        || { tail -n 20 "$AUDIT_LEDGER/compose.log" >&2; bad "app-$1: the calendar service did not start"; return; }
    leaves_healthy "$1" calendar
}

# ── calls ───────────────────────────────────────────────────────────────────
REQ_STATUS=000 REQ_MS=0 REQ_BODY=""
req() { # <colour> <method> <url> [H:|S:|B: ...] -- from that colour's app container
    local cid out; cid="$(svc "app-$1" gremion-ui)"; shift
    out="$(docker exec -i "$cid" node --input-type=module - "$@" < "$REQUEST_JS" | tr -d '\r')" || out="000 0"
    read -r REQ_STATUS REQ_MS <<< "$(head -n 1 <<< "$out")"
    REQ_BODY="$(sed -n 2p <<< "$out")"
}
leaf_call() { # <colour> <service> <x|y> <method> <path> [actor] [body]
    local c="$1" leaf="$2" who="$3" method="$4" path="$5" actor="${6:-}" body="${7:-}"
    local -a parts=("S:x-internal-auth=INTERNAL_${leaf^^}_SECRET" "H:x-tenant-id=$(cust_id "$who")" "H:x-tenant-slug=$(slug_of "$who")")
    [[ -z "$actor" ]] || parts+=("H:x-actor-sub=${actor}")
    [[ -z "$body" ]] || parts+=("B:${body}")
    req "$c" "$method" "http://${leaf}-service-${c}:8080${path}" "${parts[@]}"
}
# A read of the app that needs no sign-in and looks into the customer's database: the public download of minutes
# that do not exist. The route says so only after its query found none; a 404 with any other words came from before
# the route (an unknown host or path, a module switched off) and is not counted.
app_read() { # <colour> <x|y>
    local host; host="$(host_of "$(slug_of "$2")")"
    req "$1" GET "http://127.0.0.1:3000/api/public/protocols/$(uuid_new)/pdf" "H:accept=application/json" \
        "H:host=${host}" "H:x-forwarded-host=${host}" "S:x-proxy-trust=TENANT_PROXY_SHARED_SECRET"
    if [[ "$REQ_STATUS" == 404 && "$REQ_BODY" != *"PDF not available"* && "$REQ_BODY" != *"PDF nicht verfügbar"* ]]; then
        REQ_STATUS=404-not-the-route
    fi
}
until_status() { # <wanted> <seconds> <what> <command...> -- the command sets REQ_STATUS
    local want="$1" max="$2" what="$3" t0=$SECONDS; shift 3
    while :; do
        "$@"
        [[ "$REQ_STATUS" != "$want" ]] || { ok "${what}: ${want}"; return 0; }
        (( SECONDS - t0 < max )) || break
        sleep 3
    done
    bad "${what}: ${REQ_STATUS} after ${max} s, want ${want}"
    return 1
}

# ── changes of a calendar event ─────────────────────────────────────────────
marker() { cat "$AUDIT_LEDGER/marker"; }
new_person() { local s; s="$(uuid_new)"; printf '%s\n' "$s" >> "$VALUES"; printf '%s' "$s"; }
EVENT_ID=""
create_event() { # <colour> <x|y> <person> <committee> -- sets EVENT_ID
    local m; m="$(marker)"
    leaf_call "$1" calendar "$2" POST /api/v1/events "$3" \
        "{\"title\":\"${m} created\",\"description\":\"${m}\",\"startAt\":\"2027-01-11T10:00:00Z\",\"endAt\":\"2027-01-11T11:00:00Z\",\"createdBy\":\"$3\",\"committeeIds\":[\"$4\"]}"
    EVENT_ID="$(jq -r '.id // empty' <<< "$REQ_BODY" 2>/dev/null | tr -d '\r')" || EVENT_ID=""
    if [[ "$REQ_STATUS" == 201 && -n "$EVENT_ID" ]]; then ok "create in $2 through $1: 201 in ${REQ_MS} ms"
    else bad "create in $2 through $1: ${REQ_STATUS}"; return 1; fi
}
update_event() { # <colour> <x|y> <person> <event>
    leaf_call "$1" calendar "$2" PATCH "/api/v1/events/$4" "$3" "{\"title\":\"$(marker) updated\"}"
    if [[ "$REQ_STATUS" == 200 ]]; then ok "update in $2 through $1: 200 in ${REQ_MS} ms"; else bad "update in $2 through $1: ${REQ_STATUS}"; fi
}
delete_event() { # <colour> <x|y> <person> <event>
    leaf_call "$1" calendar "$2" DELETE "/api/v1/events/$4" "$3"
    if [[ "$REQ_STATUS" == 200 ]]; then ok "delete in $2 through $1: 200 in ${REQ_MS} ms"; else bad "delete in $2 through $1: ${REQ_STATUS}"; fi
}
three_changes() { # <create colour> <update colour> <delete colour> <x|y> <person> <committee> -- sets EVENT_ID
    create_event "$1" "$4" "$5" "$6" || return 1
    update_event "$2" "$4" "$5" "$EVENT_ID"
    delete_event "$3" "$4" "$5" "$EVENT_ID"
}
record_row() { # <x|y> <event> <create|update|delete> <person> <committee> -- the change's one outbox row
    local rows
    rows="$(outbox_q calendar "$1" "SELECT id FROM outbox WHERE correlation_id = '$2' AND event_type = 'event.${3}d'")"
    if [[ "$rows" =~ ^[0-9a-f-]{36}$ ]]; then expect "$1" "$rows" "calendar.event.$3" "$4" "$5" "$2" -
    else bad "$1: the $3 of event $2 has not exactly one outbox row ($(grep -c . <<< "$rows" || true))"; fi
}
record_three() { # <x|y> <event> <person> <committee>
    local act
    for act in create update delete; do record_row "$1" "$2" "$act" "$3" "$4"; done
}

# ── entries ─────────────────────────────────────────────────────────────────
collect_entries() {
    local c
    : > "$ACTUAL"
    for c in x y; do
        q "$(kernel_db "$c")" "SELECT '$c', correlation_id, user_id, field, new_value FROM audit_log WHERE field LIKE 'calendar.%' OR field LIKE 'content.%' OR field LIKE 'newsletter.%' ORDER BY created_at" >> "$ACTUAL"
    done
}
missing_rows() { # how many expected rows have no entry in their customer
    awk -F'|' 'FILENAME == ARGV[1] { have[$1, $2] = 1; next } !(($1, $2) in have) { n++ } END { print n + 0 }' "$ACTUAL" "$EXPECTED"
}
await_entries() { # <seconds>
    local max="$1" t0=$SECONDS left total
    total="$(grep -c . "$EXPECTED" || true)"
    while :; do
        collect_entries
        left="$(missing_rows)"
        (( left > 0 && SECONDS - t0 < max )) || break
        sleep 3
    done
    if (( total > 0 && left == 0 )); then ok "all ${total} row(s) had their entry after $(( SECONDS - t0 )) s (limit ${max} s)"
    else bad "${left} of ${total} row(s) have no entry after ${max} s"; fi
}
settle_and_judge() {
    sleep "${PROOF_SETTLE:-65}"
    collect_entries
    judge_entries "$EXPECTED" "$ACTUAL" "$KNOWN" || true
}

# ── the freeze ──────────────────────────────────────────────────────────────
FROZEN=""
thaw() { [[ -z "$FROZEN" ]] || { docker unpause "$FROZEN" >/dev/null && FROZEN=""; }; }
freeze() { trap thaw EXIT; FROZEN="$1"; docker pause "$1" >/dev/null; } # thawed however the phase ends

snapshot_containers() { # the state containers and the app and service containers of both colours
    local project cid
    for project in state app-blue app-green; do
        for cid in $(docker ps -aq --filter "label=com.docker.compose.project=${PSTACK}-${project}"); do
            docker inspect -f '{{.Name}} {{.State.StartedAt}} {{.RestartCount}}' "$cid"
        done
    done | tr -d '\r' | sort
}

# ── phases ──────────────────────────────────────────────────────────────────
# one key of an env file of POOLED_ENV_DIR, read as penv reads state.env; nothing when the file cannot be read
env_value() { # <project> <key>
    [[ ! -r "$PENV/$1.env" ]] || sed -n "s/^$2=//p" "$PENV/$1.env" | tr -d '"\r' | tail -n1
}

# Scratch pooled stacks only, on that stack's own env files, and a ledger belongs to the stack it was made for.
# The first thing a phase does.
require_scratch_stack() {
    local of="" project root
    [[ -n "$(scratch_stack)" ]] \
        || die "this proof runs on scratch pooled stacks only (a tNNN-<sha8> name and no PROOF_GREMION_ROOT): POOLED_STACK=${PSTACK}"
    # compose takes its project from the app files, and the root of the host tools comes from state.env
    for project in state app-blue app-green; do
        [[ "$(env_value "$project" STACK)" == "$PSTACK" && "$(env_value "$project" COMPOSE_PROJECT_NAME)" == "${PSTACK}-${project}" ]] \
            || die "this proof runs on scratch pooled stacks only, each on its own env files: ${PENV:-(no POOLED_ENV_DIR)}/${project}.env does not name it in STACK and COMPOSE_PROJECT_NAME$(perm_hint "$PENV/${project}.env"): POOLED_STACK=${PSTACK}"
    done
    # render-env puts the scratch root beside the env folder; an installation keeps its env files inside its root
    root="$(env_value state GREMION_ROOT)"
    [[ -n "$root" && "$(cd "$root" 2>/dev/null && pwd -P)" == "$(cd "$PENV/../root" 2>/dev/null && pwd -P || echo none)" ]] \
        || die "this proof runs on scratch pooled stacks only: GREMION_ROOT of ${PENV}/state.env (${root:-empty}) is not the root folder beside its env files: POOLED_STACK=${PSTACK}"
    [[ ! -s "$AUDIT_LEDGER/stack" ]] || of="$(tr -d '\r\n' < "$AUDIT_LEDGER/stack")"
    [[ -z "$of" || "$of" == "$PSTACK" ]] \
        || die "the ledger ${AUDIT_LEDGER} was made for the stack ${of}; this proof runs on scratch pooled stacks only, each with its own ledger: POOLED_STACK=${PSTACK}"
}

phase_begin() {
    require_scratch_stack
    need_pooled no-operator
    [[ -s "$AUDIT_LEDGER/customer-x" && -s "$AUDIT_LEDGER/customer-y" && -s "$AUDIT_LEDGER/marker" \
        && "$(tr -d '\r\n' 2>/dev/null < "$AUDIT_LEDGER/stack")" == "$PSTACK" ]] \
        || die "no customers in ${AUDIT_LEDGER}: run audit-customers first"
    : > "$EXPECTED"
    touch "$KNOWN"
}

phase_audit_customers() {
    require_scratch_stack
    need_pooled
    mkdir -p "$AUDIT_LEDGER"
    seed_gate_fixtures calendar
    local c slug rid st id
    for c in x y; do
        slug="$(slug_of "$c")"
        rid="$(panel_create "$slug" calendar "$OUT/ledger/dpia.json")" || { bad "could not queue the create request for ${slug}"; return; }
        st="$(executor_once "$rid" "$OUT/ledger/create-${slug}.log")" || true
        if [[ "$st" != succeeded ]]; then
            tail -n 25 "$OUT/ledger/create-${slug}.log" >&2 || true
            bad "create ${slug}: the request is ${st:-unknown}: $(request_outcome "$rid")"
            return
        fi
        id="$(customer_id "$slug")"
        [[ "$id" =~ $UUID_RE ]] || { bad "no customer id for ${slug}"; return; }
        printf '%s\n' "$id" > "$AUDIT_LEDGER/customer-$c"
        if grep -qx "t_${id//-/}__calendar" <<< "$(dbs_module calendar)"; then ok "${slug} is created and has its calendar database"
        else bad "${slug} has no calendar database"; fi
    done
    printf 'proofmark-%s\n' "$(gen)" > "$AUDIT_LEDGER/marker"
    { cat "$AUDIT_LEDGER/marker"; printf 'changedFields\neventDbId\n'; } > "$VALUES"
    : > "$KNOWN"
    printf '%s\n' "$PSTACK" > "$AUDIT_LEDGER/stack"
}

phase_audit_up() {
    phase_begin
    local c who leaf
    for c in blue green; do
        [[ -n "$(svc "app-$c" gremion-ui)" ]] || { bad "app-$c does not run (pooled-stack-proof.sh app-up $c)"; return; }
        leaf_compose "$c" up -d --no-deps --pull never calendar-service content-service newsletter-service \
            || { tail -n 20 "$AUDIT_LEDGER/compose.log" >&2; bad "app-$c: the services did not come up"; return; }
        leaves_healthy "$c" "${LEAVES[@]}"
    done
    # A service learns of a customer at its first request; its background rounds visit known customers only.
    for c in blue green; do
        for who in x y; do
            for leaf in "${LEAVES[@]}"; do
                local path=/api/v1/events
                case "$leaf" in content) path=/api/v1/posts ;; newsletter) path=/api/v1/newsletters ;; esac
                until_status 200 90 "app-$c ${leaf}-service answers for $who" leaf_call "$c" "$leaf" "$who" GET "$path" || true
            done
            until_status 404 180 "app-$c reads the database of $who" app_read "$c" "$who" || true
        done
    done
}

phase_audit_changes() {
    phase_begin
    local c person committee
    for c in x y; do
        person="$(new_person)"; committee="$(uuid_new)"
        three_changes blue blue blue "$c" "$person" "$committee" && record_three "$c" "$EVENT_ID" "$person" "$committee"
    done
    await_entries 120
    settle_and_judge
}

phase_audit_freeze() {
    phase_begin
    local pg c reads="$AUDIT_LEDGER/reads-freeze" t0
    local -A person=() committee=() event=()
    pg="$(svc state postgres)"
    [[ -n "$pg" ]] || { bad "no state postgres runs"; return; }
    for c in x y; do person[$c]="$(new_person)"; committee[$c]="$(uuid_new)"; done
    snapshot_containers > "$AUDIT_LEDGER/containers-before"
    : > "$reads"
    freeze "$pg"
    t0=$SECONDS
    if [[ "$(docker inspect -f '{{.State.Paused}}' "$pg" | tr -d '\r')" == true ]]; then ok "the server of the app's databases is paused"
    else bad "the server of the app's databases is not paused"; fi
    for c in x y; do
        three_changes blue green blue "$c" "${person[$c]}" "${committee[$c]}" && event[$c]="$EVENT_ID"
    done
    # several of the relay's rounds, with a calendar read of each colour and customer between
    while (( SECONDS - t0 < ${PROOF_FREEZE:-100} )); do
        for c in blue green; do
            leaf_call "$c" calendar x GET /api/v1/events; printf '%s %s\n' "$REQ_STATUS" "$REQ_MS" >> "$reads"
            leaf_call "$c" calendar y GET /api/v1/events; printf '%s %s\n' "$REQ_STATUS" "$REQ_MS" >> "$reads"
        done
        sleep 10
    done
    for c in x y; do
        if [[ "$(waiting calendar "$c")" == 3 ]]; then ok "$c: the three changes wait in the calendar service's outbox"
        else bad "$c: $(waiting calendar "$c") row(s) wait while the database is paused, want 3"; fi
    done
    thaw
    info "paused for $(( SECONDS - t0 )) s"
    snapshot_containers > "$AUDIT_LEDGER/containers-after"
    judge_unchanged "$AUDIT_LEDGER/containers-before" "$AUDIT_LEDGER/containers-after" || true
    judge_reads "$reads" 200 "${PROOF_READ_MS:-3000}" || true
    for c in x y; do
        [[ -z "${event[$c]:-}" ]] || record_three "$c" "${event[$c]}" "${person[$c]}" "${committee[$c]}"
    done
    await_entries 120
    settle_and_judge
    # the waiting rows go out after the thaw: a restart that this sets off shows only now
    snapshot_containers > "$AUDIT_LEDGER/containers-settled"
    info "the containers again, after the entries were judged:"
    judge_unchanged "$AUDIT_LEDGER/containers-before" "$AUDIT_LEDGER/containers-settled" || true
}

phase_audit_old_row() {
    phase_begin
    local whole leaf type key field object row
    whole="$(q "$(kernel_db x)" "SELECT coalesce((SELECT body_id::text FROM idt.body WHERE kind_key = 'verwaltung' AND state = 'active' ORDER BY created_at, body_id LIMIT 1), '00000000-0000-0000-0000-000000000000')")"
    while read -r leaf type key field; do
        object="$(uuid_new)"
        row="$(outbox_q "$leaf" x "INSERT INTO outbox (event_type, payload) VALUES ('${type}', '{\"${key}\":\"${object}\"}') RETURNING id")"
        if [[ "$row" =~ ^[0-9a-f-]{36}$ ]]; then
            ok "${leaf}: a row of type ${type} without a person put into the outbox of x"
            expect x "$row" "$field" "${leaf}-service" "$whole" "$object" unknown
        else bad "${leaf}: the row could not be put into the outbox"; fi
    done <<'EOF'
calendar event.updated eventDbId calendar.event.update
content publish.succeeded postId content.publish
newsletter send.succeeded newsletterId newsletter.send
EOF
    if [[ "$(grep -c . "$EXPECTED" || true)" == "${#LEAVES[@]}" ]]; then ok "every service has its row"
    else bad "not every service has its row: the phase would judge less than it says"; fi
    await_entries 120
    settle_and_judge
}

phase_audit_colours() {
    phase_begin
    local c person committee other
    # one colour alone, then the other: each has delivered to its own app
    for c in blue green; do
        if [[ "$c" == blue ]]; then other=green; else other=blue; fi
        calendar_stop "$other"
        person="$(new_person)"; committee="$(uuid_new)"
        create_event "$c" x "$person" "$committee" && record_row x "$EVENT_ID" create "$person" "$committee"
        await_entries 120
        calendar_start "$other"
    done
    # both together
    leaves_healthy blue calendar
    leaves_healthy green calendar
    for c in x y; do
        person="$(new_person)"; committee="$(uuid_new)"
        three_changes blue green blue "$c" "$person" "$committee" && record_three "$c" "$EVENT_ID" "$person" "$committee"
    done
    await_entries 120
    settle_and_judge
}

phase_audit_backlog() {
    phase_begin
    local n="${PROOF_BACKLOG:-300}" max="${PROOF_DRAIN_LIMIT:-600}" person committee row object t0 up left
    local reads="$AUDIT_LEDGER/reads-backlog" idle="$AUDIT_LEDGER/reads-idle"
    [[ "$n" =~ ^[1-9][0-9]{0,3}$ ]] || die "PROOF_BACKLOG '${n}' is not a number of rows"
    calendar_stop blue
    calendar_stop green
    person="$(new_person)"; committee="$(uuid_new)"
    outbox_q calendar x "INSERT INTO outbox (event_type, payload) SELECT 'event.updated', jsonb_build_object('eventDbId', gen_random_uuid(), 'committeeIds', jsonb_build_array('${committee}'::text), 'actor', '${person}'::text) FROM generate_series(1, ${n}) RETURNING id, payload->>'eventDbId'" \
        > "$AUDIT_LEDGER/backlog"
    while IFS='|' read -r row object; do
        expect x "$row" calendar.event.update "$person" "$committee" "$object" -
    done < "$AUDIT_LEDGER/backlog"
    if [[ "$(waiting calendar x)" == "$n" ]]; then ok "${n} rows wait in the calendar service's outbox of x"
    else bad "$(waiting calendar x) rows wait, want ${n}"; fi
    : > "$idle"; : > "$reads"
    for _ in 1 2 3 4 5; do app_read blue x; printf '%s %s\n' "$REQ_STATUS" "$REQ_MS" >> "$idle"; done
    info "reads of the app before the start:"
    judge_reads "$idle" 404 "${PROOF_APP_READ_MS:-3000}" || true
    # from the start: the first service delivers while the second one is still coming up
    t0=$SECONDS
    calendar_start blue
    calendar_start green
    up=$(( SECONDS - t0 ))
    while :; do
        app_read blue x; printf '%s %s\n' "$REQ_STATUS" "$REQ_MS" >> "$reads"
        left="$(waiting calendar x)"
        (( left > 0 && SECONDS - t0 < max )) || break
        sleep 5
    done
    if (( left == 0 )); then ok "the backlog of ${n} rows is delivered $(( SECONDS - t0 )) s after the first service was started (both healthy after ${up} s)"
    else bad "${left} of ${n} rows still wait after ${max} s"; fi
    info "reads of the app while the backlog was delivered:"
    judge_reads "$reads" 404 "${PROOF_APP_READ_MS:-3000}" || true
    settle_and_judge
}

service_logs() { # <compose service...> -- both colours' containers
    local c name
    for c in blue green; do
        for name in "$@"; do
            for cid in $(docker ps -aq --filter "label=com.docker.compose.project=${PSTACK}-app-$c" --filter "label=com.docker.compose.service=${name}"); do
                docker logs "$cid" 2>&1
            done
        done
    done
}

phase_audit_logs() {
    phase_begin
    local person row t0 state leaves="$AUDIT_LEDGER/services.log" app="$AUDIT_LEDGER/app.log"
    person="$(new_person)"
    row="$(outbox_q calendar x "INSERT INTO outbox (event_type, payload) VALUES ('proof.unknown', '{\"title\":\"$(marker) refused\",\"actor\":\"${person}\"}') RETURNING id")"
    [[ "$row" =~ ^[0-9a-f-]{36}$ ]] || { bad "the row the app must refuse could not be put into the outbox"; return; }
    t0=$SECONDS
    while :; do
        service_logs calendar-service content-service newsletter-service > "$leaves"
        service_logs gremion-ui > "$app"
        if grep -qF -- "$row" "$leaves" && grep -qF -- "$row" "$app"; then break; fi
        (( SECONDS - t0 < 120 )) || break
        sleep 5
    done
    judge_logs "$leaves" "$VALUES" "$row" || true
    judge_logs "$app" "$VALUES" "$row" || true
    state="$(outbox_q calendar x "SELECT status, attempts > 0 FROM outbox WHERE id = '${row}'")"
    if [[ "$state" == "failed|t" ]]; then ok "the refused row is marked failed and stays in the outbox"
    else bad "the refused row is '${state}', want failed with a try counted"; fi
    collect_entries
    if grep -qF -- "$row" "$ACTUAL"; then bad "the refused row has an audit entry"; else ok "the refused row has no audit entry"; fi
    outbox_q calendar x "DELETE FROM outbox WHERE id = '${row}'" > /dev/null
}

run_phase() {
    case "$1" in
        audit-customers) phase_audit_customers ;;
        audit-up) phase_audit_up ;;
        audit-changes) phase_audit_changes ;;
        audit-freeze) phase_audit_freeze ;;
        audit-old-row) phase_audit_old_row ;;
        audit-colours) phase_audit_colours ;;
        audit-backlog) phase_audit_backlog ;;
        audit-logs) phase_audit_logs ;;
        *) die "unknown phase '$1'" ;;
    esac
}

main() {
    [[ $# -gt 0 ]] || die "usage: audit-delivery-proof.sh <phase>... (${AUDIT_PHASES[*]})"
    PHASES="$*"
    info "STACK=${STACK} ledger=${AUDIT_LEDGER}"
    local ph
    for ph in "$@"; do run_phase "$ph"; done
    printf '%s phases [%s] checks=%s RED=%s\n' "$(now)" "$PHASES" "$CHECKS" "$RED" | ledger run.log
    (( CHECKS > 0 )) || { echo "[audit-proof] RED: zero checks ran" >&2; exit 1; }
    if (( RED )); then echo "[audit-proof] RED" >&2; exit 1; fi
    echo "[audit-proof] GREEN (${CHECKS} checks)"
}
# sourced (test/host/audit-delivery-proof.bats drives the judges): stop here
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0
main "$@"
