#!/usr/bin/env bash
# TEMPORARY, never merged: the throwaway Nextcloud of the files import proof
# (.github/workflows/proof-files-import.yml). It runs on a GitHub runner.
#
#   files-import-server.sh prepare            key pair, identity provider documents, network, image
#   files-import-server.sh up                 database, cache and Nextcloud; the provider is registered and read back
#   files-import-server.sh logs <directory>   container states and logs, secrets masked
#
# Nextcloud is the image built from docker/nextcloud, set up by its own first-install hooks, with the
# database and cache images and the memory and CPU limits of docker-compose.yml. A person signs in as in a
# deployment: an access token that user_oidc checks against the provider's published key. The provider is
# a stand-in that serves two documents. One setting differs from a deployment: it sits on a private address,
# so Nextcloud is allowed to call local servers here. Every secret is generated here.
#
#   PROOF_WORK   a directory outside the checkout for keys and env files (required)
#   GITHUB_ENV   receives the settings the spec reads (required for prepare and up)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WORK="${PROOF_WORK:?PROOF_WORK is required}"
NET=proof-files
IDP=proof-idp
IMAGE=proof-nextcloud
NC=proof-nc
DB=proof-nc-db
CACHE=proof-nc-redis
PORT=8080
ISSUER=http://$IDP:8080

die() {
  echo "ERROR: $*" >&2
  exit 1
}

secret() { openssl rand -hex 24; }

# Hides a value in the rest of the job log.
mask() { echo "::add-mask::$1"; }

export_setting() { printf '%s=%s\n' "$1" "$2" >>"${GITHUB_ENV:?GITHUB_ENV is required}"; }

occ() { docker exec -u www-data "$NC" php occ "$@"; }

# The database and cache images are the ones the compose file pins.
database_image() {
  sed -n '/^x-module-postgres:/,/^ *image:/s/^ *image: *//p' "$ROOT/docker-compose.yml"
}
cache_image() {
  sed -n '/^  nextcloud-redis:/,/^ *image:/s/^ *image: *//p' "$ROOT/docker-compose.yml"
}

prepare() {
  mkdir -p "$WORK/stub"
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$WORK/jwt-key.pem" 2>/dev/null
  chmod 0600 "$WORK/jwt-key.pem"
  node -e '
    const { createPublicKey } = require("node:crypto")
    const { readFileSync, writeFileSync } = require("node:fs")
    const [key, dir, issuer] = process.argv.slice(1)
    const jwk = createPublicKey(readFileSync(key)).export({ format: "jwk" })
    writeFileSync(dir + "/jwks.json", JSON.stringify({ keys: [{ ...jwk, kid: "proof", alg: "RS256", use: "sig" }] }))
    writeFileSync(dir + "/discovery.json", JSON.stringify({
      issuer, jwks_uri: issuer + "/jwks.json", authorization_endpoint: issuer + "/auth",
      token_endpoint: issuer + "/token", userinfo_endpoint: issuer + "/userinfo",
      end_session_endpoint: issuer + "/logout", id_token_signing_alg_values_supported: ["RS256"]
    }))
  ' "$WORK/jwt-key.pem" "$WORK/stub" "$ISSUER"
  chmod 0755 "$WORK/stub"
  chmod 0644 "$WORK/stub/jwks.json" "$WORK/stub/discovery.json"

  docker network create "$NET" >/dev/null
  docker build --quiet -t "$IMAGE" "$ROOT/docker/nextcloud"

  # The identity provider of this proof: PHP of the same image serving the two documents.
  docker create --name "$IDP" --network "$NET" --entrypoint php "$IMAGE" -S "$IDP:8080" -t /stub >/dev/null
  docker cp "$WORK/stub/." "$IDP:/stub" >/dev/null
  docker start "$IDP" >/dev/null

  export_setting PROOF_ISSUER "$ISSUER"
  export_setting PROOF_JWT_KEY_FILE "$WORK/jwt-key.pem"
}

wait_database() {
  local end=$((SECONDS + 120))
  until docker exec "$DB" pg_isready -h localhost -U nextcloud >/dev/null 2>&1; do
    ((SECONDS < end)) || die "$DB is not ready after 120 s"
    sleep 2
  done
}

# status.php answers once the first install and its hooks are through and apache serves.
wait_installed() {
  local end=$((SECONDS + 420)) state answer=""
  until answer="$(curl -sS --max-time 10 "http://localhost:$PORT/status.php" 2>&1)" && [[ "$answer" == *'"installed":true'* ]]; do
    state="$(docker inspect -f '{{.State.Status}}' "$NC")"
    [[ "$state" == running ]] || die "$NC is not running: $state"
    ((SECONDS < end)) || die "$NC is not installed after 420 s; status.php: ${answer:0:200}"
    sleep 5
  done
  echo "status.php: $answer"
}

