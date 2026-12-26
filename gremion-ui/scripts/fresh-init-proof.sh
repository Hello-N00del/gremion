#!/usr/bin/env bash
#
# Fresh init on an EMPTY Postgres: apply the whole kernel chain the way
# db.ts:180-205 does (readdir, sort, skip seeds, skip disabled modules) and
# assert the RESULT in the database — tables, a column, a CHECK definition and
# the anonymous portal's grants — never the psql exit code.
#
# Every module is OFF here by construction: the kernel tree registers only
# core + governance (manifests/index.generated.ts:14-17), both toggleable:false,
# so nothing is skipped and the applied set IS the kernel block. That is the
# "each module OFF" case the calendar/elections/board assertions below name.
#
# Hooks for the negative proofs (task .9), not for normal runs:
#   FRESH_INIT_PROOF_OMIT=<basename>  do not apply that file
#   FRESH_INIT_PROOF_NO_ROLE=1        do not create gremion_public_reader
#
# Watched RED 2026-09-17 by an independent reviewer: OMIT=055 aborted 058 with
# "the anonymous public portal reads table(s) that do not exist:
# resolution_challenges"; NO_ROLE=1 aborted with "role gremion_public_reader
# does not exist"; MIN_APPLIED=99 failed the vacuity floor with
# "FAIL vacuity: applied 28 data-plane files, minimum 99". None printed
# "all post-conditions hold"; the first two exit 3 (psql's own code under
# set -e), the third exits 1.
#
# Re-measured 2026-09-17 on postgres:18-alpine, the major the product ships
# (it ran on 16 until then, i.e. it asserted of 18 what it measured on 16):
# 28 data-plane + 4 control files applied and all 26 in-database
# post-conditions held, ending "all post-conditions hold".
#
# Re-measured 2026-09-25 (TASK-054, R-E13): the six-table grant loop above was
# replaced by an exact-set assertion, two explicit negatives and a live
# permission-denied probe (see the "anonymous portal holds SELECT on EXACTLY
# what it reads" block below). Watched FAIL in a scratch copy with 058 restored
# (`git show`) to fa99132, "058 as merged" — B4a merged, R-E13 not yet applied,
# six-table grant set with no revoke of calendar_events/event_recurrence/
# protocol_resolutions/resolution_challenges:
#   FAIL gremion_public_reader's grantable relations are exactly
#   org_units,protocols: expected 'org_units,protocols', got
#   'calendar_events,event_recurrence,org_units,protocol_resolutions,protocols,
#   resolution_challenges'
#   FAIL gremion_public_reader has no SELECT on resolution_challenges:
#   expected 'f', got 't'
#   FAIL gremion_public_reader has no SELECT on calendar_events: expected 'f',
#   got 't'
#   FAIL live probe: expected 'permission denied' reading resolution_challenges
#   as gremion_public_reader, got: (empty — the SELECT succeeded and returned
#   no rows)
#   [fresh-init] FAILED, exit 1
# After the fix: 28 data-plane + 4 control files applied, 24 in-database
# post-conditions held, ending "all post-conditions hold".
# Module-OFF modes (R33 audit F6; guard: src/lib/modules/migration-ownership.ts):
#   fresh-init-proof.sh --module-off <id>      one run, <id> OFF (calendar, elections, board, ...)
#   fresh-init-proof.sh --each-module-off      calendar, elections, board in turn (fresh container each)
# The skip set is computed by scripts/module-off-skips.mjs from the REAL registry
# (the db.ts computation), the files in it are not applied, and the extra block
# near the end asserts, in the database, that the cross-cutting relations of
# 003/004/034 exist AND the ungated kernel DDL that depends on them applied
# (0010's rename on committee_elections, 0034's FKs, 0058's portal grants).
# Containers are named ${FRESH_INIT_PROOF_PREFIX:-gremion-fresh-init}-<id>-<pid>.
#
# Readiness (wait_ready below): the image starts Postgres twice, and the wait
# has its own proof, which needs docker and nothing else:
#   fresh-init-proof.sh --wait-self-check
# It holds a container in the init phase for as long as it likes (an init
# script that blocks until released), shows that the wait does NOT report
# ready there, releases it and shows that the wait then lands on the final
# server. It applies no migration and never prints "all post-conditions hold".
#   FRESH_INIT_PROOF_READY_TIMEOUT=<seconds>   bound of the wait (default 90)
#
# Measured 2026-11-12 inside a container held in the init phase: over the
# socket pg_isready said "accepting connections" (exit 0) and `SELECT 1`
# returned 1, with listen_addresses empty; on 127.0.0.1 pg_isready said "no
# response" (exit 2) and psql "Connection refused". Watched RED the same day
# with the probe put back on the socket (`pg_isready -U postgres`, the wait
# this file had until then):
#   ok init phase held: the temporary server answers a query over the socket
#   FAIL the wait reported ready while only the temporary init server was up
#   [fresh-init] wait self-check FAILED          (exit 1)
# With the probe on 127.0.0.1 the same run ends "wait self-check passed".
# scripts/check-postgres-readiness.test.mjs holds every other probe in the
# tree to the same rule.
set -euo pipefail

