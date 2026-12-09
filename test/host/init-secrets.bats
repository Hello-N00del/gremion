#!/usr/bin/env bats
# Tests for infra/host/bin/gremion-init-secrets and templates/env/*.env.tmpl.
# Run: bats test/host/init-secrets.bats
#
# Unit only. gremion-init-secrets touches no daemon: it reads four templates,
# generates secrets with openssl, and writes five files.
#
# NOTE ON HOST LITERALS: this file scans nothing for them. Tree-wide host-literal
# scanning belongs to Task 14's test/host/no-host-literals.bats, which fragments
# its own patterns so the guard file never becomes the leak it is looking for.

load 'test_helper/host'

setup() {
    setup_host_root
    INIT="${HOST_SRC}/bin/gremion-init-secrets"
    ENV_DIR="${GREMION_ROOT}/etc/env"
}

teardown() {
    teardown_host_root
}

# Render once with the real templates.
render() {
    run "$INIT" --root "$GREMION_ROOT" --stack gremion "$@"
}

# value_of <file> <key>
value_of() {
    sed -n "s/^$2=//p" "$1" | head -n1
}

# A private copy of infra/host that a test may mutate.
copy_host_src() {
    cp -r "$HOST_SRC" "${GREMION_ROOT}/host-src"
    COPY_INIT="${GREMION_ROOT}/host-src/bin/gremion-init-secrets"
    COPY_TMPL="${GREMION_ROOT}/host-src/templates/env"
}

# ---------------------------------------------------------------------------
# Shape and usage
# ---------------------------------------------------------------------------

@test "gremion-init-secrets exists and is executable" {
    [[ -f "$INIT" ]]
    [[ -x "$INIT" ]]
}

@test "refuses to guess a stack name (exit 2)" {
    run env -u STACK "$INIT" --root "$GREMION_ROOT"
    [ "$status" -eq 2 ]
    [[ "$output" == *"--stack"* ]]
}

@test "a truncated --root prints usage and exits 2" {
    # `--root` as the last argument used to leave ROOT empty and then die inside
    # `shift 2` under set -e: exit 1, no message, no usage. A usage error must
    # look like a usage error or the operator retries the same broken command.
    run "$INIT" --stack gremion --root
    [ "$status" -eq 2 ]
    [[ "$output" == *"usage: gremion-init-secrets"* ]]
    [[ "$output" == *"--root"* ]]
}

@test "a truncated --stack prints usage and exits 2" {
    run env -u STACK "$INIT" --root "$GREMION_ROOT" --stack
    [ "$status" -eq 2 ]
    [[ "$output" == *"usage: gremion-init-secrets"* ]]
    [[ "$output" == *"--stack"* ]]
}

@test "the preflight names every external tool the render pipeline needs, tr included" {
    # gen_alnum32 pipes through tr twice and the colour upcase uses it again. A
    # tool that is used but not declared turns a host missing the package into a
    # mid-render failure over a half-written etc/env, instead of a clean exit 2
    # before anything is written.
    grep -qE '^[[:space:]]*need_cmd .*\btr\b' "$INIT" \
        || { echo "need_cmd does not name tr"; return 1; }
}

@test "renders exactly the five project env files" {
    render
    [ "$status" -eq 0 ]
    local f
    for f in state.env app-blue.env app-green.env mail.env ops.env; do
        [[ -f "${ENV_DIR}/${f}" ]] || { echo "not rendered: ${f}"; return 1; }
    done
    [ "$(find "$ENV_DIR" -maxdepth 1 -type f | wc -l)" -eq 5 ]
}

@test "prints the INIT-SECRETS proof line" {
    render
    [[ "$output" =~ INIT-SECRETS:\ files=5\ generated=[0-9]+\ operator-pending=[0-9]+ ]]
}

# ---------------------------------------------------------------------------
# Composition contract (N20, section E)
# ---------------------------------------------------------------------------

