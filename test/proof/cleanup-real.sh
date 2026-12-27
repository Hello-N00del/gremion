#!/usr/bin/env bash
# The clean-up after a release, the real function of the release program, with real containers: installed through the
# link `current`, then released several times.
# cleanup-real.sh <root> <host tools> <new|old> <image of the sign-in service> <image of the edge>
# `old` is the same run with an earlier version of the tools: it must show the difference, or the run proves nothing.
set -uo pipefail
R="$1"; H="$2"; HOW="$3"; IMG="$4"; EDGE="$5"; HELP=busybox:1.37; BAD=0; HOST=app.example.org
[ -d "$R" ] && [ -z "$(ls -A "$R")" ] || { echo "the root must be an empty folder"; exit 2; }
export GREMION_ROOT="$R" HOST_SRC="$H"
say() { printf '%s\n' "$*"; }
want() { if [ "$2" = "$3" ]; then say "  ok   $1: $2"; else say "  BAD  $1: got '$2', wanted '$3'"; BAD=1; fi; }
mkdir -p "$R"/{releases,data/cd,runtime/cd,etc/env,etc/edge,logs}; chmod 700 "$R/data/cd" "$R/runtime/cd"; ln -s "$R" "$R-link"
cp test/host/fixtures/cd/core/cd.env.valid "$R/etc/cd.env"

# -- the edge: a certificate made for this run, one realm router named as the program names them
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$HOST" -addext "subjectAltName=DNS:$HOST" \
  -keyout "$R/etc/edge/k.pem" -out "$R/etc/edge/c.pem" 2>/dev/null
export CURL_CA_BUNDLE="$R/etc/edge/c.pem"
cat > "$R/etc/edge/dyn.yml" <<Y
http:
  routers:
    tenant-verein.kc: {rule: "Host(\`$HOST\`)", entryPoints: [web], service: kc, tls: {}}
  services:
    kc: {loadBalancer: {servers: [{url: "http://keycloak:8080"}]}}
tls:
  stores: {default: {defaultCertificate: {certFile: /etc/edge/c.pem, keyFile: /etc/edge/k.pem}}}
Y
printf 'COMPOSE_PROJECT_NAME=proof-state\nCOMPOSE_FILE=state.yml\nEDGE_BIND_IP=127.0.0.1\nEDGE_HTTPS_PORT=8444\nTRAEFIK_API_PORT=18080\n' > "$R/etc/env/state.env"
for c in blue green; do printf 'COMPOSE_PROJECT_NAME=proof-app-%s\nCOMPOSE_FILE=app.yml\n' "$c" > "$R/etc/env/app-$c.env"; done

