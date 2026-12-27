#!/usr/bin/env bats
# Static guards on test/host/integration/customer-provision-proof.sh (#50): the
# proof drifted from the verbs and directories it drives, and only a live Linux
# run noticed. Each guard reads the script, so it runs on every host.

setup() {
    REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
    PROOF="$REPO_ROOT/test/host/integration/customer-provision-proof.sh"
}

@test "every 'tenant reconcile ... --apply' in the proof passes --reason (gremion-tenant refuses an unaudited apply)" {
    run grep -nE 'tenant reconcile [^|;]*--apply' "$PROOF"
    [ "$status" -eq 0 ]
    local re='--reason "[^"]{10,}"'
    while IFS= read -r line; do
        [[ "$line" =~ $re ]] || { echo "no --reason: $line"; return 1; }
    done <<< "$output"
    # the verb really requires it (if this stops matching, re-check the guard above)
    grep -q 'reconcile --apply needs --reason' "$REPO_ROOT/infra/host/bin/gremion-tenant"
}

@test "the tenant-secret ownership check reads the app env's TENANT_SECRETS_DIR and skips .gitkeep" {
    grep -qF "s/^TENANT_SECRETS_DIR=//p' \"\$PENV/app-blue.env\"" "$PROOF"
    grep -q 'find "$tsd" -type f ! -name .gitkeep' "$PROOF"
    # pooled-stack-proof is what renders that variable into app-<colour>.env
    grep -q '^TENANT_SECRETS_DIR=\${SROOT_H}/secrets/tenants' "$REPO_ROOT/test/host/integration/pooled-stack-proof.sh"
    # Last on purpose: bats discards a `!`-negated status anywhere but the final
    # statement (common.bats enforces this), so mid-body it asserted nothing.
    ! grep -q 'PROOF_TENANT_SECRETS_DIR:-$ROOT/secrets/tenants' "$PROOF"
}

@test "a fresh tenant's warm-up is waited for: create-check and the suspend baseline use edge_served_wait (#50)" {
    grep -q '^edge_served_wait() {' "$PROOF"
    grep -q 'if edge_served_wait "$(host_of "$X")"; then ok "customer-create:' "$PROOF"
    # the suspend phase proves Y is served BEFORE it suspends X, so "Y was affected" means affected by the suspend
    local body; body="$(sed -n '/^phase_customer_suspend() {/,/^}/p' "$PROOF")"
    local base sus
    base="$(grep -n 'edge_served_wait "$(host_of "$Y")"' <<< "$body" | head -1 | cut -d: -f1)"
    sus="$(grep -n 'tenant suspend "$X"' <<< "$body" | head -1 | cut -d: -f1)"
    [ -n "$base" ] && [ -n "$sus" ] && [ "$base" -lt "$sus" ]
}

@test "the proof's own node fixtures pass (panel-session sign-in incl. gremion-ui's disabled Auth.js CSRF, #50)" {
    command -v node >/dev/null || skip "node not on PATH"
    mkdir -p "$REPO_ROOT/.scratch"
    run node --test "$REPO_ROOT/test/host/fixtures/customer-provision/panel-session-signin.test.mjs" "$REPO_ROOT/test/host/fixtures/customer-provision/panel-session.test.mjs"
    [ "$status" -eq 0 ] || { printf '%s\n' "$output" | tail -30; return 1; }
    [[ "$output" =~ pass\ ([0-9]+) ]] && [ "${BASH_REMATCH[1]}" -ge 18 ]
}

# ── #50 item 6 and the mid-run HEAD move: unit tests on the sourced proof ─────
# The proof is sourced with a fake docker/curl/git on PATH and its kcadm (skc)
# and psql (q) helpers replaced; nothing reaches an engine.
SHA_A=aaaaaaaa11111111111111111111111111111111
SHA_B=bbbbbbbb22222222222222222222222222222222
OP_ID=0b7c2e1a-3f4d-4a5b-8c6d-7e8f9a0b1c2d

cp_unit_setup() { # <head sha the fake git reports>
    local bin="${BATS_TEST_TMPDIR}/bin"
    mkdir -p "$bin" "${BATS_TEST_TMPDIR}/env" "${BATS_TEST_TMPDIR}/out"
    printf '#!/usr/bin/env bash\nexit 0\n' > "$bin/docker"; cp "$bin/docker" "$bin/curl"
    export FAKE_GIT_HEAD="${BATS_TEST_TMPDIR}/fake-head"
    printf '#!/usr/bin/env bash\nh="$(cat "$FAKE_GIT_HEAD")"; for a in "$@"; do [[ "$a" == --short=8 ]] && h="${h:0:8}"; done; echo "$h"\n' > "$bin/git"
    chmod +x "$bin/docker" "$bin/curl" "$bin/git"
    printf '%s\n' "$1" > "$FAKE_GIT_HEAD"
    export PATH="${bin}:${PATH}"
    export POOLED_STACK="t040-${SHA_A:0:8}" POOLED_ENV_DIR="${BATS_TEST_TMPDIR}/env" PROOF_OUT="${BATS_TEST_TMPDIR}/out"
    printf 'GREMION_ROOT=%s\nPLATFORM_DOMAIN=proof.example.org\nPROOF_HEAD_SHA=%s\n' "${BATS_TEST_TMPDIR}/root" "$SHA_A" > "${POOLED_ENV_DIR}/state.env"
    unset PROOF_STACK PROOF_OPERATOR_ID
}

# kcadm stand-in: logs every call; `get users -r platform -q email=...` lists
# the users in $SKC_USERS (a file of ids), `create users` adds $OP_ID to it,
# `get users/<id>` succeeds only for a listed id.
fake_skc='skc() {
    printf "%s\n" "$*" >> "$SKC_LOG"
    case "$1 $2" in
        "get realms/platform") echo "{\"realm\":\"platform\"}" ;;
        "get users")
            jq -Rn "[inputs | select(length > 0) | {id: .}]" < "$SKC_USERS" ;;
        "create users") echo "$OP_ID" >> "$SKC_USERS" ;;
        "add-roles -r") : ;;
        "get users/"*) [[ "${SKC_OUTAGE:-}" != 1 ]] || { echo "Failed to send request - Connect to 127.0.0.1:8080 failed: Connection refused" >&2; return 1; }; grep -qx "${2#users/}" "$SKC_USERS" || { echo "Resource not found for url" >&2; return 1; }; echo "{\"id\":\"${2#users/}\",\"enabled\":true}" ;;
        *) echo "fake skc: unhandled: $*" >&2; return 1 ;;
    esac
}
q() { case "$2" in *pg_database*) echo 1 ;; *module_version*) echo 3 ;; *) echo "fake q: $2" >&2; return 1 ;; esac; }'

run_cp() { # <bash code run after sourcing the proof and the fakes>
    export SKC_LOG="${BATS_TEST_TMPDIR}/skc.log" SKC_USERS="${BATS_TEST_TMPDIR}/skc-users" OP_ID
    touch "$SKC_USERS"
    run bash -c 'set -euo pipefail; . "$1"; eval "$2"; eval "$3"' _ "$PROOF" "$fake_skc" "$1"
}

@test "the customer STACK follows the pooled stack's recorded sha, not a moved HEAD (no renamed ledger)" {
    cp_unit_setup "$SHA_B"
    run_cp 'echo "STACK=$STACK"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"STACK=t043-${SHA_A:0:8}"* ]]
}

@test "need_pooled refuses after a HEAD move since the pooled prepare, naming both shas (ISOLATION_STALE_TIP otherwise)" {
    cp_unit_setup "$SHA_B"
    run_cp 'need_pooled no-operator; echo reached'
    [ "$status" -eq 2 ]
    [[ "$output" == *"FATAL: HEAD moved"*"${SHA_A:0:12}"*"${SHA_B:0:12}"* ]]
    [[ "$output" != *reached* ]]
}

@test "need_pooled at the pinned HEAD passes (positive control for the HEAD guard)" {
    cp_unit_setup "$SHA_A"
    run_cp 'need_pooled no-operator; echo reached'
    [ "$status" -eq 0 ]
    [[ "$output" == *reached* ]]
}

@test "need_pooled takes the operator customer-init recorded when PROOF_OPERATOR_ID is unset" {
    cp_unit_setup "$SHA_A"
    mkdir -p "${PROOF_OUT}/secrets"; echo "$OP_ID" > "${PROOF_OUT}/secrets/operator-id"
    run_cp 'need_pooled; echo "op=$PROOF_OPERATOR_ID"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"op=${OP_ID}"* ]]
}

@test "need_pooled with no operator at all is a FATAL that names customer-init" {
    cp_unit_setup "$SHA_A"
    run_cp 'need_pooled; echo reached'
    [ "$status" -eq 2 ]
    [[ "$output" == *"FATAL: "*"customer-init"* ]]
    [[ "$output" != *reached* ]]
}

@test "customer-init creates the proof operator in the CURRENT ops realm and records its id (#50 item 6)" {
    cp_unit_setup "$SHA_A"
    run_cp 'phase_customer_init'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "$(cat "${PROOF_OUT}/secrets/operator-id")" = "$OP_ID" ]
    grep -q '^create users -r platform ' "$SKC_LOG"
    grep -q "^add-roles -r platform --uid ${OP_ID} --rolename operator" "$SKC_LOG"
    [[ "$output" == *"ok   customer-init: "*"${OP_ID}"* ]]
}

@test "customer-init reuses an operator the realm already has (a rerun creates none)" {
    cp_unit_setup "$SHA_A"
    echo "$OP_ID" > "${BATS_TEST_TMPDIR}/skc-users"
    run_cp 'phase_customer_init'
    [ "$status" -eq 0 ]
    [ "$(cat "${PROOF_OUT}/secrets/operator-id")" = "$OP_ID" ]
    ! grep -q '^create users' "$SKC_LOG"
}

@test "customer-init refuses a PROOF_OPERATOR_ID that is not in the current ops realm (a stale id)" {
    cp_unit_setup "$SHA_A"
    export PROOF_OPERATOR_ID=11111111-2222-4333-8444-555555555555
    run_cp 'phase_customer_init; echo "RED=$RED"'
    [[ "$output" == *"PROOF_OPERATOR_ID 11111111-2222-4333-8444-555555555555 does not exist in the current ops realm"* ]]
    [ "$status" -eq 0 ]
    [[ "$output" == *"RED=1"* ]]
    [ ! -e "${PROOF_OUT}/secrets/operator-id" ]
}

@test "customer-init: a kcadm outage while checking PROOF_OPERATOR_ID is reported as such, never as a stale id" {
    cp_unit_setup "$SHA_A"
    export PROOF_OPERATOR_ID="$OP_ID" SKC_OUTAGE=1
    run_cp 'phase_customer_init; echo "RED=$RED"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"kcadm could not look PROOF_OPERATOR_ID ${OP_ID} up: Failed to send request"* ]]
    [[ "$output" == *"RED=1"* ]]
    [[ "$output" != *"does not exist in the current ops realm"* ]]
}

