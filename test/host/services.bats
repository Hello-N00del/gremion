#!/usr/bin/env bats
# Tests for infra/host/bin/gremion-services (the pilot's wiring verb: `wire <slug>`).
# Unit only: docker and curl are recording shims that play the running stack, the release is a
# fixture, and a fake secrets directory stands in for the one tenant-create fills.
# Run: bats test/host/services.bats
#
# What is asserted is what the program TRIED to do (the order of the compose calls, the argv of every
# external command) and what it left on disk, plus the post-conditions it reads back from the stack:
# never an exit code alone.

load 'test_helper/host'

SLUG='alpha-rat'
TOKEN='syt_TESTBOTTOKENvalueABCDEF'
SYN_SECRET='synapse-client-secret-value-1234'
NC_SECRET='nextcloud-client-secret-value-5678'
RELAY_PW='relay-app-password-value-9012'

setup() {
    setup_host_root
    REL="${GREMION_ROOT}/current"
    mkdir -p "${REL}/infra/host/bin" "${REL}/infra/host/lib" "${GREMION_ROOT}/tenant-secrets"
    cp "${HOST_SRC}/lib/customer-ops.sh" "${HOST_SRC}/lib/common.sh" "${REL}/infra/host/lib/"
    cp "${HOST_SRC}/bin/gremion-services" "${REL}/infra/host/bin/" 2>/dev/null || true
    cp "${HOST_SRC}/module-profiles.json" "${REL}/infra/host/"
    SVC="${REL}/infra/host/bin/gremion-services"
    ORDER="${GREMION_ROOT}/order.log"
    : > "$ORDER"
    export ORDER
    echo blue > "${GREMION_ROOT}/runtime/active-colour"
    cat > "${GREMION_ROOT}/etc/env/state.env" <<'ENV'
STACK=guardstack
PLATFORM_DOMAIN=guard.example.org
PILOT_TENANT_HOST=pilot.guard.example.org
EDGE_BIND_IP=203.0.113.10
EDGE_HTTPS_PORT=443
COMPOSE_PROJECT_NAME=guardstack-state
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
COMPOSE_PROFILES=production,calendar,collabora,content,newsletter,nextcloud,video
SYNAPSE_KEYCLOAK_ISSUER_URL=
SYNAPSE_KEYCLOAK_FETCH_URL=
SYNAPSE_REGISTRATION_SHARED_SECRET=reg-secret-fixture
SYNAPSE_ADMIN_TOKEN=placeholder-not-the-token
POSTGRES_USER=gremion_pg
CONTROL_DB_NAME=control
ENV
    # what the control database's tenant row and the tenant's config.json hold before the wire (the shims keep them)
    printf '{"residencyZone":"eu"}
' > "${GREMION_ROOT}/tenant-row.json"
    printf '{"setup_complete":true,"smtp":{"configured":false,"host":"","port":587,"from_address":"","from_name":""}}
' > "${GREMION_ROOT}/ui-config.json"
    local c
    for c in blue green; do
        printf 'STACK=guardstack\nCOLOUR=%s\nTENANT_SECRETS_DIR=%s/tenant-secrets\nSYNAPSE_ADMIN_TOKEN=placeholder-not-the-token\nPILOT_TENANT_HOST=pilot.guard.example.org\n' "$c" "$GREMION_ROOT" > "${GREMION_ROOT}/etc/env/app-${c}.env"
    done
    # the name scheme of customer-adapters.ts (tenant_<slug>_client_<client>) keeps the slug's dashes
    printf '%s' "$SYN_SECRET" > "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_synapse"
    printf '%s' "$NC_SECRET" > "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_nextcloud"
    chmod 600 "${GREMION_ROOT}"/tenant-secrets/*
    export GREMION_SERVICES_WAIT_S=3
    export GREMION_SERVICES_EDGE_WAIT_S=2 GREMION_SERVICES_EDGE_POLL_S=1
    export GREMION_SERVICES_RETRY_WAIT_S=2 GREMION_SERVICES_RETRY_POLL_S=1
    shim_stack
    ledger_sim
}

teardown() {
    teardown_host_root
}

# shim_stack — docker and curl play the running stack. Switches (files under $GREMION_ROOT) steer the
# answers a test needs to change; every call is ALSO in $SHIM_LOG (the argv the program really used).
shim_stack() {
    shim docker '
case " $* " in
  *" ps "*"service=nextcloud-cron"*)
    if [ -f "$GREMION_ROOT/no-cron-service" ]; then exit 0; fi
    echo c-cron; exit 0 ;;
  *" stop c-cron "*)
    printf "cron stop\n" >> "$ORDER"
    if [ -f "$GREMION_ROOT/cron-stop-fails" ]; then exit 1; fi
    exit 0 ;;
  *" start c-cron "*)
    printf "cron start\n" >> "$ORDER"; exit 0 ;;
  *" inspect "*"State.Running"*"c-cron "*)
    if [ -f "$GREMION_ROOT/cron-not-running" ]; then echo false; else echo true; fi
    exit 0 ;;
  *" ps "*"service=matrix"*)        echo c-matrix; exit 0 ;;
  *" ps "*"service=nextcloud"*)     echo c-nextcloud; exit 0 ;;
  *" ps "*"service=gremion-ui"*)    echo c-ui; exit 0 ;;
  *" ps "*"service=postgres"*)      echo c-pg; exit 0 ;;
  *" ps "*"service=calendar-service"*)
    if [ -f "$GREMION_ROOT/no-calendar-leaf" ]; then exit 0; fi
    echo c-calendar; exit 0 ;;
  *" exec c-calendar printenv CALDAV_CALENDAR_TEMPLATE"*)
    if [ -f "$GREMION_ROOT/no-caldav-template" ]; then exit 1; fi
    echo "gremion-{slug}"; exit 0 ;;
  *" exec c-calendar printenv CALDAV_SHARED_USER"*) exit 1 ;;
  *" exec c-calendar printenv NEXTCLOUD_ADMIN_USER"*) echo admin; exit 0 ;;
  *" exec "*"dav:list-calendars"*)
    printf "occ list-calendars\n" >> "$ORDER"
    echo "| uri | displayname |"; echo "| personal | Personal |"
    if [ -f "$GREMION_ROOT/caldav-created" ] || [ -f "$GREMION_ROOT/caldav-exists" ]; then echo "| gremion-'"$SLUG"' | Gremion |"; fi
    exit 0 ;;
  *" exec "*"dav:create-calendar"*)
    printf "occ create-calendar\n" >> "$ORDER"
    if [ -f "$GREMION_ROOT/caldav-create-fails" ]; then exit 1; fi
    : > "$GREMION_ROOT/caldav-created"; exit 0 ;;
  *" inspect "*)                    echo healthy; exit 0 ;;
  *" compose "*)
    # the bootstrap-mode value the shell handed this compose call, in call order
    printf "compose bootstrap=%s :: %s\n" "${SYNAPSE_BOOTSTRAP_MODE-unset}" "$*" >> "$ORDER"
    exit 0 ;;
  *" exec "*"/bootstrap.sh"*)
    printf "bootstrap\n" >> "$ORDER"
    if [ -f "$GREMION_ROOT/bootstrap-fails" ]; then echo "bootstrap.sh: homeserver database unreachable" >&2; exit 1; fi
    printf "==> Bootstrap complete.\n    Add the following to your .env file:\n\n    SYNAPSE_ADMIN_TOKEN=%s\n    SYNAPSE_ADMIN_BOT_USER_ID=@gremion-admin-bot:guard.example.org\n" "'"$TOKEN"'"
    exit 0 ;;
  *" exec "*"whoami"*)
    printf "whoami\n" >> "$ORDER"
    # recorded when the switch file says so, and only for the token the env file holds
    [ -f "$GREMION_ROOT/token-recorded" ] || exit 22
    echo "{\"user_id\":\"@gremion-admin-bot:guard.example.org\"}"; exit 0 ;;
  *" exec "*"printenv SYNAPSE_KEYCLOAK_ISSUER_URL"*) echo "https://pilot.guard.example.org/auth/realms/'"$SLUG"'"; exit 0 ;;
  *" exec "*"printenv BOOTSTRAP_MODE"*)              echo 0; exit 0 ;;
  *" exec "*"printenv SYNAPSE_JWT_LOGIN"*)
    # the running matrix carries the switch the recreate handed it (a stale one is a switch file away)
    if [ -f "$GREMION_ROOT/matrix-switch-stale" ]; then echo on; else echo off; fi; exit 0 ;;
  *" exec "*"printenv SYNAPSE_OIDC_CLIENT_SECRET_FILE"*) echo /run/secrets/synapse/oidc_client_secret; exit 0 ;;
  *" exec "*"printenv SYNAPSE_ADMIN_TOKEN"*)
    if [ -f "$GREMION_ROOT/ui-stale-token" ]; then echo placeholder-not-the-token; else printf "%s\n" "'"$TOKEN"'"; fi; exit 0 ;;
  *" exec c-nextcloud cat /usr/local/share/gremion/nextcloud-apps.lock"*)
    # the lock the image was built with: <app> <version> <sha256> <url>, comments and all
    printf "occ pins-read\n" >> "$ORDER"
    if [ -f "$GREMION_ROOT/pins-unreadable" ]; then echo "cat: /usr/local/share/gremion/nextcloud-apps.lock: No such file or directory" >&2; exit 1; fi
    printf "# apps baked into the image\n"
    for a in "groupfolders 20.0.1" "polls 8.0.1" "richdocuments 9.0.2" "user_oidc 8.0.3"; do
        printf "%s %064d https://example.org/%s.tar.gz\n" "$a" 0 "${a%% *}"
    done
    exit 0 ;;
  *" exec "*"gremion-align-app"*)
    # the image-side helper of align-apps: what it was told, and (unless the switch says it fails) the app is back at its pin
    al="$*"; printf "align %s\n" "${al#*gremion-align-app }" >> "$ORDER"
    if [ -f "$GREMION_ROOT/align-fails" ]; then echo "gremion-align-app: cannot copy the baked polls" >&2; exit 1; fi
    : > "$GREMION_ROOT/aligned"; exit 0 ;;
  *" exec "*"occ upgrade"*)
    printf "occ upgrade\n" >> "$ORDER"
    if [ -f "$GREMION_ROOT/upgrade-fails" ]; then echo "upgrade refused" >&2; exit 1; fi
    exit 0 ;;
  *" exec "*"app:list"*)
    printf "occ app:list\n" >> "$ORDER"
    pv="8.0.1"
    # polls-drift: newer than the pin; polls-older: older than the pin; both end when the align helper has run
    if [ ! -f "$GREMION_ROOT/aligned" ] || [ -f "$GREMION_ROOT/align-noop" ]; then
      if [ -f "$GREMION_ROOT/polls-drift" ]; then pv="8.1.0"; fi
      if [ -f "$GREMION_ROOT/polls-older" ]; then pv="7.9.0"; fi
    fi
    # what real occ prints for an app that is not enabled: a disabled entry is "<version on disk> (installed <version in the database>)"
    # once it was installed, a bare version when it never was; an app that is gone from the disk is in neither list.
    # polls-disabled / polls-disabled-fresh / polls-missing: until the align helper has run
    en="\"user_oidc\":\"8.0.3\",\"richdocuments\":\"9.0.2\",\"groupfolders\":\"20.0.1\""
    if [ ! -f "$GREMION_ROOT/aligned" ] && [ -f "$GREMION_ROOT/polls-disabled" ]; then
      dv=8.0.1; if [ -f "$GREMION_ROOT/polls-disabled-newer" ]; then dv=8.1.0; fi
      echo "{\"enabled\":{${en}},\"disabled\":{\"polls\":\"${dv} (installed 8.0.1)\"}}"
    elif [ ! -f "$GREMION_ROOT/aligned" ] && [ -f "$GREMION_ROOT/polls-disabled-fresh" ]; then
      echo "{\"enabled\":{${en}},\"disabled\":{\"polls\":\"8.0.1\"}}"
    elif [ ! -f "$GREMION_ROOT/aligned" ] && [ -f "$GREMION_ROOT/polls-missing" ]; then
      echo "{\"enabled\":{${en}},\"disabled\":{}}"
    else
      echo "{\"enabled\":{\"user_oidc\":\"8.0.3\",\"richdocuments\":\"9.0.2\",\"groupfolders\":\"20.0.1\",\"polls\":\"${pv}\"},\"disabled\":{}}"
    fi
    exit 0 ;;
  *" exec "*"user_oidc:provider Keycloak-"*"--clientid"*) printf "occ provider-set-secondary\n" >> "$ORDER"; exit 0 ;;
  *" exec "*"user_oidc:provider Keycloak-"*"--output=json"*)
    # a SECONDARY customer'"'"'s own provider: read back by its identifier, with its own numeric id
    printf "occ provider-read-secondary\n" >> "$ORDER"
    if [ -f "$GREMION_ROOT/sec-provider-missing" ]; then exit 1; fi
    cb=true; if [ -f "$GREMION_ROOT/sec-bearer-off" ]; then cb=false; fi
    uu=true; if [ -f "$GREMION_ROOT/sec-uid-raw" ]; then uu=false; fi
    disc="https://canary.example.test/auth/realms/'"$SLUG"'/.well-known/openid-configuration"
    if [ -f "$GREMION_ROOT/sec-discovery-wrong" ]; then disc="https://elsewhere.example.test/auth/realms/x/.well-known/openid-configuration"; fi
    echo "{\"id\":2,\"identifier\":\"Keycloak-'"$SLUG"'\",\"clientId\":\"nextcloud\",\"discoveryEndpoint\":\"${disc}\",\"scope\":\"openid email profile\",\"settings\":{\"checkBearer\":${cb},\"uniqueUid\":${uu}}}"
    exit 0 ;;
  *" exec "*"user_oidc:provider Keycloak"*"--clientid"*) printf "occ provider-set\n" >> "$ORDER"; exit 0 ;;
  *" exec "*"user_oidc:provider Keycloak"*)
    # an install whose primary customer was never wired has no provider of that name: occ answers with an error
    if [ -f "$GREMION_ROOT/primary-provider-missing" ]; then exit 1; fi
    # The real command prints the provider with its settings nested under .settings.
    if [ -f "$GREMION_ROOT/bearer-off" ]; then echo "{\"id\":1,\"identifier\":\"Keycloak\",\"clientId\":\"nextcloud\",\"settings\":{\"checkBearer\":false}}"; else echo "{\"id\":1,\"identifier\":\"Keycloak\",\"clientId\":\"nextcloud\",\"settings\":{\"checkBearer\":true}}"; fi
    exit 0 ;;
  *" exec "*"config:app:get richdocuments public_wopi_url"*)
    if [ -f "$GREMION_ROOT/wopi-missing" ]; then exit 1; fi
    echo "https://pilot.guard.example.org/office"; exit 0 ;;
  *" exec "*"config:app:get richdocuments wopi_url"*) echo "http://collabora:9980/office"; exit 0 ;;
  *" exec "*"richdocuments:activate-config"*) printf "occ activate-config\n" >> "$ORDER"; exit 0 ;;
  *" exec "*"psql "*)
    # the control database: the SQL arrives on stdin, every value as -v name=value; the tenant row is a file
    sql="$(cat)"
    # the registered-host READ (the secondary-host guard) is logged on its own: psql-sql.log is what the tests
    # use to show that no WRITE ran after a refusal
    case "$sql" in *"tenant_domain"*) ;; *) printf "%s\n--\n" "$sql" >> "$GREMION_ROOT/psql-sql.log" ;; esac
    row="$GREMION_ROOT/tenant-row.json"
    prev=""; for a in "$@"; do
      if [ "$prev" = "-v" ]; then k="${a%%=*}"; v="${a#*=}"; eval "V_$k=\$v"; fi
      prev="$a"
    done
    case "$sql" in
      *"tenant_domain"*)
        # the customer'"'"'s REGISTERED host (primary tenant_domain): the pilot host unless a switch file says otherwise
        printf "%s\n--\n" "$sql" >> "$GREMION_ROOT/host-query.log"
        if [ -f "$GREMION_ROOT/psql-fails" ]; then exit 1; fi
        if [ -f "$GREMION_ROOT/no-tenant-row" ]; then exit 0; fi
        if [ -f "$GREMION_ROOT/registered-host" ]; then printf "host=%s\n" "$(cat "$GREMION_ROOT/registered-host")"; exit 0; fi
        echo "host=pilot.guard.example.org"; exit 0 ;;
      *"__kernel"*)
        # the customer kernel database name, derived from the registry row (the first step of the creation-order repair)
        if [ -f "$GREMION_ROOT/no-tenant-row" ]; then exit 0; fi
        echo "t_0123456789abcdef0123456789abcdef__kernel"; exit 0 ;;
      *"servicesWiredAt"*)
        if [ -f "$GREMION_ROOT/no-tenant-row" ]; then echo 0; exit 0; fi
        printf "wired-marker\n" >> "$ORDER"
        jq ". + {servicesWiredAt: \"2026-11-11T10:00:00Z\"}" "$row" > "$row.new" && mv "$row.new" "$row"
        echo 1; exit 0 ;;
      *"UPDATE provisioning_resources"*) bash "$GREMION_ROOT/ledger-sim.sh" reset; exit 0 ;;
      *"count(*) FILTER"*) bash "$GREMION_ROOT/ledger-sim.sh" poll; exit 0 ;;
      *"UPDATE tenant"*)
        if [ -f "$GREMION_ROOT/no-tenant-row" ]; then echo 0; exit 0; fi
        printf "psql-update\n" >> "$ORDER"
        jq --arg h "$V_host" --argjson p "$V_port" --arg f "$V_from" --arg u "$V_user" --arg r "$V_pref" ".smtp = ({host:\$h,port:\$p,from:\$f} + (if \$u != \"\" then {user:\$u,passwordRef:\$r} else {} end))" "$row" > "$row.new" && mv "$row.new" "$row"
        echo 1; exit 0 ;;
      *"SELECT domain_profile"*)
        if [ -f "$GREMION_ROOT/no-tenant-row" ]; then exit 0; fi
        jq -c . "$row"; exit 0 ;;
    esac
    exit 0 ;;
  *" exec "*"node -"*)
    # the tenant config write inside gremion-ui: the program arrives on stdin, the values by NAME in the environment
    cat > "$GREMION_ROOT/ui-config-js.log"
    if [ -f "$GREMION_ROOT/config-write-fails" ]; then echo "EACCES: permission denied" >&2; exit 1; fi
    printf "ui-config\n" >> "$ORDER"
    cfg="$GREMION_ROOT/ui-config.json"
    jq --arg h "$WIRE_SMTP_HOST" --argjson p "$WIRE_SMTP_PORT" --arg f "$WIRE_SMTP_FROM" ".smtp = ((.smtp // {}) + {configured:true,host:\$h,port:\$p,from_address:\$f})" "$cfg" > "$cfg.new" && mv "$cfg.new" "$cfg"
    jq -c .smtp "$cfg"; exit 0 ;;
  *" exec "*"test -r /run/secrets/tenants/relay-smtp-password"*)
    if [ -f "$GREMION_ROOT/relay-pw-invisible" ]; then exit 1; fi
    # only the RECREATED app lacks it: the read-back after step 7 is what must notice
    if [ -f "$GREMION_ROOT/relay-pw-invisible-after-recreate" ] && grep -q "force-recreate gremion-ui" "$ORDER"; then exit 1; fi
    exit 0 ;;
  *" exec "*"curl "*) exit 0 ;;
  *" exec "*) exit 0 ;;
esac
exit 0'
    shim curl '
url=""; for a in "$@"; do case "$a" in https://*) url="$a" ;; esac; done
# -w <fmt> (the wire'"'"'s status-reporting read): the same answer without the flag, then "<body>|<status>"
case " $* " in *" -w "*)
    a2=(); skip=0
    for a in "$@"; do if [ "$skip" = 1 ]; then skip=0; elif [ "$a" = "-w" ]; then skip=1; else a2+=("$a"); fi; done
    out="$("$0" "${a2[@]}" 2>/dev/null)"; rc=$?
    if [ "$rc" -eq 0 ]; then printf "%s|200" "$out"; elif [ "$rc" -eq 22 ]; then printf "%s|502" "$out"; else printf "|000"; fi
    exit 0 ;;
esac
# a recreated matrix is not routed at once: the first N reads of each path fail like the edge does (a 502 error page)
case "$url" in
  */_matrix/client/versions) fc="$GREMION_ROOT/edge-fail-versions" ;;
  */_matrix/client/v3/login) fc="$GREMION_ROOT/edge-fail-login" ;;
  *) fc="" ;;
