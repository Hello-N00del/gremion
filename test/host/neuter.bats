#!/usr/bin/env bats
# Unit tests for infra/host/bin/gremion-neuter.
# No real docker: every docker call goes through the recording shim of
# test/host/test_helper/host.bash.

load 'test_helper/host'

KERNEL_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../.." && pwd)"
NEUTER="${KERNEL_ROOT}/infra/host/bin/gremion-neuter"

setup() {
    setup_host_root
    write_state_env
    write_app_env
    write_release_tree
    # What the env files hold before the program runs: a refused address must leave exactly this.
    ENV_FILES_BEFORE="$(sha256sum <"${GREMION_ROOT}/etc/env/state.env"; sha256sum <"${GREMION_ROOT}/etc/env/app-blue.env")"
    # Every test runs from a cwd that carries NO docker-compose.yml. The bats
    # runner's own cwd is the kernel repo root, which DOES carry one, and that
    # is exactly what hid the cwd dependency of the recreate call from this
    # suite: compose resolves the RELATIVE COMPOSE_FILE the rendered env files
    # ship against its OWN cwd, so a call made from the caller's cwd quietly
    # used whatever composition happened to sit there. '/' is used rather than a
    # directory under $GREMION_ROOT so teardown never removes the cwd.
    cd /
}

teardown() {
    teardown_host_root
}

# A state env with one live mail host, one token and one webhook.
write_state_env() {
    cat >"${GREMION_ROOT}/etc/env/state.env" <<'EOF'
STACK=stg
COMPOSE_PROJECT_NAME=stg-state
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
PLATFORM_DOMAIN=example.org
TRAEFIK_CERT_RESOLVER=
POSTGRES_USER=postgres
CONTROL_DB_NAME=control
KEYCLOAK_ADMIN=admin
KEYCLOAK_ADMIN_PASSWORD=unit-test-kc-password
KEYCLOAK_SMTP_HOST=mail.example.org
KEYCLOAK_SMTP_PORT=587
NEXTCLOUD_MAIL_RELAY=smtp://mail.example.org:465
INSTAGRAM_ACCESS_TOKEN=IGQVJreal
ALERT_WEBHOOK_URL=https://hooks.example.org/abc
EMAIL_HOST_PASSWORD=hunter2
EOF
    chmod 600 "${GREMION_ROOT}/etc/env/state.env"
}

write_app_env() {
    cat >"${GREMION_ROOT}/etc/env/app-blue.env" <<'EOF'
STACK=stg
COLOUR=blue
COMPOSE_PROJECT_NAME=stg-app-blue
COMPOSE_FILE=docker-compose.app.yml:docker-compose.pins.yml
SMTP_HOST=mail.example.org
SMTP_PORT=587
EOF
    chmod 600 "${GREMION_ROOT}/etc/env/app-blue.env"
    echo none >"${GREMION_ROOT}/runtime/active-colour"
}

# A release tree carrying the compositions the rendered env files name by
# RELATIVE path (infra/host/templates/env/state.env.tmpl ships
# COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml). Each file carries a
# marker so a test can tell WHICH docker-compose.yml compose actually resolved.
write_release_tree() {
    mkdir -p "${GREMION_ROOT}/current"
    echo '# marker=release'      >"${GREMION_ROOT}/current/docker-compose.yml"
    echo '# marker=release-prod' >"${GREMION_ROOT}/current/docker-compose.prod.yml"
    echo '# marker=release-app'  >"${GREMION_ROOT}/current/docker-compose.app.yml"
    echo '# marker=release-pins' >"${GREMION_ROOT}/current/docker-compose.pins.yml"
}

# A docker shim with nothing live: exercises the argument and file paths.
shim_docker_empty() {
    shim docker '
args="$*"
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*)    echo "cid1 stg-state postgres"; exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "exec cid1 env") echo "PATH=/usr/bin"; echo "POSTGRES_USER=postgres"; exit 0 ;;
  *"ps -q postgres"*) echo cid1 ; exit 0 ;;
  *to_regclass*) echo f; exit 0 ;;
  *) exit 0 ;;
esac'
}

@test "gremion-neuter exists and is executable" {
    [ -x "$NEUTER" ]
}

@test "gremion-neuter is strict-mode bash sourcing the host common library" {
    grep -q '^#!/usr/bin/env bash$' "$NEUTER"
    grep -q '^set -euo pipefail$' "$NEUTER"
    grep -q '\. "\$SCRIPT_DIR/\.\./lib/common\.sh"' "$NEUTER"
}

# Task 14's guard requires the bare directive on its own line, with no
# 'disable=' suffix. Assert it here so the guard cannot be the first to find out.
@test "gremion-neuter carries the shellcheck source directive" {
    grep -q '^# shellcheck source=\.\./lib/common\.sh$' "$NEUTER"
}

@test "gremion-neuter uses no forbidden compose flag" {
    run grep -nE 'docker compose (-f|-p|--profile| [^-])' "$NEUTER"
    [ "$status" -ne 0 ]
    grep -q 'docker compose --env-file' "$NEUTER"
}

@test "gremion-neuter without --stack exits 2 with usage" {
    run "$NEUTER"
    [ "$status" -eq 2 ]
    [[ "$output" == *"usage: gremion-neuter --stack S"* ]]
    # the release tree every compose call is made from is operator-visible
    [[ "$output" == *"--release DIR"* ]]
}

# The sink port and its limits are part of the usage text: the environment names that are read
# (NULL_SINK_HOST, NULL_SINK_PORT, NULL_SINK_IMAGE) and what a refused address is.
@test "gremion-neuter usage names the sink environment and the limits of a sink host and port" {
    run "$NEUTER" --help
    [ "$status" -eq 2 ]
    [[ "$output" == *"NULL_SINK_HOST"* ]]
    [[ "$output" == *"NULL_SINK_PORT"* ]]
    [[ "$output" == *"NULL_SINK_IMAGE"* ]]
    [[ "$output" == *"253 characters"* ]]
    [[ "$output" == *"1 to 65535"* ]]
}

@test "gremion-neuter refuses a --stack that does not match STACK in state.env" {
    shim_docker_empty
    run "$NEUTER" --stack other
    [ "$status" -eq 2 ]
    [[ "$output" == *"--stack other does not match STACK=stg"* ]]
}

