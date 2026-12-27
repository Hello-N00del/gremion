#!/usr/bin/env bash
# ============================================================
# customer-provision-proof.sh — TASK-043's RUNNING proof (brief section 1).
#
#   bash test/host/integration/customer-provision-proof.sh <phase>...
#
# Every phase is its own call (no single step outlives a supervisor's time
# box); state lives under ${OUT} (.scratch/, gitignored). STACK=t043-<sha8>
# names every container, network, volume and image tag this script creates;
# teardown removes them BY NAME. It never runs `docker compose down`, never
# prunes, never touches a gremion_* volume or a resource outside ${STACK}.
#
# PANEL (section 11, R29-I3, [D R29-I11]; TDD 15, 17b, 22):
#   panel-image    the control-panel image at the tested SHA (docker build)
#   panel-up       scratch Keycloak + control PostgreSQL (gremion-ui's control
#                  chain, one fixture customer, a SELECT-only reader)
#   panel-realm    the ops realm through `gremion-tenant init --realm-only
#                  --keycloak-container` (--panel-origin https://${PANEL_HOST});
#                  an operator through `gremion-tenant operator add --no-mail
#                  --keycloak-container` (section 11 steps 2-3)
#   panel-start    the panel from compose/control-panel/standalone.yml itself
#   panel-login    a REAL sign-in of that operator (temporary password,
#                  UPDATE_PASSWORD, CONFIGURE_TOTP with a computed TOTP) through
#                  the panel's loopback port with Host: ${PANEL_HOST}
#   panel-verify   test/host/integration/panel-verify.sh against the running
#                  panel: anonymous -> ops realm, customer iss / forged cookie
#                  403, foreign Host refused, loa1 -> step-up, loa2 200 with
#                  gremion-ui's CSP, the client's exact redirect URIs
#   panel-gate     TDD 15 on the running panel: a signed session whose iss is a
#                  customer realm is 403 on a page, a form action and a +server
#                  endpoint; an ops session without the operator role is 403
#   panel-isolated TDD 17b: the port binds 127.0.0.1 only (docker inspect);
#                  read-only rootfs, no capability; the HEALTHCHECK stays
#                  healthy with Keycloak and PostgreSQL stopped
#   panel-down     everything panel-up created, by name
#   (PROOF_STACK=t043-<sha8> names a panel run whose HEAD has moved since.)
#
# CUSTOMER (section 1): run against a RUNNING pooled stack -- this script
# never brings one up. Either a scratch stack from pooled-stack-proof.sh
# (pooled-stack-proof.sh only brings up t040-<sha8> stacks, so the customer
# phases (TASK-043/TASK-044) run with POOLED_STACK=t040-<sha8>; the scratch-
# fixture gate accepts any tNNN-<sha8> stack naming its own platform host;
# POOLED_STACK + POOLED_ENV_DIR; customer-layout lays its GREMION_ROOT out
# like a host's) or a host after TASK-038's re-init (PROOF_GREMION_ROOT=/opt/gremion,
# POOLED_STACK=<stack>, POOLED_ENV_DIR=/opt/gremion/etc/env). The operator id
# of every mutating verb is the proof operator customer-init creates in the
# CURRENT ops realm (#50 item 6), or PROOF_OPERATOR_ID (a platform-realm user
# id, checked there by customer-init). On a scratch stack the run is pinned to
# the sha pooled-stack-proof.sh prepared it at (PROOF_HEAD_SHA): STACK is
# t043-<that sha8>, and every customer phase refuses once HEAD has moved.
#   customer-layout  scratch only: etc/env, runtime/active-colour, etc/edge
#   customer-before  TRD-440 baseline (running containers, every project's
#                    config --services), pg_database lists, no gremion_platform
#   customer-init    `gremion-tenant init` (TASK-044: the gremion_platform
#                    catalogue rows and the ops realm that seed_gate_fixtures and
#                    the level-1 gate need); a rerun is a no-op when the catalogue
#                    is loaded. Run it after customer-before, before any create.
#   customer-create  = the four sub-phases below, in order (each fits a 4-minute
#                    tool call on its own; run them separately from a supervisor)
#     customer-create-refuse  `--enable vault` refused by name before any write
#                    (R30 A1, PRD-PLAT-012 / PRD-REC-003; board left the deny list in the board wave)
#     customer-create-x       the gate fixtures, then
#                    a create REQUEST for proof-x (panel-create, then `gremion-executor --once`; calendar,votes) (calendar:
#                    a database and a broker user; votes: neither)
#     customer-create-y       a second customer proof-y
#   customer-panel-create-x|y, customer-executor-once-x|y  the two halves of a create, run separately:
#                    queue the request (break-glass `gremion-tenant request create`, the panel's queue), then
#                    run the executor for single cycles until that request is finished
#     customer-create-check   every section 1 "Create" line (post-conditions),
#                    and the new user management of both customers, switched by
#                    the creation itself: roster.source = kernel, the whole
#                    kernel-api ledger, seeded roles, the two customer-wide admin
#                    grants, the three step events, no live dump, no open point
#   customer-rerun   a second create: phase A and B run nothing, the broker is
#                    not reloaded, the ledger and the database lists unchanged;
#                    the existing customer's roster is not touched (no migration,
#                    sync or adoption event; the outcome names the command)
#   customer-roster-repeat  `gremion-tenant adopt-kernel-roster` on proof-x, which
#                    is there already: the three container runs, already_kernel,
#                    exit 0, the same roster state, no live dump (run it after
#                    customer-rerun)
#   customer-suspend suspend proof-x: status, realm disabled, the tenant host
#                    503 through the edge, broker module users evicted, the
#                    principal revoked, the realm carries no authenticating
#                    sender; a SECOND suspend exits 0 and changes nothing
#                    (TASK-043c); proof-y untouched. FIRST it records the
#                    stored-data fingerprint of proof-x (R30 A2, PRD-OPS-004:
#                    per table of its kernel and module databases a row count
#                    and an md5 over the ordered rows, plus the realm's user
#                    count) in ledger/fingerprint-before-suspend.txt
#   customer-resume  every one of those restored (a fresh principal); right
#                    after resume the fingerprint again, judged EQUAL by
#                    fixtures/customer-provision/data-fingerprint.mjs
#   (create and resume also read Traefik's STATE of both routers of each
#   customer: enabled, no error -- TASK-043c; presence is not enough)
#   customer-reconcile reconcile green; a planted platform@ sender fails
#                    smtp-server; --apply repairs; check-principals --no-allowances
#   customer-admins  brief section 1 "Admins sign in" (PRD-IDN-005): the realm's
#                    discovery issuer through https://<host>/auth/realms/<slug>
#                    equals tenant.issuer; for the it-admin and the
#                    council-admin: the realm role, the execute-actions mail
#                    READ FROM STALWART (IMAPS in the Stalwart container's own
#                    network namespace, the roles@ mailbox -- the proof's admin
#                    addresses are roles+<slug>-<role>@<PLATFORM_DOMAIN>
#                    sub-addresses, so they land where the proof can read them),
#                    sender kc-<token>@, link on the customer's host;
#                    UPDATE_PASSWORD + CONFIGURE_TOTP through that link; the
#                    code flow of gremion-ui through the realm router; 200 on /
#                    with the dashboard PageTitle. Needs mail.env with
#                    ROLES_IMAP_PASSWORD (roles@ provisioned) and a Keycloak that
#                    reaches mail.<PLATFORM_DOMAIN>:587.
#   customer-governance-db  TASK-084-a (brief A3-A7), after customer-create: on
#                    governance-postgres exactly the two t_<hex>__governance
#                    databases; per customer one gov.database_binding row, the
#                    ledger of gov.schema_migration equal to applied.lock.json,
#                    FORCE row level security on every customer_id table, CONNECT
#                    for its own roles only (A3); each customer's app credential
#                    refused on the other's database ("permission denied for
#                    database"), the kernel credential refused on the server, no
#                    CONNECT for gov_app / gov_purger (A4); the RLS matrix as
#                    g_<hex>_app, the catalogue checks and SCHEMA 2.21's two
#                    regression blocks (A5); a second create request changes no
#                    ledger row, credential file or governance data (A6); the
#                    credential files 0600 under etc/secrets/governance and in no
#                    app container's tenant mounts (A7). Not in this phase (owed
#                    after deploy): the customer created at the 084-a base sha
#                    without kind 9 (A6), and the RED run of this phase against a
#                    stack built at that base (TDD 9).
#   The five customer-structure phases create a customer WITH committees: the create request carries
#   `structure` (fixtures/customer-provision/structure-tree.json). Run them in this order, after
#   customer-create-check and customer-governance-db (they count the databases of proof-x and proof-y
#   alone); scratch stacks only.
#   customer-structure-refuse  a tree with a second top unit (slug proof-t): refused by position, no name
#                    quoted, and nothing exists
#   customer-structure-stop    proof-z is requested with the tree (start stura, modules messaging and files)
#                    and the creation is stopped once right after the structure step: a `docker` wrapper
#                    on PATH for that one executor run fails render-router. The tree is there, the
#                    customer is not live
#   customer-structure-repeat  the same request again: it completes with the outcome of a plain success, and
#                    the structure step creates nothing
#   customer-structure-check   proof-z is live on the new user management and holds the tree of the request,
#                    committee by committee and office by office, none twice; proof-x and proof-y, created
#                    without a tree, hold their first body alone
#   customer-structure-rerun   the same request on the live customer: nothing changes, and the outcome says
#                    that it has been live
#   customer-kernel-token  scratch only, after customer-create-check: a SIGNED-IN request through the kernel API
#                    for proof-x. Its first council administrator signs in at the customer's realm through the
#                    edge with the client gremion-ui (fixtures/customer-provision/kernel-token.mjs): with the
#                    password and second factor customer-admins left, else with a password set by the admin API
#                    and the second factor enrolled at the first sign-in. From inside the app container
#                    (kernel-call.mjs): a read; startMembership; issueAuthzGrant, refused for the step-up at loa1
#                    and done at loa2; each write read back from the customer's database; a changed signature and
#                    the token on proof-y's host are 401. Then the app's own POST /api/members/invite with that
#                    person's session, and no 'identity provider unavailable' line in kernel-api's log.
#                    Once per customer: where the grant it issues is already there, it stops before it writes through the API
#   customer-invited scratch only, after customer-kernel-token: the person it invited goes in as customer-admins'
#                    administrators do: the mail at Stalwart, password and second factor through its link, the
#                    sign-in at the app, 200 on / with the dashboard PageTitle. Once per customer
#   customer-reset   scratch only, after customer-admins, with both customers created: "Passwort vergessen?" of the
#                    served sign-in page, the mails at Stalwart. By address and by user name one mail each, for an
#                    address nobody has the same page and no mail, signed in the mail at once (the page may show the
#                    notice to sign in again instead of the sentence about a mail), and a mail for an account
#                    that never finished its first one. A new password through the link, the old one refused. Once per
#                    customer: it stops before it asks for anything where the password on file no longer signs in
#   customer-after   TRD-440: the container set and the services unchanged
#
# ADMINS REHEARSAL (scratch, plain `docker run` only; no pooled stack): the
# customer-admins drivers against a REAL Keycloak 26.6.1 configured like the
# pooled one (no --hostname, KC_HOSTNAME_STRICT=false, KC_PROXY_HEADERS=
# xforwarded, the gremion login theme) and an SMTP sink that keeps the raw
# message. Scratch deviations: the realm is made by kcadm (not by the
# provisioner), sslRequired=external over plain http, the sink instead of
# Stalwart (so the IMAPS read is not rehearsed), the callback of a stand-in
# client instead of gremion-ui (so the PageTitle is not rehearsed).
#   rehearsal-up     network, SMTP sink, Keycloak (${STACK}-rh-*)
#   rehearsal-run    a realm WITHOUT frontendUrl mails a link on the internal
#                    address and mail-link refuses it (the r4 defect, live);
#                    with the realm-doc frontendUrl: mail-link, activate
#                    (UPDATE_PASSWORD + CONFIGURE_TOTP), signin (password + OTP,
#                    the callback carries a code and iss = the realm URL)
#   rehearsal-down   everything rehearsal-up created, by name
#
# RUN AS ROOT ON LINUX (like production: gremion-tenant's require_root). The
# containers write secrets into the bind-mounted scratch root as their own uid,
# and gremion-tenant runs as root on a host. Keep HOME and PATH:
#   sudo -E env "HOME=$HOME" "PATH=$PATH" bash test/host/integration/customer-provision-proof.sh <phase>...
# On Docker Desktop the invoking user is enough. A permission error on the
# pooled env dir prints this hint (perm_hint in need_pooled).
#
# Every assertion reads a post-condition (docker inspect, an HTTP status and
# header, a database row, a Keycloak read-back), never an exit code alone.
# Zero checks run is a FAILURE. Secrets live in 0600 files under ${OUT};
# none reaches an argv of this script's children or its output.
# ============================================================
set -euo pipefail
# Git Bash: docker's container paths must not be rewritten, but a global
# MSYS_NO_PATHCONV also stops curl.exe's `-o /dev/null` from being mapped (curl
# exit 23). So only docker (and the gremion-tenant child) get it.
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
host_path() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
ROOT_H="$(host_path "$ROOT")"
head_now() { git -C "$ROOT_H" rev-parse HEAD 2>/dev/null | tr -d '\r' || true; }
PSTACK="${POOLED_STACK:-}"
PENV="${POOLED_ENV_DIR:-}"
# #50: a customer run is about the sha its pooled stack was prepared at
# (pooled-stack-proof.sh render-env writes PROOF_HEAD_SHA into state.env). Its
# name derives from THAT sha, never from a HEAD moved mid-run (which renamed
# the ledger), and need_pooled refuses a moved HEAD (whose tip the gate
# fixtures do not carry: ISOLATION_STALE_TIP). A host's env files carry no pin.
PIN_SHA=""
if [[ -n "$PENV" && -r "$PENV/state.env" ]]; then
    PIN_SHA="$(sed -n 's/^PROOF_HEAD_SHA=//p' "$PENV/state.env" | tr -d '"\r' | tail -n1)"
fi
if [[ -n "${PROOF_STACK:-}" ]]; then STACK="$PROOF_STACK"
elif [[ -n "$PIN_SHA" ]]; then STACK="t043-${PIN_SHA:0:8}"
else STACK="t043-$(git -C "$ROOT_H" rev-parse --short=8 HEAD)"; fi
OUT="${PROOF_OUT:-${ROOT}/.scratch/customer-provision-proof/${STACK}}"
SROOT="${OUT}/root"                       # the scratch GREMION_ROOT
PANEL_HOST="${PROOF_PANEL_HOST:-panel.proof.test}"
OPERATOR_EMAIL="ops@panel.proof.test"
PG_IMAGE="postgres:18-alpine@sha256:77f585114c32fbca283dc835b0596f4e52b51b4c6662d7810b2f4084f60a1873"
KC_IMAGE="quay.io/keycloak/keycloak:26.6.1@sha256:dea26401d06341095cc4ea9d66896200b55de5ca1daa1d2fcbe58493afa6e0ad"
PANEL_IMAGE="ghcr.io/hello-n00del/gremion-control-panel:${STACK}"
NET="${STACK}-net"

RED=0
CHECKS=0
ok()   { printf '  ok   %s\n' "$*"; CHECKS=$(( CHECKS + 1 )); }
bad()  { printf '  FAIL %s\n' "$*" >&2; RED=1; CHECKS=$(( CHECKS + 1 )); }
die()  { printf 'FATAL: %s\n' "$*" >&2; exit 2; }
info() { printf '[customer-proof] %s\n' "$*"; }
now()  { date -u +%Y-%m-%dT%H:%M:%SZ; }
ledger() { mkdir -p "$OUT/ledger"; cat >> "$OUT/ledger/$1"; }
gen()  { od -An -N16 -tx1 /dev/urandom | tr -d ' \n'; }
secret_file() { # <name> -- stdin to a 0600 file under ${OUT}/secrets
    mkdir -p "$OUT/secrets"; chmod 700 "$OUT/secrets" 2>/dev/null || true
    ( umask 077; cat > "$OUT/secrets/$1" )
}

command -v docker >/dev/null || die "docker not on PATH"
command -v jq >/dev/null || die "jq not on PATH"
command -v curl >/dev/null || die "curl not on PATH"

require_scratch() { [[ "$STACK" == t043-* ]] || die "phase '$1' creates or removes resources and runs only on a t043-* scratch stack (STACK=$STACK)"; }

free_port() {
    local c
    for _ in $(seq 1 200); do
        c=$(( 30000 + RANDOM % 10000 ))
        if ! (exec 3<>"/dev/tcp/127.0.0.1/$c") 2>/dev/null \
           && ! docker ps --format '{{.Ports}}' | grep -q ":$c->"; then
            printf '%s' "$c"; return 0
        fi
    done
    die "no free port in 30000-39999"
}

# The per-run facts (ports; never a secret), written by panel-up.
state_set() { mkdir -p "$OUT"; printf '%s=%s\n' "$1" "$2" >> "$OUT/state.env"; }
state_get() { [[ -f "$OUT/state.env" ]] || die "no ${OUT}/state.env: run panel-up first"; sed -n "s/^$1=//p" "$OUT/state.env" | tail -n1; }

wait_http() { # <url> <seconds> [curl args...]
    local url="$1" max="$2" s=0; shift 2
    while (( s < max )); do
        curl -fsS -o /dev/null --max-time 5 "$@" "$url" 2>/dev/null && return 0
        sleep 3; s=$(( s + 3 ))
    done
    return 1
}
wait_health() { # <container> <seconds>
    local c="$1" max="$2" s=0 h
    while (( s < max )); do
        h="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$c" 2>/dev/null || echo gone)"
        [[ "$h" == healthy ]] && return 0
        [[ "$h" == gone || "$h" == exited || "$h" == dead ]] && return 1
        sleep 3; s=$(( s + 3 ))
    done
    return 1
}

# gremion-tenant against the scratch root and the release = this worktree.
gremion_tenant() {
    # Host-form paths: under MSYS_NO_PATHCONV a native jq.exe cannot open /c/...
    MSYS_NO_PATHCONV=1 GREMION_ROOT="$(host_path "$SROOT")" GREMION_RELEASE_DIR="$ROOT_H" KC_SERVER_URL="http://127.0.0.1:8080/auth" \
        KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD="$(cat "$OUT/secrets/kc-admin")" \
        bash "$ROOT/infra/host/bin/gremion-tenant" "$@"
}
kcadm() { docker exec "${STACK}-kc" /opt/keycloak/bin/kcadm.sh "$@"; }
kc_login() {
    KC_LOGIN_PASSWORD="$(cat "$OUT/secrets/kc-admin")" docker exec -e KC_LOGIN_PASSWORD "${STACK}-kc" sh -c \
        '/opt/keycloak/bin/kcadm.sh config credentials --server http://127.0.0.1:8080/auth --realm master --user admin --password "$KC_LOGIN_PASSWORD" >/dev/null'
}
session() { node "$ROOT_H/test/host/fixtures/customer-provision/panel-session.mjs" "$@"; }
panel_url() { printf 'http://127.0.0.1:%s' "$(state_get PANEL_PORT)"; }
panel_cid() { docker ps -q --filter "label=com.docker.compose.project=${STACK}-panel" --filter "label=com.docker.compose.service=control-panel" | head -n1; }

# ── panel ──────────────────────────────────────────────────────────────────
phase_panel_image() {
    require_scratch panel-image
    ( cd "$ROOT" && docker build -q -f apps/control-panel/Dockerfile -t "$PANEL_IMAGE" . ) > /dev/null
    docker image inspect "$PANEL_IMAGE" --format '{{.Id}}' | ledger panel-image.txt
    ok "panel-image: ${PANEL_IMAGE} built at $(git -C "$ROOT_H" rev-parse --short=8 HEAD) ($(tail -n1 "$OUT/ledger/panel-image.txt"))"
}

phase_panel_up() {
    require_scratch panel-up
    docker image inspect "$PANEL_IMAGE" >/dev/null 2>&1 || die "no ${PANEL_IMAGE}: run panel-image first"
    mkdir -p "$SROOT/etc/secrets/control-panel" "$OUT/ledger"
    : > "$OUT/state.env"
    gen | secret_file kc-admin
    gen | secret_file pg-admin
    gen | secret_file control-reader
    local p_kc p_panel
    p_kc="$(free_port)"; p_panel="$(free_port)"
    state_set KC_PORT "$p_kc"; state_set PANEL_PORT "$p_panel"

    docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null
    POSTGRES_PASSWORD="$(cat "$OUT/secrets/pg-admin")" docker run -d --name "${STACK}-pg" --network "$NET" \
        -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD "$PG_IMAGE" >/dev/null
    KC_BOOTSTRAP_ADMIN_PASSWORD="$(cat "$OUT/secrets/kc-admin")" docker run -d --name "${STACK}-kc" --network "$NET" \
        -p "127.0.0.1:${p_kc}:8080" -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD \
        "$KC_IMAGE" start-dev --http-relative-path=/auth \
        "--hostname=http://127.0.0.1:${p_kc}/auth" --hostname-backchannel-dynamic=true >/dev/null

    # The control registry: gremion-ui's own control chain, one fixture customer,
    # and the least-privilege read role the panel's CONTROL_DATABASE_URL uses.
    local s=0
    # -h 127.0.0.1: the image's temporary init server answers on the unix socket
    # only, so a probe over TCP is answered by the final server and nothing else.
    until docker exec "${STACK}-pg" pg_isready -q -h 127.0.0.1 -U postgres 2>/dev/null; do (( s++ < 40 )) || die "postgres never became ready"; sleep 2; done
    docker exec "${STACK}-pg" psql -v ON_ERROR_STOP=1 -qU postgres -c 'CREATE DATABASE control' >/dev/null
    local f
    for f in "$ROOT"/gremion-ui/migrations-control/[0-9]*.sql; do
        docker exec -i "${STACK}-pg" psql -v ON_ERROR_STOP=1 -qU postgres -d control < "$f" >/dev/null \
            || die "control migration $(basename "$f") failed"
    done
    CONTROL_READER_PASSWORD="$(cat "$OUT/secrets/control-reader")" docker exec -i -e CONTROL_READER_PASSWORD "${STACK}-pg" \
        sh -c 'psql -v ON_ERROR_STOP=1 -qU postgres -d control -v pw="$CONTROL_READER_PASSWORD"' >/dev/null <<'SQL'
CREATE ROLE control_reader LOGIN PASSWORD :'pw';
GRANT SELECT ON tenant, tenant_domain TO control_reader;
INSERT INTO tenant (slug, status, db_conn_ref, realm_name, issuer, kc_internal, kc_client_id, kc_client_ref,
                    auth_client_ref, nc_target, matrix_space, domain_profile, brand_ref, blueprint_ref,
                    conn_profile, backup_key_ref, audiences)
VALUES ('proof-rat', 'active', 'file:proof', 'proof-rat', 'https://rat.proof.test/auth/realms/proof-rat',
        'http://keycloak:8080/auth', 'gremion-admin', 'file:proof', 'file:proof', '{}', '{}', '{}', 'proof',
        'proof', '{}', 'file:proof', '{gremion-ui}');
INSERT INTO tenant_domain (host, tenant_id, is_primary) SELECT 'rat.proof.test', id, true FROM tenant WHERE slug = 'proof-rat';
SQL
    ok "panel-up: control registry migrated (gremion-ui/migrations-control), one fixture customer, a SELECT-only reader"
    printf '%s panel-up kc=%s panel=%s\n' "$(now)" "$p_kc" "$p_panel" | ledger run.log
}

phase_panel_realm() {
    require_scratch panel-realm
    local p_kc; p_kc="$(state_get KC_PORT)"
    wait_http "http://127.0.0.1:${p_kc}/auth/realms/master" 180 || die "keycloak never answered on 127.0.0.1:${p_kc}"
    # The ops realm, EXACTLY as the test env gets it (section 11 step 2).
    gremion_tenant init --realm-only --keycloak-container "${STACK}-kc" --panel-origin "https://${PANEL_HOST}" \
        > "$OUT/ledger/init-realm-only.log" 2>&1 || { cat "$OUT/ledger/init-realm-only.log" >&2; die "init --realm-only failed"; }
    [[ -s "$SROOT/etc/secrets/control-panel/client_secret" ]] || die "init --realm-only wrote no client secret"
    # (section 11 step 3) the operator, with a temporary password printed ONCE on stdout.
    { gremion_tenant operator add "$OPERATOR_EMAIL" --no-mail --keycloak-container "${STACK}-kc" \
        2> "$OUT/ledger/operator-add.err" || true; } | sed -n 's/^TEMPORARY-PASSWORD: //p' | secret_file operator-temp
    [[ -s "$OUT/secrets/operator-temp" ]] || { cat "$OUT/ledger/operator-add.err" >&2; die "operator add printed no temporary password"; }
    printf 'Proof-%s-%s\n' "$(gen)" "Aa1!" | secret_file operator-new
    gen | ( umask 077; cat > "$SROOT/etc/secrets/control-panel/auth_secret" )
    ok "panel-realm: the ops realm by init --realm-only, an operator by operator add --no-mail (temporary password captured to a 0600 file)"
}

