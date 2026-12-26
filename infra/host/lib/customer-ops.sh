#!/usr/bin/env bash
# infra/host/lib/customer-ops.sh — the host half of the customer lifecycle as
# LIBRARY functions (TASK-043d-1, D10: moved, not duplicated, out of
# infra/host/bin/gremion-tenant; bodies unchanged except names). Since R31-I4
# no operator runs them by hand: the host-side executor's handlers
# (infra/host/lib/executor/handlers/*.sh) call them for a verified request;
# gremion-tenant keeps the bootstrap verbs and sources this file for tc().
#
# SOURCED, NEVER EXECUTED (no `set -euo pipefail` here, common.sh's rule); the
# caller sources common.sh first and sets strict mode itself.
#
# PHASES of customer_create: container phase A (the tenant-create one-shot of
# the ACTIVE colour: realm, kernel database, domain, storage prefix, first
# body, broker account), then THIS host's mail step (gremion-vendor-mail
# realm-smtp --realm <slug> --tenant <token>: the customer's own submission
# principal, issued and stamped; tenant-create is not on the mail network,
# TRD-045), then `record-step mail_principal_issued` (the container re-reads
# the stamp over Keycloak), then container phase B (first administrators, the
# --enable modules; the customer stays `provisioning`), then the new user
# management (customer_roster_to_kernel: the kernel-api migration of this
# customer, its catalogue sync, `tenant-create adopt-kernel-roster`), then --
# only for a create request that carries units and offices -- `tenant-create
# apply-structure`, then the
# router file, which the host writes (Q17: a compose etc/edge mount is refused,
# hygiene j4), then `tenant-create activate` (active LAST: a router failure
# never leaves an active customer with no route). A failed step STOPS: nothing
# after it runs -- except in the user management block: there the creation goes
# on (the customer is usable as before) and ends with an open point that names
# the step and the command that repeats it.
#
# A PARTIAL CREATE IS RE-RUN, NOT ROLLED BACK (create-harden H6). Every step is
# idempotent, so the same request run again resumes and nothing is created
# twice: phase A/B skip ledger-done steps and use ensure* adapters (realm,
# database, broker account, first accounts); the mail step lists the principal
# first and issues only when absent (gremion-vendor-mail G2); record-step reads
# the stamp back and records once; write_router replaces the file atomically;
# activate leaves an active customer alone. The user management block runs only
# while the customer is `provisioning`: a rerun of the creation never switches a
# customer that exists already.
#
# TRD-440: customer_create counts the running containers and every project's
# `config --services` before and after, and fails if either moved -- a
# customer adds databases, a realm and accounts, never a container.
#
# SECRETS never reach an argv: the app passwords, admin URLs and the
# provisioner credential tenant-create reads are 0600 files under
# etc/secrets/tenant-create (written by `init`; mounted read-only), and the
# vendor mail principal's password never leaves gremion-vendor-mail.

# The release's own infra/host/bin (this file lives in its ../lib): the
# sibling gremion-vendor-mail resolves its ops/vendor-mail tree from there.
CUSTOMER_OPS_BIN="$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)"

SLUG_RE='^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
EMAIL_RE='^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$'

ROOT="${ROOT:-}"
RELEASE_DIR="${RELEASE_DIR:-}"
COLOUR="${COLOUR:-}"
OPERATOR_ID="${OPERATOR_ID:-${GREMION_OPERATOR_ID:-}}"

setup_paths() {
    ROOT="$(gremion_root)"
    RELEASE_DIR="${GREMION_RELEASE_DIR:-${ROOT}/current}"
}