# The sink address reaches SQL text, a JSON document, env files and a docker
# network alias, so it is checked as an address before any of them is touched:
# a host name or address (letters, digits, dots, hyphens) and a port of 1 to 65535.
# A refusal names the offending value, exits 2 and leaves the instance as it was.
assert_sink_refused() {
    local what="$1" after
    [ "$status" -eq 2 ]
    [[ "$output" == *"${what}"* ]]
    # compared with the hashes taken in setup, before the program ran
    after="$(sha256sum <"${GREMION_ROOT}/etc/env/state.env"; sha256sum <"${GREMION_ROOT}/etc/env/app-blue.env")"
    [ "$ENV_FILES_BEFORE" = "$after" ]
    refute_recorded docker ""
}

@test "gremion-neuter refuses a null sink host that carries SQL or shell syntax" {
    shim_docker_empty
    local bad
    for bad in "x'; DROP TABLE tenant; --" 'a b' 'sink$(id)' 'sink"x' 'sink;x' 'sink/x' 'sink:25' '-sink' 'sink-' '.sink' 'sink.' 'a..b' ''; do
        run "$NEUTER" --stack stg --null-sink-host "$bad"
        assert_sink_refused "null sink host"
    done
}

@test "gremion-neuter refuses a null sink host longer than a DNS name" {
    shim_docker_empty
    # Five valid labels of 63 characters: 319 characters in all, so only the length limit of the
    # whole name can refuse it (one label of 254 letters would fail the 63 limit of a label first).
    local label long
    label="$(printf 'a%.0s' $(seq 1 63))"
    long="${label}.${label}.${label}.${label}.${label}"
    run "$NEUTER" --stack stg --null-sink-host "$long"
    assert_sink_refused "null sink host"
    # a single label over its limit is refused too
    run "$NEUTER" --stack stg --null-sink-host "${label}a"
    assert_sink_refused "null sink host"
}

@test "gremion-neuter accepts a null sink host of exactly 253 characters made of valid labels" {
    local label long
    label="$(printf 'a%.0s' $(seq 1 63))"
    # 63 + 1 + 63 + 1 + 63 + 1 + 61 = 253
    long="${label}.${label}.${label}.$(printf 'a%.0s' $(seq 1 61))"
    [ "${#long}" -eq 253 ]
    shim_docker_empty
    run "$NEUTER" --stack stg --null-sink-host "$long"
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    assert_recorded docker "--network-alias ${long}"
}

@test "gremion-neuter refuses a NULL_SINK_HOST from the environment that is not a host name" {
    shim_docker_empty
    NULL_SINK_HOST="x'; DROP TABLE tenant; --" run "$NEUTER" --stack stg
    assert_sink_refused "null sink host"
}

@test "gremion-neuter refuses a null sink port outside 1 to 65535" {
    shim_docker_empty
    local bad
    for bad in 0 65536 99999 1234567 abc '1025; x' '-1' '01025' '10 25' "1'"; do
        NULL_SINK_PORT="$bad" run "$NEUTER" --stack stg
        assert_sink_refused "null sink port"
    done
}

@test "gremion-neuter refuses a bad null sink port before it rewrites the env files" {
    shim_docker_empty
    NULL_SINK_PORT=70000 run "$NEUTER" --stack stg
    assert_sink_refused "null sink port"
    grep -q '^KEYCLOAK_SMTP_HOST=mail.example.org$' "${GREMION_ROOT}/etc/env/state.env"
}

@test "gremion-neuter accepts a dotted host name and the edge ports of the sink" {
    local port
    for port in 1 2525 65535; do
        rm -f "${GREMION_ROOT}/runtime/.sink-started"; : >"$SHIM_LOG"
        shim_docker_empty
        NULL_SINK_PORT="$port" run "$NEUTER" --stack stg --null-sink-host sink-1.example.org
        [ "$status" -eq 0 ]
        assert_recorded docker "--network-alias sink-1.example.org"
    done
    rm -f "${GREMION_ROOT}/runtime/.sink-started"; : >"$SHIM_LOG"
    shim_docker_empty
    run "$NEUTER" --stack stg --null-sink-host 10.20.30.40
    [ "$status" -eq 0 ]
    assert_recorded docker "--network-alias 10.20.30.40"
}

@test "gremion-neuter refuses to run while a mail container is up" {
    shim docker '
args="$*"
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) echo "stg-mail stg-mail-stalwart-1"; exit 0 ;;
  *) exit 0 ;;
esac'
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"refusing to neuter while the mail project is up"* ]]
}

@test "gremion-neuter rewrites every SMTP host, token and webhook in every env file" {
    shim_docker_empty
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    grep -q '^KEYCLOAK_SMTP_HOST=null-sink$'   "${GREMION_ROOT}/etc/env/state.env"
    grep -q '^KEYCLOAK_SMTP_PORT=1025$'        "${GREMION_ROOT}/etc/env/state.env"
    grep -q '^NEXTCLOUD_MAIL_RELAY=null-sink$' "${GREMION_ROOT}/etc/env/state.env"
    grep -q '^INSTAGRAM_ACCESS_TOKEN=$'        "${GREMION_ROOT}/etc/env/state.env"
    grep -q '^ALERT_WEBHOOK_URL=$'             "${GREMION_ROOT}/etc/env/state.env"
    grep -q '^EMAIL_HOST_PASSWORD=$'           "${GREMION_ROOT}/etc/env/state.env"
    grep -q '^SMTP_HOST=null-sink$'            "${GREMION_ROOT}/etc/env/app-blue.env"
    # non-mail keys are untouched
    grep -q '^PLATFORM_DOMAIN=example.org$'    "${GREMION_ROOT}/etc/env/state.env"
    grep -q '^POSTGRES_USER=postgres$'         "${GREMION_ROOT}/etc/env/state.env"
}