@test "each rendered file carries its own project name, COMPOSE_FILE and profiles" {
    render
    [ "$(value_of "${ENV_DIR}/state.env"     COMPOSE_PROJECT_NAME)" = "gremion-state" ]
    [ "$(value_of "${ENV_DIR}/app-blue.env"  COMPOSE_PROJECT_NAME)" = "gremion-app-blue" ]
    [ "$(value_of "${ENV_DIR}/app-green.env" COMPOSE_PROJECT_NAME)" = "gremion-app-green" ]
    [ "$(value_of "${ENV_DIR}/mail.env"      COMPOSE_PROJECT_NAME)" = "gremion-mail" ]
    [ "$(value_of "${ENV_DIR}/ops.env"       COMPOSE_PROJECT_NAME)" = "gremion-ops" ]
    local f
    for f in state app-blue app-green mail ops; do
        grep -q '^COMPOSE_FILE=' "${ENV_DIR}/${f}.env" \
            || { echo "${f}.env has no COMPOSE_FILE"; return 1; }
        grep -q '^COMPOSE_PROFILES=' "${ENV_DIR}/${f}.env" \
            || { echo "${f}.env has no COMPOSE_PROFILES"; return 1; }
    done
    [ "$(value_of "${ENV_DIR}/app-blue.env" COMPOSE_FILE)" = "docker-compose.app.yml:docker-compose.pins.yml" ]
}

@test "no rendered env file leaves an unsubstituted render placeholder" {
    render
    ! grep -rn '\${' "$ENV_DIR"
}

@test "no rendered env file declares a key twice (load_env refuses duplicates)" {
    # Cross-task guard. Task 11 consumes ALERT_SMTP_USER, ALERT_SMTP_PASSWORD
    # and STALWART_API_KEY from ops.env; if it ALSO appends its own copy of one,
    # load_env exits 2 and every ops.env consumer dies at once. This catches that
    # the moment the template gains the second spelling.
    render
    local f dupes
    for f in state app-blue app-green mail ops; do
        dupes="$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "${ENV_DIR}/${f}.env" \
                 | sed 's/=.*//' | sort | uniq -d)"
        [ -z "$dupes" ] || { echo "${f}.env declares twice: ${dupes}"; return 1; }
    done
}

@test "every leaf URL in an app env file names its own colour" {
    render
    local leaf key url
    for leaf in content finance files votes messages newsletter calendar board vault; do
        key="$(printf '%s' "$leaf" | tr '[:lower:]' '[:upper:]')_SERVICE_URL"
        url="$(value_of "${ENV_DIR}/app-blue.env" "$key")"
        [ "$url" = "http://${leaf}-service-blue:8080" ] \
            || { echo "app-blue ${key}=${url}"; return 1; }
        url="$(value_of "${ENV_DIR}/app-green.env" "$key")"
        [ "$url" = "http://${leaf}-service-green:8080" ] \
            || { echo "app-green ${key}=${url}"; return 1; }
    done
    [ "$(value_of "${ENV_DIR}/app-blue.env"  INTERNAL_BASE_URL)" = "http://gremion-ui-blue:3000" ]
    [ "$(value_of "${ENV_DIR}/app-green.env" KERNEL_BASE_URL)"   = "http://gremion-ui-green:3000" ]
}

@test "no app-tier env value names a first-party service without a colour suffix" {
    render
    local f
    for f in app-blue app-green ops mail state; do
        ! grep -nE '=http://(gremion-ui|gremion-public|[a-z]+-service)(:|/)' "${ENV_DIR}/${f}.env" \
            || { echo "${f}.env names a colourless first-party service"; return 1; }
    done
}

@test "app env subnets are read back out of the rendered state.env" {
    render
    [ "$(value_of "${ENV_DIR}/app-blue.env"  APP_V4_SUBNET)" \
      = "$(value_of "${ENV_DIR}/state.env" APP_BLUE_V4_SUBNET)" ]
    [ "$(value_of "${ENV_DIR}/app-green.env" APP_V6_SUBNET)" \
      = "$(value_of "${ENV_DIR}/state.env" APP_GREEN_V6_SUBNET)" ]
    [ -n "$(value_of "${ENV_DIR}/app-blue.env" APP_V4_SUBNET)" ]
}

@test "a missing state key aborts the render instead of writing an empty subnet" {
    # Regression guard: state_value() calls die, and die inside $( ) would only
    # kill the substitution subshell. render() must therefore assign to a local
    # and check the status BEFORE substituting, or the placeholder silently
    # becomes empty and the colour project comes up with no pinned subnet.
    copy_host_src
    sed -i '/^APP_GREEN_V6_SUBNET=/d' "${COPY_TMPL}/state.env.tmpl"
    run "$COPY_INIT" --root "$GREMION_ROOT" --stack gremion
    [ "$status" -eq 1 ]
    [[ "$output" == *"state.env does not define APP_GREEN_V6_SUBNET"* ]]
    [[ ! -f "${ENV_DIR}/app-green.env" ]]
}

# ---------------------------------------------------------------------------
# Secret generation (section G)
# ---------------------------------------------------------------------------

@test "no CHANGE_ME_GEN_ sentinel survives in any rendered file" {
    render
    ! grep -rn 'CHANGE_ME_GEN_' "$ENV_DIR"
}