@test "customer-init on a host (PROOF_GREMION_ROOT) creates no user in the operators' realm: it needs PROOF_OPERATOR_ID" {
    cp_unit_setup "$SHA_A"
    export PROOF_GREMION_ROOT="${BATS_TEST_TMPDIR}/host-root"
    run_cp 'phase_customer_init; echo "RED=$RED"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"on a host set PROOF_OPERATOR_ID"* ]]
    [[ "$output" == *"RED=1"* ]]
    ! grep -q '^create users' "$SKC_LOG"
}

@test "customer-before needs no operator yet (it runs before customer-init creates one)" {
    local body; body="$(sed -n '/^phase_customer_before() {/,/^}/p' "$PROOF")"
    grep -q 'need_pooled no-operator' <<< "$body"
}

# ── TASK-084-a: the ninth ledger kind and the governance database ────────────
# The unit writes nine step kinds per customer (governance_database_created), so
# the proof expects 9/9 done rows, has a phase for A3-A7 and fingerprints the
# governance database. Static guards: a live run needs a pooled stack.

@test "the create-check expects nine done ledger rows, one per kind, and no stale 8/8 (TASK-084-a)" {
    local body; body="$(sed -n '/^phase_customer_create_check() {/,/^}/p' "$PROOF")"
    grep -qF '== "9/9"' <<< "$body"
    grep -q 'nine done ledger rows' <<< "$body"
    # Last on purpose (see above): no done-row count of eight is left anywhere in the proof.
    ! grep -qE '"8/8"|eight done ledger rows' "$PROOF"
}

@test "customer-create-check reads the new user management from the running system: roster.source, the kernel-api ledger, roles, the two admin grants, no live dump, no open point" {
    local state check
    state="$(sed -n '/^roster_state() {/,/^}/p' "$PROOF")"
    grep -qF "rollout_flag WHERE key = 'roster.source'" <<< "$state"
    grep -qF 'idt.schema_migration' <<< "$state"
    grep -qF 'idt.role' <<< "$state"
    grep -qF 'idt.authz_grant' <<< "$state"
    check="$(sed -n '/^check_new_user_management() {/,/^}/p' "$PROOF")"
    grep -qF 'roster_state "$id"' <<< "$check"
    grep -qF 'live_dumps' <<< "$check"
    grep -qF 'request_outcome' <<< "$check"
    grep -qF "step IN ('kernel-migrate', 'catalogue-sync', 'roster')" "$PROOF"
    check="$(sed -n '/^phase_customer_create_check() {/,/^}/p' "$PROOF")"
    grep -qF 'check_new_user_management "$X"' <<< "$check"
    grep -qF 'check_new_user_management "$Y"' <<< "$check"
}

@test "customer-rerun proves the roster is not touched again; customer-roster-repeat drives the host command" {
    local rerun
    rerun="$(sed -n '/^phase_customer_rerun() {/,/^}/p' "$PROOF")"
    grep -qF 'roster_state "$id"' <<< "$rerun"
    grep -qF 'roster_events "$rid"' <<< "$rerun"
    grep -qF 'already active' <<< "$rerun"
    grep -q '^        customer-roster-repeat) phase_customer_roster_repeat ;;' "$PROOF"
    grep -q '^#   customer-roster-repeat' "$PROOF"
    rerun="$(sed -n '/^phase_customer_roster_repeat() {/,/^}/p' "$PROOF")"
    grep -qF 'tenant adopt-kernel-roster "$X" --reason "' <<< "$rerun"
    grep -qF 'already_kernel' <<< "$rerun"
    grep -qF 'live_dumps' <<< "$rerun"
}

@test "customer-governance-db is a phase: run_phase dispatches it, the header documents it, and it is defined (A3-A7)" {
    grep -qE '^        customer-governance-db\) phase_customer_governance_db ;;$' "$PROOF"
    grep -qE '^#   customer-governance-db ' "$PROOF"
    grep -q '^phase_customer_governance_db() {' "$PROOF"
}

@test "customer-governance-db asserts A3 to A7 from the running system (database list, binding, ledger sha256, FORCE RLS, datacl, cross-credential refusals, RLS matrix, rerun, credential placement)" {
    local body; body="$(sed -n '/^phase_customer_governance_db() {/,/^}/p;/^gov_a[3-7]() {/,/^}/p' "$PROOF")"
    [ -n "$body" ]
    # A3: the two databases on governance-postgres, one binding row each, the lock's sha256, FORCE RLS, datacl
    grep -qF "LIKE 't\\\\_%\\\\_\\\\_governance'" <<< "$body"
    grep -q 'gov.database_binding' <<< "$body"
    grep -q 'gov.schema_migration' <<< "$body"
    grep -q 'applied.lock.json' <<< "$body"
    grep -q 'relforcerowsecurity' <<< "$body"
    grep -q 'aclexplode' <<< "$body"
    # A4: both cross-credential refusals, the kernel credential, no CONNECT for the group roles
    grep -q 'permission denied for database' <<< "$body"
    grep -q 'tenant_.*_db' <<< "$body"
    grep -q 'gov_app' <<< "$body"
    # A5: the RLS matrix as the customer's app role
    grep -q 'gremion.customer_id' <<< "$body"
    # A6: a second create request changes nothing
    grep -q 'panel_create' <<< "$body"
    # A7: credential placement
    grep -q 'etc/secrets/governance' <<< "$body"
    grep -q 'docker inspect' <<< "$body"
}

@test "customer-governance-db never prints a credential: the password rides a name-only -e, never an argv" {
    local body; body="$(sed -n '/^phase_customer_governance_db() {/,/^}/p;/^gov_login() {/,/^}/p;/^gov_cred() {/,/^}/p;/^gov_a[3-7]() {/,/^}/p' "$PROOF")"
    [ -n "$body" ]
    grep -q 'docker exec -e PGPASSWORD' "$PROOF"
    # Last on purpose: no inline PGPASSWORD= assignment in the phase or its helpers.
    ! grep -qE -- '-e PGPASSWORD=|PGPASSWORD=[^"]*$' <<< "$body"
}

@test "the stored-data fingerprint covers the governance database of the customer (TASK-084-a, PRD-OPS-004)" {
    local body; body="$(sed -n '/^data_fingerprint() {/,/^}/p' "$PROOF")"
    grep -q 'governance-postgres' <<< "$body"
    grep -q '__governance' <<< "$body"
}

# The A3 checks run against fake q / qg readers: a database that reads as the brief
# says is GREEN, and each deviation (foreign binding, wrong lock sha256, an unforced
# table, a PUBLIC CONNECT) goes RED on its own.
gov_world='
GOV_ID=01927f00-0000-7000-8000-000000000001; GOV_HEX=01927f00000070008000000000000001
GOV_SHA="$(jq -r ".chains.governance.files[\"0001_gov_setup.sql\"]" "$ROOT/scripts/migrations/applied.lock.json")"
: "${G_BINDING:=1:${GOV_ID}:proof_x:gov}" "${G_SHA:=$GOV_SHA}" "${G_FORCE:=19/0}" "${G_ACL:=g_${GOV_HEX}_app,g_${GOV_HEX}_owner,g_${GOV_HEX}_purger}"
q() { case "$2" in *governance_database_created*) echo 1 ;; *) echo "fake q: $2" >&2; return 1 ;; esac; }
qg() { case "$2" in
    *"count(*) FROM pg_database WHERE datname"*) echo 1 ;;
    *"FROM gov.database_binding"*) echo "$G_BINDING" ;;
    *"FROM gov.schema_migration"*) echo "0001_gov_setup.sql ${G_SHA}" ;;
    *relforcerowsecurity*) echo "$G_FORCE" ;;
    *aclexplode*) echo "$G_ACL" ;;
    *) echo "fake qg: $2" >&2; return 1 ;; esac; }'

@test "A3 on a database that reads as the brief says is GREEN (positive control for the drill below)" {
    cp_unit_setup "$SHA_A"
    run_cp "$gov_world"'; gov_a3 proof-x "$GOV_ID"; echo "RED=$RED"'
    [ "$status" -eq 0 ]
    [[ "$output" == *"RED=0"* ]]
    [[ "$output" == *"datacl grants CONNECT to its own owner, app and purger roles only"* ]]
    [[ "$output" == *"sha256 of applied.lock.json"* ]]
}

@test "A3 goes RED on each deviation alone: another customer's binding, a stale sha256, an unforced table, a PUBLIC CONNECT" {
    cp_unit_setup "$SHA_A"
    local d want
    while IFS='|' read -r d want; do
        run_cp "$d"'; '"$gov_world"'; gov_a3 proof-x "$GOV_ID"; echo "RED=$RED"'
        [ "$status" -eq 0 ]
        [[ "$output" == *"RED=1"* ]] || { echo "not RED for ${d}: ${output}" >&2; return 1; }
        [[ "$output" == *"$want"* ]] || { echo "no '${want}' for ${d}: ${output}" >&2; return 1; }
    done <<'EOF'
G_BINDING=1:01927f00-0000-7000-8000-0000000000ff:proof_x:gov|gov.database_binding reads '1:01927f00-0000-7000-8000-0000000000ff
G_SHA=0000000000000000000000000000000000000000000000000000000000000000|differs from applied.lock.json
G_FORCE=19/1|without FORCE row level security: 19/1
G_ACL=PUBLIC,g_01927f00000070008000000000000001_app|CONNECT grantees on t_01927f00000070008000000000000001__governance are 'PUBLIC,g_
EOF
}

@test "gov_cred reads one field of a postgres URL credential file and refuses anything else" {
    cp_unit_setup "$SHA_A"
    local f="${BATS_TEST_TMPDIR}/cred"
    printf 'postgresql://g_abc_app:S3cretValue@governance-postgres:5432/t_abc__governance?sslmode=disable\n' > "$f"
    run_cp "gov_cred '$f' user; echo; gov_cred '$f' database; echo; gov_cred '$f' password; echo"
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = g_abc_app ]
    [ "${lines[1]}" = t_abc__governance ]
    [ "${lines[2]}" = S3cretValue ]
    printf 'not a url\n' > "$f"
    run_cp "gov_cred '$f' user && echo parsed || echo refused; gov_cred '${BATS_TEST_TMPDIR}/absent' user && echo parsed || echo refused"
    [ "${lines[0]}" = refused ]
    [ "${lines[1]}" = refused ]
}

@test "the shim's phase A line names the governance step (the fixture mirrors the nine kinds)" {
    grep -qF 'ran [realm_created, database_created, governance_database_created]' "$REPO_ROOT/test/host/fixtures/executor/docker-shim"
}

# ── a customer created WITH committees: the tree, its request, the judge ──────
TREE_FILE=test/host/fixtures/customer-provision/structure-tree.json