phase_panel_start() {
    require_scratch panel-start
    local p_kc p_panel
    p_kc="$(state_get KC_PORT)"; p_panel="$(state_get PANEL_PORT)"
    [[ -s "$SROOT/etc/secrets/control-panel/auth_secret" ]] || die "run panel-realm first"
    # The standalone file ITSELF (section 11 (b), R29-I11), with a proof env.
    ( umask 077; cat > "$OUT/panel.env" ) <<EOF
IMAGE_TAG=${STACK}
PANEL_NETWORK=${NET}
PANEL_STACK=${STACK}
PANEL_HOST=${PANEL_HOST}
PANEL_TRAEFIK_ENTRYPOINT=websecure
PANEL_CERT_RESOLVER=proof-none
PANEL_PORT=${p_panel}
PANEL_OIDC_ISSUER=http://127.0.0.1:${p_kc}/auth/realms/platform
PANEL_OIDC_INTERNAL_BASE=http://${STACK}-kc:8080/auth
PANEL_NODE_EXTRA_CA_CERTS=
PANEL_SECRETS_DIR=$(host_path "$SROOT/etc/secrets/control-panel")
CONTROL_DATABASE_URL=postgresql://control_reader:$(cat "$OUT/secrets/control-reader")@${STACK}-pg:5432/control
PLATFORM_DATABASE_URL=
PANEL_EXECUTOR=none
EOF
    ( cd "$ROOT" && docker compose -p "${STACK}-panel" -f compose/control-panel/standalone.yml \
        --env-file "$(host_path "$OUT/panel.env")" up -d --no-build --pull never ) > "$OUT/ledger/panel-compose-up.log" 2>&1 \
        || { tail -n 15 "$OUT/ledger/panel-compose-up.log" >&2; die "the standalone panel did not come up"; }
    local cid; cid="$(panel_cid)"
    [[ -n "$cid" ]] || die "no control-panel container in ${STACK}-panel"
    wait_health "$cid" 120 || { docker logs --tail 30 "$cid" >&2; die "the panel never became healthy"; }
    ok "panel-start: compose/control-panel/standalone.yml up, the panel healthy on 127.0.0.1:${p_panel}"
}

phase_panel_login() {
    local out
    out="$(session login --base "$(panel_url)" --host "$PANEL_HOST" --user "$OPERATOR_EMAIL" \
        --temp-password-file "$(host_path "$OUT/secrets/operator-temp")" \
        --new-password-file "$(host_path "$OUT/secrets/operator-new")" \
        --cookie-out "$(host_path "$OUT/secrets/loa2.cookie")" \
        --totp-secret-out "$(host_path "$OUT/secrets/operator-totp")" 2> "$OUT/ledger/panel-login.err")" \
        || { cat "$OUT/ledger/panel-login.err" >&2; bad "panel-login: the operator's real sign-in failed"; return; }
    printf '%s %s\n' "$(now)" "$out" | ledger panel-login.log
    if [[ "$(jq -r .status <<< "$out")" == 200 && "$(jq -r .path <<< "$out")" == / ]]; then
        ok "panel-login: the operator signed in (temporary password, UPDATE_PASSWORD, CONFIGURE_TOTP, profile) and / answered 200 (the gate admits only iss=ops, acr=loa2, operator)"
    else
        bad "panel-login: the sign-in ended at $(jq -r .path <<< "$out") with $(jq -r .status <<< "$out")"
    fi
    # The acr the panel recorded is the one Keycloak issued: read the token back.
    local sname; sname="$(jq -r .sessionCookie <<< "$out")"
    state_set SESSION_COOKIE "$sname"
}

mint() { # <out file> <iss> <acr> <roles> [sign-in epoch seconds; default now]
    local -a at=(); [[ -n "${5:-}" ]] && at=(--auth-at "$5")
    session mint --secret-file "$(host_path "$SROOT/etc/secrets/control-panel/auth_secret")" \
        --cookie-name "$(state_get SESSION_COOKIE)" --iss "$2" --acr "$3" --roles "$4" ${at[@]+"${at[@]}"} \
        --uid 5b8e0a52-2f9f-4b46-9e3a-0b5c7f1a2d33 --cookie-out "$(host_path "$1")" >/dev/null
}

phase_panel_verify() {
    local p_kc ops_iss
    p_kc="$(state_get KC_PORT)"; ops_iss="http://127.0.0.1:${p_kc}/auth/realms/platform"
    [[ -s "$OUT/secrets/loa2.cookie" ]] || die "no loa2 cookie: run panel-login first"
    # An ops session at loa1 cannot be produced on demand (the realm demands
    # loa2 of the panel); it is the panel's own signed session with acr loa1.
    mint "$OUT/secrets/loa1.cookie" "$ops_iss" loa1 operator
    kc_login
    kcadm get clients -r platform -q clientId=control-panel > "$OUT/client.json"
    bash "$ROOT/test/host/integration/panel-verify.sh" "$(panel_url)" --host-header "$PANEL_HOST" \
        --loa1-cookie "$OUT/secrets/loa1.cookie" --loa2-cookie "$OUT/secrets/loa2.cookie" \
        --client-json "$OUT/client.json" --customer-issuer "http://127.0.0.1:${p_kc}/auth/realms/proof-rat" \
        > "$OUT/ledger/panel-verify.log" 2>&1 || true
    cat "$OUT/ledger/panel-verify.log"
    local line; line="$(grep '^PANEL-VERIFY:' "$OUT/ledger/panel-verify.log" || true)"
    # 10 checks on an http base (the HSTS check needs https, which the edge adds on the host).
    if [[ "$line" =~ pass=([0-9]+)\ fail=0$ ]] && (( BASH_REMATCH[1] >= 10 )); then ok "panel-verify: ${line}"
    else bad "panel-verify: ${line:-no summary line}"; fi
    # The redirect URIs name the panel's host exactly.
    if [[ "$(jq -c '.[0].redirectUris' "$OUT/client.json")" == "[\"https://${PANEL_HOST}/*\"]" ]]; then
        ok "panel-verify: the control-panel client redirects to https://${PANEL_HOST}/* only"
    else bad "panel-verify: control-panel redirectUris $(jq -c '.[0].redirectUris' "$OUT/client.json")"; fi
}

phase_panel_gate() {
    local p_kc code base host_h
    p_kc="$(state_get KC_PORT)"; base="$(panel_url)"; host_h="Host: ${PANEL_HOST}"
    mint "$OUT/secrets/customer.cookie" "http://127.0.0.1:${p_kc}/auth/realms/proof-rat" loa2 operator
    mint "$OUT/secrets/norole.cookie" "http://127.0.0.1:${p_kc}/auth/realms/platform" loa2 ""
    local spec method path
    local -a body
    for spec in "GET /" "POST /customers/new" "GET /api/customers" "GET /customers/proof-rat"; do
        read -r method path <<< "$spec"
        body=(); [[ "$method" == POST ]] && body=(--data 'slug=proof-x')
        # Same-origin (Origin: https://PANEL_HOST): SvelteKit's CSRF check passes, so a 403 is the gate's.
        code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -X "$method" -H "$host_h" -H @"$OUT/secrets/customer.cookie" \
            -H "Origin: https://${PANEL_HOST}" -H 'Content-Type: application/x-www-form-urlencoded' \
            ${body[@]+"${body[@]}"} "${base}${path}" 2>/dev/null || echo 000)"
        if [[ "$code" == 403 ]]; then ok "panel-gate: a customer-realm session (signed, loa2, operator role) -> 403 on ${spec}"
        else bad "panel-gate: a customer-realm session -> ${code} on ${spec} (want 403)"; fi
    done
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -H "$host_h" -H @"$OUT/secrets/norole.cookie" "${base}/" || echo 000)"
    if [[ "$code" == 403 ]]; then ok "panel-gate: an ops session without the operator role -> 403"
    else bad "panel-gate: an ops session without the operator role -> ${code} (want 403)"; fi
    # Absolute session lifetime (review r2 HIGH): a valid ops loa2 operator
    # session signed in two hours ago is never served, however active it is --
    # a GET is sent back to the ops realm, a form POST is 403 and the cookie cleared.
    mint "$OUT/secrets/old.cookie" "http://127.0.0.1:${p_kc}/auth/realms/platform" loa2 operator "$(( $(date +%s) - 7200 ))"
    local loc
    loc="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 20 -H "$host_h" -H @"$OUT/secrets/old.cookie" "${base}/" 2>/dev/null || true)"
    if [[ "$loc" =~ ^302\ .*/realms/platform/protocol/openid-connect/auth ]]; then ok "panel-gate: an ops loa2 session signed in 2 h ago -> GET 302 to the ops realm (absolute lifetime)"
    else bad "panel-gate: an ops loa2 session signed in 2 h ago -> GET '${loc}' (want 302 to the ops realm)"; fi
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -X POST -H "$host_h" -H @"$OUT/secrets/old.cookie" \
        -H "Origin: https://${PANEL_HOST}" -H 'Content-Type: application/x-www-form-urlencoded' --data 'slug=proof-x' "${base}/customers/new" 2>/dev/null || echo 000)"
    if [[ "$code" == 403 ]]; then ok "panel-gate: an ops loa2 session signed in 2 h ago -> POST 403"
    else bad "panel-gate: an ops loa2 session signed in 2 h ago -> POST ${code} (want 403)"; fi
    # The customer list the loa2 operator sees holds the fixture customer.
    if curl -sS --max-time 20 -H "$host_h" -H @"$OUT/secrets/loa2.cookie" "${base}/" | grep -q 'proof-rat'; then
        ok "panel-gate: the loa2 operator's customer list reads the control registry (fixture customer proof-rat shown)"
    else bad "panel-gate: the loa2 operator's customer list does not show proof-rat"; fi
    if curl -sS --max-time 20 -H "$host_h" -H @"$OUT/secrets/loa2.cookie" "${base}/customers/new" | grep -q 'PLATFORM_DATABASE_URL'; then
        ok "panel-gate: \"Neuer Mandant\" is visibly disabled with its reason (no platform database, Q6)"
    else bad "panel-gate: \"Neuer Mandant\" shows no disabled reason"; fi
}

phase_panel_isolated() {
    local cid binds
    cid="$(panel_cid)"; [[ -n "$cid" ]] || die "no panel container"
    binds="$(docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}} {{end}}{{end}}' "$cid" | xargs)"
    if [[ -n "$binds" && "$binds" =~ ^(127\.0\.0\.1( |$))+$ ]]; then ok "panel-isolated: every published binding is 127.0.0.1 (${binds})"
    else bad "panel-isolated: published bindings '${binds}' are not loopback-only"; fi
    if [[ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.Config.User}}' "$cid")" == "true [ALL] node" ]]; then
        ok "panel-isolated: read-only root filesystem, every capability dropped, user node"
    else bad "panel-isolated: hardening $(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.Config.User}}' "$cid")"; fi
    # The HEALTHCHECK never reaches Keycloak or a database.
    docker stop -t 5 "${STACK}-kc" "${STACK}-pg" >/dev/null
    local body; body="$(docker exec "$cid" wget -qO- http://127.0.0.1:3000/healthz 2>&1 || true)"
    docker restart "$cid" >/dev/null
    if wait_health "$cid" 90 && [[ "$body" == *'"ok":true'* ]]; then
        ok "panel-isolated: healthy (and /healthz ok) with Keycloak and PostgreSQL stopped, also after a restart"
    else bad "panel-isolated: not healthy with Keycloak and PostgreSQL stopped (${body})"; fi
    docker start "${STACK}-pg" "${STACK}-kc" >/dev/null
}

phase_panel_down() {
    require_scratch panel-down
    local c
    for c in $(docker ps -aq --filter "label=com.docker.compose.project=${STACK}-panel"); do docker rm -f "$c" >/dev/null; done
    for c in "${STACK}-kc" "${STACK}-pg"; do docker rm -f -v "$c" >/dev/null 2>&1 || true; done
    docker network rm "$NET" >/dev/null 2>&1 || true
    docker network rm "${STACK}-panel_default" >/dev/null 2>&1 || true
    docker image rm "$PANEL_IMAGE" >/dev/null 2>&1 || true
    local left
    left="$(docker ps -aq --filter "name=^${STACK}-" | grep -c . || true)$(docker network ls -q --filter "name=^${STACK}-" | grep -c . || true)"
    if [[ "$left" == 00 ]]; then ok "panel-down: no container or network under ${STACK} remains"
    else bad "panel-down left resources (containers/networks: $left)"; fi
}

# ── customer (section 1), against a RUNNING pooled stack ───────────────────
X=proof-x                # the customer under proof
Y=proof-y                 # the second customer (unaffected by X's suspend)
XT="${X//-/_}"
Z=proof-z                 # created WITH the committees of TREE (customer-structure-*)
T=proof-t                 # asks for a broken tree: nothing of it may ever exist
TREE="$ROOT/test/host/fixtures/customer-provision/structure-tree.json"
# perm_hint <path> -- the run-as-root hint, only when a permission problem is
# plausibly the cause (Linux, not root, path exists but is not readable/writable).
perm_hint() {
    [[ "$(uname -s)" == Linux && "$(id -u)" != 0 && -n "${1:-}" && -e "$1" && ( ! -r "$1" || ! -w "$1" ) ]] || return 0
    # shellcheck disable=SC2016  # the $HOME / $PATH are LITERAL text of the command to copy
    printf ' (permission denied on %s: on Linux this proof runs as root, like production -- sudo -E env "HOME=$HOME" "PATH=$PATH" bash test/host/integration/customer-provision-proof.sh ...)' "$1"
}
need_pooled() { # [no-operator]
    [[ -n "$PSTACK" && -d "$PENV" && -f "$PENV/state.env" ]] || die "set POOLED_STACK and POOLED_ENV_DIR (a running pooled stack's env files)$(perm_hint "$PENV")"
    # the file is there: an unreadable one is its own failure, not a missing variable
    [[ -r "$PENV/state.env" ]] || die "cannot read ${PENV}/state.env$(perm_hint "$PENV/state.env")"
    if [[ -n "$PIN_SHA" ]]; then
        local now; now="$(head_now)"
        [[ "$now" == "$PIN_SHA" ]] \
            || die "HEAD moved: the pooled stack ${PSTACK} was prepared at ${PIN_SHA:0:12}, HEAD is now ${now:-unreadable}. Check ${PIN_SHA:0:12} out again to go on (the gate fixtures, the images and the ledger ${STACK} are that sha's)"
    fi
    # customer-layout, customer-before and customer-init precede the operator:
    # customer-init creates it (ensure_operator) in the ops realm `gremion-tenant
    # init` makes, against the root customer-layout lays out.
    [[ "${1:-}" == no-operator ]] && return 0
    if [[ -z "${PROOF_OPERATOR_ID:-}" && -s "$OUT/secrets/operator-id" ]]; then
        PROOF_OPERATOR_ID="$(tr -d '\r\n' < "$OUT/secrets/operator-id")"
    fi
    [[ "${PROOF_OPERATOR_ID:-}" =~ $UUID_RE ]] \
        || die "no operator: run customer-init (it creates the proof operator in the current ops realm), or set PROOF_OPERATOR_ID (a platform-realm user id, lowercase uuid)"
}
UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
# ensure_operator -- #50 item 6: the operator of every mutating verb is a user of
# the CURRENT ops realm (request-verify re-reads it: exists, enabled, holds the
# operator role). A hand-set id from an earlier stack was refused at
# executor-once. PROOF_OPERATOR_ID, when set, must exist in this realm (and is
# required on a host); otherwise, on a scratch pooled stack only, the proof's
# own operator is looked up by email or created (kcadm
# in the state Keycloak, no password: nobody signs in as it), given the role,
# and its id kept in ${OUT}/secrets/operator-id, which pooled teardown removes
# with the stack. Returns 1 after bad() when it cannot.
ensure_operator() {
    local email uid out err="$OUT/.kcadm.err"
    mkdir -p "$OUT"
    if [[ -n "${PROOF_OPERATOR_ID:-}" ]]; then
        if skc get "users/${PROOF_OPERATOR_ID}" -r platform --fields id >/dev/null 2>"$err"; then
            rm -f "$err"; ok "customer-init: PROOF_OPERATOR_ID ${PROOF_OPERATOR_ID} is a user of the current ops realm"; return 0
        fi
        # only Keycloak's not-found is "stale"; an outage or a refused login is said as it is
        if grep -qi 'not found' "$err"; then
            bad "customer-init: PROOF_OPERATOR_ID ${PROOF_OPERATOR_ID} does not exist in the current ops realm (an id from an earlier stack?): unset it and customer-init creates the proof operator (scratch stacks only)"
        else bad "customer-init: kcadm could not look PROOF_OPERATOR_ID ${PROOF_OPERATOR_ID} up: $(head -n 3 "$err" | tr -d '\r' | tr '\n' ' ')"; fi
        rm -f "$err"; return 1
    fi
    # A host's ops realm is the operators' own: the proof adds no user there.
    [[ -n "$(scratch_stack)" ]] || { bad "customer-init: on a host set PROOF_OPERATOR_ID (an existing operator); the proof creates its operator on a scratch pooled stack only"; return 1; }
    skc get realms/platform --fields realm >/dev/null 2>"$err" \
        || { bad "customer-init: kcadm cannot read the ops realm platform after init: $(head -n 3 "$err" | tr -d '\r' | tr '\n' ' ')"; rm -f "$err"; return 1; }
    email="proof-operator@$(penv PLATFORM_DOMAIN)"
    # a failed lookup is its own failure, never "no such user" (which would create)
    out="$(skc get users -r platform -q "email=${email}" -q exact=true --fields id 2>"$err")" \
        || { bad "customer-init: kcadm could not look the proof operator ${email} up: $(head -n 3 "$err" | tr -d '\r' | tr '\n' ' ')"; rm -f "$err"; return 1; }
    uid="$(jq -r '.[0].id // ""' <<< "$out" | tr -d '\r')"
    if [[ -z "$uid" ]]; then
        skc create users -r platform -s "username=${email}" -s "email=${email}" -s enabled=true -s emailVerified=true >/dev/null 2>"$err" \
            || { bad "customer-init: kcadm could not create the proof operator ${email}: $(head -n 3 "$err" | tr -d '\r' | tr '\n' ' ')"; rm -f "$err"; return 1; }
        out="$(skc get users -r platform -q "email=${email}" -q exact=true --fields id 2>"$err")" || out='[]'
        uid="$(jq -r '.[0].id // ""' <<< "$out" | tr -d '\r')"
    fi
    rm -f "$err"
    [[ "$uid" =~ $UUID_RE ]] || { bad "customer-init: the proof operator ${email} has no id after create (${uid:-none})"; return 1; }
    skc add-roles -r platform --uid "$uid" --rolename operator >/dev/null \
        || { bad "customer-init: kcadm could not grant the operator role to ${email}"; return 1; }
    printf '%s\n' "$uid" | secret_file operator-id
    PROOF_OPERATOR_ID="$uid"
    ok "customer-init: the proof operator ${email} (${uid}) holds the operator role in the current ops realm"
}
penv() { sed -n "s/^$1=//p" "$PENV/state.env" | tr -d '"\r' | tail -n1; }
croot() { if [[ -n "${PROOF_GREMION_ROOT:-}" ]]; then printf '%s' "$PROOF_GREMION_ROOT"; else penv GREMION_ROOT; fi; }
svc() { docker ps -q --filter "label=com.docker.compose.project=${PSTACK}-$1" --filter "label=com.docker.compose.service=$2" | head -n1; }
q() { # <database> <sql> -- one value per line from the state postgres
    docker exec -i "$(svc state postgres)" psql -v ON_ERROR_STOP=1 -tAqU postgres -d "$1" -c "$2" | tr -d '\r'
}
qm() { # <module> <sql> -- the module's own server
    docker exec -i "$(svc state "$1-postgres")" psql -v ON_ERROR_STOP=1 -tAqU "$1" -d postgres -c "$2" | tr -d '\r'
}
skc() { # kcadm in the state keycloak (the admin password by a name-only -e)
    local cid; cid="$(svc state keycloak)"
    KC_LOGIN_PASSWORD="$(penv KEYCLOAK_ADMIN_PASSWORD)" docker exec -e KC_LOGIN_PASSWORD "$cid" sh -c \
        '/opt/keycloak/bin/kcadm.sh config credentials --server http://127.0.0.1:8080/auth --realm master --user "$0" --password "$KC_LOGIN_PASSWORD" >/dev/null' \
        "$(penv KEYCLOAK_ADMIN)"
    docker exec "$cid" /opt/keycloak/bin/kcadm.sh "$@"
}
tenant() { # gremion-tenant against the laid-out root, as the operator
    MSYS_NO_PATHCONV=1 GREMION_ROOT="$(host_path "$(croot)")" GREMION_RELEASE_DIR="$ROOT_H" \
        GREMION_OPERATOR_ID="${PROOF_OPERATOR_ID:-}" TENANT_DNS_PREFLIGHT="${PROOF_DNS_PREFLIGHT:-off}" \
        GREMION_SCRATCH_FIXTURES="$(scratch_stack)" GREMION_PRODUCTION_STACK=none \
        bash "$ROOT/infra/host/bin/gremion-tenant" "$@"
}
# R31-I4: `gremion-tenant create` is decommissioned as an operator surface; a
# customer is created by a REQUEST in the platform queue that the host-side
# executor runs. The proof cannot mint the panel's signed sign-in, so the
# submission is the break-glass `gremion-tenant request create` (origin=host,
# the SAME plt.submit_provisioning_request and queue as the panel; the executor
# verifies and runs it like any panel request).
executor() { # gremion-executor against the laid-out root, as tenant() runs the host tool
    MSYS_NO_PATHCONV=1 GREMION_ROOT="$(host_path "$(croot)")" GREMION_RELEASE_DIR="$ROOT_H" \
        GREMION_OPERATOR_ID="${PROOF_OPERATOR_ID:-}" TENANT_DNS_PREFLIGHT="${PROOF_DNS_PREFLIGHT:-off}" \
        GREMION_SCRATCH_FIXTURES="$(scratch_stack)" GREMION_PRODUCTION_STACK=none \
        bash "$ROOT/infra/host/bin/gremion-executor" "$@"
}
# panel_create <slug> <enable,csv|-> [dpia.json] [structure.json] -- queue a `create` request in the panel's
# args shape (request-verify's wire format: brand {product, orgShort}, enable [],
# dpia {module: {requires_dpia, reason_codes, document_ref}}); prints the request id,
# also kept in ledger/request-<slug>.id. The args file is 0600 and removed after.
# With structure.json the request carries it as `structure`, and `bodyName` is its top unit, as the
# panel sends them; without it neither field is there.
panel_create() {
    local slug="$1" enable="$2" dpia_file="${3:-}" tree="${4:-/dev/null}" cfg="$ROOT/test/host/fixtures/pooled-stack/tenant-t040-b.json" args dpia='{}' en='[]' id
    [[ -f "$cfg" ]] || die "the customer config fixture ${cfg} is absent"
    if [[ "$enable" != "-" ]]; then en="$(jq -cn --arg e "$enable" '$e | split(",")')"; fi
    # dpia.json is the library format (requiresDpia yes|no, reasonCodes, documentRef); the request carries the wire format
    if [[ -n "$dpia_file" ]]; then
        dpia="$(jq -c 'with_entries(.value |= {requires_dpia: (.requiresDpia == "yes"), reason_codes: .reasonCodes, document_ref: .documentRef})' "$dpia_file")"
    fi
    args="$(mktemp)"; chmod 600 "$args"
    jq -n --arg slug "$slug" --arg host "$(host_of "$slug")" --arg it "$(admin_addr "$slug" it)" --arg council "$(admin_addr "$slug" rat)" \
        --slurpfile cfg "$cfg" --argjson enable "$en" --argjson dpia "$dpia" --slurpfile tree "$tree" \
        '{slug: $slug, host: $host, itAdmin: $it, councilAdmin: $council,
          brand: {product: $cfg[0].brand.product, orgShort: $cfg[0].brand.org_short}, enable: $enable, dpia: $dpia}
          + (if $tree[0] then {bodyName: $tree[0].units[0].name, structure: $tree[0]} else {} end)' > "$args"
    id="$(tenant request create --args-file "$args" --operator "$PROOF_OPERATOR_ID" --reason "customer-provision-proof: create ${slug} through the queue" | tail -n1)" \
        || { rm -f "$args"; return 1; }
    rm -f "$args"
    [[ "$id" =~ ^[0-9a-f-]{36}$ ]] || return 1
    mkdir -p "$OUT/ledger"; printf '%s\n' "$id" > "$OUT/ledger/request-${slug}.id"
    printf '%s\n' "$id"
}
# executor_once <request-id> [log] -- run the executor for single cycles until THIS request is
# finished (at most 3: an older queued request may be claimed first); prints its final state.
executor_once() {
    local id="$1" log="${2:-/dev/null}" st n
    for n in 1 2 3; do
        executor --once >> "$log" 2>&1 || true
        st="$(q gremion_platform "SELECT state FROM plt.provisioning_request WHERE request_id = '${id}'")"
        case "$st" in succeeded|failed|refused|expired|dead) printf '%s' "$st"; return 0 ;; esac
    done
    printf '%s' "$st"; return 1
}
# TASK-044 Q6: the stack name that lets the container gate accept the proof's
# `scratch-fixture:` isolation rows -- ONLY a tNNN-<sha8> pooled stack, never a
# host (PROOF_GREMION_ROOT) or any other name. Empty otherwise.
scratch_stack() { if [[ -z "${PROOF_GREMION_ROOT:-}" && "$PSTACK" =~ ^t[0-9]{3}[a-z]?-[0-9a-f]{8}$ ]]; then printf '%s' "$PSTACK"; fi; }
# seed_gate_fixtures <modules,csv> [decisions file] -- the rows the REAL level-1 gate needs for a
# create with modules (TASK-044 section 9): a passing cross-customer isolation
# row per module on this release tip (scratch-fixture.sql) and the operator's
# DPIA decisions (default ledger/dpia.json, carried by `create --dpia-json`). Scratch only.
seed_gate_fixtures() {
    [[ -n "$(scratch_stack)" ]] || die "gate fixtures are seeded only on a scratch pooled stack (POOLED_STACK=${PSTACK})"
    local tip m dpia='{}'
    [[ -n "$(q postgres "SELECT 1 FROM pg_database WHERE datname = 'gremion_platform'")" ]]         || die "gate fixtures need gremion_platform and the loaded catalogue (run gremion-tenant init first; --enable needs plt.module_version rows anyway)"
    tip="$(git -C "$ROOT_H" rev-parse HEAD)"
    [[ "$tip" =~ ^[0-9a-f]{40}$ ]] || die "no release tip: ${ROOT_H} is not a git checkout"
    docker exec -i "$(svc state postgres)" psql -v ON_ERROR_STOP=1 -qU postgres -d gremion_platform -v "tip=${tip}" -v "modules=$1" -f - \
        < "$ROOT_H/test/host/fixtures/customer-provision/scratch-fixture.sql" > /dev/null
    for m in ${1//,/ }; do
        [[ "$(q gremion_platform "SELECT count(*) FROM plt.isolation_test_result r JOIN plt.module m USING (module_id) WHERE m.module_key = '${m}' AND r.release_tip_sha = '${tip}' AND r.passed")" -ge 1 ]]             || die "gate fixtures: no passing isolation row for ${m} on ${tip} after seeding (is ${m} in plt.module?)"
    done
    for m in ${1//,/ }; do
        dpia="$(jq -c --arg m "$m" '. + {($m): {requiresDpia: "no", reasonCodes: ["scratch_proof"], documentRef: "scratch-fixture: TOM annex (customer-provision-proof)"}}' <<< "$dpia")"
    done
    printf '%s\n' "$dpia" > "${2:-$OUT/ledger/dpia.json}"
}
accounts() { # the rendered NATS accounts file(s)
    docker run --rm --name "${STACK}-accounts" -v "${PSTACK}_nats_accounts:/a:ro" --entrypoint sh "$PG_IMAGE" -c 'cat /a/*' | tr -d '\r'
}
gov_admin_user() { local u; u="$(penv GOVERNANCE_PG_USER)"; printf '%s' "${u:-governance}"; }
qg() { # <database> <sql> -- one value per line from governance-postgres, as its admin (TASK-084-a)
    docker exec -i "$(svc state governance-postgres)" psql -v ON_ERROR_STOP=1 -tAqU "$(gov_admin_user)" -d "$1" -c "$2" | tr -d '\r'
}
# gov_cred <credential file> <field: user|password|database> -- one field of a postgres URL file
# (postgresql://<user>:<password>@<host>:<port>/<database>[?query]); prints nothing on a
# file that is not of that shape. The password is read by the caller into a variable,
# never echoed (gov_login hands it over by a name-only -e).
gov_cred() {
    local f="$1" url
    [[ -r "$f" ]] || return 1
    url="$(tr -d '\r\n' < "$f")"
    [[ "$url" =~ ^postgres(ql)?://([^:@/]+):([^@/]+)@[^/]+/([^?]+) ]] || return 1
    case "$2" in
        user) printf '%s' "${BASH_REMATCH[2]}" ;;
        password) printf '%s' "${BASH_REMATCH[3]}" ;;
        database) printf '%s' "${BASH_REMATCH[4]}" ;;
        *) return 1 ;;
    esac
}
# gov_login <user> <database> <password> [sql] -- connect to governance-postgres over TCP (the
# container's own hostname, so the SCRAM rule applies, not the local trust of the socket) with
# the given credential and run the sql (default SELECT 1). Prints psql's output and stderr
# (without the password: libpq never echoes it); returns psql's status. The password rides a
# name-only -e (PGPASSWORD), never an argv.
gov_login() {
    local cid; cid="$(svc state governance-postgres)"
    [[ -n "$cid" ]] || { echo "no governance-postgres container" >&2; return 2; }
    PGPASSWORD="$3" docker exec -e PGPASSWORD -i "$cid" sh -c \
        'exec psql -v ON_ERROR_STOP=1 -tAq -h "$(hostname)" -U "$0" -d "$1" -c "$2" 2>&1' "$1" "$2" "${4:-SELECT 1}" | tr -d '\r'
}
dbs_kernel() { q postgres "SELECT datname FROM pg_database WHERE datname LIKE 't\\_%' ORDER BY 1"; }
dbs_module() { qm "$1" "SELECT datname FROM pg_database WHERE datname LIKE 't\\_%' ORDER BY 1"; }
edge_status() { # <host> -- the tenant host through the edge Traefik
    # ONE three-digit code, 000 for no answer. (`curl ... || echo 000` printed
    # "404000" or "000000" whenever curl exited non-zero after -w, so a
    # comparison against 000 could never match: r2 guard-efficacy finding.)
    local port c; port="$(penv EDGE_HTTPS_PORT)"; port="${port:-443}"
    c="$(curl -ksS -o /dev/null -w '%{http_code}' --max-time 20 --resolve "$1:${port}:127.0.0.1" "https://$1:${port}/" 2>/dev/null)" || true
    [[ "$c" =~ ^[0-9]{3}$ ]] || c=000
    printf '%s' "$c"
}
# The POSITIVE shape of a host gremion-ui serves (review C-HIGH, r2;
# wiki page Customer-host-names <https://github.com/Hello-N00del/gremion/wiki/Customer-host-names>: "a bare Traefik 404 is a FALSE GREEN"): an
# anonymous GET / is redirected (302/303) into the app's sign-in
# (/auth/login?callbackUrl=..., relative or on the same host), or answers 200
# carrying gremion-ui's Content-Security-Policy. 404 (router not loaded, host
# unmatched), 000 (no answer: edge down, TLS or resolve failure), 503 and
# anything else are NOT served. Sets EDGE_SHAPE for the message; returns 0
# only when served. ONE helper for create, resume and Y-untouched.
EDGE_SHAPE=""
edge_served() { # <host>
    local port hfile code loc csp host_re
    port="$(penv EDGE_HTTPS_PORT)"; port="${port:-443}"
    hfile="$OUT/ledger/edge-headers.$$.txt"
    # the code curl received (it may still exit non-zero on an unclean close); 000 = no answer
    code="$(curl -ksS -o /dev/null -D "$hfile" -w '%{http_code}' --max-time 20 --resolve "$1:${port}:127.0.0.1" "https://$1:${port}/" 2>/dev/null)" || true
    [[ "$code" =~ ^[0-9]{3}$ ]] || code=000
    loc="$(grep -i '^location:' "$hfile" 2>/dev/null | tail -n1 | sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r')" || loc=""
    csp="$(grep -ci "^content-security-policy: default-src 'self'; " "$hfile" 2>/dev/null)" || csp=0
    rm -f "$hfile"
    EDGE_SHAPE="${code} ${loc:-no-Location}"
    host_re="${1//./\\.}"
    case "$code" in
        302|303) [[ "$loc" =~ ^(https://${host_re}(:[0-9]+)?)?/auth/login(\?|$) ]] ;;
        200) [[ "${csp:-0}" -ge 1 ]] ;;
        *) return 1 ;;
    esac
}
# edge_served_wait <host> [seconds] -- edge_served, retried while a fresh tenant warms up. gremion-ui
# readies a new tenant LAZILY (D-READY: the first request starts its re-migration and answers 503 until
# it is done), so a one-shot probe of a tenant nobody has requested yet reads a warm-up as "not served"
# (#50: proof-y "affected" by x's suspend, x "not served" right after create). Default 60 s, 2 s steps.
edge_served_wait() {
    local end=$(( SECONDS + ${2:-60} ))
    until edge_served "$1"; do (( SECONDS < end )) || return 1; sleep 2; done
}
# gremion-vendor-mail principals list for a token, as tenant() runs the host
# tools (review C MEDIUM, r2): prints the CLI's own KC-PRINCIPALS count and
# returns 0 ONLY when the list exited 0 and printed that summary line -- a
# failing list (no mail.env, wrong root, docker error) is never "0 principals".
principal_count() { # <token>
    local out rc=0 n
    out="$(MSYS_NO_PATHCONV=1 GREMION_ROOT="$(host_path "$(croot)")" GREMION_RELEASE_DIR="$ROOT_H" \
        bash "$ROOT/infra/host/bin/gremion-vendor-mail" principals list --tenant "$1" 2>"$OUT/ledger/principals-list.err")" || rc=$?
    # diagnostics go to stderr: stdout is the count the caller captures
    (( rc == 0 )) || { info "principals list --tenant $1 exited ${rc}: $(tail -n 3 "$OUT/ledger/principals-list.err" | tr '\n' ' ')" >&2; return 1; }
    n="$(tr -d '\r' <<< "$out" | sed -n 's/^KC-PRINCIPALS: \([0-9][0-9]*\)$/\1/p' | tail -n1)"
    [[ -n "$n" ]] || { info "principals list --tenant $1 printed no KC-PRINCIPALS summary" >&2; return 1; }
    printf '%s' "$n"
}
customer_id() { q control "SELECT id FROM tenant WHERE slug = '$1'"; }