@test "TASK-084-a: state.env carries a generated GOVERNANCE_PG_PASSWORD (32 alnum) and GOVERNANCE_PG_USER=governance" {
    render
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [[ "$(value_of "${ENV_DIR}/state.env" GOVERNANCE_PG_PASSWORD)" =~ ^[A-Za-z0-9]{32}$ ]] || { echo "GOVERNANCE_PG_PASSWORD is not 32 alnum"; return 1; }
    [ "$(value_of "${ENV_DIR}/state.env" GOVERNANCE_PG_USER)" = governance ]
}

@test "TASK-044-b: the enablement reader's password is ONE generated 32-alnum value across state.env and both colours, its user a fixed name, and it is none of the other platform role passwords" {
    render
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    local f k pw
    pw="$(value_of "${ENV_DIR}/state.env" UI_ENABLEMENT_DB_PASSWORD)"
    [[ "$pw" =~ ^[A-Za-z0-9]{32}$ ]] || { echo "state.env UI_ENABLEMENT_DB_PASSWORD is not 32 alnum"; return 1; }
    for f in state.env app-blue.env app-green.env; do
        [ "$(value_of "${ENV_DIR}/${f}" UI_ENABLEMENT_DB_USER)" = gremion_ui_enablement ] || { echo "${f}: UI_ENABLEMENT_DB_USER"; return 1; }
        [ "$(value_of "${ENV_DIR}/${f}" UI_ENABLEMENT_DB_PASSWORD)" = "$pw" ] || { echo "${f}: UI_ENABLEMENT_DB_PASSWORD differs from state.env"; return 1; }
        for k in PANEL_DB_PASSWORD KERNEL_API_DB_PASSWORD UI_OAC_DB_PASSWORD UI_MODULES_DB_PASSWORD PLATFORM_DB_PASSWORD; do
            [ "$(value_of "${ENV_DIR}/${f}" "$k")" != "$pw" ] || { echo "${f}: UI_ENABLEMENT_DB_PASSWORD equals ${k}"; return 1; }
        done
    done
    # the mail and ops projects have no business with a platform database role
    for f in mail.env ops.env; do
        ! grep -q '^UI_ENABLEMENT_DB_' "${ENV_DIR}/${f}" || { echo "${f} carries an enablement reader key"; return 1; }
    done
}

@test "every CHANGE_ME_OPERATOR_ sentinel survives and is listed on stdout" {
    render
    grep -q 'CHANGE_ME_OPERATOR_platform_domain' "${ENV_DIR}/state.env"
    [[ "$output" == *"state.env: PLATFORM_DOMAIN"* ]]
    [[ "$output" == *"state.env: EDGE_BIND_IP"* ]]
    [[ "$output" == *"ops.env: EDGE_BIND_IP6"* ]]
}

@test "ops.env declares EDGE_BIND_IP6 beside EDGE_BIND_IP, both operator-pending" {
    # Task 11 reads EDGE_BIND_IP6 out of ops.env. A key declared only in
    # state.env is not in the file its consumer loads: the ops render would
    # bind its v6 listener to an empty string, or to every address.
    render
    [ "$status" -eq 0 ]
    [ "$(value_of "${ENV_DIR}/ops.env" EDGE_BIND_IP)"  = "CHANGE_ME_OPERATOR_edge_bind_ip" ]
    [ "$(value_of "${ENV_DIR}/ops.env" EDGE_BIND_IP6)" = "CHANGE_ME_OPERATOR_edge_bind_ip6" ]
    [[ "$output" == *"ops.env: EDGE_BIND_IP6"* ]]
}

@test "the proof line's operator-pending counts every CHANGE_ME_OPERATOR_ key rendered" {
    # Derived, not hard-coded: Task 8 extends mail.env.tmpl and would break a
    # frozen number. What must hold is that the count the operator reads equals
    # the keys actually left unfilled on disk — an undercount is a key nobody
    # is told to fill.
    render
    [ "$status" -eq 0 ]
    local expected actual
    # `grep -c` over several files prints one count PER FILE; the total wanted
    # here is the number of matching lines across all five.
    # shellcheck disable=SC2126
    expected="$(grep -hE '^[A-Za-z_][A-Za-z0-9_]*=.*CHANGE_ME_OPERATOR_' "${ENV_DIR}"/*.env | wc -l)"
    expected="${expected//[[:space:]]/}"
    actual="$(printf '%s\n' "$output" | sed -n 's/.*operator-pending=\([0-9][0-9]*\).*/\1/p' | tail -n1)"
    [ "$expected" -gt 0 ]
    [ "$actual" = "$expected" ] || { echo "proof line says ${actual}, files hold ${expected}"; return 1; }
}