@test "the proof's tree is one the product accepts, and a second top unit is refused by position" {
    command -v node >/dev/null || skip "node not on PATH"
    run node --input-type=module -e '
        import { readFileSync } from "node:fs"
        import { pathToFileURL } from "node:url"
        const [rules, tree] = process.argv.slice(1)
        const { checkStructure, DEFAULT_STRUCTURE_KINDS } = await import(pathToFileURL(rules).href)
        const t = JSON.parse(readFileSync(tree, "utf8"))
        const check = (v) => checkStructure(v, { kinds: DEFAULT_STRUCTURE_KINDS, messaging: true, files: true })
        const good = check(t)
        const depth = (i) => (t.units[i].parent === null ? 1 : 1 + depth(t.units[i].parent))
        console.log(JSON.stringify({
            ok: good.ok, units: t.units.length, levels: Math.max(...t.units.map((_, i) => depth(i))),
            membersOnly: t.units.filter((u) => u.visibility === "committee_only").length,
            roomAndFolder: t.units.filter((u) => u.room && u.folder).length,
            advisoryLabelled: t.units.filter((u) => u.authority === "advisory" && u.kindLabel).length,
            offices: t.offices.map((o) => o.by).sort(),
            broken: check({ ...t, units: t.units.map((u, i) => (i === t.units.length - 1 ? { ...u, parent: null } : u)) }),
        }))
    ' "$REPO_ROOT/packages/provisioning/src/structure-rules.ts" "$REPO_ROOT/$TREE_FILE"
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "$output" = '{"ok":true,"units":9,"levels":3,"membersOnly":1,"roomAndFolder":1,"advisoryLabelled":1,"offices":["appointment","appointment","election","election"],"broken":{"ok":false,"problems":[{"code":"parent","unit":8}]}}' ] \
        || { echo "$output" >&2; return 1; }
}

# panel_create against a fake `tenant` that keeps the args file it was handed
fake_queue='tenant() { cp "$4" "$PROOF_OUT/args.json"; echo 0b7c2e1a-3f4d-4a5b-8c6d-7e8f9a0b1c2d; }'

@test "a customer without a tree is queued with the same fields as before; with one, bodyName is its top unit" {
    cp_unit_setup "$SHA_A"
    export PROOF_OPERATOR_ID="$OP_ID"
    run_cp "$fake_queue"'; panel_create proof-x - >/dev/null; jq -c "keys" "$PROOF_OUT/args.json"'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "${output//$'\r'/}" = '["brand","councilAdmin","dpia","enable","host","itAdmin","slug"]' ]
    run_cp "$fake_queue"'; panel_create proof-z messaging,files "" "$ROOT/test/host/fixtures/customer-provision/structure-tree.json" >/dev/null
        jq -c "[keys, .enable, .bodyName, (.structure.units | length), (.structure.offices | length), .structure.start]" "$PROOF_OUT/args.json"'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "${output//$'\r'/}" = '[["bodyName","brand","councilAdmin","dpia","enable","host","itAdmin","slug","structure"],["messaging","files"],"Studierendenrat",9,4,"stura"]' ]
}

@test "structure_wanted says for the tree what the databases must hold: each committee, its kernel unit, its room and folder, each office" {
    cp_unit_setup "$SHA_A"
    run_cp 'structure_wanted "$ROOT/test/host/fixtures/customer-provision/structure-tree.json"'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    local out="${output//$'\r'/}" line
    for line in 'unit|Studierendenrat|-|council|all_members|deciding|-|Referate|f|f' \
                'unit|Referat Finanzen|Studierendenrat|committee|all_members|deciding|-|-|t|t' \
                'unit|Wahlausschuss|Studierendenrat|committee|committee_only|deciding|-|-|f|f' \
                'unit|Beirat Lehre|Studierendenrat|committee|all_members|advisory|Beirat|-|f|f' \
                'unit|AG Haushalt|Referat Finanzen|committee|all_members|deciding|-|-|f|f' \
                'kernel|AG Klausurtagung|Vorstand|committee' 'resource|Referat Finanzen|matrix' 'resource|Referat Finanzen|nextcloud' \
                'office|Vorstand|Vorsitz|election' 'office|Wahlausschuss|Wahlleitung|appointment'; do
        grep -qxF "$line" <<< "$out" || { echo "missing: $line"; echo "$out"; return 1; }
    done
    # 9 units twice (anchor and kernel), one room, one folder, 4 offices: nothing beyond that
    [ "$(grep -c . <<< "$out")" -eq 24 ]
}

# The judge against a tree that is right, and against each way it can be wrong. The first wrong one is what a
# creation that never runs apply-structure leaves: the top unit from phase A, and no offices.
@test "structure_judge is green for the asked tree alone: top unit only, a doubled unit or office, a changed setting and nothing at all are red" {
    cp_unit_setup "$SHA_A"
    run_cp 'want="$(structure_wanted "$ROOT/test/host/fixtures/customer-provision/structure-tree.json")"
        case_of() { RED=0; structure_judge "$1" "$2" "$3"; echo "$1 RED=$RED"; }
        case_of exact "$want" "$want"
        case_of top-only "$want" "$(grep -E "^(unit|kernel)\|Studierendenrat\|" <<< "$want")"
        case_of doubled-unit "$want" "$(printf "%s\n" "$want" "unit|Vorstand|Studierendenrat|committee|all_members|deciding|-|-|f|f" | LC_ALL=C sort)"
        case_of doubled-office "$want" "$(printf "%s\n" "$want" "office|Vorstand|Vorsitz|election" | LC_ALL=C sort)"
        case_of visible-to-all "$want" "${want/committee_only/all_members}"
        case_of nothing "" ""'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    local c
    [[ "$output" == *"exact RED=0"* ]] || { echo "$output" >&2; return 1; }
    for c in top-only doubled-unit doubled-office visible-to-all nothing; do
        [[ "$output" == *"${c} RED=1"* ]] || { echo "not RED for ${c}: ${output}" >&2; return 1; }
    done
    [[ "$output" == *"< office|Vorstand|Vorsitz|election"* ]] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"> unit|Vorstand|Studierendenrat|"* ]]
}

# structure_held is SQL: what it reads is pinned here, that it runs is the proof's own job on a live stack
@test "structure_held reads the anchor rows, the kernel units, the queued rooms and folders and the offices, and fails on a failed read" {
    cp_unit_setup "$SHA_A"
    run_cp 'q() { printf "%s %s\n" "$1" "$2" >> "$PROOF_OUT/sql"; echo "row-of-$(wc -l < "$PROOF_OUT/sql" | tr -d " ")"; }
        structure_held t_abc__kernel; cat "$PROOF_OUT/sql"'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"t_abc__kernel SELECT concat_ws('|', 'unit'"*"FROM org_units u LEFT JOIN org_units p"* ]]
    [[ "$output" == *"'kernel'"*"FROM idt.org_unit u LEFT JOIN idt.org_unit p"* ]]
    [[ "$output" == *"'resource'"*"FROM provisioning_resources r JOIN org_units u"* ]]
    [[ "$output" == *"'office'"*"FROM idt.seat s JOIN idt.org_unit u"*"seat_kind = 'office'"* ]]
    run_cp 'q() { case "$2" in *idt.seat*) return 1 ;; *) echo row ;; esac; }; structure_held t_abc__kernel >/dev/null && echo read || echo refused'
    [ "$output" = refused ]
}

@test "the stop wrapper fails the one render-router of its customer, once, and passes every other docker call through" {
    cp_unit_setup "$SHA_A"
    printf '#!/usr/bin/env bash\necho "real $*"\nexit 7\n' > "${BATS_TEST_TMPDIR}/bin/docker"
    # called the way tc calls it: by a child process that finds `docker` on the PATH set for one function call
    run_cp 'structure_stop_wrapper "$PROOF_OUT/stop" proof-z
        create() { bash -c "docker $1"; }
        call() { rc=0; PATH="$PROOF_OUT/stop:$PATH" create "$1" || rc=$?; echo "rc=$rc stopped=$([[ -e "$PROOF_OUT/stop/stopped" ]] && echo yes || echo no)"; }
        call "compose run --rm tenant-create apply-structure proof-z"
        call "compose run --rm tenant-create render-router proof-x"
        call "compose run --rm tenant-create render-router proof-z"
        call "compose run --rm tenant-create render-router proof-z"'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    local out="${output//$'\r'/}"
    [[ "$out" == *"real compose run --rm tenant-create apply-structure proof-z"$'\n'"rc=7 stopped=no"* ]] || { echo "$out"; return 1; }
    [[ "$out" == *"real compose run --rm tenant-create render-router proof-x"$'\n'"rc=7 stopped=no"* ]] || { echo "$out"; return 1; }
    [[ "$out" == *"stopping the creation of proof-z here, once"*"rc=1 stopped=yes"* ]] || { echo "$out"; return 1; }
    [[ "$out" == *"rc=1 stopped=yes"$'\n'"real compose run --rm tenant-create render-router proof-z"$'\n'"rc=7 stopped=yes" ]] || { echo "$out"; return 1; }
}

@test "the five customer-structure phases are dispatched, documented in the header and defined" {
    local p
    for p in refuse stop repeat check rerun; do
        grep -qE "^        customer-structure-${p}\) phase_customer_structure_${p} ;;$" "$PROOF" || { echo "not dispatched: $p"; return 1; }
        grep -qE "^#   customer-structure-${p} " "$PROOF" || { echo "not in the header: $p"; return 1; }
        grep -q "^phase_customer_structure_${p}() {" "$PROOF" || { echo "not defined: $p"; return 1; }
    done
}

# The check phase against a fake running system. STRUCT_HELD=tree: the customer holds what the request asks for.
# STRUCT_HELD=no-apply: what a creation leaves when the host never runs apply-structure (phase A's top unit, no offices).
structure_world='
STRUCT_TREE="$ROOT/test/host/fixtures/customer-provision/structure-tree.json"
: "${STRUCT_HELD:=tree}" "${STRUCT_OTHERS:=1/0}" "${STRUCT_EVENTS:=0}"
held_lines() { structure_wanted "$STRUCT_TREE" | { if [[ "$STRUCT_HELD" == no-apply ]]; then grep -E "^(unit|kernel)\|Studierendenrat\|"; else cat; fi; } | grep "^$1|" || true; }
q() { case "$2" in
    *"SELECT id FROM tenant"*) echo 01927f00-0000-7000-8000-000000000001 ;;
    *"SELECT status FROM tenant"*) echo active ;;
    *"concat_ws($(printf "\047|\047"), $(printf "\047unit\047")"*) held_lines unit ;;
    *"$(printf "\047kernel\047"), u.name"*) held_lines kernel ;;
    *"$(printf "\047resource\047"), u.name"*) held_lines resource ;;
    *"$(printf "\047office\047"), u.name"*) held_lines office ;;
    *"FROM org_units"*) echo "$STRUCT_OTHERS" ;;
    *provisioning_request_event*) echo "$STRUCT_EVENTS" ;;
    *) echo "fake q: $2" >&2; return 1 ;; esac; }
need_pooled() { :; }; check_new_user_management() { ok "new user management of $1"; }
host_of() { echo "rat.$1.proof.example.org"; }; edge_served_wait() { EDGE_SHAPE="302 /auth/login"; }'

@test "customer-structure-check on a customer that holds the asked tree is GREEN (positive control for the drill below)" {
    cp_unit_setup "$SHA_A"
    run_cp "$structure_world"'; phase_customer_structure_check; echo "RED=$RED CHECKS=$CHECKS"'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"exactly the ones asked for (9 committees, 4 offices)"* ]] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"RED=0 CHECKS=7"* ]] || { echo "$output" >&2; return 1; }
}

