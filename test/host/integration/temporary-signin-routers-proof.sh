#!/usr/bin/env bash
#
# TEMPORARY. A proof of the sign-in routers for the branch proof/edge-proxy,
# run by .github/workflows/proof-edge-proxy.yml. Never merged into main.
#
# INTEGRATION (Docker on this box).
# Run: bash test/host/integration/temporary-signin-routers-proof.sh
#
# The proxy and its socket proxy are the services of the production composition
# (docker-compose.yml + docker-compose.prod.yml), with the committed
# docker/traefik/traefik.yml run by the rendered command. Behind them a small
# stand-in takes the place of the identity provider, the office editor, the
# fallback page and the app: it answers 200 and logs what it received. The
# stand-ins are those compose services with another image, so they carry the
# labels compose renders for them. The dynamic files are the ones the host
# writes: the customer's router file from the create flow's renderer
# (packages/edge-routers) and the switch file from its template.
#
# No certificate authority is reachable, so the proxy serves its own default
# certificate and every request here is sent with `curl -k`.
#
#   routers   the expected routers exist; every router is "enabled" and no
#             router or middleware carries an error
#   post      form posts are refused (429) only after about the burst of 120,
#             on the platform host and on a customer host
#   get       200 GETs in a row on the same path are all answered, while posts
#             are being refused
#   ops       the operator realm path keeps the auth tier (burst 10)
#   marker    the marker of a refused request never reaches the stand-in
#   probes    other spellings of the realm paths: recorded, not judged
#
# Everything is scoped to this commit: project and STACK signin-<sha8>,
# containers, networks and volumes named after it and removed by name. No
# `compose down`, no prune. Logs are left in test-results/signin-routers-<sha8>/logs.
#
# Exit codes: 0 ok · 1 an assertion failed · 2 missing precondition.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
cd "$REPO_ROOT"
# shellcheck source=../../../infra/host/lib/common.sh
. "$REPO_ROOT/infra/host/lib/common.sh"

# The node image customer-provision-proof.sh pins.
NODE_IMAGE="node:26.13.0-alpine@sha256:c6ad9e9c1d80f6eb607c26b4b0a132ff7a2344fad1c78ea3baa2a7d4c8de6d94"
APEX="example.org"
SLUG="acme"
CUSTOMER_HOST="${SLUG}.${APEX}"
# A realm on the platform host that is not the operator realm.
REALM="sample"
TOKEN_PATH="protocol/openid-connect/token"
READY_SECONDS="${READY_SECONDS:-150}"

fail_count=0
declare -A RESULT=([routers]=ok [post]=ok [get]=ok [ops]=ok [marker]=ok)
pass() { ok "$*"; }
# fail <result key> <message>
fail() { bad "$2"; RESULT[$1]=fail; fail_count=$((fail_count + 1)); }
precondition() { echo "PRECONDITION: $*" >&2; exit 2; }

# ── judges: pure functions over files of "<status> <marker>" lines ──────────
# BEGIN judges
# judge_burst <file> <requests sent> <burst> <average per minute> <seconds taken>
# Prints what it saw; 0 only when nothing was refused before the burst was used
# up, something was refused soon after it, and every answer was 200 or 429.
judge_burst() {
    local file="$1" sent="$2" burst="$3" average="$4" seconds="$5"
    local total ok_n refused other first refill latest
    total="$(awk 'END { print NR }' "$file")"
    ok_n="$(awk '$1 == 200 { n++ } END { print n + 0 }' "$file")"
    refused="$(awk '$1 == 429 { n++ } END { print n + 0 }' "$file")"
    other="$(awk '$1 != 200 && $1 != 429 { print $1 }' "$file" | sort | uniq -c | tr '\n' ' ')"
    first="$(awk '$1 == 429 { print NR; exit }' "$file")"
    refill=$(( (seconds * average + 59) / 60 ))
    latest=$(( burst + 1 + refill + 2 ))
    echo "        sent ${sent}, answered ${total}: 200=${ok_n} 429=${refused} other=[${other% }]"
    echo "        first 429 at request ${first:-<never>} (allowed $(( burst + 1 ))..${latest}; burst ${burst}, ${average}/min, ${seconds}s, refill <= ${refill})"
    [[ "$total" == "$sent" && -z "$other" && -n "$first" ]] || return 1
    (( first >= burst + 1 && first <= latest && ok_n <= burst + refill + 2 ))
}