@test "hex32 groups render 64 hex characters and alnum32 groups 32 alnum characters" {
    render
    local v
    v="$(value_of "${ENV_DIR}/state.env" AUTH_SECRET)"
    [[ "$v" =~ ^[0-9a-f]{64}$ ]] || { echo "AUTH_SECRET=${v}"; return 1; }
    v="$(value_of "${ENV_DIR}/state.env" POSTGRES_PASSWORD)"
    [[ "$v" =~ ^[A-Za-z0-9]{32}$ ]] || { echo "POSTGRES_PASSWORD=${v}"; return 1; }
}

@test "keys sharing a sentinel group render the same value (OIDC alias equality)" {
    render
    [ "$(value_of "${ENV_DIR}/state.env" AUTH_KEYCLOAK_SECRET)" \
      = "$(value_of "${ENV_DIR}/state.env" GREMION_UI_OIDC_CLIENT_SECRET)" ]
    [ "$(value_of "${ENV_DIR}/state.env" KEYCLOAK_ADMIN_CLIENT_SECRET)" \
      = "$(value_of "${ENV_DIR}/state.env" GREMION_ADMIN_OIDC_CLIENT_SECRET)" ]
    [ -n "$(value_of "${ENV_DIR}/state.env" AUTH_KEYCLOAK_SECRET)" ]
}

@test "the reader password embedded in GREMION_PUBLIC_DB_URL matches PUBLIC_DB_PASSWORD" {
    render
    local pw url
    pw="$(value_of "${ENV_DIR}/state.env" PUBLIC_DB_PASSWORD)"
    url="$(value_of "${ENV_DIR}/state.env" GREMION_PUBLIC_DB_URL)"
    [ -n "$pw" ]
    [[ "$url" == *":${pw}@"* ]] || { echo "url=${url}"; return 1; }
}

@test "vendor, alert and platform SMTP passwords are three pairwise different secrets (TASK-015, TRD-251)" {
    # Rewritten from the R-E5a equality test: ONE platform_smtp value used to
    # authenticate Keycloak, the leaves and Alertmanager alike, so a leak from
    # any council-facing tier was the vendor's own sender. The split gives
    # system@ (vendor_smtp, mail.env only), alerts@ (alert_smtp, mail.env and
    # ops.env) and the transitional platform@ (platform_smtp, mail.env only since
    # M4) three generated values.
    render
    local vendor alert platform key
    vendor="$(value_of "${ENV_DIR}/mail.env" VENDOR_SMTP_PASSWORD)"
    alert="$(value_of "${ENV_DIR}/mail.env" ALERT_SMTP_PASSWORD)"
    platform="$(value_of "${ENV_DIR}/mail.env" PLATFORM_SMTP_PASSWORD)"
    key="$(value_of "${ENV_DIR}/mail.env" STALWART_API_KEY)"
    [ -n "$vendor" ]
    [ -n "$alert" ]
    [ -n "$platform" ]
    [ -n "$key" ]
    [ "$vendor" != "$alert" ]
    [ "$vendor" != "$platform" ]
    [ "$alert" != "$platform" ]
    # alerts@ is the one identity two projects share: provision-roles.sh sets
    # it from mail.env, Alertmanager authenticates with it from ops.env.
    [ "$(value_of "${ENV_DIR}/ops.env" ALERT_SMTP_PASSWORD)" = "$alert" ]
    # M4 (PLAN-mail-transport): the app tier holds no platform@ password any more.
    local app
    for app in app-blue.env app-green.env; do
        ! grep -q '^PLATFORM_SMTP_PASSWORD=' "${ENV_DIR}/${app}" || { echo "PLATFORM_SMTP_PASSWORD in ${app}"; return 1; }
        ! grep -qF -- "$platform" "${ENV_DIR}/${app}" || { echo "the platform@ value leaked into ${app}"; return 1; }
    done
    [ "$(value_of "${ENV_DIR}/ops.env" STALWART_API_KEY)" = "$key" ]
    # The vendor's own password lives in mail.env and nowhere else.
    local f
    for f in state.env app-blue.env app-green.env ops.env; do
        ! grep -q '^VENDOR_SMTP_PASSWORD=' "${ENV_DIR}/${f}" || { echo "VENDOR_SMTP_PASSWORD in ${f}"; return 1; }
        ! grep -qF -- "$vendor" "${ENV_DIR}/${f}" || { echo "the vendor value leaked into ${f}"; return 1; }
    done
    # Task 11's render-ops.sh reads ALERT_SMTP_PASSWORD from ops.env and
    # appends no copy of it (load_env would refuse the duplicate with exit 2).
    [ "$(grep -c '^ALERT_SMTP_PASSWORD=' "${ENV_DIR}/ops.env")" = 1 ]
}