@test "gremion-neuter blanks the vendor mail credentials and keeps STALWART_IMAGE (TASK-015)" {
    # The vendor's own mail credentials are live secrets of the PRODUCTION
    # sender: a restored instance must not hold them. SMTP_PASSWORD matched
    # exactly, so ALERT_SMTP_PASSWORD survived a neuter unchanged.
    shim_docker_empty
    cat >"${GREMION_ROOT}/etc/env/ops.env" <<'EOF'
STACK=stg
ALERT_SMTP_USER=alerts@example.org
ALERT_SMTP_PASSWORD=live-alert-password
STALWART_API_KEY=live-api-key
EOF
    cat >"${GREMION_ROOT}/etc/env/mail.env" <<'EOF'
STACK=stg
STALWART_IMAGE=docker.io/stalwartlabs/stalwart@sha256:1111111111111111111111111111111111111111111111111111111111111111
STALWART_ADMIN_PASSWORD=live-admin-password
STALWART_API_KEY=live-api-key
VENDOR_SMTP_PASSWORD=live-vendor-password
ALERT_SMTP_PASSWORD=live-alert-password
PLATFORM_SMTP_PASSWORD=live-platform-password
ROLES_IMAP_PASSWORD=live-roles-password
EOF
    chmod 600 "${GREMION_ROOT}/etc/env/ops.env" "${GREMION_ROOT}/etc/env/mail.env"
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local k
    # roles@ holds the login role too (it can submit as any of its thirteen
    # aliases), so its password is a live sending credential (review B2).
    for k in STALWART_ADMIN_PASSWORD STALWART_API_KEY VENDOR_SMTP_PASSWORD ALERT_SMTP_PASSWORD PLATFORM_SMTP_PASSWORD ROLES_IMAP_PASSWORD; do
        grep -q "^${k}=$" "${GREMION_ROOT}/etc/env/mail.env" || { echo "mail.env ${k} not blanked"; return 1; }
    done
    grep -q '^ALERT_SMTP_PASSWORD=$' "${GREMION_ROOT}/etc/env/ops.env" || { echo "ops.env ALERT_SMTP_PASSWORD survived"; return 1; }
    grep -q '^STALWART_API_KEY=$' "${GREMION_ROOT}/etc/env/ops.env" || { echo "ops.env STALWART_API_KEY survived"; return 1; }
    # a looser regex would also blank the image pin
    grep -q '^STALWART_IMAGE=docker.io/stalwartlabs/stalwart@sha256:1111111111111111111111111111111111111111111111111111111111111111$' \
        "${GREMION_ROOT}/etc/env/mail.env" || { echo "STALWART_IMAGE was rewritten"; return 1; }
    grep -q '^ALERT_SMTP_USER=alerts@example.org$' "${GREMION_ROOT}/etc/env/ops.env"
}

@test "gremion-neuter blanks the relay credential and empties its secret file (mail-transport review 1)" {
    # In relay mode the vendor's mail credential is the Workspace app password
    # behind RELAY_SMTP_PASSWORD_REF. The ref is blanked in every env file (no
    # render or realm-smtp can read it any more), the secret FILE it named is
    # emptied (a restored copy must not hold the live password), and the user
    # is blanked with it so the neutered config stays coherent: user + empty
    # ref would be refused by gremion-mail, user + ref both empty is the
    # unauthenticated hand-over to the null sink.
    shim_docker_empty
    mkdir -p "${GREMION_ROOT}/etc/secrets/mail"
    printf '%s\n' live-relay-app-password >"${GREMION_ROOT}/etc/secrets/mail/relay-password"
    chmod 600 "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    # render-ops copies the relay (= alert) password into the ops secret dir
    mkdir -p "${GREMION_ROOT}/etc/secrets/ops"
    printf 'live-relay-app-password\n' >"${GREMION_ROOT}/etc/secrets/ops/smtp-password"
    chmod 600 "${GREMION_ROOT}/etc/secrets/ops/smtp-password"
    cat >"${GREMION_ROOT}/etc/env/mail.env" <<'EOF2'
STACK=stg
MAIL_TRANSPORT=relay
RELAY_SMTP_HOST=smtp-relay.example.net
RELAY_SMTP_PORT=587
RELAY_SMTP_USER=relay-user@example.org
RELAY_SMTP_PASSWORD_REF=secret:mail/relay-password
EOF2
    cat >"${GREMION_ROOT}/etc/env/ops.env" <<'EOF2'
STACK=stg
RELAY_SMTP_HOST=smtp-relay.example.net
RELAY_SMTP_USER=relay-user@example.org
RELAY_SMTP_PASSWORD_REF=secret:mail/relay-password
EOF2
    chmod 600 "${GREMION_ROOT}/etc/env/ops.env" "${GREMION_ROOT}/etc/env/mail.env"
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local f k
    for f in mail.env ops.env; do
        for k in RELAY_SMTP_PASSWORD_REF RELAY_SMTP_USER; do
            grep -q "^${k}=$" "${GREMION_ROOT}/etc/env/${f}" || { echo "${f} ${k} survived"; return 1; }
        done
        grep -q '^RELAY_SMTP_HOST=null-sink$' "${GREMION_ROOT}/etc/env/${f}" || { echo "${f} RELAY_SMTP_HOST not sunk"; return 1; }
    done
    # post-condition on the secret file itself: present or not, it holds no password
    [ ! -s "${GREMION_ROOT}/etc/secrets/mail/relay-password" ] || { echo "relay password file still has content"; return 1; }
    ! grep -rq live-relay-app-password "${GREMION_ROOT}/etc"
}

@test "gremion-neuter leaves a relay password file outside etc/secrets alone and says so" {
    shim_docker_empty
    local outside="${GREMION_ROOT}/elsewhere-relay-pw"
    printf '%s
' operator-owned >"$outside"
    chmod 600 "$outside"
    cat >"${GREMION_ROOT}/etc/env/mail.env" <<EOF2
STACK=stg
MAIL_TRANSPORT=relay
RELAY_SMTP_HOST=smtp-relay.example.net
RELAY_SMTP_USER=relay-user@example.org
RELAY_SMTP_PASSWORD_REF=file:${outside}
EOF2
    chmod 600 "${GREMION_ROOT}/etc/env/mail.env"
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    grep -q '^RELAY_SMTP_PASSWORD_REF=$' "${GREMION_ROOT}/etc/env/mail.env"
    [ -s "$outside" ]
    [[ "$output" == *"outside ${GREMION_ROOT}/etc/secrets"* ]]
}

# `gremion-services wire` (step 6c) keeps a THIRD copy of the relay password in the
# tenant secrets directory (relay-smtp-password): a restored instance must not keep
# it at rest either, whether the directory is the default or the one the app env names.
@test "gremion-neuter empties the relay password copy in the default tenant secrets directory" {
    shim_docker_empty
    local tsd="${GREMION_ROOT}/etc/secrets/tenants"
    mkdir -p "$tsd"
    printf '%s' live-relay-app-password >"${tsd}/relay-smtp-password"
    chmod 600 "${tsd}/relay-smtp-password"
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ ! -s "${tsd}/relay-smtp-password" ] || { echo "the tenants relay password copy still has content"; return 1; }
    if grep -rq live-relay-app-password "${GREMION_ROOT}/etc"; then echo "the live password is still on disk"; return 1; fi
}