# ── the new user management (roster.source = kernel) ───────────────────────
roster_state() { # <customer id> -- what the running system holds, one line each
    local db="t_${1//-/}__kernel"
    printf 'source=%s\n' "$(q "$db" "SELECT value FROM rollout_flag WHERE key = 'roster.source'")"
    printf 'chain=%s\n' "$(q "$db" "SELECT string_agg(filename, ',' ORDER BY filename) FROM idt.schema_migration")"
    printf 'roles=%s\n' "$(q "$db" "SELECT count(*) > 0 FROM idt.role")"
    printf 'admins=%s\n' "$(q "$db" "SELECT string_agg(g.role_key, ',' ORDER BY g.role_key) FROM idt.authz_grant g JOIN idt.body b ON b.body_id = g.body_id AND b.kind_key = 'verwaltung' WHERE g.grant_kind = 'role' AND g.resource_id IS NULL AND g.role_key IN ('council_admin', 'it_admin') AND g.state IN ('scheduled', 'active')")"
}
roster_wanted() { # the state of a customer on the new user management, in roster_state's shape
    local files; files="$(find "$ROOT/services/kernel-api/migrations" -name '*.sql' -printf '%f\n' | sort | tr '\n' ',')"
    printf 'source=kernel\nchain=%s\nroles=t\nadmins=council_admin,it_admin\n' "${files%,}"
}
request_outcome() { q gremion_platform "SELECT outcome FROM plt.provisioning_request WHERE request_id = '$1'"; }
roster_events() { # <request id> -- "<step>:<level>" of the three steps of the block, each once
    q gremion_platform "SELECT coalesce(string_agg(DISTINCT step || ':' || level, ',' ORDER BY step || ':' || level), '') FROM plt.provisioning_request_event WHERE request_id = '$1' AND step IN ('kernel-migrate', 'catalogue-sync', 'roster')"
}
live_dumps() { # the host's dump ledger, as an operator reads it
    MSYS_NO_PATHCONV=1 GREMION_ROOT="$(host_path "$(croot)")" bash "$ROOT/infra/host/bin/gremion-migration-dump" status
}
# check_new_user_management <slug> -- a customer the creation switched, with no further command
check_new_user_management() {
    local slug="$1" id rid got want outcome events dumps
    id="$(customer_id "$slug")"
    rid="$(cat "$OUT/ledger/request-${slug}.id" 2>/dev/null)" || rid=""
    got="$(roster_state "$id")"; want="$(roster_wanted)"
    if [[ "$got" == "$want" ]]; then ok "customer-create: ${slug} is on the new user management (roster.source = kernel, the whole kernel-api ledger, roles, both admin grants)"
    else bad "customer-create: ${slug} roster state is [$(tr '\n' ' ' <<< "$got")], want [$(tr '\n' ' ' <<< "$want")]"; fi
    events="$(roster_events "$rid")" || events=""
    if [[ "$events" == "catalogue-sync:info,kernel-migrate:info,roster:info" ]]; then ok "customer-create: ${slug}: the request carries the three steps, none with an error"
    else bad "customer-create: ${slug}: step events ${events:-none}"; fi
    outcome="$(request_outcome "$rid")" || outcome=""
    if [[ "$outcome" == *"succeeded"* && "$outcome" != *"open:"* ]]; then ok "customer-create: ${slug}: the request finished with no open point"
    else bad "customer-create: ${slug}: outcome ${outcome:-unreadable}"; fi
    dumps="$(live_dumps)" || dumps=""
    if [[ "$dumps" == *"STATUS:"* && "$dumps" != *"db=t_${id//-/}__kernel "* ]]; then ok "customer-create: ${slug}: no live pre-migration dump of its kernel database"
    else bad "customer-create: ${slug}: dump ledger: ${dumps:-unreadable}"; fi
}
host_of() { printf 'rat.%s.%s' "$1" "$(penv PLATFORM_DOMAIN)"; }
# The first administrators' addresses: sub-addresses of the vendor server's
# roles@ mailbox, so the execute-actions mail lands where customer-admins reads.
admin_addr() { printf '%s+%s-%s@%s' "${PROOF_ADMIN_MAILBOX:-roles}" "$1" "$2" "$(penv PLATFORM_DOMAIN)"; }
menv() { sed -n "s/^$1=//p" "$PENV/mail.env" 2>/dev/null | tr -d '"\r' | tail -n1; }
# A scratch stack's edge and mail server carry no real certificate (no ACME).
scratch_tls() { [[ "$PSTACK" == t040-* || "$PSTACK" == t043-* ]]; }
# The helpers below read roles@'s INBOX, over IMAPS inside the Stalwart container's network namespace
# (the pinned curl image; the password rides in the curl config on stdin,
# never on an argv).
imap_ready() { # sets IMAP_DOM, IMAP_STAL, IMAP_IMG, IMAP_PW and IMAP_K
    IMAP_DOM="$(penv PLATFORM_DOMAIN)"; IMAP_STAL="${PSTACK}-mail-stalwart"
    [[ -f "$PENV/mail.env" ]] || die "no ${PENV}/mail.env: the vendor mail project is not part of this stack"
    docker inspect "$IMAP_STAL" >/dev/null 2>&1 || die "no container ${IMAP_STAL}: the vendor mail project is not running"
    IMAP_IMG="$(menv PROBE_CURL_IMAGE)"
    [[ -n "$IMAP_IMG" ]] || IMAP_IMG="$(sed -n 's/^PROBE_CURL_IMAGE=//p' "$ROOT/infra/host/templates/env/mail.env.tmpl" | tr -d '\r')"
    [[ "$IMAP_IMG" == *@sha256:* ]] || die "PROBE_CURL_IMAGE is not pinned by digest"
    IMAP_PW="$(menv ROLES_IMAP_PASSWORD)"
    [[ -n "$IMAP_PW" ]] || die "mail.env has no ROLES_IMAP_PASSWORD: provision roles@ first (gremion-mail-bringup)"
    IMAP_K=""; if scratch_tls; then IMAP_K=-k; fi
}
imap_request() { # <curl config body> -- one IMAP request, config on stdin
    printf '%s\nuser = "roles@%s:%s"\nresolve = "mail.%s:993:127.0.0.1"\n' "$1" "$IMAP_DOM" "$IMAP_PW" "$IMAP_DOM" \
        | docker run --rm -i --name "${STACK}-imap-$$-${RANDOM}" --network "container:${IMAP_STAL}" "$IMAP_IMG" -sS ${IMAP_K:+"$IMAP_K"} -K - 2>/dev/null
}
imap_get() { # <uid> <out file>
    ( umask 077; imap_request "url = \"imaps://mail.${IMAP_DOM}:993/INBOX;UID=$1\"" > "$2" ) && [[ -s "$2" ]]
}
# imap_fetch <to address> <out file>: the newest message to that address. Returns 1 when none arrived within ~60 s.
imap_fetch() {
    local uid tries=0
    imap_ready
    # UID SEARCH, not SEARCH: the numbers must be UIDs for the ;UID= fetch
    # (sequence numbers drift once a message is expunged; review r4 LOW)
    while (( tries < 20 )); do
        uid="$(imap_request "url = \"imaps://mail.${IMAP_DOM}:993/INBOX\"
request = \"UID SEARCH TO \\\"$1\\\"\"" | tr -d '\r' | awk '/SEARCH/ { print $NF }' | tail -n1)" || uid=""
        if [[ "$uid" =~ ^[0-9]+$ ]]; then
            imap_get "$uid" "$2" && return 0
        fi
        tries=$(( tries + 1 )); sleep 3
    done
    return 1
}
# "New mail" is a UID above a mark taken before the request: earlier mails to the same address are still there.
imap_uids() { # every UID of the INBOX, one per line; fails when the search itself did
    local out
    imap_ready
    out="$(imap_request "url = \"imaps://mail.${IMAP_DOM}:993/INBOX\"
request = \"UID SEARCH ALL\"" | tr -d '\r')" || return 1
    grep -q 'SEARCH' <<< "$out" || return 1
    awk '/SEARCH/ { for (i = 1; i <= NF; i++) if ($i ~ /^[0-9]+$/) print $i }' <<< "$out"
}
imap_mark() { # the highest UID; fails on a mailbox that shows none (the phases before this one mailed it)
    local all max
    all="$(imap_uids)" || return 1
    max="$(sort -n <<< "$all" | tail -n1)"
    [[ "$max" =~ ^[0-9]+$ ]] || return 1
    printf '%s' "$max"
}
imap_new() { # <mark> -- the UIDs above it; fails when the search does not show the marked message any more
    local all
    all="$(imap_uids)" || return 1
    grep -qx "$1" <<< "$all" || return 1
    awk -v m="$1" '$1 + 0 > m + 0' <<< "$all"
}
# A file the HOST writes into etc/edge (the router files of `create`, the
# switch file) reaches Traefik's file provider through inotify. Docker
# Desktop's Windows bind mounts deliver none into a container (measured,
# test/host/integration/edge-proto.sh assert_file_watch): a file present at
# Traefik's start is read, one written later never is. On a SCRATCH stack
# only, after waiting for the watch, the harness re-writes each *.yml from
# INSIDE the engine (cp + mv in a throwaway container on the same mount, the
# bytes unchanged), which the watch does see; the nudge is recorded in
# ledger/edge-nudge.log. A host (Linux) never takes this path.
traefik_has() { # <api path>, e.g. http/routers/tenant-x.kc@file
    curl -fsS --max-time 3 "http://127.0.0.1:$(penv TRAEFIK_API_PORT)/api/$1" >/dev/null 2>&1
}
edge_nudge() {
    docker run --rm --name "${STACK}-edge-nudge-$$" -v "$(host_path "$(croot)/etc/edge"):/e" --entrypoint sh "$PG_IMAGE" \
        -c 'for f in /e/*.yml; do [ -f "$f" ] || continue; cp -p "$f" /e/.nudge.tmp && mv -f /e/.nudge.tmp "$f"; done'
}
edge_wait() { # <api path> -- 0 once Traefik reports it
    local s=0
    while (( s < 20 )); do traefik_has "$1" && return 0; sleep 2; s=$(( s + 2 )); done
    scratch_tls || return 1
    printf '%s %s not reported 20 s after the host wrote etc/edge: nudged from inside the engine\n' "$(now)" "$1" | ledger edge-nudge.log
    edge_nudge
    s=0
    while (( s < 30 )); do traefik_has "$1" && return 0; sleep 2; s=$(( s + 2 )); done
    return 1
}
# routers_enabled <slug>... -- TASK-043c P1. Traefik's STATE of the three routers of
# each customer that lead to its app and its realm (tenant-<slug>@file,
# tenant-<slug>.kc@file and tenant-<slug>.signin@file): enabled, no error. A router whose chained @docker middleware does not exist is REPORTED
# but status "disabled" (the 043b run: "middleware edge-ratelimit-app@docker
# does not exist"), so presence proves nothing. Polled up to ~40 s (the docker
# provider converges after the file provider); the judge is
# fixtures/customer-provision/router-state.mjs (zero routers is a failure). The
# bodies are appended to ledger/edge-routers.txt; the violations are printed on
# stdout and the return is non-zero when any remain.
routers_enabled() { # <slug>...
    local slug rt body json next tries=0 out rc port
    port="$(penv TRAEFIK_API_PORT)"
    while :; do
        json='{}'
        for slug in "$@"; do
            for rt in "tenant-${slug}" "tenant-${slug}.kc" "tenant-${slug}.signin"; do
                body="$(curl -fsS --max-time 5 "http://127.0.0.1:${port}/api/http/routers/${rt}@file" 2>/dev/null)" || body=""
                # a body jq cannot parse records THIS router as null ("not reported
                # by Traefik"); resetting the whole object dropped every router
                # collected so far, and the judge then passed a subset
                # (into a temporary: a failed substitution would empty $json)
                if next="$(jq -c --arg k "$rt" --argjson v "${body:-null}" '. + {($k): $v}' <<< "$json" 2>/dev/null)"; then json="$next"
                else json="$(jq -c --arg k "$rt" '. + {($k): null}' <<< "$json")"; fi
            done
        done
        rc=0
        out="$(node "$ROOT_H/test/host/fixtures/customer-provision/router-state.mjs" <<< "$json")" || rc=$?
        (( rc == 0 || tries >= 20 )) && break
        tries=$(( tries + 1 )); sleep 2
    done
    printf '%s %s\n' "$(now)" "$json" | ledger edge-routers.txt
    printf '%s' "$out"
    return "$rc"
}
# data_fingerprint <slug> -- TASK-043c R30 addendum A2 (PRD-OPS-004): suspend
# must not alter stored data. Prints one line per table (relkind r, outside
# pg_catalog / information_schema / pg_toast) of the customer's kernel database
# and of every ENABLED module that has a database (module.json
# runtime.database.postgresService; votes has none): "<scope>:<schema>.<table>
# TAB <row count> TAB <md5 over the rows ordered by their text form | ->", then
# "realm-users TAB <n>" (Keycloak users/count). The judge is
# fixtures/customer-provision/data-fingerprint.mjs (equal is the only pass; an
# empty fingerprint fails). Every read is checked explicitly (`|| return 1`):
# a caller runs this inside an `if`, where errexit is off.
FP_SQL="$(cat <<'SQL'
SELECT format('SELECT %L || E''\t'' || count(*) || E''\t'' || coalesce(md5(string_agg(t::text, E''\n'' ORDER BY t::text)), ''-'') FROM %I.%I t',
              n.nspname || '.' || c.relname, n.nspname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_toast%'
 ORDER BY n.nspname, c.relname
SQL
)"
fp_db() { # <container> <user> <database> <scope> -- the table lines of one database
    local cid="$1" user="$2" db="$3" scope="$4" rows
    [[ -n "$cid" ]] || { info "fingerprint: no container for ${scope}" >&2; return 1; }
    rows="$(printf '%s \\gexec\n' "$FP_SQL" | docker exec -i "$cid" psql -v ON_ERROR_STOP=1 -tAqU "$user" -d "$db" | tr -d '\r')" \
        || { info "fingerprint: reading ${scope} (${db}) failed" >&2; return 1; }
    [[ -n "$rows" ]] || { info "fingerprint: ${scope} (${db}) has no table" >&2; return 1; }
    sed '/^$/d; s/^/'"${scope}"':/' <<< "$rows"
}
data_fingerprint() { # <slug>
    local slug="$1" id hex mods m psvc sid n
    id="$(customer_id "$slug")" || return 1
    [[ -n "$id" ]] || { info "fingerprint: no control row for ${slug}" >&2; return 1; }
    hex="${id//-/}"
    printf '# fingerprint %s %s %s\n' "$slug" "$id" "$(now)"
    fp_db "$(svc state postgres)" postgres "t_${hex}__kernel" kernel || return 1
    mods="$(q gremion_platform "SELECT m.module_key FROM plt.module_enablement e JOIN plt.module m USING (module_id) WHERE e.customer_id = '${id}' AND e.state = 'enabled' ORDER BY 1")" || return 1
    for m in $mods; do
        psvc="$(jq -r '.runtime.database.postgresService // empty' "$ROOT/modules/${m}/module.json")" || return 1
        if [[ -z "$psvc" ]]; then printf '# %s: no database (module.json runtime.database null)\n' "$m"; continue; fi
        sid="${psvc%-postgres}"
        fp_db "$(svc state "$psvc")" "$sid" "t_${hex}__${m}" "$m" || return 1
    done
    # TASK-084-a: the customer's governance database (ledger kind 9) on its own
    # server, read as that server's admin; PRD-OPS-004 covers it like the rest.
    fp_db "$(svc state governance-postgres)" "$(gov_admin_user)" "t_${hex}__governance" governance || return 1
    n="$(skc get users/count -r "$slug" | tr -d '\r[:space:]')" || return 1
    [[ "$n" =~ ^[0-9]+$ ]] || { info "fingerprint: realm ${slug} user count unreadable (${n:-empty})" >&2; return 1; }
    printf 'realm-users\t%s\n' "$n"
}
trd440() { # the container count and every project's service list
    # every measurement must succeed (review C, r2): a failed render on both
    # sides compared equal; each project renders from its own directory
    local p dir out
    out="$(docker ps --format '{{.Names}} {{.Label "com.docker.compose.project"}}')" || die "TRD-440: docker ps failed"
    # A scratch stack shares its engine with other lanes: their containers come
    # and go (measured: another lane's container stopped between before and
    # after, running 24 -> 23, this stack's 20 -> 20), so only this stack's
    # containers are counted there. A host counts every container.
    if scratch_tls; then out="$(awk -v p="${PSTACK}" 'index($1, p) == 1 || index($2, p) == 1' <<< "$out")"; fi
    printf 'running=%s\n' "$(grep -c . <<< "$out" || true)"
    for p in state app-blue app-green ops mail; do
        [[ -f "$PENV/$p.env" ]] || continue
        case "$p" in ops) dir="$ROOT/compose/observability" ;; mail) dir="$ROOT/infra/host/mail" ;; *) dir="$ROOT" ;; esac
        out="$(cd "$dir" && docker compose --env-file "$(host_path "$PENV/$p.env")" config --services)" || die "TRD-440: config --services failed for ${p}"
        [[ -n "$out" ]] || die "TRD-440: ${p} renders no service"
        printf '%s: %s\n' "$p" "$(sort <<< "$out" | tr '\n' ' ')"
    done
}

