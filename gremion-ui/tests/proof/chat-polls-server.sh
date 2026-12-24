#!/usr/bin/env bash
# TEMPORARY, never merged: the throwaway chat servers of the chat polls proof
# (.github/workflows/proof-chat-polls.yml). It runs on a GitHub runner.
#
#   chat-polls-server.sh prepare            key pair, key stub, network, image
#   chat-polls-server.sh up raised 8008     a chat server with its own database, limits raised
#   chat-polls-server.sh up shipped 8009    the same image and template, the limits of a deployment
#   chat-polls-server.sh up small 8010      limits raised, and a small daily amount of uploads
#   chat-polls-server.sh logs <directory>   container states and logs, secrets masked
#
# The chat server is the image built from modules/messaging/synapse, started by its own entrypoint,
# which renders the configuration and waits for the realm key. Every secret is generated here.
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
# The daily amount of the small server: two uploads of 1.2 MB fit into it, a third does not.
SMALL_DAILY=3M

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

# The limits a deployment gets from the compose file (its defaults, NAME=value per line). Every other
# limit is the default of render-homeserver.sh, which the image applies on its own.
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

# The template of the raised server: the repository's template plus the limits that have no setting.
raised_template() {
  local out="$1" high='{ per_second: 1000, burst_count: 10000 }'
  cp "$ROOT/modules/messaging/synapse/homeserver.yaml" "$out"
  cat >>"$out" <<EOF

# Proof only: this server is thrown away with the job.
rc_joins:
  local: $high
  remote: $high
rc_joins_per_room: $high
rc_invites:
  per_room: $high
  per_user: $high
  per_issuer: $high
rc_room_creation: $high
EOF
  chmod 0644 "$out"
  printf '%s' "$out"
}

# The template of the small server: the raised one with a small daily amount of one account.
small_template() {
  local out="$WORK/small.yaml.tpl" base
  base="$(raised_template "$WORK/small.base.tpl")"
  # The shipped configuration sets no daily amount; the key twice would hide one of the two.
  ! grep -q '^media_upload_limits' "$base" || die "homeserver.yaml sets a daily amount of its own"
  cat "$base" >"$out"
  printf '\nmedia_upload_limits:\n  - time_period: 24h\n    max_size: %s\n' "$SMALL_DAILY" >>"$out"
  chmod 0644 "$out"
  printf '%s' "$out"
}

wait_database() {
  local db="$1" end=$((SECONDS + 90))
  # The init server of the image listens on the socket only, so TCP answers after the init scripts.
  until docker exec "$db" pg_isready -h localhost -U messaging >/dev/null 2>&1; do
    ((SECONDS < end)) || die "$db is not ready after 90 s"
    sleep 2
  done
}

wait_healthy() {
  local c="$1" end=$((SECONDS + 300)) state
  while :; do
    state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$c")"
    [[ "$state" == "running healthy" ]] && return 0
    [[ "$state" == running* ]] || die "$c is not running: $state"
    ((SECONDS < end)) || die "$c is not healthy after 300 s: $state"
    sleep 3
  done
}

up() {
  local name="$1" port="$2"
  local db="proof-db-$name" matrix="proof-matrix-$name" server="matrix-$name.proof.test"
  local pg_password db_password registration oidc
  pg_password="$(secret)"
  db_password="$(secret)"
  registration="$(secret)"
  oidc="$(secret)"
  local value
  for value in "$pg_password" "$db_password" "$registration" "$oidc"; do mask "$value"; done

  umask 077
  cat >"$WORK/$name.db.env" <<EOF
POSTGRES_USER=messaging
POSTGRES_PASSWORD=$pg_password
SYNAPSE_DB_PASSWORD=$db_password
EOF
  cat >"$WORK/$name.matrix.env" <<EOF
SYNAPSE_SERVER_NAME=$server
MATRIX_PUBLIC_URL=https://$server
SYNAPSE_DB_HOST=$db
SYNAPSE_DB_PASSWORD=$db_password
SYNAPSE_KEYCLOAK_ISSUER_URL=$ISSUER
SYNAPSE_KEYCLOAK_FETCH_URL=http://$IDP:8080/realm.json
SYNAPSE_OIDC_CLIENT_SECRET=$oidc
SYNAPSE_REGISTRATION_SHARED_SECRET=$registration
SYNAPSE_ADMIN_BOT_USER_ID=@gremion-admin-bot:$server
BOOTSTRAP_MODE=1
EOF
  umask 022

  local mounts=() template
  case "$name" in
    raised | small)
      cat >>"$WORK/$name.matrix.env" <<EOF