@test "customer-structure-check goes RED without apply-structure, and for a customer without a tree that got more than its first body" {
    cp_unit_setup "$SHA_A"
    local d want
    while IFS='|' read -r d want; do
        run_cp "$d"'; '"$structure_world"'; phase_customer_structure_check; echo "RED=$RED"'
        [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
        [[ "$output" == *"RED=1"* && "$output" == *"$want"* ]] || { echo "not RED with '${want}' for ${d}: ${output}" >&2; return 1; }
    done <<'EOF'
STRUCT_HELD=no-apply|the committees and offices differ
STRUCT_OTHERS=2/0|holds 2/0
STRUCT_EVENTS=1|a structure step
EOF
}

# The other four phases against the same fake world, run in their order. The real panel_create and the real
# stop wrapper are used; the executor is faked, but its stopped run calls `docker` the way tc does.
# STRUCT_BAD: one thing the running system does wrong.
story_world='
: "${STRUCT_BAD:=none}"
now_phase() { cat "$PROOF_OUT/phase" 2>/dev/null || true; }
seed_gate_fixtures() { mkdir -p "$OUT/ledger"; echo "{}" > "$2"; }
tenant() { n=1; while [[ -e "$PROOF_OUT/args-$n.json" ]]; do n=$(( n + 1 )); done; cp "$4" "$PROOF_OUT/args-$n.json"; echo 0b7c2e1a-3f4d-4a5b-8c6d-7e8f9a0b1c2d; }
skc() { echo "[{\"realm\":\"master\"}]"; }
executor_once() {
    local p="${2##*structure-}"; p="${p%.log}"; echo "$p" > "$PROOF_OUT/phase"; : > "$2"
    case "$p" in
        refuse) printf refused ;;
        stop) if bash -c "docker compose run --rm tenant-create render-router proof-z" >> "$2" 2>&1; then printf succeeded; else printf failed; fi ;;
        *) printf succeeded ;;
    esac
}
request_outcome() { case "$(now_phase)" in
    refuse) if [[ "$STRUCT_BAD" == named ]]; then echo "create proof-t: structure refused: Referat Kultur unit 8 parent"; else echo "create proof-t: structure refused (positions count from 0): unit 8 parent"; fi ;;
    stop) echo "create proof-z: failed in router (exit 1); a new request resumes from the ledger" ;;
    repeat) if [[ "$STRUCT_BAD" == open ]]; then echo "create proof-z: succeeded, open: the units and offices of this request were not written"; else echo "create proof-z: succeeded (last step trd-440)"; fi ;;
    rerun) echo "create proof-z: succeeded, note: the customer has been live, so the units and offices of this request were not checked or written" ;;
    esac; }
structure_answer() { case "$(now_phase)" in
    stop) echo "{\"status\":\"applied\",\"units\":{\"created\":8,\"adopted\":1,\"present\":0},\"seats\":{\"created\":4,\"present\":0}}" ;;
    repeat) echo "{\"status\":\"applied\",\"units\":{\"created\":$([[ "$STRUCT_BAD" == doubles ]] && echo 1 || echo 0),\"adopted\":0,\"present\":9},\"seats\":{\"created\":0,\"present\":4}}" ;;
    rerun) echo "{\"status\":\"skipped\"}" ;;
    esac; }
eval "tree_q() $(declare -f q | tail -n +2)"
q() { case "$2" in
    *"SELECT status FROM tenant"*) case "$(now_phase)" in stop) echo provisioning ;; *) echo active ;; esac ;;
    *"string_agg(slug"*) echo "proof-x:active" ;;
    *"count(DISTINCT args)"*) echo 2/1 ;;
    *provisioning_step*) echo 27 ;;
    *pg_database*) echo t_abc__kernel ;;
    *"org_unit_id, parent_org_unit_id"*|*"seat_id, org_unit_id"*|*"org_unit_kind ORDER BY"*|*"provisioning_resources ORDER BY"*|*rollout_flag*|*idt.schema_migration*|*idt.role*|*idt.authz_grant*)
        if [[ "$STRUCT_BAD" == touched && -e "$PROOF_OUT/args-1.json" ]]; then echo row-changed; else echo row; fi ;;
    *) tree_q "$@" ;; esac; }'

story() { # <phases>; repeat and rerun find the id of an earlier stopped request, as after customer-structure-stop
    export PROOF_OPERATOR_ID="$OP_ID"
    rm -f "${PROOF_OUT:?}/phase" "${PROOF_OUT:?}"/args-*.json
    mkdir -p "$PROOF_OUT/ledger"
    echo 0b7c2e1a-3f4d-4a5b-8c6d-7e8f9a0b1c2d > "$PROOF_OUT/ledger/request-proof-z-stopped.id"
    run_cp "$structure_world"'; '"$story_world"'
        for p in '"$1"'; do "phase_customer_structure_$p"; done; echo "RED=$RED CHECKS=$CHECKS"'
}

@test "refuse, stop, repeat and rerun run through on a system that behaves (positive control for the drill below)" {
    cp_unit_setup "$SHA_A"
    story "refuse stop repeat rerun"
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"RED=0 CHECKS=13"* ]] || { echo "$output" >&2; return 1; }
    # queued in order: 1 the broken tree, 2 the stopped request, 3 its repeat, 4 the resend; 2 to 4 are the same
    cmp "$PROOF_OUT/args-2.json" "$PROOF_OUT/args-3.json"
    cmp "$PROOF_OUT/args-2.json" "$PROOF_OUT/args-4.json"
    [ "$(jq -r '.structure.units | length' "$PROOF_OUT/args-2.json" | tr -d '\r')" = 9 ]
    [ "$(jq -r '[.slug, .structure.units[8].parent] | join(":")' "$PROOF_OUT/args-1.json" | tr -d '\r')" = "proof-t:" ]
}

@test "the structure phases go RED on a quoted name, a second creation of a unit, an open point and a live customer that changed" {
    cp_unit_setup "$SHA_A"
    local d phase want
    while IFS='|' read -r d phase want; do
        export STRUCT_BAD="$d"
        story "$phase"
        [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
        [[ "$output" == *"RED=1"* && "$output" == *"$want"* ]] || { echo "not RED with '${want}' for ${d}: ${output}" >&2; return 1; }
    done <<'EOF'
named|refuse|the refusal quotes 'Referat Kultur'
doubles|repeat|want applied with nothing created
open|repeat|want a plain success
touched|rerun|the live customer changed
EOF
}

# ── customer-kernel-token: a signed-in request through the kernel API ─────
@test "the helpers of customer-kernel-token pass their own tests (code flow, the app's invite, the call from inside the container)" {
    command -v node >/dev/null || skip "node not on PATH"
    run node --test "$REPO_ROOT/test/host/fixtures/customer-provision/kernel-token.test.mjs"
    [ "$status" -eq 0 ] || { printf '%s\n' "$output" | tail -30; return 1; }
    [[ "$output" =~ pass\ ([0-9]+) ]] && [ "${BASH_REMATCH[1]}" -ge 11 ]
}

# judged <one judge call> -- prints the judge's line and RED=0|1
judged() { cp_unit_setup "$SHA_A"; run_cp "$1"'; echo "RED=$RED CHECKS=$CHECKS"'; [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }; }
green() { judged "$1" && [[ "$output" == *"RED=0 CHECKS=1"* ]] || { echo "not green: $1 -> $output" >&2; return 1; }; }
red()   { judged "$1" && [[ "$output" == *"RED=1 CHECKS=1"* ]] || { echo "not red: $1 -> $output" >&2; return 1; }; }

@test "kt_judge_answer is green for the wanted status and problem type alone: a 503, another 401 and no answer are red" {
    green "kt_judge_answer read '{\"status\":200,\"type\":null,\"id\":null}' 200"
    green "kt_judge_answer low '{\"status\":401,\"type\":\"insufficient-user-authentication\"}' 401 insufficient-user-authentication"
    red "kt_judge_answer read '{\"status\":503,\"type\":\"identity-unavailable\"}' 200"
    [[ "$output" == *"answered 503 identity-unavailable, want 200"* ]]
    red "kt_judge_answer low '{\"status\":401,\"type\":\"unauthorized\"}' 401 insufficient-user-authentication"
    red "kt_judge_answer bad '{\"status\":503,\"type\":\"identity-unavailable\"}' 401 unauthorized"
    red "kt_judge_answer read '' 200"
    red "kt_judge_answer read 'not json' 200"
}

@test "kt_judge_token asks for the level, the issuer, the client, the kernel audience and auth_time" {
    local good='{"acr":"loa2","iss":"https://h/auth/realms/x","azp":"gremion-ui","aud":["gremion-ui","gremion-kernel-api"],"authTime":true}'
    green "kt_judge_token t '$good' loa2 https://h/auth/realms/x"
    red "kt_judge_token t '$good' loa1 https://h/auth/realms/x"
    red "kt_judge_token t '$good' loa2 https://h/auth/realms/y"
    red "kt_judge_token t '${good/gremion-kernel-api/other}' loa2 https://h/auth/realms/x"
    red "kt_judge_token t '${good/\"authTime\":true/\"authTime\":false}' loa2 https://h/auth/realms/x"
    red "kt_judge_token t '${good/\"azp\":\"gremion-ui\"/\"azp\":\"other\"}' loa2 https://h/auth/realms/x"
    red "kt_judge_token t '' loa2 https://h/auth/realms/x"
}

@test "kt_judge_rows is green for the wanted number of rows alone, and red for an unread one" {
    green "kt_judge_rows m 1 1"
    green "kt_judge_rows m 0 0"
    red "kt_judge_rows m 0 1"
    red "kt_judge_rows m 1 0"
    red "kt_judge_rows m '' 0"
}

@test "kt_judge_invite wants a 2xx answer that placed the person, gave the right and sent the mail: a partial one, a 503 and none are red" {
    local good='{"status":201,"result":"created","code":null,"steps":{"account":"ok","mail":"ok","placement":"ok","roles":"ok"}}'
    green "kt_judge_invite i '$good'"
    red "kt_judge_invite i '${good/\"roles\":\"ok\"/\"roles\":\"failed\"}'"
    red "kt_judge_invite i '${good/\"placement\":\"ok\"/\"placement\":\"skipped\"}'"
    red "kt_judge_invite i '${good/\"mail\":\"ok\"/\"mail\":\"failed\"}'"
    red "kt_judge_invite i '{\"status\":503,\"code\":\"kernel_unavailable\",\"steps\":null}'"
    red "kt_judge_invite i ''"
}

@test "kt_judge_logs is red on one 'identity provider unavailable' line, and on a log that holds no refused token" {
    local refused='{"level":40,"msg":"kernel-api: token refused"}'
    green "kt_judge_logs l '$refused'"
    red "kt_judge_logs l \$'$refused\n{\"msg\":\"kernel-api: identity provider unavailable\"}'"
    [[ "$output" == *"1 line(s)"* ]]
    red "kt_judge_logs l '{\"msg\":\"listening\"}'"
    red "kt_judge_logs l ''"
}

@test "kt_call hands the token to the container on stdin, never on an argument" {
    cp_unit_setup "$SHA_A"
    printf 'aaa.bbb.ccc\n' > "${BATS_TEST_TMPDIR}/token"
    printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$@" > "%s/argv"\ncat > "%s/stdin"\necho "{\\"status\\":200}"\n' "$BATS_TEST_TMPDIR" "$BATS_TEST_TMPDIR" > "${BATS_TEST_TMPDIR}/bin/docker"
    run_cp "kt_call app-cid rat.proof-x.test '${BATS_TEST_TMPDIR}/token' POST /api/v1/authz/grants '{\"key\":\"body_admin\"}'"
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "$output" = '{"status":200}' ]
    ! grep -q 'aaa.bbb.ccc' "${BATS_TEST_TMPDIR}/argv" || { echo "the token is on an argument" >&2; return 1; }
    [ "$(jq -c . < "${BATS_TEST_TMPDIR}/stdin" | tr -d '\r')" = '{"host":"rat.proof-x.test","token":"aaa.bbb.ccc","method":"POST","path":"/api/v1/authz/grants","body":{"key":"body_admin"}}' ]
    grep -q '^exec$' "${BATS_TEST_TMPDIR}/argv" && grep -q '^app-cid$' "${BATS_TEST_TMPDIR}/argv" && grep -q 'x-proxy-trust' "${BATS_TEST_TMPDIR}/argv"
}