MODULE_OFF="${FRESH_INIT_PROOF_MODULE_OFF:-}"
WAIT_SELF_CHECK=""
case "${1:-}" in
  --module-off) MODULE_OFF="${2:?--module-off needs a module id}" ;;
  --wait-self-check) WAIT_SELF_CHECK=1 ;;
  --each-module-off)
    self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
    base_port="${FRESH_INIT_PROOF_PORT:-15433}"; i=0; rc=0
    for m in calendar elections board; do
      echo "[fresh-init] ===== module OFF: $m ====="
      FRESH_INIT_PROOF_PORT=$((base_port + i)) bash "$self" --module-off "$m" || rc=1
      i=$((i + 1))
    done
    exit "$rc" ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${FRESH_INIT_PROOF_PORT:-15433}"
# The major the product SHIPS: scripts/check-postgres-major.mjs exports
# POSTGRES_IMAGE_TAG and docs/ops/postgres-major.md records why. A proof that
# applies the chain on another major asserts of 18 what it measured on 16.
# Kept as its own assignment rather than inline in the expansion: the pin
# guard reads a `${VAR:-postgres:...}` default too (that gap is what let this
# file sit on 16 for a whole unit), but a plain literal is the form every net
# sees and the form a reader greps for.
DEFAULT_IMAGE="postgres:18-alpine@sha256:77f585114c32fbca283dc835b0596f4e52b51b4c6662d7810b2f4084f60a1873"
IMAGE="${FRESH_INIT_PROOF_IMAGE:-$DEFAULT_IMAGE}"
NAME="${FRESH_INIT_PROOF_PREFIX:-gremion-fresh-init}${MODULE_OFF:+-$MODULE_OFF}${WAIT_SELF_CHECK:+-wait}-$$"
READY_TIMEOUT="${FRESH_INIT_PROOF_READY_TIMEOUT:-90}"
OMIT="${FRESH_INIT_PROOF_OMIT:-}"
MIN_APPLIED="${FRESH_INIT_PROOF_MIN_APPLIED:-28}"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# Ready means the FINAL server. The image's entrypoint first runs initdb and the
# init scripts against a temporary server that listens on the unix socket only
# (listen_addresses=''), stops it, and only then starts the server the
# container keeps. A probe over the socket is answered by that temporary
# server -- pg_isready and a real query alike -- and the next statement then
# meets a server that is shutting down or a socket that is gone ("connection
# to server on socket ... failed: No such file or directory"). Nothing but the
# final server listens on TCP, so the probe names 127.0.0.1. pg_isready, not a
# query: it does not authenticate, so the wait writes no refused login into
# the server log the reader probe below reads.
ready_probe() { docker exec "$NAME" pg_isready -q -h 127.0.0.1 -U postgres >/dev/null 2>&1; }
wait_ready() {   # <seconds> -- 0 once the final server answers, 1 with the reason on stderr
  local limit="$1" start=$SECONDS
  while :; do
    if ready_probe; then return 0; fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
      echo "[fresh-init] the postgres container $NAME stopped before it accepted connections; its last log lines:" >&2
      docker logs --tail 30 "$NAME" >&2 2>&1 || true
      return 1
    fi
    if [ $((SECONDS - start)) -ge "$limit" ]; then
      echo "[fresh-init] postgres in $NAME accepted no TCP connection within ${limit}s; its last log lines:" >&2
      docker logs --tail 30 "$NAME" >&2 2>&1 || true
      return 1
    fi
    sleep 1
  done
}
# One query over the socket: the listen_addresses of whichever server answers,
# empty on the temporary one, "unreachable" when no server answers at all.
listen_addresses() { docker exec "$NAME" psql -U postgres -X -tAq -c 'SHOW listen_addresses' 2>/dev/null || echo unreachable; }