@test "gremion-neuter empties the relay password copy in the tenant secrets directory the app env names" {
    shim_docker_empty
    local tsd="${GREMION_ROOT}/etc/secrets/customers"
    mkdir -p "$tsd"
    printf '%s' live-relay-app-password >"${tsd}/relay-smtp-password"
    chmod 600 "${tsd}/relay-smtp-password"
    printf 'TENANT_SECRETS_DIR=%s\n' "$tsd" >>"${GREMION_ROOT}/etc/env/app-blue.env"
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ ! -s "${tsd}/relay-smtp-password" ] || { echo "the named tenants relay password copy still has content"; return 1; }
    if grep -rq live-relay-app-password "${GREMION_ROOT}/etc"; then echo "the live password is still on disk"; return 1; fi
}

@test "gremion-neuter leaves a relay password copy in a tenant secrets directory outside etc/secrets alone and says so" {
    shim_docker_empty
    local tsd="${GREMION_ROOT}/elsewhere-tenants"
    mkdir -p "$tsd"
    printf '%s' operator-owned >"${tsd}/relay-smtp-password"
    chmod 600 "${tsd}/relay-smtp-password"
    printf 'TENANT_SECRETS_DIR=%s\n' "$tsd" >>"${GREMION_ROOT}/etc/env/app-blue.env"
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ -s "${tsd}/relay-smtp-password" ]
    [[ "$output" == *"outside ${GREMION_ROOT}/etc/secrets"* ]]
}

@test "gremion-neuter finds keycloak by its compose labels and logs in at /auth (TASK-015)" {
    shim_docker_empty
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    assert_recorded docker 'label=com.docker.compose.service=keycloak'
    refute_recorded docker 'inspect stg-state-keycloak'
    ! grep -qF 'unit-test-kc-password' "$SHIM_LOG" || { echo "kc admin password on a docker argv"; return 1; }
}

@test "gremion-neuter starts the null sink on the state network with the alias" {
    shim_docker_empty
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    assert_recorded docker "run -d --name stg-null-sink"
    assert_recorded docker "--network stg_state"
    assert_recorded docker "--network-alias null-sink"
}

# A shim with one live ui container and a postgres container: the full path
# through recreate → configs → rows → assert. Every `inspect -f {{.State.Running}}`
# of a service container answers `true`, so wait_running never spins.
shim_docker_live() {
    cat >"${GREMION_ROOT}/runtime/.ui-env" <<'EOF'
PATH=/usr/bin
SMTP_HOST=mail.example.org
INSTAGRAM_ACCESS_TOKEN=IGQVJreal
EOF
    shim docker '
args="$*"
clean="$GREMION_ROOT/runtime/.cleaned"
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*)
      echo "cid-ui stg-app-blue gremion-ui"
      echo "cid-pg stg-state postgres"
      exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "inspect -f {{.State.Running}} cid-ui") echo true; exit 0 ;;
  "exec cid-ui env")
      if [ -f "$clean" ]; then echo "PATH=/usr/bin"; echo "SMTP_HOST=null-sink"; echo "INSTAGRAM_ACCESS_TOKEN="; exit 0; fi
      cat "$GREMION_ROOT/runtime/.ui-env"; exit 0 ;;
  "exec cid-pg env") echo "PATH=/usr/bin"; exit 0 ;;
  *"up -d --force-recreate"*)
      # Modelled on the real compose (v5.5.1, verified on this box): the
      # RELATIVE COMPOSE_FILE of the rendered env files is resolved against
      # compose own cwd, so from a cwd without that file the recreate exits 1
      # and recreates nothing, and from a cwd holding a DIFFERENT one it would
      # recreate from the wrong composition under the right project name. The
      # shim records the cwd and the marker of the file it resolved.
      if [ ! -f docker-compose.yml ]; then
        echo "compose file \"docker-compose.yml\" set by COMPOSE_FILE environment variable is invalid: stat docker-compose.yml: cannot find the file" >&2
        exit 1
      fi
      echo "$PWD $(sed -n "s/^# marker=//p" docker-compose.yml)" \
        >>"$GREMION_ROOT/runtime/.recreate-cwd"
      : >"$clean"; exit 0 ;;
  *"ps -q gremion-ui"*) echo cid-ui; exit 0 ;;
  *"ps -q postgres"*)   echo cid-pg; exit 0 ;;
  *"node -"*) cat >/dev/null; echo "changed=2 live=0"; exit 0 ;;
  *to_regclass*) echo t; exit 0 ;;
  # the rewrite asks the server for its own row count and gets it: this
  # fixture has no tenant row carrying a live host, so the answer is 0.
  *"UPDATE tenant"*) echo 0; exit 0 ;;
  *"SELECT count(*) FROM tenant"*) echo 0; exit 0 ;;
  *) exit 0 ;;
esac'
}

# A shim whose minio-mc image ships no `env` binary.
shim_docker_exempt() {
    shim docker '
args="$*"
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*)
      echo "cid-mc stg-state minio-mc"
      echo "cid-pg stg-state postgres"
      exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "exec cid-mc env") echo "exec: env: not found" >&2; exit 127 ;;
  *Config.Env*cid-mc) echo "PATH=/usr/bin"; echo "MC_HOST_local=http://minio:9000"; exit 0 ;;
  "exec cid-pg env") echo "PATH=/usr/bin"; exit 0 ;;
  *"ps -q postgres"*) echo cid-pg; exit 0 ;;
  *to_regclass*) echo f; exit 0 ;;
  *) exit 0 ;;
esac'
}

@test "gremion-neuter recreates only the services whose running env was live" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    shim_docker_live
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    assert_recorded docker "--env-file ${GREMION_ROOT}/etc/env/app-blue.env up -d --force-recreate gremion-ui"
    run grep -c "force-recreate" "$SHIM_LOG"
    [ "$output" -eq 1 ]
}

@test "gremion-neuter rewrites the restored tenant config files through gremion-ui" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    shim_docker_live
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    assert_recorded docker "-e NEUTER_SINK_HOST=null-sink"
    assert_recorded docker "cid-ui node -"
    [[ "$output" == *"tenant config files rewritten: 2"* ]]
}