SYNAPSE_RC_LOGIN_ADDRESS_PER_SECOND=1000
SYNAPSE_RC_LOGIN_ADDRESS_BURST=10000
SYNAPSE_RC_LOGIN_ACCOUNT_PER_SECOND=1000
SYNAPSE_RC_LOGIN_ACCOUNT_BURST=10000
SYNAPSE_RC_MESSAGE_PER_SECOND=1000
SYNAPSE_RC_MESSAGE_BURST=10000
EOF
      if [[ "$name" == small ]]; then
        template="$(small_template)"
      else
        template="$(raised_template "$WORK/raised.yaml.tpl")"
      fi
      mounts=(-v "$template:/config/homeserver.yaml.tpl:ro")
      ;;
    shipped)
      shipped_limits >>"$WORK/$name.matrix.env"
      [[ -n "$(shipped_limits)" ]] || die "no rate limit default found in docker-compose.yml"
      echo "limits of the shipped server set by the compose file: $(shipped_limits | tr '\n' ' ')"
      ;;
    *) die "unknown server: $name" ;;
  esac

  docker run -d --name "$db" --network "$NET" --env-file "$WORK/$name.db.env" \
    -v "$ROOT/modules/messaging/synapse/postgres-init/10-synapse-db.sh:/docker-entrypoint-initdb.d/10-synapse-db.sh:ro" \
    "$(database_image)" >/dev/null
  wait_database "$db"

  docker run -d --name "$matrix" --network "$NET" -p "$port:8008" --env-file "$WORK/$name.matrix.env" \
    -v "proof-data-$name:/data" \
    "${mounts[@]}" "$IMAGE" >/dev/null
  wait_healthy "$matrix"

  # The admin bot, by the image's own bootstrap script. Its output holds the token and is not printed.
  local out token
  out="$(docker exec "$matrix" bash /bootstrap.sh)" || die "bootstrap failed on $matrix"
  token="$(sed -n 's/^ *SYNAPSE_ADMIN_TOKEN=//p' <<<"$out")"
  [[ -n "$token" ]] || die "bootstrap printed no admin token on $matrix"
  mask "$token"

  local upper="${name^^}"
  export_setting "PROOF_${upper}_MATRIX_URL" "http://localhost:$port"
  export_setting "PROOF_${upper}_SERVER_NAME" "$server"
  export_setting "PROOF_${upper}_ADMIN_TOKEN" "$token"
  # For the cases that look into the media store and the database.
  export_setting "PROOF_${upper}_MATRIX_CONTAINER" "$matrix"
  export_setting "PROOF_${upper}_DB_CONTAINER" "$db"
  echo "$matrix is healthy"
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
  local out="$1" c
  mkdir -p "$out"
  docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}' >"$out/containers.txt"
  for c in $(docker ps -a --format '{{.Names}}' | grep '^proof-'); do
    docker logs --tail 2000 "$c" 2>&1 | masked >"$out/$c.log"
  done
}

case "${1:-}" in
  prepare) prepare ;;
  up) up "${2:?server name}" "${3:?port}" ;;
  logs) logs "${2:?directory}" ;;
  *) die "usage: chat-polls-server.sh prepare | up <raised|shipped|small> <port> | logs <directory>" ;;
esac