esac
if [ -n "$fc" ] && [ -f "$fc" ]; then
    n="$(cat "$fc")"
    if [ "$n" = always ] || [ "$n" -gt 0 ]; then
        [ "$n" = always ] || echo $((n - 1)) > "$fc"
        if [ -f "$GREMION_ROOT/edge-slow" ]; then sleep 2; fi
        if [ -f "$GREMION_ROOT/edge-fail-long-body" ]; then printf "%0500d" 0 | tr 0 x; else echo "<html>502 Bad Gateway</html>"; fi
        echo "curl: (22) The requested URL returned error: 502" >&2
        exit 22
    fi
fi
case "$url" in
  */.well-known/openid-configuration)
    # the realm answers ONLY on the customer'"'"'s registered host (a secondary one included): a request for any
    # other host fails like an unreachable realm, so a wire that asks the wrong host cannot pass
    h="${url#https://}"; h="${h%%/*}"; h="${h%%:*}"
    want="pilot.guard.example.org"; if [ -f "$GREMION_ROOT/registered-host" ]; then want="$(cat "$GREMION_ROOT/registered-host")"; fi
    if [ "$h" != "$want" ]; then echo "curl: (22) the realm does not answer on $h" >&2; exit 22; fi
    if [ -f "$GREMION_ROOT/issuer-wrong" ]; then echo "{\"issuer\":\"https://elsewhere.example.org/auth/realms/x\"}"; else echo "{\"issuer\":\"https://${h}/auth/realms/'"$SLUG"'\"}"; fi
    exit 0 ;;
  */_matrix/client/versions) echo "{\"versions\":[\"v1.5\"]}"; exit 0 ;;
  */_matrix/client/v3/login)
    # state.env says off: the off render offers no JWT and no SSO login, only the application-service flow
    # (read from Synapse 1.160 with password login off); the switch files make it offer more or less
    if grep -q "^SYNAPSE_JWT_LOGIN=off$" "$GREMION_ROOT/etc/env/state.env"; then
      if [ -f "$GREMION_ROOT/off-flows-jwt" ]; then echo "{\"flows\":[{\"type\":\"org.matrix.login.jwt\"},{\"type\":\"m.login.application_service\"}]}"
      elif [ -f "$GREMION_ROOT/off-flows-sso" ]; then echo "{\"flows\":[{\"type\":\"m.login.sso\",\"identity_providers\":[{\"id\":\"oidc-keycloak\"}]},{\"type\":\"m.login.application_service\"}]}"
      elif [ -f "$GREMION_ROOT/off-flows-password" ]; then echo "{\"flows\":[{\"type\":\"m.login.password\"},{\"type\":\"m.login.application_service\"}]}"
      elif [ -f "$GREMION_ROOT/off-flows-empty" ]; then echo "{\"flows\":[]}"
      elif [ -f "$GREMION_ROOT/off-flows-garbage" ]; then echo "not json"
      else echo "{\"flows\":[{\"type\":\"m.login.application_service\"}]}"; fi
      exit 0
    fi
    if [ -f "$GREMION_ROOT/no-jwt" ]; then echo "{\"flows\":[{\"type\":\"m.login.sso\"}]}"; else echo "{\"flows\":[{\"type\":\"m.login.sso\"},{\"type\":\"org.matrix.login.jwt\"}]}"; fi
    exit 0 ;;
esac
exit 0'
}

# ledger_sim -- the customer's provisioning ledger (provisioning_resources of its kernel database) as a file, and the
# one program the psql shim hands its two ledger statements to: `reset` is the wire's UPDATE (failed rows go back to
# pending, due now), `poll` is the wire's count query after one tick of the app's provisioning worker. What the worker
# does with a pending row is steered by a switch file: worker-heals (the row turns ok), worker-stuck (it stays pending),
# neither (it fails again).
ledger_sim() {
    cat > "${GREMION_ROOT}/ledger-sim.sh" <<'SH'
L="$GREMION_ROOT/ledger.json"
case "$1" in
  reset)
    [ -f "$L" ] || { echo "|0"; exit 0; }
    ids="$(jq -r '[.[] | select(.status == "failed") | .id] | join(",")' "$L")"
    units="$(jq '[.[] | select(.status == "failed") | .unit] | unique | length' "$L")"
    jq 'map(if .status == "failed" then .status = "pending" | .reset = true else . end)' "$L" > "$L.new" && mv "$L.new" "$L"
    printf 'prov-reset\n' >> "$ORDER"
    echo "${ids}|${units}" ;;
  poll)
    [ -f "$L" ] || { echo "0|0|0|0"; exit 0; }
    if [ -f "$GREMION_ROOT/worker-heals" ]; then to=ok; elif [ -f "$GREMION_ROOT/worker-stuck" ]; then to=pending; else to=failed; fi
    jq --arg to "$to" 'map(if .status == "pending" then .status = $to else . end)' "$L" > "$L.new" && mv "$L.new" "$L"
    printf 'prov-poll\n' >> "$ORDER"
    jq -r '. as $all | [.[] | select(.reset == true)] as $r
      | [ ([$r[] | select(.status == "ok")] | length),
          ([$r[] | select(.status == "pending")] | length),
          ([$r[] | select(.status == "failed")] | length),
          ([$r[].unit] | unique | map(. as $u | select([$all[] | select(.unit == $u and .status != "ok")] | length == 0)) | length) ]
      | map(tostring) | join("|")' "$L" ;;
esac
SH
}

# set_ledger <unit>:<status> ... -- one ledger row per argument (a unit may appear twice: matrix and nextcloud)
set_ledger() {
    local n=0 a rows='[]'
    for a in "$@"; do
        n=$((n + 1))
        rows="$(jq -c --arg id "$(printf '00000000-0000-4000-8000-%012d' "$n")" --arg u "${a%%:*}" --arg st "${a#*:}" '. + [{id: $id, unit: $u, status: $st}]' <<< "$rows")"
    done
    printf '%s\n' "$rows" > "${GREMION_ROOT}/ledger.json"
}

wire() { run "$SVC" wire "${1:-$SLUG}"; }

# ---------------------------------------------------------------------------

@test "gremion-services exists, is executable, has strict mode and the three-line preamble" {
    [ -x "${HOST_SRC}/bin/gremion-services" ]
    grep -q 'set -euo pipefail' "${HOST_SRC}/bin/gremion-services"
    grep -q '\. "\$SCRIPT_DIR/\.\./lib/common\.sh"' "${HOST_SRC}/bin/gremion-services"
    grep -q '^# shellcheck source=\.\./lib/common\.sh$' "${HOST_SRC}/bin/gremion-services"
}

@test "no slug, an invalid slug and an unknown verb are usage errors (exit 2) and touch nothing" {
    run "$SVC"
    [ "$status" -eq 2 ]
    run "$SVC" wire
    [ "$status" -eq 2 ]
    run "$SVC" wire 'Not A Slug'
    [ "$status" -eq 2 ]
    run "$SVC" frobnicate "$SLUG"
    [ "$status" -eq 2 ]
    [ ! -s "$ORDER" ]
}

@test "PILOT_TENANT_HOST still the operator placeholder, a missing tenant secret and a mismatching issuer each refuse before anything is written" {
    sed -i 's/^PILOT_TENANT_HOST=.*/PILOT_TENANT_HOST=CHANGE_ME_OPERATOR_pilot_tenant_host/' "${GREMION_ROOT}/etc/env/state.env"
    wire
    [ "$status" -eq 2 ]
    [[ "$output" == *"PILOT_TENANT_HOST"* ]]
    sed -i 's/^PILOT_TENANT_HOST=.*/PILOT_TENANT_HOST=pilot.guard.example.org/' "${GREMION_ROOT}/etc/env/state.env"
    rm -f "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_synapse"
    wire
    [ "$status" -eq 2 ]
    [[ "$output" == *"tenant_${SLUG}_client_synapse"* ]]
    printf '%s' "$SYN_SECRET" > "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_synapse"
    : > "${GREMION_ROOT}/issuer-wrong"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"issuer"* ]]
    # nothing was written or started
    [ -z "$(sed -n 's/^SYNAPSE_KEYCLOAK_ISSUER_URL=//p' "${GREMION_ROOT}/etc/env/state.env")" ]
    [ ! -e "${GREMION_ROOT}/etc/secrets/synapse" ]
    ! grep -q compose "$ORDER"
}