@test "gremion-neuter rewrites the control registry SMTP host" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    shim_docker_live
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    assert_recorded docker "UPDATE tenant SET domain_profile = jsonb_set"
    assert_recorded docker "SELECT count(*) FROM tenant"
}

# The entry the app reads is the TOP-LEVEL domain_profile.smtp (registry.ts maps it onto the
# tenant's services.smtp); `gremion-services wire` writes host, port, From, login and password
# ref there. The rewrite and its proof must name that path, point it at the sink and drop the
# login: a restored row that kept the relay host and login would override the sunk config.json.
@test "gremion-neuter sinks the registry smtp entry of domain_profile and drops its login" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    shim_docker_live
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    assert_recorded docker "jsonb_set(domain_profile, '{smtp}'"
    assert_recorded docker "- 'user' - 'passwordRef'"
    assert_recorded docker "domain_profile #>> '{smtp,host}' IS DISTINCT FROM 'null-sink'"
    assert_recorded docker "domain_profile #>> '{smtp,user}' IS NOT NULL OR domain_profile #>> '{smtp,passwordRef}' IS NOT NULL"
    # the earlier path nothing writes is not what is rewritten any more
    refute_recorded docker "'{services,smtp,host}'"
    # the proof query asks about the same entry
    assert_recorded docker "SELECT count(*) FROM tenant WHERE jsonb_typeof(domain_profile -> 'smtp') = 'object'"
}

@test "gremion-neuter prints its proof line" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    shim_docker_live
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    [[ "$output" == *"NEUTER: env-files=2 changed=2 configs=2 rows=0 realms=2 containers=2 ok"* ]]
}

# The exec-exempt fallback must be TAKEN and ANNOUNCED, not merely declared.
@test "gremion-neuter falls back to docker inspect for a declared exempt service and says so" {
    shim_docker_exempt
    export NEUTER_EXEC_EXEMPT="minio-mc"
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    [[ "$output" == *"WARN inspect-fallback for minio-mc"* ]]
    assert_recorded docker "{{range .Config.Env}}"
    [[ "$output" == *"NEUTER: env-files=2 changed=2 configs=0 rows=0 realms=2 containers=2 ok"* ]]
}

# WATCH IT FAIL: an UNdeclared service that cannot be read is a hard failure,
# never an empty env silently treated as clean.
@test "gremion-neuter exits 1 when an undeclared service cannot be read with docker exec env" {
    shim_docker_exempt
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"cannot read env from minio-mc"* ]]
}

# WATCH IT FAIL: the env assert must reject a container that still names the
# real mail host after the rewrite and the recreate.
@test "gremion-neuter exits 1 when a container still names the live mail host" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    shim docker '
args="$*"
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*) echo "cid-ui stg-app-blue gremion-ui"; exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "inspect -f {{.State.Running}} cid-ui") echo true; exit 0 ;;
  "exec cid-ui env") echo "SMTP_HOST=mail.example.org"; exit 0 ;;
  *"ps -q gremion-ui"*) echo cid-ui; exit 0 ;;
  *"ps -q postgres"*) echo cid-pg; exit 0 ;;
  *"node -"*) cat >/dev/null; echo "changed=0 live=0"; exit 0 ;;
  *to_regclass*) echo f; exit 0 ;;
  *) exit 0 ;;
esac'
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"gremion-ui: SMTP_HOST still names mail.example.org"* ]]
    [[ "$output" == *"live mail/token value(s) survive neutering"* ]]
}

@test "gremion-neuter exits 1 when the tenant config read-back still shows a live host" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    shim docker '
args="$*"
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*) echo "cid-ui stg-app-blue gremion-ui"; exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "inspect -f {{.State.Running}} cid-ui") echo true; exit 0 ;;
  "exec cid-ui env") echo "PATH=/usr/bin"; exit 0 ;;
  *"ps -q gremion-ui"*) echo cid-ui; exit 0 ;;
  *"node -"*) cat >/dev/null; echo "changed=1 live=3"; exit 0 ;;
  *) exit 0 ;;
esac'
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"3 tenant config file(s) still name a live SMTP host"* ]]
}

# --- review round 2: the rewritten-row count must be the REAL count ----------
#
# `psql -q` suppresses the "UPDATE n" completion tag entirely, so a program that
# parses that tag reports 0 after genuinely rewriting rows. This shim behaves
# like the real psql: a bare UPDATE prints NOTHING, and only a query that asks
# the server for its own row count sees the number. The count the shim serves
# lives in runtime/.rowcount so one shim can drive both the happy path and the
# unreadable-count guard.
shim_docker_rows() {
    shim docker '
args="$*"
sql=""; prev=""
for a in "$@"; do
  if [ "$prev" = "-c" ]; then sql="$a"; fi
  prev="$a"
done
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*) echo "cid-pg stg-state postgres"; exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "exec cid-pg env") echo "PATH=/usr/bin"; exit 0 ;;
  *"ps -q postgres"*) echo cid-pg; exit 0 ;;
esac
case "$sql" in
  *to_regclass*)            echo t; exit 0 ;;
  UPDATE*)                  exit 0 ;;
  WITH*RETURNING*count*)    cat "$GREMION_ROOT/runtime/.rowcount"; exit 0 ;;
  *"count(*) FROM tenant"*) echo 0; exit 0 ;;
esac
exit 0'
}

@test "gremion-neuter reports the real number of registry rows it rewrote" {
    echo 6 >"${GREMION_ROOT}/runtime/.rowcount"
    shim_docker_rows
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    [[ "$output" == *"control registry rows rewritten: 6"* ]]
    [[ "$output" == *"NEUTER: env-files=2 changed=2 configs=0 rows=6 realms=2 containers=1 ok"* ]]
    # the count is asked of the server; psql -q never prints the "UPDATE n" tag
    assert_recorded docker "RETURNING"
}

# WATCH IT FAIL: a count that cannot be read is a hard failure, never a silent
# 0 — a restore proof that reports rows=0 after rewriting rows is a lie.
@test "gremion-neuter exits 1 when the rewritten-row count cannot be read" {
    printf 'ERROR:  relation "tenant" does not exist\n' >"${GREMION_ROOT}/runtime/.rowcount"
    shim_docker_rows
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"unreadable rewritten-row count"* ]]
}