up() {
  local db_password cache_password admin_password client_secret value
  db_password="$(secret)"
  cache_password="$(secret)"
  admin_password="$(secret)"
  client_secret="$(secret)"
  for value in "$db_password" "$cache_password" "$admin_password" "$client_secret"; do mask "$value"; done

  local database cache
  database="$(database_image)"
  cache="$(cache_image)"
  [[ -n "$database" && "$database" != *$'\n'* ]] || die "no single database image found in docker-compose.yml: $database"
  [[ -n "$cache" && "$cache" != *$'\n'* ]] || die "no single cache image found in docker-compose.yml: $cache"

  umask 077
  cat >"$WORK/db.env" <<EOF
POSTGRES_USER=nextcloud
POSTGRES_PASSWORD=$db_password
POSTGRES_DB=nextcloud
EOF
  cat >"$WORK/cache.env" <<EOF
REDIS_PASSWORD=$cache_password
REDISCLI_AUTH=$cache_password
EOF
  cat >"$WORK/nextcloud.env" <<EOF
POSTGRES_HOST=$DB
POSTGRES_DB=nextcloud
POSTGRES_USER=nextcloud
POSTGRES_PASSWORD=$db_password
NEXTCLOUD_ADMIN_USER=admin
NEXTCLOUD_ADMIN_PASSWORD=$admin_password
NEXTCLOUD_TRUSTED_DOMAINS=nextcloud localhost
NEXTCLOUD_OVERWRITECLIURL=http://nextcloud
REDIS_HOST=$CACHE
REDIS_HOST_PASSWORD=$cache_password
NEXTCLOUD_OIDC_CLIENT_SECRET=$client_secret
KEYCLOAK_OIDC_DISCOVERY_URI=$ISSUER/discovery.json
EOF
  umask 022

  docker run -d --name "$DB" --network "$NET" --memory 256m --cpus 0.25 --env-file "$WORK/db.env" "$database" >/dev/null
  # shellcheck disable=SC2016 # the password is expanded by the shell in the container
  docker run -d --name "$CACHE" --network "$NET" --memory 256m --cpus 0.25 --env-file "$WORK/cache.env" "$cache" \
    sh -c 'exec redis-server --requirepass "$REDIS_PASSWORD" --appendonly yes --maxmemory 128mb --maxmemory-policy allkeys-lru' >/dev/null
  wait_database

  docker run -d --name "$NC" --network "$NET" -p "127.0.0.1:$PORT:80" --memory 1g --cpus 1 \
    --env-file "$WORK/nextcloud.env" "$IMAGE" >/dev/null
  wait_installed

  occ config:system:set allow_local_remote_servers --type=boolean --value=true >/dev/null

  # Read back as `gremion-services wire` does: the provider the install hook registered, and the apps.
  local provider apps
  provider="$(occ user_oidc:provider Keycloak --output=json)" || die "no user_oidc provider Keycloak after the install"
  node -e '
    const p = JSON.parse(process.argv[1])
    console.log("provider Keycloak: id " + p.id + ", checkBearer " + p.settings?.checkBearer)
    process.exit(p.settings?.checkBearer === true && String(p.id) === "1" ? 0 : 1)
  ' "$provider" || die "the provider does not read back with checkBearer true and id 1"
  apps="$(occ app:list --output=json)" || die "occ app:list failed"
  node -e '
    const on = JSON.parse(process.argv[1]).enabled ?? {}
    const need = ["user_oidc", "groupfolders", "files_versions"]
    console.log(need.map((a) => a + " " + (on[a] ?? "NOT enabled")).join(", "))
    process.exit(need.every((a) => a in on) ? 0 : 1)
  ' "$apps" || die "a needed app is not enabled"
  occ status --output=json
  docker exec "$NC" curl -fsS --max-time 15 -o /dev/null "$ISSUER/discovery.json" ||
    die "Nextcloud cannot read the discovery document of the identity provider"

  export_setting NEXTCLOUD_URL "http://localhost:$PORT"
  export_setting NEXTCLOUD_ADMIN_USER admin
  export_setting NEXTCLOUD_ADMIN_PASSWORD "$admin_password"
  export_setting PROOF_NC_CONTAINER "$NC"
}

# Every value of an env file that is a secret, and every access token.
masked() {
  local script=() value
  while IFS= read -r value; do
    script+=(-e "s/$value/***/g")
  done < <(cat "$WORK"/*.env 2>/dev/null | sed -n -E 's/^[A-Z_]*(PASSWORD|SECRET|AUTH)=([0-9a-f]+)$/\2/p')
  sed -E -e 's/eyJ[A-Za-z0-9_.-]+/***/g' "${script[@]}"
}

logs() {
  local out="$1" c
  mkdir -p "$out"
  docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}' >"$out/containers.txt"
  for c in $(docker ps -a --format '{{.Names}}' | grep '^proof-'); do
    docker logs --tail 2000 "$c" 2>&1 | masked >"$out/$c.log"
  done
  docker exec "$NC" tail -n 500 /var/www/html/data/nextcloud.log 2>&1 | masked >"$out/nextcloud.log" || true
}

case "${1:-}" in
  prepare) prepare ;;
  up) up ;;
  logs) logs "${2:?directory}" ;;
  *) die "usage: files-import-server.sh prepare | up | logs <directory>" ;;
esac