@test "wire: the order is realm check, matrix in bootstrap mode, the bot bootstrap, matrix again WITHOUT bootstrap mode, the provider, gremion-ui recreated" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local seq
    seq="$(sed -e 's/ :: .*//' "$ORDER" | tr '\n' ' ')"
    # matrix up in bootstrap mode, the recorded token asked about (and found wanting), the bot registered,
    # matrix recreated with the mode unset
    [[ "$seq" == "compose bootstrap=1 whoami bootstrap compose bootstrap=unset "* ]] || { echo "order: ${seq}"; return 1; }
    grep -q 'compose bootstrap=1 :: .*up -d matrix' "$ORDER"
    grep -q 'compose bootstrap=unset :: .*up -d --force-recreate matrix' "$ORDER"
    # gremion-ui last, in the ACTIVE colour's project, force-recreated
    grep '^compose bootstrap=' "$ORDER" | tail -n 1 | grep -q 'app-blue.env up -d --force-recreate gremion-ui'
    # the provider is registered before gremion-ui is recreated
    local p u
    p="$(grep -n 'occ provider-set' "$ORDER" | head -1 | cut -d: -f1)"
    u="$(grep -n 'force-recreate gremion-ui' "$ORDER" | head -1 | cut -d: -f1)"
    [ "$p" -lt "$u" ]
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
}

@test "wire: the realm's issuer and fetch URL, the messaging profile (once) and the synapse client secret (0600) are on disk" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local st="${GREMION_ROOT}/etc/env/state.env"
    [ "$(sed -n 's/^SYNAPSE_KEYCLOAK_ISSUER_URL=//p' "$st")" = "https://pilot.guard.example.org/auth/realms/${SLUG}" ]
    [ "$(sed -n 's/^SYNAPSE_KEYCLOAK_FETCH_URL=//p' "$st")" = "https://pilot.guard.example.org/auth/realms/${SLUG}" ]
    [ "$(sed -n 's/^COMPOSE_PROFILES=//p' "$st")" = "production,calendar,collabora,content,newsletter,nextcloud,video,messaging" ]
    local f="${GREMION_ROOT}/etc/secrets/synapse/oidc_client_secret"
    [ -s "$f" ]
    [ "$(cat "$f")" = "$SYN_SECRET" ]
    if fs_carries_modes "${GREMION_ROOT}/etc/secrets"; then
        [ "$(stat -c %a "$f")" = 600 ]
        [ "$(stat -c %a "${GREMION_ROOT}/etc/secrets/synapse")" = 700 ]
    fi
}

@test "wire: the bot's real token replaces the placeholder in state.env and BOTH colours, and is on no argv and no output line" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local f
    for f in state.env app-blue.env app-green.env; do
        [ "$(sed -n 's/^SYNAPSE_ADMIN_TOKEN=//p' "${GREMION_ROOT}/etc/env/${f}")" = "$TOKEN" ] || { echo "${f}: token not recorded"; return 1; }
    done
    ! grep -qF -- "$TOKEN" "$SHIM_LOG" || { echo "the token reached an argv"; return 1; }
    ! grep -qF -- "$TOKEN" <<< "$output" || { echo "the token reached the output"; return 1; }
    ! grep -qF -- "$SYN_SECRET" "$SHIM_LOG" || { echo "the synapse client secret reached an argv"; return 1; }
    ! grep -qF -- "$NC_SECRET" "$SHIM_LOG" || { echo "the nextcloud client secret reached an argv"; return 1; }
    ! grep -qF -- "$NC_SECRET" <<< "$output"
}

@test "wire: the Nextcloud provider is registered with the secret by NAME (docker exec -e), check-bearer and the public discovery URI" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local call
    call="$(grep '^docker .*user_oidc:provider Keycloak' "$SHIM_LOG" | grep -- '--clientid' | head -1)"
    [[ "$call" == *"exec -u www-data -e NEXTCLOUD_OIDC_CLIENT_SECRET c-nextcloud"* ]] || { echo "$call"; return 1; }
    [[ "$call" == *'--clientsecret="$NEXTCLOUD_OIDC_CLIENT_SECRET"'* ]] || { echo "$call"; return 1; }
    [[ "$call" == *"--discoveryuri=https://pilot.guard.example.org/auth/realms/${SLUG}/.well-known/openid-configuration"* ]]
    [[ "$call" == *"--check-bearer=1"* && "$call" == *"--bearer-provisioning=1"* && "$call" == *"--unique-uid=0"* ]]
    # activate-config runs, and the callback URL that it resets is put back
    grep -q 'occ activate-config' "$ORDER"
    grep -q 'config:app:set richdocuments wopi_callback_url' "$SHIM_LOG"
}

@test "wire is idempotent: a token already recorded and verified skips the bot bootstrap, the profile is not appended twice, the ui is recreated again" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    : > "${GREMION_ROOT}/token-recorded"
    : > "$ORDER"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    ! grep -q '^bootstrap$' "$ORDER" || { echo "the bot was bootstrapped again"; return 1; }
    grep -q '^whoami$' "$ORDER"
    # the bearer header reaches curl over its stdin config, never as an argument inside the container
    local who
    who="$(grep '^docker .*whoami' "$SHIM_LOG" | tail -n 1)"
    [[ "$who" == *"-K -"* ]] || { echo "$who"; return 1; }
    [[ "$who" != *"-H "* ]] || { echo "$who"; return 1; }
    [ "$(sed -n 's/^COMPOSE_PROFILES=//p' "${GREMION_ROOT}/etc/env/state.env")" = "production,calendar,collabora,content,newsletter,nextcloud,video,messaging" ]
    [ "$(grep -c '^COMPOSE_PROFILES=' "${GREMION_ROOT}/etc/env/state.env")" = 1 ]
    grep -q 'force-recreate gremion-ui' "$ORDER"
}

@test "a failed bot bootstrap stops the wire (exit 1): no token is recorded and gremion-ui is not recreated" {
    : > "${GREMION_ROOT}/bootstrap-fails"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"bootstrap"* ]]
    [ "$(sed -n 's/^SYNAPSE_ADMIN_TOKEN=//p' "${GREMION_ROOT}/etc/env/state.env")" = "placeholder-not-the-token" ]
    ! grep -q 'force-recreate gremion-ui' "$ORDER"
}

@test "a failed bot bootstrap shows the bootstrap's own error and closes the shared-secret registration again (matrix recreated without bootstrap mode on the way out)" {
    : > "${GREMION_ROOT}/bootstrap-fails"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"homeserver database unreachable"* ]] || { echo "the cause was discarded: ${output}"; return 1; }
    # the last compose call is the recreate without the mode, after the failed bootstrap
    local last
    last="$(grep '^compose bootstrap=' "$ORDER" | tail -n 1)"
    [[ "$last" == "compose bootstrap=unset :: "*"up -d --force-recreate matrix" ]] || { echo "last compose call: ${last}"; return 1; }
    ! grep -q 'force-recreate gremion-ui' "$ORDER"
}

@test "a successful wire does not recreate matrix a third time (the exit guard is disarmed once the mode is off)" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(grep -c 'force-recreate matrix' "$ORDER")" = 1 ]
}

@test "an EDGE_HTTPS_PORT other than 443 is honoured by every edge request (--resolve and the URL carry the port)" {
    sed -i 's/^EDGE_HTTPS_PORT=.*/EDGE_HTTPS_PORT=8443/' "${GREMION_ROOT}/etc/env/state.env"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local calls
    calls="$(grep '^curl ' "$SHIM_LOG" | grep -- '--resolve')"
    [ -n "$calls" ]
    ! grep -vE -- '--resolve pilot\.guard\.example\.org:8443:|--resolve guard\.example\.org:8443:' <<< "$calls" || { echo "a request without the pinned port"; return 1; }
    ! grep -E 'https://(pilot\.)?guard\.example\.org/' <<< "$calls" || { echo "a URL without the port: ${calls}"; return 1; }
}

# The post-conditions are read back from the running stack; each failure is its own named exit 1.
@test "a login flow list without the JWT arm fails the wire naming it (a failed key fetch boots Synapse without it)" {
    : > "${GREMION_ROOT}/no-jwt"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"org.matrix.login.jwt"* ]]
}

@test "a Nextcloud without Polls enabled (the hooks end in a warning) fails the wire naming the app" {
    : > "${GREMION_ROOT}/polls-missing"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"polls"* ]]
}

@test "a Nextcloud app that is disabled (installed before) fails the wire naming the app and align-apps" {
    : > "${GREMION_ROOT}/polls-disabled"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"polls"* ]]
    [[ "$output" == *"align-apps"* ]]
}

@test "a Nextcloud app at another version than the image pins fails the wire naming the app, both versions and what to do" {
    : > "${GREMION_ROOT}/polls-drift"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"polls"* ]]
    [[ "$output" == *"8.1.0"* ]]
    [[ "$output" == *"8.0.1"* ]]
    ! grep -q 'force-recreate gremion-ui' "$ORDER"
}

@test "a Nextcloud image that carries no pin file fails the wire naming the file (an image from before the pins is not accepted silently)" {
    : > "${GREMION_ROOT}/pins-unreadable"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"nextcloud-apps.lock"* ]]
    ! grep -q 'force-recreate gremion-ui' "$ORDER"
}

@test "a Nextcloud whose four apps sit at the pinned versions passes the pin check: the lock is read once, after the app list" {
    wire
    [ "$status" -eq 0 ]
    [ "$(grep -c '^occ pins-read$' "$ORDER")" -eq 1 ]
}

@test "a Nextcloud whose richdocuments public_wopi_url is unset fails the wire naming the key (the install hook's occ calls are not guaranteed)" {
    : > "${GREMION_ROOT}/wopi-missing"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"public_wopi_url"* ]]
    ! grep -q 'force-recreate gremion-ui' "$ORDER"
}

@test "a provider read back without bearer validation fails the wire" {
    : > "${GREMION_ROOT}/bearer-off"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"checkBearer"* || "$output" == *"bearer"* ]]
}

@test "a gremion-ui that still holds the placeholder token after the recreate fails the wire (the env is read from the running container)" {
    : > "${GREMION_ROOT}/ui-stale-token"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"SYNAPSE_ADMIN_TOKEN"* ]]
}

@test "the program never passes -e NAME=value, --env-file contents or a secret value on a docker argv" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    ! grep -E '^docker .* -e [A-Z_]+=' "$SHIM_LOG" || { echo "a value-carrying -e"; return 1; }
    # every -e names a variable and nothing else (the value travels in the client's environment)
    local names
    names="$(grep -oE '^docker exec .*' "$SHIM_LOG" | grep -oE ' -e [A-Z_]+' | sort -u | tr -d '\n')"
    [ "$names" = " -e NEXTCLOUD_OIDC_CLIENT_SECRET -e SYNAPSE_ADMIN_TOKEN" ] || { echo "-e names: ${names}"; return 1; }
    # no env file content is dumped: nothing runs `env`, `printenv` without a name, or cats an env file through docker
    ! grep -E '^docker exec [^ ]+ (env|printenv)$' "$SHIM_LOG" || { echo "an unnamed environment dump"; return 1; }
}

# The calendar leaf pushes each customer's events to one CalDAV collection of the shared account and
# cannot create it: wire does, by occ, from the template the RUNNING leaf carries.
@test "wire: the customer's CalDAV collection is created by occ for the shared user from the leaf's template, after the provider and before gremion-ui, and read back" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    grep -q "^docker exec -u www-data c-nextcloud php occ dav:create-calendar admin gremion-${SLUG}\$" "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    local p c u
    p="$(grep -n 'occ provider-set' "$ORDER" | head -1 | cut -d: -f1)"
    c="$(grep -n 'occ create-calendar' "$ORDER" | head -1 | cut -d: -f1)"
    u="$(grep -n 'force-recreate gremion-ui' "$ORDER" | head -1 | cut -d: -f1)"
    [ -n "$p" ] && [ -n "$c" ] && [ -n "$u" ] || { echo "missing step: p=${p} c=${c} u=${u}"; return 1; }
    [ "$p" -lt "$c" ] || { echo "created before the provider: p=${p} c=${c}"; return 1; }
    [ "$c" -lt "$u" ] || { echo "created after gremion-ui was recreated: c=${c} u=${u}"; return 1; }
    # listed before it is created and again to read it back
    [ "$(grep -c 'occ list-calendars' "$ORDER")" = 2 ]
    [[ "$output" == *"CalDAV collection gremion-${SLUG} of admin exists"* ]]
}