phase_customer_layout() {
    need_pooled no-operator
    [[ -z "${PROOF_GREMION_ROOT:-}" ]] || die "customer-layout lays out a SCRATCH root; PROOF_GREMION_ROOT names a real one"
    local r; r="$(croot)"; [[ -d "$r" ]] || die "the pooled stack's GREMION_ROOT ${r} is absent"
    # A fresh ${OUT} (no panel phase before it) has no ledger directory yet:
    # the switch.log redirect below failed and gremion-switch never ran.
    mkdir -p "$r/etc/env" "$r/runtime" "$r/etc/edge" "$r/logs" "$OUT/ledger"
    local f
    for f in state app-blue app-green mail ops; do [[ -f "$PENV/$f.env" ]] && cp "$PENV/$f.env" "$r/etc/env/$f.env"; done
    [[ -f "$r/runtime/active-colour" ]] || echo blue > "$r/runtime/active-colour"
    ok "customer-layout: ${r} carries etc/env, runtime/active-colour ($(cat "$r/runtime/active-colour")) and etc/edge"
    # The switch file a host's first deploy writes (etc/edge/active.yml: the
    # colour-bound service app@file every tenant router targets), by the
    # repo's own gremion-switch; --no-evict: no app process caches a tenant yet.
    # Without it every tenant router points at a service that does not exist.
    GREMION_ROOT="$(host_path "$r")" TRAEFIK_API="http://127.0.0.1:$(penv TRAEFIK_API_PORT)" \
        bash "$ROOT/infra/host/bin/gremion-switch" "$(cat "$r/runtime/active-colour")" --no-evict \
        > "$OUT/ledger/switch.log" 2>&1 || info "gremion-switch: $(tail -n1 "$OUT/ledger/switch.log")"
    if edge_wait "http/services/app@file"; then ok "customer-layout: etc/edge/active.yml written by gremion-switch; Traefik reports app@file"
    else bad "customer-layout: Traefik does not report app@file after gremion-switch (see ledger/switch.log)"; fi
}

phase_customer_before() {
    need_pooled no-operator
    mkdir -p "$OUT/ledger"
    trd440 > "$OUT/ledger/trd440-before.txt"
    [[ "$(sed -n 's/^running=//p' "$OUT/ledger/trd440-before.txt")" -gt 0 ]] || die "no container runs: this is not a running pooled stack"
    dbs_kernel > "$OUT/ledger/dbs-kernel-before.txt"
    for m in calendar vault; do dbs_module "$m" > "$OUT/ledger/dbs-$m-before.txt"; done
    if [[ -z "$(q postgres "SELECT 1 FROM pg_database WHERE datname = 'gremion_platform'")" ]]; then
        ok "customer-before: no gremion_platform yet (Q15: create must bootstrap it)"
    else
        info "gremion_platform already exists (a rerun or a host after init): the bootstrap line is proven by the first run only"
    fi
    ok "customer-before: TRD-440 baseline and the database lists recorded"
}

# `gremion-tenant init`: the platform catalogue rows (plt.module_version, plt.module)
# and the ops realm. seed_gate_fixtures and the level-1 gate need them; before
# TASK-044's fix no phase ran it. Skipped when the catalogue is already loaded.
# Then, on every run, the operator of the realm that is there NOW (#50 item 6).
phase_customer_init() {
    need_pooled no-operator
    mkdir -p "$OUT/ledger"
    if [[ -n "$(q postgres "SELECT 1 FROM pg_database WHERE datname = 'gremion_platform'")" ]]         && [[ "$(q gremion_platform "SELECT count(*) FROM plt.module_version")" -ge 1 ]]; then
        ok "customer-init: gremion_platform already carries the module catalogue (a rerun): init not repeated"
    else
        tenant init --panel-origin "https://${PANEL_HOST}" > "$OUT/ledger/init.log" 2>&1         || { tail -n 25 "$OUT/ledger/init.log" >&2; bad "customer-init: gremion-tenant init failed"; return; }
        if [[ "$(q gremion_platform "SELECT count(*) FROM plt.module_version")" -ge 1 ]]; then ok "customer-init: gremion-tenant init loaded the catalogue (plt.module_version rows present)"
        else bad "customer-init: init exited 0 but plt.module_version is empty"; return; fi
    fi
    ensure_operator || return 0
}

phase_customer_create_refuse() {
    need_pooled
    local cfg="$ROOT/test/host/fixtures/pooled-stack/tenant-t040-b.json" out rc
    [[ -f "$cfg" ]] || die "the customer config fixture ${cfg} is absent"
    # Vault is refused BY NAME (board was lifted from the deny list, board wave 2026-11-11), before any write. "No write" is the
    # control registry and the ledger UNCHANGED across the refused call (not
    # "no row for X": a rerun after a failed create already has one).
    local snap_before snap_after
    snap() { printf '%s|%s' "$(q control "SELECT string_agg(slug || ':' || status, ',' ORDER BY slug) FROM tenant")" \
        "$(q postgres "SELECT 1 FROM pg_database WHERE datname = 'gremion_platform'" | grep -q 1 && q gremion_platform "SELECT count(*) || ':' || coalesce(max(occurred_at)::text, '-') FROM plt.provisioning_step")"; }
    # R30 A1 (PRD-PLAT-012 / PRD-REC-003): vault stays on the deny list.
    local denied rid st oc
    local -a denied_ids=(vault)
    for denied in "${denied_ids[@]}"; do
        snap_before="$(snap)"
        rc=0; rid="$(panel_create "$X" "calendar,${denied}")" || rc=$?
        if (( rc != 0 )); then bad "customer-create: could not queue the ${denied} request"; continue; fi
        st="$(executor_once "$rid" "$OUT/ledger/refuse-${denied}.log")" || true
        oc="$(q gremion_platform "SELECT outcome FROM plt.provisioning_request WHERE request_id = '${rid}'")"
        snap_after="$(snap)"
        if [[ "$st" == refused && "$oc" == *"${denied}"* && "$snap_before" == "$snap_after" ]]; then
            ok "customer-create: --enable ${denied} refused by name by request-verify (request ${rid}: ${oc}); the control registry and the ledger unchanged"
        else bad "customer-create: --enable ${denied} was not refused before any write (state ${st}; outcome ${oc}; before ${snap_before}; after ${snap_after})"; fi
    done

}

phase_customer_panel_create_x() {
    need_pooled
    # TASK-044 section 9: the real gate. Without these rows the create below is REFUSED (NO_ISOLATION_RESULT).
    seed_gate_fixtures calendar,votes
    ok "customer-create: gate fixtures seeded (scratch-fixture: isolation rows, DPIA decisions in ledger/dpia.json)"
    local rid
    rid="$(panel_create "$X" calendar,votes "$OUT/ledger/dpia.json")" || { bad "customer-panel-create: could not queue the create request for ${X}"; return; }
    ok "customer-panel-create-x: create ${X} (calendar, votes) queued as request ${rid} (origin host, the panel's queue)"
}

phase_customer_executor_once() { # <slug>
    need_pooled
    local slug="$1" rid st
    rid="$(cat "$OUT/ledger/request-${slug}.id" 2>/dev/null)" || { bad "customer-executor-once: no queued request for ${slug} (run its panel-create phase first)"; return; }
    st="$(executor_once "$rid" "$OUT/ledger/create-${slug}.log")" || true
    if [[ "$st" == succeeded ]]; then ok "customer-executor-once: gremion-executor --once ran request ${rid}: succeeded"
    else
        tail -n 25 "$OUT/ledger/create-${slug}.log" >&2 || true
        bad "customer-executor-once: request ${rid} is ${st:-unknown}, outcome: $(q gremion_platform "SELECT outcome FROM plt.provisioning_request WHERE request_id = '${rid}'")"
    fi
}

phase_customer_create_x() {
    phase_customer_panel_create_x
    phase_customer_executor_once "$X"
}

phase_customer_panel_create_y() {
    need_pooled
    local rid
    rid="$(panel_create "$Y" -)" || { bad "customer-panel-create: could not queue the create request for ${Y}"; return; }
    ok "customer-panel-create-y: create ${Y} (no module) queued as request ${rid}"
}

phase_customer_create_y() {
    phase_customer_panel_create_y
    phase_customer_executor_once "$Y"
}

phase_customer_create_check() {
    need_pooled
    local id kdb n
    if [[ -n "$(q postgres "SELECT 1 FROM pg_database WHERE datname = 'gremion_platform'")" ]]; then ok "customer-create: gremion_platform exists (bootstrapped, Q15)"; else bad "customer-create: no gremion_platform"; fi
    n="$(q gremion_platform "SELECT count(*) FROM plt.module_version")"
    if [[ "$n" -ge "$(find "$ROOT/modules" -maxdepth 2 -name module.json | grep -c .)" ]]; then ok "customer-create: ${n} plt.module_version row(s), one per catalogue module (Q20)"; else bad "customer-create: plt.module_version holds ${n} row(s)"; fi

    local yid
    id="$(customer_id "$X")"; kdb="t_${id//-/}__kernel"; yid="$(customer_id "$Y")"
    [[ -n "$id" && -n "$yid" ]] || { bad "customer-create: no control row for ${X} or ${Y}"; return; }
    # X's new databases (Y's kernel database is set aside: Y enabled nothing).
    comm -13 "$OUT/ledger/dbs-kernel-before.txt" <(dbs_kernel) | grep -v "^t_${yid//-/}__" > "$OUT/ledger/dbs-kernel-new-x.txt" || true
    if [[ "$(cat "$OUT/ledger/dbs-kernel-new-x.txt")" == "$kdb" ]]; then ok "customer-create: the kernel server gained exactly ${kdb}"
    else bad "customer-create: the kernel server gained [$(tr '\n' ' ' < "$OUT/ledger/dbs-kernel-new-x.txt")], want ${kdb}"; fi
    if [[ "$(comm -13 "$OUT/ledger/dbs-calendar-before.txt" <(dbs_module calendar))" == "t_${id//-/}__calendar" ]]; then ok "customer-create: calendar-postgres gained exactly t_…__calendar"
    else bad "customer-create: calendar-postgres did not gain exactly t_${id//-/}__calendar"; fi
    # votes has no database (module.json database: null); vault was refused (R30 A1)
    # (read first: a failed read must not compare as "gained nothing")
    local vdbs
    if vdbs="$(dbs_module vault)" && [[ -z "$(comm -13 "$OUT/ledger/dbs-vault-before.txt" <(printf '%s\n' "$vdbs" | sed '/^$/d'))" ]]; then ok "customer-create: vault-postgres gained no database (vault refused, R30 A1)"
    else bad "customer-create: vault-postgres gained a database although vault is denied, or could not be read"; fi
    # The kernel database: gremion-ui's own ledger shape, no seed, one body.
    if [[ "$(q "$kdb" "SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_name = 'schema_migrations'")" == "applied_at,filename" ]]; then ok "customer-create: schema_migrations is gremion-ui's (filename, applied_at), no sha256 (Q3)"; else bad "customer-create: schema_migrations has another shape"; fi
    if [[ "$(q "$kdb" "SELECT count(*) FROM schema_migrations WHERE filename LIKE '%seed%'")" == 0 ]]; then ok "customer-create: no *_seed.sql applied (GREMION_DISABLE_SEEDS)"; else bad "customer-create: a seed file was applied"; fi
    # gremion-ui's 0010_org_units.sql RENAMED committees to org_units: a
    # committee is an org_units row of kind 'committee' (0038 kind catalogue).
    # The old `FROM committees` errored, so this check could never pass.
    local units; units="$(q "$kdb" "SELECT count(*) || ':' || coalesce(string_agg(kind, ','), '') || '/' || count(*) FILTER (WHERE kind = 'committee') FROM org_units")"
    if [[ "$units" == "1:council/0" ]]; then ok "customer-create: org_units = 1 (kind council), committees (org_units of kind committee) = 0"; else bad "customer-create: org_units count:kinds/committees ${units:-unreadable}, want 1:council/0"; fi
    # The realm: one group FOR THE FIRST BODY, two administrators, the
    # customer's own sender. The base realm template (realm-doc composes every
    # realm from it) carries its own groups (login, admin since ab45a0e5); they
    # are set aside, and the one remaining group is named like the council row.
    local base_groups body_name realm_groups
    base_groups="$(jq -c '[.groups[]?.name] | sort' "$ROOT/docker/keycloak/realm-export.base.json")"
    body_name="$(q "$kdb" "SELECT name FROM org_units WHERE kind = 'council'")"
    realm_groups="$(skc get groups -r "$X" --fields name | jq -c --argjson base "$base_groups" '[.[].name] - $base')"
    if [[ -n "$body_name" && "$realm_groups" == "[\"${body_name}\"]" ]]; then ok "customer-create: realm ${X} holds one group for the first body (${body_name}) beside the base template's ${base_groups}"
    else bad "customer-create: realm ${X} groups beyond the base template's ${base_groups}: ${realm_groups:-unreadable}, want [\"${body_name}\"]"; fi
    local users; users="$(skc get users -r "$X" --fields username,requiredActions | jq -c '[.[] | select(.username | startswith("service-account-") | not)] | length')"
    if [[ "$users" == 2 ]]; then ok "customer-create: two administrators in ${X}"; else bad "customer-create: ${users} user(s) in ${X}, want 2"; fi
    # 'smtpServer(*)': on Keycloak 26.6 a bare `--fields smtpServer` returns
    # the map EMPTY (measured), so every field read back as null
    local smtp; smtp="$(skc get "realms/$X" --fields 'smtpServer(*)' | jq -c '.smtpServer | [.user, .from, .host, .port, .starttls]')"
    if [[ "$smtp" == "[\"kc-${XT}@$(penv PLATFORM_DOMAIN)\",\"kc-${XT}@$(penv PLATFORM_DOMAIN)\",\"mail.$(penv PLATFORM_DOMAIN)\",\"587\",\"true\"]" ]]; then ok "customer-create: the realm sends as kc-${XT}@ through mail.<domain>:587 STARTTLS (R-E5b)"; else bad "customer-create: realm SMTP ${smtp}"; fi
    # The control row, the ledger, the broker, the router.
    if [[ "$(q control "SELECT count(*) FROM tenant_domain WHERE tenant_id = '${id}' AND is_primary")" == 1 ]]; then ok "customer-create: one primary tenant_domain row binds $(host_of "$X")"; else bad "customer-create: tenant_domain rows"; fi
    if [[ "$(q gremion_platform "SELECT count(DISTINCT step_kind) || '/' || count(*) FROM plt.provisioning_step WHERE customer_id = '${id}' AND status = 'done'")" == "9/9" ]]; then ok "customer-create: nine done ledger rows, one per kind (Q2, governance_database_created is the ninth)"; else bad "customer-create: the ledger is not nine done rows"; fi
    # R33 item 4: the post-condition behind handToReader -- every tenant secret
    # file is 0600 AND owned by the reader uid (a root:root file is EACCES to the readers).
    # The directory the app env mounts (pooled-stack-proof renders TENANT_SECRETS_DIR into app-blue.env, under
    # the scratch root), not the release tree's secrets/tenants, which holds only .gitkeep (#50 item 4).
    local tsd="${PROOF_TENANT_SECRETS_DIR:-$(sed -n 's/^TENANT_SECRETS_DIR=//p' "$PENV/app-blue.env" 2>/dev/null | tr -d '"' | tail -n1)}" tsf tsbad=0 tsn=0 want_uid="${TENANT_SECRETS_UID:-1000}"
    [[ -n "$tsd" ]] || tsd="$(croot)/secrets/tenants"
    while IFS= read -r tsf; do
        tsn=$(( tsn + 1 ))
        [[ "$(stat -c '%a %u' "$tsf")" == "600 ${want_uid}" ]] || { tsbad=1; info "secret ${tsf}: $(stat -c '%a %u' "$tsf"), want 600 ${want_uid}"; }
    done < <(find "$tsd" -type f ! -name .gitkeep 2>/dev/null)
    if (( tsn > 0 && tsbad == 0 )); then ok "customer-create: ${tsn} tenant secret file(s) are mode 0600 and owned by uid ${want_uid}"; else bad "customer-create: tenant secret files under ${tsd}: ${tsn} found, ownership/mode wrong (want 600 ${want_uid})"; fi
    local acc; acc="$(accounts)"
    if grep -q '# kernel@' <<< "$acc" && grep -q '# calendar@' <<< "$acc" && ! grep -q '# votes@' <<< "$acc"; then
        ok "customer-create: the broker account holds kernel and calendar users, none for votes (no flow, Q4)"
    else bad "customer-create: the broker account's users are not kernel+calendar"; fi
    if grep -qF "    tenant-${X}.kc:" "$(croot)/etc/edge/tenant-${X}.yml" 2>/dev/null; then ok "customer-create: etc/edge/tenant-${X}.yml carries the realm router (Q16, Q17)"; else bad "customer-create: no router file with the realm router"; fi
    local rt
    for rt in "tenant-${X}.kc" "tenant-${X}.signin" "tenant-${Y}.kc" "tenant-${Y}.signin"; do
        edge_wait "http/routers/${rt}@file" || info "Traefik does not report the router ${rt}@file"
    done
    # TASK-043c P1: the STATE, not the presence (the 043b run: all four routers
    # reported, all four disabled by an undeclared @docker middleware).
    local rs
    if rs="$(routers_enabled "$X" "$Y")"; then ok "customer-create: Traefik reports the app, realm and sign-in routers of ${X} and ${Y} enabled with no error"
    else bad "customer-create: Traefik routers are not enabled: ${rs}"; fi
    if edge_served_wait "$(host_of "$X")"; then ok "customer-create: $(host_of "$X") is served by gremion-ui through the edge (${EDGE_SHAPE})"
    else bad "customer-create: $(host_of "$X") is not served (${EDGE_SHAPE}; want 302/303 into /auth/login or 200 with gremion-ui's CSP)"; fi
    # Phase B says where the new customer's roster is: moved to the kernel model, or still in the app tables with
    # the command that moves it. A first create never answers refused, failed or not_asked.
    local rid b
    rid="$(cat "$OUT/ledger/request-${X}.id" 2>/dev/null)" || rid=""
    b="$(q gremion_platform "SELECT message FROM plt.provisioning_request_event WHERE request_id = '${rid}' AND message LIKE '{\"phase\":\"b\"%' ORDER BY at DESC, event_id DESC LIMIT 1")" || b=""
    if jq -e --arg next "adopt-kernel-roster ${X}" '.roster.status == "adopted" or .roster.status == "already_kernel" or (.roster.status == "pending" and .roster.next == $next)' >/dev/null 2>&1 <<< "${b:-{\}}"; then ok "customer-create: phase B reports the roster ($(jq -c .roster <<< "$b"))"
    else bad "customer-create: phase B roster was ${b:-silent}"; fi
    # phase B's answer is not the last word: the host migrates this customer afterwards and switches it
    check_new_user_management "$X"
    check_new_user_management "$Y"
}

phase_customer_create() {
    phase_customer_create_refuse
    phase_customer_create_x
    phase_customer_create_y
    phase_customer_create_check
}

phase_customer_rerun() {
    need_pooled
    local id before after b rid st roster outcome events
    id="$(customer_id "$X")"
    before="$(q gremion_platform "SELECT count(*) FROM plt.provisioning_step WHERE customer_id = '${id}'")"
    roster="$(roster_state "$id")"
    # "Fortsetzen" is a NEW create request with the same args; the engine resumes from the ledger.
    rid="$(panel_create "$X" calendar,votes "$OUT/ledger/dpia.json")" || { bad "customer-rerun: could not queue the second create"; return; }
    st="$(executor_once "$rid" "$OUT/ledger/rerun-x.log")" || true
    if [[ "$st" != succeeded ]]; then tail -n 25 "$OUT/ledger/rerun-x.log" >&2 || true; bad "customer-rerun: the second create (request ${rid}) is ${st:-unknown}"; return; fi
    after="$(q gremion_platform "SELECT count(*) FROM plt.provisioning_step WHERE customer_id = '${id}'")"
    if [[ "$before" == "$after" ]]; then ok "customer-rerun: the ledger is unchanged (${after} rows)"; else bad "customer-rerun: the ledger grew ${before} -> ${after}"; fi
    # The engine's phase lines are the request's events (plt.provisioning_request_event), not stdout.
    b="$(q gremion_platform "SELECT message FROM plt.provisioning_request_event WHERE request_id = '${rid}' AND message LIKE '{\"phase\":\"b\"%' ORDER BY at DESC, event_id DESC LIMIT 1")"
    if [[ "$(jq -c '[.reloaded, .ran]' <<< "${b:-{\}}")" == '[false,[]]' ]]; then ok "customer-rerun: phase B ran nothing and did not reload the broker"; else bad "customer-rerun: phase B was ${b:-silent}"; fi
    # an active customer's roster is never switched by a create: the answer names the command that does
    if [[ "$(jq -c '.roster | [.status, .next]' <<< "${b:-{\}}")" == "[\"not_asked\",\"adopt-kernel-roster ${X}\"]" ]]; then ok "customer-rerun: phase B did not ask for the roster move (not_asked)"; else bad "customer-rerun: phase B roster was ${b:-silent}"; fi
    b="$(q gremion_platform "SELECT message FROM plt.provisioning_request_event WHERE request_id = '${rid}' AND message LIKE '{\"phase\":\"a\"%' ORDER BY at DESC, event_id DESC LIMIT 1")"
    if [[ "$(jq -c '.ran' <<< "${b:-{\}}")" == '[]' ]]; then ok "customer-rerun: phase A ran nothing"; else bad "customer-rerun: phase A ran steps (${b:-silent})"; fi
    # an existing customer: the host runs no migration, sync or adoption, and the outcome names the command
    if [[ "$(roster_state "$id")" == "$roster" ]]; then ok "customer-rerun: roster.source, the kernel-api ledger and the admin grants are unchanged"
    else bad "customer-rerun: the roster state changed: $(roster_state "$id" | tr '\n' ' ')"; fi
    events="$(roster_events "$rid")" || events="unreadable"
    if [[ -z "$events" ]]; then ok "customer-rerun: no migration, catalogue sync or adoption event"; else bad "customer-rerun: step events ${events}"; fi
    outcome="$(request_outcome "$rid")" || outcome=""
    if [[ "$outcome" == *"note: "*"already active"*"adopt-kernel-roster ${X} "* ]]; then ok "customer-rerun: the outcome says the customer was already active and names the command"
    else bad "customer-rerun: outcome ${outcome:-unreadable}"; fi
}

# the repeat command on a customer that is there already: it runs all three steps and changes nothing
phase_customer_roster_repeat() {
    need_pooled
    local id roster out rc=0 dumps log="$OUT/ledger/roster-repeat.log"
    id="$(customer_id "$X")"
    [[ -n "$id" ]] || { bad "customer-roster-repeat: no control row for ${X} (run customer-create first)"; return; }
    roster="$(roster_state "$id")"
    tenant adopt-kernel-roster "$X" --reason "customer-provision-proof: repeat the roster step" > "$log" 2>&1 || rc=$?
    out="$(cat "$log")"
    if (( rc == 0 )); then ok "customer-roster-repeat: gremion-tenant adopt-kernel-roster ${X} exits 0"
    else tail -n 25 "$log" >&2 || true; bad "customer-roster-repeat: exit ${rc}"; fi
    if [[ "$out" == *'"status":"already_kernel"'* ]]; then ok "customer-roster-repeat: the verb answers already_kernel"
    else bad "customer-roster-repeat: the verb did not answer already_kernel (see ${log})"; fi
    if [[ "$(roster_state "$id")" == "$roster" ]]; then ok "customer-roster-repeat: the roster state is unchanged"
    else bad "customer-roster-repeat: the roster state changed: $(roster_state "$id" | tr '\n' ' ')"; fi
    dumps="$(live_dumps)" || dumps=""
    if [[ "$dumps" == *"STATUS:"* && "$dumps" != *"db=t_${id//-/}__kernel "* ]]; then ok "customer-roster-repeat: no live pre-migration dump of ${X}'s kernel database"
    else bad "customer-roster-repeat: dump ledger: ${dumps:-unreadable}"; fi
}