# ── the release tree every compose call is made from (fix round 3) ─────────
# The rendered env files carry a RELATIVE COMPOSE_FILE
# (infra/host/templates/env/state.env.tmpl:22, app.env.tmpl:18), so every
# compose call has to be made FROM the release tree — the convention every
# sibling host program already follows (gremion-deploy's compose(),
# gremion-backup, gremion-render, gremion-mail-bringup).

# WATCH IT FAIL: run from the caller's cwd, the one MUTATING compose call of
# this unit exits 1 with compose's own "cannot find the file" — and it does so
# AFTER neuter_env_files has already rewritten etc/env/*.env, i.e. it leaves a
# half-neutered instance behind.
@test "gremion-neuter recreates from the release tree so the relative COMPOSE_FILE resolves" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    shim_docker_live
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    assert_recorded docker "--env-file ${GREMION_ROOT}/etc/env/app-blue.env up -d --force-recreate gremion-ui"
    # the cwd and the composition compose really resolved, from the shim record
    run cat "${GREMION_ROOT}/runtime/.recreate-cwd"
    [ "$output" = "${GREMION_ROOT}/current release" ]
}

# WATCH IT FAIL: the silent half of the same defect. A cwd that happens to hold
# ANOTHER docker-compose.yml (another release tree, the repo root) does not fail
# — it recreates services from the wrong composition under the right project
# name, which no exit code can reveal.
@test "gremion-neuter ignores a docker-compose.yml in the caller's cwd" {
    echo blue >"${GREMION_ROOT}/runtime/active-colour"
    mkdir -p "${GREMION_ROOT}/decoy"
    printf '# marker=decoy\n' >"${GREMION_ROOT}/decoy/docker-compose.yml"
    shim_docker_live
    cd "${GREMION_ROOT}/decoy"
    run "$NEUTER" --stack stg --release "${GREMION_ROOT}/current"
    [ "$status" -eq 0 ]
    run cat "${GREMION_ROOT}/runtime/.recreate-cwd"
    [ "$output" = "${GREMION_ROOT}/current release" ]
    [[ "$output" != *decoy* ]]
}

# WATCH IT FAIL: a release tree that is not there is a precondition failure
# BEFORE the first mutation, not a compose error after the env files are gone.
@test "gremion-neuter refuses before it rewrites anything when the release tree is absent" {
    local before after
    shim_docker_empty
    before="$(sha256sum <"${GREMION_ROOT}/etc/env/state.env")"
    run "$NEUTER" --stack stg --release "${GREMION_ROOT}/no-such-release"
    [ "$status" -eq 2 ]
    [[ "$output" == *"release tree absent: ${GREMION_ROOT}/no-such-release"* ]]
    after="$(sha256sum <"${GREMION_ROOT}/etc/env/state.env")"
    [ "$before" = "$after" ]
    grep -q '^KEYCLOAK_SMTP_HOST=mail.example.org$' "${GREMION_ROOT}/etc/env/state.env"
    refute_recorded docker "force-recreate"
}

# ---------------------------------------------------------------------------
# Round-4 finding: ONE definition of "live", shared by the file rewrite, the
# recreate decision and the post-condition.
#
# rewrite_env_stream retargets an SMTP host/port key by NAME
# (NEUTER_HOST_KEYS_RE, NEUTER_PORT_KEYS_RE) whatever its value is. The
# recreate decision (env_line_is_live, via find_affected) and the documented
# post-condition (assert_env_clean) used to ask a NARROWER question — does the
# VALUE contain mail.${PLATFORM_DOMAIN}, or is the key a token key — so a
# running container whose SMTP_HOST/EMAIL_HOST/SMTP_SERVER held anything else
# (an internal service name, a raw IP, a third-party relay) was never selected
# for recreation and never flagged as an offender, while its env file had been
# rewritten to the null sink underneath it: the program printed
# "docker exec env clean" and "NEUTER: ... ok" while the container kept
# relaying through the real host from memory. Task 1's own
# infra/host/templates/env/ops.env.tmpl ships exactly such a pair
# (ALERT_SMTP_HOST=<the operator's relay>, ALERT_SMTP_PORT=587).

# One ui container whose live mail values never name mail.example.org: a
# third-party relay host and a submission port. The recreate picks up the
# rewritten env file, so after it the container carries the sink.
shim_docker_relay() {
    shim docker '
args="$*"
clean="$GREMION_ROOT/runtime/.cleaned"
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*)
      echo "cid-ui stg-app-blue gremion-ui"
      echo "cid-pg stg-state postgres"
      exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "inspect -f {{.State.Running}} cid-ui") echo true; exit 0 ;;
  "exec cid-ui env")
      echo "PATH=/usr/bin"
      if [ -f "$clean" ]; then
        echo "ALERT_SMTP_HOST=null-sink"; echo "ALERT_SMTP_PORT=1025"; exit 0
      fi
      echo "ALERT_SMTP_HOST=relay.mailprovider.example.net"
      echo "ALERT_SMTP_PORT=587"
      exit 0 ;;
  "exec cid-pg env") echo "PATH=/usr/bin"; exit 0 ;;
  *"up -d --force-recreate"*)
      if [ ! -f docker-compose.yml ]; then
        echo "COMPOSE_FILE is invalid from this cwd" >&2; exit 1
      fi
      : >"$clean"; exit 0 ;;
  *"ps -q gremion-ui"*) echo cid-ui; exit 0 ;;
  *"ps -q postgres"*)   echo cid-pg; exit 0 ;;
  *to_regclass*) echo f; exit 0 ;;
  *) exit 0 ;;
esac'
}

# A ui container whose mail key CANNOT be fixed by a recreate, because the value
# comes from the composition rather than from the env file the rewrite owns:
# whatever runtime/.stuck-env holds is what `docker exec cid-ui env` answers,
# before and after the recreate. The post-condition read from the running
# container is therefore the only thing left that can catch it.
shim_docker_stuck() {
    shim docker '
args="$*"
case "$args" in
  *"config --services"*) printf "postgres\nkeycloak\n"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*) echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) echo master; echo t1; exit 0 ;;
  *"kcadm.sh update realms/"*) cat >"$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      sed -n "s/.*\"host\":\"\([^\"]*\)\".*/{ \"host\" : \"\1\" }/p" \
          "$GREMION_ROOT/runtime/.kc-last-put"; exit 0 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*)
      echo "cid-ui stg-app-blue gremion-ui"
      echo "cid-pg stg-state postgres"
      exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "inspect -f {{.State.Running}} cid-ui") echo true; exit 0 ;;
  "exec cid-ui env")
      echo "PATH=/usr/bin"; cat "$GREMION_ROOT/runtime/.stuck-env"; exit 0 ;;
  "exec cid-pg env") echo "PATH=/usr/bin"; exit 0 ;;
  *"up -d --force-recreate"*) exit 0 ;;
  *"ps -q gremion-ui"*) echo cid-ui; exit 0 ;;
  *"ps -q postgres"*)   echo cid-pg; exit 0 ;;
  *to_regclass*) echo f; exit 0 ;;
  *) exit 0 ;;