@test "wire: a CalDAV collection that already exists is not created again" {
    : > "${GREMION_ROOT}/caldav-exists"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    ! grep -q 'occ create-calendar' "$ORDER" || { echo "created again"; return 1; }
    [ "$(grep -c 'occ list-calendars' "$ORDER")" = 1 ]
}

@test "wire: a calendar leaf without a CALDAV_CALENDAR_TEMPLATE fails the wire before gremion-ui is recreated (its drain would refuse every customer)" {
    : > "${GREMION_ROOT}/no-caldav-template"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"CALDAV_CALENDAR_TEMPLATE"* ]]
    ! grep -q 'occ create-calendar' "$ORDER" || { echo "a collection was created without a template"; return 1; }
    ! grep -q 'force-recreate gremion-ui' "$ORDER"
}

@test "wire: a failed collection creation fails the wire before gremion-ui is recreated" {
    : > "${GREMION_ROOT}/caldav-create-fails"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"dav:create-calendar"* ]]
    ! grep -q 'force-recreate gremion-ui' "$ORDER"
}

@test "wire: without a running calendar leaf (profile off) no collection is created and the wire still succeeds, saying so" {
    : > "${GREMION_ROOT}/no-calendar-leaf"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    ! grep -q 'occ create-calendar' "$ORDER" || { echo "a collection was created with the profile off"; return 1; }
    [[ "$output" == *"no calendar-service runs"* ]]
}

@test "wire takes the host lock: while another host operation holds it the wire is busy (exit 3) and nothing is written or started" {
    hold_host_lock 20
    wire
    [ "$status" -eq 3 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"busy: another host operation is running"* ]]
    [ -z "$(sed -n 's/^SYNAPSE_KEYCLOAK_ISSUER_URL=//p' "${GREMION_ROOT}/etc/env/state.env")" ]
    ! grep -q compose "$ORDER"
}

@test "wire run as root (sudo) hands every env file it rewrites and the synapse secret directory and file back to their owners" {
    shim id 'echo 0'
    shim chown 'exit 0'
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local f owner
    for f in "${GREMION_ROOT}/etc/env/state.env" "${GREMION_ROOT}/etc/env/app-blue.env" "${GREMION_ROOT}/etc/env/app-green.env"; do
        grep '^chown ' "$SHIM_LOG" | grep -qF -- " ${f}" || { echo "not handed back: ${f}"; return 1; }
    done
    owner="$(stat -c '%u:%g' "${GREMION_ROOT}/etc/secrets")"
    grep -qF -- "chown ${owner} ${GREMION_ROOT}/etc/secrets/synapse" "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    grep -qF -- "chown ${owner} ${GREMION_ROOT}/etc/secrets/synapse/oidc_client_secret" "$SHIM_LOG"
}

# ---------------------------------------------------------------------------
# Step 6c: the customer's mail login. Active only when MAIL_TRANSPORT=relay: the relay password is
# copied where gremion-ui mounts the tenant secrets, the tenant row's domain_profile gets its smtp
# entry (MERGED: the keys it already holds stay) and the tenant's config.json is marked configured.
# ---------------------------------------------------------------------------

# relay_mail [user] -- a relay-mode mail.env, the relay password file the ref names (0600)
relay_mail() {
    local user="${1-relay-login@example.org}"
    cat > "${GREMION_ROOT}/etc/env/mail.env" <<ENV
STACK=guardstack
MAIL_TRANSPORT=relay
RELAY_SMTP_HOST=relay.example.org
RELAY_SMTP_PORT=587
RELAY_SMTP_USER=${user}
RELAY_SMTP_PASSWORD_REF=secret:mail/relay-password
RELAY_FROM_DOMAIN=mail.example.org
PLATFORM_DOMAIN=platform.guard.example.org
ENV
    mkdir -p "${GREMION_ROOT}/etc/secrets/mail"
    printf '%s\n' "$RELAY_PW" > "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    chmod 600 "${GREMION_ROOT}/etc/secrets/mail/relay-password"
}

@test "wire with MAIL_TRANSPORT=relay: the relay password is copied (0600) to the tenant secrets directory and is on no argv and no output line" {
    relay_mail
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local f="${GREMION_ROOT}/tenant-secrets/relay-smtp-password"
    [ -s "$f" ] || { echo "no password file at ${f}"; return 1; }
    [[ "$output" == *"password file copied (0600) and read back from gremion-ui"* ]] || { echo "$output"; return 1; }
    [ "$(cat "$f")" = "$RELAY_PW" ] || { echo "the copy differs from the source"; return 1; }
    if fs_carries_modes "${GREMION_ROOT}/tenant-secrets"; then
        [ "$(stat -c %a "$f")" = 600 ]
    fi
    ! grep -qF -- "$RELAY_PW" "$SHIM_LOG" || { echo "the relay password reached an argv"; return 1; }
    ! grep -qF -- "$RELAY_PW" <<< "$output" || { echo "the relay password reached the output"; return 1; }
    ! grep -qF -- "$RELAY_PW" "${GREMION_ROOT}/psql-sql.log" || { echo "the relay password reached the SQL"; return 1; }
}

@test "wire with MAIL_TRANSPORT=relay: domain_profile gets its smtp entry MERGED (residencyZone stays), the values come from mail.env and the password is never read" {
    relay_mail
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local row="${GREMION_ROOT}/tenant-row.json"
    jq -e '.residencyZone == "eu"' "$row" >/dev/null || { echo "residencyZone was dropped: $(cat "$row")"; return 1; }
    jq -e '.smtp == {host:"relay.example.org", port:587, from:"\"Gremion\" <no-reply@mail.example.org>", user:"relay-login@example.org", passwordRef:"file:/run/secrets/tenants/relay-smtp-password"}' "$row" >/dev/null \
        || { echo "smtp entry: $(cat "$row")"; return 1; }
    # the statement merges into the column (||) and never replaces it, and carries no value inline
    local sql="${GREMION_ROOT}/psql-sql.log"
    grep -qE 'domain_profile *= *domain_profile *\|\|' "$sql" || { cat "$sql"; return 1; }
    grep -q "WHERE slug = :'slug'" "$sql"
    ! grep -qF 'relay.example.org' "$sql" || { echo "a value is inlined in the SQL"; return 1; }
    # it runs in the control database, as the state project's postgres user, with every value as a psql variable
    local call
    call="$(grep '^docker exec -i c-pg psql' "$SHIM_LOG" | grep -- 'v host=' | head -1)"
    [[ "$call" == *"-U gremion_pg -d control"* ]] || { echo "$call"; return 1; }
    [[ "$call" == *"-v slug=${SLUG}"* && "$call" == *"-v host=relay.example.org"* && "$call" == *"-v port=587"* ]] || { echo "$call"; return 1; }
    ! grep -qF -- "$RELAY_PW" <<< "$call"
}

@test "wire with MAIL_TRANSPORT=relay: the tenant config.json is marked smtp.configured with host, port and from_address, by names in the environment, before gremion-ui is recreated" {
    relay_mail
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    jq -e '.smtp.configured == true and .smtp.host == "relay.example.org" and .smtp.port == 587 and .smtp.from_address == "no-reply@mail.example.org" and .setup_complete == true' "${GREMION_ROOT}/ui-config.json" >/dev/null \
        || { cat "${GREMION_ROOT}/ui-config.json"; return 1; }
    # written inside the container that owns the volume: tmp file, then rename, owner kept
    grep -q 'renameSync' "${GREMION_ROOT}/ui-config-js.log"
    grep -q 'chownSync' "${GREMION_ROOT}/ui-config-js.log"
    local call
    call="$(grep '^docker exec -i .*c-ui node -' "$SHIM_LOG" | head -1)"
    [[ "$call" == *"-e WIRE_SLUG"* && "$call" == *"-e WIRE_SMTP_HOST"* && "$call" == *"-e WIRE_SMTP_PORT"* && "$call" == *"-e WIRE_SMTP_FROM"* ]] || { echo "$call"; return 1; }
    ! grep -E '^docker .* -e [A-Z_]+=' "$SHIM_LOG" || { echo "a value-carrying -e"; return 1; }
    # row, then config, then the recreate that makes a separate restart unnecessary
    local r c u
    r="$(grep -n '^psql-update$' "$ORDER" | head -1 | cut -d: -f1)"
    c="$(grep -n '^ui-config$' "$ORDER" | head -1 | cut -d: -f1)"
    u="$(grep -n 'force-recreate gremion-ui' "$ORDER" | head -1 | cut -d: -f1)"
    [ -n "$r" ] && [ -n "$c" ] && [ -n "$u" ] || { echo "missing step: r=${r} c=${c} u=${u}"; return 1; }
    [ "$r" -lt "$u" ] && [ "$c" -lt "$u" ] || { echo "after the recreate: r=${r} c=${c} u=${u}"; return 1; }
    [[ "$output" == *"mail login"* ]]
}

@test "wire with MAIL_TRANSPORT=relay is idempotent and re-copies a rotated password on every run; the row keeps one smtp entry and the other keys" {
    relay_mail
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    printf '%s\n' 'rotated-relay-password-3456' > "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    chmod 600 "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    : > "$ORDER"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(cat "${GREMION_ROOT}/tenant-secrets/relay-smtp-password")" = 'rotated-relay-password-3456' ]
    jq -e '.residencyZone == "eu" and (.smtp | keys) == ["from","host","passwordRef","port","user"]' "${GREMION_ROOT}/tenant-row.json" >/dev/null \
        || { cat "${GREMION_ROOT}/tenant-row.json"; return 1; }
    [ "$(grep -c '^psql-update$' "$ORDER")" = 1 ]
}

@test "wire with a relay that has no login (RELAY_SMTP_USER empty, an address-allow-listed relay): no password is copied and the smtp entry has no user and no passwordRef" {
    relay_mail ""
    rm -f "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/tenant-secrets/relay-smtp-password" ]
    # the evidence line names no password check that did not run
    [[ "$output" == *"no login (allow-listed relay), no password file"* ]] || { echo "$output"; return 1; }
    if [[ "$output" == *"read back from gremion-ui"* ]]; then echo "the line claims a password read-back on a relay with no login"; return 1; fi
    jq -e '.residencyZone == "eu" and .smtp == {host:"relay.example.org", port:587, from:"\"Gremion\" <no-reply@mail.example.org>"}' "${GREMION_ROOT}/tenant-row.json" >/dev/null \
        || { cat "${GREMION_ROOT}/tenant-row.json"; return 1; }
    jq -e '.smtp.configured == true' "${GREMION_ROOT}/ui-config.json" >/dev/null
}

@test "wire under another transport (stalwart) does nothing for the mail login: no password file, no SQL, no config write, and it says so" {
    relay_mail
    sed -i 's/^MAIL_TRANSPORT=.*/MAIL_TRANSPORT=stalwart/' "${GREMION_ROOT}/etc/env/mail.env"
    local cfg_before
    cfg_before="$(cksum < "${GREMION_ROOT}/ui-config.json")"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/tenant-secrets/relay-smtp-password" ]
    # the wire's own registry steps (the wired marker, the kernel database name) run under every transport; the MAIL
    # LOGIN's statements (the smtp merge into domain_profile) do not
    if grep -q "jsonb_build_object('smtp'" "${GREMION_ROOT}/psql-sql.log" 2>/dev/null; then echo "the smtp entry was written under stalwart"; return 1; fi
    # `!` in the middle of a test cannot fail it (errexit ignores a negated pipeline): each carries its own return
    if grep -q '^ui-config$' "$ORDER"; then echo "the config.json was written under stalwart"; return 1; fi
    if grep -q '^psql-update$' "$ORDER"; then echo "the tenant row's smtp was written under stalwart"; return 1; fi
    [ "$(cksum < "${GREMION_ROOT}/ui-config.json")" = "$cfg_before" ] || { echo "config.json changed under stalwart: $(cat "${GREMION_ROOT}/ui-config.json")"; return 1; }
    [ "$(jq -c 'del(.servicesWiredAt)' "${GREMION_ROOT}/tenant-row.json")" = '{"residencyZone":"eu"}' ]
    [[ "$output" == *"MAIL_TRANSPORT=stalwart"* ]] || { echo "$output"; return 1; }
}

@test "wire with a relay password file that is absent, empty or not owner-only refuses before anything is written (exit 2)" {
    relay_mail
    rm -f "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    wire
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"relay-password"* ]]
    : > "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    chmod 600 "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    wire
    [ "$status" -eq 2 ] || { echo "empty file: status=$status $output"; return 1; }
    printf '%s\n' "$RELAY_PW" > "${GREMION_ROOT}/etc/secrets/mail/relay-password"
    if fs_carries_modes "${GREMION_ROOT}/etc/secrets/mail"; then
        chmod 644 "${GREMION_ROOT}/etc/secrets/mail/relay-password"
        wire
        [ "$status" -eq 2 ] || { echo "mode 644: status=$status $output"; return 1; }
        [[ "$output" == *"600"* ]]
    fi
    # nothing was written or started by any of the refusals
    [ -z "$(sed -n 's/^SYNAPSE_KEYCLOAK_ISSUER_URL=//p' "${GREMION_ROOT}/etc/env/state.env")" ]
    [ ! -e "${GREMION_ROOT}/tenant-secrets/relay-smtp-password" ]
    ! grep -q compose "$ORDER"
}

@test "wire with a relay and no tenant row for the slug fails (exit 1) before gremion-ui is recreated" {
    relay_mail
    : > "${GREMION_ROOT}/no-tenant-row"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"tenant"* ]]
    if grep -q 'force-recreate gremion-ui' "$ORDER"; then echo "gremion-ui was recreated after a missing tenant row"; return 1; fi
    if grep -q '^ui-config$' "$ORDER"; then echo "the config.json was written after a missing tenant row"; return 1; fi
}