# --auth-host=scram-sha-256 is load-bearing (T07, 75cffdef): the image's
# generated pg_hba trusts 127.0.0.1, so the reader-login probe below would never
# verify a password. log_error_verbosity=verbose puts the SQLSTATE (28P01) of a
# refused login in the server log, where the probe asserts it.
RUN_ARGS=(-d --name "$NAME" -e POSTGRES_PASSWORD=proof -e POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256)

if [ -n "$WAIT_SELF_CHECK" ]; then
  # The init script is sourced by the entrypoint while the temporary server is
  # up and returns only once the release file exists: the init phase lasts
  # until this script ends it, however slow the host is. No argument starts
  # with a slash, so Git Bash on Windows rewrites none of them.
  HOLD='until [ -e /tmp/fresh-init-release ]; do sleep 0.2; done'
  docker run "${RUN_ARGS[@]}" --entrypoint sh "$IMAGE" -c \
    'printf "%s\n" "$0" > /docker-entrypoint-initdb.d/00-hold.sh && exec docker-entrypoint.sh postgres' "$HOLD" >/dev/null
  echo "[fresh-init] wait self-check: holding $NAME in the init phase..."
  held=""
  for _ in $(seq 1 60); do
    la="$(listen_addresses)"
    if [ -z "$la" ]; then held=1; break; fi
    if [ "$la" != unreachable ]; then
      echo "[fresh-init] wait self-check VOID: the final server is already up (listen_addresses='$la'); the init phase was not held" >&2
      exit 2
    fi
    sleep 1
  done
  if [ -z "$held" ]; then
    echo "[fresh-init] wait self-check VOID: the temporary init server never answered; its last log lines:" >&2
    docker logs --tail 30 "$NAME" >&2 2>&1 || true
    exit 2
  fi
  echo "  ok init phase held: the temporary server answers a query over the socket (listen_addresses is empty)"
  if wait_ready 5 2>/dev/null; then
    echo "FAIL the wait reported ready while only the temporary init server was up"
    echo "[fresh-init] wait self-check FAILED"; exit 1
  fi
  echo "  ok the wait does not report ready during the init phase"
  docker exec "$NAME" sh -c 'touch /tmp/fresh-init-release'
  wait_ready "$READY_TIMEOUT" || { echo "[fresh-init] wait self-check FAILED"; exit 1; }
  la="$(listen_addresses)"
  if [ -z "$la" ] || [ "$la" = unreachable ]; then
    echo "FAIL the wait returned, but the server that answers is not the final one (listen_addresses='$la')"
    echo "[fresh-init] wait self-check FAILED"; exit 1
  fi
  echo "  ok the wait reports ready on the final server (listen_addresses='$la')"
  echo "[fresh-init] wait self-check passed"
  exit 0
fi

# A list a command is still writing is read into a variable first and searched
# there, here and below: `grep -q` stops at its first match, the writer then dies
# of SIGPIPE, and pipefail reports a failure although the text was found.
published_ports="$(docker ps --format '{{.Ports}}')" || {
  echo "[fresh-init] 'docker ps' failed, so whether port ${PORT} is free was not checked" >&2
  exit 1
}
if grep -q ":${PORT}->" <<< "$published_ports"; then
  echo "[fresh-init] port ${PORT} is held by another container; set FRESH_INIT_PROOF_PORT" >&2
  exit 1
fi

docker run "${RUN_ARGS[@]}" -p "127.0.0.1:${PORT}:5432" "$IMAGE" -c log_error_verbosity=verbose >/dev/null
echo "[fresh-init] waiting for postgres on ${PORT}..."
wait_ready "$READY_TIMEOUT" || exit 1
# The wait's own post-condition, on every run: the server the statements below
# reach is the final one.
la="$(listen_addresses)"
if [ -z "$la" ] || [ "$la" = unreachable ]; then
  echo "[fresh-init] the readiness wait returned, but the server that answers is not the final one (listen_addresses='$la')" >&2
  exit 1
fi