# judge_all_200 <file> <requests sent>
judge_all_200() {
    local file="$1" sent="$2" total ok_n codes
    total="$(awk 'END { print NR }' "$file")"
    ok_n="$(awk '$1 == 200 { n++ } END { print n + 0 }' "$file")"
    codes="$(awk '{ print $1 }' "$file" | sort | uniq -c | tr '\n' ' ')"
    echo "        sent ${sent}, answered ${total}, by status: [${codes% }]"
    [[ "$total" == "$sent" && "$ok_n" == "$sent" ]]
}

# judge_markers <file> <file of markers the stand-in received, one per line> <accepted at least>
# A refused marker must be absent, an accepted one present exactly once: the
# second half is what keeps the first from passing on an empty log. A batch sent
# into an empty bucket may have nothing accepted; its burst batch covers that.
judge_markers() {
    local file="$1" received="$2" least="$3" code marker n refused=0 leaked=0 accepted=0 lost=0
    while read -r code marker; do
        n="$(grep -cxF -- "$marker" "$received" || true)"
        if [[ "$code" == 429 ]]; then
            refused=$((refused + 1))
            [[ "$n" == 0 ]] || { leaked=$((leaked + 1)); echo "        refused but received: ${marker}"; }
        elif [[ "$code" == 200 ]]; then
            accepted=$((accepted + 1))
            [[ "$n" == 1 ]] || { lost=$((lost + 1)); echo "        answered 200 but received ${n} times: ${marker}"; }
        fi
    done < "$file"
    echo "        refused ${refused}, of them received by the stand-in ${leaked}; accepted ${accepted}, of them not received once ${lost}"
    (( accepted >= least && refused + accepted > 0 && leaked == 0 && lost == 0 ))
}
# END judges

for c in docker curl jq git sed awk envsubst; do
    command -v "$c" >/dev/null 2>&1 || precondition "missing command: $c"
done
docker compose version >/dev/null 2>&1 || precondition "docker compose plugin missing"
TSX="$REPO_ROOT/gremion-ui/node_modules/.bin/tsx"
[[ -x "$TSX" ]] || precondition "missing ${TSX}: run pnpm install first"

SHA8="$(git rev-parse --short=8 HEAD)"
STACK="signin-${SHA8}"
WORK_REL="test-results/signin-routers-${SHA8}"
WORK="${REPO_ROOT}/${WORK_REL}"
ROOT="${WORK}/root"
LOGS="${WORK}/logs"
OVERRIDE_REL="${WORK_REL}/docker-compose.signin.yml"
ENV_FILE="${WORK}/state.env"
C_TRAEFIK="${STACK}-traefik"
C_PROXY="${STACK}-socket-proxy"
C_IDP="${STACK}-idp"
C_APP="${STACK}-app"
C_FALLBACK="${STACK}-fallback"
CONTAINERS=("$C_TRAEFIK" "$C_PROXY" "$C_IDP" "$C_APP" "$C_FALLBACK")
NET_EDGE="${STACK}_edge"
NETWORKS=("$NET_EDGE" "${STACK}_state" "${STACK}_socket")
VOLUMES=("${STACK}_traefik_acme" "${STACK}_traefik_logs")