esac'
}

# WATCH IT FAIL: the recreate decision. A relay host that is not
# mail.${PLATFORM_DOMAIN} is still a live mail host, and the env file has just
# been rewritten to the sink underneath the running container.
@test "gremion-neuter recreates a container whose live SMTP host is not mail.example.org" {
    shim_docker_relay
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    assert_recorded docker "--env-file ${GREMION_ROOT}/etc/env/app-blue.env up -d --force-recreate gremion-ui"
    [[ "$output" == *"recreated in stg-app-blue: gremion-ui"* ]]
    [[ "$output" == *"NEUTER: env-files=2 changed=2 configs=0 rows=0 realms=2 containers=2 ok"* ]]
}

# WATCH IT FAIL: the post-condition. A raw IP in an SMTP host key is a value no
# mail.example.org substring can see.
@test "gremion-neuter exits 1 when a container still carries a non-sink SMTP host" {
    printf '%s\n' "EMAIL_HOST=203.0.113.25" >"${GREMION_ROOT}/runtime/.stuck-env"
    shim_docker_stuck
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"gremion-ui: EMAIL_HOST still names 203.0.113.25, not the null sink null-sink"* ]]
    [[ "$output" == *"live mail/token value(s) survive neutering"* ]]
}

# WATCH IT FAIL: the port arm on its own — the host key is already the sink, so
# only the port can fail this run.
@test "gremion-neuter exits 1 when a container still carries a non-sink SMTP port" {
    printf '%s\n' "SMTP_HOST=null-sink" "KEYCLOAK_SMTP_PORT=587" \
        >"${GREMION_ROOT}/runtime/.stuck-env"
    shim_docker_stuck
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"gremion-ui: KEYCLOAK_SMTP_PORT still carries port 587, not the null sink port 1025"* ]]
}

# The other direction: "live" must not widen into "anything the rewrite would
# touch". An EMPTY host, port or token key reaches nothing — the rule the token
# arm has always applied — and a key the composition supplies empty cannot be
# changed by any recreate, so treating it as live would make the post-condition
# unsatisfiable. Such a container is neither recreated nor flagged.
@test "gremion-neuter treats an empty or already-sunk mail key as clean" {
    printf '%s\n' "SMTP_HOST=null-sink" "SMTP_PORT=1025" "EMAIL_HOST=" \
        "SMTP_SERVER=" "INSTAGRAM_ACCESS_TOKEN=" >"${GREMION_ROOT}/runtime/.stuck-env"
    shim_docker_stuck
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    [[ "$output" == *"no running container carried a live value"* ]]
    [[ "$output" == *"docker exec env clean on 2 container(s)"* ]]
    refute_recorded docker "force-recreate"
}

# WATCH IT FAIL: the real relay is live whatever the sink is said to be. The
# restore proof's RED 3 drives the env assert by pointing --null-sink-host AT
# mail.example.org, so neither the rewrite nor the recreate can clean the value
# up and only the post-condition can catch it. A "live" rule expressed purely as
# "the rewrite would change this" loses that case — the rewrite writes the sink
# host the operator asked for, and the value already equals it. The integration
# found this; the unit suite pins it here.
@test "gremion-neuter flags the real mail host even when the sink is pointed at it" {
    # An operator who points --null-sink-host at mail.${PLATFORM_DOMAIN} has
    # asked for a sink that IS the real thing, and EVERY layer refuses it.
    # Since gremion#6 the Keycloak realm layer is the first one reached (the
    # realm PUT lands before the container post-condition), so the refusal
    # surfaces there; the container layer pins the same rule under a normal
    # sink in "exits 1 when a container still names the live mail host".
    printf '%s\n' "SMTP_HOST=mail.example.org" >"${GREMION_ROOT}/runtime/.stuck-env"
    shim_docker_stuck
    run "$NEUTER" --stack stg --null-sink-host mail.example.org
    [ "$status" -eq 1 ]
    [[ "$output" == *"still names mail.example.org"* ]]
    [[ "$output" == *"realm(s) still name a live SMTP host"* ]]
}

# ---------------------------------------------------------------------------
# gremion#6 — the FOURTH place a restore carries a live sender.
#
# This program's own header enumerates three: the env files, the per-tenant
# config.json files and the control registry. The Keycloak realm smtpServer is
# a fourth, and no env rewrite can reach it: Keycloak reads host, user and the
# plaintext platform app password out of its OWN database
# (docker/keycloak/realm-export.base.json + the provisioner's Admin-API delta).
# Without this stage a restored instance passes every post-condition above and
# still delivers real UPDATE_PASSWORD mail to real addresses from the
# production sender.
# ---------------------------------------------------------------------------