# env_key <file> <key> — ONE key of an env file (the gremion-vendor-mail reader).
env_key() {
    local file="$1" key="$2" n v
    [[ -f "$file" ]] || die "env file not found: ${file}" "$GREMION_EXIT_USAGE"
    n="$(grep -c "^${key}=" "$file" || true)"
    [[ "$n" -le 1 ]] || die "duplicate key ${key} in ${file}" "$GREMION_EXIT_USAGE"
    v="$(sed -n "s/^${key}=//p" "$file")"
    v="${v%$'\r'}"
    if [[ "$v" == \"*\" || "$v" == \'*\' ]]; then v="${v:1:${#v}-2}"; fi
    printf '%s' "$v"
}

active_colour() {
    local f="${ROOT}/runtime/active-colour" c=""
    [[ -f "$f" ]] && c="$(tr -d '[:space:]' < "$f")"
    case "$c" in
        blue|green) COLOUR="$c" ;;
        *) die "runtime/active-colour is '${c:-absent}', not blue or green: deploy a colour first (tenant-create runs in the active colour)" "$GREMION_EXIT_USAGE" ;;
    esac
}

need_slug() {   # <slug>
    [[ -n "${1:-}" ]] || die "missing <slug>" "$GREMION_EXIT_USAGE"
    [[ "$1" =~ $SLUG_RE && ${#1} -ge 3 && ${#1} -le 30 && "$1" != platform ]] \
        || die "invalid customer slug '$1' (^[a-z][a-z0-9]*(-[a-z0-9]+)*$, 3-30, not platform)" "$GREMION_EXIT_USAGE"
}

need_operator() {
    [[ -n "$OPERATOR_ID" ]] || die "no operator id: pass --operator <uuid> or export GREMION_OPERATOR_ID (the ops-realm user id)" "$GREMION_EXIT_USAGE"
    [[ "$OPERATOR_ID" =~ $UUID_RE ]] || die "operator id '${OPERATOR_ID}' is not a lowercase uuid" "$GREMION_EXIT_USAGE"
}

token_of() { printf '%s' "${1//-/_}"; }

# need_value "$@" — the flag in $1 carries a value in $2 (usage exit 2, named),
# never a bare `shift 2` failing under errexit with exit 1 and no message.
need_value() {
    [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || die "$1 requires a value" "$GREMION_EXIT_USAGE"
}

# tc <args...> — the tenant-create one-shot of the ACTIVE colour, the one
# shape a compose command takes on a host (N20): --env-file, no -f, no -p.
# The optional TC_MOUNT carries extra `run` arguments: create's read-only
# --config mount, or init's bootstrap-provisioner scratch mount and name-only -e's.
TC_MOUNT=()
# release_tip -- TASK-044 (lane note D4, A6), re-applied after the cmd_create
# move: the full commit id of the release tree gremion-deploy authenticated
# (H10: HEAD == the verified tag's commit). The level-1 enable gate compares
# isolation evidence with it. It is DERIVED here and never read from the
# caller's environment or a request payload; a tree that is no git checkout of
# its own (a parent repository must not lend its HEAD) or a value that is not
# 40/64 lowercase hex gives the empty string, which the gate turns into
# NO_RELEASE_TIP at enable time only.
release_tip() {
    local sha=""
    if [[ -e "${RELEASE_DIR}/.git" ]] && command -v git >/dev/null 2>&1; then
        sha="$(git -C "$RELEASE_DIR" rev-parse --verify 'HEAD^{commit}' 2>/dev/null || true)"
    fi
    [[ "$sha" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]] || sha=""
    printf '%s' "$sha"
}

#
# create-harden H4 (HIGH-1): under the executor (GREMION_EXECUTOR_REQUEST_ID,
# set by gremion-executor for the request it runs) the container carries the
# label gremion.request=<id>. The container is the docker daemon's child, not
# the compose client's: killing the client (a lost lease, a signal) leaves it
# running, and the executor kills it by this label and confirms it gone.
# ensure_governance_dir -- the credential directory tenant-create bind-mounts read-write
# (etc/secrets/governance). A bind source that is missing when the container starts is made by the
# docker daemon as root:root; the deploy user then cannot chmod it, the files tenant-create writes
# into it would sit in a root-owned directory, and the host backup (which runs as the deploy user)
# could not read the tree. So the host makes it, 0700, before EVERY tenant-create run: an upgraded
# host runs `reconcile` long before it runs `init`. Run as root (sudo), the directory is handed to
# the owner of etc/secrets, which is the deploy user.
ensure_governance_dir() {
    local d="${ROOT}/etc/secrets/governance"
    mkdir -p "$d" || die "cannot create ${d}" "$GREMION_EXIT_ASSERT"
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
        chown --reference="${ROOT}/etc/secrets" "$d" || die "cannot hand ${d} to the owner of ${ROOT}/etc/secrets" "$GREMION_EXIT_ASSERT"
    fi
    chmod 700 "$d" || die "cannot chmod 700 ${d} (a directory the docker daemon made is root-owned: chown it to the deploy user once)" "$GREMION_EXIT_ASSERT"
}

# ensure_tenant_secrets_dir -- the per-customer secrets directory (TENANT_SECRETS_DIR of the colour's env
# file, #85): gremion-ui, migrate and kernel-api mount it read-only, tenant-create writes it. Its default,
# ./secrets/tenants, lies INSIDE the release tree, which a redeploy replaces and a build context copies, so
# app.env.tmpl sets it under etc/secrets and this REFUSES a value that is absent, relative, inside the release
# tree, or not a leaf apart from the credential directories (the tenant-create admin files and the governance
# credentials must never sit inside what gremion-ui mounts, and the mount must never be one of their parents:
# gremion-ui/scripts/check-tenant-secrets-dir.mjs holds the same line for the provisioner file). Made 0700 by
# the host before EVERY run, like ensure_governance_dir: a bind source the daemon creates is root-owned, and the
# files tenant-create writes there are handed to uid 1000 (gremion-ui/scripts/tenant-secret-file.ts).
ensure_tenant_secrets_dir() {
    local envfile="${ROOT}/etc/env/app-${COLOUR}.env" d rel c
    d="$(env_key "$envfile" TENANT_SECRETS_DIR)"
    [[ -n "$d" ]] || die "TENANT_SECRETS_DIR is not set in ${envfile}: compose would bind ./secrets/tenants inside the release tree, which a redeploy replaces and a build copies (#85). Render the env files again (gremion-init-secrets) or set it to a directory under ${ROOT}/etc/secrets" "$GREMION_EXIT_USAGE"
    [[ "$d" == /* ]] || die "TENANT_SECRETS_DIR '${d}' is not an absolute path (compose would resolve it against the release tree)" "$GREMION_EXIT_USAGE"
    d="$(realpath -m -- "$d")"
    rel="$(realpath -m -- "$RELEASE_DIR")"
    if [[ "$d" == "$rel" || "$d" == "$rel"/* ]]; then
        die "TENANT_SECRETS_DIR '${d}' is inside the release tree ${rel}: a redeploy would replace it and a build context would copy it (#85)" "$GREMION_EXIT_USAGE"
    fi
    for c in "${ROOT}/etc/secrets/tenant-create" "${ROOT}/etc/secrets/governance"; do
        c="$(realpath -m -- "$c")"
        # the directory is, contains, or lies inside a credential directory: all three are refused
        if [[ "$d" == "$c" || "$d" == "$c"/* || "$c" == "$d"/* ]]; then
            die "TENANT_SECRETS_DIR '${d}' is not a leaf apart from ${c}: gremion-ui mounts it, so a credential directory may neither sit inside it nor contain it" "$GREMION_EXIT_USAGE"
        fi
    done
    # etc/secrets itself, and anything above it, would contain every credential directory
    if [[ "$(realpath -m -- "${ROOT}/etc/secrets")" == "$d"/* || "$(realpath -m -- "${ROOT}/etc/secrets")" == "$d" ]]; then
        die "TENANT_SECRETS_DIR '${d}' contains etc/secrets: gremion-ui would mount every credential on the host" "$GREMION_EXIT_USAGE"
    fi
    mkdir -p "$d" || die "cannot create ${d}" "$GREMION_EXIT_ASSERT"
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
        chown --reference="${ROOT}/etc/secrets" "$d" || die "cannot hand ${d} to the owner of ${ROOT}/etc/secrets" "$GREMION_EXIT_ASSERT"
    fi
    chmod 700 "$d" || die "cannot chmod 700 ${d} (a directory the docker daemon made is root-owned: chown it to the deploy user once)" "$GREMION_EXIT_ASSERT"
}

# request_label_args -- sets REQUEST_LABEL: the label of the executor's request
# (H4 HIGH-1, above), empty outside one.
REQUEST_LABEL=()
request_label_args() {
    REQUEST_LABEL=()
    [[ -n "${GREMION_EXECUTOR_REQUEST_ID:-}" ]] || return 0
    [[ "$GREMION_EXECUTOR_REQUEST_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] \
        || die "GREMION_EXECUTOR_REQUEST_ID is not a request id: '${GREMION_EXECUTOR_REQUEST_ID}'" "$GREMION_EXIT_USAGE"
    REQUEST_LABEL=(--label "gremion.request=${GREMION_EXECUTOR_REQUEST_ID}")
}

tc() {
    local envfile="${ROOT}/etc/env/app-${COLOUR}.env"
    [[ -f "$envfile" ]] || die "env file absent: ${envfile}" "$GREMION_EXIT_USAGE"
    ensure_governance_dir
    ensure_tenant_secrets_dir
    local tip; tip="$(release_tip)"
    request_label_args
    # request-verify accepts units and offices only from a host program that applies them. It runs in the image of the
    # current release; a program keeps the library it loaded at its start, and an older one would leave them out.
    local -a applies=()
    [[ "${1:-}" != request-verify ]] || applies=(-e GREMION_HOST_APPLIES_STRUCTURE=1)
    ( cd "$RELEASE_DIR" && docker compose --env-file "$envfile" run --rm -T \
        ${REQUEST_LABEL[@]+"${REQUEST_LABEL[@]}"} \
        -e "GREMION_RELEASE_TIP=${tip}" \
        -e TRAEFIK_CERT_RESOLVER -e EDGE_BIND_IP -e EDGE_BIND_IP6 -e TENANT_DNS_PREFLIGHT -e GREMION_SCRATCH_FIXTURES -e GREMION_PRODUCTION_STACK \
        ${applies[@]+"${applies[@]}"} \
        "${TC_MOUNT[@]}" tenant-create "$@" )
}

vendor_mail() { "${CUSTOMER_OPS_BIN}/gremion-vendor-mail" "$@"; }

# How long one kernel-api run may last. Far above what a migration or a sync of
# one customer takes: it is there so that a run that does not end cannot keep the
# request, the router and the host lock.
KERNEL_RUN_LIMIT="${GREMION_KERNEL_RUN_LIMIT_SECONDS:-900}"

# kernel_run_watchdog <label> <seconds> <flag file> <shell pid> -- after <seconds>
# says so in the flag file and stops the run's container, found by the run's own
# label. The caller ends it when the run returns; it also ends by itself once the
# shell that started the run is gone (that is a subshell, so not $$). It counts in
# one-second steps, so nothing of it stays behind for long.
kernel_run_watchdog() {
    local label="$1" limit="$2" flag="$3" shell="$4" ids="" waited=0
    while (( waited < limit )); do
        sleep 1; waited=$((waited + 1))
        kill -0 "$shell" 2>/dev/null || return 0
    done
    echo reached > "$flag"
    while kill -0 "$shell" 2>/dev/null; do
        ids="$(docker ps -q --filter "label=${label}")" || ids=""
        # shellcheck disable=SC2086  # one id per word
        [[ -z "$ids" ]] || docker kill $ids || true
        sleep 5
    done
}

# kernel_api_once <service> <args...> -- one run of the kernel API's program with
# the image of the ACTIVE colour: `kernel-api-migrate` (the migration one-shot)
# or `kernel-api` (the serving service's environment, for the catalogue sync).
# The whole node command is passed: arguments after a service name replace its
# command. Same request label as tc(). The `kernel-api` one-off empties the
# events-metrics label of its service, so the host collector skips it. A run that
# does not end within KERNEL_RUN_LIMIT seconds is stopped and has failed.
kernel_api_once() {
    local service="$1"; shift
    local envfile="${ROOT}/etc/env/app-${COLOUR}.env"
    [[ -f "$envfile" ]] || die "env file absent: ${envfile}" "$GREMION_EXIT_USAGE"
    ensure_tenant_secrets_dir
    request_label_args
    local -a label=(${REQUEST_LABEL[@]+"${REQUEST_LABEL[@]}"})
    [[ "$service" != kernel-api ]] || label+=(--label org.gremion.events-metrics=)
    [[ "$KERNEL_RUN_LIMIT" =~ ^[1-9][0-9]{0,5}$ ]] \
        || die "GREMION_KERNEL_RUN_LIMIT_SECONDS is not a number of seconds: '${KERNEL_RUN_LIMIT}'" "$GREMION_EXIT_USAGE"
    local run="gremion.kernel-run=$$-${RANDOM}${RANDOM}" flag="" dog="" rc=0 shell="$BASHPID"
    flag="$(mktemp)" || die "cannot make a temporary file" "$GREMION_EXIT_ASSERT"
    # without the host lock (fd 9) and the caller's streams: it must hold neither open
    kernel_run_watchdog "$run" "$KERNEL_RUN_LIMIT" "$flag" "$shell" < /dev/null > /dev/null 2>&1 9>&- &
    dog=$!
    ( cd "$RELEASE_DIR" && docker compose --env-file "$envfile" run --rm --no-deps --pull never -T \
        ${label[@]+"${label[@]}"} --label "$run" \
        "$service" node services/kernel-api/dist/index.js "$@" < /dev/null ) || rc=$?
    kill "$dog" 2>/dev/null || true
    wait "$dog" 2>/dev/null || true
    if (( rc != 0 )) && [[ -s "$flag" ]]; then
        bad "the ${service} run did not end within ${KERNEL_RUN_LIMIT} s; its container was stopped"
    fi
    rm -f -- "$flag"
    return "$rc"
}

# The mail transport front (PLAN-mail-transport M2): ONE launcher decides, from
# MAIL_TRANSPORT (relay | stalwart; no default), how a realm's sender is stamped.
# Every realm-smtp call goes through mail_realm_smtp -- stalwart hands over to
# gremion-vendor-mail untouched, relay stamps the shared relay sender.
mail_front() { "${CUSTOMER_OPS_BIN}/gremion-mail" "$@"; }
mail_realm_smtp() { mail_front realm-smtp "$@"; }
# mail_sender_args -- sets MAIL_SENDER_ARGS to the container-side flag that tells
# tenant-create which sender the host stamped (relay only; stalwart passes nothing,
# so its container calls are byte-identical to before). Fails closed when the
# transport cannot be resolved.
MAIL_SENDER_ARGS=()
mail_sender_args() {
    local t j
    MAIL_SENDER_ARGS=()
    t="$(mail_front transport)" || return 1
    if [[ "$t" == relay ]]; then
        j="$(mail_front sender-json)" || return 1
        MAIL_SENDER_ARGS=(--sender-json "$j")
    fi
}

load_host_facts() {
    local state="${ROOT}/etc/env/state.env"
    TRAEFIK_CERT_RESOLVER="$(env_key "$state" TRAEFIK_CERT_RESOLVER)"
    [[ -n "$TRAEFIK_CERT_RESOLVER" ]] || die "TRAEFIK_CERT_RESOLVER is empty in ${state}" "$GREMION_EXIT_USAGE"
    # The DNS pre-flight compares the customer's host with the edge's own
    # public addresses (the state project's required EDGE_BIND_IP/_IP6).
    EDGE_BIND_IP="$(env_key "$state" EDGE_BIND_IP)"
    EDGE_BIND_IP6="$(env_key "$state" EDGE_BIND_IP6)"
    [[ -n "$EDGE_BIND_IP" ]] || die "EDGE_BIND_IP is empty in ${state}" "$GREMION_EXIT_USAGE"
    export TRAEFIK_CERT_RESOLVER EDGE_BIND_IP EDGE_BIND_IP6
}

# ── TRD-440: no container per customer ─────────────────────────────────────
# Every measurement must SUCCEED (review C, r2): a failing `docker ps` or
# `config --services` used to yield an empty field on both sides, which
# compared equal. Each project renders from its own directory, as
# scripts/check-pooled-stack.mjs does (ops and mail name COMPOSE_FILEs
# relative to compose/observability and infra/host/mail).
container_fingerprint() {
    local n f name dir svcs="" out
    out="$(docker ps -q)" || die "TRD-440: docker ps failed" "$GREMION_EXIT_ASSERT"
    n="$(grep -c . <<< "$out" || true)"
    for name in state app-blue app-green ops mail; do
        f="${ROOT}/etc/env/${name}.env"
        [[ -f "$f" ]] || continue
        case "$name" in
            ops)  dir="${RELEASE_DIR}/compose/observability" ;;
            mail) dir="${RELEASE_DIR}/infra/host/mail" ;;
            *)    dir="$RELEASE_DIR" ;;
        esac
        out="$(cd "$dir" && docker compose --env-file "$f" config --services)" \
            || die "TRD-440: docker compose config --services failed for the ${name} project" "$GREMION_EXIT_ASSERT"
        [[ -n "$out" ]] || die "TRD-440: the ${name} project renders no service" "$GREMION_EXIT_ASSERT"
        svcs+="${name}:$(sort <<< "$out" | tr '\n' ',');"
    done
    printf 'containers=%s services=%s' "$n" "$svcs"
}

# ── the router file (Q17: the host writes emit.ts's contract) ─────────────
write_router() {   # <slug>
    local slug="$1" dir="${ROOT}/etc/edge" final tmp
    final="${dir}/tenant-${slug}.yml"
    [[ -d "$dir" ]] || die "etc/edge is absent: ${dir}" "$GREMION_EXIT_USAGE"
    # The temp name does not end in .yml: Traefik's file provider never loads it.
    tmp="$(mktemp "${dir}/.tenant-${slug}.XXXXXX.tmp")"
    # shellcheck disable=SC2064  # expand $tmp now
    trap "rm -f '${tmp}'" EXIT
    tc render-router "$slug" > "$tmp" || die "render-router ${slug} failed" "$GREMION_EXIT_ASSERT"
    if [[ ! -s "$tmp" ]] || ! grep -q '^  routers:' "$tmp"; then
        die "render-router ${slug} printed no router document" "$GREMION_EXIT_ASSERT"
    fi
    grep -qF "    tenant-${slug}.kc:" "$tmp" || die "the router document of ${slug} carries no realm router (Q16)" "$GREMION_EXIT_ASSERT"
    chmod 644 "$tmp"
    sync "$tmp" 2>/dev/null || true
    mv -f "$tmp" "$final" || die "could not move the router file into place: ${final}" "$GREMION_EXIT_ASSERT"
    sync "$dir" 2>/dev/null || true
    trap - EXIT
    ok "router file ${final} written"
}

# ── the mail step: the ONE seam between phase A and phase B ────────────────
# mail_step <slug> <token> -- how a customer's mail identity is issued, chosen
# at deploy time by MAIL_TRANSPORT (operator decision 2026-10-21: external SMTP
# relay OR slim Stalwart). customer_create calls nothing else for mail.
#   stalwart  the customer's own submission principal kc-<token>@ (vendor-mail
#             realm-smtp), then the ledger step mail_principal_issued -- the
#             behaviour this step always had, byte for byte.
#   relay     NO per-realm principal: the realm is stamped with the shared
#             relay sender (gremion-mail realm-smtp), then the SAME ledger step
#             mail_principal_issued records after the container reads the stamp
#             back (8/8 stays 8/8; the step kind does not change).
# An unresolved or unknown MAIL_TRANSPORT fails closed BEFORE any identity is
# issued, so phase B does not run. MAIL_SENDER_ARGS carries the relay descriptor
# on to the container calls that follow (record-step here, phase B after).
mail_step() {
    local slug="$1" token="$2" transport
    transport="$(mail_front transport)"         || die "MAIL_TRANSPORT is unresolved or not a transport this release knows (relay, stalwart); the mail step of ${slug} did not run and phase B does not run" "$GREMION_EXIT_USAGE"
    case "$transport" in
        stalwart)
            MAIL_SENDER_ARGS=()
            info "host: the customer's own submission principal kc-${token}@"
            mail_realm_smtp --realm "$slug" --tenant "$token"                 || die "the mail step of ${slug} failed; phase B does not run (a rerun resumes here)" "$GREMION_EXIT_ASSERT"
            tc record-step "$slug" mail_principal_issued --operator "$OPERATOR_ID"                 || die "record-step mail_principal_issued of ${slug} failed" "$GREMION_EXIT_ASSERT"
            ;;
        relay)
            mail_sender_args || die "the relay sender of ${slug} could not be resolved; phase B does not run" "$GREMION_EXIT_ASSERT"
            info "host: the shared relay sender (no per-customer principal)"
            mail_realm_smtp --realm "$slug" --tenant "$token"                 || die "the mail step of ${slug} failed; phase B does not run (a rerun resumes here)" "$GREMION_EXIT_ASSERT"
            tc record-step "$slug" mail_principal_issued --operator "$OPERATOR_ID" "${MAIL_SENDER_ARGS[@]}"                 || die "record-step mail_principal_issued of ${slug} failed" "$GREMION_EXIT_ASSERT"
            ;;
        *)
            die "MAIL_TRANSPORT resolved to ${transport}, which this release does not know (relay, stalwart); the mail step of ${slug} did not run" "$GREMION_EXIT_USAGE"
            ;;
    esac
}

# ── the new user management (roster.source = kernel) ───────────────────────
# customer_roster_to_kernel <slug> <customer id> [--retire-dump] -- the kernel-api
# migration of this one customer, its catalogue sync, then adopt-kernel-roster.
# Idempotent; stops at the first step that does not get there and returns 11
# (migration), 12 (catalogue sync) or 13 (adoption: the customer was not moved),
# 14 (moved, but realm roles of administrators did not follow; ROSTER_ROLES_LEFT
# says whose) or 15 (the adopt verb gave no answer: not known). Called where
# errexit is off, so every step returns explicitly; the subshells keep a `die`
# inside a step from ending the caller. --retire-dump goes to the migration (an
# active customer gets a pre-migration dump there). The adopt verb exits 0 for
# `pending` and `refused` too, so its JSON line decides.
ROSTER_ROLES_LEFT=""
customer_roster_to_kernel() {
    local slug="$1" customer="$2" retire="${3:-}" out="" line="" answer="" rc=0
    [[ "$customer" =~ $UUID_RE ]] || { bad "the customer id of ${slug} could not be read"; return 13; }
    info "kernel migration of ${slug} (kernel-api-migrate)"
    ( kernel_api_once kernel-api-migrate migrate --customer "$customer" ${retire:+"$retire"} ) || return 11
    info "catalogue sync of ${slug} (kernel-api authz sync)"
    ( kernel_api_once kernel-api authz sync --customer "$customer" ) || return 12
    info "new user management of ${slug} (adopt-kernel-roster)"
    out="$(tc adopt-kernel-roster "$slug" < /dev/null)" || rc=$?
    [[ -z "$out" ]] || printf '%s\n' "$out"
    line="$(grep '^{' <<< "$out" | tail -n 1 || true)"
    answer="$(jq -r '.roster
        | if .status == "adopted" or .status == "already_kernel" then
              (if (.projection.failed // 0) == 0 then "complete" else "roles \(.projection.failed) administrator(s)" end)
          elif .status == "failed" and .onKernel == true then "roles its administrators"
          else "\(.status // "no status") \(.code // "")" end' <<< "$line" 2>/dev/null)" || answer=""
    [[ "$answer" != complete || "$rc" -ne 0 ]] || return 0
    bad "the new user management of ${slug} is not complete (adopt-kernel-roster exit ${rc}: ${answer:-no answer})"
    case "$answer" in
        'roles '*) ROSTER_ROLES_LEFT="${answer#roles }"; return 14 ;;
        ''|complete) return 15 ;;
    esac
    return 13
}

# The executor keeps ONE such line for the outcome of a creation. creation_say <step|""> <text> prints it (with a step:
# an open point; without: a note) and remembers it, so that creation_structure can carry it on in its own.
CREATION_SAID="" CREATION_SAID_STEP=""
creation_say() {
    CREATION_SAID_STEP="$1" CREATION_SAID="$2"
    if [[ -n "$1" ]]; then
        printf '@@executor-open %s %s\n' "$1" "$2" >&2
    else
        printf '@@executor-note %s\n' "$2" >&2
    fi
}

# creation_roster <slug> -- the block above for a customer that is STILL BEING
# CREATED, between phase B and the router. Never ends the creation. What is left
# open goes to stderr as ONE line the executor reads:
#   @@executor-open <step> <note>   a step did not get there (an error at <step>)
#   @@executor-note <note>          nothing was run, and the request says why
creation_roster() {
    local slug="$1" out="" line="" status="" customer="" step="" rc=0
    local repeat="gremion-tenant adopt-kernel-roster ${slug} --reason <text>"
    CREATION_SAID="" CREATION_SAID_STEP=""
    out="$(tc status "$slug" < /dev/null)" || out=""
    line="$(grep '^{' <<< "$out" | tail -n 1 || true)"
    status="$(jq -r '.status // empty' <<< "$line" 2>/dev/null)" || status=""
    customer="$(jq -r '.customerId // empty' <<< "$line" 2>/dev/null)" || customer=""
    case "$status" in
        provisioning)
            customer_roster_to_kernel "$slug" "$customer" || rc=$?
            case "$rc" in
                0) return 0 ;;
                11) step=kernel-migrate ;;
                12) step=catalogue-sync ;;
                14)
                    creation_say roster "the customer is on the new user management, but the realm roles of ${ROSTER_ROLES_LEFT} did not follow; repeat with: ${repeat}"
                    return 0 ;;
                *) step=roster ;;
            esac
            creation_say "$step" "the new user management is not complete (step ${step} did not finish); repeat with: ${repeat}"
            ;;
        '')
            creation_say roster "the new user management is not complete (step roster: the state of the customer could not be read); repeat with: ${repeat}"
            ;;
        *)
            creation_say "" "the customer was already ${status}, so its user management was not changed; if it is not on the new one yet: ${repeat}"
            ;;
    esac
    return 0
}

# creation_structure <slug> <file> -- the units and offices of a create request, written by apply-structure while the
# customer is still `provisioning`. `applied` goes on. `skipped` goes on with a note: the customer has been live, what it
# holds is its own, and the outcome says that the request's tree was not looked at. `kept` goes on with an open point:
# kernel units cannot be deleted, so stopping would be a dead end. Anything else ends the creation BEFORE the router: the
# customer does not go live, and a new request resumes.
creation_structure() {
    local slug="$1" file="$2" out="" line="" status="" why="" open="" text="" rc=0
    # the step's name for the executor's lease and outcome (seed_vertical.sh does the same)
    if declare -F executor_step >/dev/null; then executor_step structure; fi
    info "structure (container): the units and offices of the request"
    TC_MOUNT=(-v "$(realpath "$file"):/run/gremion/structure.json:ro")
    out="$(tc apply-structure "$slug" --structure-json /run/gremion/structure.json < /dev/null)" || rc=$?
    TC_MOUNT=()
    [[ -z "$out" ]] || printf '%s\n' "$out"
    line="$(grep '^{' <<< "$out" | tail -n 1 || true)"
    status="$(jq -r '.status // empty' <<< "$line" 2>/dev/null)" || status=""
    case "${rc}:${status}" in
        0:applied) return 0 ;;
        0:skipped) text="the customer has been live, so this run did not check or write the units and offices of the request; compare them in the app." ;;
        0:kept)
            why="$(jq -r '.difference.code // empty' <<< "$line" 2>/dev/null)" || why=""
            if [[ "$why" == top_name ]]; then
                why="the top unit already has another name, from an earlier request"
            else
                why="the customer already holds others that do not match it (${why:-unknown})"
            fi
            open=structure
            text="the units and offices of this request were not written: ${why}. Set up the structure in the app."
            ;;
        *) die "the structure of ${slug} was not written (apply-structure exit ${rc}: ${status:-no answer}); the customer is not live, a new request resumes from the ledger" "$GREMION_EXIT_ASSERT" ;;
    esac
    # one line for both: what creation_roster said follows, so that its command stays last; an open point of either side
    # keeps the line open, at the step that is open
    if [[ -n "$CREATION_SAID" ]]; then
        text="${text} Also: ${CREATION_SAID}"
        open="${open:-$CREATION_SAID_STEP}"
    fi
    creation_say "$open" "$text"
}

# ── create (was gremion-tenant's cmd_create) ───────────────────────────────
# customer_create <slug> --host <host> --config <file> --it-admin <email>
#   --council-admin <email> --operator <uuid> [--enable a,b] [--body-name <name>]
#   [--dpia-json <file>] [--structure-json <file>]
# --structure-json: the request's units and offices (creation_structure).
# --dpia-json (TASK-043d C13): the operator's per-module DPIA decisions of the
# create request, mounted read-only and handed to both container phases
# (TASK-044's CreateSpec.dpia reads it; a container without it ignores it).
customer_create() {
    local slug="${1:-}"; shift || true
    need_slug "$slug"
    local host="" config="" it="" council="" enable="" body="" dpia="" structure=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --host) need_value "$@"; host="$2"; shift 2 ;;
            --config) need_value "$@"; config="$2"; shift 2 ;;
            --it-admin) need_value "$@"; it="$2"; shift 2 ;;
            --council-admin) need_value "$@"; council="$2"; shift 2 ;;
            --enable) need_value "$@"; enable="$2"; shift 2 ;;
            --body-name) need_value "$@"; body="$2"; shift 2 ;;
            --operator) need_value "$@"; OPERATOR_ID="$2"; shift 2 ;;
            --dpia-json) need_value "$@"; dpia="$2"; shift 2 ;;
            --structure-json) need_value "$@"; structure="$2"; shift 2 ;;
            *) die "create: unknown argument: $1" "$GREMION_EXIT_USAGE" ;;
        esac
    done
    need_operator
    [[ -n "$host" ]] || die "create needs --host <host>" "$GREMION_EXIT_USAGE"
    [[ -f "$config" ]] || die "create needs --config <existing file>" "$GREMION_EXIT_USAGE"
    [[ "$it" =~ $EMAIL_RE ]] || die "create needs --it-admin <email>" "$GREMION_EXIT_USAGE"
    [[ "$council" =~ $EMAIL_RE ]] || die "create needs --council-admin <email>" "$GREMION_EXIT_USAGE"
    [[ -z "$enable" || "$enable" =~ ^[a-z][a-z0-9_]*(,[a-z][a-z0-9_]*)*$ ]] || die "--enable takes a,b,c module ids" "$GREMION_EXIT_USAGE"
    [[ -z "$dpia" || -f "$dpia" ]] || die "--dpia-json names no file" "$GREMION_EXIT_USAGE"
    [[ -z "$structure" || -f "$structure" ]] || die "--structure-json names no file" "$GREMION_EXIT_USAGE"
    active_colour
    load_host_facts
    local token before after
    token="$(token_of "$slug")"
    before="$(container_fingerprint)"

    local -a flags=("$slug" --host "$host" --config /run/gremion/tenant-config.json --operator "$OPERATOR_ID"
                    --it-admin "$it" --council-admin "$council")
    [[ -z "$enable" ]] || flags+=(--enable "$enable")
    [[ -z "$body" ]] || flags+=(--body-name "$body")
    local -a mounts=(-v "$(realpath "$config"):/run/gremion/tenant-config.json:ro")
    if [[ -n "$dpia" ]]; then
        flags+=(--dpia-json /run/gremion/dpia.json)
        mounts+=(-v "$(realpath "$dpia"):/run/gremion/dpia.json:ro")
    fi
    TC_MOUNT=("${mounts[@]}")

    info "phase A (container): realm, kernel database, domain, storage prefix, first body, broker account"
    tc phase-a "${flags[@]}" || die "phase A of ${slug} failed; a rerun resumes from the ledger" "$GREMION_EXIT_ASSERT"
    TC_MOUNT=()
    mail_step "$slug" "$token"
    TC_MOUNT=("${mounts[@]}")
    info "phase B (container): first administrators, modules (the customer stays provisioning until its route exists)"
    tc phase-b "${flags[@]}" --defer-activation ${MAIL_SENDER_ARGS[@]+"${MAIL_SENDER_ARGS[@]}"} || die "phase B of ${slug} failed; a rerun resumes from the ledger" "$GREMION_EXIT_ASSERT"
    TC_MOUNT=()
    # BEFORE the router and the activation: a stop anywhere up to here leaves the customer `provisioning`, so a rerun runs it again
    creation_roster "$slug"
    # after the move, so the tree is written in the model the customer ends on; before the router, so a stop leaves it unserved
    if [[ -n "$structure" ]]; then creation_structure "$slug" "$structure"; fi
    write_router "$slug"
    # H3: active LAST -- a router failure above leaves the customer provisioning
    # (no route, not served), never active without one.
    info "activate (container): the router is written, the customer goes active"
    tc activate "$slug" || die "activating ${slug} failed; a rerun resumes from the ledger" "$GREMION_EXIT_ASSERT"

    after="$(container_fingerprint)"
    if [[ "$before" != "$after" ]]; then
        bad "TRD-440: the container set moved during create (before: ${before}; after: ${after})"
        exit "$GREMION_EXIT_ASSERT"
    fi
    ok "customer ${slug} created (TRD-440: container set unchanged)"
}

# ── suspend and resume (TRD-044, PRD-OPS-004; were gremion-tenant's cmd_*) ──
# The executor's `suspend` / `resume` handlers call these; gremion-tenant's
# break-glass verbs call them too. DATA IS UNTOUCHED: the container verbs only
# flip the status, the realm and the broker users, and the host step only the
# mail principal. The router file stays exactly as it is: a suspended customer's
# route keeps resolving and the app serves its branded 503 on status `suspended`
# (suspendCustomer sets the status FIRST). Each verb takes the TRD-440 fingerprint
# before and after ITS OWN run and fails if it moved. The two runs may be weeks
# apart (deploys, colour switches in between), so nothing is compared across them.

# _lifecycle_args <verb> <slug> [--operator <uuid>] -- validates; sets OPERATOR_ID.
_lifecycle_args() {
    local verb="$1"; shift
    local slug="${1:-}"; shift || true
    need_slug "$slug"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --operator) need_value "$@"; OPERATOR_ID="$2"; shift 2 ;;
            *) die "${verb}: unknown argument: $1" "$GREMION_EXIT_USAGE" ;;
        esac
    done
    need_operator
}

customer_suspend() {   # <slug> --operator <uuid>
    local slug="${1:-}" before after
    _lifecycle_args suspend "$@"
    active_colour
    before="$(container_fingerprint)"
    tc suspend "$slug" --operator "$OPERATOR_ID" || die "suspend of ${slug} failed in the container" "$GREMION_EXIT_ASSERT"
    # The tenant is already 503 with its realm disabled (fail closed). The host
    # step un-stamps the realm's sender before it deletes the principal, and every
    # step is re-runnable, so a failure here is recovered by the same verb (the
    # container step above repeats harmlessly).
    mail_realm_smtp --realm "$slug" --tenant "$(token_of "$slug")" --revoke \
        || die "the principal of ${slug} could not be revoked; the customer is already suspended, rerun gremion-tenant suspend ${slug} to converge" "$GREMION_EXIT_ASSERT"
    after="$(container_fingerprint)"
    if [[ "$before" != "$after" ]]; then
        bad "TRD-440: the container set moved during suspend (before: ${before}; after: ${after})"
        exit "$GREMION_EXIT_ASSERT"
    fi
    ok "customer ${slug} suspended (TRD-440: container set unchanged, data untouched)"
}

customer_resume() {   # <slug> --operator <uuid>
    local slug="${1:-}" before after
    _lifecycle_args resume "$@"
    active_colour
    # an older release kept a per-suspend record here; it is never read any more
    rm -f "${ROOT}/runtime/suspended/${slug}.fingerprint"
    before="$(container_fingerprint)"
    # resolve the transport BEFORE issuing the principal: its failure then leaves nothing to revoke
    mail_sender_args || die "resume of ${slug}: MAIL_TRANSPORT could not be resolved" "$GREMION_EXIT_USAGE"
    mail_realm_smtp --realm "$slug" --tenant "$(token_of "$slug")" \
        || die "a fresh principal for ${slug} could not be issued" "$GREMION_EXIT_ASSERT"
    if ! tc resume "$slug" --operator "$OPERATOR_ID" ${MAIL_SENDER_ARGS[@]+"${MAIL_SENDER_ARGS[@]}"}; then
        # The customer is still suspended: do not leave it holding a live principal.
        mail_realm_smtp --realm "$slug" --tenant "$(token_of "$slug")" --revoke \
            || bad "the fresh principal of ${slug} could not be revoked again after the failed resume; trigger Mandant sperren to converge"
        die "resume of ${slug} failed in the container" "$GREMION_EXIT_ASSERT"
    fi
    after="$(container_fingerprint)"
    if [[ "$before" != "$after" ]]; then
        bad "TRD-440: the container set moved during resume (before: ${before}; after: ${after})"
        exit "$GREMION_EXIT_ASSERT"
    fi
    ok "customer ${slug} resumed (TRD-440: container set unchanged, data untouched)"
}

# ── modules, DPIA decision and reconcile (TRD-044; reconcile was gremion-tenant's cmd_*) ──
# The executor's enable_module / disable_module / record_dpia / reconcile handlers
# call these. The container verbs hold the rules (the level-1 gate, the DPIA
# decision, export-before-drop); the host adds the TRD-440 fingerprint around the
# two that change a customer's module set (the container set must not move: the
# stack is pooled, a module is data and a broker user, never a container).

# _module_args <verb> <slug> <module> [--operator <uuid>] [--actor-kind operator|person] [--dpia-json <file>]
#   -- sets OPERATOR_ID, MODULE_ID, DPIA_JSON, ACTOR_KIND. --actor-kind says who
#   --operator names: an operator (the default, every panel and break-glass
#   path) or a person (a council admin's request, verified by request-verify).
#   ACTOR_KIND_GIVEN is "yes" only when the flag was passed, so a request that
#   never carried one keeps its argv byte-identical to before.
_module_args() {
    local verb="$1"; shift
    local slug="${1:-}"; shift || true
    MODULE_ID="${1:-}"; shift || true
    DPIA_JSON=""
    ACTOR_KIND="operator"
    ACTOR_KIND_GIVEN="no"
    need_slug "$slug"
    [[ "$MODULE_ID" =~ ^[a-z][a-z0-9-]{0,62}$ ]] || die "${verb}: invalid module id '${MODULE_ID}'" "$GREMION_EXIT_USAGE"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --operator) need_value "$@"; OPERATOR_ID="$2"; shift 2 ;;
            --actor-kind)
                need_value "$@"
                [[ "$2" =~ ^(operator|person)$ ]] || die "${verb}: --actor-kind must be operator or person, not '${2}'" "$GREMION_EXIT_USAGE"
                ACTOR_KIND="$2"; ACTOR_KIND_GIVEN="yes"; shift 2 ;;
            --dpia-json) need_value "$@"; DPIA_JSON="$2"; shift 2 ;;
            *) die "${verb}: unknown argument: $1" "$GREMION_EXIT_USAGE" ;;
        esac
    done
    need_operator
}

# _assert_fingerprint <verb> <slug> <before> — the container set is what it was.
_assert_fingerprint() {
    local after; after="$(container_fingerprint)"
    if [[ "$3" != "$after" ]]; then
        bad "TRD-440: the container set moved during ${1} of ${2} (before: ${3}; after: ${after})"
        exit "$GREMION_EXIT_ASSERT"
    fi
}

# customer_registered_host <slug> -- the customer's PRIMARY host as the control registry holds it
# (tenant_domain, is_primary; the registry lowercases it), read from the state project's postgres as its
# own user. Prints the host and returns 0 (empty: the customer row has no primary host); returns 4 when
# there is no customer row; every other failure dies, so a caller never mistakes an unreadable registry
# for a customer on the primary host. The slug is a psql variable, never interpolated.
customer_registered_host() {
    local slug="$1" state="${ROOT}/etc/env/state.env" stack pguser cdb ids n out
    need_slug "$slug"
    stack="$(env_key "$state" STACK)"
    pguser="$(env_key "$state" POSTGRES_USER)"
    cdb="$(env_key "$state" CONTROL_DB_NAME)"; cdb="${cdb:-control}"
    [[ -n "$stack" ]] || die "STACK is empty in ${state}" "$GREMION_EXIT_USAGE"
    [[ "$pguser" =~ ^[A-Za-z0-9_]+$ ]] || die "POSTGRES_USER in ${state} is not a plain role name" "$GREMION_EXIT_USAGE"
    [[ "$cdb" =~ ^[A-Za-z0-9_]+$ ]] || die "CONTROL_DB_NAME in ${state} is not a plain database name" "$GREMION_EXIT_USAGE"
    ids="$(docker ps -q --filter "label=com.docker.compose.project=${stack}-state" \
                        --filter "label=com.docker.compose.service=postgres")" \
        || die "docker ps failed while looking for the state postgres" "$GREMION_EXIT_ASSERT"
    n="$(grep -c . <<< "$ids" || true)"
    [[ "$n" == 1 ]] || die "expected exactly one running postgres in ${stack}-state, found ${n}" "$GREMION_EXIT_ASSERT"
    out="$(printf '%s\n' "SELECT 'host=' || coalesce((SELECT d.host FROM tenant_domain d WHERE d.tenant_id = t.id AND d.is_primary), '') FROM tenant t WHERE t.slug = :'slug';" \
        | docker exec -i "${ids//[[:space:]]/}" psql -X -U "$pguser" -d "$cdb" -tAq -v ON_ERROR_STOP=1 -v slug="$slug" -f -)" \
        || die "the registered host of ${slug} could not be read from the control database ${cdb}" "$GREMION_EXIT_ASSERT"
    out="${out//[[:space:]]/}"
    [[ -n "$out" ]] || return 4
    [[ "$out" =~ ^host=([a-z0-9.-]*)$ ]] \
        || die "the control database answered something else than a host for ${slug}" "$GREMION_EXIT_ASSERT"
    printf '%s' "${BASH_REMATCH[1]}"
}

# secondary_host_module_guard <verb> <slug> <module> -- a customer on a SECONDARY host (state.env
# SECONDARY_TENANT_HOSTS) is core-only: a module outside secondary_host_module_allowed lives on the shared
# Synapse or Nextcloud, which stay bound to PILOT_TENANT_HOST, and is refused for it BEFORE the container
# verb runs (the break-glass path, the executor and a council admin's request all pass through here).
# Inert, and reading nothing from the registry, while no secondary host is configured, for a core module or for
# a module the install opted in (state.env SECONDARY_TENANT_MODULES, read by secondary_optin_load: never the
# caller's environment): a primary customer's enable is exactly what it was. A refused opt-in opts nothing in
# and never stops a primary customer; a secondary customer's refusal then names it.
secondary_host_module_guard() {
    local verb="$1" slug="$2" module="$3" state="${ROOT}/etc/env/state.env" secondary pilot reg rc=0 optin_note=""
    [[ -f "$state" ]] || return 0
    secondary="$(control_panel_key_of "$state" SECONDARY_TENANT_HOSTS)" || exit $?
    [[ -n "$secondary" ]] || return 0
    secondary_optin_load "$state" || optin_note="; SECONDARY_TENANT_MODULES in state.env is refused (${SECONDARY_OPTIN_WHY}), so no module is opted in"
    secondary_host_module_allowed "$module" && return 0
    pilot="$(control_panel_key_of "$state" PILOT_TENANT_HOST)" || exit $?
    reg="$(customer_registered_host "$slug")" || rc=$?
    if (( rc != 0 && rc != 4 )); then exit "$rc"; fi
    if (( rc == 4 )); then
        die "${verb}: the module ${module} is refused for ${slug}: the registry has no customer row for it, so its host cannot be checked against the secondary hosts (SECONDARY_TENANT_HOSTS)" "$GREMION_EXIT_ASSERT"
    fi
    if [[ -n "$pilot" && "$reg" == "${pilot,,}" ]]; then return 0; fi
    die "${verb}: the module ${module} cannot be enabled for ${slug}: its host is ${reg:-not registered} and not the install's customer host ${pilot:-(unset)} (PILOT_TENANT_HOST), so it is a core-only customer on a secondary host; ${module} is not a core module and the install has not opted it in; the opt-in set is ${SECONDARY_TENANT_MODULES_SET// /, } and an id of it is allowed only when SECONDARY_TENANT_MODULES in state.env lists it (core modules: ${SECONDARY_HOST_MODULES// /, }${SECONDARY_TENANT_MODULES:+; opted in by the install: ${SECONDARY_TENANT_MODULES}})${optin_note}" "$GREMION_EXIT_ASSERT"
}

customer_enable_module() {   # <slug> <module> --operator <uuid> [--actor-kind operator|person] [--dpia-json <file>]
    local slug="${1:-}" before
    _module_args enable_module "$@"
    secondary_host_module_guard enable_module "$slug" "$MODULE_ID"
    active_colour
    before="$(container_fingerprint)"
    local -a argv=(enable-module "$slug" "$MODULE_ID" --operator "$OPERATOR_ID")
    if [[ "$ACTOR_KIND_GIVEN" == yes ]]; then argv+=(--actor-kind "$ACTOR_KIND"); fi
    # The container cannot read a host path: mount the decision read-only and hand it the
    # container-side path, as customer_create does (a host path is ENOENT in the one-shot).
    if [[ -n "$DPIA_JSON" ]]; then
        [[ -f "$DPIA_JSON" ]] || die "enable_module: --dpia-json names no file" "$GREMION_EXIT_USAGE"
        argv+=(--dpia-json /run/gremion/dpia.json)
        TC_MOUNT=(-v "$(realpath "$DPIA_JSON"):/run/gremion/dpia.json:ro")
    fi
    tc "${argv[@]}" || { TC_MOUNT=(); die "enable of ${MODULE_ID} for ${slug} failed in the container" "$GREMION_EXIT_ASSERT"; }
    TC_MOUNT=()
    _assert_fingerprint enable_module "$slug" "$before"
    ok "module ${MODULE_ID} enabled for ${slug} (TRD-440: container set unchanged)"
}

customer_disable_module() {   # <slug> <module> --operator <uuid> [--actor-kind operator|person]
    local slug="${1:-}" before
    _module_args disable_module "$@"
    active_colour
    before="$(container_fingerprint)"
    local -a argv=(disable-module "$slug" "$MODULE_ID" --operator "$OPERATOR_ID")
    if [[ "$ACTOR_KIND_GIVEN" == yes ]]; then argv+=(--actor-kind "$ACTOR_KIND"); fi
    tc "${argv[@]}" || die "disable of ${MODULE_ID} for ${slug} failed in the container" "$GREMION_EXIT_ASSERT"
    _assert_fingerprint disable_module "$slug" "$before"
    ok "module ${MODULE_ID} disabled for ${slug} (exported, database blocked until the Karenz ends; TRD-440: container set unchanged)"
}

customer_record_dpia() {   # <slug> <module> --operator <uuid> --requires-dpia yes|no --reason-codes a,b --document-ref <text>
    local slug="${1:-}" requires="" codes="" ref=""
    local -a rest=()
    shift || true
    local module="${1:-}"; shift || true
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --requires-dpia) need_value "$@"; requires="$2"; shift 2 ;;
            --reason-codes) need_value "$@"; codes="$2"; shift 2 ;;
            --document-ref) need_value "$@"; ref="$2"; shift 2 ;;
            *) rest+=("$1"); shift ;;
        esac
    done
    _module_args record_dpia "$slug" "$module" ${rest[@]+"${rest[@]}"}
    # _module_args is shared with the enable/disable verbs; dpia-record carries no
    # actor kind, so accepting the flag here would drop it and record the decision
    # as an operator's. Refuse it, as before the flag existed.
    [[ "$ACTOR_KIND_GIVEN" == no ]] || die "record_dpia: unknown argument: --actor-kind" "$GREMION_EXIT_USAGE"
    [[ "$requires" == yes || "$requires" == no ]] || die "record_dpia: --requires-dpia is yes or no" "$GREMION_EXIT_USAGE"
    [[ -n "$codes" && -n "$ref" ]] || die "record_dpia: --reason-codes and --document-ref are required" "$GREMION_EXIT_USAGE"
    active_colour
    tc dpia-record "$slug" "$MODULE_ID" --operator "$OPERATOR_ID" --requires-dpia "$requires" --reason-codes "$codes" --document-ref "$ref" \
        || die "the DPIA decision for ${MODULE_ID} of ${slug} could not be recorded" "$GREMION_EXIT_ASSERT"
    ok "DPIA decision for ${MODULE_ID} of ${slug} recorded (an identical latest one is reused)"
}

# customer_reconcile <slug> [--apply] — the realm contract. Without --apply: the
# verify-only report (exit 1 on drift). With --apply: the container repair, then
# the host rotation of the mail principal when the report says smtp-server is
# `repair: host`, then a verify-only that must be green.
customer_reconcile() {
    local slug="${1:-}"; shift || true
    need_slug "$slug"
    local apply=no report
    while [[ $# -gt 0 ]]; do case "$1" in --apply) apply=yes; shift ;; *) die "reconcile: unknown argument: $1" "$GREMION_EXIT_USAGE" ;; esac; done
    active_colour
    mail_sender_args || die "reconcile of ${slug}: MAIL_TRANSPORT could not be resolved" "$GREMION_EXIT_USAGE"
    if [[ "$apply" == no ]]; then
        tc reconcile --verify-only "$slug" ${MAIL_SENDER_ARGS[@]+"${MAIL_SENDER_ARGS[@]}"}
        return
    fi
    # The apply exits 0 (green) or 1 (a check still fails: the drift --apply is
    # for) and prints its report as ONE JSON line on stdout. A crash, a missing
    # or unparseable report, or any other exit fails loudly here (review C, r2)
    # instead of silently skipping the host rotation.
    local out rc=0
    out="$(tc reconcile "$slug" ${MAIL_SENDER_ARGS[@]+"${MAIL_SENDER_ARGS[@]}"})" || rc=$?
    (( rc == 0 || rc == 1 )) || die "reconcile --apply of ${slug} failed in the container (exit ${rc})" "$GREMION_EXIT_ASSERT"
    report="$(grep '^{' <<< "$out" | tail -n 1 || true)"
    if [[ -z "$report" ]] || ! jq -e 'type == "object" and (.repairHost | type) == "array"' <<< "$report" >/dev/null 2>&1; then
        die "reconcile --apply of ${slug} printed no parseable report (exit ${rc}); nothing was rotated" "$GREMION_EXIT_ASSERT"
    fi
    if jq -e '.repairHost | index("smtp-server")' <<< "$report" >/dev/null; then
        info "smtp-server is repair: host -- rotating the principal of ${slug}"
        mail_realm_smtp --realm "$slug" --tenant "$(token_of "$slug")" --rotate \
            || die "the principal of ${slug} could not be rotated" "$GREMION_EXIT_ASSERT"
    fi
    tc reconcile --verify-only "$slug" ${MAIL_SENDER_ARGS[@]+"${MAIL_SENDER_ARGS[@]}"}
}