# ── teardown, by explicit name only ─────────────────────────────────────────
remove_all() {
    docker rm -f "${CONTAINERS[@]}" >/dev/null 2>&1 || true
    docker volume rm "${VOLUMES[@]}" >/dev/null 2>&1 || true
    docker network rm "${NETWORKS[@]}" >/dev/null 2>&1 || true
}
collect_logs() {
    local c
    mkdir -p "$LOGS"
    for c in "${CONTAINERS[@]}"; do
        docker logs "$c" > "${LOGS}/${c}.docker.log" 2>&1 || true
    done
    docker cp "${C_TRAEFIK}:/logs/." "${LOGS}/proxy-files" >/dev/null 2>&1 || true
}
cleanup() {
    local rc=$?
    if [[ "$rc" -ne 0 ]]; then
        collect_logs
        echo "--- last lines of the proxy's own log (all logs: ${WORK_REL}/logs) ---" >&2
        tail -n 30 "${LOGS}/proxy-files/traefik.log" >&2 2>/dev/null || true
    fi
    remove_all
    exit "$rc"
}
trap cleanup EXIT
remove_all
mkdir -p "$ROOT/etc/edge" "$LOGS"

# ── ports: allocated, not asserted (as edge-static.sh does) ─────────────────
port_free() {
    if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then exec 3<&- 3>&-; return 1; fi
    docker ps --format '{{.Ports}}' 2>/dev/null | grep -q ":$1->" && return 1
    return 0
}
TAKEN=" "
alloc_port() {
    local candidate
    for _ in $(seq 1 200); do
        candidate=$(( 20000 + RANDOM % 10000 ))
        if [[ "$TAKEN" != *" ${candidate} "* ]] && port_free "$candidate"; then
            TAKEN+="${candidate} "
            PORT="$candidate"
            return 0
        fi
    done
    precondition "could not find a free port in 20000-29999"
}
alloc_port; HTTP_PORT="$PORT"
alloc_port; HTTPS_PORT="$PORT"
alloc_port; API_PORT="$PORT"
alloc_port; IT_PORT="$PORT"
if [[ -e /proc/net/if_inet6 ]]; then BIND6="::1"; else BIND6="127.0.0.2"; fi