# A stack whose only running container is postgres, plus a scriptable Keycloak.
#   runtime/.kc-realms    what `kcadm get realms` lists
#   runtime/.kc-readback  the host `kcadm get realms/<r>` reports afterwards
#   KC_PRESENT_RC         0: the label lookup finds the keycloak container;
#                         anything else: it finds none (TASK-015 rewrote this
#                         from a `docker inspect <name>` exit code)
shim_docker_kc() {
    printf 'postgres\nkeycloak\n' >"${GREMION_ROOT}/runtime/.kc-services"
    printf 'master\nt1\n' >"${GREMION_ROOT}/runtime/.kc-realms"
    echo "null-sink" >"${GREMION_ROOT}/runtime/.kc-readback"
    : >"${GREMION_ROOT}/runtime/.kc-updates"
    shim docker '
args="$*"
case "$args" in
  *"config --services"*) cat "$GREMION_ROOT/runtime/.kc-services"; exit 0 ;;
  "inspect stg-state-keycloak") echo "Error: No such object: stg-state-keycloak" >&2; exit 1 ;;
  *"ps -q --filter label=com.docker.compose.project=stg-state --filter label=com.docker.compose.service=keycloak"*)
      [ "${KC_PRESENT_RC:-0}" = 0 ] && echo kcid1; exit 0 ;;
  *"config credentials"*)
      case "$args" in *"kcid1 "*"http://127.0.0.1:8080/auth "*) exit 0 ;; esac
      echo "kcadm: wrong container or no /auth: $args" >&2; exit 1 ;;
  *"kcadm.sh get realms --fields realm"*) cat "$GREMION_ROOT/runtime/.kc-realms"; exit 0 ;;
  *"kcadm.sh update realms/"*)
      { echo "$args"; cat; echo; } >> "$GREMION_ROOT/runtime/.kc-updates"; exit 0 ;;
  # Keycloak 26.6.1 (TASK-043b F2): a bare --fields smtpServer answers the map
  # EMPTY whatever the realm holds; only smtpServer(*) returns the fields.
  *"kcadm.sh get realms/"*" --fields smtpServer(*)"*)
      printf "{ \"smtpServer\" : { \"host\" : \"%s\" } }\n" "$(cat "$GREMION_ROOT/runtime/.kc-readback")"; exit 0 ;;
  *"kcadm.sh get realms/"*" --fields smtpServer"*)
      printf "{ \"smtpServer\" : { } }\n"; exit 0 ;;
  *"kcadm.sh get realms/"*)
      echo "unexpected kcadm read: $args" >&2; exit 1 ;;
  *"{{.Names}}"*) exit 0 ;;
  *"{{.ID}}"*) echo "cid-pg stg-state postgres"; exit 0 ;;
  "inspect -f {{.State.Running}} stg-null-sink")
      if [ -f "$GREMION_ROOT/runtime/.sink-started" ]; then echo true; exit 0; fi
      exit 1 ;;
  "run -d --name stg-null-sink"*)
      : >"$GREMION_ROOT/runtime/.sink-started"; echo cid-sink; exit 0 ;;
  "exec cid-pg env") echo "PATH=/usr/bin"; exit 0 ;;
  *"ps -q postgres"*) echo cid-pg; exit 0 ;;
  *to_regclass*) echo f; exit 0 ;;
  *) exit 0 ;;
esac'
}

@test "gremion-neuter rewrites the smtpServer of every Keycloak realm" {
    shim_docker_kc
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    # Asserted from what the program TRIED to do, never from its exit code.
    grep -q "update realms/master" "${GREMION_ROOT}/runtime/.kc-updates"
    grep -q "update realms/t1" "${GREMION_ROOT}/runtime/.kc-updates"
    [[ "$output" == *"keycloak realms neutered: 2"* ]]
    [[ "$output" == *"realms=2"* ]]
}

@test "the rewritten realm sender is the sink and carries no credential" {
    shim_docker_kc
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    local body
    body="$(cat "${GREMION_ROOT}/runtime/.kc-updates")"
    [[ "$body" == *'"host":"null-sink"'* ]]
    [[ "$body" == *'"port":"1025"'* ]]
    # the platform app password and the authenticating principal are what a
    # restore must not keep: both are PUT empty, and auth is turned off.
    [[ "$body" == *'"user":""'* ]]
    [[ "$body" == *'"password":""'* ]]
    [[ "$body" == *'"auth":"false"'* ]]
    # TLS off against the plaintext sink, so a neutered realm cannot silently
    # fall back to the real transport.
    [[ "$body" == *'"starttls":"false"'* ]]
    [[ "$body" == *'"ssl":"false"'* ]]
    [[ "$body" != *"mail.example.org"* ]]
}

@test "gremion-neuter exits 1 when a realm still names the live mail host after the rewrite" {
    shim_docker_kc
    echo "mail.example.org" >"${GREMION_ROOT}/runtime/.kc-readback"
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"still names mail.example.org"* ]]
    [[ "$output" == *"realm(s) still name a live SMTP host"* ]]
}

@test "gremion-neuter exits 1 when kcadm lists no realm at all" {
    # The vacuous pass this stage must not have: a kcadm that printed nothing
    # would otherwise be reported as "0 realms neutered, ok". A live Keycloak
    # always has `master`, so an empty listing is a read that failed.
    shim_docker_kc
    : >"${GREMION_ROOT}/runtime/.kc-realms"
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"listed no realm"* ]]
}

@test "gremion-neuter exits 2 when the Keycloak container is not running" {
    shim_docker_kc
    export KC_PRESENT_RC=1
    run "$NEUTER" --stack stg
    unset KC_PRESENT_RC
    [ "$status" -eq 2 ]
    [[ "$output" == *"no single running keycloak in the stg-state project"* ]]
}

@test "gremion-neuter exits 2 when the state env carries no kcadm credential" {
    shim_docker_kc
    grep -v '^KEYCLOAK_ADMIN_PASSWORD=' "${GREMION_ROOT}/etc/env/state.env" \
        >"${GREMION_ROOT}/etc/env/state.env.tmp"
    mv "${GREMION_ROOT}/etc/env/state.env.tmp" "${GREMION_ROOT}/etc/env/state.env"
    run "$NEUTER" --stack stg
    [ "$status" -eq 2 ]
    [[ "$output" == *"KEYCLOAK_ADMIN"* ]]
}

@test "gremion-neuter skips the realm stage when the composition declares no keycloak" {
    # An instance without Keycloak has no realm to carry a sender. Said out
    # loud and counted as 0, never passed over in silence.
    shim_docker_kc
    printf 'postgres\nnextcloud\n' >"${GREMION_ROOT}/runtime/.kc-services"
    run "$NEUTER" --stack stg
    [ "$status" -eq 0 ]
    [[ "$output" == *"declares no keycloak service"* ]]
    [[ "$output" == *"realms=0"* ]]
    [ ! -s "${GREMION_ROOT}/runtime/.kc-updates" ]
}

@test "gremion-neuter exits 1 when the state composition lists no service at all" {
    # The vacuous skip this must not have: a compose call that printed nothing
    # would otherwise read back as "this instance has no Keycloak".
    shim_docker_kc
    : >"${GREMION_ROOT}/runtime/.kc-services"
    run "$NEUTER" --stack stg
    [ "$status" -eq 1 ]
    [[ "$output" == *"lists no service at all"* ]]
}