PSQL=(docker exec -i "$NAME" psql -v ON_ERROR_STOP=1 -U postgres -X -q)
# ON_ERROR_STOP here too: without it a broken assertion QUERY returns the empty
# string and the post-condition below reports a value mismatch -- true, but it
# names the symptom instead of the SQL error that caused it.
q() { docker exec -i "$NAME" psql -v ON_ERROR_STOP=1 -U postgres -X -tAq -d "$1" -c "$2"; }

"${PSQL[@]}" -d postgres <<'SQL'
CREATE DATABASE gremion;
CREATE DATABASE control;
SQL
if [ "${FRESH_INIT_PROOF_NO_ROLE:-}" != "1" ]; then
  # Mirrors docker/postgres/init-databases.sh:71-87.
  "${PSQL[@]}" -d postgres -c "CREATE ROLE gremion_public_reader LOGIN PASSWORD 'proof'"
fi

SKIPS=""
if [ -n "$MODULE_OFF" ]; then
  # tsx, not bare node: the registry is TypeScript. Exit 2/3 (unknown id,
  # cross-cutting file in the skip set) aborts the proof via set -e.
  SKIPS="$(cd "$ROOT" && npx tsx scripts/module-off-skips.mjs "$MODULE_OFF")"
  echo "[fresh-init] module '$MODULE_OFF' OFF; module-owned kernel migrations skipped: ${SKIPS:-none}"
fi