@test "state.env carries no Stalwart credential and no SMTP password (no reader, TASK-015)" {
    render
    local k
    for k in STALWART_ADMIN_PASSWORD STALWART_API_KEY PLATFORM_SMTP_PASSWORD VENDOR_SMTP_PASSWORD ALERT_SMTP_PASSWORD; do
        ! grep -q "^${k}=" "${ENV_DIR}/state.env" || { echo "state.env declares ${k}"; return 1; }
    done
}

@test "ALERT_EMAIL_FROM is an operator item, never a shipped example address (TASK-015)" {
    render
    [ "$(value_of "${ENV_DIR}/ops.env" ALERT_EMAIL_FROM)" = "CHANGE_ME_OPERATOR_alert_email_from" ]
    [[ "$output" == *"ops.env: ALERT_EMAIL_FROM"* ]]
    [[ "$output" == *"ops.env: ALERT_SMTP_USER"* ]]
}

@test "two roots receive different secrets" {
    render
    local a b other
    a="$(value_of "${ENV_DIR}/state.env" AUTH_SECRET)"
    other="$(mktemp -d)"
    run "$INIT" --root "$other" --stack staging
    [ "$status" -eq 0 ]
    b="$(value_of "${other}/etc/env/state.env" AUTH_SECRET)"
    rm -rf "$other"
    [ -n "$a" ] && [ -n "$b" ] && [ "$a" != "$b" ]
}

# ---------------------------------------------------------------------------
# Overwrite refusal
# ---------------------------------------------------------------------------

@test "refuses to overwrite an existing env file (exit 2); --force replaces it" {
    render
    [ "$status" -eq 0 ]
    local first; first="$(value_of "${ENV_DIR}/state.env" AUTH_SECRET)"

    render
    [ "$status" -eq 2 ]
    [[ "$output" == *"refusing to overwrite"* ]]
    [[ "$output" == *"state.env"* ]]
    [ "$(value_of "${ENV_DIR}/state.env" AUTH_SECRET)" = "$first" ]

    render --force
    [ "$status" -eq 0 ]
    [ "$(value_of "${ENV_DIR}/state.env" AUTH_SECRET)" != "$first" ]
}

# ---------------------------------------------------------------------------
# Sentinel-grammar guards
# ---------------------------------------------------------------------------

@test "a longer sentinel group containing a shorter one is substituted correctly" {
    copy_host_src
    printf 'PROBE_SHORT=CHANGE_ME_GEN_hex32_pg\nPROBE_LONG=CHANGE_ME_GEN_hex32_pg_root\n' \
        >> "${COPY_TMPL}/state.env.tmpl"
    run "$COPY_INIT" --root "$GREMION_ROOT" --stack gremion
    [ "$status" -eq 0 ]
    local s l
    s="$(value_of "${ENV_DIR}/state.env" PROBE_SHORT)"
    l="$(value_of "${ENV_DIR}/state.env" PROBE_LONG)"
    [[ "$s" =~ ^[0-9a-f]{64}$ ]] || { echo "PROBE_SHORT=${s}"; return 1; }
    [[ "$l" =~ ^[0-9a-f]{64}$ ]] || { echo "PROBE_LONG=${l}"; return 1; }
    [ "$s" != "$l" ]
}

@test "exits 2 when one group is declared with two different kinds" {
    copy_host_src
    printf 'PROBE_A=CHANGE_ME_GEN_hex32_probe\nPROBE_B=CHANGE_ME_GEN_alnum32_probe\n' \
        >> "${COPY_TMPL}/state.env.tmpl"
    run "$COPY_INIT" --root "$GREMION_ROOT" --stack gremion
    [ "$status" -eq 2 ]
    [[ "$output" == *"probe"* ]]
    [[ "$output" == *"hex32"* ]]
    [[ "$output" == *"alnum32"* ]]
}

# ---------------------------------------------------------------------------
# Parity with the kernel .env.example, and the load_env gate
# ---------------------------------------------------------------------------