# ── the external networks and volume the composition expects ────────────────
# No subnet is named here: docker picks one and the proxy is told which.
docker volume create "${STACK}_traefik_acme" >/dev/null
docker network create "$NET_EDGE" >/dev/null
docker network create "${STACK}_state" >/dev/null
SUBNET="$(docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' "$NET_EDGE" | awk '{ print $1 }')"
[[ "$SUBNET" == */* ]] || precondition "could not read the subnet of ${NET_EDGE}: '${SUBNET}'"
echo "  (${STACK}: web=${HTTP_PORT} websecure=${HTTPS_PORT} api=${API_PORT} internaltest=${IT_PORT} subnet=${SUBNET})"

# ── the stand-in ────────────────────────────────────────────────────────────
cat > "$WORK/standin.mjs" <<'EOF'
// Answers 200 to everything and writes one line per request it received.
import { createServer } from 'node:http'
for (const port of process.env.STANDIN_PORTS.split(',').map(Number)) {
  createServer((req, res) => {
    process.stdout.write(`STANDIN ${port} ${req.method} ${req.url} xfh=${req.headers['x-forwarded-host'] ?? '-'}\n`)
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('standin\n')
    })
  }).listen(port)
}
EOF

# ── the dynamic files, as the host writes them ──────────────────────────────
cat > "$WORK/render-router.mts" <<'EOF'
// What `tenant-create render-router <slug>` prints: the same renderer, host
// normaliser and reserved-host check.
import { pathToFileURL } from 'node:url'
const load = (p: string) => import(pathToFileURL(`${process.env.REPO_ROOT}/${p}`).href)
const { renderCustomerRouter } = await load('packages/provisioning/src/router.ts')
const { normaliseHost } = await load('packages/tenancy-core/src/host.ts')
const { reservedHostCheck } = await load('packages/tenancy-core/src/reserved-hosts.ts')
const [slug, host, apex] = process.argv.slice(2) as [string, string, string]
process.stdout.write(
  renderCustomerRouter({
    slug,
    hosts: [host],
    primaryHost: host,
    certResolver: 'le-http',
    normaliseHost: (h: string) => normaliseHost(h),
    isReservedHost: reservedHostCheck({ PLATFORM_DOMAIN: apex }),
  }),
)
EOF
REPO_ROOT="$REPO_ROOT" "$TSX" "$WORK/render-router.mts" "$SLUG" "$CUSTOMER_HOST" "$APEX" > "$ROOT/etc/edge/tenant-${SLUG}.yml" \
    || precondition "the customer router file could not be rendered"
grep -qF "    tenant-${SLUG}.signin:" "$ROOT/etc/edge/tenant-${SLUG}.yml" \
    || precondition "the rendered customer file has no tenant-${SLUG}.signin router"
# The same substitution gremion-switch performs on the template.
# shellcheck disable=SC2016
ACTIVE_COLOUR=blue INACTIVE_COLOUR=green PUBLIC_BASE_PATH="" \
    envsubst '${ACTIVE_COLOUR} ${INACTIVE_COLOUR} ${PUBLIC_BASE_PATH}' \
    < infra/host/templates/edge/active.yml.tmpl > "$ROOT/etc/edge/active.yml"
cp "$ROOT/etc/edge/tenant-${SLUG}.yml" "$ROOT/etc/edge/active.yml" "$LOGS/"

# ── the override and the env file ───────────────────────────────────────────
mkdir -p legal
[[ -f legal/legal.env ]] || : >> legal/legal.env
cat > "$REPO_ROOT/$OVERRIDE_REL" <<EOF
# GENERATED by test/host/integration/temporary-signin-routers-proof.sh for ${STACK}.
services:
  traefik:
    container_name: ${C_TRAEFIK}
  docker-socket-proxy:
    container_name: ${C_PROXY}
  keycloak:
    image: ${NODE_IMAGE}
    container_name: ${C_IDP}
    entrypoint: ["node", "/standin.mjs"]
    environment:
      STANDIN_PORTS: "8080"
    healthcheck:
      disable: true
    volumes:
      - ${WORK}/standin.mjs:/standin.mjs:ro
  collabora:
    build: !reset null
    image: ${NODE_IMAGE}
    container_name: ${C_APP}
    entrypoint: ["node", "/standin.mjs"]
    environment:
      - STANDIN_PORTS=3000,9980
    healthcheck:
      disable: true
    volumes:
      - ${WORK}/standin.mjs:/standin.mjs:ro
    networks:
      edge:
        aliases: ["gremion-ui-blue"]
  fallback:
    build: !reset null
    image: ${NODE_IMAGE}
    container_name: ${C_FALLBACK}
    entrypoint: ["node", "/standin.mjs"]
    environment:
      STANDIN_PORTS: "80"
    healthcheck:
      disable: true
    volumes:
      - ${WORK}/standin.mjs:/standin.mjs:ro
volumes:
  traefik-logs:
    name: ${STACK}_traefik_logs
EOF

cat > "$ENV_FILE" <<EOF
COMPOSE_PROJECT_NAME=${STACK}
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml:${OVERRIDE_REL}
COMPOSE_PATH_SEPARATOR=:
COMPOSE_PROFILES=production,collabora
STACK=${STACK}
GREMION_ROOT=${ROOT}
DOMAIN=${APEX}
PLATFORM_DOMAIN=${APEX}
EDGE_BIND_IP=127.0.0.1
EDGE_BIND_IP6=${BIND6}
EDGE_HTTP_PORT=${HTTP_PORT}
EDGE_HTTPS_PORT=${HTTPS_PORT}
TRAEFIK_API_PORT=${API_PORT}
INTERNALTEST_PORT=${IT_PORT}
EDGE_V4_SUBNET=${SUBNET}
EDGE_V6_SUBNET=2001:db8:90::/64
ACME_EMAIL=signin-proof@example.org
ACME_CA_SERVER=https://127.0.0.1:1/directory
TRAEFIK_CERT_RESOLVER=le-http
TENANT_PROXY_SHARED_SECRET=signin-proof-not-a-secret
EOF

# A scrubbed environment, as in edge-static.sh: a shell variable outranks --env-file.
compose() {
    env -i PATH="$PATH" HOME="${HOME:-/root}" ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} \
        ${PROGRAMFILES:+PROGRAMFILES="$PROGRAMFILES"} ${USERPROFILE:+USERPROFILE="$USERPROFILE"} \
        docker compose --env-file "$ENV_FILE" "$@"
}

SERVICES=(traefik docker-socket-proxy keycloak collabora fallback)
compose config --format json "${SERVICES[@]}" > "$WORK/render.json" 2>"$WORK/render.err" \
    || { cat "$WORK/render.err" >&2; precondition "the composition does not render"; }
echo "RENDER — what compose renders for the sign-in router and the sign-in tier"
jq -r '(.services.keycloak.labels + .services.traefik.labels) | to_entries[]
       | select(.key | test("routers\\.keycloak-signin\\.|middlewares\\.edge-ratelimit-signin\\."))
       | "        \(.key)=\(.value)"' "$WORK/render.json"
jq -r '"        proxy image: \(.services.traefik.image)"' "$WORK/render.json"
echo ""

docker image inspect "$NODE_IMAGE" >/dev/null 2>&1 || docker pull -q "$NODE_IMAGE" >/dev/null \
    || precondition "could not pull the stand-in's image"
compose up -d --no-deps --no-build "${SERVICES[@]}" >/dev/null 2>"$WORK/up.err" \
    || { cat "$WORK/up.err" >&2; precondition "compose could not start the edge"; }

# ── ROUTERS ─────────────────────────────────────────────────────────────────
API="http://127.0.0.1:${API_PORT}/api"
EXPECTED=(keycloak@docker keycloak-ops@docker keycloak-signin@docker keycloak-admin@docker fallback@docker
    "tenant-${SLUG}@file" "tenant-${SLUG}.kc@file" "tenant-${SLUG}.signin@file" "tenant-${SLUG}.office@file")
expected_json="$(printf '%s\n' "${EXPECTED[@]}" | jq -R . | jq -s .)"
echo "ROUTERS — waiting for the proxy to report ${#EXPECTED[@]} expected routers enabled"
deadline=$(( $(date +%s) + READY_SECONDS ))
while :; do
    if curl -fsS --max-time 3 "${API}/http/routers" -o "$LOGS/routers.json" 2>/dev/null \
        && jq -e --argjson want "$expected_json" \
            '[.[] | select(.status == "enabled") | .name] as $on | ($want - $on) == []' "$LOGS/routers.json" >/dev/null; then
        break
    fi
    [[ "$(date +%s)" -lt "$deadline" ]] || { echo "        not all of them within ${READY_SECONDS}s"; break; }
    sleep 2
done
# The rate limiters are rebuilt whenever the configuration changes, so the
# providers get a moment to finish before anything is counted.
sleep 10
curl -fsS --max-time 5 "${API}/http/routers" -o "$LOGS/routers.json" || precondition "the proxy's API does not answer"
curl -fsS --max-time 5 "${API}/http/middlewares" -o "$LOGS/middlewares.json" || precondition "the proxy's API does not answer"
curl -fsS --max-time 5 "${API}/http/services" -o "$LOGS/services.json" || precondition "the proxy's API does not answer"

jq -r '.[] | "        router     \(.name)  \(.status)  error=\((.error // []) | join("; "))  [\((.middlewares // []) | join(", "))]"' "$LOGS/routers.json"
jq -r '.[] | "        middleware \(.name)  \(.status // "-")  error=\((.error // []) | join("; "))"' "$LOGS/middlewares.json"
for r in "${EXPECTED[@]}"; do
    state="$(jq -r --arg n "$r" '[.[] | select(.name == $n) | .status][0] // "<missing>"' "$LOGS/routers.json")"
    if [[ "$state" == enabled ]]; then pass "${r} is enabled"; else fail routers "${r} is ${state}"; fi
done
broken="$(jq -r '[.[] | select(.status != "enabled" or ((.error // []) | length) > 0) | .name] | join(" ")' "$LOGS/routers.json")"
if [[ -z "$broken" ]]; then pass "no router is disabled or carries an error ($(jq length "$LOGS/routers.json") routers)"
else fail routers "routers with an error: ${broken}"; fi
broken="$(jq -r '[.[] | select((.status // "enabled") != "enabled" or ((.error // []) | length) > 0) | .name] | join(" ")' "$LOGS/middlewares.json")"
if [[ -z "$broken" && "$(jq length "$LOGS/middlewares.json")" -gt 0 ]]; then
    pass "no middleware carries an error ($(jq length "$LOGS/middlewares.json") middlewares)"
else
    fail routers "middlewares with an error: ${broken:-<the list is empty>}"
fi

# chain_of <router> -> its middlewares, comma-separated
chain_of() { jq -r --arg n "$1" '[.[] | select(.name == $n) | (.middlewares // []) | join(",")][0] // "<missing>"' "$LOGS/routers.json"; }
for r in keycloak-signin@docker "tenant-${SLUG}.signin@file"; do
    jq -r --arg n "$r" '.[] | select(.name == $n) | "        \(.name): priority \(.priority), rule \(.rule)"' "$LOGS/routers.json"
done
want="edge-hostpin-apex@docker,edge-hsts-platform@docker,edge-ratelimit-signin@docker"
got="$(chain_of keycloak-signin@docker)"
if [[ "$got" == "$want" ]]; then pass "keycloak-signin chains the sign-in tier"; else fail routers "keycloak-signin chains ${got}"; fi
got="$(chain_of "tenant-${SLUG}.signin@file")"
if [[ "$got" == *edge-ratelimit-signin@docker* && "$got" != *edge-ratelimit-app@docker* ]]; then
    pass "tenant-${SLUG}.signin chains the sign-in tier in the place of the app tier"
else
    fail routers "tenant-${SLUG}.signin chains ${got}"
fi
tier_of() { jq -r --arg n "$1" '[.[] | select(.name == $n) | .rateLimit | "\(.average)/\(.period) burst \(.burst)"][0] // "<missing>"' "$LOGS/middlewares.json"; }
echo "        edge-ratelimit-signin: $(tier_of edge-ratelimit-signin@docker); edge-ratelimit-auth: $(tier_of edge-ratelimit-auth@docker)"
echo ""

# ── requests ────────────────────────────────────────────────────────────────
: > "$WORK/probes.txt"
# one_request <method> <host> <path> <marker> -> the status, 000 when none came
one_request() {
    local method="$1" host="$2" path="$3" marker="$4" data=()
    [[ "$method" != POST ]] || data=(--data probe=1)
    curl -k -s --path-as-is --max-time 10 --resolve "${host}:${HTTPS_PORT}:127.0.0.1" "${data[@]}" \
        -o /dev/null -w '%{http_code}' "https://${host}:${HTTPS_PORT}${path}?m=${marker}" || true
}
# many <method> <host> <path> <marker prefix> <count> -> "$WORK/<prefix>.txt",
# one "<status> <marker>" line per request, sent one after another by ONE curl.
many() {
    local method="$1" host="$2" path="$3" prefix="$4" count="$5" data=() start
    [[ "$method" != POST ]] || data=(--data probe=1)
    start="$(date +%s)"
    curl -k -s --path-as-is --max-time 10 --resolve "${host}:${HTTPS_PORT}:127.0.0.1" "${data[@]}" \
        -o /dev/null -w '%{http_code} %{url_effective}\n' "https://${host}:${HTTPS_PORT}${path}?m=${prefix}-[1-${count}]" \
        > "$WORK/${prefix}.raw" || true
    TOOK=$(( $(date +%s) - start + 1 ))
    sed -e 's/ .*?m=/ /' "$WORK/${prefix}.raw" > "$WORK/${prefix}.txt"
    cp "$WORK/${prefix}.txt" "$LOGS/"
}

# The other spellings go FIRST, while every bucket is full, so that their status
# is not the leftover of a burst; the buckets then get time to fill again.
echo "PROBES — other spellings of the realm paths (sent now, reported below)"
n=0
probe() { # <host> <path>
    local method marker code
    for method in POST GET; do
        n=$((n + 1)); marker="probe-${n}"
        code="$(one_request "$method" "$1" "$2" "$marker")"
        printf '%s %s %s %s %s\n' "$marker" "$method" "$1" "$2" "$code" >> "$WORK/probes.txt"
    done
}
probe "$APEX" "/auth/realms/${REALM}"
probe "$APEX" "/auth/realms/platform"
probe "$APEX" "/auth/realms/${REALM};v=1/${TOKEN_PATH}"
probe "$CUSTOMER_HOST" "/auth/realms/${SLUG}"
probe "$CUSTOMER_HOST" "/auth/realms/${SLUG};v=1/${TOKEN_PATH}"
probe "$CUSTOMER_HOST" "/auth/realms/${SLUG}%3Bv=1/${TOKEN_PATH}"
probe "$CUSTOMER_HOST" "/auth/realms;v=1/${SLUG}/${TOKEN_PATH}"
probe "$CUSTOMER_HOST" "/auth;v=1/realms/${SLUG}/${TOKEN_PATH}"
# Slowest refill is the auth tier's, one token in two seconds.
refill_wait=$(( n * 2 + 5 ))
echo "        ${n} requests sent; waiting ${refill_wait}s for the buckets to fill again"
sleep "$refill_wait"
echo ""

# tier_proof <result label> <host> <realm> <marker prefix>
tier_proof() {
    local label="$1" host="$2" realm="$3" prefix="$4" path refused after
    path="/auth/realms/${realm}/${TOKEN_PATH}"
    echo "POST — ${label}: 180 form posts on https://${host}${path}"
    many POST "$host" "$path" "${prefix}-post" 180
    if judge_burst "$WORK/${prefix}-post.txt" 180 120 60 "$TOOK"; then pass "${label}: posts are refused only after about the burst of 120"
    else fail post "${label}: the posts were not refused where the sign-in tier refuses"; fi

    echo "GET — ${label}: 200 GETs on the same path, the post bucket being empty"
    many GET "$host" "$path" "${prefix}-get" 200
    # One token a second came back while the GETs ran; send clearly more than that.
    after=$(( TOOK + 12 ))
    if judge_all_200 "$WORK/${prefix}-get.txt" 200; then pass "${label}: 200 GETs in a row, none refused"
    else fail get "${label}: a GET was refused or not answered"; fi
    many POST "$host" "$path" "${prefix}-after" "$after"
    refused="$(awk '$1 == 429 { n++ } END { print n + 0 }' "$WORK/${prefix}-after.txt")"
    echo "        ${after} posts straight after the GETs: ${refused} answered 429"
    if (( refused > 0 )); then pass "${label}: posts were still being refused when the GETs were answered"
    else fail get "${label}: no post was refused after the GETs, so they show nothing about the sign-in tier"; fi
    echo ""
}
tier_proof "platform host" "$APEX" "$REALM" platform
# Recorded, not judged: the platform host's post bucket is empty now.
many POST "$CUSTOMER_HOST" "/auth/realms/${SLUG}/${TOKEN_PATH}" independent 5
echo "BUCKETS — 5 posts on the customer host right after the platform host's burst: $(awk '{ print $1 }' "$WORK/independent.txt" | paste -sd' ' -)"
# 120 tokens at one a second: the customer host's burst is measured from a full bucket.
echo "        waiting 125s before the customer host is measured"
sleep 125
echo ""
tier_proof "customer host" "$CUSTOMER_HOST" "$SLUG" customer

ops_path="/auth/realms/platform/${TOKEN_PATH}"
echo "OPS — 30 form posts on https://${APEX}${ops_path}"
many POST "$APEX" "$ops_path" ops-post 30
if judge_burst "$WORK/ops-post.txt" 30 10 30 "$TOOK"; then pass "the operator realm path is refused after about the auth tier's burst of 10"
else fail ops "the operator realm path was not refused where the auth tier refuses"; fi
echo ""

# ── what arrived, and which router took it ──────────────────────────────────
# The proxy is stopped first so that its access log is complete.
docker stop -t 20 "$C_TRAEFIK" >/dev/null
collect_logs
ACCESS="$LOGS/proxy-files/access.log"
[[ -s "$ACCESS" ]] || precondition "the proxy wrote no access log"
cat "$LOGS/${C_IDP}.docker.log" "$LOGS/${C_APP}.docker.log" "$LOGS/${C_FALLBACK}.docker.log" \
    | grep '^STANDIN ' > "$WORK/received.txt" || true
# Markers the identity stand-in received, and markers any stand-in received.
grep '^STANDIN ' "$LOGS/${C_IDP}.docker.log" | awk '{ print $4 }' | sed -n 's/.*[?&]m=//p' > "$WORK/idp-markers.txt" || true

echo "ROUTER — which router the access log names for each batch"
# routed <marker prefix> <expected router> <requests sent>
routed() {
    local seen
    seen="$(jq -r --arg re "[?]m=$1-[0-9]+( |\$)" \
            'select(((.RequestPath // "") | test($re)) or ((.RequestLine // "") | test($re))) | .RouterName // "-"' "$ACCESS" \
            | sort | uniq -c | awk '{ print $1 " " $2 }' | paste -sd, -)"
    echo "        $1: ${seen:-<nothing>}"
    if [[ -z "$seen" ]]; then echo "        one line of the access log, as written: $(head -n 1 "$ACCESS")"; fi
    [[ "$seen" == "$3 $2" ]]
}
check_routed() { # <result label> <prefix> <router> <sent>
    if routed "$2" "$3" "$4"; then pass "all $4 of $2 were taken by $3"; else fail "$1" "$2 was not (only) taken by $3"; fi
}
check_routed post platform-post keycloak-signin@docker 180
check_routed get platform-get keycloak@docker 200
check_routed post customer-post "tenant-${SLUG}.signin@file" 180
check_routed get customer-get "tenant-${SLUG}.kc@file" 200
check_routed ops ops-post keycloak-ops@docker 30
echo ""

echo "MARKER — a refused request never reaches the stand-in"
for prefix in platform-post platform-after customer-post customer-after ops-post; do
    echo "      ${prefix}"
    least=1
    [[ "$prefix" != *-after ]] || least=0
    if judge_markers "$WORK/${prefix}.txt" "$WORK/idp-markers.txt" "$least"; then pass "${prefix}: no refused marker arrived, every accepted one did"
    else fail marker "${prefix}: refused and received requests do not fit"; fi
done
echo ""

echo "PROBES — status, router, and what a stand-in received (recorded)"
while read -r marker method host path code; do
    router="$(jq -r --arg m "?m=${marker}" 'select((.RequestPath // "") | endswith($m)) | .RouterName // "-"' "$ACCESS" | head -n 1 || true)"
    arrived="$(awk -v m="?m=${marker}" 'index($4, m) && substr($4, length($4) - length(m) + 1) == m { print $2 " " $3 " " $4 }' "$WORK/received.txt" | head -n 1)"
    echo "        ${method} ${host}${path} -> ${code}, router ${router:-<no access-log entry>}, received ${arrived:-<nothing>}"
    if [[ "$code" == 000 ]]; then fail marker "${method} ${host}${path}: no answer at all"; fi
    if [[ "$code" == 429 && -n "$arrived" ]]; then fail marker "${method} ${host}${path}: refused, yet received"; fi
done < "$WORK/probes.txt"
cp "$WORK/probes.txt" "$LOGS/"
echo ""

echo "SIGNIN-ROUTERS: routers=${RESULT[routers]} post=${RESULT[post]} get=${RESULT[get]} ops=${RESULT[ops]} marker=${RESULT[marker]}"
if [[ $fail_count -ne 0 ]]; then
    echo "temporary-signin-routers-proof: ${fail_count} check(s) FAILED" >&2
    exit 1
fi
echo "temporary-signin-routers-proof: all checks hold"