applied=0
for f in $(ls "$ROOT/migrations"/*.sql | sort); do
  base="$(basename "$f")"
  case "$base" in *_seed.sql) continue ;; esac          # GREMION_DISABLE_SEEDS
  if [ -n "$SKIPS" ] && grep -qx "$base" <<< "$SKIPS"; then
    echo "[fresh-init] module-off skip $base"; continue
  fi
  [ "$base" = "$OMIT" ] && { echo "[fresh-init] omitted $base"; continue; }
  echo "[fresh-init] applying $base"
  "${PSQL[@]}" -d gremion -f - < "$f"
  applied=$((applied + 1))
done

control_applied=0
for f in $(ls "$ROOT/migrations-control"/*.sql | sort); do
  echo "[fresh-init] applying control $(basename "$f")"
  "${PSQL[@]}" -d control -f - < "$f"
  control_applied=$((control_applied + 1))
done

fail=0
say() { echo "  $1"; }
expect_eq() { if [ "$2" != "$3" ]; then echo "FAIL $1: expected '$3', got '$2'"; fail=1; else say "ok $1"; fi; }

# -- vacuity: a run that applied almost nothing must not report success --------
if [ "$applied" -lt "$MIN_APPLIED" ]; then
  echo "FAIL vacuity: applied $applied data-plane files, minimum $MIN_APPLIED"; fail=1
else say "ok applied $applied data-plane files"; fi
expect_eq "control files applied" "$control_applied" "5"

# -- the three cross-cutting module tables, each module OFF -------------------
# `deck_board` is the board module's KEY in CROSS_CUTTING_MIGRATIONS, not a
# relation: 0034_deck_board.sql:8,16,23 creates `board`, `stack` and `card`.
# Measured against a real Postgres — asserting to_regclass('deck_board') failed
# here, which is the whole point of proving this in the database.
for t in calendar_events committee_elections board stack card \
         resolution_challenges org_unit_event_outbox notification_read_marker \
         event_recurrence org_units protocols protocol_resolutions \
         protocol_internal portal_resolutions; do
  expect_eq "table $t exists" \
    "$(q gremion "SELECT to_regclass('public.$t') IS NOT NULL")" "t"
done

# -- 054's column and 056's widened CHECK -------------------------------------
expect_eq "protocol_resolutions.adoption_mode exists" \
  "$(q gremion "SELECT count(*) FROM information_schema.columns WHERE table_name='protocol_resolutions' AND column_name='adoption_mode'")" "1"
expect_eq "role_assignment_history CHECK admits 'recalled'" \
  "$(q gremion "SELECT pg_get_constraintdef(oid) LIKE '%recalled%' FROM pg_constraint WHERE conname='role_assignment_history_ended_reason_check'")" "t"

# -- the anonymous portal holds SELECT on EXACTLY this set (058, R-E13; 0075) --
# The set is what the portal reads, plus portal_resolutions, the released copy of
# resolutions for it (0075). The internal part of the minutes is not in it.
# Exact-set, not per-table: has_any_column_privilege over every relation in
# `public` in one query (true for a grant on the whole table or on any column),
# so a table this migration forgot to REVOKE cannot hide behind a check that
# only ever asks about tables it expects to find.
expect_eq "gremion_public_reader's grantable relations are exactly org_units,portal_resolutions,protocols" \
  "$(q gremion "SELECT string_agg(c.relname, ',' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m','p') AND has_any_column_privilege('gremion_public_reader', c.oid, 'SELECT')")" \
  "org_units,portal_resolutions,protocols"
# 0072: of the two tables the reader holds columns, never the whole table.
expect_eq "gremion_public_reader has no table-wide SELECT on org_units or protocols" \
  "$(q gremion "SELECT has_table_privilege('gremion_public_reader', 'org_units', 'SELECT') OR has_table_privilege('gremion_public_reader', 'protocols', 'SELECT')")" "f"
# 0075: the same for the released copy, and nothing at all on the internal part.
expect_eq "gremion_public_reader has no table-wide SELECT on portal_resolutions" \
  "$(q gremion "SELECT has_table_privilege('gremion_public_reader', 'portal_resolutions', 'SELECT')")" "f"
expect_eq "gremion_public_reader has nothing on protocol_internal" \
  "$(q gremion "SELECT has_table_privilege('gremion_public_reader', 'protocol_internal', 'SELECT, INSERT, UPDATE, DELETE') OR has_any_column_privilege('gremion_public_reader', 'protocol_internal', 'SELECT, INSERT, UPDATE, REFERENCES')")" "f"
expect_eq "gremion_public_reader has no SELECT on resolution_challenges" \
  "$(q gremion "SELECT has_table_privilege('gremion_public_reader', 'resolution_challenges', 'SELECT')")" "f"
expect_eq "gremion_public_reader has no SELECT on calendar_events" \
  "$(q gremion "SELECT has_table_privilege('gremion_public_reader', 'calendar_events', 'SELECT')")" "f"
expect_eq "the pre-existing two revoked tables stay revoked" \
  "$(q gremion "SELECT count(*) FROM information_schema.role_table_grants WHERE grantee='gremion_public_reader' AND table_name IN ('protocol_attendance','protocol_action_items')")" "0"

# Live probe, not just a catalog check: SET ROLE and run the SELECT the
# catalog above says must fail. This cannot go through `q` (ON_ERROR_STOP=1 +
# `set -euo pipefail` would kill the script on the very failure this probe
# expects), so it runs its own psql call with the exit code discarded and the
# combined stdout+stderr inspected for Postgres's own denial text instead.
probe_out="$(docker exec -i "$NAME" psql -v ON_ERROR_STOP=1 -U postgres -X -tAq -d gremion \
  -c "SET ROLE gremion_public_reader; SELECT 1 FROM resolution_challenges LIMIT 1;" 2>&1 || true)"
if grep -q 'permission denied' <<< "$probe_out"; then
  say "ok live probe: gremion_public_reader SELECT on resolution_challenges -> permission denied"
else
  echo "FAIL live probe: expected 'permission denied' reading resolution_challenges as gremion_public_reader, got: $probe_out"
  fail=1
fi

# -- a REAL login as the public reader, over SCRAM (T07: 61683d99, 75cffdef) ----
# Not SET ROLE from the superuser: a fresh connection AS gremion_public_reader
# with its own password, over a host (TCP) connection, so LOGIN, the password
# itself and CONNECT are under test alongside the SELECT. Asserted wrong
# password FIRST: without it "logs in with its password" is unfalsifiable (the
# image's generated pg_hba trusts loopback unless initdb is told otherwise).
reader_probe() {
  docker exec -e PGPASSWORD="$1" "$NAME" \
    psql "postgresql://gremion_public_reader@127.0.0.1:5432/gremion" \
    -v ON_ERROR_STOP=1 -X -tAc "SELECT 1 FROM protocols LIMIT 1;" 2>&1
}
set +e
badpw_out="$(reader_probe proof_WRONG)"
badpw_rc=$?
# The whole server log, with the exit status of `docker logs` kept on its own.
server_log="$(docker logs "$NAME" 2>&1)"
logs_rc=$?
set -e
# Its last lines on one line: they go on the FAIL line itself, the part of this
# output the CI record keeps.
log_end="$(tail -n 8 <<< "$server_log")"
log_end="${log_end//$'\r'/}"
log_end="${log_end//$'\n'/ | }"
if [ "$badpw_rc" -eq 0 ]; then
  echo "FAIL reader login: a WRONG password connected as gremion_public_reader (the probe path is not authenticating)"
  fail=1
elif ! grep -q 'password authentication failed' <<< "$badpw_out"; then
  echo "FAIL reader login: the wrong-password probe failed, but not with 'password authentication failed': $badpw_out"
  fail=1
elif [ "$logs_rc" -ne 0 ]; then
  echo "FAIL reader login: 'docker logs' exited $logs_rc, so the server log was not searched for 28P01; the end of its output: $log_end"
  fail=1
elif ! grep -q '28P01' <<< "$server_log"; then
  echo "FAIL reader login: no SQLSTATE 28P01 in the server log after the wrong-password probe ('docker logs' exited 0); the last log lines: $log_end"
  fail=1
else
  say "ok reader login: a wrong password is refused (28P01)"
fi
set +e
goodpw_out="$(reader_probe proof)"
goodpw_rc=$?
set -e
if [ "$goodpw_rc" -ne 0 ]; then
  echo "FAIL reader login: gremion_public_reader cannot log in with its password and read protocols: $goodpw_out"
  fail=1
else
  say "ok reader login: gremion_public_reader logs in over SCRAM and reads protocols"
fi

# -- module-OFF: the ungated kernel DDL that depends on 003/004/034 applied ----
if [ -n "$MODULE_OFF" ]; then
  expect_eq "module-off ($MODULE_OFF): none of 003/004/034 was skipped" \
    "$(printf '%s\n' "$SKIPS" | grep -cE '^(0003_calendar_schema|0004_committee_elections|0034_deck_board)\.sql$' || true)" "0"
  # 0010 renames committee_elections.committee_id -> org_unit_id: only true if
  # 0004 created the table before it.
  expect_eq "module-off ($MODULE_OFF): 0010's rename of committee_elections.org_unit_id applied" \
    "$(q gremion "SELECT count(*) FROM information_schema.columns WHERE table_name='committee_elections' AND column_name='org_unit_id'")" "1"
  expect_eq "module-off ($MODULE_OFF): committee_elections.committee_id is gone" \
    "$(q gremion "SELECT count(*) FROM information_schema.columns WHERE table_name='committee_elections' AND column_name='committee_id'")" "0"
  # 0034's FK board.org_unit_id -> org_units(id)
  expect_eq "module-off ($MODULE_OFF): board.org_unit_id references org_units (0034 after 0010)" \
    "$(q gremion "SELECT count(*) FROM pg_constraint c WHERE c.contype='f' AND c.conrelid='public.board'::regclass AND c.confrelid='public.org_units'::regclass")" "1"
  # 0058 (reader grants) ran to completion: the role can read protocols and not calendar_events.
  expect_eq "module-off ($MODULE_OFF): 0058 portal grants applied (reader reads protocols)" \
    "$(q gremion "SELECT has_any_column_privilege('gremion_public_reader', 'protocols', 'SELECT')")" "t"
  expect_eq "module-off ($MODULE_OFF): 0058 left calendar_events ungranted to the reader" \
    "$(q gremion "SELECT has_table_privilege('gremion_public_reader', 'calendar_events', 'SELECT')")" "f"
fi

# -- control 004 ---------------------------------------------------------------
expect_eq "control tenant_domain exists" \
  "$(q control "SELECT to_regclass('public.tenant_domain') IS NOT NULL")" "t"
expect_eq "tenant_domain_one_primary index exists" \
  "$(q control "SELECT count(*) FROM pg_indexes WHERE indexname='tenant_domain_one_primary'")" "1"
# Spec B §T.1: the issuer-derived seed is gone, so a fresh control DB has the
# table and NO rows in it. Zero-tenant boot, asserted in the database.
expect_eq "tenant_domain seeds no row on a fresh control DB" \
  "$(q control "SELECT count(*) FROM tenant_domain")" "0"

if [ "$fail" -ne 0 ]; then echo "[fresh-init] FAILED"; exit 1; fi
echo "[fresh-init] all post-conditions hold"