tree() { # <12 hex>: a release tree with the files the services mount
  local t="$R/releases/$1" n
  mkdir -p "$t/docker/keycloak" "$t/docker/one" "$t/docker/more dir"
  cp -r docker/keycloak/themes "$t/docker/keycloak/themes"; echo "$1" > "$t/docker/one/word"; echo "$1" > "$t/docker/more dir/word"
  printf 'entryPoints: {web: {address: ":8443"}, traefik: {address: ":8080"}}\napi: {insecure: true}\nproviders: {file: {filename: /etc/edge/dyn.yml}}\n# %s\n' "$1" > "$t/docker/edge.yml"
  cat > "$t/state.yml" <<Y
services:
  keycloak:
    image: $IMG
    restart: unless-stopped
    command: [start, --db=dev-file, --http-relative-path, /auth]
    ports: ["127.0.0.1:8080:8080"]
    environment: {KC_BOOTSTRAP_ADMIN_USERNAME: admin, KC_BOOTSTRAP_ADMIN_PASSWORD: "$KC_BOOTSTRAP_ADMIN_PASSWORD", KC_HTTP_ENABLED: "true", KC_HOSTNAME_STRICT: "false", KC_PROXY_HEADERS: xforwarded}
    volumes: ["./docker/keycloak/themes:/opt/keycloak/themes:ro"]
  edge:
    image: $EDGE
    restart: unless-stopped
    ports: ["127.0.0.1:8444:8443", "127.0.0.1:18080:8080"]
    volumes: ["./docker/edge.yml:/etc/traefik/traefik.yml:ro", "$R/etc/edge:/etc/edge:ro"]
  other-user:
    image: $HELP
    restart: unless-stopped
    user: "70:70"
    command: [sleep, "86400"]
    volumes:
      - ./docker/one:/one:ro
      - {type: bind, source: "./docker/more dir", target: "/more dir", read_only: true}
Y
  for n in app aside; do printf 'services:\n  %s:\n    image: %s\n    command: [sleep, "86400"]\n    volumes: ["./docker/one:/one:ro"]\n' "$n" "$HELP" > "$t/$n.yml"; done
}
svc() { docker ps -q --filter label=com.docker.compose.project=proof-state --filter "label=com.docker.compose.service=$1"; }
page() { curl -s -o /dev/null -m 20 -w '%{http_code}' --resolve "$HOST:8444:127.0.0.1" "https://$HOST:8444/auth/realms/verein/protocol/openid-connect/auth?client_id=gremion-ui&response_type=code&scope=openid&redirect_uri=https%3A%2F%2F$HOST%2Fauth%2Fcallback%2Fkeycloak&state=a&code_challenge_method=S256&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"; }
up() { for _ in $(seq 90); do [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:8080/auth/realms/master)" = 200 ] && return 0; sleep 2; done; docker logs "$(svc keycloak)" 2>&1 | tail -20; return 1; }
trees() { (cd "$R/releases" && ls -d ???????????? 2>/dev/null | cut -c1 | tr -d '\n'); }
lib() { bash -c 'set -euo pipefail; for f in common cd/core cd/cmd-state cd/notify cd/docker cd/watch cd/commit; do . "$HOST_SRC/lib/$f.sh"; done; cd_paths_init; cd_cfg_load; eval "$1"' lib "$1"; }
history_tail() { tail -n "$1" "$R/data/cd/history.jsonl" 2>/dev/null | jq -c 'del(.at)'; }
alert() { if [ -e "$R/data/cd/ALERT" ]; then echo there; else echo none; fi; }
state() { # <live> <previous> <colour of live> <colour of previous>
  jq -n --arg r "$R" --arg l "$1" --arg p "$2" --arg c "$3" --arg d "$4" '{v:1,phase:"idle",hold:null,release:null,notified:{},
    poll:{last_at:"",last_ok:true,tip12:"",verdict:"none",api_calls_hour:0},
    live:{sha:($l+$l+$l+$l[0:4]),sha12:$l,tag:("pilot-"+$l),colour:$c,tree:($r+"/releases/"+$l),since:"2026-11-01T00:00:00Z",proof:false,modules:null,leaves:null,reconcile:null},
    previous:{sha:($p+$p+$p+$p[0:4]),sha12:$p,tag:("pilot-"+$p),colour:$d,tree:($r+"/releases/"+$p),startable:true}}' > "$R/data/cd/state.json"
  chmod 600 "$R/data/cd/state.json"
}
COL=blue
release() { # <letter>: a tree, the other colour from it, `current`, the state, then the real clean-up
  local n o; n="$(printf "$1%.0s" $(seq 12))"; if [ "$COL" = blue ]; then o=green; else o=blue; fi
  tree "$n"; lib "cd_dc '$R/releases/$n' app-$o up -d --force-recreate" >/dev/null 2>&1 || { say "  BAD  the new colour did not start"; BAD=1; }
  ln -sfn "$R/releases/$n" "$R/current"; state "$n" "$PREV" "$o" "$COL"; COL="$o"; PREV="$n"
  lib cd_commit_prune > /tmp/said 2>&1; want "the answer of the clean-up" "$?" 0
  sed "s#$R#<root>#g; s/^/  says: /" /tmp/said; sleep 4; history_tail 1 | sed 's/^/  history: /'
}
realm() { # the database of the sign-in service lives in its container: made anew, it is empty
  local t; t="$(curl -s -d grant_type=password -d client_id=admin-cli -d username=admin --data-urlencode "password=$KC_BOOTSTRAP_ADMIN_PASSWORD" http://127.0.0.1:8080/auth/realms/master/protocol/openid-connect/token | jq -r .access_token)"
  jq -n --arg h "$HOST" '{realm:"verein",enabled:true,loginTheme:"gremion",internationalizationEnabled:true,supportedLocales:["de"],defaultLocale:"de",
    clients:[{clientId:"gremion-ui",publicClient:true,redirectUris:["https://"+$h+"/auth/callback/keycloak"]}]}' > /tmp/realm.json
  curl -s -o /dev/null -w '  realm: %{http_code}\n' -H "authorization: Bearer $t" -H 'content-type: application/json' -d @/tmp/realm.json http://127.0.0.1:8080/auth/admin/realms
}
start_state() { (cd "$R/current" && docker compose --env-file "$R/etc/env/state.env" up -d "$@") >/dev/null 2>&1 || { say "  BAD  the services did not start"; BAD=1; }; }

A="$(printf 'a%.0s' $(seq 12))"; tree "$A"; ln -sfn "$R/releases/$A" "$R/current"; PREV="$A"
say "== installed through current"
lib "cd_dc '$R/releases/$A' app-blue up -d" >/dev/null 2>&1 || { say "  BAD  the first colour did not start"; BAD=1; }
start_state; up || exit 1
say "  a source as it is recorded: $(docker inspect --format '{{range .Mounts}}{{println .Source}}{{end}}' "$(svc other-user)" | head -1 | sed "s#$R#<root>#")"
for s in keycloak edge other-user; do
  p="$(docker inspect --format '{{.State.Pid}}' "$(svc "$s")")"
  say "  $s runs as uid $(stat -c %u "/proc/$p"); lines on releases/ that uid $(id -u) reads in its mounts: $(grep -c '/releases/' "/proc/$p/mountinfo" 2>/dev/null)"