@test "wire with a relay whose config.json write fails (exit 1) names the cause and does not recreate gremion-ui" {
    relay_mail
    : > "${GREMION_ROOT}/config-write-fails"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"config.json"* ]]
    if grep -q 'force-recreate gremion-ui' "$ORDER"; then echo "gremion-ui was recreated after the config write failed"; return 1; fi
}

@test "wire with a relay whose password file is not visible inside gremion-ui fails the wire (the bind mount is read back from the running container)" {
    relay_mail
    : > "${GREMION_ROOT}/relay-pw-invisible"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"relay-smtp-password"* ]]
}

@test "wire with a relay whose password file is visible before the recreate but not inside the RECREATED gremion-ui fails the wire at the read-back after step 7" {
    relay_mail
    : > "${GREMION_ROOT}/relay-pw-invisible-after-recreate"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"relay-smtp-password"* ]] || { echo "$output"; return 1; }
    # the failure came AFTER the recreate: that is the read-back of the new container, not the early one
    grep -q 'force-recreate gremion-ui' "$ORDER" || { echo "gremion-ui was not recreated before the failure"; return 1; }
}

@test "wire with a relay password file owned by another user than the deploy user refuses before anything is written (exit 2)" {
    relay_mail
    local src="${GREMION_ROOT}/etc/secrets/mail/relay-password" real_stat
    real_stat="$(command -v stat)"
    # report another owner for the password file only; every other stat answers as it is
    shim stat "if [ \"\$1\" = '-c' ] && [ \"\$2\" = '%u' ] && [ \"\$3\" = '${src}' ]; then echo 4242; exit 0; fi
exec ${real_stat} \"\$@\""
    wire
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"not owned by the deploy user"* ]] || { echo "$output"; return 1; }
    [ ! -e "${GREMION_ROOT}/tenant-secrets/relay-smtp-password" ]
    [ ! -e "${GREMION_ROOT}/psql-sql.log" ] || { echo "SQL ran after the refusal"; return 1; }
    if grep -q compose "$ORDER"; then echo "something was started after the refusal"; return 1; fi
}

# ---------------------------------------------------------------------------
# Step 8: the creation order. A vertical seeded BEFORE the wire leaves every unit's chat room failed (the app
# had no bot token yet), and the app's own retry backs off for up to an hour and gives up after a day. So the
# wire, once matrix is ready and gremion-ui carries the token, puts every failed ledger row of the customer
# back to due and waits for the app's provisioning worker to retry them, and reports how many it repaired.
# It also marks the customer as wired in the registry row, which is what the control panel reads to warn
# about the wrong order. The ledger and the worker are played by ledger-sim.sh (see ledger_sim above).
# ---------------------------------------------------------------------------

@test "wire: failed unit resources are retried AFTER gremion-ui is recreated with the token, and the count of repaired units is reported" {
    set_ledger u1:failed u1:failed u2:failed u3:ok
    : > "${GREMION_ROOT}/worker-heals"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    # the post-condition is the ledger: every row is ok, the one that was ok is untouched
    [ "$(jq '[.[] | select(.status != "ok")] | length' "${GREMION_ROOT}/ledger.json")" = 0 ] || { cat "${GREMION_ROOT}/ledger.json"; return 1; }
    [ "$(jq '[.[] | select(.reset == true)] | length' "${GREMION_ROOT}/ledger.json")" = 3 ]
    [ "$(jq -r '.[] | select(.unit == "u3") | .reset // false' "${GREMION_ROOT}/ledger.json")" = false ]
    [[ "$output" == *"2 of 2 org units repaired"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"3 of 3 resources"* ]] || { echo "$output"; return 1; }
    # order: matrix out of bootstrap mode, gremion-ui recreated, THEN the retry; the wire still ends ok
    local m u r
    m="$(grep -n 'compose bootstrap=unset :: .*force-recreate matrix' "$ORDER" | head -1 | cut -d: -f1)"
    u="$(grep -n 'force-recreate gremion-ui' "$ORDER" | head -1 | cut -d: -f1)"
    r="$(grep -n '^prov-reset$' "$ORDER" | head -1 | cut -d: -f1)"
    [ -n "$m" ] && [ -n "$u" ] && [ -n "$r" ] || { echo "missing step: m=${m} u=${u} r=${r}"; return 1; }
    [ "$m" -lt "$u" ] && [ "$u" -lt "$r" ] || { echo "order: matrix=${m} ui=${u} retry=${r}"; return 1; }
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
}

@test "wire: the retry runs in the customer's own kernel database as the state project's postgres user, touches only failed rows and carries no value inline" {
    set_ledger u1:failed
    : > "${GREMION_ROOT}/worker-heals"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local call sql="${GREMION_ROOT}/psql-sql.log"
    call="$(grep '^docker exec -i c-pg psql' "$SHIM_LOG" | grep -- '-d t_0123456789abcdef0123456789abcdef__kernel' | head -1)"
    [[ "$call" == *"-U gremion_pg"* ]] || { echo "no psql call in the customer's kernel database: $(grep psql "$SHIM_LOG")"; return 1; }
    grep -q "UPDATE provisioning_resources" "$sql" || { cat "$sql"; return 1; }
    grep -qE "WHERE status = 'failed'" "$sql" || { echo "the reset is not limited to failed rows"; return 1; }
    # a ledger row is retried by going back to pending and due now, with its backoff and give-up clock cleared
    grep -q "next_attempt_at = NULL" "$sql"
    grep -q "first_failed_at = NULL" "$sql"
}

@test "wire: rows that fail again after the retry are reported as still failing (exit 0: the wiring itself is done), with the count and the way on" {
    set_ledger u1:failed u2:failed
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"0 of 2 org units repaired"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"2 resources are still failing"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
}

@test "wire: rows the worker has not reached within the wait stay due and are reported as pending, never as repaired" {
    set_ledger u1:failed
    : > "${GREMION_ROOT}/worker-stuck"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"0 of 1 org units repaired"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"1 resource is still pending"* ]] || { echo "$output"; return 1; }
    # it waited, polling, and then stopped
    [ "$(grep -c '^prov-poll$' "$ORDER")" -ge 2 ]
}

@test "wire: the normal order is unaffected: with nothing failed the retry step touches no row, says so, and the wire ends ok" {
    set_ledger u1:ok u2:ok
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"no failed unit resource to retry"* ]] || { echo "$output"; return 1; }
    [ "$(jq '[.[] | select(.status != "ok")] | length' "${GREMION_ROOT}/ledger.json")" = 0 ]
    if grep -q '^prov-poll$' "$ORDER"; then echo "it waited for a worker with nothing to retry"; return 1; fi
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
}

@test "wire: a customer with no ledger rows at all (nothing seeded yet, the normal order) wires, says so and is marked wired" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"no failed unit resource to retry"* ]] || { echo "$output"; return 1; }
    jq -e '.servicesWiredAt != null' "${GREMION_ROOT}/tenant-row.json" >/dev/null || { cat "${GREMION_ROOT}/tenant-row.json"; return 1; }
}

@test "wire: the registry row is marked wired (the control panel reads it), merged into domain_profile: the keys it holds stay, and it is idempotent" {
    relay_mail
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    jq -e '.residencyZone == "eu" and (.servicesWiredAt | type) == "string" and (.smtp | type) == "object"' "${GREMION_ROOT}/tenant-row.json" >/dev/null \
        || { cat "${GREMION_ROOT}/tenant-row.json"; return 1; }
    grep -qE "domain_profile *= *domain_profile *\|\| *jsonb_build_object\('servicesWiredAt'" "${GREMION_ROOT}/psql-sql.log" || { cat "${GREMION_ROOT}/psql-sql.log"; return 1; }
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(jq 'keys | length' "${GREMION_ROOT}/tenant-row.json")" = 3 ]
}

@test "wire: the marker is written once the wire has worked: a wire that fails before the end leaves the row unmarked" {
    : > "${GREMION_ROOT}/ui-stale-token"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [ "$(jq -c . "${GREMION_ROOT}/tenant-row.json")" = '{"residencyZone":"eu"}' ] || { cat "${GREMION_ROOT}/tenant-row.json"; return 1; }
    if grep -q '^prov-reset$' "$ORDER"; then echo "failed units were retried by a wire that did not finish"; return 1; fi
}

@test "wire: a registry without a row for the customer skips the marker and the retry with a warning, and does not fail the wire" {
    : > "${GREMION_ROOT}/no-tenant-row"
    set_ledger u1:failed
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"no registry row"* ]] || { echo "$output"; return 1; }
    [ "$(jq -r '.[0].status' "${GREMION_ROOT}/ledger.json")" = failed ]
}

# ---------------------------------------------------------------------------
# a customer on a SECONDARY host (SECONDARY_TENANT_HOSTS) is core-only: wire takes its own branch for it
# (provider, CalDAV collection, mail login) and leaves the shared Synapse, the primary customer's Nextcloud
# provider and every env file alone; a host that is neither the customer host nor listed is refused
# ---------------------------------------------------------------------------

# nothing_started_or_written -- what a refusing wire leaves behind: no docker call that changes anything,
# no key in state.env, no secret copy, no tenant row change
nothing_started_or_written() {
    [ ! -s "$ORDER" ] || { echo "the wire did something: $(cat "$ORDER")"; return 1; }
    [ -z "$(sed -n 's/^SYNAPSE_KEYCLOAK_ISSUER_URL=//p' "${GREMION_ROOT}/etc/env/state.env")" ] || return 1
    [ -z "$(sed -n 's/^SYNAPSE_KEYCLOAK_FETCH_URL=//p' "${GREMION_ROOT}/etc/env/state.env")" ] || return 1
    [ "$(sed -n 's/^SYNAPSE_ADMIN_TOKEN=//p' "${GREMION_ROOT}/etc/env/state.env")" = placeholder-not-the-token ] || return 1
    [ ! -e "${GREMION_ROOT}/etc/secrets/synapse" ] || return 1
    [ ! -e "${GREMION_ROOT}/tenant-secrets/relay-smtp-password" ] || return 1
    [ "$(jq -c . "${GREMION_ROOT}/tenant-row.json")" = '{"residencyZone":"eu"}' ] || return 1
    # the one thing the program may have done is READ the registered host
    [ -s "${GREMION_ROOT}/host-query.log" ] || { echo "the registered host was never read"; return 1; }
}

@test "wire refuses a customer whose registered host is neither PILOT_TENANT_HOST nor listed in SECONDARY_TENANT_HOSTS, before it writes or starts anything, and says why" {
    printf 'canary.example.test' > "${GREMION_ROOT}/registered-host"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"core-only"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"canary.example.test"* && "$output" == *"pilot.guard.example.org"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"chat and file services stay bound to the primary customer"* ]] || { echo "$output"; return 1; }
    nothing_started_or_written
    grep -q 'is_primary' "${GREMION_ROOT}/host-query.log" || { cat "${GREMION_ROOT}/host-query.log"; return 1; }
}

@test "wire: the secondary-host refusal comes before the secret-file checks (the message is the core-only one, not 'secret absent')" {
    printf 'canary.example.test' > "${GREMION_ROOT}/registered-host"
    rm -f "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_synapse" "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_nextcloud"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"core-only"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"client secret is absent"* ]] || { echo "$output"; return 1; }
}

@test "wire fails closed: a customer row without a primary host, and a registry that cannot be read, each refuse before anything is written" {
    : > "${GREMION_ROOT}/registered-host"
    wire
    [ "$status" -eq 1 ] || { echo "empty host: status=$status $output"; return 1; }
    [[ "$output" == *"no registered host"* ]] || { echo "$output"; return 1; }
    nothing_started_or_written
    rm -f "${GREMION_ROOT}/registered-host"
    : > "${GREMION_ROOT}/psql-fails"
    wire
    [ "$status" -eq 1 ] || { echo "unreadable registry: status=$status $output"; return 1; }
    nothing_started_or_written
}

@test "wire: a customer registered on PILOT_TENANT_HOST is wired as before (the guard reads the host and lets the primary through)" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ -s "${GREMION_ROOT}/host-query.log" ] || { echo "the registered host was not read"; return 1; }
    grep -q 'compose bootstrap=1 :: .*up -d matrix' "$ORDER"
}

# ---------------------------------------------------------------------------
# the SECONDARY branch
# ---------------------------------------------------------------------------

# secondary_customer -- the install lists canary.example.test as a secondary host and the customer is
# registered on it. The primary customer was wired before: its realm, its bot token and its profiles are in the
# env files, which are copied aside so that "left alone" is a comparison of the files, not a guess.
secondary_customer() {
    local f
    printf 'SECONDARY_TENANT_HOSTS=canary.example.test\n' >> "${GREMION_ROOT}/etc/env/state.env"
    sed -i 's#^SYNAPSE_KEYCLOAK_ISSUER_URL=.*#SYNAPSE_KEYCLOAK_ISSUER_URL=https://pilot.guard.example.org/auth/realms/primary-realm#' "${GREMION_ROOT}/etc/env/state.env"
    sed -i 's#^SYNAPSE_KEYCLOAK_FETCH_URL=.*#SYNAPSE_KEYCLOAK_FETCH_URL=https://pilot.guard.example.org/auth/realms/primary-realm#' "${GREMION_ROOT}/etc/env/state.env"
    for f in state app-blue app-green; do
        sed -i "s#^SYNAPSE_ADMIN_TOKEN=.*#SYNAPSE_ADMIN_TOKEN=${TOKEN}#" "${GREMION_ROOT}/etc/env/${f}.env"
        cp "${GREMION_ROOT}/etc/env/${f}.env" "${GREMION_ROOT}/etc/env/${f}.env.before"
    done
    printf 'canary.example.test' > "${GREMION_ROOT}/registered-host"
}

