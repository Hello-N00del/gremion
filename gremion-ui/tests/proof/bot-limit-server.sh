#!/usr/bin/env bash
# TEMPORARY, never merged: the throwaway chat server of the chat bot proof
# (.github/workflows/proof-bot-limit.yml). It runs on a GitHub runner.
#
#   bot-limit-server.sh prepare   key pair, key stub, network, image
#   bot-limit-server.sh up        the chat server with its database and the limits of a deployment, and the bot
#   bot-limit-server.sh logs      container states and the end of each log on stdout, secrets masked
#
# The chat server is the image built from modules/messaging/synapse, started by its own entrypoint, which renders
# the configuration and waits for the realm key. No limit is raised. Every secret is generated here.
#
#   PROOF_WORK   a directory outside the checkout for keys and env files (required)
#   GITHUB_ENV   receives the PROOF_* settings the spec reads (required for prepare and up)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WORK="${PROOF_WORK:?PROOF_WORK is required}"
NET=proof-chat
IDP=proof-idp
IMAGE=proof-synapse
ISSUER=https://idp.proof.test/auth/realms/proof
DB=proof-db
MATRIX=proof-matrix
SERVER=matrix.proof.test
PORT=8008

die() {
  echo "ERROR: $*" >&2
  exit 1
}

secret() { openssl rand -hex 24; }

# Hides a value in the rest of the job log.
mask() { echo "::add-mask::$1"; }

export_setting() { printf '%s=%s\n' "$1" "$2" >>"${GITHUB_ENV:?GITHUB_ENV is required}"; }

# The database image is the one the compose file pins for every module database.
database_image() {
  sed -n '/^x-module-postgres:/,/^ *image:/s/^ *image: *//p' "$ROOT/docker-compose.yml"
}

# The limits a deployment gets from the compose file (its defaults, NAME=value per line). Every other limit is
# the default of render-homeserver.sh or of the chat server itself.
shipped_limits() {
  sed -n -E 's/^ +(SYNAPSE_RC_[A-Z_]+): +\$\{SYNAPSE_RC_[A-Z_]+:-([0-9.]+)\}.*/\1=\2/p' "$ROOT/docker-compose.yml"
}

prepare() {
  mkdir -p "$WORK/stub"
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$WORK/jwt-key.pem" 2>/dev/null
  chmod 0600 "$WORK/jwt-key.pem"
  local spki
  spki="$(openssl pkey -in "$WORK/jwt-key.pem" -pubout -outform DER | openssl base64 -A)"
  printf '{"realm":"proof","public_key":"%s"}\n' "$spki" >"$WORK/stub/realm.json"
  chmod 0755 "$WORK/stub"
  chmod 0644 "$WORK/stub/realm.json"

  docker network create "$NET" >/dev/null
  docker build --quiet -t "$IMAGE" "$ROOT/modules/messaging/synapse"

  # The identity provider of this proof serves one document, the realm key.
  docker create --name "$IDP" --network "$NET" --entrypoint python3 "$IMAGE" \
    -m http.server 8080 --directory /stub >/dev/null
  docker cp "$WORK/stub/." "$IDP:/stub" >/dev/null
  docker start "$IDP" >/dev/null

  export_setting PROOF_ISSUER "$ISSUER"
  export_setting PROOF_JWT_KEY_FILE "$WORK/jwt-key.pem"
}

wait_database() {
  local end=$((SECONDS + 90))
  # The init server of the image listens on the socket only, so TCP answers after the init scripts.
  until docker exec "$DB" pg_isready -h localhost -U messaging >/dev/null 2>&1; do
    ((SECONDS < end)) || die "$DB is not ready after 90 s"
    sleep 2
  done
}

wait_healthy() {
  local end=$((SECONDS + 300)) state
  while :; do
    state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$MATRIX")"
    [[ "$state" == "running healthy" ]] && return 0
    [[ "$state" == running* ]] || die "$MATRIX is not running: $state"
    ((SECONDS < end)) || die "$MATRIX is not healthy after 300 s: $state"
    sleep 3
  done
}

up() {
  local pg_password db_password registration oidc value
  pg_password="$(secret)"
  db_password="$(secret)"
  registration="$(secret)"
  oidc="$(secret)"
  for value in "$pg_password" "$db_password" "$registration" "$oidc"; do mask "$value"; done

  umask 077
  cat >"$WORK/db.env" <<EOF
POSTGRES_USER=messaging
POSTGRES_PASSWORD=$pg_password
SYNAPSE_DB_PASSWORD=$db_password
EOF
  cat >"$WORK/matrix.env" <<EOF
SYNAPSE_SERVER_NAME=$SERVER
MATRIX_PUBLIC_URL=https://$SERVER
SYNAPSE_DB_HOST=$DB
SYNAPSE_DB_PASSWORD=$db_password
SYNAPSE_KEYCLOAK_ISSUER_URL=$ISSUER
SYNAPSE_KEYCLOAK_FETCH_URL=http://$IDP:8080/realm.json
SYNAPSE_OIDC_CLIENT_SECRET=$oidc
SYNAPSE_REGISTRATION_SHARED_SECRET=$registration
SYNAPSE_ADMIN_BOT_USER_ID=@gremion-admin-bot:$SERVER
BOOTSTRAP_MODE=1
EOF
  umask 022
  shipped_limits >>"$WORK/matrix.env"
  [[ -n "$(shipped_limits)" ]] || die "no rate limit default found in docker-compose.yml"
  echo "limits set by the compose file: $(shipped_limits | tr '\n' ' ')"

  docker run -d --name "$DB" --network "$NET" --env-file "$WORK/db.env" \
    -v "$ROOT/modules/messaging/synapse/postgres-init/10-synapse-db.sh:/docker-entrypoint-initdb.d/10-synapse-db.sh:ro" \
    "$(database_image)" >/dev/null
  wait_database

  docker run -d --name "$MATRIX" --network "$NET" -p "$PORT:8008" --env-file "$WORK/matrix.env" \
    -v proof-data:/data "$IMAGE" >/dev/null
  wait_healthy

  # The admin bot, by the image's own bootstrap script. Its output holds the token and is not printed.
  local out token
  out="$(docker exec "$MATRIX" bash /bootstrap.sh)" || die "bootstrap failed on $MATRIX"
  token="$(sed -n 's/^ *SYNAPSE_ADMIN_TOKEN=//p' <<<"$out")"
  [[ -n "$token" ]] || die "bootstrap printed no admin token"
  mask "$token"

  export_setting PROOF_MATRIX_URL "http://localhost:$PORT"
  export_setting PROOF_SERVER_NAME "$SERVER"
  export_setting PROOF_ADMIN_TOKEN "$token"
  echo "$MATRIX is healthy and the bot is made"
}

# Every value of an env file that is a secret, and every access token.
masked() {
  local script=() value
  while IFS= read -r value; do
    script+=(-e "s/$value/***/g")
  done < <(cat "$WORK"/*.env 2>/dev/null | sed -n -E 's/^[A-Z_]*(PASSWORD|SECRET)=([0-9a-f]+)$/\2/p')
  sed -E -e 's/syt_[A-Za-z0-9_=.-]+/***/g' "${script[@]}"
}

logs() {
  local c
  docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}'
  for c in "$DB" "$MATRIX"; do
    echo "── $c"
    docker logs --tail 80 "$c" 2>&1 | masked || true
  done
}

case "${1:-}" in
  prepare) prepare ;;
  up) up ;;
  logs) logs ;;
  *) die "usage: bot-limit-server.sh prepare | up | logs" ;;
esac