@test "state.env.tmpl declares every CHANGE_ME_ key of the kernel .env.example" {
    # Parity guard in the spirit of test/backup.bats: a secret key added to the
    # kernel's .env.example must not silently miss the host env contract, which
    # is how a service reaches production with an empty credential.
    local example="${KERNEL_ROOT}/.env.example"
    local tmpl="${HOST_SRC}/templates/env/state.env.tmpl"
    [[ -f "$example" && -f "$tmpl" ]]
    local keys key
    keys="$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=.*CHANGE_ME_' "$example" | sed 's/=.*//' | sort -u)"
    [[ -n "$keys" ]]
    for key in $keys; do
        grep -qE "^${key}=" "$tmpl" \
            || { echo "state.env.tmpl is missing kernel secret key: ${key}"; return 1; }
    done
}

@test "state.env.tmpl declares the seven secrets that ship empty in the kernel" {
    local tmpl="${HOST_SRC}/templates/env/state.env.tmpl"
    local key
    for key in AUTH_SECRET AUTH_KEYCLOAK_SECRET KEYCLOAK_ADMIN_CLIENT_SECRET \
               SYNAPSE_REGISTRATION_SHARED_SECRET SYNAPSE_ADMIN_TOKEN \
               HELIOS_SECRET_KEY HELIOS_KEYCLOAK_CLIENT_SECRET FINTS_PASSWORD_KEY; do
        grep -qE "^${key}=CHANGE_ME_GEN_" "$tmpl" \
            || { echo "not covered by a generated sentinel: ${key}"; return 1; }
    done
}

@test "a freshly rendered state.env loads only with ALLOW_SENTINELS=1" {
    render
    run bash -c 'set -euo pipefail; . "$0"; load_env "$1"' \
        "${HOST_SRC}/lib/common.sh" "${ENV_DIR}/state.env"
    [ "$status" -eq 2 ]
    [[ "$output" == *"CHANGE_ME_OPERATOR_"* ]]

    run bash -c 'set -euo pipefail; . "$0"; ALLOW_SENTINELS=1 load_env "$1"; echo "STACK=$STACK"' \
        "${HOST_SRC}/lib/common.sh" "${ENV_DIR}/state.env"
    [ "$status" -eq 0 ]
    [[ "$output" == *"STACK=gremion"* ]]
}

@test "rendered files carry mode 600 when the filesystem carries modes" {
    render
    if ! fs_carries_modes "$ENV_DIR"; then
        skip "filesystem does not carry POSIX modes (proven on the host instead)"
    fi
    local f
    for f in state.env app-blue.env app-green.env mail.env ops.env; do
        [ "$(stat -c '%a' "${ENV_DIR}/${f}")" = "600" ] \
            || { echo "${f} is $(stat -c '%a' "${ENV_DIR}/${f}"), not 600"; return 1; }
    done
    [ "$(stat -c '%a' "${GREMION_ROOT}/etc")" = "700" ]
}

@test "ensure_layout locks down every child directory of etc/, etc/edge included" {
    # Observed as what the program TRIED to do, so the guard is real on a
    # filesystem that does not carry modes too. etc/edge holds the rendered
    # Traefik dynamic configuration and the ACME account key; 0700 on etc/ alone
    # does not protect it once a later task installs a service user.
    local real_chmod
    real_chmod="$(command -v chmod)"
    shim chmod "exec ${real_chmod} \"\$@\""
    run "$INIT" --root "$GREMION_ROOT" --stack gremion
    [ "$status" -eq 0 ]
    assert_recorded chmod "${GREMION_ROOT}/etc/edge"
    assert_recorded chmod "${GREMION_ROOT}/etc/secrets"
    assert_recorded chmod "${GREMION_ROOT}/etc/env"
}