phase_customer_suspend() {
    need_pooled
    # R30 A2 (PRD-OPS-004): the stored-data fingerprint BEFORE suspend; customer-resume
    # compares it with the one taken right after resume. No fingerprint, no suspend:
    # without the baseline the "suspend alters no stored data" line cannot be proven.
    rm -f "$OUT/ledger/fingerprint-before-suspend.txt" "$OUT/ledger/fingerprint-after-resume.txt"
    if data_fingerprint "$X" > "$OUT/ledger/fingerprint-before-suspend.txt"; then
        ok "customer-suspend: stored-data fingerprint of ${X} recorded before suspend ($(grep -c $'\t[0-9]*\t' "$OUT/ledger/fingerprint-before-suspend.txt" || true) table(s), $(sed -n 's/^realm-users\t//p' "$OUT/ledger/fingerprint-before-suspend.txt") realm user(s))"
    else rm -f "$OUT/ledger/fingerprint-before-suspend.txt"; bad "customer-suspend: the stored-data fingerprint of ${X} could not be taken"; return; fi
    # The baseline for "Y is untouched": Y served BEFORE X is suspended (it may still be warming up).
    if edge_served_wait "$(host_of "$Y")"; then ok "customer-suspend: ${Y} is served before ${X} is suspended (${EDGE_SHAPE})"
    else bad "customer-suspend: ${Y} is not served even before the suspend (${EDGE_SHAPE}); the untouched check below would prove nothing"; fi
    tenant suspend "$X" --reason "customer-provision proof: suspend and resume round trip" > "$OUT/ledger/suspend-x.log" 2>&1 || { tail -n 20 "$OUT/ledger/suspend-x.log" >&2; bad "customer-suspend: suspend failed"; return; }
    if [[ "$(q control "SELECT status FROM tenant WHERE slug = '${X}'")" == suspended ]]; then ok "customer-suspend: status suspended"; else bad "customer-suspend: status"; fi
    if [[ "$(skc get "realms/$X" --fields enabled | jq -r .enabled)" == false ]]; then ok "customer-suspend: realm ${X} disabled (no sign-in, no token)"; else bad "customer-suspend: realm still enabled"; fi
    if [[ "$(edge_status "$(host_of "$X")")" == 503 ]]; then ok "customer-suspend: $(host_of "$X") answers 503 (no tenant content)"; else bad "customer-suspend: $(host_of "$X") answers $(edge_status "$(host_of "$X")")"; fi
    if grep -q '# calendar@' <<< "$(accounts)"; then bad "customer-suspend: the calendar broker user is still rendered"; else ok "customer-suspend: the module broker users are evicted"; fi
    local n
    if n="$(principal_count "$XT")" && [[ "$n" == 0 ]]; then ok "customer-suspend: the principal kc-${XT}@ is revoked (R-E5a; principals list rc 0, KC-PRINCIPALS: 0)"
    else bad "customer-suspend: the principal is not provably revoked (principals list: ${n:-failed})"; fi
    # TASK-043c P2: the realm carries no authenticating sender (Keycloak 26.6.1
    # refused the old blank-sender payload and the principal had already been
    # deleted: the 043b run), and a SECOND suspend converges and changes nothing.
    local smtp
    smtp="$(skc get "realms/$X" --fields 'smtpServer(*)' | jq -c '(.smtpServer // {}) | [.user, .from, .auth]')" || smtp=""
    if [[ -n "$smtp" ]] && jq -e '(.[0] // "") == "" and (.[1] // "") == "" and ((.[2] // "") | tostring) != "true"' <<< "$smtp" >/dev/null; then ok "customer-suspend: realm ${X} carries no authenticating sender (smtpServer user/from/auth: ${smtp})"
    else bad "customer-suspend: realm ${X} still carries a sender (smtpServer user/from/auth: ${smtp:-unreadable})"; fi
    if tenant suspend "$X" --reason "customer-provision proof: suspend and resume round trip" > "$OUT/ledger/suspend-x-2.log" 2>&1; then
        if grep -q 'changed=no action=revoked' "$OUT/ledger/suspend-x-2.log" && n="$(principal_count "$XT")" && [[ "$n" == 0 ]] \
           && [[ "$(q control "SELECT status FROM tenant WHERE slug = '${X}'")" == suspended ]]; then ok "customer-suspend: a second suspend exits 0 and changes nothing (REALM-SMTP changed=no, no principal, still suspended)"
        else bad "customer-suspend: the second suspend exited 0 but did not converge to a no-op (see ledger/suspend-x-2.log)"; fi
    else tail -n 20 "$OUT/ledger/suspend-x-2.log" >&2; bad "customer-suspend: a second suspend failed (it must be idempotent)"; fi
    if [[ "$(q control "SELECT status FROM tenant WHERE slug = '${Y}'")" == active ]] && edge_served "$(host_of "$Y")"; then ok "customer-suspend: ${Y} is untouched (active, served: ${EDGE_SHAPE})"
    else bad "customer-suspend: ${Y} was affected (${EDGE_SHAPE})"; fi
}

phase_customer_resume() {
    need_pooled
    tenant resume "$X" --reason "customer-provision proof: suspend and resume round trip" > "$OUT/ledger/resume-x.log" 2>&1 || { tail -n 20 "$OUT/ledger/resume-x.log" >&2; bad "customer-resume: resume failed"; return; }
    # R30 A2 (PRD-OPS-004): taken right after resume, before any request reaches
    # the host; equal to the one customer-suspend took is the only pass.
    local fpv fprc=0
    if [[ ! -s "$OUT/ledger/fingerprint-before-suspend.txt" ]]; then
        bad "customer-resume: no stored-data fingerprint from before suspend (run customer-suspend in the same \${OUT})"
    elif ! data_fingerprint "$X" > "$OUT/ledger/fingerprint-after-resume.txt"; then
        bad "customer-resume: the stored-data fingerprint of ${X} could not be taken after resume"
    else
        fpv="$(node "$ROOT_H/test/host/fixtures/customer-provision/data-fingerprint.mjs" compare \
            "$(host_path "$OUT/ledger/fingerprint-before-suspend.txt")" "$(host_path "$OUT/ledger/fingerprint-after-resume.txt")")" || fprc=$?
        printf '%s rc=%s %s\n' "$(now)" "$fprc" "$(tr '\n' ';' <<< "$fpv")" | ledger fingerprint-compare.txt
        if (( fprc == 0 )); then ok "customer-resume: the stored data of ${X} is unchanged across suspend and resume (every table's row count and checksum, the realm's user count)"
        else bad "customer-resume: suspend/resume altered stored data of ${X}: $(tr '\n' ';' <<< "$fpv")"; fi
    fi
    if [[ "$(q control "SELECT status FROM tenant WHERE slug = '${X}'")" == active ]]; then ok "customer-resume: status active"; else bad "customer-resume: status"; fi
    if [[ "$(skc get "realms/$X" --fields enabled | jq -r .enabled)" == true ]]; then ok "customer-resume: realm enabled"; else bad "customer-resume: realm still disabled"; fi
    if edge_served "$(host_of "$X")"; then ok "customer-resume: $(host_of "$X") is served by gremion-ui again (${EDGE_SHAPE})"
    else bad "customer-resume: $(host_of "$X") is not served (${EDGE_SHAPE})"; fi
    local rs
    if rs="$(routers_enabled "$X" "$Y")"; then ok "customer-resume: Traefik reports both routers of ${X} and of ${Y} enabled with no error"
    else bad "customer-resume: Traefik routers are not enabled: ${rs}"; fi
    if grep -q '# calendar@' <<< "$(accounts)"; then ok "customer-resume: the calendar broker user is back"; else bad "customer-resume: no calendar broker user"; fi
    local n
    if n="$(principal_count "$XT")" && [[ "$n" == 1 ]]; then ok "customer-resume: a fresh principal kc-${XT}@ exists (KC-PRINCIPALS: 1)"
    else bad "customer-resume: no provable principal (principals list: ${n:-failed})"; fi
}

phase_customer_reconcile() {
    need_pooled
    if tenant reconcile "$X" > "$OUT/ledger/reconcile-1.log" 2>&1; then ok "customer-reconcile: ${X} reconciles green"
    else tail -n 20 "$OUT/ledger/reconcile-1.log" >&2; bad "customer-reconcile: ${X} is not green"; fi
    skc update "realms/$X" -s "smtpServer.from=platform@$(penv PLATFORM_DOMAIN)" >/dev/null
    if tenant reconcile "$X" > "$OUT/ledger/reconcile-2.log" 2>&1; then bad "customer-reconcile: a platform@ sender passed"
    elif grep -q 'smtp-server' "$OUT/ledger/reconcile-2.log"; then ok "customer-reconcile: a platform@ sender fails smtp-server"
    else bad "customer-reconcile: the failure does not name smtp-server"; fi
    if tenant reconcile "$X" --apply --reason "customer proof: repair the platform sender by host rotation" > "$OUT/ledger/reconcile-3.log" 2>&1; then ok "customer-reconcile: --apply repaired it by host rotation (Q7)"
    else tail -n 20 "$OUT/ledger/reconcile-3.log" >&2; bad "customer-reconcile: --apply did not repair"; fi
    # Against the laid-out root, as principal_count() runs the host tools: without
    # GREMION_ROOT it read /opt/gremion/etc/env/mail.env ("mail env file not found").
    # Git Bash ONLY: the tool's `mktemp -d` work directory is an MSYS /tmp path,
    # which a native jq.exe cannot open and Docker Desktop mounts as an EMPTY VM
    # directory (measured: "Could not open file /tmp/tmp.X/principals.json",
    # node ENOENT). TMPDIR in host form (C:/...) under ${OUT} serves both; the
    # tool's own trap removes the directory. A Linux host never takes this path.
    local -a tmpenv=()
    if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]]; then
        mkdir -p "$OUT/tmp"; chmod 700 "$OUT/tmp" 2>/dev/null || true
        tmpenv=(TMPDIR="$(host_path "$OUT/tmp")")
    fi
    if env ${tmpenv[@]+"${tmpenv[@]}"} MSYS_NO_PATHCONV=1 GREMION_ROOT="$(host_path "$(croot)")" GREMION_RELEASE_DIR="$ROOT_H" \
        bash "$ROOT/infra/host/bin/gremion-vendor-mail" check-principals --host --no-allowances > "$OUT/ledger/check-principals.log" 2>&1; then
        ok "customer-reconcile: check-principals --no-allowances is green over two customers (Q14)"
    else bad "customer-reconcile: check-principals failed"; fi
}

# Brief section 1 "Admins sign in" (PRD-IDN-005, Q16).
# dashboard_title -- the title segment of the start page in German (the language of a customer): the key is read from
# the page and its text from the catalogue, so a renamed dashboard cannot pass on a stale literal
dashboard_title() {
    local key
    key="$(sed -nE "s/.*<PageTitle title=\{\\\$t\('([^']+)'\)\}.*/\1/p" "$ROOT/gremion-ui/src/routes/+page.svelte" | head -n1 | tr -d '\r')"
    [[ -n "$key" ]] || return 1
    jq -er --arg k "$key" '.[$k] | select(type == "string" and . != "")' < "$ROOT/gremion-ui/src/lib/i18n/messages/de.json" | tr -d '\r'
}
# mailed_sign_in <phase> <file stem> <who> <address> <title> -- the account's way in, as its owner goes it: the newest
# mail to the address (sender, link on the customer's host), password and second factor through that link, then a
# sign-in at the app that ends on the start page. Reads host, dom, realm_url, port and tls of the calling phase.
mailed_sign_in() {
    local P="$1" stem="$2" who="$3" to="$4" title="$5" out
    if ! imap_fetch "$to" "$OUT/secrets/${stem}.eml"; then
        bad "${P}: no execute-actions mail to ${to} reached roles@ on Stalwart"; return 0
    fi
    if out="$(session mail-link --mail-file "$(host_path "$OUT/secrets/${stem}.eml")" --from "kc-${XT}@${dom}" \
            --realm-url "$realm_url" --link-out "$(host_path "$OUT/secrets/${stem}.link")" 2> "$OUT/ledger/${stem}-mail.err")"; then
        printf '%s %s\n' "$(now)" "$out" | ledger admin-mail.log
        ok "${P}: the execute-actions mail to ${to} is from kc-${XT}@${dom} and links under ${realm_url}"
    else bad "${P}: the mail to ${to}: $(tail -n1 "$OUT/ledger/${stem}-mail.err")"; return 0; fi
    printf 'Admin-%s-%s\n' "$(gen)" "Aa1!" | secret_file "${stem}-pw"
    if out="$(session activate --link-file "$(host_path "$OUT/secrets/${stem}.link")" --resolve "${host}=https://127.0.0.1:${port}" \
            ${tls[@]+"${tls[@]}"} --new-password-file "$(host_path "$OUT/secrets/${stem}-pw")" \
            --totp-secret-out "$(host_path "$OUT/secrets/${stem}-totp")" 2> "$OUT/ledger/${stem}-activate.err")"; then
        printf '%s %s\n' "$(now)" "$(jq -c 'del(.trace)' <<< "$out")" | ledger admin-activate.log
        ok "${P}: ${who} completed UPDATE_PASSWORD and CONFIGURE_TOTP through the link ($(jq -c .kinds <<< "$out"))"
    else bad "${P}: ${who} could not complete the actions: $(tail -n1 "$OUT/ledger/${stem}-activate.err")"; return 0; fi
    # --title: rendered "<segment> – <product>"
    if out="$(session signin --app "https://${host}" --realm-url "$realm_url" --user "$to" --title "$title" \
            --password-file "$(host_path "$OUT/secrets/${stem}-pw")" --totp-secret-in "$(host_path "$OUT/secrets/${stem}-totp")" \
            --resolve "${host}=https://127.0.0.1:${port}" ${tls[@]+"${tls[@]}"} 2> "$OUT/ledger/${stem}-signin.err")"; then
        printf '%s %s\n' "$(now)" "$(jq -c 'del(.trace)' <<< "$out")" | ledger admin-signin.log
        # A sign-in at the app asks for the password; the second factor belongs to the step-up. So the password and
        # the start page are required, and the line names whatever was asked.
        if jq -e '.path == "/" and (.kinds | index("password") != null)' >/dev/null 2>&1 <<< "$out"; then
            ok "${P}: ${who} signed in through $(jq -r '"\(.authorize), asked for \(.kinds | join(", "))"' <<< "$out" | tr -d '\r'); / answered 200 with the dashboard PageTitle"
        else bad "${P}: ${who} sign-in: not asked for the password, or not ending on /: ${out}"; fi
    else bad "${P}: ${who} sign-in: $(tail -n1 "$OUT/ledger/${stem}-signin.err") ${out}"; fi
}

phase_customer_admins() {
    need_pooled
    local dom host realm_url port tiss disc role krole addr uid title
    local -a tls=()
    # A fresh ${OUT} (no panel phase before it) has no secrets directory:
    # imap_fetch's `> $OUT/secrets/admin-<role>.eml` failed on every try
    # (measured: 40 x "No such file or directory"), read as "no mail arrived".
    mkdir -p "$OUT/secrets"; chmod 700 "$OUT/secrets" 2>/dev/null || true
    title="$(dashboard_title)" || die "customer-admins: no title of the start page (gremion-ui/src/routes/+page.svelte, messages/de.json)"
    dom="$(penv PLATFORM_DOMAIN)"; host="$(host_of "$X")"; realm_url="https://${host}/auth/realms/${X}"
    port="$(penv EDGE_HTTPS_PORT)"; port="${port:-443}"
    scratch_tls && tls=(--insecure yes)
    # Q16: the realm's discovery through the customer's OWN host (the realm router).
    tiss="$(q control "SELECT issuer FROM tenant WHERE slug = '${X}'")"
    disc="$(curl -ksS --max-time 20 --resolve "${host}:${port}:127.0.0.1" \
        "https://${host}:${port}/auth/realms/${X}/.well-known/openid-configuration" 2>/dev/null | jq -r '.issuer // empty' 2>/dev/null)" || disc=""
    if [[ -n "$disc" && "$disc" == "$realm_url" && "$tiss" == "$realm_url" ]]; then
        ok "customer-admins: discovery through https://${host}/auth/realms/${X} names issuer ${disc} = tenant.issuer"
    else bad "customer-admins: discovery issuer '${disc:-none}', tenant.issuer '${tiss:-none}', want ${realm_url}"; fi
    for role in it rat; do
        [[ "$role" == it ]] && krole=it-admin || krole=council-admin
        addr="$(admin_addr "$X" "$role")"
        uid="$(skc get users -r "$X" -q "email=${addr}" --fields id | jq -r '.[0].id // empty')"
        if [[ -n "$uid" ]] && skc get "users/${uid}/role-mappings/realm" -r "$X" | jq -e --arg r "$krole" 'any(.[]; .name == $r)' >/dev/null; then
            ok "customer-admins: ${addr} holds the realm role ${krole}"
        else bad "customer-admins: ${addr} is absent or lacks the realm role ${krole}"; fi
        mailed_sign_in customer-admins "admin-${role}" "$krole" "$addr" "$title"
    done
}

# The person customer-kernel-token invited through the app goes the same way in.
phase_customer_invited() {
    need_pooled no-operator
    [[ -n "$(scratch_stack)" ]] || die "customer-invited signs a person in: a scratch pooled stack only"
    local dom host realm_url port title
    local -a tls=()
    mkdir -p "$OUT/secrets" "$OUT/ledger"; chmod 700 "$OUT/secrets" 2>/dev/null || true
    title="$(dashboard_title)" || die "customer-invited: no title of the start page (gremion-ui/src/routes/+page.svelte, messages/de.json)"
    dom="$(penv PLATFORM_DOMAIN)"; host="$(host_of "$X")"; realm_url="https://${host}/auth/realms/${X}"
    port="$(penv EDGE_HTTPS_PORT)"; port="${port:-443}"
    scratch_tls && tls=(--insecure yes)
    mailed_sign_in customer-invited invited "the invited person" "$(admin_addr "$X" invited)" "$title"
}

# ── a forgotten password ───────────────────────────────────────────────────
theme_line() { # <login|email> <key> -- the German line of the gremion theme
    sed -n "s/^$2=//p" "$ROOT/docker/keycloak/themes/gremion/$1/messages/messages_de.properties" | head -n1 | tr -d '\r'
}
# the German subject of the reset mail: the gremion theme's line, else its parent's, from the served sign-in service
reset_subject() {
    local cid jar="$OUT/ledger/kc-themes.jar"
    cid="$(svc state keycloak)" || return 1
    [[ -n "$cid" ]] || return 1
    docker exec "$cid" sh -c 'cat /opt/keycloak/lib/lib/main/org.keycloak.keycloak-themes-[0-9]*.jar' > "$jar" || return 1
    [[ -s "$jar" ]] || return 1
    session theme-text --jar-file "$(host_path "$jar")" --kind email --key passwordResetSubject \
        --theme-file "$(host_path "$ROOT/docker/keycloak/themes/gremion/email/messages/messages_de.properties")"
}
# addresses and links never reach the output of this phase
mask_text() { sed -E -e 's#[A-Za-z][A-Za-z0-9+.-]*://[^[:space:]"]+#<link>#g' -e 's#[^[:space:]"<>(),;:=]+@[^[:space:]"<>(),;:]+#<address>#g'; }
reset_err() { tail -n1 "$1" 2>/dev/null | mask_text || true; }
reset_mail_log() { # what the sign-in service logged about mail since the phase began
    # the reason a mail server gave stands below the record, on lines without a level
    docker logs --since "$since" "$(svc state keycloak)" 2>&1 | awk '
        / (WARN|ERROR) / { mail = tolower($0) ~ /mail|smtp/; if (mail) print; next }
        /^[0-9][0-9][0-9][0-9]-/ { mail = 0; next }
        mail && (nested || /^Caused by: /) { print }
        { nested = /nested exception is:/ }
    ' | tail -n8 | mask_text | tr '\n' ' ' || true
}
# reset_ask <stem> <host> <realm url> <what is typed> [more options] -- reads link_text, sent, port, tls of the phase
reset_ask() {
    local stem="$1" h="$2" r="$3" typed="$4"; shift 4
    session reset-ask --app "https://${h}" --realm-url "$r" --link-text "$link_text" --says "$sent" --ask "$typed" "$@" \
        --resolve "${h}=https://127.0.0.1:${port}" ${tls[@]+"${tls[@]}"} 2> "$OUT/ledger/${stem}-ask.err"
}
reset_judge_asked() { # <label> <answer> <stem> -- a name was asked for and the page says the mail is on its way
    if jq -e '.nameForm == true and .says == true and .status == 200' >/dev/null 2>&1 <<< "$2"; then
        ok "$1: the served form takes the name and the page says the mail is on its way"
    else bad "$1: the answer was not the expected page: $(jq -c . <<< "$2" 2>/dev/null || true) $(reset_err "$OUT/ledger/$3-ask.err")"; fi
}
# reset_one_mail <label> <mark> <stem> <to> <sender> <realm url> -- exactly one mail came after the mark, and it is the
# one asked for; its link goes to ${OUT}/secrets/<stem>.link. RESET_WAITED: the seconds from RESET_SINCE to its arrival
reset_one_mail() {
    local label="$1" mark="$2" stem="$3" to="$4" from="$5" realm="$6" new="" count tries out
    RESET_WAITED=""
    for (( tries = 0; tries < 30; tries++ )); do
        if new="$(imap_new "$mark")" && [[ -n "$new" ]]; then break; fi
        sleep 3
    done
    if [[ -z "$new" ]]; then
        if imap_new "$mark" >/dev/null; then bad "${label}: no new mail reached the mailbox. The sign-in service logged: $(reset_mail_log)"
        else bad "${label}: the mailbox could not be read"; fi
        return 1
    fi
    RESET_WAITED=$(( SECONDS - RESET_SINCE ))
    sleep 10 # a second mail would follow the first
    new="$(imap_new "$mark")" || { bad "${label}: the mailbox could not be read"; return 1; }
    count="$(wc -w <<< "$new" | tr -d ' ')"
    (( count == 1 )) || { bad "${label}: ${count} new mails reached the mailbox, want one"; return 1; }
    imap_get "$new" "$OUT/secrets/${stem}.eml" || { bad "${label}: the new mail could not be fetched"; return 1; }
    if out="$(session mail-link --mail-file "$(host_path "$OUT/secrets/${stem}.eml")" --from "$from" --realm-url "$realm" \
            --to "$to" --subject "$subject" --link-out "$(host_path "$OUT/secrets/${stem}.link")" 2> "$OUT/ledger/${stem}-mail.err")"; then
        printf '%s %s\n' "$(now)" "$out" | ledger reset-mail.log
        ok "${label}: exactly one new mail, from the customer's own sender to the account's address, subject '${subject}', its link on the customer's own host (${RESET_WAITED} s)"
    else bad "${label}: the new mail: $(reset_err "$OUT/ledger/${stem}-mail.err")"; return 1; fi
}