# env_files_untouched -- state.env and both app env files are byte-identical to what secondary_customer left
env_files_untouched() {
    local f
    for f in state app-blue app-green; do
        cmp "${GREMION_ROOT}/etc/env/${f}.env" "${GREMION_ROOT}/etc/env/${f}.env.before" || return 1
    done
}

@test "wire, secondary host: registers the user_oidc provider Keycloak-<slug> against the customer's OWN host, reads it back by identifier, prints its id, and creates the CalDAV collection" {
    secondary_customer
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local call
    call="$(grep "^docker .*user_oidc:provider Keycloak-${SLUG} " "$SHIM_LOG" | grep -- '--clientid' | head -1)"
    [[ "$call" == *"exec -u www-data -e NEXTCLOUD_OIDC_CLIENT_SECRET c-nextcloud"* ]] || { echo "$call"; return 1; }
    [[ "$call" == *'--clientsecret="$NEXTCLOUD_OIDC_CLIENT_SECRET"'* ]] || { echo "$call"; return 1; }
    [[ "$call" == *"--clientid=nextcloud"* ]] || { echo "$call"; return 1; }
    [[ "$call" == *"--discoveryuri=https://canary.example.test/auth/realms/${SLUG}/.well-known/openid-configuration"* ]] || { echo "$call"; return 1; }
    [[ "$call" == *"--check-bearer=1"* && "$call" == *"--bearer-provisioning=1"* ]] || { echo "$call"; return 1; }
    # a secondary customer's Nextcloud user ids are hashed with its provider id (--unique-uid=1), so an id its
    # realm signs can never be the raw id of an account of the primary customer (provider 'Keycloak', --unique-uid=0)
    [[ "$call" == *"--unique-uid=1"* ]] || { echo "$call"; return 1; }
    [[ "$call" != *"--unique-uid=0"* ]] || { echo "$call"; return 1; }
    grep -q "^docker exec -u www-data c-nextcloud php occ user_oidc:provider Keycloak-${SLUG} --output=json\$" "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    grep -q "^docker exec -u www-data c-nextcloud php occ dav:create-calendar admin gremion-${SLUG}\$" "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    # the provider is registered, then read back, before the collection is created
    local p r c
    p="$(grep -n 'occ provider-set-secondary' "$ORDER" | head -1 | cut -d: -f1)"
    r="$(grep -n 'occ provider-read-secondary' "$ORDER" | head -1 | cut -d: -f1)"
    c="$(grep -n 'occ create-calendar' "$ORDER" | head -1 | cut -d: -f1)"
    [ -n "$p" ] && [ -n "$r" ] && [ -n "$c" ] || { echo "missing step: p=${p} r=${r} c=${c}"; return 1; }
    [ "$p" -lt "$r" ] && [ "$r" -lt "$c" ] || { echo "order: p=${p} r=${r} c=${c}"; return 1; }
    [[ "$output" == *"provider Keycloak-${SLUG}"*"id 2"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
}

@test "wire, secondary host: the issuer and the discovery URI are the REGISTERED host's, never PILOT_TENANT_HOST's (the realm check and the in-container reachability check name it)" {
    secondary_customer
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local disc="https://canary.example.test/auth/realms/${SLUG}/.well-known/openid-configuration"
    grep -q "^curl .*${disc}\$" "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    grep -q "^docker exec c-nextcloud curl .*${disc}\$" "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    assert_absent "pilot\.guard\.example\.org/auth/realms/${SLUG}" "$SHIM_LOG" "the primary customer's host was asked for the secondary customer's realm"
}

@test "wire, secondary host: no matrix start or recreate, no bot, no synapse secret, state.env and both app env files byte-identical, the primary customer's provider and the office settings untouched" {
    secondary_customer
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    env_files_untouched
    [ "$(sed -n 's/^SYNAPSE_KEYCLOAK_ISSUER_URL=//p' "${GREMION_ROOT}/etc/env/state.env")" = "https://pilot.guard.example.org/auth/realms/primary-realm" ]
    [ ! -e "${GREMION_ROOT}/etc/secrets/synapse" ]
    assert_absent '^docker compose |service=matrix|/bootstrap\.sh|whoami|BOOTSTRAP_MODE|SYNAPSE_KEYCLOAK_ISSUER_URL' "$SHIM_LOG" "the shared chat service was touched"
    # the primary customer's provider is READ (its existence is the proof that the primary was wired) and never set
    assert_absent 'user_oidc:provider Keycloak( --clientid| --clientsecret| --discoveryuri| --check-bearer|$)' "$SHIM_LOG" "the primary customer's provider was set"
    grep -q "^docker exec -u www-data c-nextcloud php occ user_oidc:provider Keycloak --output=json\$" "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    assert_absent 'richdocuments:activate-config|wopi_callback_url' "$SHIM_LOG" "the install-wide office settings were rewritten"
    # the bot is not the secondary customer's business: -e names stay the provider secret's alone
    local names
    names="$(grep -oE '^docker exec .*' "$SHIM_LOG" | grep -oE ' -e [A-Z_]+' | sort -u | tr -d '\n')"
    [ "$names" = " -e NEXTCLOUD_OIDC_CLIENT_SECRET" ] || { echo "-e names: ${names}"; return 1; }
}

@test "wire, secondary host: gremion-ui is not recreated (the app re-reads the row and the config within its cache TTL), says so, and its token is read back against state.env" {
    secondary_customer
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    assert_absent 'force-recreate|up -d' "$SHIM_LOG" "a container was recreated"
    [[ "$output" == *"gremion-ui is not recreated"* && "$output" == *"no customer's app restarts"* ]] || { echo "$output"; return 1; }
    grep -q '^docker exec c-ui printenv SYNAPSE_ADMIN_TOKEN$' "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
}

@test "wire, secondary host: a running gremion-ui that carries another bot token than state.env fails the wire BEFORE the provider, the collection or the mail login is written" {
    secondary_customer
    relay_mail
    : > "${GREMION_ROOT}/ui-stale-token"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"SYNAPSE_ADMIN_TOKEN"* ]] || { echo "$output"; return 1; }
    assert_absent 'user_oidc:provider Keycloak-|dav:create-calendar' "$SHIM_LOG" "the provider or the collection was written after a failed precondition"
    [ ! -e "${GREMION_ROOT}/tenant-secrets/relay-smtp-password" ] || { echo "the mail login was written"; return 1; }
    [ "$(jq -c . "${GREMION_ROOT}/tenant-row.json")" = '{"residencyZone":"eu"}' ] || { jq . "${GREMION_ROOT}/tenant-row.json"; return 1; }
    env_files_untouched
}

@test "wire, secondary host: an install whose PRIMARY customer was never wired (no provider 'Keycloak', but the same token in state.env and in the running app) fails the wire before anything is written" {
    secondary_customer
    relay_mail
    : > "${GREMION_ROOT}/primary-provider-missing"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"primary"* && "$output" == *"Keycloak"* && "$output" == *"wire"* ]] || { echo "$output"; return 1; }
    # the read of the primary's provider is the only Nextcloud provider call; nothing of the customer's is written
    grep -q "^docker exec -u www-data c-nextcloud php occ user_oidc:provider Keycloak --output=json\$" "$SHIM_LOG" || { cat "$SHIM_LOG"; return 1; }
    assert_absent 'user_oidc:provider Keycloak-|dav:|^docker compose ' "$SHIM_LOG" "something of the secondary customer was written before the primary was found wired"
    [ ! -e "${GREMION_ROOT}/tenant-secrets/relay-smtp-password" ] || { echo "the mail login was written"; return 1; }
    [ "$(jq -c . "${GREMION_ROOT}/tenant-row.json")" = '{"residencyZone":"eu"}' ] || { jq . "${GREMION_ROOT}/tenant-row.json"; return 1; }
    env_files_untouched
    # a primary provider that reads back without checkBearer true is not a wired primary either
    rm -f "${GREMION_ROOT}/primary-provider-missing"
    : > "${GREMION_ROOT}/bearer-off"
    wire
    [ "$status" -eq 1 ] || { echo "bearer off: status=$status $output"; return 1; }
    [[ "$output" == *"primary"* ]] || { echo "$output"; return 1; }
    assert_absent 'user_oidc:provider Keycloak-|dav:' "$SHIM_LOG" "something of the secondary customer was written before the primary was found wired"
}

@test "wire, secondary host: the primary customer's provider is read BEFORE the secondary's provider is set, so Keycloak-<slug> can never take user_oidc id 1" {
    secondary_customer
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local r s
    r="$(grep -n "^docker exec -u www-data c-nextcloud php occ user_oidc:provider Keycloak --output=json\$" "$SHIM_LOG" | head -1 | cut -d: -f1)"
    s="$(grep -n "user_oidc:provider Keycloak-${SLUG} .*--clientid" "$SHIM_LOG" | head -1 | cut -d: -f1)"
    [ -n "$r" ] && [ -n "$s" ] || { echo "missing step: r=${r} s=${s}"; return 1; }
    [ "$r" -lt "$s" ] || { echo "order: read=${r} set=${s}"; return 1; }
}

@test "wire, secondary host: a provider that reads back without checkBearer true fails the wire before the collection is created" {
    secondary_customer
    : > "${GREMION_ROOT}/sec-bearer-off"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"checkBearer"* && "$output" == *"Keycloak-${SLUG}"* ]] || { echo "$output"; return 1; }
    assert_absent 'dav:create-calendar' "$SHIM_LOG" "the collection was created after a failed read-back"
}

@test "wire, secondary host: a provider that reads back with raw user ids (uniqueUid false) fails the wire before the collection is created" {
    secondary_customer
    : > "${GREMION_ROOT}/sec-uid-raw"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"Keycloak-${SLUG}"* && "$output" == *"unique-uid"* ]] || { echo "$output"; return 1; }
    assert_absent 'dav:create-calendar' "$SHIM_LOG" "the collection was created after a failed read-back"
}

@test "wire, secondary host: a provider that reads back with another discovery URI, or does not read back at all, fails the wire" {
    secondary_customer
    : > "${GREMION_ROOT}/sec-discovery-wrong"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"discovery"* ]] || { echo "$output"; return 1; }
    rm -f "${GREMION_ROOT}/sec-discovery-wrong"
    : > "${GREMION_ROOT}/sec-provider-missing"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    assert_absent 'dav:create-calendar' "$SHIM_LOG" "the collection was created after a failed read-back"
}

@test "wire, secondary host: the Nextcloud apps of the pilot are checked (a disabled one fails the wire before the collection is created)" {
    secondary_customer
    : > "${GREMION_ROOT}/polls-disabled"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"polls"* ]] || { echo "$output"; return 1; }
    assert_absent 'dav:create-calendar' "$SHIM_LOG" "the collection was created after a failed app check"
    rm -f "${GREMION_ROOT}/polls-disabled"
    : > "${GREMION_ROOT}/wopi-missing"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"public_wopi_url"* ]] || { echo "$output"; return 1; }
    assert_absent 'dav:create-calendar' "$SHIM_LOG" "the collection was created after a failed wopi check"
}

@test "wire, secondary host: the realm must answer on the customer's own host before anything is written (an issuer of another host refuses)" {
    secondary_customer
    : > "${GREMION_ROOT}/issuer-wrong"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"issuer"* ]] || { echo "$output"; return 1; }
    env_files_untouched
    assert_absent 'user_oidc:provider|dav:|^docker compose ' "$SHIM_LOG" "something was written after a failed realm check"
}

@test "wire refuses a host that is neither PILOT_TENANT_HOST nor an ENTRY of SECONDARY_TENANT_HOSTS (a suffix of one is no entry), and nothing is written" {
    secondary_customer
    printf 'other.example.test' > "${GREMION_ROOT}/registered-host"
    wire
    [ "$status" -eq 1 ] || { echo "other host: status=$status $output"; return 1; }
    [[ "$output" == *"other.example.test"* && "$output" == *"SECONDARY_TENANT_HOSTS"* && "$output" == *"core-only"* ]] || { echo "$output"; return 1; }
    printf 'example.test' > "${GREMION_ROOT}/registered-host"
    wire
    [ "$status" -eq 1 ] || { echo "suffix host: status=$status $output"; return 1; }
    env_files_untouched
    [ ! -s "$ORDER" ] || { echo "the wire did something: $(cat "$ORDER")"; return 1; }
    [ ! -e "${GREMION_ROOT}/etc/secrets/synapse" ]
    [ "$(jq -c . "${GREMION_ROOT}/tenant-row.json")" = '{"residencyZone":"eu"}' ]
    assert_absent 'user_oidc|dav:|^docker compose ' "$SHIM_LOG" "something ran after a refusal"
}

@test "wire, secondary host with MAIL_TRANSPORT=relay: the customer's mail login is wired (password copy, tenant row, config.json) and the creation order marks it wired, all without recreating any app" {
    secondary_customer
    relay_mail
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ "$(tr -d '\r\n' < "${GREMION_ROOT}/tenant-secrets/relay-smtp-password")" = "$RELAY_PW" ]
    [ "$(jq -r '.smtp.host' "${GREMION_ROOT}/tenant-row.json")" = relay.example.org ]
    [ "$(jq -r '.residencyZone' "${GREMION_ROOT}/tenant-row.json")" = eu ]
    [ -n "$(jq -r '.servicesWiredAt // empty' "${GREMION_ROOT}/tenant-row.json")" ] || { jq . "${GREMION_ROOT}/tenant-row.json"; return 1; }
    [ "$(jq -r '.smtp.configured' "${GREMION_ROOT}/ui-config.json")" = true ]
    assert_absent 'force-recreate|up -d' "$SHIM_LOG" "a container was recreated"
    env_files_untouched
}