@test "every child directory of etc/ carries 700 when the filesystem carries modes" {
    render
    [ "$status" -eq 0 ]
    if ! fs_carries_modes "$ENV_DIR"; then
        skip "filesystem does not carry POSIX modes (proven on the host instead)"
    fi
    local d
    for d in "${GREMION_ROOT}/etc"/*/; do
        [[ -d "$d" ]] || continue
        [ "$(stat -c '%a' "${d%/}")" = "700" ] \
            || { echo "${d} is $(stat -c '%a' "${d%/}"), not 700"; return 1; }
    done
}

# ---------------------------------------------------------------------------
# The pilot's services: secrets, the pilot tenant host, module profiles, host build
# (docs/ops/pilot-services.md). Every secret is generated here and never committed.
# ---------------------------------------------------------------------------

@test "pilot: the service secrets are generated (alnum32 and hex32), and one value per group across state and both colours" {
    render
    [ "$status" -eq 0 ]
    local f k v
    for k in NEXTCLOUD_DB_PASSWORD NEXTCLOUD_ADMIN_PASSWORD REDIS_PASSWORD LIVEKIT_API_KEY LIVEKIT_API_SECRET; do
        v="$(value_of "${ENV_DIR}/state.env" "$k")"
        [[ "$v" =~ ^[A-Za-z0-9]{32}$ ]] || { echo "state.env ${k} is not 32 alnum"; return 1; }
    done
    for f in app-blue.env app-green.env; do
        for k in NEXTCLOUD_ADMIN_PASSWORD LIVEKIT_API_KEY LIVEKIT_API_SECRET; do
            [ "$(value_of "${ENV_DIR}/${f}" "$k")" = "$(value_of "${ENV_DIR}/state.env" "$k")" ] \
                || { echo "${f} ${k} differs from state.env"; return 1; }
        done
        for k in INTERNAL_CALENDAR_SECRET INTERNAL_CONTENT_SECRET INTERNAL_NEWSLETTER_SECRET; do
            [[ "$(value_of "${ENV_DIR}/${f}" "$k")" =~ ^[0-9a-f]{64}$ ]] || { echo "${f} ${k} is not 64 hex"; return 1; }
        done
        # the leaves' database servers are the state tier's: the same password in both files
        for k in CALENDAR_PG_PASSWORD CONTENT_PG_PASSWORD NEWSLETTER_PG_PASSWORD; do
            v="$(value_of "${ENV_DIR}/${f}" "$k")"
            [[ "$v" =~ ^[A-Za-z0-9]{32}$ ]] || { echo "${f} ${k} is not 32 alnum"; return 1; }
            [ "$v" = "$(value_of "${ENV_DIR}/state.env" "$k")" ] || { echo "${f} ${k} differs from state.env"; return 1; }
        done
    done
    # the three leaf secrets are three different values, and the same in both colours
    [ "$(value_of "${ENV_DIR}/app-blue.env" INTERNAL_CALENDAR_SECRET)" = "$(value_of "${ENV_DIR}/app-green.env" INTERNAL_CALENDAR_SECRET)" ]
    [ "$(value_of "${ENV_DIR}/app-blue.env" INTERNAL_CALENDAR_SECRET)" != "$(value_of "${ENV_DIR}/app-blue.env" INTERNAL_CONTENT_SECRET)" ]
    [ "$(value_of "${ENV_DIR}/app-blue.env" INTERNAL_CONTENT_SECRET)" != "$(value_of "${ENV_DIR}/app-blue.env" INTERNAL_NEWSLETTER_SECRET)" ]
    # no secret of the state tier's own (redis, nextcloud database) reaches the app tier
    for f in app-blue.env app-green.env; do
        ! grep -qE '^(REDIS_PASSWORD|NEXTCLOUD_DB_PASSWORD)=' "${ENV_DIR}/${f}" || { echo "${f} carries a state-only secret"; return 1; }
    done
}

@test "pilot: PILOT_TENANT_HOST is an operator item in state.env and both colours, listed on stdout, never a default" {
    render
    [ "$status" -eq 0 ]
    local f
    for f in state.env app-blue.env app-green.env; do
        [ "$(value_of "${ENV_DIR}/${f}" PILOT_TENANT_HOST)" = "CHANGE_ME_OPERATOR_pilot_tenant_host" ] \
            || { echo "${f}: PILOT_TENANT_HOST is not operator-pending"; return 1; }
        [[ "$output" == *"${f}: PILOT_TENANT_HOST"* ]] || { echo "${f}: PILOT_TENANT_HOST not listed"; return 1; }
    done
}

@test "pilot: SYNAPSE_ADMIN_TOKEN is a placeholder the wire step replaces, and the template says so" {
    # bootstrap.sh prints the bot's REAL access token: a generated value can never be it.
    local tmpl="${HOST_SRC}/templates/env/state.env.tmpl"
    grep -B6 '^SYNAPSE_ADMIN_TOKEN=' "$tmpl" | grep -q 'gremion-services wire'
    grep -B6 '^SYNAPSE_ADMIN_TOKEN=' "${HOST_SRC}/templates/env/app.env.tmpl" | grep -q 'gremion-services wire'
}

@test "the copy the cd stage installs into <root>/bin finds the templates and the module profile map in the live release (it has no tree beside it)" {
    # <root>/bin and <root>/lib hold only the programs; the data files belong to the release under <root>/current
    mkdir -p "${GREMION_ROOT}/bin" "${GREMION_ROOT}/lib" "${GREMION_ROOT}/current/infra"
    cp "$INIT" "${GREMION_ROOT}/bin/gremion-init-secrets"
    cp "${HOST_SRC}/lib/common.sh" "${GREMION_ROOT}/lib/common.sh"
    cp -r "$HOST_SRC" "${GREMION_ROOT}/current/infra/host"
    run "${GREMION_ROOT}/bin/gremion-init-secrets" --root "$GREMION_ROOT" --stack gremion
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ -s "${ENV_DIR}/state.env" ]
    [[ "$(value_of "${ENV_DIR}/state.env" COMPOSE_PROFILES)" == production* ]]
    # with no release current either, it still refuses by naming what is missing
    rm -rf "${GREMION_ROOT}/current" "$ENV_DIR"
    run "${GREMION_ROOT}/bin/gremion-init-secrets" --root "$GREMION_ROOT" --stack gremion
    [ "$status" -eq 2 ]
    [[ "$output" == *"template directory not found"* ]]
}

@test "profiles: COMPOSE_PROFILES is rendered from module-profiles.json into state.env and both colours, and nowhere else" {
    render
    [ "$status" -eq 0 ]
    local want="production,board,calendar,collabora,content,handover,newsletter,nextcloud,video" f
    for f in state.env app-blue.env app-green.env; do
        [ "$(value_of "${ENV_DIR}/${f}" COMPOSE_PROFILES)" = "$want" ] \
            || { echo "${f}: COMPOSE_PROFILES is $(value_of "${ENV_DIR}/${f}" COMPOSE_PROFILES), want ${want}"; return 1; }
    done
    # mail.env and ops.env name no profile list this render writes
    for f in mail.env ops.env; do
        [ "$(grep -c '^COMPOSE_PROFILES=production,' "${ENV_DIR}/${f}" || true)" = 0 ]
    done
    # the templates keep the bare `production`: profile names live in ONE place
    grep -q '^COMPOSE_PROFILES=production$' "${HOST_SRC}/templates/env/state.env.tmpl"
    grep -q '^COMPOSE_PROFILES=production$' "${HOST_SRC}/templates/env/app.env.tmpl"
}

@test "profiles: no off-module profile is rendered and the post-realm one (messaging) is not, finance and vault stay off, board is rendered" {
    render
    [ "$status" -eq 0 ]
    local f p
    for f in state.env app-blue.env app-green.env; do
        for p in messaging finance vault elections dev migrate tenant-create kernel-api-migrate; do
            [[ ",$(value_of "${ENV_DIR}/${f}" COMPOSE_PROFILES)," != *",${p},"* ]] || { echo "${f} renders profile ${p}"; return 1; }
        done
        [[ ",$(value_of "${ENV_DIR}/${f}" COMPOSE_PROFILES)," == *",board,"* ]] || { echo "${f} does not render the board profile"; return 1; }
    done
}

@test "profiles: a pilot module with a profile the compose files do not know is refused before anything is written (exit 1)" {
    copy_host_src
    # a module's own profile list only: the knownProfiles list keeps the real name
    sed -i '/"profiles":/s/"nextcloud"/"nextclod"/' "${GREMION_ROOT}/host-src/module-profiles.json"
    run "$COPY_INIT" --root "$GREMION_ROOT" --stack gremion
    [ "$status" -ne 0 ]
    [[ "$output" == *"nextclod"* ]]
    [[ ! -f "${ENV_DIR}/state.env" ]]
}

@test "host build: --host-build renders COMPOSE_FILE without the two release pins layers; the default keeps them" {
    render
    [ "$status" -eq 0 ]
    [ "$(value_of "${ENV_DIR}/state.env" COMPOSE_FILE)" = "docker-compose.yml:docker-compose.prod.yml:docker-compose.state-pins.yml" ]
    [ "$(value_of "${ENV_DIR}/app-blue.env" COMPOSE_FILE)" = "docker-compose.app.yml:docker-compose.pins.yml" ]
    run "$INIT" --root "$GREMION_ROOT" --stack gremion --force --host-build
    [ "$status" -eq 0 ]
    local f
    [ "$(value_of "${ENV_DIR}/state.env" COMPOSE_FILE)" = "docker-compose.yml:docker-compose.prod.yml" ]
    for f in app-blue.env app-green.env; do
        [ "$(value_of "${ENV_DIR}/${f}" COMPOSE_FILE)" = "docker-compose.app.yml" ] || { echo "${f}: $(value_of "${ENV_DIR}/${f}" COMPOSE_FILE)"; return 1; }
    done
    # the profiles are rendered the same way in a host build
    [ "$(value_of "${ENV_DIR}/state.env" COMPOSE_PROFILES)" = "production,board,calendar,collabora,content,handover,newsletter,nextcloud,video" ]
}