# "Passwort vergessen?" on the served sign-in page, as a person goes it, with the mails at Stalwart. It changes the
# first administrator's password, so it runs once per customer: the password on file is tried before anything is asked.
phase_customer_reset() {
    need_pooled no-operator
    [[ -n "$(scratch_stack)" ]] || die "customer-reset sets a new password: a scratch pooled stack only"
    mkdir -p "$OUT/secrets" "$OUT/ledger"; chmod 700 "$OUT/secrets" 2>/dev/null || true
    local P="customer-reset" since title link_text sent subject dom host realm_url port it_addr rat_addr out mark first uid factors
    local name nobody waited="" changed=0 require label yhost yrealm yaddr pending totp earlier newest again shown
    local -a tls=() web app
    since="$(date -u +%FT%TZ)"
    title="$(dashboard_title)" || die "customer-reset: no title of the start page (gremion-ui/src/routes/+page.svelte, messages/de.json)"
    link_text="$(theme_line login doForgotPassword)"; sent="$(theme_line login emailSentMessage)"
    again="$(theme_line login reauthenticate)"
    [[ -n "$link_text" && -n "$sent" && -n "$again" ]] \
        || die "customer-reset: the gremion theme names no link, no sent message or no notice to sign in again"
    dom="$(penv PLATFORM_DOMAIN)"; host="$(host_of "$X")"; realm_url="https://${host}/auth/realms/${X}"
    port="$(penv EDGE_HTTPS_PORT)"; port="${port:-443}"
    scratch_tls && tls=(--insecure yes)
    web=(--resolve "${host}=https://127.0.0.1:${port}" ${tls[@]+"${tls[@]}"})
    app=(--app "https://${host}" --realm-url "$realm_url")
    it_addr="$(admin_addr "$X" it)"; rat_addr="$(admin_addr "$X" rat)"

    # 0. before any request
    [[ -s "$OUT/secrets/admin-it-pw" && -s "$OUT/secrets/admin-it-totp" ]] \
        || { bad "${P}: customer-admins left no sign-in of the first administrator: run it first"; return 0; }
    if session signin "${app[@]}" --user "$it_addr" --title "$title" --password-file "$(host_path "$OUT/secrets/admin-it-pw")" \
            --totp-secret-in "$(host_path "$OUT/secrets/admin-it-totp")" "${web[@]}" >/dev/null 2> "$OUT/ledger/reset-before.err"; then
        ok "${P}: the first administrator signs in with the password on file"
    else
        bad "${P}: the password on file does not sign in (this phase changes it: once per customer, on a fresh stack): $(reset_err "$OUT/ledger/reset-before.err")"
        return 0
    fi
    subject="$(reset_subject)" || subject=""
    [[ -n "$subject" ]] || { bad "${P}: the German subject of the reset mail could not be read from the sign-in service"; return 0; }
    imap_ready
    mark="$(imap_mark)" || { bad "${P}: the mailbox could not be read, so nothing is asked"; return 0; }

    # 1. by e-mail address
    RESET_SINCE=$SECONDS
    first="$(reset_ask reset-it "$host" "$realm_url" "$it_addr")" || first=""
    reset_judge_asked "${P}: case 1, by e-mail address" "$first" reset-it
    if reset_one_mail "${P}: case 1" "$mark" reset-it "$it_addr" "kc-${XT}@${dom}" "$realm_url"; then
        waited="$RESET_WAITED"
        uid="$(skc get users -r "$X" -q "email=${it_addr}" --fields id | jq -r '.[0].id // empty' | tr -d '\r')" || uid=""
        factors="$(skc get "users/${uid}/credentials" -r "$X" | jq -r '[.[] | "\(.type):\(.userLabel // "")"] | join(",")' | tr -d '\r')" || factors=""
        require=update-password
        [[ ",${factors}" != *,otp:* ]] || require=update-password,configure-totp
        label="reset-$(date +%s)"
        printf 'Admin-%s-%s\n' "$(gen)" "Aa1!" | secret_file admin-it-reset-pw
        rm -f "$OUT/secrets/admin-it-reset-totp"
        if [[ -z "$uid" || -z "$factors" ]]; then
            bad "${P}: case 1: the account's sign-in data could not be read, so the link is not followed"
        elif out="$(session activate --link-file "$(host_path "$OUT/secrets/reset-it.link")" --require "$require" --totp-label "$label" \
                --new-password-file "$(host_path "$OUT/secrets/admin-it-reset-pw")" \
                --totp-secret-out "$(host_path "$OUT/secrets/admin-it-reset-totp")" "${web[@]}" 2> "$OUT/ledger/reset-activate.err")"; then
            printf '%s %s\n' "$(now)" "$(jq -c 'del(.trace)' <<< "$out")" | ledger reset-pages.log
            ok "${P}: case 1: a new password is set through the mailed link; the kinds of pages are recorded"
            changed=1
        else bad "${P}: case 1: the link did not set a new password: $(jq -c '{kinds, ended}' <<< "$out" 2>/dev/null || true) $(reset_err "$OUT/ledger/reset-activate.err")"; fi
    fi
    totp="$OUT/secrets/admin-it-reset-totp"; [[ -s "$totp" ]] || totp="$OUT/secrets/admin-it-totp"
    if (( changed )); then
        if out="$(session signin "${app[@]}" --user "$it_addr" --title "$title" --password-file "$(host_path "$OUT/secrets/admin-it-reset-pw")" \
                --totp-secret-in "$(host_path "$totp")" "${web[@]}" 2> "$OUT/ledger/reset-signin.err")" \
                && jq -e '.path == "/" and (.kinds | index("password") != null)' >/dev/null 2>&1 <<< "$out"; then
            ok "${P}: case 1: the new password signs in at the app and ends on the start page"
        else bad "${P}: case 1: the new password does not sign in: $(reset_err "$OUT/ledger/reset-signin.err")"; fi
        if session signin "${app[@]}" --user "$it_addr" --title "$title" --password-file "$(host_path "$OUT/secrets/admin-it-pw")" \
                --totp-secret-in "$(host_path "$totp")" --expect password-refused "${web[@]}" >/dev/null 2> "$OUT/ledger/reset-old.err"; then
            ok "${P}: case 1: the old password is refused"
        else bad "${P}: case 1: the old password is not refused: $(reset_err "$OUT/ledger/reset-old.err")"; fi
    fi

    # 2. by the neutral user name
    name="$(skc get users -r "$X" -q "email=${rat_addr}" --fields username | jq -r '.[0].username // empty' | tr -d '\r')" || name=""
    if [[ -z "$name" || "$name" == *@* ]]; then
        bad "${P}: case 2: the second administrator has no user name of its own, only an address"
    elif mark="$(imap_mark)"; then
        RESET_SINCE=$SECONDS
        out="$(reset_ask reset-rat "$host" "$realm_url" "$name")" || out=""
        reset_judge_asked "${P}: case 2, by the user name" "$out" reset-rat
        reset_one_mail "${P}: case 2" "$mark" reset-rat "$rat_addr" "kc-${XT}@${dom}" "$realm_url" || true
    else bad "${P}: case 2: the mailbox could not be read, so nothing is asked"; fi

    # 3. an address that no account has: the same page, and no mail for as long as case 1 needed
    nobody="$(admin_addr "$X" nobody)"
    out="$(skc get users -r "$X" -q "email=${nobody}" --fields id | jq -r 'length' | tr -d '\r')" || out=""
    if [[ -z "$waited" ]]; then
        bad "${P}: case 3 is not judged: case 1 did not end with one accepted mail, so no wait would prove anything"
    elif [[ "$out" != 0 ]]; then
        bad "${P}: case 3: an account holds the address meant for nobody, or that could not be read"
    elif mark="$(imap_mark)"; then
        out="$(reset_ask reset-nobody "$host" "$realm_url" "$nobody")" || out=""
        if [[ -n "$out" ]] && [[ "$(jq -cS . <<< "$out" 2>/dev/null)" == "$(jq -cS . <<< "$first" 2>/dev/null)" ]]; then
            ok "${P}: case 3: an address that no account has gets the same page"
        else bad "${P}: case 3: not the page an account gets: $(jq -c . <<< "$out" 2>/dev/null || true) against $(jq -c . <<< "$first" 2>/dev/null || true)"; fi
        sleep $(( waited + 15 ))
        if ! out="$(imap_new "$mark")"; then bad "${P}: case 3: the mailbox could not be read, so 'no mail' cannot be told"
        elif [[ -n "$out" ]]; then bad "${P}: case 3: a mail went out for an address nobody has"
        else ok "${P}: case 3: no mail within $(( waited + 15 )) s"; fi
    else bad "${P}: case 3: the mailbox could not be read, so nothing is asked"; fi

    # 4. still signed in: asked for the password again, the person presses the link
    if (( ! changed )); then
        bad "${P}: case 4 is not run: case 1 left no new password to sign in with"
    elif mark="$(imap_mark)"; then
        RESET_SINCE=$SECONDS
        out="$(reset_ask reset-signed-in "$host" "$realm_url" "$it_addr" --signed-in-user "$it_addr" \
            --password-file "$(host_path "$OUT/secrets/admin-it-reset-pw")" --totp-secret-in "$(host_path "$totp")" \
            --or-says "$again")" || out=""
        # after the password was asked for again, the page may show the notice to sign in again instead
        shown="$(jq -r 'if .nameForm != false or .status != 200 then empty
            elif .says == true then "that a mail is on its way"
            elif .orSays == true then "the notice to sign in again"
            else empty end' 2>/dev/null <<< "$out" | tr -d '\r')" || shown=""
        if [[ -n "$shown" ]]; then
            printf '%s signed-in %s\n' "$(now)" "$out" | ledger reset-mail.log
            ok "${P}: case 4: a signed-in person is not asked for a name, and the page shows ${shown}"
        else bad "${P}: case 4: a signed-in person saw: $(jq -c . <<< "$out" 2>/dev/null || true) $(reset_err "$OUT/ledger/reset-signed-in-ask.err")"; fi
        reset_one_mail "${P}: case 4" "$mark" reset-signed-in "$it_addr" "kc-${XT}@${dom}" "$realm_url" || true
    else bad "${P}: case 4: the mailbox could not be read, so nothing is asked"; fi

    # 5. an account that never finished its first mail: the other customer's first administrator
    yhost="$(host_of "$Y")"; yrealm="https://${yhost}/auth/realms/${Y}"; yaddr="$(admin_addr "$Y" it)"
    pending="$(skc get users -r "$Y" -q "email=${yaddr}" --fields requiredActions | jq -r '.[0].requiredActions // [] | length' | tr -d '\r')" || pending=""
    if [[ ! "$pending" =~ ^[1-9] ]]; then
        bad "${P}: case 5: the account of ${Y} is absent or has been through its first mail"
    # the app readies a customer at its first visit and answers 503 until then
    elif ! edge_served_wait "$yhost"; then
        bad "${P}: case 5: ${Y} is not served ($(mask_text <<< "$EDGE_SHAPE")), so nothing is asked"
    elif mark="$(imap_mark)"; then
        RESET_SINCE=$SECONDS
        out="$(reset_ask reset-pending "$yhost" "$yrealm" "$yaddr")" || out=""
        reset_judge_asked "${P}: case 5, never through the first mail" "$out" reset-pending
        reset_one_mail "${P}: case 5" "$mark" reset-pending "$yaddr" "kc-${Y//-/_}@${dom}" "$yrealm" || true
    else bad "${P}: case 5: the mailbox could not be read, so nothing is asked"; fi

    # 6. recorded in the ledger, not judged
    if (( changed )); then
        factors="$(skc get "users/${uid}/credentials" -r "$X" | jq -r '[.[] | "\(.type):\(.userLabel // "")"] | join(",")' | tr -d '\r')" || factors=unread
        earlier="$(session factor "${app[@]}" --user "$it_addr" --password-file "$(host_path "$OUT/secrets/admin-it-reset-pw")" \
            --totp-secret-in "$(host_path "$OUT/secrets/admin-it-totp")" --otp-label proof "${web[@]}" 2> "$OUT/ledger/reset-factor.err" | jq -r .otp | tr -d '\r')" || earlier=undetermined
        newest="$(session factor "${app[@]}" --user "$it_addr" --password-file "$(host_path "$OUT/secrets/admin-it-reset-pw")" \
            --totp-secret-in "$(host_path "$totp")" --otp-label "$label" "${web[@]}" 2>> "$OUT/ledger/reset-factor.err" | jq -r .otp | tr -d '\r')" || newest=undetermined
        printf '%s factors [%s] earlier=%s newest=%s\n' "$(now)" "$factors" "$earlier" "$newest" | ledger reset-factors.log
    fi
}

# ── admins rehearsal (scratch; plain docker run) ───────────────────────────
RH_NET="${STACK}-rh-net"
RH_KC="${STACK}-rh-kc"
RH_SINK="${STACK}-rh-sink"
RH_REALM=proof-r
RH_HOST=rat.proof-r.test
NODE_IMAGE="node:26.13.0-alpine@sha256:c6ad9e9c1d80f6eb607c26b4b0a132ff7a2344fad1c78ea3baa2a7d4c8de6d94"
rh_set() { mkdir -p "$OUT"; printf '%s=%s\n' "$1" "$2" >> "$OUT/rehearsal.env"; }
rh_get() { [[ -f "$OUT/rehearsal.env" ]] || die "no ${OUT}/rehearsal.env: run rehearsal-up first"; sed -n "s/^$1=//p" "$OUT/rehearsal.env" | tail -n1; }
rkc() { docker exec -i "$RH_KC" /opt/keycloak/bin/kcadm.sh "$@"; }

phase_rehearsal_up() {
    require_scratch rehearsal-up
    mkdir -p "$OUT/ledger"; : > "$OUT/rehearsal.env"
    gen | secret_file rh-kc-admin
    local p; p="$(free_port)"; rh_set RH_KC_PORT "$p"
    docker network inspect "$RH_NET" >/dev/null 2>&1 || docker network create "$RH_NET" >/dev/null
    docker run -d --name "$RH_SINK" --network "$RH_NET" --tmpfs /out \
        -v "$(host_path "$ROOT/test/host/fixtures/customer-provision/smtp-sink.mjs"):/sink.mjs:ro" "$NODE_IMAGE" node /sink.mjs >/dev/null
    # Configured like the pooled stack's Keycloak (docker-compose.yml, .prod.yml):
    # no --hostname, so every URL it builds follows the request -- or the
    # realm's frontendUrl.
    KC_BOOTSTRAP_ADMIN_PASSWORD="$(cat "$OUT/secrets/rh-kc-admin")" docker run -d --name "$RH_KC" --network "$RH_NET" \
        -p "127.0.0.1:${p}:8080" -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD \
        -e KC_HOSTNAME_STRICT=false -e KC_PROXY_HEADERS=xforwarded -e KC_HTTP_RELATIVE_PATH=/auth -e KC_HTTP_ENABLED=true \
        -v "$(host_path "$ROOT/docker/keycloak/themes"):/opt/keycloak/themes:ro" "$KC_IMAGE" start-dev >/dev/null
    ok "rehearsal-up: ${RH_SINK} and ${RH_KC} (no --hostname, the gremion theme) on 127.0.0.1:${p}"
}

rh_mail_to() { # <address> <out file>: the newest message the sink stored for it
    local f
    for _ in $(seq 1 20); do
        f="$(docker exec "$RH_SINK" sh -c 'grep -l -i "^To: .*$0" /out/*.eml 2>/dev/null | sort | tail -n1' "$1" || true)"
        if [[ -n "$f" ]]; then ( umask 077; docker exec "$RH_SINK" cat "$f" > "$2" ); [[ -s "$2" ]] && return 0; fi
        sleep 1
    done
    return 1
}

phase_rehearsal_run() {
    require_scratch rehearsal-run
    local p realm_url addr uid out n_before RH_APP_URL
    p="$(rh_get RH_KC_PORT)"; realm_url="http://${RH_HOST}:${p}/auth/realms/${RH_REALM}"; RH_APP_URL="http://${RH_HOST}:${p}"
    addr="roles+${RH_REALM}-it@proof.test"
    local s=0
    until curl -fsS "http://127.0.0.1:${p}/auth/realms/master" >/dev/null 2>&1; do (( s++ < 60 )) || die "keycloak never answered"; sleep 3; done
    KC_LOGIN_PASSWORD="$(cat "$OUT/secrets/rh-kc-admin")" docker exec -e KC_LOGIN_PASSWORD "$RH_KC" sh -c \
        '/opt/keycloak/bin/kcadm.sh config credentials --server http://127.0.0.1:8080/auth --realm master --user admin --password "$KC_LOGIN_PASSWORD" >/dev/null'
    # The realm as the provisioner makes it, in the parts this flow touches:
    # the gremion login theme, the base OTP policy, the customer's own sender.
    rkc create realms -s "realm=${RH_REALM}" -s enabled=true -s sslRequired=external -s loginTheme=gremion \
        -s otpPolicyType=totp -s otpPolicyAlgorithm=HmacSHA1 -s otpPolicyDigits=6 -s otpPolicyPeriod=30 \
        -s "smtpServer.host=${RH_SINK}" -s smtpServer.port=2525 -s "smtpServer.from=kc-proof_r@proof.test" >/dev/null
    # Q16 shape: the stand-in client's callback is on the realm's OWN host, as
    # gremion-ui's is (review r4 HIGH: a separate app host hid a driver that
    # stopped on Keycloak's first page).
    rkc create clients -r "$RH_REALM" -s clientId=rehearsal-app -s publicClient=true -s standardFlowEnabled=true \
        -s "redirectUris=[\"${RH_APP_URL}/auth/callback/keycloak\"]" >/dev/null
    uid="$(rkc create users -r "$RH_REALM" -s "username=${addr}" -s "email=${addr}" -s enabled=true \
        -s 'requiredActions=["UPDATE_PASSWORD","CONFIGURE_TOTP"]' -i | tr -d '\r')"
    # 1. WITHOUT frontendUrl (the provisioner before r4): the admin call goes to
    #    the internal address, and so does the mailed link -- refused.
    printf '["UPDATE_PASSWORD","CONFIGURE_TOTP"]' | rkc update "users/${uid}/execute-actions-email" -r "$RH_REALM" -q lifespan=3600 -f - >/dev/null
    rh_mail_to "$addr" "$OUT/secrets/rh-mail-1.eml" || die "the sink stored no execute-actions mail"
    if out="$(session mail-link --mail-file "$(host_path "$OUT/secrets/rh-mail-1.eml")" --from kc-proof_r@proof.test \
            --realm-url "$realm_url" --link-out "$(host_path "$OUT/secrets/rh-link-1")" 2>&1)"; then
        bad "rehearsal: a realm without frontendUrl mailed a link under ${realm_url} (${out})"
    else ok "rehearsal: without frontendUrl the link names the admin call's address and mail-link refuses it ($(grep -o 'no execute-actions link.*' <<< "$out" | head -n1))"; fi
    # 2. WITH the realm doc's frontendUrl (realm-doc.ts frontendUrlFor).
    rkc update "realms/${RH_REALM}" -s "attributes.frontendUrl=http://${RH_HOST}:${p}/auth" >/dev/null
    n_before="$(docker exec "$RH_SINK" sh -c 'ls /out | wc -l' | tr -d ' \r')"
    printf '["UPDATE_PASSWORD","CONFIGURE_TOTP"]' | rkc update "users/${uid}/execute-actions-email" -r "$RH_REALM" -q lifespan=3600 -f - >/dev/null
    for _ in $(seq 1 20); do [[ "$(docker exec "$RH_SINK" sh -c 'ls /out | wc -l' | tr -d ' \r')" -gt "$n_before" ]] && break; sleep 1; done
    rh_mail_to "$addr" "$OUT/secrets/rh-mail-2.eml" || die "the sink stored no second mail"
    if out="$(session mail-link --mail-file "$(host_path "$OUT/secrets/rh-mail-2.eml")" --from kc-proof_r@proof.test \
            --realm-url "$realm_url" --link-out "$(host_path "$OUT/secrets/rh-link-2")" 2> "$OUT/ledger/rh-mail.err")"; then
        ok "rehearsal: with frontendUrl the real Keycloak mail parses: $(jq -c . <<< "$out")"
    else bad "rehearsal: mail-link on the frontendUrl mail: $(tail -n1 "$OUT/ledger/rh-mail.err")"; return; fi
    printf 'Admin-%s-%s\n' "$(gen)" "Aa1!" | secret_file rh-pw
    if out="$(session activate --link-file "$(host_path "$OUT/secrets/rh-link-2")" --resolve "${RH_HOST}=http://127.0.0.1:${p}" \
            --new-password-file "$(host_path "$OUT/secrets/rh-pw")" --totp-secret-out "$(host_path "$OUT/secrets/rh-totp")" \
            2> "$OUT/ledger/rh-activate.err")"; then
        ok "rehearsal: activate completed $(jq -c .kinds <<< "$out") and ended on: $(jq -r .page <<< "$out" | cut -c1-80)"
    else bad "rehearsal: activate: $(tail -n1 "$OUT/ledger/rh-activate.err") ${out}"; return; fi
    local az cb
    cb="$(jq -rn --arg u "${RH_APP_URL}/auth/callback/keycloak" '$u|@uri')"
    az="${realm_url}/protocol/openid-connect/auth?client_id=rehearsal-app&response_type=code&scope=openid&redirect_uri=${cb}&state=t043"
    if out="$(session signin --app "$RH_APP_URL" --authorize-url "$az" --stop-host "$RH_HOST" --realm-url "$realm_url" \
            --user "$addr" --password-file "$(host_path "$OUT/secrets/rh-pw")" --totp-secret-in "$(host_path "$OUT/secrets/rh-totp")" \
            --resolve "${RH_HOST}=http://127.0.0.1:${p}" 2> "$OUT/ledger/rh-signin.err")"; then
        ok "rehearsal: signin through the gremion theme with password + TOTP: $(jq -c . <<< "$out")"
    else bad "rehearsal: signin: $(tail -n1 "$OUT/ledger/rh-signin.err") ${out}"; fi
    printf '%s rehearsal-run\n' "$(now)" | ledger run.log
}

phase_rehearsal_down() {
    require_scratch rehearsal-down
    docker rm -f -v "$RH_KC" "$RH_SINK" >/dev/null 2>&1 || true
    docker network rm "$RH_NET" >/dev/null 2>&1 || true
    if [[ -z "$(docker ps -aq --filter "name=^${STACK}-rh-")$(docker network ls -q --filter "name=^${RH_NET}$")" ]]; then
        ok "rehearsal-down: no ${STACK}-rh-* container or network remains"
    else bad "rehearsal-down left resources"; fi
}

# ── TASK-084-a: the governance database per customer (kind 9; brief A3-A7) ────
# Every assertion reads the running governance-postgres (and the stack's
# containers), never the repo. The two customers are proof-x and proof-y (run
# customer-create first). A credential is read from its 0600 file into a
# variable and handed to psql by a name-only -e; nothing here prints one.
tenant_secrets_dir() { # the directory the app env mounts at /run/secrets/tenants (see create-check)
    local d="${PROOF_TENANT_SECRETS_DIR:-$(sed -n 's/^TENANT_SECRETS_DIR=//p' "$PENV/app-blue.env" 2>/dev/null | tr -d '"' | tail -n1)}"
    [[ -n "$d" ]] || d="$(croot)/secrets/tenants"
    printf '%s' "$d"
}
stack_cids() { # <service> -- container ids of that compose service in any project of this pooled stack
    docker ps -a --filter "label=com.docker.compose.service=$1" --format '{{.ID}} {{.Label "com.docker.compose.project"}}' \
        | tr -d '\r' | awk -v p="${PSTACK}-" 'index($2, p) == 1 { print $1 }'
}
one_line() { tr '\r\n' '  ' | sed 's/  */ /g; s/ $//'; }

gov_a3() { # <slug> <customer id> -- created through the 043d path
    local slug="$1" id="$2" hex db tok lock got want
    hex="${id//-/}"; db="t_${hex}__governance"; tok="${slug//-/_}"
    if [[ "$(q gremion_platform "SELECT count(*) FROM plt.provisioning_step WHERE customer_id = '${id}' AND step_kind = 'governance_database_created' AND status = 'done'")" == 1 ]]; then
        ok "customer-governance-db A3: ${slug} has one done governance_database_created ledger row"
    else bad "customer-governance-db A3: ${slug} has no (or more than one) done governance_database_created row"; fi
    if [[ "$(qg postgres "SELECT count(*) FROM pg_database WHERE datname = '${db}'")" == 1 ]]; then ok "customer-governance-db A3: governance-postgres holds ${db}"
    else bad "customer-governance-db A3: governance-postgres has no ${db}"; return; fi
    got="$(qg "$db" "SELECT count(*) || ':' || min(customer_id::text) || ':' || min(tenant_token) || ':' || min(context_code) FROM gov.database_binding")" || got=unreadable
    if [[ "$got" == "1:${id}:${tok}:gov" ]]; then ok "customer-governance-db A3: ${slug}: one gov.database_binding row (customer ${id}, token ${tok}, context gov)"
    else bad "customer-governance-db A3: ${slug}: gov.database_binding reads '${got}', want 1:${id}:${tok}:gov"; fi
    # the ledger of the chain carries the lock's sha256 for every shipped file (applied.lock.json is the frozen truth)
    lock="$ROOT/scripts/migrations/applied.lock.json"
    want="$(jq -r '.chains.governance.files | to_entries | sort_by(.key)[] | "\(.key) \(.value)"' "$lock")" || want=""
    got="$(qg "$db" "SELECT filename || ' ' || sha256 FROM gov.schema_migration ORDER BY filename")" || got=unreadable
    if [[ -n "$want" && "$got" == "$want" ]]; then ok "customer-governance-db A3: ${slug}: gov.schema_migration lists $(grep -c . <<< "$want") file(s) with the sha256 of applied.lock.json"
    else bad "customer-governance-db A3: ${slug}: gov.schema_migration [$(one_line <<< "$got")] differs from applied.lock.json [$(one_line <<< "$want")]"; fi
    got="$(qg "$db" "SELECT count(*) || '/' || count(*) FILTER (WHERE NOT (c.relrowsecurity AND c.relforcerowsecurity)) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = 'customer_id' AND NOT a.attisdropped WHERE c.relnamespace = 'gov'::regnamespace AND c.relkind = 'r' AND c.relname <> 'database_binding'")" || got=unreadable
    if [[ "$got" =~ ^([0-9]+)/0$ && "${BASH_REMATCH[1]}" -gt 0 ]]; then ok "customer-governance-db A3: ${slug}: all ${BASH_REMATCH[1]} gov tables with a customer_id column have row level security enabled AND forced"
    else bad "customer-governance-db A3: ${slug}: gov tables with customer_id / without FORCE row level security: ${got}"; fi
    got="$(qg postgres "SELECT coalesce(string_agg(coalesce(r.rolname, 'PUBLIC'), ',' ORDER BY coalesce(r.rolname, 'PUBLIC')), '') FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee WHERE d.datname = '${db}' AND a.privilege_type = 'CONNECT'")" || got=unreadable
    if [[ "$got" == "g_${hex}_app,g_${hex}_owner,g_${hex}_purger" ]]; then ok "customer-governance-db A3: ${slug}: datacl grants CONNECT to its own owner, app and purger roles only (PUBLIC none)"
    else bad "customer-governance-db A3: ${slug}: CONNECT grantees on ${db} are '${got}'"; fi
}

gov_a4() { # <slug x> <id x> <slug y> <id y> -- cross-tenant connections are refused
    local gdir xh yh xf yf xpw ypw xdb ydb out kf kpw kuser tsd
    gdir="$(croot)/etc/secrets/governance"; xh="${2//-/}"; yh="${4//-/}"
    xf="$gdir/$xh"; yf="$gdir/$yh"; xdb="t_${xh}__governance"; ydb="t_${yh}__governance"
    xpw="$(gov_cred "$xf" password)" && [[ "$(gov_cred "$xf" user)" == "g_${xh}_app" && "$(gov_cred "$xf" database)" == "$xdb" ]] \
        || { bad "customer-governance-db A4: ${xf} is not a credential file for g_${xh}_app on ${xdb}"; return; }
    ypw="$(gov_cred "$yf" password)" && [[ "$(gov_cred "$yf" user)" == "g_${yh}_app" && "$(gov_cred "$yf" database)" == "$ydb" ]] \
        || { bad "customer-governance-db A4: ${yf} is not a credential file for g_${yh}_app on ${ydb}"; return; }
    # positive controls first: a refusal below must come from the grants, not from a broken login path
    if [[ "$(gov_login "g_${xh}_app" "$xdb" "$xpw" || true)" == 1 && "$(gov_login "g_${yh}_app" "$ydb" "$ypw" || true)" == 1 ]]; then
        ok "customer-governance-db A4: each customer's own credential opens its own governance database (positive control)"
    else bad "customer-governance-db A4: a customer's own credential does not open its own governance database"; return; fi
    out="$(gov_login "g_${yh}_app" "$xdb" "$ypw" | one_line)" && out="(connected) ${out}" || true
    if [[ "$out" == *"permission denied for database"* ]]; then ok "customer-governance-db A4: g_${yh}_app against ${xdb} is refused: ${out}"
    else bad "customer-governance-db A4: g_${yh}_app against ${xdb}: ${out:-no output}, want permission denied for database"; fi
    out="$(gov_login "g_${xh}_app" "$ydb" "$xpw" | one_line)" && out="(connected) ${out}" || true
    if [[ "$out" == *"permission denied for database"* ]]; then ok "customer-governance-db A4: g_${xh}_app against ${ydb} is refused: ${out}"
    else bad "customer-governance-db A4: g_${xh}_app against ${ydb}: ${out:-no output}, want permission denied for database"; fi
    # the kernel half: the customer's kernel application credential is no login on this server
    tsd="$(tenant_secrets_dir)"; kf="$tsd/tenant_${1}_db"
    kuser="$(gov_cred "$kf" user)" && kpw="$(gov_cred "$kf" password)" && [[ "$kuser" == "k_${xh}_app" ]] \
        || { bad "customer-governance-db A4: ${kf} is not the kernel credential of k_${xh}_app"; return; }
    out="$(gov_login "$kuser" "$xdb" "$kpw" | one_line)" && out="(connected) ${out}" || true
    if [[ "$out" == *"authentication failed"* || "$out" == *"does not exist"* ]]; then ok "customer-governance-db A4: the kernel credential ${kuser} against governance-postgres is refused: ${out}"
    else bad "customer-governance-db A4: the kernel credential ${kuser} against ${xdb}: ${out:-no output}, want a refused login"; fi
    # the group roles hold CONNECT on no database
    if [[ "$(qg postgres "SELECT count(*) FROM pg_roles WHERE rolname IN ('gov_app', 'gov_purger')")" == 2 \
        && "$(qg postgres "SELECT count(*) FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE r.rolname IN ('gov_app', 'gov_purger')")" == 0 ]]; then
        ok "customer-governance-db A4: gov_app and gov_purger exist and hold no privilege on any database's ACL"
    else bad "customer-governance-db A4: a group role is missing, or gov_app / gov_purger appears on a database ACL"; fi
}

gov_a5() { # <slug> <customer id> <other customer id> -- RLS fails closed as g_<hex>_app
    local slug="$1" id="$2" other="$3" hex pw db app n out sql seed
    hex="${id//-/}"; db="t_${hex}__governance"; app="g_${hex}_app"
    pw="$(gov_cred "$(croot)/etc/secrets/governance/${hex}" password)" || { bad "customer-governance-db A5: no credential file for ${slug}"; return; }
    qg "$db" "DELETE FROM gov.meeting WHERE title = 'proof RLS probe'" >/dev/null || true
    seed="INSERT INTO gov.meeting (customer_id, body_id, title, scheduled_start, notice_period_days_snapshot, notice_due_at, created_by_kind, updated_by_kind, test_run_id) VALUES ('CID', uuidv7(), 'proof RLS probe', now() + interval '30 days', 14, now() + interval '10 days', 'system', 'system', uuidv7())"
    if out="$(gov_login "$app" "$db" "$pw" "SELECT set_config('gremion.customer_id', '${id}', true); ${seed/CID/$id}" | one_line)"; then ok "customer-governance-db A5: ${slug}: one test meeting seeded as ${app} under its own customer"
    else bad "customer-governance-db A5: ${slug}: the seed insert failed: ${out}"; return; fi
    sql="SELECT count(*) FROM gov.meeting WHERE title = 'proof RLS probe'"
    n="$(gov_login "$app" "$db" "$pw" "$sql" | tail -n1)"
    if [[ "$n" == 0 ]]; then ok "customer-governance-db A5: ${slug}: no GUC -> 0 rows (fails closed)"; else bad "customer-governance-db A5: ${slug}: no GUC reads '${n}' rows, want 0"; fi
    n="$(gov_login "$app" "$db" "$pw" "SELECT set_config('gremion.customer_id', '${other}', true); ${sql}" | tail -n1)"
    if [[ "$n" == 0 ]]; then ok "customer-governance-db A5: ${slug}: GUC = another customer's uuid -> 0 rows"; else bad "customer-governance-db A5: ${slug}: another customer's GUC reads '${n}' rows, want 0"; fi
    n="$(gov_login "$app" "$db" "$pw" "SELECT set_config('gremion.customer_id', '${id}', true); ${sql}" | tail -n1)"
    if [[ "$n" == 1 ]]; then ok "customer-governance-db A5: ${slug}: GUC = its own uuid -> 1 row"; else bad "customer-governance-db A5: ${slug}: its own GUC reads '${n}' rows, want 1"; fi
    out="$(gov_login "$app" "$db" "$pw" "SELECT set_config('gremion.customer_id', '${id}', true); ${seed/CID/$other}" | one_line)" || true
    if [[ "$out" == *"row-level security policy"* ]]; then ok "customer-governance-db A5: ${slug}: an INSERT carrying another customer_id is refused: ${out}"
    else bad "customer-governance-db A5: ${slug}: an INSERT carrying another customer_id answered '${out}', want a row-level security violation"; fi
    out="$(gov_login "$app" "$db" "$pw" "SELECT set_config('gremion.customer_id', '${id}', true); DELETE FROM gov.quorum_check" | one_line)" || true
    if [[ "$out" == *"permission denied"* ]]; then ok "customer-governance-db A5: ${slug}: DELETE on the append-only gov.quorum_check is refused: ${out}"
    else bad "customer-governance-db A5: ${slug}: DELETE on gov.quorum_check answered '${out}', want permission denied"; fi
    qg "$db" "DELETE FROM gov.meeting WHERE title = 'proof RLS probe'" >/dev/null || bad "customer-governance-db A5: ${slug}: the probe meeting could not be removed"
    # the SCHEMA part 2 verification queries, on the live database: every list must be empty
    n="$(qg "$db" "SELECT (SELECT count(*) FROM pg_catalog.pg_constraint c WHERE c.contype = 'f' AND c.connamespace = 'gov'::regnamespace AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid = c.conrelid AND pg_catalog.array_to_string((i.indkey::int2[])[0:pg_catalog.cardinality(c.conkey) - 1], ',') = pg_catalog.array_to_string(c.conkey, ','))) || '/' || (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace = 'gov'::regnamespace AND c.relkind = 'r' AND c.relname <> 'schema_migration' AND pg_catalog.obj_description(c.oid, 'pg_class') IS NULL) || '/' || (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace = 'gov'::regnamespace AND pg_catalog.octet_length(c.relname::text) >= 60) || '/' || (SELECT count(*) FROM pg_catalog.pg_constraint WHERE connamespace = 'gov'::regnamespace AND pg_catalog.octet_length(conname::text) >= 60)")" || n=unreadable
    if [[ "$n" == 0/0/0/0 ]]; then ok "customer-governance-db A5: ${slug}: catalogue checks clean (every FK has a leading index, every table a COMMENT, no name reaches 60 bytes)"
    else bad "customer-governance-db A5: ${slug}: catalogue checks (fk-without-index/uncommented/long-relation/long-constraint) read ${n}, want 0/0/0/0"; fi
    local f
    for f in regression-1 regression-2; do
        if { printf 'SET ROLE g_%s_owner;\n' "$hex"; cat "$ROOT/packages/tenant-store/test/fixtures/governance/${f}.sql"; } \
            | docker exec -i "$(svc state governance-postgres)" psql -v ON_ERROR_STOP=1 -qU "$(gov_admin_user)" -d "$db" >/dev/null 2>"$OUT/ledger/gov-${f}-${slug}.err"; then
            ok "customer-governance-db A5: ${slug}: SCHEMA 2.21 ${f} passes as the owner role"
        else bad "customer-governance-db A5: ${slug}: SCHEMA 2.21 ${f} failed: $(head -n 3 "$OUT/ledger/gov-${f}-${slug}.err" | one_line)"; fi
    done
}