done
realm
want "sign-in page after the installation" "$(page)" 200

if [ "$HOW" = time ]; then # how long the page is still answered after its folder is gone
  for n in 1 2 3; do
    say "== the folder taken away, round $n"; page >/dev/null; mv "$R/releases/$A/docker/keycloak/themes" "$R/aside"; mkdir "$R/releases/$A/docker/keycloak/themes"
    # the mount follows the folder that was moved: its content is what has to go
    mkdir "$R/kept"; mv "$R/aside/"* "$R/kept/"; t0=$(date +%s%N); line=''
    for _ in $(seq 40); do c="$(page)"; line="$line $(( ($(date +%s%N) - t0) / 1000000 ))ms:$c"; if [ "$c" != 200 ]; then break; fi; sleep 0.5; done; say " $line"
    mv "$R/kept/"* "$R/aside/"; rmdir "$R/kept" "$R/releases/$A/docker/keycloak/themes"; mv "$R/aside" "$R/releases/$A/docker/keycloak/themes"
    t0=$(date +%s%N); line=''; for _ in $(seq 40); do c="$(page)"; line="$line $(( ($(date +%s%N) - t0) / 1000000 ))ms:$c"; if [ "$c" = 200 ]; then break; fi; sleep 0.5; done; say "  back:$line"; sleep 7
  done
  docker logs "$(svc keycloak)" 2>&1 | grep -E 'ERROR|Caused by' | cut -c1-220 | sort | uniq -c | sort -rn | head -5; exit 0
fi
say "== release b"; release b; want trees "$(trees)" ab; want "sign-in page" "$(page)" 200
if [ "$HOW" = old ]; then
  say "== release c, with the earlier tools"; release c; say "  trees: $(trees); sign-in page: $(page)"
  if [ "$(page)" != 200 ] && [ "$(trees)" = bc ]; then say "  ok   the earlier tools remove the folder and the page fails"; else say "  BAD  no difference: this run proves nothing"; BAD=1; fi
  exit "$BAD"
fi
want "the look of the tools" "$(lib cd_watch_signin)" ok
say "== release c (the folder of the installation is two releases old)"; release c; want trees "$(trees)" abc; want "sign-in page" "$(page)" 200
want "the service of another user still reads its folder" "$(docker exec "$(svc other-user)" cat /one/word)" "$A"
want "and the one with a space in its name" "$(docker exec "$(svc other-user)" cat '/more dir/word')" "$A"
say "== release d (nothing holds b now)"; release d; want trees "$(trees)" acd; want "sign-in page" "$(page)" 200
say "== a restart of the services as they are"; docker restart "$(svc keycloak)" "$(svc edge)" "$(svc other-user)" >/dev/null; up; sleep 5; want "sign-in page" "$(page)" 200
want "the restarted service reads the newest folder" "$(docker exec "$(svc other-user)" cat /one/word)" "$(printf 'd%.0s' $(seq 12))"
say "== release e (nothing holds a after the restart)"; release e; want trees "$(trees)" de; want "sign-in page" "$(page)" 200
say "== a service started through a link outside the root, two more releases"
(cd "$R-link/current" && docker compose -p aside -f aside.yml up -d) >/dev/null 2>&1; X="$(docker ps -q --filter label=com.docker.compose.project=aside)"
say "  a source as it is recorded: $(docker inspect --format '{{range .Mounts}}{{.Source}}{{end}}' "$X" | sed "s#$R#<root>#")"
release f; release 1; want trees "$(trees)" 1def; docker rm -f "$X" >/dev/null
say "== the services made anew from the newest folder, one more release"; start_state --force-recreate; up; realm; sleep 5
release 2; want trees "$(trees)" 12
want "lines in the history about a question without an answer" "$(grep -c trees_unknown "$R/data/cd/history.jsonl")" 0
want "lines in the history about the sign-in page" "$(grep -c signin_ "$R/data/cd/history.jsonl")" 0; want "the ALERT file" "$(alert)" none
say "== a clean-up that takes away a folder in use (made so for this step): the look must say it"
want "sign-in page" "$(page)" 200
lib "_cd_commit_clean() { rm -rf '$R/releases/111111111111'; }; cd_commit_prune" 2>&1 | head -3; history_tail 1 | sed 's/^/  history: /'
want "sign-in page" "$(page)" 500; want "the ALERT file" "$(alert)" there
if grep -qE "$HOST|verein" "$R/data/cd/ALERT" "$R/data/cd/history.jsonl"; then say "  BAD  a name stands in the records"; BAD=1; fi
docker restart "$(svc keycloak)" >/dev/null; up; sleep 5; want "sign-in page after a restart" "$(page)" 200
say "== result: $BAD"; exit "$BAD"