# The whole phase against fakes: KT_BAD= (a system that behaves) or ca (the kernel API cannot reach the sign-in service).
kernel_world='
skc() {
    printf "%s\n" "$*" >> "$PROOF_OUT/skc.log"
    case "$*" in
        *"get users -r proof-x -q email=roles+proof-x-rat@"*) echo "[{\"id\":\"11111111-1111-4111-8111-111111111111\"}]" ;;
        *"get users -r proof-x -q email=roles+proof-x-it@"*) echo "[{\"id\":\"22222222-2222-4222-8222-222222222222\"}]" ;;
        *"get clients -r proof-x -q clientId=gremion-ui"*) echo "[{\"id\":\"c-ui\"}]" ;;
        *"get clients/c-ui/client-secret"*) echo "{\"value\":\"the-client-secret\"}" ;;
        "get realms/proof-x"*|"update users/"*) echo "{}" ;;
        *) echo "fake skc: unhandled: $*" >&2; return 1 ;;
    esac
}
q() { case "$2" in
    *"FROM tenant WHERE slug"*) echo 0b7c2e1a-3f4d-7a5b-8c6d-7e8f9a0b1c2d ;;
    *"FROM idt.org_unit"*) echo "body-1|unit-1|app-unit-1" ;;
    *"idp_subject = "*11111111*) echo person-rat ;;
    *"idp_subject = "*22222222*) echo person-it ;;
    *"FROM idt.membership WHERE membership_id"*) [[ "$KT_BAD" == ca ]] && echo 0 || echo 1 ;;
    *"idt.authz_grant g JOIN idt.person"*"g.state IN ("?scheduled?", "?active?")"*) [[ "$KT_BAD" == ca ]] && echo 0 || echo 1 ;;
    *"idt.authz_grant g JOIN idt.person"*) echo 0 ;; # a revoked or expired right is not one the person has
    *"JOIN idt.person"*) [[ "$KT_BAD" == ca ]] && echo 0 || echo 1 ;;
    *"FROM idt.authz_grant"*) [[ "${KT_GRANTS_UNREAD:-}" != 1 ]] || return 1; if [[ -e "$PROOF_OUT/granted" ]]; then echo 1; else echo 0; fi ;;
    *) echo "fake q: $2" >&2; return 1 ;; esac; }
svc() { echo "cid-$2"; }
kt() {
    printf "%s\n" "$*" >> "$PROOF_OUT/kt.log"
    local verb="$1" acr="" out="" a; shift
    local -a all=("$@"); for ((a=0; a<${#all[@]}; a++)); do
        case "${all[a]}" in --acr) acr="${all[a+1]}" ;; --token-out|--out) out="${all[a+1]}" ;; esac; done
    case "$verb" in
        token) echo "tok-$acr" > "$out"; echo "{\"acr\":\"$acr\",\"iss\":\"https://rat.proof-x.proof.example.org/auth/realms/proof-x\",\"azp\":\"gremion-ui\",\"aud\":[\"gremion-kernel-api\"],\"authTime\":true}" ;;
        tamper) [[ "${KT_TAMPER_FAILS:-}" != 1 ]] || return 1; echo tok-bad > "$out" ;;
        invite) if [[ "$KT_BAD" == ca ]]; then echo "{\"status\":503,\"code\":\"kernel_unavailable\",\"steps\":null}"
                else echo "{\"status\":201,\"result\":\"created\",\"steps\":{\"placement\":\"ok\",\"roles\":\"ok\",\"mail\":\"ok\"}}"; fi ;;
    esac
}
kt_call() { # <container> <host> <token file> <method> <path> [body]
    local t; t="$(cat "$3")"
    printf "%s %s %s %s %s\n" "$1" "$2" "$t" "$4" "$5" >> "$PROOF_OUT/calls.log"
    [[ "$5" == /healthz ]] && { echo "{\"status\":200}"; return; }
    # as the real API: an empty bearer is refused before any signature is looked at
    [[ -n "$t" ]] || { echo "{\"status\":401,\"type\":\"unauthorized\"}"; return; }
    [[ "$KT_BAD" == ca ]] && { echo "{\"status\":503,\"type\":\"identity-unavailable\"}"; return; }
    if [[ "$t" == tok-bad || "$2" == rat.proof-y.* ]]; then echo "{\"status\":401,\"type\":\"unauthorized\"}"
    elif [[ "$5" == /api/v1/authz/grants && "$t" == tok-loa1 ]]; then [[ "${KT_REFUSED_WRITES:-}" != 1 ]] || : > "$PROOF_OUT/granted"; echo "{\"status\":401,\"type\":\"insufficient-user-authentication\"}"
    elif [[ "$5" == /api/v1/authz/grants ]]; then : > "$PROOF_OUT/granted"; echo "{\"status\":201,\"id\":\"33333333-3333-4333-8333-333333333333\"}"
    elif [[ "$4" == POST ]]; then echo "{\"status\":201,\"id\":\"44444444-4444-4444-8444-444444444444\"}"
    else echo "{\"status\":200}"; fi
}'

kernel_story() { # <KT_BAD> [again: the database keeps what the run before wrote]
    export KT_BAD="$1"
    [[ "${2:-}" == again ]] || rm -f "${PROOF_OUT:?}/granted"
    mkdir -p "${BATS_TEST_TMPDIR}/root/runtime"; echo blue > "${BATS_TEST_TMPDIR}/root/runtime/active-colour"
    rm -f "${PROOF_OUT:?}/kt.log" "${PROOF_OUT:?}/calls.log" "${PROOF_OUT:?}/skc.log" "${PROOF_OUT:?}/docker.argv" "${PROOF_OUT:?}/docker.stdin"
    local line='{"msg":"kernel-api: token refused"}'
    [[ "$1" != ca ]] || line='{"msg":"kernel-api: identity provider unavailable"}'
    # the fake docker keeps its arguments and, apart from them, what it was given on stdin
    printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "$PROOF_OUT/docker.argv"\ncase " $* " in *" -i "*) cat >> "$PROOF_OUT/docker.stdin" ;; *" logs "*) echo %q ;; esac\n' "$line" > "${BATS_TEST_TMPDIR}/bin/docker"
    run_cp "$kernel_world"'; phase_customer_kernel_token; echo "RED=$RED CHECKS=$CHECKS"'
}

@test "customer-kernel-token runs through on a system that behaves, and prints no secret" {
    cp_unit_setup "$SHA_A"
    kernel_story ""
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"RED=0 CHECKS=16"* ]] || { echo "$output" >&2; return 1; }
    [[ "$output" != *the-client-secret* && "$output" != *tok-loa* ]] || { echo "a secret is in the output" >&2; return 1; }
    # without customer-admins' credentials the phase prepares the account itself, then signs in at both levels
    grep -q 'requiredActions=\["CONFIGURE_TOTP"\]' "$PROOF_OUT/skc.log"
    grep -q -- '--acr loa1' "$PROOF_OUT/kt.log"
    grep -q -- '--acr loa2' "$PROOF_OUT/kt.log"
    # the prepared password reaches kcadm on stdin, never on an argument
    local pw; pw="$(cat "$PROOF_OUT/secrets/admin-rat-pw")"
    [ -n "$pw" ]
    grep -q 'reset-password' "$PROOF_OUT/docker.argv"
    grep -qF "$pw" "$PROOF_OUT/docker.stdin"
    ! grep -qF "$pw" "$PROOF_OUT/docker.argv" "$PROOF_OUT/skc.log" || { echo "the password is on an argument" >&2; return 1; }
    # the log is read from the start of the phase only, so an earlier run's lines judge nothing
    grep -qE '^logs --since [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z cid-kernel-api$' "$PROOF_OUT/docker.argv"
    # the other customer's host got the first customer's good token
    grep -q '^cid-gremion-ui rat.proof-y.proof.example.org tok-loa2 GET ' "$PROOF_OUT/calls.log"
}

@test "customer-kernel-token keeps the sign-in customer-admins left" {
    cp_unit_setup "$SHA_A"
    mkdir -p "$PROOF_OUT/secrets"; echo pw > "$PROOF_OUT/secrets/admin-rat-pw"; echo totp > "$PROOF_OUT/secrets/admin-rat-totp"
    kernel_story ""
    [[ "$output" == *"RED=0"* ]] || { echo "$output" >&2; return 1; }
    ! grep -q '^update users/' "$PROOF_OUT/skc.log"
}

@test "customer-kernel-token is RED with 503 on every request when the kernel API cannot reach the sign-in service" {
    cp_unit_setup "$SHA_A"
    kernel_story ca
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"RED=1"* ]] || { echo "$output" >&2; return 1; }
    local want
    # the last four are read back from the customer's database: they are red only if the phase looks there
    for want in "a read as the signed-in person" "startMembership" "issueAuthzGrant with the level" "a changed signature" "POST /api/members/invite" "kernel-api's log" \
        "the membership: " "the grant: " "the invited person's membership: " "the invited person's committee admin right: "; do
        grep -qF "FAIL customer-kernel-token: ${want}" <<< "$output" || { echo "not RED for ${want}: $output" >&2; return 1; }
    done
    grep -q 'answered 503 identity-unavailable' <<< "$output"
}

@test "customer-kernel-token is RED when a grant that was refused is in the database all the same" {
    cp_unit_setup "$SHA_A"
    export KT_REFUSED_WRITES=1
    kernel_story ""
    [[ "$output" == *"RED=1 CHECKS=16"* ]] || { echo "$output" >&2; return 1; }
    grep -qF "FAIL customer-kernel-token: the refused grant wrote nothing: 1 row(s)" <<< "$output" || { echo "$output" >&2; return 1; }
    [ "$(grep -c '^  FAIL ' <<< "$output")" -eq 1 ]
}