gov_a6() { # <slug> <customer id> -- a second create request changes nothing
    local slug="$1" id="$2" hex db cred before after rid st ev ledger_sql
    hex="${id//-/}"; db="t_${hex}__governance"; cred="$(croot)/etc/secrets/governance/${hex}"
    [[ -f "$OUT/ledger/dpia.json" ]] || { bad "customer-governance-db A6: ledger/dpia.json is absent (run customer-create first)"; return; }
    ledger_sql="SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, E'\n' ORDER BY t::text)), '-') FROM plt.provisioning_step t WHERE customer_id = '${id}'"
    # each read is checked on its own: a failed read must not digest as "nothing", equal on both sides
    gov_digest() {
        local l c f
        l="$(q gremion_platform "$ledger_sql")" && [[ -n "$l" ]] || return 1
        c="$(sha256sum < "$cred" | cut -d' ' -f1)" && [[ -n "$c" ]] || return 1
        f="$(fp_db "$(svc state governance-postgres)" "$(gov_admin_user)" "$db" governance | sha256sum | cut -d' ' -f1)" && [[ -n "$f" ]] || return 1
        printf '%s|%s|%s\n' "$l" "$c" "$f"
    }
    before="$(gov_digest)" || { bad "customer-governance-db A6: could not take the digest of ${slug}'s ledger, credential file and governance data"; return; }
    rid="$(panel_create "$slug" calendar,votes "$OUT/ledger/dpia.json")" || { bad "customer-governance-db A6: could not queue the second create of ${slug}"; return; }
    st="$(executor_once "$rid" "$OUT/ledger/gov-rerun-${slug}.log")" || true
    if [[ "$st" != succeeded ]]; then tail -n 25 "$OUT/ledger/gov-rerun-${slug}.log" >&2 || true; bad "customer-governance-db A6: the second create (request ${rid}) is ${st:-unknown}"; return; fi
    after="$(gov_digest)" || { bad "customer-governance-db A6: could not take the digest after the second create"; return; }
    if [[ "$before" == "$after" ]]; then ok "customer-governance-db A6: ${slug}: the second create left its ledger rows, credential file and governance data byte-identical"
    else bad "customer-governance-db A6: ${slug}: the second create changed state: ${before} -> ${after}"; fi
    ev="$(q gremion_platform "SELECT message FROM plt.provisioning_request_event WHERE request_id = '${rid}' AND message LIKE '{\"phase\":\"a\"%' ORDER BY at DESC, event_id DESC LIMIT 1")"
    if [[ "$(jq -c '.ran' <<< "${ev:-{\}}")" == '[]' ]]; then ok "customer-governance-db A6: ${slug}: phase A of the second create ran no step (governance included)"
    else bad "customer-governance-db A6: ${slug}: phase A of the second create was ${ev:-silent}"; fi
}