@test "wire, secondary host: a second run is as good as the first (the provider is updated in place, the collection is not created twice, nothing recreated)" {
    secondary_customer
    wire
    [ "$status" -eq 0 ] || { echo "first: status=$status $output"; return 1; }
    wire
    [ "$status" -eq 0 ] || { echo "second: status=$status $output"; return 1; }
    [ "$(grep -c 'occ create-calendar' "$ORDER")" -eq 1 ]
    [ "$(grep -c 'occ provider-set-secondary' "$ORDER")" -eq 2 ]
    env_files_untouched
}

@test "wire: a listed secondary host does not move the PRIMARY customer onto the secondary branch (registered on PILOT_TENANT_HOST it is wired as before)" {
    printf 'SECONDARY_TENANT_HOSTS=canary.example.test\n' >> "${GREMION_ROOT}/etc/env/state.env"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    grep -q 'compose bootstrap=1 :: .*up -d matrix' "$ORDER"
    grep -q '^docker exec .*user_oidc:provider Keycloak --clientid=nextcloud' "$SHIM_LOG"
}

# The PRIMARY wire's docker argv log, normalised (the throwaway root becomes <ROOT>), is the one the program wrote
# BEFORE the secondary branch existed: recorded from the unchanged program, one line per call, in call order.
@test "wire: the PRIMARY wire's docker argv log is identical to the golden recorded before the secondary branch" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local got="${GREMION_ROOT}/docker-argv.got"
    grep '^docker ' "$SHIM_LOG" | sed "s#${GREMION_ROOT}#<ROOT>#g" > "$got"
    diff "${HOST_TEST_DIR}/fixtures/services-wire/primary-wire-docker-argv.golden" "$got"
}

@test "wire, secondary host: needs no synapse client secret file (the shared chat service is not its business), but its nextcloud client secret file is a precondition checked before anything is written" {
    secondary_customer
    rm -f "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_synapse"
    wire
    [ "$status" -eq 0 ] || { echo "no synapse secret: status=$status $output"; return 1; }
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
    rm -f "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_nextcloud"
    : > "$SHIM_LOG"
    wire
    [ "$status" -eq 2 ] || { echo "no nextcloud secret: status=$status $output"; return 1; }
    [[ "$output" == *"nextcloud client secret is absent"* ]] || { echo "$output"; return 1; }
    assert_absent 'user_oidc:provider|dav:|^docker compose ' "$SHIM_LOG" "something ran after a failed precondition"
}

# SYNAPSE_JWT_LOGIN (state.env; absent = on): the shared chat service's own JWT and SSO login. off: the wire copies no
# synapse client secret and writes no issuer or fetch URL, and step 5 reads the login flows back and asserts they are
# exactly the set a homeserver without either login offers. on or absent: the wire as it always was.
jwt_switch() {
    printf 'SYNAPSE_JWT_LOGIN=%s\n' "$1" >> "${GREMION_ROOT}/etc/env/state.env"
}

@test "wire, SYNAPSE_JWT_LOGIN=off: no synapse secret is copied, no issuer or fetch URL is written, the messaging profile is kept, and the off flow set is asserted" {
    jwt_switch off
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
    [ ! -e "${GREMION_ROOT}/etc/secrets/synapse/oidc_client_secret" ]
    local st="${GREMION_ROOT}/etc/env/state.env"
    [ -z "$(sed -n 's/^SYNAPSE_KEYCLOAK_ISSUER_URL=//p' "$st")" ]
    [ -z "$(sed -n 's/^SYNAPSE_KEYCLOAK_FETCH_URL=//p' "$st")" ]
    [ "$(sed -n 's/^COMPOSE_PROFILES=//p' "$st")" = "production,calendar,collabora,content,newsletter,nextcloud,video,messaging" ]
    [[ "$output" == *"m.login.application_service"* ]] || { echo "the flow set is not reported: ${output}"; return 1; }
    # the running matrix is asked for the switch, and the bot is still registered through the shared secret
    grep -q '^docker exec c-matrix printenv SYNAPSE_JWT_LOGIN' "$SHIM_LOG"
    grep -q '^bootstrap$' "$ORDER"
}

@test "wire, SYNAPSE_JWT_LOGIN=off: the mount's host directory exists without a secret in it (matrix refuses to start on a missing bind source)" {
    jwt_switch off
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ -d "${GREMION_ROOT}/etc/secrets/synapse" ]
    [ -z "$(ls -A "${GREMION_ROOT}/etc/secrets/synapse")" ]
}

@test "wire, SYNAPSE_JWT_LOGIN=off: the realm's synapse client secret is no precondition" {
    jwt_switch off
    rm -f "${GREMION_ROOT}/tenant-secrets/tenant_${SLUG}_client_synapse"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
}

@test "wire, SYNAPSE_JWT_LOGIN=off: a login list that offers JWT, SSO, a password or nothing at all fails the wire naming the flows it read" {
    jwt_switch off
    local f want
    for f in jwt:org.matrix.login.jwt sso:m.login.sso password:m.login.password empty:expected; do
        : > "${GREMION_ROOT}/off-flows-${f%%:*}"
        wire
        [ "$status" -eq 1 ] || { echo "${f%%:*}: status=$status $output"; return 1; }
        want="${f#*:}"
        [[ "$output" == *"$want"* ]] || { echo "${f%%:*}: the flows are not named: ${output}"; return 1; }
        [[ "$output" == *"m.login.application_service"* ]] || { echo "${f%%:*}: the expected set is not named: ${output}"; return 1; }
        rm -f "${GREMION_ROOT}/off-flows-${f%%:*}"
    done
}

@test "wire, SYNAPSE_JWT_LOGIN=off: a login endpoint that does not answer a flows document fails the wire" {
    jwt_switch off
    : > "${GREMION_ROOT}/off-flows-garbage"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"login"* ]]
}

@test "wire, SYNAPSE_JWT_LOGIN=off: a matrix that does not carry the switch after the recreate fails the wire" {
    jwt_switch off
    : > "${GREMION_ROOT}/matrix-switch-stale"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"SYNAPSE_JWT_LOGIN"* ]]
}

@test "wire: a SYNAPSE_JWT_LOGIN other than on or off is refused (exit 2) before anything is written or started" {
    local bad
    for bad in ON maybe true 1; do
        sed -i '/^SYNAPSE_JWT_LOGIN=/d' "${GREMION_ROOT}/etc/env/state.env"
        jwt_switch "$bad"
        : > "$SHIM_LOG"
        wire
        [ "$status" -eq 2 ] || { echo "'${bad}': status=$status $output"; return 1; }
        [[ "$output" == *"SYNAPSE_JWT_LOGIN"* ]] || { echo "'${bad}': the key is not named: ${output}"; return 1; }
        assert_absent '^docker compose |/bootstrap\.sh' "$SHIM_LOG" "something ran after a refused switch"
    done
    [ ! -e "${GREMION_ROOT}/etc/secrets/synapse" ]
}

@test "wire, SYNAPSE_JWT_LOGIN=on: the same as no switch at all -- the secret is copied, the issuer written, the JWT arm asserted, and the docker argv equals the golden" {
    jwt_switch on
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    local st="${GREMION_ROOT}/etc/env/state.env"
    [ "$(cat "${GREMION_ROOT}/etc/secrets/synapse/oidc_client_secret")" = "$SYN_SECRET" ]
    [ "$(sed -n 's/^SYNAPSE_KEYCLOAK_ISSUER_URL=//p' "$st")" = "https://pilot.guard.example.org/auth/realms/${SLUG}" ]
    local got="${GREMION_ROOT}/docker-argv.got"
    grep '^docker ' "$SHIM_LOG" | sed "s#${GREMION_ROOT}#<ROOT>#g" > "$got"
    diff "${HOST_TEST_DIR}/fixtures/services-wire/primary-wire-docker-argv.golden" "$got"
}

@test "wire, SYNAPSE_JWT_LOGIN=on: a login list without the JWT arm still fails the wire naming it" {
    jwt_switch on
    : > "${GREMION_ROOT}/no-jwt"
    wire
    [ "$status" -eq 1 ]
    [[ "$output" == *"org.matrix.login.jwt"* ]]
}

# ---------------------------------------------------------------------------
# the customer's own user_oidc provider id (tenant row nc_target.providerId)
# ---------------------------------------------------------------------------
# One process-wide NEXTCLOUD_OIDC_PROVIDER_ID used to name the provider of EVERY customer's Nextcloud accounts, so a
# secondary customer's members were created under the primary's provider. A provider of the customer's own would
# create its accounts under ids user_oidc derives for it, and the app still addresses accounts by the raw Keycloak id
# (group membership, file access, erasure). So the switch (NC_PROVIDER_PER_CUSTOMER in state.env) accepts off only
# for now: with it on the wire refuses before anything is written, and nothing records a provider id in a row.

# per_customer_provider <value> -- the switch in state.env, and the byte-identity baseline refreshed to include it
per_customer_provider() {
    local f=state
    sed -i '/^NC_PROVIDER_PER_CUSTOMER=/d' "${GREMION_ROOT}/etc/env/${f}.env"
    printf 'NC_PROVIDER_PER_CUSTOMER=%s\n' "$1" >>"${GREMION_ROOT}/etc/env/${f}.env"
    cp "${GREMION_ROOT}/etc/env/${f}.env" "${GREMION_ROOT}/etc/env/${f}.env.before"
}

@test "wire, secondary host: with the switch on the wire is refused before anything is read or written, saying why and naming the key" {
    secondary_customer
    per_customer_provider on
    wire
    [ "$status" -ne 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"NC_PROVIDER_PER_CUSTOMER"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"derived"* && "$output" == *"erasure"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"Nothing was written"* ]] || { echo "$output"; return 1; }
    local hit
    hit="$(grep -c 'user_oidc:provider\|dav:create' "$SHIM_LOG" || true)"
    [ "${hit:-0}" = 0 ] || { cat "$SHIM_LOG"; return 1; }
    [ ! -e "${GREMION_ROOT}/nc-target.json" ]
    hit="$(grep -c 'nc_target' "${GREMION_ROOT}/psql-sql.log" 2>/dev/null || true)"
    [ "${hit:-0}" = 0 ] || { cat "${GREMION_ROOT}/psql-sql.log"; return 1; }
    env_files_untouched
}

@test "wire, secondary host, switch off: the wire prints no refusal and no notice" {
    secondary_customer
    per_customer_provider off
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" != *"NOT YET SAFE"* && "$output" != *"NC_PROVIDER_PER_CUSTOMER"* ]] || { echo "$output"; return 1; }
}

@test "wire, PRIMARY customer: nothing is written to nc_target and the provider id is not read (the primary keeps NEXTCLOUD_OIDC_PROVIDER_ID)" {
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    assert_absent 'nc_target' "${GREMION_ROOT}/psql-sql.log" "the primary wire touched nc_target"
    [ ! -e "${GREMION_ROOT}/nc-target.json" ]
    assert_absent 'nc-target' "$ORDER" "the primary wire ran a provider id step"
}

@test "wire, secondary host, switch unset: nothing is recorded in the registry row and the provider id is not read (the wire is what it was before the switch existed)" {
    secondary_customer
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]] || { echo "$output"; return 1; }
    [ ! -e "${GREMION_ROOT}/nc-target.json" ]
    local hit
    hit="$(grep -c 'nc_target' "${GREMION_ROOT}/psql-sql.log" 2>/dev/null || true)"
    [ "${hit:-0}" = 0 ] || { cat "${GREMION_ROOT}/psql-sql.log"; return 1; }
    hit="$(grep -c 'nc-target' "$ORDER" || true)"
    [ "${hit:-0}" = 0 ] || { cat "$ORDER"; return 1; }
    [[ "$output" != *"nc_target.providerId"* ]] || { echo "$output"; return 1; }
    env_files_untouched
}

@test "wire, secondary host, switch empty or off: nothing is recorded in the registry row either" {
    secondary_customer
    per_customer_provider off
    wire
    [ "$status" -eq 0 ] || { echo "off: status=$status $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/nc-target.json" ]
    local hit
    hit="$(grep -c 'nc_target' "${GREMION_ROOT}/psql-sql.log" 2>/dev/null || true)"
    [ "${hit:-0}" = 0 ] || { echo "off: the registry row was written"; cat "${GREMION_ROOT}/psql-sql.log"; return 1; }
    : >"${GREMION_ROOT}/psql-sql.log"
    per_customer_provider ''
    wire
    [ "$status" -eq 0 ] || { echo "empty: status=$status $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/nc-target.json" ]
    hit="$(grep -c 'nc_target' "${GREMION_ROOT}/psql-sql.log" 2>/dev/null || true)"
    [ "${hit:-0}" = 0 ] || { echo "empty: the registry row was written"; cat "${GREMION_ROOT}/psql-sql.log"; return 1; }
    hit="$(grep -c 'nc-target' "$ORDER" || true)"
    [ "${hit:-0}" = 0 ] || { cat "$ORDER"; return 1; }
}

@test "wire, secondary host: a switch value other than off (empty or absent means off) is refused before anything is written, naming the key" {
    secondary_customer
    per_customer_provider maybe
    wire
    [ "$status" -ne 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"NC_PROVIDER_PER_CUSTOMER"* ]] || { echo "$output"; return 1; }
    local hit
    hit="$(grep -c 'user_oidc:provider\|dav:create' "$SHIM_LOG" || true)"
    [ "${hit:-0}" = 0 ] || { cat "$SHIM_LOG"; return 1; }
    env_files_untouched
}

@test "wire, PRIMARY customer: the switch on records nothing either (the primary keeps NEXTCLOUD_OIDC_PROVIDER_ID)" {
    printf 'NC_PROVIDER_PER_CUSTOMER=on\n' >>"${GREMION_ROOT}/etc/env/state.env"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [ ! -e "${GREMION_ROOT}/nc-target.json" ]
    local hit
    hit="$(grep -c 'nc_target' "${GREMION_ROOT}/psql-sql.log" 2>/dev/null || true)"
    [ "${hit:-0}" = 0 ] || { cat "${GREMION_ROOT}/psql-sql.log"; return 1; }
}