@test "customer-kernel-token is RED, and sends nothing in its place, when the token cannot be changed" {
    cp_unit_setup "$SHA_A"
    mkdir -p "$PROOF_OUT/secrets"; echo tok-left > "$PROOF_OUT/secrets/kt-bad"
    export KT_TAMPER_FAILS=1
    kernel_story ""
    [[ "$output" == *"RED=1 CHECKS=16"* ]] || { echo "$output" >&2; return 1; }
    grep -qF "FAIL customer-kernel-token: the token could not be changed" <<< "$output" || { echo "$output" >&2; return 1; }
    [ "$(grep -c '^  FAIL ' <<< "$output")" -eq 1 ]
    [[ "$output" != *"a changed signature is refused"* ]] || { echo "a signature was judged: $output" >&2; return 1; }
    ! grep -qE '^cid-gremion-ui [^ ]+ (tok-left|) GET ' "$PROOF_OUT/calls.log" || { echo "a request went out instead" >&2; return 1; }
    [ ! -e "$PROOF_OUT/secrets/kt-bad" ]
}

@test "customer-kernel-token on a customer it has already run on says so and stops before its first write" {
    cp_unit_setup "$SHA_A"
    kernel_story ""
    [[ "$output" == *"RED=0 CHECKS=16"* ]] || { echo "$output" >&2; return 1; }
    kernel_story "" again
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"RED=1"* ]] || { echo "a second run passed: $output" >&2; return 1; }
    grep -qF "FAIL customer-kernel-token: the grant this phase issues is already in proof-x's database (1 row(s)): once per customer, on a fresh stack" <<< "$output" || { echo "$output" >&2; return 1; }
    [ "$(grep -c '^  FAIL ' <<< "$output")" -eq 1 ] || { echo "more than the one reason: $output" >&2; return 1; }
    ! grep -q ' POST ' "$PROOF_OUT/calls.log" || { echo "a write went out" >&2; return 1; }
    ! grep -q '^invite ' "$PROOF_OUT/kt.log" || { echo "an invitation went out" >&2; return 1; }
    sed -n '/^#   customer-kernel-token /,/^#   customer-invited /p' "$PROOF" | grep -qF 'Once per customer'
}

@test "customer-kernel-token sends nothing when it cannot read whether it has run before" {
    cp_unit_setup "$SHA_A"
    export KT_GRANTS_UNREAD=1
    kernel_story ""
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"RED=1"* ]] || { echo "$output" >&2; return 1; }
    grep -qF "FAIL customer-kernel-token: the committee admin grants could not be read from proof-x's database" <<< "$output" || { echo "$output" >&2; return 1; }
    [[ "$output" != *"once per customer"* ]] || { echo "an unread count is reported as an earlier run: $output" >&2; return 1; }
    ! grep -q ' POST ' "$PROOF_OUT/calls.log" || { echo "a write went out" >&2; return 1; }
    ! grep -q '^invite ' "$PROOF_OUT/kt.log" || { echo "an invitation went out" >&2; return 1; }
}

@test "customer-kernel-token is dispatched and documented, and refuses a host" {
    grep -q '^        customer-kernel-token) phase_customer_kernel_token ;;$' "$PROOF"
    grep -q '^#   customer-kernel-token ' "$PROOF"
    cp_unit_setup "$SHA_A"
    PROOF_GREMION_ROOT=/opt/gremion run_cp 'phase_customer_kernel_token; echo reached'
    [ "$status" -eq 2 ]
    [[ "$output" == *"scratch"* && "$output" != *reached* ]]
}

@test "dashboard_title reads the key from the start page and its German text from the catalogue" {
    cp_unit_setup "$SHA_A"
    run_cp 'dashboard_title'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [ "$output" = "$(jq -r '."nav.dashboard"' < "$REPO_ROOT/gremion-ui/src/lib/i18n/messages/de.json" | tr -d '\r')" ]
    # a page without a title, or a key without a text, is no title
    local t="${BATS_TEST_TMPDIR}/tree"; mkdir -p "$t/gremion-ui/src/routes" "$t/gremion-ui/src/lib/i18n/messages"
    echo '<h1>x</h1>' > "$t/gremion-ui/src/routes/+page.svelte"; echo '{"nav.other":"x"}' > "$t/gremion-ui/src/lib/i18n/messages/de.json"
    run_cp "ROOT='$t'; dashboard_title"
    [ "$status" -ne 0 ]
    echo "<PageTitle title={\$t('nav.dashboard')} />" > "$t/gremion-ui/src/routes/+page.svelte"
    run_cp "ROOT='$t'; dashboard_title"
    [ "$status" -ne 0 ]
}

# mailed_story <step that fails, or ""> -- mailed_sign_in with a mailbox and a browser that stand in. SIGNIN_ANSWER is
# what the sign-in reports; a plain sign-in at the app asks for the password alone
mailed_story() {
    [[ -n "${SIGNIN_ANSWER:-}" ]] || SIGNIN_ANSWER='{"path":"/","kinds":["password"],"authorize":"a"}'
    export SIGNIN_ANSWER
    run_cp 'host=h; dom=d.example.org; realm_url=https://h/auth/realms/x; port=443; tls=(); mkdir -p "$OUT/secrets" "$OUT/ledger"
        imap_fetch() { echo "mail of $1" >> "$OUT/session.log"; [[ "'"$1"'" != mail ]] && echo mail > "$2"; }
        session() { echo "$*" >> "$OUT/session.log"; [[ "$1" != "'"$1"'" ]] || { echo "refused" >&2; return 1; }
            if [[ "$1" == signin ]]; then printf "%s\n" "$SIGNIN_ANSWER"; else echo "{\"kinds\":[]}"; fi; }
        mailed_sign_in some-phase invited "the invited person" roles+x@d.example.org Titel; echo "RED=$RED CHECKS=$CHECKS"'
}

@test "mailed_sign_in goes mail, link, password and second factor, start page, and stops RED at the step that fails" {
    cp_unit_setup "$SHA_A"
    mailed_story ""
    [[ "$output" == *"RED=0 CHECKS=3"* ]] || { echo "$output" >&2; return 1; }
    grep -q -- '--title Titel' "$PROOF_OUT/session.log"
    grep -qxF 'mail of roles+x@d.example.org' "$PROOF_OUT/session.log"
    # the mail is judged against the customer's own sender, and the sign-in is that person's
    grep -q -F -- '--from kc-proof_x@d.example.org ' <(grep '^mail-link ' "$PROOF_OUT/session.log")
    grep -q -F -- '--user roles+x@d.example.org ' <(grep '^signin ' "$PROOF_OUT/session.log")
    local pw; pw="$(cat "$PROOF_OUT/secrets/invited-pw")"
    [ -n "$pw" ]
    ! grep -qF "$pw" "$PROOF_OUT/session.log" || { echo "the password is on an argument" >&2; return 1; }
    local step checks
    for step in mail:1 mail-link:1 activate:2 signin:3; do
        checks="${step#*:}"
        mailed_story "${step%:*}"
        [[ "$output" == *"FAIL some-phase: "* && "$output" == *"RED=1 CHECKS=${checks}"* ]] || { echo "${step}: $output" >&2; return 1; }
    done
}

@test "mailed_sign_in is ok only for a sign-in with the password that ends on /, and names the steps it was asked for" {
    cp_unit_setup "$SHA_A"
    local kinds asked answer
    while IFS='|' read -r kinds asked; do
        export SIGNIN_ANSWER="{\"path\":\"/\",\"kinds\":${kinds},\"authorize\":\"a\"}"
        mailed_story ""
        [[ "$output" == *"RED=0 CHECKS=3"* && "$output" == *"the invited person signed in through a, asked for ${asked}; / answered 200"* ]] || { echo "${kinds}: $output" >&2; return 1; }
    done <<'EOF'
["password"]|password
["password","otp"]|password, otp
EOF
    for answer in '{"path":"/elsewhere","kinds":["password"],"authorize":"a"}' '{"path":"/","kinds":[],"authorize":"a"}' 'no answer'; do
        export SIGNIN_ANSWER="$answer"
        mailed_story ""
        [[ "$output" == *"FAIL some-phase: the invited person sign-in"* && "$output" == *"RED=1 CHECKS=3"* ]] || { echo "${answer}: $output" >&2; return 1; }
    done
}

@test "customer-invited follows the mail of the person customer-kernel-token invited" {
    cp_unit_setup "$SHA_A"
    run_cp 'mailed_sign_in() { echo "ARGS=$1|$2|$4|$5"; }; phase_customer_invited'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"ARGS=customer-invited|invited|roles+proof-x-invited@proof.example.org|"?* ]] || { echo "$output" >&2; return 1; }
}

@test "customer-invited is wired into the dispatch and the header, and refuses anything but a scratch stack" {
    grep -q '^        customer-invited) phase_customer_invited ;;$' "$PROOF"
    grep -q '^#   customer-invited ' "$PROOF"
    cp_unit_setup "$SHA_A"
    PROOF_GREMION_ROOT=/opt/gremion run_cp 'phase_customer_invited; echo reached'
    [ "$status" -eq 2 ]
    [[ "$output" == *"scratch"* && "$output" != *reached* ]]
}