gov_a7() { # <hex x> <hex y> -- credential placement
    local gdir f n=0 badf=0 s cid ui tsd hits src dest seen=0
    gdir="$(croot)/etc/secrets/governance"
    while IFS= read -r f; do
        n=$(( n + 1 ))
        [[ "$(stat -c '%a' "$f")" == 600 && "$(basename "$f")" =~ ^[0-9a-f]{32}$ ]] || { badf=1; info "governance secret ${f}: mode $(stat -c '%a' "$f")"; }
    done < <(find "$gdir" -type f ! -name .gitkeep 2>/dev/null)
    if (( n >= 2 && badf == 0 )) && [[ -f "$gdir/$1" && -f "$gdir/$2" ]]; then ok "customer-governance-db A7: etc/secrets/governance holds ${n} credential file(s), mode 0600, named by the customer's hex id (the owner-uid check is 084-b, DV4)"
    else bad "customer-governance-db A7: etc/secrets/governance: ${n} file(s), a mode or name is wrong, or a customer's file is missing"; fi
    # the host source of every /run/secrets/tenants mount is neither the governance dir nor a parent of it
    for s in gremion-ui gremion-public control-panel migrate kernel-api; do
        for cid in $(stack_cids "$s"); do
            seen=$(( seen + 1 ))
            hits=""
            while read -r src dest; do
                [[ -n "$dest" ]] || continue
                if [[ "$src" == *"etc/secrets/governance"* || "$dest" == *"/run/secrets/governance"* ]]; then hits+=" ${src}->${dest}"; fi
                if [[ "$dest" == /run/secrets/tenants* ]]; then
                    if [[ "$gdir" == "$src" || "$gdir" == "${src%/}"/* || "$(host_path "$gdir")" == "${src%/}"/* ]]; then hits+=" ${src}->${dest}"; fi
                fi
            done < <(docker inspect -f '{{range .Mounts}}{{.Source}} {{.Destination}}{{"\n"}}{{end}}' "$cid" | tr -d '\r')
            if [[ -z "$hits" ]]; then ok "customer-governance-db A7: ${s} (${cid:0:12}) mounts no governance credential directory and no parent of it as tenant secrets"
            else bad "customer-governance-db A7: ${s} (${cid:0:12}) mounts the governance credentials:${hits}"; fi
        done
    done
    (( seen > 0 )) || bad "customer-governance-db A7: none of gremion-ui, gremion-public, control-panel, migrate, kernel-api runs in ${PSTACK}-*: nothing was inspected"
    # no governance URL in the tenant secrets the app container sees
    ui="$(stack_cids gremion-ui | head -n1)"
    if [[ -z "$ui" ]]; then bad "customer-governance-db A7: no gremion-ui container to look into"
    else
        hits="$(docker exec "$ui" sh -c 'test -d /run/secrets/tenants || exit 3; find /run/secrets/tenants -type f | wc -l; grep -rl __governance /run/secrets/tenants 2>/dev/null | wc -l' | tr -d '\r' | xargs)" || hits=unreadable
        if [[ "$hits" =~ ^[1-9][0-9]*\ 0$ ]]; then ok "customer-governance-db A7: gremion-ui sees ${hits%% *} tenant secret file(s) under /run/secrets/tenants and none names a __governance database"
        else bad "customer-governance-db A7: /run/secrets/tenants in gremion-ui: files/governance-hits '${hits}', want >0 files and 0 hits"; fi
    fi
    tsd="$(tenant_secrets_dir)"
    if [[ "$tsd" == "$gdir" || "$tsd" == "$gdir"/* || "$gdir" == "${tsd%/}"/* ]]; then bad "customer-governance-db A7: TENANT_SECRETS_DIR ${tsd} equals, contains or sits inside ${gdir}"
    else ok "customer-governance-db A7: TENANT_SECRETS_DIR is disjoint from etc/secrets/governance"; fi
}

phase_customer_governance_db() {
    need_pooled
    local xid yid
    xid="$(customer_id "$X")"; yid="$(customer_id "$Y")"
    [[ -n "$xid" && -n "$yid" ]] || { bad "customer-governance-db: no control row for ${X} or ${Y} (run customer-create first)"; return; }
    [[ -n "$(svc state governance-postgres)" ]] || { bad "customer-governance-db A1: no governance-postgres container runs in ${PSTACK}-state"; return; }
    local want got
    # A1 on the running server: its label and its major (the compose-level evidence is emit-ops and the lints)
    got="$(docker inspect -f '{{index .Config.Labels "org.gremion.postgres"}}' "$(svc state governance-postgres)" | tr -d '\r')" || got=unreadable
    if [[ "$got" == service:governance ]]; then ok "customer-governance-db A1: the running governance-postgres carries org.gremion.postgres=service:governance"
    else bad "customer-governance-db A1: governance-postgres is labelled '${got}', want service:governance"; fi
    got="$(qg postgres "SHOW server_version_num")" || got=unreadable
    if [[ "$got" == 18* ]]; then ok "customer-governance-db A1: governance-postgres runs PostgreSQL 18 (${got})"
    else bad "customer-governance-db A1: governance-postgres reports server_version_num '${got}', want 18xxxx"; fi
    want="$(printf 't_%s__governance\nt_%s__governance\n' "${xid//-/}" "${yid//-/}" | LC_ALL=C sort)"
    got="$(qg postgres "SELECT datname FROM pg_database WHERE datname LIKE 't\\_%\\_\\_governance'" | LC_ALL=C sort)" || got=unreadable
    if [[ "$got" == "$want" ]]; then ok "customer-governance-db A3: governance-postgres holds exactly the two governance databases, t_<hex>__governance of ${X} and ${Y}"
    else bad "customer-governance-db A3: governance-postgres databases [$(one_line <<< "$got")], want [$(one_line <<< "$want")]"; fi
    gov_a3 "$X" "$xid"
    gov_a3 "$Y" "$yid"
    gov_a4 "$X" "$xid" "$Y" "$yid"
    gov_a5 "$X" "$xid" "$yid"
    gov_a6 "$X" "$xid"
    gov_a7 "${xid//-/}" "${yid//-/}"
    info "customer-governance-db: A6's second half (a customer created at the 084-a base without kind 9 gets its database from one new request) needs a stack built at the base sha, and the RED run of this phase against it is TDD 9: both are owed after deploy"
}

# ── a customer created WITH committees (a request that carries `structure`) ───

# The lines structure_wanted and structure_held print, one fact each, fields joined by `|`:
#   unit|name|parent|kind|visibility|authority|label|label below|room|folder   the app's row of a committee
#   kernel|name|parent|kind                                                  its unit on the new user management
#   resource|name|matrix or nextcloud                                        a queued room or folder
#   office|committee|title|election or appointment
# Sorted, never made unique: a committee or an office that is there twice is two lines.

# structure_wanted <structure.json> -- what a customer created from it must hold
structure_wanted() {
    jq -r '.units as $u | def parent($i): if $i == null then "-" else $u[$i].name end;
        ($u[] | ["unit", .name, parent(.parent), .kind, .visibility // "all_members", .authority // "deciding", .kindLabel // "-", .childTerm // "-",
                 (if .room then "t" else "f" end), (if .folder then "t" else "f" end)]),
        ($u[] | ["kernel", .name, parent(.parent), .kind]),
        ($u[] | select(.room) | ["resource", .name, "matrix"]),
        ($u[] | select(.folder) | ["resource", .name, "nextcloud"]),
        (.offices[] | ["office", $u[.unit].name, .title, .by])
        | join("|")' "$1" | tr -d '\r' | LC_ALL=C sort
}
# structure_held <kernel database> -- the same lines, read from the customer's database; fails on a failed read
structure_held() {
    {
        q "$1" "SELECT concat_ws('|', 'unit', u.name, coalesce(p.name, '-'), u.kind, u.visibility, u.authority, coalesce(u.kind_label, '-'), coalesce(u.child_term, '-'), u.wants_matrix_room, u.wants_nextcloud_folder) FROM org_units u LEFT JOIN org_units p ON p.id = u.parent_id" \
        && q "$1" "SELECT concat_ws('|', 'kernel', u.name, coalesce(p.name, '-'), u.kind_key) FROM idt.org_unit u LEFT JOIN idt.org_unit p ON p.org_unit_id = u.parent_org_unit_id WHERE u.state = 'active' AND u.app_unit_id IS NOT NULL" \
        && q "$1" "SELECT concat_ws('|', 'resource', u.name, r.subsystem) FROM provisioning_resources r JOIN org_units u ON u.id = r.org_unit_id WHERE r.subsystem IN ('matrix', 'nextcloud')" \
        && q "$1" "SELECT concat_ws('|', 'office', u.name, s.title, CASE s.fill_mode WHEN 'direct_election' THEN 'election' ELSE s.fill_mode END) FROM idt.seat s JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id WHERE s.seat_kind = 'office' AND s.state = 'active' AND u.app_unit_id IS NOT NULL"
    } | sed '/^$/d' | LC_ALL=C sort
}
# structure_judge <label> <wanted lines> <held lines> -- green only when they are the same lines, each as often
structure_judge() {
    if [[ -n "$2" && "$2" == "$3" ]]; then
        ok "$1: the committees and offices are exactly the ones asked for ($(grep -c '^unit|' <<< "$2") committees, $(grep -c '^office|' <<< "$2") offices)"
    else bad "$1: the committees and offices differ (< asked for, > held): $(diff <(printf '%s\n' "$2") <(printf '%s\n' "$3") | grep '^[<>]' | tr '\n' ' ')"; fi
}

# structure_stop_wrapper <dir> <slug> -- writes <dir>/docker, to stand first on PATH for ONE executor run: it
# fails the first `tenant-create render-router <slug>` (the call right after the structure step) and hands every
# other call to the real docker. <dir>/stopped is there once it has failed that call. No code under test changes.
structure_stop_wrapper() {
    local real; real="$(type -P docker)" || return 1
    mkdir -p "$1" && rm -f "$1/stopped" || return 1
    cat > "$1/docker" <<EOF
#!/usr/bin/env bash
if [[ " \$* " == *" tenant-create render-router $2 "* && ! -e $(printf '%q' "$1/stopped") ]]; then
    : > $(printf '%q' "$1/stopped")
    echo "customer-provision proof: stopping the creation of $2 here, once" >&2
    exit 1
fi
exec $(printf '%q' "$real") "\$@"
EOF
    chmod 755 "$1/docker"
}

customer_status() { q control "SELECT status FROM tenant WHERE slug = '$1'"; }
structure_gates() { seed_gate_fixtures messaging,files "$OUT/ledger/dpia-structure.json"; }
structure_queue() { # -> the request id: proof-z with the whole tree; every call queues the same request
    panel_create "$Z" messaging,files "$OUT/ledger/dpia-structure.json" "$TREE"
}
structure_answer() { # <request id> -- the one line apply-structure answered in that request
    q gremion_platform "SELECT message FROM plt.provisioning_request_event WHERE request_id = '$1' AND step = 'structure' AND message LIKE '{\"status\":%' ORDER BY at DESC, event_id DESC LIMIT 1"
}
structure_footprint() { # what a creation makes first: control rows, ledger rows, kernel databases, realms
    local c l d r
    c="$(q control "SELECT string_agg(slug || ':' || status, ',' ORDER BY slug) FROM tenant")" \
        && l="$(q gremion_platform "SELECT count(*) FROM plt.provisioning_step")" \
        && d="$(dbs_kernel | tr '\n' ' ')" \
        && r="$(skc get realms --fields realm | jq -r '[.[].realm] | sort | join(",")' | tr -d '\r')" \
        && [[ -n "$r" ]] || return 1
    printf '%s|%s|%s|%s\n' "$c" "$l" "$d" "$r"
}
structure_state() { # <customer id> -- what a resend must leave alone, ids and row versions included
    local db="t_${1//-/}__kernel"
    q "$db" "SELECT concat_ws('|', 'unit', id, parent_id, name, kind, visibility, authority, kind_label, child_term, wants_matrix_room, wants_nextcloud_folder) FROM org_units ORDER BY id" \
        && q "$db" "SELECT concat_ws('|', 'kernel', org_unit_id, parent_org_unit_id, name, kind_key, state, row_version) FROM idt.org_unit ORDER BY org_unit_id" \
        && q "$db" "SELECT concat_ws('|', 'seat', seat_id, org_unit_id, title, fill_mode, state, row_version) FROM idt.seat ORDER BY seat_id" \
        && q "$db" "SELECT concat_ws('|', 'kind', key, label, child_term) FROM org_unit_kind ORDER BY key" \
        && q "$db" "SELECT concat_ws('|', 'resource', id, org_unit_id, subsystem) FROM provisioning_resources ORDER BY id" \
        && q gremion_platform "SELECT 'ledger|' || count(*) FROM plt.provisioning_step WHERE customer_id = '$1'" \
        && roster_state "$1"
}

phase_customer_structure_refuse() {
    need_pooled
    structure_gates
    local broken="$OUT/ledger/structure-broken.json" last before after rid st oc name named=""
    # a second top unit: the last unit of the tree loses its parent
    jq '.units[-1].parent = null' "$TREE" > "$broken"
    last="$(jq '.units | length - 1' "$TREE" | tr -d '\r')"
    before="$(structure_footprint)" || { bad "customer-structure-refuse: what exists could not be read"; return; }
    rid="$(panel_create "$T" messaging,files "$OUT/ledger/dpia-structure.json" "$broken")" || { bad "customer-structure-refuse: could not queue the request"; return; }
    st="$(executor_once "$rid" "$OUT/ledger/structure-refuse.log")" || true
    oc="$(request_outcome "$rid")" || oc=""
    if [[ "$st" == refused && "$oc" == *"structure refused"*"unit ${last} parent"* ]]; then ok "customer-structure-refuse: a second top unit is refused by position (${oc})"
    else bad "customer-structure-refuse: state ${st:-unknown}, outcome ${oc:-unreadable}; want refused, unit ${last} parent"; fi
    while IFS= read -r name; do
        [[ -z "$name" || "$oc" != *"$name"* ]] || named="$name"
    done < <(jq -r '.units[].name, .offices[].title' "$TREE" | tr -d '\r')
    if [[ -n "$oc" && -z "$named" ]]; then ok "customer-structure-refuse: the refusal names no committee and no office"
    else bad "customer-structure-refuse: the refusal quotes '${named}' or is unreadable"; fi
    after="$(structure_footprint)" || after=unreadable
    if [[ "$before" == "$after" ]]; then ok "customer-structure-refuse: nothing exists for ${T}: control rows, ledger, kernel databases and realms unchanged"
    else bad "customer-structure-refuse: a refused request left something: ${before} -> ${after}"; fi
}

phase_customer_structure_stop() {
    need_pooled
    structure_gates
    local rid st oc answer units id held dir="$OUT/stop"
    rid="$(structure_queue)" || { bad "customer-structure-stop: could not queue the create request for ${Z}"; return; }
    printf '%s\n' "$rid" > "$OUT/ledger/request-${Z}-stopped.id"
    structure_stop_wrapper "$dir" "$Z" || { bad "customer-structure-stop: no docker to stand in front of"; return; }
    st="$(PATH="$dir:$PATH" executor_once "$rid" "$OUT/ledger/structure-stop.log")" || true
    oc="$(request_outcome "$rid")" || oc=""
    if [[ -e "$dir/stopped" && "$st" == failed && "$oc" == *"failed in router"* ]]; then ok "customer-structure-stop: the creation of ${Z} was stopped once, right after the structure step (${oc})"
    else
        tail -n 25 "$OUT/ledger/structure-stop.log" >&2 || true
        bad "customer-structure-stop: ${Z} was not stopped after the structure step (state ${st:-unknown}, outcome ${oc:-unreadable}, stop reached: $([[ -e "$dir/stopped" ]] && echo yes || echo no))"
    fi
    if [[ "$(customer_status "$Z")" == provisioning && ! -e "$(croot)/etc/edge/tenant-${Z}.yml" ]]; then ok "customer-structure-stop: ${Z} is not live: status provisioning, no router file"
    else bad "customer-structure-stop: ${Z} has status $(customer_status "$Z") or already has a router file"; fi
    units="$(jq '.units | length' "$TREE" | tr -d '\r')"
    answer="$(structure_answer "$rid")" || answer=""
    if jq -e --argjson n "$units" '.status == "applied" and .units.created == $n - 1' >/dev/null 2>&1 <<< "${answer:-{\}}"; then ok "customer-structure-stop: the structure step had written the tree ($(jq -c '[.units, .seats]' <<< "$answer"))"
    else bad "customer-structure-stop: the structure step answered ${answer:-nothing}, want applied with $(( units - 1 )) committees created"; fi
    id="$(customer_id "$Z")"
    held="$(structure_held "t_${id//-/}__kernel")" || held=""
    structure_judge "customer-structure-stop: ${Z}, not live yet" "$(structure_wanted "$TREE")" "$held"
}

phase_customer_structure_repeat() {
    need_pooled
    structure_gates
    local first rid st oc answer same plain
    first="$(cat "$OUT/ledger/request-${Z}-stopped.id" 2>/dev/null)" || { bad "customer-structure-repeat: no stopped request (run customer-structure-stop first)"; return; }
    rid="$(structure_queue)" || { bad "customer-structure-repeat: could not queue the request again"; return; }
    st="$(executor_once "$rid" "$OUT/ledger/structure-repeat.log")" || true
    oc="$(request_outcome "$rid")" || oc=""
    same="$(q gremion_platform "SELECT count(*) || '/' || count(DISTINCT args) FROM plt.provisioning_request WHERE request_id IN ('${first}', '${rid}')")" || same=""
    if [[ "$same" == 2/1 ]]; then ok "customer-structure-repeat: the request is the stopped one, argument for argument"
    else bad "customer-structure-repeat: the two requests differ (requests/distinct arguments ${same:-unreadable})"; fi
    plain="^create ${Z}: succeeded \\(last step [a-z0-9_-]+\\)\$"
    if [[ "$st" == succeeded && "$oc" =~ $plain ]]; then ok "customer-structure-repeat: it completes, with the outcome of a plain success (${oc})"
    else
        tail -n 25 "$OUT/ledger/structure-repeat.log" >&2 || true
        bad "customer-structure-repeat: state ${st:-unknown}, outcome ${oc:-unreadable}, want a plain success"
    fi
    answer="$(structure_answer "$rid")" || answer=""
    if jq -e '.status == "applied" and .units.created == 0 and .seats.created == 0' >/dev/null 2>&1 <<< "${answer:-{\}}"; then ok "customer-structure-repeat: the structure step found the tree and created nothing ($(jq -c '[.units, .seats]' <<< "$answer"))"
    else bad "customer-structure-repeat: the structure step answered ${answer:-nothing}, want applied with nothing created"; fi
}

phase_customer_structure_check() {
    need_pooled
    local id slug held got n
    id="$(customer_id "$Z")"
    [[ -n "$id" ]] || { bad "customer-structure-check: no control row for ${Z}"; return; }
    if [[ "$(customer_status "$Z")" == active ]]; then ok "customer-structure-check: ${Z} is live"; else bad "customer-structure-check: ${Z} is $(customer_status "$Z"), want active"; fi
    check_new_user_management "$Z"
    held="$(structure_held "t_${id//-/}__kernel")" || held=""
    structure_judge "customer-structure-check: ${Z}" "$(structure_wanted "$TREE")" "$held"
    if edge_served_wait "$(host_of "$Z")"; then ok "customer-structure-check: $(host_of "$Z") is served through the edge (${EDGE_SHAPE})"
    else bad "customer-structure-check: $(host_of "$Z") is not served (${EDGE_SHAPE})"; fi
    # the customers whose requests carried no tree are as they were before there was one
    for slug in "$X" "$Y"; do
        id="$(customer_id "$slug")"
        got="$(q "t_${id//-/}__kernel" "SELECT count(*) || '/' || (SELECT count(*) FROM idt.seat WHERE seat_kind = 'office') FROM org_units")" || got=unreadable
        if [[ "$got" == 1/0 ]]; then ok "customer-structure-check: ${slug}, created without a tree, holds its first body alone and no office"
        else bad "customer-structure-check: ${slug}, created without a tree, holds ${got} committees/offices, want 1/0"; fi
    done
    n="$(q gremion_platform "SELECT count(*) FROM plt.provisioning_request_event e JOIN plt.provisioning_request r USING (request_id) WHERE r.customer_slug IN ('${X}', '${Y}') AND e.step = 'structure'")" || n=unreadable
    if [[ "$n" == 0 ]]; then ok "customer-structure-check: no request of ${X} or ${Y} ran a structure step"
    else bad "customer-structure-check: a request of ${X} or ${Y} ran a structure step (${n} event(s))"; fi
}

phase_customer_structure_rerun() {
    need_pooled
    structure_gates
    local id before after rid st oc answer
    id="$(customer_id "$Z")"
    [[ -n "$id" && "$(customer_status "$Z")" == active ]] || { bad "customer-structure-rerun: ${Z} is not live, so a resend would prove nothing"; return; }
    before="$(structure_state "$id")" && [[ "$before" == *"unit|"* ]] || { bad "customer-structure-rerun: what ${Z} holds could not be read"; return; }
    rid="$(structure_queue)" || { bad "customer-structure-rerun: could not queue the request again"; return; }
    st="$(executor_once "$rid" "$OUT/ledger/structure-rerun.log")" || true
    if [[ "$st" != succeeded ]]; then tail -n 25 "$OUT/ledger/structure-rerun.log" >&2 || true; bad "customer-structure-rerun: the resent request is ${st:-unknown}"; return; fi
    after="$(structure_state "$id")" || after=unreadable
    if [[ "$before" == "$after" ]]; then ok "customer-structure-rerun: nothing changed: committees, offices, kinds, queued rooms and folders, ledger and roster"
    else bad "customer-structure-rerun: the live customer changed: $(diff <(printf '%s\n' "$before") <(printf '%s\n' "$after") | grep '^[<>]' | tr '\n' ' ')"; fi
    oc="$(request_outcome "$rid")" || oc=""
    if [[ "$oc" == *"note: "*"has been live"* && "$oc" != *"open:"* ]]; then ok "customer-structure-rerun: the outcome says this customer has been live"
    else bad "customer-structure-rerun: outcome ${oc:-unreadable}"; fi
    answer="$(structure_answer "$rid")" || answer=""
    if [[ "$(jq -r '.status // empty' 2>/dev/null <<< "$answer")" == skipped ]]; then ok "customer-structure-rerun: the structure step wrote nothing (skipped)"
    else bad "customer-structure-rerun: the structure step answered ${answer:-nothing}"; fi
}

# ── a signed-in request through the kernel API ─────────────────────────────
kt() { node "$ROOT_H/test/host/fixtures/customer-provision/kernel-token.mjs" "$@"; }
# kt_call <app container> <host> <token file> <method> <path> [json body] -- one kernel API request from inside
# that container, with its own address and proxy secret; the token goes on stdin. Prints {status, type, id}.
kt_call() {
    MSYS_NO_PATHCONV=1 jq -cn --arg host "$2" --rawfile token "$(host_path "$3")" --arg method "$4" --arg path "$5" --argjson body "${6:-null}" \
        '{host: $host, token: ($token | sub("\\s+$"; "")), method: $method, path: $path, body: $body}' \
        | docker exec -i "$1" node --input-type=module -e "$(cat "$ROOT/test/host/fixtures/customer-provision/kernel-call.mjs")" \
        | tr -d '\r'
}
# kt_field <json> <jq path> -- one field of a helper's answer, "" when there is none
kt_field() { jq -r "$2 // empty" 2>/dev/null <<< "$1" | tr -d '\r' || true; }
kt_judge_answer() { # <label> <answer> <status> [problem type] -- exactly that status (and type)
    local st type
    st="$(kt_field "$2" .status)"; type="$(kt_field "$2" .type)"
    if [[ "$st" == "$3" && "$type" == "${4:-$type}" ]]; then ok "$1: ${st}${type:+ ${type}}"
    else bad "$1: answered ${st:-nothing}${type:+ ${type}}, want ${3}${4:+ ${4}}"; fi
}
kt_judge_token() { # <label> <claims> <level> <issuer>
    if [[ -n "$2" ]] && jq -e --arg acr "$3" --arg iss "$4" \
        '.acr == $acr and .iss == $iss and .azp == "gremion-ui" and ((.aud // []) | index("gremion-kernel-api") != null) and ($acr != "loa2" or .authTime == true)' >/dev/null 2>&1 <<< "$2"; then
        ok "$1: a ${3} token of gremion-ui from ${4}, audience gremion-kernel-api"
    else bad "$1: want a ${3} token of gremion-ui from ${4} for gremion-kernel-api (at loa2 with auth_time), got ${2:-none}"; fi
}
kt_judge_rows() { # <label> <rows counted in the customer's database> <rows wanted>
    if [[ "$2" == "$3" ]]; then ok "$1: ${2} row(s) in the customer's database"
    else bad "$1: ${2:-an unread number of} row(s) in the customer's database, want ${3}"; fi
}
kt_judge_invite() { # <label> <answer of kernel-token.mjs invite> -- 2xx, the person placed, the right given, the mail out
    if [[ -n "$2" ]] && jq -e '(.status == 200 or .status == 201) and .steps.placement == "ok" and .steps.roles == "ok" and .steps.mail == "ok"' >/dev/null 2>&1 <<< "$2"; then
        ok "$1: $(kt_field "$2" .status), placed, made committee admin and mailed (result $(kt_field "$2" .result))"
    else bad "$1: ${2:-no answer}"; fi
}
kt_judge_logs() { # <label> <the kernel API's log> -- no outage of the identity provider, and it is the log the requests wrote to
    local n
    n="$(grep -c 'identity provider unavailable' <<< "$2")" || true
    if (( n > 0 )); then bad "$1: ${n} line(s) say identity provider unavailable, the first: $(grep -m1 'identity provider unavailable' <<< "$2" | cut -c1-300)"
    elif ! grep -q 'token refused' <<< "$2"; then bad "$1: no 'token refused' line, so this is not the log the refused tokens reached"
    else ok "$1: no 'identity provider unavailable' line, and the refused tokens are in it"; fi
}
kt_realm_user() { # <email> -- the id of that account in proof-x's realm
    skc get users -r "$X" -q "email=$1" -q exact=true --fields id | jq -r '.[0].id // empty' | tr -d '\r'
}
# kt_prepare_admin <realm user id> <password file> <totp file> -- where customer-admins left no sign-in: a
# password by the admin API (the body on stdin, never an argument) and the second factor as the open action,
# which the first sign-in enrols as a browser does.
kt_prepare_admin() {
    local cid; cid="$(svc state keycloak)"
    rm -f "$3"
    printf 'Admin-%s-%s\n' "$(gen)" "Aa1!" | secret_file "$(basename "$2")"
    skc get "realms/$X" --fields realm >/dev/null || return 1 # signs kcadm in
    MSYS_NO_PATHCONV=1 jq -cn --rawfile p "$(host_path "$2")" '{type: "password", temporary: false, value: ($p | sub("\\s+$"; ""))}' \
        | docker exec -i "$cid" /opt/keycloak/bin/kcadm.sh update "users/$1/reset-password" -r "$X" -n -f - >/dev/null || return 1
    skc update "users/$1" -r "$X" -s 'requiredActions=["CONFIGURE_TOTP"]' -s emailVerified=true >/dev/null
}
kt_person() { # <kernel database> <realm user id> -- the active person of that account
    q "$1" "SELECT person_id FROM idt.person WHERE idp_subject = '$2' AND account_state = 'active'"
}

phase_customer_kernel_token() {
    need_pooled no-operator # no gremion-tenant call: the signed-in person is the only actor
    [[ -n "$(scratch_stack)" ]] || die "customer-kernel-token signs a person in and writes: a scratch pooled stack only"
    mkdir -p "$OUT/secrets" "$OUT/ledger"; chmod 700 "$OUT/secrets" 2>/dev/null || true
    local P="customer-kernel-token" since; since="$(date -u +%FT%TZ)"
    local id db host other_host realm_url port colour app kapi uid uid_it pw totp cui level out low tok ans
    local body unit app_unit self other row mid grant_body grants email
    id="$(customer_id "$X")" || id=""
    [[ -n "$id" ]] || { bad "${P}: no control row for ${X}"; return; }
    db="t_${id//-/}__kernel"
    host="$(host_of "$X")"; other_host="$(host_of "$Y")"; realm_url="https://${host}/auth/realms/${X}"
    port="$(penv EDGE_HTTPS_PORT)"; port="${port:-443}"
    local -a web=(--app "https://${host}" --realm-url "$realm_url" --resolve "${host}=https://127.0.0.1:${port}")
    scratch_tls && web+=(--insecure yes)
    colour="$(tr -d '\r\n' < "$(croot)/runtime/active-colour")"
    app="$(svc "app-${colour}" gremion-ui)"; kapi="$(svc "app-${colour}" kernel-api)"
    [[ -n "$app" && -n "$kapi" ]] || { bad "${P}: no running gremion-ui and kernel-api of app-${colour}"; return; }

    # 1. the person and a real token, at both levels
    uid="$(kt_realm_user "$(admin_addr "$X" rat)")" || uid=""
    uid_it="$(kt_realm_user "$(admin_addr "$X" it)")" || uid_it=""
    [[ "$uid" =~ $UUID_RE && "$uid_it" =~ $UUID_RE ]] || { bad "${P}: the two administrators of ${X} have no account in its realm"; return; }
    pw="$OUT/secrets/admin-rat-pw"; totp="$OUT/secrets/admin-rat-totp"
    if [[ ! -s "$pw" || ! -s "$totp" ]]; then
        info "${P}: customer-admins left no sign-in: a password by the admin API, the second factor enrolled at the first sign-in"
        kt_prepare_admin "$uid" "$pw" "$totp" || { bad "${P}: the administrator's account could not be prepared"; return; }
    fi
    cui="$(skc get clients -r "$X" -q clientId=gremion-ui --fields id | jq -r '.[0].id // empty' | tr -d '\r')" || cui=""
    [[ -n "$cui" ]] || { bad "${P}: realm ${X} has no client gremion-ui"; return; }
    skc get "clients/${cui}/client-secret" -r "$X" | jq -r '.value // empty' | tr -d '\r' | secret_file ui-client-secret || true
    [[ -s "$OUT/secrets/ui-client-secret" ]] || { bad "${P}: the client secret of gremion-ui could not be read"; return; }
    web+=(--user "$(admin_addr "$X" rat)" --password-file "$(host_path "$pw")" --totp-secret-file "$(host_path "$totp")")
    for level in loa1 loa2; do
        rm -f "$OUT/secrets/kt-${level}"
        out="$(kt token "${web[@]}" --client-secret-file "$(host_path "$OUT/secrets/ui-client-secret")" --acr "$level" \
            --token-out "$(host_path "$OUT/secrets/kt-${level}")" 2> "$OUT/ledger/kernel-token-${level}.err")" \
            || { tail -n 3 "$OUT/ledger/kernel-token-${level}.err" >&2; out=""; }
        printf '%s %s %s\n' "$(now)" "$level" "${out:-none}" | ledger kernel-token.log
        kt_judge_token "${P}: a sign-in asking for ${level}" "$out" "$level" "$realm_url"
    done
    low="$OUT/secrets/kt-loa1"; tok="$OUT/secrets/kt-loa2"
    [[ -s "$low" && -s "$tok" ]] || return 0

    # 2. a read that needs a person, from inside the app container
    ans="$(kt_call "$app" "$host" "$tok" GET /healthz)" || ans=""
    kt_judge_answer "${P}: the app container reaches kernel-api (GET /healthz)" "$ans" 200
    ans="$(kt_call "$app" "$host" "$tok" GET /api/v1/persons/me/preference)" || ans=""
    kt_judge_answer "${P}: a read as the signed-in person (GET persons/me/preference)" "$ans" 200

    # 3. the writes: the administrator placed, a right given to the other first administrator
    row="$(q "$db" "SELECT u.body_id, u.org_unit_id, u.app_unit_id FROM idt.org_unit u JOIN idt.body b ON b.body_id = u.body_id WHERE u.state = 'active' AND u.app_unit_id IS NOT NULL AND b.kind_key <> 'verwaltung' ORDER BY u.org_unit_id LIMIT 1")" || row=""
    IFS='|' read -r body unit app_unit <<< "$row"
    self="$(kt_person "$db" "$uid")" || self=""
    other="$(kt_person "$db" "$uid_it")" || other=""
    [[ -n "$body" && -n "$unit" && -n "$app_unit" && -n "$self" && -n "$other" ]] \
        || { bad "${P}: no committee, or no active person for one of the administrators (committee '${row}', persons '${self}' '${other}')"; return; }
    grants="SELECT count(*) FROM idt.authz_grant WHERE subject_person_id = '${other}' AND role_key = 'body_admin' AND resource_id = '${unit}' AND state IN ('scheduled', 'active')"
    # the writes below happen once: a second run would find the first one's grant and count it against the refused one
    out="$(q "$db" "$grants")" || out=""
    [[ -n "$out" ]] || { bad "${P}: the committee admin grants could not be read from ${X}'s database, so nothing is written"; return; }
    [[ "$out" == 0 ]] || { bad "${P}: the grant this phase issues is already in ${X}'s database (${out} row(s)): once per customer, on a fresh stack"; return; }
    # nobody places or grants themselves, except as a non-voting helper
    ans="$(kt_call "$app" "$host" "$tok" POST "/api/v1/bodies/${body}/memberships" \
        "$(jq -cn --arg p "$self" --arg u "$unit" --arg d "$(date -u +%F)" '{personId: $p, orgUnitId: $u, participationKind: "non_voting_helper", voting: false, validFrom: $d}')")" || ans=""
    kt_judge_answer "${P}: startMembership (the administrator, non-voting, in the first committee)" "$ans" 201
    mid="$(kt_field "$ans" .id)"
    out="$(q "$db" "SELECT count(*) FROM idt.membership WHERE membership_id::text = '${mid}' AND person_id = '${self}' AND org_unit_id = '${unit}'")" || out=""
    kt_judge_rows "${P}: the membership" "$out" 1
    grant_body="$(jq -cn --arg b "$body" --arg p "$other" --arg u "$unit" '{bodyId: $b, subjectPersonId: $p, grantKind: "role", key: "body_admin", granterRole: "council_admin", resource: {kind: "org_unit", id: $u}}')"
    ans="$(kt_call "$app" "$host" "$low" POST /api/v1/authz/grants "$grant_body")" || ans=""
    kt_judge_answer "${P}: issueAuthzGrant without the level is the step-up refusal" "$ans" 401 insufficient-user-authentication
    out="$(q "$db" "$grants")" || out=""
    kt_judge_rows "${P}: the refused grant wrote nothing" "$out" 0
    ans="$(kt_call "$app" "$host" "$tok" POST /api/v1/authz/grants "$grant_body")" || ans=""
    kt_judge_answer "${P}: issueAuthzGrant with the level (committee admin to the other administrator)" "$ans" 201
    out="$(q "$db" "$grants")" || out=""
    kt_judge_rows "${P}: the grant" "$out" 1

    # 5. refusals are refusals, never an outage
    # without a changed token there is nothing to judge: an empty one is refused too, before any signature check
    rm -f "$OUT/secrets/kt-bad"
    if kt tamper --in "$(host_path "$tok")" --out "$(host_path "$OUT/secrets/kt-bad")"; then
        ans="$(kt_call "$app" "$host" "$OUT/secrets/kt-bad" GET /api/v1/persons/me/preference)" || ans=""
        kt_judge_answer "${P}: a changed signature is refused" "$ans" 401 unauthorized
    else bad "${P}: the token could not be changed"; fi
    ans="$(kt_call "$app" "$other_host" "$tok" GET /api/v1/persons/me/preference)" || ans=""
    kt_judge_answer "${P}: a token of ${X}'s realm on ${Y}'s host is refused" "$ans" 401 unauthorized

    # 4. the app's own route, as the person presses it: a session, not a token
    email="$(admin_addr "$X" invited)"
    jq -cn --arg e "$email" --arg u "$app_unit" '{firstName: "Proof", lastName: "Invited", email: $e, language: "de", unitId: $u, standing: "non_voting", admin: true}' > "$OUT/ledger/kernel-invite.json"
    ans="$(kt invite "${web[@]}" --body-file "$(host_path "$OUT/ledger/kernel-invite.json")" 2> "$OUT/ledger/kernel-invite.err")" \
        || { tail -n 3 "$OUT/ledger/kernel-invite.err" >&2; ans=""; }
    kt_judge_invite "${P}: POST /api/members/invite, signed in through the app" "$ans"
    out="$(q "$db" "SELECT count(*) FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id WHERE lower(p.email) = lower('${email}') AND m.org_unit_id = '${unit}'")" || out=""
    kt_judge_rows "${P}: the invited person's membership" "$out" 1
    out="$(q "$db" "SELECT count(*) FROM idt.authz_grant g JOIN idt.person p ON p.person_id = g.subject_person_id WHERE lower(p.email) = lower('${email}') AND g.role_key = 'body_admin' AND g.resource_id = '${unit}' AND g.state IN ('scheduled', 'active')")" || out=""
    kt_judge_rows "${P}: the invited person's committee admin right" "$out" 1

    # 6. the log of every request above
    kt_judge_logs "${P}: kernel-api's log" "$(docker logs --since "$since" "$kapi" 2>&1)"
}

phase_customer_after() {
    need_pooled
    trd440 > "$OUT/ledger/trd440-after.txt"
    if diff -q "$OUT/ledger/trd440-before.txt" "$OUT/ledger/trd440-after.txt" >/dev/null; then
        ok "customer-after: TRD-440 -- running containers and every project's services unchanged by two customers"
    else bad "customer-after: TRD-440 moved: $(diff "$OUT/ledger/trd440-before.txt" "$OUT/ledger/trd440-after.txt" | tr '\n' ' ')"; fi
}

run_phase() {
    case "$1" in
        customer-layout) phase_customer_layout ;;
        customer-before) phase_customer_before ;;
        customer-init) phase_customer_init ;;
        customer-create) phase_customer_create ;;
        customer-create-refuse) phase_customer_create_refuse ;;
        customer-panel-create-x) phase_customer_panel_create_x ;;
        customer-panel-create-y) phase_customer_panel_create_y ;;
        customer-executor-once-x) phase_customer_executor_once "$X" ;;
        customer-executor-once-y) phase_customer_executor_once "$Y" ;;
        customer-create-x) phase_customer_create_x ;;
        customer-create-y) phase_customer_create_y ;;
        customer-create-check) phase_customer_create_check ;;
        customer-rerun) phase_customer_rerun ;;
        customer-roster-repeat) phase_customer_roster_repeat ;;
        customer-suspend) phase_customer_suspend ;;
        customer-resume) phase_customer_resume ;;
        customer-reconcile) phase_customer_reconcile ;;
        customer-admins) phase_customer_admins ;;
        customer-governance-db) phase_customer_governance_db ;;
        customer-structure-refuse) phase_customer_structure_refuse ;;
        customer-structure-stop) phase_customer_structure_stop ;;
        customer-structure-repeat) phase_customer_structure_repeat ;;
        customer-structure-check) phase_customer_structure_check ;;
        customer-structure-rerun) phase_customer_structure_rerun ;;
        customer-kernel-token) phase_customer_kernel_token ;;
        customer-invited) phase_customer_invited ;;
        customer-reset) phase_customer_reset ;;
        customer-after) phase_customer_after ;;
        rehearsal-up) phase_rehearsal_up ;;
        rehearsal-run) phase_rehearsal_run ;;
        rehearsal-down) phase_rehearsal_down ;;
        panel-image) phase_panel_image ;;
        panel-up) phase_panel_up ;;
        panel-realm) phase_panel_realm ;;
        panel-start) phase_panel_start ;;
        panel-login) phase_panel_login ;;
        panel-verify) phase_panel_verify ;;
        panel-gate) phase_panel_gate ;;
        panel-isolated) phase_panel_isolated ;;
        panel-down) phase_panel_down ;;
        *) die "unknown phase '$1'" ;;
    esac
}

main() {
    [[ $# -gt 0 ]] || die "usage: customer-provision-proof.sh <phase>... (see the header)"
    PHASES="$*"
    info "STACK=${STACK} ledger=${OUT}/ledger"
    local ph
    for ph in "$@"; do run_phase "$ph"; done
    printf '%s phases [%s] checks=%s RED=%s\n' "$(now)" "$PHASES" "$CHECKS" "$RED" | ledger run.log
    (( CHECKS > 0 )) || { echo "[customer-proof] RED: zero checks ran" >&2; exit 1; }
    if (( RED )); then echo "[customer-proof] RED" >&2; exit 1; fi
    echo "[customer-proof] GREEN (${CHECKS} checks)"
}
# sourced (test/host/customer-provision-proof.bats unit-tests the helpers): stop here
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0
main "$@"