# ---------------------------------------------------------------------------
# Step 5's reads through the edge right after matrix was recreated: the edge may not route the new
# container at once, so the versions read and the login-flow reads retry for a bounded time, and the
# last answer (status and the start of the body) is shown when the budget is spent.

# edge_reads <path-fragment> -- how many reads of that path the program made (the -w ones are the program's own)
edge_reads() { grep -c -- " -w .*$1" "$SHIM_LOG" || true; }

@test "wire: the versions read is retried while the edge answers an error, then the wire goes on" {
    export GREMION_SERVICES_EDGE_WAIT_S=10
    echo 2 > "${GREMION_ROOT}/edge-fail-versions"
    wire
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"WIRE: ok ${SLUG}"* ]]
    [ "$(edge_reads _matrix/client/versions)" = 3 ] || { cat "$SHIM_LOG"; return 1; }
}

@test "wire: the login-flow read is retried while the edge answers an error, jwt on and off, then the flows are judged" {
    export GREMION_SERVICES_EDGE_WAIT_S=10
    echo 2 > "${GREMION_ROOT}/edge-fail-login"
    wire
    [ "$status" -eq 0 ] || { echo "on: status=$status $output"; return 1; }
    [ "$(edge_reads v3/login)" = 3 ] || { cat "$SHIM_LOG"; return 1; }
    : > "$SHIM_LOG"
    jwt_switch off
    echo 2 > "${GREMION_ROOT}/edge-fail-login"
    wire
    [ "$status" -eq 0 ] || { echo "off: status=$status $output"; return 1; }
    [ "$(edge_reads v3/login)" = 3 ] || { cat "$SHIM_LOG"; return 1; }
}

@test "wire: a versions read that never succeeds dies with the same message after the budget and shows the status and the body start" {
    echo always > "${GREMION_ROOT}/edge-fail-versions"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"GET /_matrix/client/versions through the edge failed (router, certificate or DNS of guard.example.org)"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"HTTP 502"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"502 Bad Gateway"* ]] || { echo "$output"; return 1; }
    [ "$(edge_reads _matrix/client/versions)" -ge 2 ] || { cat "$SHIM_LOG"; return 1; }
}

@test "wire: a login read that never succeeds dies with the same message after the budget, jwt on and off" {
    echo always > "${GREMION_ROOT}/edge-fail-login"
    wire
    [ "$status" -eq 1 ] || { echo "on: status=$status $output"; return 1; }
    [[ "$output" == *"GET /_matrix/client/v3/login does not list org.matrix.login.jwt"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"HTTP 502"* ]] || { echo "$output"; return 1; }
    [ "$(edge_reads v3/login)" -ge 2 ] || { cat "$SHIM_LOG"; return 1; }
    jwt_switch off
    wire
    [ "$status" -eq 1 ] || { echo "off: status=$status $output"; return 1; }
    [[ "$output" == *"GET /_matrix/client/v3/login through the edge did not answer a login-flows document"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"HTTP 502"* ]] || { echo "$output"; return 1; }
}

@test "wire: only the first 200 bytes of an error body are shown" {
    echo always > "${GREMION_ROOT}/edge-fail-versions"
    : > "${GREMION_ROOT}/edge-fail-long-body"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"$(printf 'x%.0s' $(seq 1 200))"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"$(printf 'x%.0s' $(seq 1 201))"* ]] || { echo "more than 200 bytes of the body: $output"; return 1; }
}

@test "wire: a login document that answers but lacks the JWT arm is judged at once, not retried" {
    : > "${GREMION_ROOT}/no-jwt"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"org.matrix.login.jwt"* ]]
    [ "$(edge_reads v3/login)" = 1 ] || { cat "$SHIM_LOG"; return 1; }
}

@test "gremion-services: no edge read of matrix after the recreate goes through the single-shot edge_curl" {
    local after
    after="$(sed -n '/force-recreate matrix/,$p' "${HOST_SRC}/bin/gremion-services")"
    [ -n "$after" ]
    ! grep -q 'edge_curl "https://\${platform}/_matrix' <<< "$after" || { echo "a single-shot matrix read remains after the recreate"; return 1; }
}

@test "wire: the budget of the edge reads is wall clock, so a slow edge is not retried once per second of budget" {
    export GREMION_SERVICES_EDGE_WAIT_S=4
    echo always > "${GREMION_ROOT}/edge-fail-versions"
    : > "${GREMION_ROOT}/edge-slow"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [ "$(edge_reads _matrix/client/versions)" -le 3 ] || { cat "$SHIM_LOG"; return 1; }
    [ "$(edge_reads _matrix/client/versions)" -ge 2 ] || { cat "$SHIM_LOG"; return 1; }
}

# ---------------------------------------------------------------------------
# align-apps: the explicit, logged way back for a pinned Nextcloud app that drifted
# ---------------------------------------------------------------------------

align() { run "$SVC" align-apps "$@"; }

@test "align-apps: every pinned app at its pin changes nothing: no helper call, no upgrade" {
    align
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"ALIGN"*"nothing"* ]]
    ! grep -q '^align ' "$ORDER" || { echo "unexpected: '^align '"; return 1; }
    ! grep -q '^occ upgrade$' "$ORDER" || { echo "unexpected: '^occ upgrade$'"; return 1; }
}

@test "align-apps: an app OLDER than the pin goes back through the image helper, then occ upgrade, then it is read back" {
    : > "${GREMION_ROOT}/polls-older"
    align
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"ALIGN"*"polls"*"7.9.0"*"8.0.1"* ]]
    # exactly the one drifted app, without the downgrade flag, as the web server's user
    [ "$(grep -c '^align ' "$ORDER")" -eq 1 ]
    grep -qxF 'align polls' "$ORDER"
    grep -q 'exec -u www-data c-nextcloud gremion-align-app polls' "$SHIM_LOG"
    # order: the list that found the drift, the helper, the upgrade, the list that proves the result
    local seq
    seq="$(grep -E '^(occ app:list|align |occ upgrade)' "$ORDER" | tr '\n' '|')"
    [[ "$seq" == "occ app:list|align polls|occ upgrade|occ app:list|" ]] || { echo "$seq"; return 1; }
    [[ "$output" == *"ALIGN: ok"* ]]
}

@test "align-apps: an app that is installed, disabled and at its pin is enabled again WITHOUT --allow-downgrade (real occ prints '<version> (installed <version>)')" {
    : > "${GREMION_ROOT}/polls-disabled"
    align
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    # the flag stays off: the app is at the pin, not newer
    grep -qxF 'align polls' "$ORDER"
    [[ "$output" != *"newer"* ]]
    [[ "$output" == *"ALIGN"*"polls"*"8.0.1"*"disabled"* ]]
    [[ "$output" != *"installed"* ]]
    [[ "$output" == *"ALIGN: ok"* ]]
}

@test "align-apps: a disabled app that never was installed (bare version in the list) is enabled from the baked copy" {
    : > "${GREMION_ROOT}/polls-disabled-fresh"
    align
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    grep -qxF 'align polls' "$ORDER"
    [[ "$output" == *"ALIGN: ok"* ]]
}

@test "align-apps: an app that is in neither list (gone from the disk) is put back from the baked copy" {
    : > "${GREMION_ROOT}/polls-missing"
    align
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    grep -qxF 'align polls' "$ORDER"
    [[ "$output" == *"ALIGN"*"polls"*"absent"*"8.0.1"* ]] || { echo "$output"; return 1; }
    [[ "$output" == *"ALIGN: ok"* ]]
}

@test "align-apps: a disabled app whose copy on disk is NEWER than the pin is refused without --allow-downgrade" {
    : > "${GREMION_ROOT}/polls-disabled"
    : > "${GREMION_ROOT}/polls-disabled-newer"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"polls"*"8.1.0"*"8.0.1"* ]]
    [[ "$output" != *"installed"* ]]
    [[ "$output" == *"--allow-downgrade"* ]]
    ! grep -q '^align ' "$ORDER" || { echo "unexpected: '^align '"; return 1; }
}

@test "align-apps: an app NEWER than the pin is refused without --allow-downgrade, before anything is changed" {
    : > "${GREMION_ROOT}/polls-drift"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"polls"* ]]
    [[ "$output" == *"8.1.0"* ]]
    [[ "$output" == *"--allow-downgrade"* ]]
    ! grep -q '^align ' "$ORDER" || { echo "unexpected: '^align '"; return 1; }
    ! grep -q '^occ upgrade$' "$ORDER" || { echo "unexpected: '^occ upgrade$'"; return 1; }
}

@test "align-apps: --allow-downgrade hands the flag to the helper and warns that database changes stay" {
    : > "${GREMION_ROOT}/polls-drift"
    align --allow-downgrade
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    grep -qxF 'align --allow-downgrade polls' "$ORDER"
    [[ "$output" == *"WARNING"*"database"* ]]
}

@test "align-apps: a helper that fails stops the verb naming the app, with no upgrade after it" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/align-fails"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"polls"* ]]
    ! grep -q '^occ upgrade$' "$ORDER" || { echo "unexpected: '^occ upgrade$'"; return 1; }
    [[ "$output" != *"ALIGN: ok"* ]]
}

@test "align-apps: an occ upgrade that fails is a failure" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/upgrade-fails"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"occ upgrade"* ]]
}

@test "align-apps: success is read from the running Nextcloud, not from the helper's exit code" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/align-noop"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"polls"* ]]
    [[ "$output" == *"7.9.0"* ]]
    [[ "$output" != *"ALIGN: ok"* ]]
}

@test "align-apps: an image without the pin file is refused before any change" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/pins-unreadable"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"nextcloud-apps.lock"* ]]
    ! grep -q '^align ' "$ORDER" || { echo "unexpected: '^align '"; return 1; }
}

@test "align-apps: it takes the host lock like the other mutating verbs" {
    : > "${GREMION_ROOT}/polls-older"
    mkdir -p "${GREMION_ROOT}/runtime"
    # hold the lock the way hostd does: fd 9 on runtime/hostd.lock
    ( exec 9>>"${GREMION_ROOT}/runtime/hostd.lock"; flock -n 9; "$SVC" align-apps >/dev/null 2>&1; echo "$?" >"${GREMION_ROOT}/lock-status" ) || true
    [ "$(cat "${GREMION_ROOT}/lock-status")" = 3 ]
    ! grep -q '^align ' "$ORDER" || { echo "unexpected: '^align '"; return 1; }
}

@test "align-apps: an unknown option is a usage error and touches nothing" {
    align --everything
    [ "$status" -eq 2 ] || { echo "status=$status $output"; return 1; }
    [ ! -s "$SHIM_LOG" ] || { cat "$SHIM_LOG"; return 1; }
}

@test "wire stays strict: a drifted app still fails the wire, the message names align-apps, and wire itself never aligns" {
    : > "${GREMION_ROOT}/polls-older"
    wire
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"align-apps"* ]]
    ! grep -q '^align ' "$ORDER" || { echo "unexpected: '^align '"; return 1; }
    ! grep -q '^occ upgrade$' "$ORDER" || { echo "unexpected: '^occ upgrade$'"; return 1; }
}

# the job service (nextcloud-cron) runs on the same app code and database, so it is stopped while align-apps changes them
aligned_order() { grep -E '^(occ app:list|cron |align |occ upgrade)' "$ORDER" | tr '\n' '|'; }

@test "align-apps jobs: the job service is stopped before the first app moves and started after occ upgrade" {
    : > "${GREMION_ROOT}/polls-older"
    align
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$(aligned_order)" == "occ app:list|cron stop|align polls|occ upgrade|occ app:list|cron start|" ]] || { aligned_order; return 1; }
    grep -q 'label=com.docker.compose.project=guardstack-state --filter label=com.docker.compose.service=nextcloud-cron' "$SHIM_LOG"
}

@test "align-apps jobs: when the helper fails the job service is started again" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/align-fails"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$(aligned_order)" == "occ app:list|cron stop|align polls|cron start|" ]] || { aligned_order; return 1; }
}

@test "align-apps jobs: when occ upgrade fails the job service is started again" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/upgrade-fails"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$(aligned_order)" == "occ app:list|cron stop|align polls|occ upgrade|cron start|" ]] || { aligned_order; return 1; }
}

@test "align-apps jobs: with nothing to align the job service is left alone" {
    align
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    ! grep -q '^cron ' "$ORDER" || { cat "$ORDER"; return 1; }
}

@test "align-apps jobs: a refused newer app leaves the job service alone" {
    : > "${GREMION_ROOT}/polls-drift"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    ! grep -q '^cron ' "$ORDER" || { cat "$ORDER"; return 1; }
}

@test "align-apps jobs: an install without the job service aligns and starts nothing" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/no-cron-service"
    align
    [ "$status" -eq 0 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"ALIGN: ok"* ]]
    ! grep -q '^cron ' "$ORDER" || { cat "$ORDER"; return 1; }
}

@test "align-apps jobs: a job service that does not run after the start fails the verb and names the command" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/cron-not-running"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"docker start c-cron"* ]] || { echo "$output"; return 1; }
    [[ "$output" != *"ALIGN: ok"* ]]
}

@test "align-apps jobs: a job service that cannot be stopped ends the verb before any app moves" {
    : > "${GREMION_ROOT}/polls-older"
    : > "${GREMION_ROOT}/cron-stop-fails"
    align
    [ "$status" -eq 1 ] || { echo "status=$status $output"; return 1; }
    [[ "$output" == *"nextcloud-cron"* ]] || { echo "$output"; return 1; }
    ! grep -q '^align ' "$ORDER" || { cat "$ORDER"; return 1; }
    grep -qxF 'cron start' "$ORDER"
}