# The phase customer-reset against fakes. RS_BAD names the one thing that goes wrong; empty is a system that behaves.
# The mailbox is a file of UIDs: a request that mails somebody appends one. sleep lets the time pass without waiting,
# and with RS_SLOW a mail lands only after the next sleep.
reset_world='
sleep() {
    echo "sleep $1" >> "$PROOF_OUT/session.log"; SECONDS=$(( SECONDS + $1 ))
    if [[ -f "$PROOF_OUT/underway" ]]; then cat "$PROOF_OUT/underway" >> "$PROOF_OUT/mailbox"; rm "$PROOF_OUT/underway"; fi
}
imap_ready() { :; }
imap_uids() { [[ "$RS_BAD" != mailbox ]] || return 1; echo "mailbox read" >> "$PROOF_OUT/session.log"; cat "$PROOF_OUT/mailbox"; }
imap_get() { echo "mail $1" > "$2"; }
svc() { echo "cid-$2"; }
# a customer is "cold" while it is never served, and "warming" while it answers only the third time it is visited
edge_served() {
    echo "edge $1" >> "$PROOF_OUT/session.log"; EDGE_SHAPE="503 no-Location"
    [[ "$RS_BAD" != cold ]] || return 1
    [[ "$RS_BAD" != astray ]] || { EDGE_SHAPE="302 https://h.example.org/x"; return 1; }
    [[ "$RS_BAD" != warming ]] || (( $(grep -c "^edge " "$PROOF_OUT/session.log") >= 3 )) || return 1
    EDGE_SHAPE="302 /auth/login"
}
reset_subject() { [[ "$RS_BAD" != subject ]] || return 0; echo "Passwort zurücksetzen"; }
deliver() {
    local n into="$PROOF_OUT/mailbox"; n="$(cat "$into" "$PROOF_OUT/underway" 2>/dev/null | tail -n1 || true)"
    [[ -z "${RS_SLOW:-}" ]] || into="$PROOF_OUT/underway"
    echo "$((n + 1))" >> "$into"
}
skc() {
    case "$*" in
        *"-r proof-x -q email=roles+proof-x-it@"*) echo "[{\"id\":\"u-it\"}]" ;;
        *"-r proof-x -q email=roles+proof-x-rat@"*) echo "[{\"username\":\"${RS_NAME:-n-7f3a}\"}]" ;;
        *"-r proof-x -q email=roles+proof-x-nobody@"*) if [[ "$RS_BAD" == somebody ]]; then echo "[{\"id\":\"u-n\"}]"; else echo "[]"; fi ;;
        *"users/u-it/credentials -r proof-x"*) echo "[{\"type\":\"password\"},{\"type\":\"otp\",\"userLabel\":\"proof\"}]" ;;
        *"-r proof-y -q email=roles+proof-y-it@"*) if [[ "$RS_BAD" == through ]]; then echo "[{\"requiredActions\":[]}]"; else echo "[{\"requiredActions\":[\"UPDATE_PASSWORD\"]}]"; fi ;;
        *) echo "fake skc: unhandled: $*" >&2; return 1 ;;
    esac
}
session() {
    printf "%s\n" "$*" >> "$PROOF_OUT/session.log"
    local verb="$1" i asked="" expect="" pw="" signed="" totp_out="" second=""; shift
    local -a a=("$@")
    for ((i = 0; i < ${#a[@]}; i++)); do
        case "${a[i]}" in
            --ask) asked="${a[i + 1]}" ;; --expect) expect="${a[i + 1]}" ;; --password-file) pw="${a[i + 1]}" ;;
            --signed-in-user) signed=1 ;; --totp-secret-out) totp_out="${a[i + 1]}" ;; --or-says) second="${a[i + 1]}" ;;
        esac
    done
    case "$verb" in
        signin)
            if [[ -n "$expect" ]]; then
                [[ "$RS_BAD" != oldpw ]] || { echo "{\"refused\":false}"; return 1; }
                echo "{\"refused\":true}"
            else
                [[ "$RS_BAD" != stale || "$pw" != */admin-it-pw ]] || { echo "[panel-session] FAILED: the password form came back" >&2; return 1; }
                [[ "$RS_BAD" != newpw || "$pw" != */admin-it-reset-pw ]] || { echo "[panel-session] FAILED: the password form came back" >&2; return 1; }
                echo "{\"path\":\"/\",\"kinds\":[\"password\"],\"authorize\":\"a\"}"
            fi ;;
        reset-ask)
            local name=true says=true page=abc alert=success orsays=false
            [[ "$RS_BAD" != broken ]] || { echo "[panel-session] FAILED: the sign-in page offers no link at https://h.example.org/x" >&2; return 1; }
            case "$asked" in
                *-nobody@*)
                    [[ "$RS_BAD" != nobodymail ]] || deliver
                    [[ "$RS_BAD" != otherpage ]] || page=zzz ;;
                *) [[ "$RS_BAD" == nomail ]] || deliver
                    [[ "$RS_BAD" != two ]] || deliver ;;
            esac
            if [[ -n "$signed" && "$RS_BAD" != asked ]]; then name=false; fi
            if [[ -n "$signed" && "$RS_BAD" != signedsent ]] || [[ "$RS_BAD" == againfirst && "$asked" == *-it@* && "$asked" != *proof-y* ]]; then
                says=false; alert=info; [[ -z "$second" || "$RS_BAD" == third ]] || orsays=true
            fi
            [[ "$RS_BAD" != silent ]] || { says=false; orsays=false; }
            [[ -z "$second" ]] || orsays=",\"orSays\":${orsays}"
            [[ -n "$second" ]] || orsays=""
            echo "{\"nameForm\":${name},\"status\":200,\"path\":\"/p\",\"ended\":\"keycloak\",\"alert\":\"${alert}\",\"says\":${says}${orsays},\"page\":\"${page}\"}" ;;
        mail-link)
            [[ "$RS_BAD" != sender ]] || { echo "[panel-session] FAILED: the message has sender someone@d.example.org, want https://h.example.org/x" >&2; return 1; }
            echo "{}" ;;
        activate)
            echo NEWSECRET > "$totp_out"
            [[ "$RS_BAD" != link ]] || { echo "{\"kinds\":[\"update-password\"],\"ended\":\"keycloak\"}"; return 1; }
            echo "{\"kinds\":[\"update-password\",\"configure-totp\"],\"ended\":\"keycloak\"}" ;;
        factor) echo "{\"otp\":\"accepted\"}" ;;
        *) echo "fake session: unhandled $verb" >&2; return 1 ;;
    esac
}'

reset_story() { # <RS_BAD> [code run instead of the phase]
    export RS_BAD="$1"
    mkdir -p "$PROOF_OUT/secrets"
    rm -f "$PROOF_OUT/underway" "$PROOF_OUT/session.log" "$PROOF_OUT/ledger/reset-factors.log" "$PROOF_OUT/secrets/admin-it-reset-pw"
    seq 1 7 > "$PROOF_OUT/mailbox"
    echo 'Admin-first-Aa1!' > "$PROOF_OUT/secrets/admin-it-pw"
    echo FIRSTSECRET > "$PROOF_OUT/secrets/admin-it-totp"
    run_cp "$reset_world"'; '"${2:-phase_customer_reset}"'; echo "RED=$RED CHECKS=$CHECKS"'
}

@test "customer-reset runs through on a system that behaves, and names no address, link or password" {
    cp_unit_setup "$SHA_A"
    reset_story ""
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"RED=0 CHECKS=14"* ]] || { echo "$output" >&2; return 1; }
    [[ "$output" != *@* && "$output" != *://* && "$output" != *Admin-* ]] || { echo "$output" >&2; return 1; }
    # the customer's own sender and, for the account that never finished its first mail, the other customer's
    grep '^mail-link ' "$PROOF_OUT/session.log" | grep -q -F -- '--from kc-proof_x@proof.example.org '
    grep '^mail-link ' "$PROOF_OUT/session.log" | grep -q -F -- '--from kc-proof_y@proof.example.org '
    [ "$(grep -c '^mail-link .* --subject Passwort zurücksetzen ' "$PROOF_OUT/session.log")" -eq 4 ]
    # every mail is held to the address of the account asked about, also where a user name was typed
    local stem to
    while read -r stem to; do
        grep -q "^mail-link .*/${stem}\.eml .* --to ${to}@proof\.example\.org " "$PROOF_OUT/session.log" \
            || { echo "${stem}: not held to ${to}" >&2; return 1; }
    done <<'EOT'
reset-it roles+proof-x-it
reset-rat roles+proof-x-rat
reset-signed-in roles+proof-x-it
reset-pending roles+proof-y-it
EOT
    grep -q '^reset-ask .* --ask n-7f3a ' "$PROOF_OUT/session.log"
    grep -q '^reset-ask .* --link-text Passwort vergessen? ' "$PROOF_OUT/session.log"
    # only the signed-in question accepts a second sentence, the notice to sign in again, as the theme writes it
    [ "$(grep -c -e '--or-says ' "$PROOF_OUT/session.log")" -eq 1 ]
    grep -q '^reset-ask .* --signed-in-user .* --or-says Bitte melde dich erneut an, um fortzufahren\.' "$PROOF_OUT/session.log"
    grep -q '^reset-ask --app https://rat.proof-y.proof.example.org .*--resolve rat.proof-y.proof.example.org=https://127.0.0.1:' "$PROOF_OUT/session.log"
    # the kinds of pages are recorded, in the ledger
    grep -q 'update-password' "$PROOF_OUT/ledger/reset-pages.log"
    [ -s "$PROOF_OUT/ledger/reset-factors.log" ]
    [[ "$output" != *factor* && "$output" != *configure-totp* ]] || { echo "$output" >&2; return 1; }
    # the old password is tried, and the new one is not the old one
    [ "$(cat "$PROOF_OUT/secrets/admin-it-reset-pw")" != "$(cat "$PROOF_OUT/secrets/admin-it-pw")" ]
    grep -q '^signin .*admin-it-pw .*--expect password-refused' "$PROOF_OUT/session.log"
}

# reset_red <RS_BAD> <what the red line names>
reset_red() {
    reset_story "$1"
    [[ "$output" == *"FAIL customer-reset: "*"$2"* && "$output" == *"RED=1 "* ]] || { echo "$1: $output" >&2; return 1; }
}

@test "customer-reset is RED when no mail comes, and when two come" {
    cp_unit_setup "$SHA_A"
    reset_red nomail 'no new mail'
    reset_red two '2 new mails'
}

@test "customer-reset is RED when the page says nothing of a mail, and when the mailed link sets no password" {
    cp_unit_setup "$SHA_A"
    reset_red silent '"says":false'
    # each case that judges the sentence says so itself, not only one of them
    grep -q '^  FAIL customer-reset: case 1, by e-mail address: .*"says":false' <<< "$output" || { echo "$output" >&2; return 1; }
    grep -q '^  FAIL customer-reset: case 4: a signed-in person saw: .*"says":false,"orSays":false' <<< "$output" || { echo "$output" >&2; return 1; }
    reset_red link 'did not set a new password'
}

@test "customer-reset names which of the two sentences a signed-in person is shown" {
    cp_unit_setup "$SHA_A"
    local line='ok   customer-reset: case 4: a signed-in person is not asked for a name, and the page shows'
    reset_story ""
    [[ "$output" == *"${line} the notice to sign in again"* && "$output" == *"RED=0 CHECKS=14"* ]] || { echo "$output" >&2; return 1; }
    reset_story signedsent
    [[ "$output" == *"${line} that a mail is on its way"* && "$output" == *"RED=0 CHECKS=14"* ]] || { echo "$output" >&2; return 1; }
}

@test "customer-reset is RED, naming the kind, when a signed-in person is shown a third sentence" {
    cp_unit_setup "$SHA_A"
    reset_red third 'case 4: a signed-in person saw: '
    grep -q '^  FAIL customer-reset: case 4: a signed-in person saw: .*"alert":"info","says":false,"orSays":false' <<< "$output" || { echo "$output" >&2; return 1; }
}

@test "customer-reset is RED when a name that was typed is answered with the notice to sign in again" {
    cp_unit_setup "$SHA_A"
    reset_story againfirst
    grep -q '^  FAIL customer-reset: case 1, by e-mail address: .*"alert":"info","says":false' <<< "$output" || { echo "$output" >&2; return 1; }
}

@test "customer-reset asks for nothing where the theme has no line for the notice to sign in again" {
    cp_unit_setup "$SHA_A"
    reset_story "" 'eval "real_$(declare -f theme_line)"; theme_line() { [[ "$2" == reauthenticate ]] || real_theme_line "$@"; }; phase_customer_reset'
    [ "$status" -eq 2 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"no notice to sign in again"* ]] || { echo "$output" >&2; return 1; }
    [ ! -e "$PROOF_OUT/session.log" ]
}

@test "customer-reset is RED when the new password does not sign in, and when the old one still does" {
    cp_unit_setup "$SHA_A"
    reset_red newpw 'the new password does not sign in'
    reset_red oldpw 'the old password is not refused'
}

@test "customer-reset is RED when an address nobody has gets a mail, or another page" {
    cp_unit_setup "$SHA_A"
    reset_red nobodymail 'a mail went out for an address nobody has'
    reset_red otherpage 'not the page an account gets'
}

