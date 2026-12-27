#!/usr/bin/env bash
# The look at the sign-in pages, the real function of gremion-verify, at the real edge with two real customers; then
# once more while the pages cannot be made. signin-look.sh <state.env of the scratch stack>
set -uo pipefail
E="$1"; BAD=0; v() { sed -n "s/^$1=//p" "$E" | tr -d '"\r' | tail -n1; }
. infra/host/lib/common.sh
eval "$(sed -n '/^signin_judge()/,/^}/p; /^check_signin()/,/^}/p' infra/host/bin/gremion-verify)"
declare -F signin_judge check_signin signin_look signin_customers || { echo "the functions are not there"; exit 1; }
fail() { FAILED=$((FAILED + 1)); echo "  FAIL $1"; }
notchecked() { NOT=$((NOT + 1)); echo "  NOT CHECKED $1"; }
ok() { GOOD=$((GOOD + 1)); echo "  OK $1"; }
HTTP_TIMEOUT=20; PLATFORM_DOMAIN="$(v PLATFORM_DOMAIN)"; EDGE_BIND_IP="$(v EDGE_BIND_IP)"; EDGE_HTTPS_PORT="$(v EDGE_HTTPS_PORT)"
ROUTERS_JSON="$(curl -fsS --max-time 10 "http://127.0.0.1:$(v TRAEFIK_API_PORT)/api/http/routers?per_page=10000")" || { echo "no router list"; exit 1; }
echo "customers' realm routers: $(signin_customers "$ROUTERS_JSON" | wc -l); operators' router: $(jq '[.[] | select(.name == "keycloak-ops@docker")] | length' <<<"$ROUTERS_JSON")"
look() { # <what> <ok> <fail> <not checked>
  GOOD=0; FAILED=0; NOT=0; echo "== $1"; check_signin
  if [ "$GOOD $FAILED $NOT" = "$2 $3 $4" ]; then echo "  as wanted: ok $GOOD, fail $FAILED, not checked $NOT"; else echo "  BAD: ok $GOOD, fail $FAILED, not checked $NOT, wanted $2 $3 $4"; BAD=1; fi
}
look "as it is" 3 0 0
A="$(mktemp -d)"; mv docker/keycloak/themes/* "$A/"; sleep 8 # the service answers from memory for five seconds
look "without the folder of the pages (the operators' realm names no theme of ours)" 1 2 0
GREMION_VERIFY_SIGNIN=report; look "the same, in a release run" 1 0 0; unset GREMION_VERIFY_SIGNIN
mv "$A"/* docker/keycloak/themes/; sleep 8; look "with the folder again" 3 0 0
exit "$BAD"