@test "customer-reset waits for a mail to nobody as long as case 1 needed, and a margin more" {
    cp_unit_setup "$SHA_A"
    export RS_SLOW=1
    reset_story ""
    local waited after
    waited="$(sed -n 's/.*customer-reset: case 1: exactly one new mail.*(\([0-9]*\) s)$/\1/p' <<< "$output")"
    [[ "$output" == *"RED=0 "* && -n "$waited" ]] && (( waited >= 3 )) || { echo "$output" >&2; return 1; }
    [[ "$output" == *"case 3: no mail within $(( waited + 15 )) s"* ]] || { echo "$output" >&2; return 1; }
    after="$(grep -A2 '^reset-ask .* --ask roles+proof-x-nobody@' "$PROOF_OUT/session.log" | tail -n2 | tr '\n' ' ')"
    [ "$after" = "sleep $(( waited + 15 )) mailbox read " ] || { echo "after the question for nobody: ${after}(case 1 waited ${waited} s)" >&2; return 1; }
}

@test "customer-reset is RED when the address meant for nobody is taken, and when a signed-in person is asked for a name" {
    cp_unit_setup "$SHA_A"
    reset_red somebody 'an account holds the address'
    reset_red asked '"nameForm":true'
}

@test "customer-reset is RED when the unfinished account is finished, and prints no address of a mail it turns down" {
    cp_unit_setup "$SHA_A"
    reset_red through 'has been through its first mail'
    reset_red sender '<address>'
    [[ "$output" != *@* && "$output" != *://* && "$output" == *'<link>'* ]] || { echo "$output" >&2; return 1; }
}

@test "customer-reset waits until the other customer is served before it asks for that account's mail" {
    cp_unit_setup "$SHA_A"
    reset_story warming
    [[ "$output" == *"RED=0 CHECKS=14"* ]] || { echo "$output" >&2; return 1; }
    # visited until it is served, then the mailbox is marked, then the question is put
    local around y="edge rat.proof-y.proof.example.org"
    around="$(sed -n '/^edge /,/^reset-ask .* --ask roles+proof-y-it@/p' "$PROOF_OUT/session.log" | sed 's/^reset-ask .*/reset-ask/' | tr '\n' ';')"
    [ "$around" = "$y;sleep 2;$y;sleep 2;$y;mailbox read;reset-ask;" ] || { echo "case 5 went: ${around}" >&2; return 1; }
}

@test "customer-reset is RED with the answered shape, and asks nothing, when the other customer is never served" {
    cp_unit_setup "$SHA_A"
    reset_red cold 'case 5: proof-y is not served (503 no-Location), so nothing is asked'
    ! grep -q '^reset-ask .* --ask roles+proof-y-it@' "$PROOF_OUT/session.log" || { echo "a mail was asked for" >&2; return 1; }
    # a shape that names where it was sent on to is masked
    reset_red astray 'case 5: proof-y is not served (302 <link>), so nothing is asked'
    [[ "$output" != *://* ]] || { echo "$output" >&2; return 1; }
}

@test "customer-reset asks for no mail when it cannot tell what subject the mail will have" {
    cp_unit_setup "$SHA_A"
    reset_red subject 'subject of the reset mail could not be read'
    [ "$(grep -c -E '^(reset-ask|mail-link) ' "$PROOF_OUT/session.log")" -eq 0 ]
}

@test "customer-reset says why a question could not be put at all" {
    cp_unit_setup "$SHA_A"
    reset_story broken
    [[ "$output" == *"FAIL customer-reset: case 1, by e-mail address: "*"offers no link at <link>"* ]] || { echo "$output" >&2; return 1; }
}

@test "customer-reset without a name of the account's own asks nothing under its address twice" {
    cp_unit_setup "$SHA_A"
    export RS_NAME=roles+proof-x-rat@proof.example.org
    reset_story ""
    [[ "$output" == *"FAIL customer-reset: case 2: "*"no user name of its own"* ]] || { echo "$output" >&2; return 1; }
    [[ "$output" != *@* ]]
    [ "$(grep -c '^reset-ask .* --ask roles+proof-x-rat@' "$PROOF_OUT/session.log")" -eq 0 ]
}

@test "customer-reset run again on the same customer stops before it asks for any mail" {
    cp_unit_setup "$SHA_A"
    reset_story stale
    [[ "$output" == *"FAIL customer-reset: "*"once per customer"* && "$output" == *"RED=1 CHECKS=1"* ]] || { echo "$output" >&2; return 1; }
    ! grep -q '^reset-ask ' "$PROOF_OUT/session.log" || { echo "a mail was asked for" >&2; return 1; }
}

@test "customer-reset asks for no mail when the mailbox cannot be read or customer-admins left no sign-in" {
    cp_unit_setup "$SHA_A"
    reset_story mailbox
    [[ "$output" == *"FAIL customer-reset: "*"the mailbox could not be read"* && "$output" == *"RED=1 "* ]] || { echo "$output" >&2; return 1; }
    ! grep -q '^reset-ask ' "$PROOF_OUT/session.log" || { echo "a mail was asked for" >&2; return 1; }
    reset_story "" 'rm "$OUT/secrets/admin-it-pw"; phase_customer_reset'
    [[ "$output" == *"FAIL customer-reset: "*"customer-admins left no sign-in"* && "$output" == *"RED=1 CHECKS=1"* ]] || { echo "$output" >&2; return 1; }
    [ ! -e "$PROOF_OUT/session.log" ]
}

@test "where no mail comes, the causes the sign-in service printed under its mail errors are shown, masked" {
    cp_unit_setup "$SHA_A"
    local world='svc() { echo cid; }; since=2026-01-01T00:00:00Z; docker() { printf "%s\n" "$SERVICE_LOG"; }'
    export SERVICE_LOG
    SERVICE_LOG="$(cat <<'EOT'
2026-01-01 10:00:00,000 ERROR [org.keycloak.services] (executor-thread-1) KC-SERVICES0029: Failed to send email: jakarta.mail.MessagingException: Could not connect to SMTP host;
  nested exception is:
	java.net.SocketTimeoutException: Read timed out
	at org.eclipse.angus.mail.smtp.SMTPTransport.openServer(SMTPTransport.java:1)
Caused by: java.net.ConnectException: Connection refused
	at java.base/sun.nio.ch.Net.connect0(Native Method)
2026-01-01 10:00:00,001 INFO  [org.keycloak.events] (executor-thread-1) an event
Caused by: java.lang.IllegalStateException: printed under an event
2026-01-01 10:00:00,002 ERROR [org.keycloak.storage] (executor-thread-2) the store is busy
Caused by: java.sql.SQLException: printed under another error
2026-01-01 10:00:00,003 WARN  [org.keycloak.services] (executor-thread-3) mail turned down, see https://h.example.org/help
Caused by: org.eclipse.angus.mail.smtp.SMTPAddressFailedException: 550 5.1.1 <somebody@d.example.org> unknown
EOT
)"
    run_cp "$world"'; reset_mail_log'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    local wanted
    for wanted in 'Could not connect to SMTP host' 'SocketTimeoutException: Read timed out' 'ConnectException: Connection refused' \
        'mail turned down' '550 5.1.1 <<address>> unknown' '<link>'; do
        [[ "$output" == *"$wanted"* ]] || { echo "missing '${wanted}': $output" >&2; return 1; }
    done
    [[ "$output" != *@* && "$output" != *://* && "$output" != *'SMTPTransport.java'* && "$output" != *'under an event'* \
        && "$output" != *'under another error'* && "$output" != *'the store is busy'* ]] || { echo "$output" >&2; return 1; }
}

@test "a new mail is one above the mark, and a search that fails or lost the marked mail is no empty answer" {
    cp_unit_setup "$SHA_A"
    local world='imap_ready() { IMAP_DOM=d.example.org; }; imap_request() { printf "%s" "$ANSWER"; return "${RC:-0}"; }'
    export ANSWER=$'* SEARCH 3 5 9\r\n'
    run_cp "$world"'; echo "mark=$(imap_mark)"; echo "new=$(imap_new 5 | tr "\n" " ")"'
    [[ "$output" == *"mark=9"* && "$output" == *"new=9 "* ]] || { echo "$output" >&2; return 1; }
    run_cp "$world"'; if out="$(imap_new 9)"; then echo "none=[${out}]"; else echo unread; fi'
    [ "$output" = 'none=[]' ] || { echo "$output" >&2; return 1; }
    local answer rc
    while IFS='|' read -r answer rc; do
        export ANSWER="$answer" RC="$rc"
        run_cp "$world"'; if imap_new 9 >/dev/null; then echo read; else echo unread; fi'
        [ "$output" = unread ] || { echo "'${answer}' ${rc}: $output" >&2; return 1; }
    done <<'EOT'
* SEARCH 3 5 9|1
|0
* SEARCH|0
* SEARCH 3 5|0
EOT
}

@test "customer-reset is wired into the dispatch and the header, and refuses anything but a scratch stack" {
    grep -q '^        customer-reset) phase_customer_reset ;;$' "$PROOF"
    grep -q '^#   customer-reset ' "$PROOF"
    cp_unit_setup "$SHA_A"
    PROOF_GREMION_ROOT=/opt/gremion run_cp 'phase_customer_reset; echo reached'
    [ "$status" -eq 2 ]
    [[ "$output" == *"scratch"* && "$output" != *reached* ]]
}

@test "the text of a theme line is read from the gremion theme" {
    cp_unit_setup "$SHA_A"
    run_cp 'theme_line login doForgotPassword; echo; theme_line login emailSentMessage; echo; theme_line login reauthenticate'
    [[ "$output" == *"Passwort vergessen?"* && "$output" == *"E-Mail"* && "$output" == *"erneut an"* ]] || { echo "$output" >&2; return 1; }
}

@test "imap_fetch still takes the newest message to the address" {
    cp_unit_setup "$SHA_A"
    local world='imap_ready() { IMAP_DOM=d.example.org; }; sleep() { :; }
        imap_request() { printf "%s\n" "$1" >> "$PROOF_OUT/imap.log"; if [[ "$1" == *"UID SEARCH TO"* ]]; then printf "* SEARCH 4 11\r\n"; else echo "the message"; fi; }'
    run_cp "$world"'; imap_fetch roles+x@d.example.org "$PROOF_OUT/m.eml"; cat "$PROOF_OUT/m.eml"'
    [ "$status" -eq 0 ] && [ "$output" = "the message" ] || { echo "$output" >&2; return 1; }
    grep -q 'UID SEARCH TO \\"roles+x@d.example.org\\"' "$PROOF_OUT/imap.log"
    grep -q 'INBOX;UID=11"' "$PROOF_OUT/imap.log"
}

@test "the subject of the reset mail comes from the served sign-in service, and an empty read is none" {
    cp_unit_setup "$SHA_A"
    local world='svc() { echo cid; }; docker() { printf "%s" "$JAR"; }; session() { echo "asked: $*"; }; mkdir -p "$OUT/ledger"'
    export JAR=jar-bytes
    run_cp "$world"'; reset_subject'
    [[ "$output" == "asked: theme-text --jar-file "*" --kind email --key passwordResetSubject --theme-file "*"/themes/gremion/email/messages/messages_de.properties" ]] || { echo "$output" >&2; return 1; }
    export JAR=
    run_cp "$world"'; if reset_subject; then echo read; else echo none; fi'
    [ "$output" = none ] || { echo "$output" >&2; return 1; }
}
