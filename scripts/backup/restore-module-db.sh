#!/usr/bin/env bash
# ============================================================
# Gremion — per-module database restore
#
# WARNING: This DESTROYS and recreates the target database.
#
# Usage:
#   scripts/backup/restore-module-db.sh [--check] <service> <database> <dump.sql.gz>
#
# <service> is the compose service of a PostgreSQL server (the kernel's own
# `postgres`, or a module or service server such as governance-postgres or
# <id>-postgres); <database> is the database on that server; the dump is a
# plain-format pg_dump of that database, gzipped, as gremion-backup stages it
# under the name <service>__<database>.sql.gz.
#
# This is the per-module counterpart of scripts/restore.sh, which restores into
# the one service it execs and cannot address a second server. It is called by
# gremion-restore-into, from the shadow root that program builds from the
# release tree (this file beside .env, COMPOSE_FILE absolutised), and every
# compose call below is made from that root, exactly as restore.sh makes its
# own. It sources nothing from the host library: the release tree carries it,
# the host does not.
#
# What it does:
#   1. validates both names against an identifier pattern (exit 2 on a bad one),
#      reads a typed `yes` from stdin like restore.sh does;
#   2. refuses, before touching the database, a dump that is not gzip or holds no
#      CREATE TABLE (exit 1), a dump that names a role missing on the server, a
#      database that does not exist and a database setting or locale it cannot
#      reproduce (exit 3, BLOCKED);
#   3. terminates the sessions, drops and recreates the database from template0
#      with its owner, encoding, collation, ctype and locale provider, and puts
#      its ACL and settings back;
#   4. loads the dump with ON_ERROR_STOP in ONE transaction;
#   5. proves the result by reading the restored database: more than zero
#      tables, and the same owner, encoding, collation, locale, ACL and settings
#      as before. The exit codes of the steps above are never the proof.
#
# Every statement runs as the server's own superuser, read from the container's
# POSTGRES_USER the way gremion-backup reads it (a module server has no
# `postgres` role); the kernel's POSTGRES_USER from ./.env is the announced
# fallback.
#
# Owner roles. gremion-backup runs a plain `pg_dump` without -O and -x, so the
# file carries `ALTER ... OWNER TO <role>` and GRANT/REVOKE statements and no
# CREATE DATABASE. Those are kept (stripping them would put every object under
# the superuser and drop the privilege model), which means every role the dump
# names must already exist on the target server. A module server creates only
# its own superuser at first start. The roles of a tenant database (its owner,
# app and purger roles, and a module's per-tenant app role) are created when the
# tenant and its modules are provisioned, so a target stack that does not carry
# those tenants yet lacks them: the run stops with exit 3 BEFORE the drop, and
# --check lets a caller learn that for every database before restoring any.
#
# Database-level state. A plain dump has no CREATE DATABASE, so what lives on the
# database row and not in the dump is lost by the drop: the owner, the encoding,
# collation, ctype and locale provider (a module may create its database with a
# locale of its own: synapse is C, from template0, and its boot check refuses
# any other), the ACL (the tenant lock-down: PUBLIC without CONNECT and
# TEMPORARY, only the app role may connect, and a Karenz block that takes even
# that away) and the ALTER DATABASE and ALTER ROLE ... IN DATABASE settings
# (timezone UTC). The helper reads all of it from the EXISTING database before
# the drop, recreates the database from template0 with the same owner, encoding,
# collation, ctype and locale provider, puts the ACL and the settings back, all as
# the server's own statements (generated with format %I / %L, quote_ident and
# quote_literal, never spliced from shell text), and reads them again after the
# load: a difference fails the run. A database that does not exist on the server
# is BLOCKED (exit 3): its owner, its lock-down, its locale and its settings are
# not knowable, and a database the superuser owns is one the tenant lifecycle
# refuses afterwards. A setting or a locale provider the helper cannot write back
# faithfully is named and BLOCKED the same way. Not carried: the connection limit,
# the allow-connections flag and the tablespace of the database.
#
# --check: validates the names, the dump, the roles, the database, its locale and
# its settings against the live server, needs no confirmation and changes
# nothing. gremion-restore-into runs it for every helper dump before the first
# drop of the whole restore.
#
# Exit: 0 restored and proven (with --check: restorable) · 1 failed or
#       post-condition not met · 2 usage / precondition · 3 BLOCKED (a role the
#       dump names is missing, the database does not exist, or one of its
#       settings or its locale cannot be reproduced)
# ============================================================
set -euo pipefail
cd "$(dirname "$0")/../.."

info() { echo "[restore-module-db] $*"; }
bad()  { echo "[restore-module-db] ERROR: $*" >&2; }
die()  { bad "$1"; exit "${2:-1}"; }

SERVICE_RE='^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$'
DATABASE_RE='^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$'

CHECK_ONLY=false
if [[ "${1:-}" == --check ]]; then CHECK_ONLY=true; shift; fi
[[ $# -eq 3 ]] || die "usage: $0 [--check] <service> <database> <dump.sql.gz>" 2
SERVICE="$1"; DB="$2"; DUMP="$3"
[[ "$SERVICE" =~ $SERVICE_RE && "$SERVICE" != *__* ]] || \
    die "invalid service name '${SERVICE}' (want letters, digits, '_', '.', '-', no '__', not starting with a symbol)" 2
[[ "$DB" =~ $DATABASE_RE ]] || \
    die "invalid database name '${DB}' (want letters, digits, '_', '.', '-', not starting with '-' or '.')" 2
case "$DB" in
    postgres|template0|template1)
        die "refusing '${DB}': a maintenance or template database. Every restore session connects through 'postgres', so it cannot be dropped here, and the templates are not user data" 2 ;;
esac
[[ -f "$DUMP" && -r "$DUMP" ]] || die "dump file not found or not readable: ${DUMP}" 2
[[ -f .env ]] || die ".env not found in $(pwd) (the shadow root gremion-restore-into builds carries it)" 2

# Parsed safely, without executing it as a shell script (sourcing would run any
# command substitution in the file), and exported like scripts/restore.sh does
# before its compose calls: compose resolves the whole model, required ${VAR:?}
# interpolations included, on every exec.
while IFS='=' read -r key val; do
    [[ "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]] || continue
    val="${val#\"}"; val="${val%\"}"   # strip surrounding double quotes
    val="${val#\'}"; val="${val%\'}"   # strip surrounding single quotes
    export "$key=$val"
done < <(grep -v '^[[:space:]]*#' .env | grep -v '^[[:space:]]*$' || true)

if [[ "$CHECK_ONLY" != true ]]; then
    echo ""
    echo "  WARNING: This will DESTROY database '${DB}' on service '${SERVICE}' and restore from:"
    echo "     ${DUMP}"
    echo ""
    CONFIRM=""
    read -r CONFIRM || CONFIRM=""
    [[ "$CONFIRM" == "yes" ]] || die "not confirmed (type 'yes' on stdin); nothing changed" 2
fi

# ── the dump, read offline ────────────────────────────────────────────────
gzip -t "$DUMP" 2>/dev/null || die "${DUMP} is not a valid gzip file; nothing dropped" 1

# `grep -c` reads to the end: `grep -q` would close the pipe early and, under
# pipefail, turn the passing path into a 141.
TABLE_STATEMENTS="$(gzip -dc "$DUMP" | grep -cE '^CREATE (UNLOGGED )?TABLE ' || true)"
[[ "$TABLE_STATEMENTS" =~ ^[0-9]+$ && "$TABLE_STATEMENTS" -gt 0 ]] || \
    die "${DUMP} holds no CREATE TABLE statement (empty or header-only dump); nothing dropped" 1

# Every role the dump names, one per line, unquoted, unique: owners (ALTER ...
# OWNER TO), grantees and revokees (GRANT, REVOKE, ALTER DEFAULT PRIVILEGES) and
# the roles of a row-level-security policy (CREATE POLICY ... TO). Lines inside a
# COPY block are row data, not SQL, and are skipped. Role lists after TO/FROM
# are split on commas; PUBLIC and the CURRENT_/SESSION_ keywords are not roles.
referenced_roles() {   # <dump>
    gzip -dc "$1" | awk '
        function emit(list,    n, a, i, r) {
            sub(/;[[:space:]]*$/, "", list)
            sub(/[[:space:]]+WITH GRANT OPTION.*$/, "", list)
            sub(/[[:space:]]+GRANTED BY .*$/, "", list)
            sub(/[[:space:]]+(CASCADE|RESTRICT)$/, "", list)
            n = split(list, a, /,[[:space:]]*/)
            for (i = 1; i <= n; i++) {
                r = a[i]
                sub(/^[[:space:]]+/, "", r); sub(/[[:space:]]+$/, "", r)
                sub(/^GROUP /, "", r)
                if (r ~ /^".*"$/) { r = substr(r, 2, length(r) - 2); gsub(/""/, "\"", r) }
                if (r != "") print r
            }
        }
        # CREATE POLICY ... [AS ...] [FOR cmd] TO role[, role] [USING (...)] [WITH CHECK (...)]:
        # the role list sits between the first TO outside double quotes and the
        # USING / WITH CHECK clause. A policy with no TO applies to PUBLIC, and a
        # TO inside a string literal of a clause comes after USING / WITH CHECK
        # and is never reached.
        function policy_roles(s,    n, i, c, q, start, lst, u, w) {
            u = " USING ("; w = " WITH CHECK ("
            n = length(s); q = 0; start = 0
            for (i = 1; i <= n; i++) {
                c = substr(s, i, 1)
                if (c == "\"") { q = !q; continue }
                if (q) continue
                if (substr(s, i, 4) == " TO ") { start = i + 4; break }
                if (substr(s, i, length(u)) == u || substr(s, i, length(w)) == w) return
            }
            if (start == 0) return
            lst = ""; q = 0
            for (i = start; i <= n; i++) {
                c = substr(s, i, 1)
                if (c == "\"") q = !q
                else if (!q && (substr(s, i, length(u)) == u || substr(s, i, length(w)) == w)) break
                lst = lst c
            }
            emit(lst)
        }
        /^COPY .* FROM stdin;$/ { incopy = 1; next }
        incopy { if ($0 == "\\.") incopy = 0; next }
        /^ALTER DEFAULT PRIVILEGES / {
            s = $0
            if (s ~ / FOR ROLE /) { f = s; sub(/^.* FOR ROLE /, "", f); sub(/[[:space:]].*$/, "", f); emit(f) }
            if (s ~ / TO /)   { sub(/^.* TO /, "", s);   emit(s) }
            else if (s ~ / FROM /) { sub(/^.* FROM /, "", s); emit(s) }
            next
        }
        /^CREATE POLICY / { policy_roles(substr($0, 15)); next }
        /^ALTER .* OWNER TO / { s = $0; sub(/^.* OWNER TO /, "", s); emit(s); next }
        /^GRANT /  { s = $0; if (s ~ / TO /)   { sub(/^.* TO /, "", s);   emit(s) }; next }
        /^REVOKE / { s = $0; if (s ~ / FROM /) { sub(/^.* FROM /, "", s); emit(s) }; next }
    ' | sort -u
}

# ── the server ────────────────────────────────────────────────────────────
# `docker compose exec -T` forwards its stdin into the container: every call
# that does not carry data is handed /dev/null.
read_env_value() {   # <file> <key>
    sed -n "s/^${2}=//p" "$1" 2>/dev/null | sed -n '1p'
}

resolve_pg_user() {
    local u=""
    u="$(docker compose exec -T "$SERVICE" printenv POSTGRES_USER </dev/null 2>/dev/null)" || u=""
    u="${u//$'\r'/}"; u="${u%%$'\n'*}"
    if ! [[ "$u" =~ ^[A-Za-z0-9_]+$ ]]; then
        u="$(read_env_value .env POSTGRES_USER)"
        [[ "$u" =~ ^[A-Za-z0-9_]+$ ]] || \
            die "cannot read POSTGRES_USER from ${SERVICE} and ./.env carries none" 2
        # Said on stderr so a later "role does not exist" traces back to here.
        info "could not read POSTGRES_USER from ${SERVICE}; using ${u}" >&2
    fi
    PG_USER="$u"
}

# One query, one value or list. -tA: unaligned, no headers.
pg_q() {   # <database> <psql args...>
    local db="$1"; shift
    docker compose exec -T "$SERVICE" psql -U "$PG_USER" -d "$db" -v ON_ERROR_STOP=1 -tA "$@" </dev/null
}

resolve_pg_user

ROLES_ON_SERVER="$(pg_q postgres -c "SELECT rolname FROM pg_roles ORDER BY 1")" \
    || die "cannot list the roles of ${SERVICE}; nothing dropped" 1
ROLES_ON_SERVER="${ROLES_ON_SERVER//$'\r'/}"

MISSING=""
while IFS= read -r role <&3; do
    [[ -n "$role" ]] || continue
    case "$role" in
        PUBLIC|CURRENT_USER|CURRENT_ROLE|SESSION_USER) continue ;;
    esac
    [[ $'\n'"$ROLES_ON_SERVER"$'\n' == *$'\n'"$role"$'\n'* ]] || MISSING="${MISSING:+${MISSING}, }'${role}'"
done 3< <(referenced_roles "$DUMP")
[[ -z "$MISSING" ]] || \
    die "BLOCKED: ${DUMP} names role(s) ${MISSING} that do not exist on service '${SERVICE}'; create them (same names) first - nothing dropped" 3

# The existing database: its owner, and the statements that put its ACL and its
# settings back. One query, run again after the load as the proof. Every line is
# one statement; a line starting with '!' is a setting that cannot be written
# back faithfully. The database name is regex-validated above, so it is safe in
# the literal. Lists in a setting (search_path and friends) are written back
# verbatim only when they hold nothing but identifier-ish characters.
OWNER="$(pg_q postgres -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '${DB}'")" \
    || die "cannot read the owner of ${DB} on ${SERVICE}; nothing dropped" 1
OWNER="${OWNER//[$'\r\n\t ']/}"
[[ -n "$OWNER" ]] || \
    die "BLOCKED: database '${DB}' does not exist on service '${SERVICE}'; its owner, lock-down and settings are not in the dump. Provision the tenant or module that owns it first - nothing dropped" 3

# A quoted heredoc: the SQL is not shell text. __DB__ is replaced below by the
# validated database name.
read -r -d '' REAPPLY_SQL <<'SQL' || true
WITH d AS (
    SELECT oid, datname, datacl, pg_get_userbyid(datdba) AS own
    FROM pg_database WHERE datname = '__DB__'
), s AS (
    SELECT 1 AS ord, format('REVOKE ALL ON DATABASE %I FROM PUBLIC', datname) AS line FROM d WHERE datacl IS NOT NULL
    UNION ALL
    SELECT 2, format('REVOKE ALL ON DATABASE %I FROM %I', datname, own) FROM d WHERE datacl IS NOT NULL
    UNION ALL
    SELECT 3, format('GRANT %s ON DATABASE %I TO %s%s', a.privilege_type, d.datname,
                     CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                     CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
    FROM d, aclexplode(d.datacl) a WHERE d.datacl IS NOT NULL
    UNION ALL
    SELECT 4,
           CASE
             WHEN r.name !~ '^[A-Za-z_][A-Za-z0-9_]*([.][A-Za-z_][A-Za-z0-9_]*)?$' OR r.val ~ '[\r\n]'
               THEN format('!setting %L of database %s cannot be reproduced', r.name, r.dbname)
             WHEN r.name IN ('search_path', 'temp_tablespaces', 'session_preload_libraries', 'local_preload_libraries')
                  AND r.val !~ '^[A-Za-z0-9_$", .-]*$'
               THEN format('!setting %L of database %s cannot be reproduced', r.name, r.dbname)
             ELSE format('%s SET %s TO %s', r.target, r.name,
                         CASE WHEN r.name IN ('search_path', 'temp_tablespaces', 'session_preload_libraries', 'local_preload_libraries')
                              THEN r.val ELSE quote_literal(r.val) END)
           END
    FROM (
        SELECT CASE WHEN s.setrole = 0 THEN format('ALTER DATABASE %I', d.datname)
                    ELSE format('ALTER ROLE %I IN DATABASE %I', pg_get_userbyid(s.setrole), d.datname) END AS target,
               d.datname AS dbname,
               split_part(c.item, '=', 1) AS name,
               substr(c.item, strpos(c.item, '=') + 1) AS val
        FROM d
        JOIN pg_db_role_setting s ON s.setdatabase = d.oid
        CROSS JOIN LATERAL unnest(s.setconfig) AS c(item)
    ) r
)
SELECT CASE WHEN line LIKE '!%' THEN line ELSE line || ';' END FROM s ORDER BY ord, line
SQL
REAPPLY_SQL="${REAPPLY_SQL//__DB__/${DB}}"
read_reapply() {
    local out
    out="$(pg_q postgres -c "$REAPPLY_SQL")" || return 1
    printf '%s\n' "${out//$'\r'/}"
}
REAPPLY_BEFORE="$(read_reapply)" \
    || die "cannot read the ACL and settings of ${DB} on ${SERVICE}; nothing dropped" 1
UNSUPPORTED="$(grep '^!' <<<"$REAPPLY_BEFORE" | sed 's/^!//' | paste -sd ';' - || true)"
[[ -z "$UNSUPPORTED" ]] || \
    die "BLOCKED: ${UNSUPPORTED} - nothing dropped" 3

# The CREATE DATABASE statement that rebuilds the existing database's row: owner,
# encoding, collation, ctype and locale provider (and the ICU or builtin locale
# and the ICU rules where the server has them). It is built from the catalog by
# the server (format with %I / %L, never spliced from shell text), from TEMPLATE
# template0: a bare CREATE DATABASE copies template1 and takes the cluster's
# default locale, which is not what a module's own database was created with
# (synapse is C, and its boot check refuses anything else). The columns that
# exist only on some server versions (datlocale from 17, daticulocale in 15 and
# 16, daticurules from 16) are read through the row's JSON form, so one query
# runs on every version. A provider this does not know is a '!' line, BLOCKED.
# Run again after the load as the proof that nothing on the row changed.
read -r -d '' DBDEF_SQL <<'SQL' || true
SELECT CASE
         WHEN x.prov NOT IN ('c', 'i', 'b')
           THEN format('!locale provider %L of database %s cannot be reproduced', x.prov, x.datname)
         ELSE format('CREATE DATABASE %I OWNER %I TEMPLATE template0 ENCODING %L LOCALE_PROVIDER %s LC_COLLATE %L LC_CTYPE %L%s%s',
                     x.datname, x.own, x.enc,
                     CASE x.prov WHEN 'c' THEN 'libc' WHEN 'i' THEN 'icu' ELSE 'builtin' END,
                     x.datcollate, x.datctype,
                     CASE x.prov WHEN 'i' THEN format(' ICU_LOCALE %L', x.loc)
                                 WHEN 'b' THEN format(' BUILTIN_LOCALE %L', x.loc)
                                 ELSE '' END,
                     CASE WHEN x.prov = 'i' AND x.rules IS NOT NULL THEN format(' ICU_RULES %L', x.rules) ELSE '' END)
       END
FROM (
    SELECT d.datname, r.rolname AS own, pg_encoding_to_char(d.encoding) AS enc,
           d.datcollate, d.datctype,
           coalesce(to_jsonb(d) ->> 'datlocprovider', 'c') AS prov,
           coalesce(to_jsonb(d) ->> 'datlocale', to_jsonb(d) ->> 'daticulocale') AS loc,
           to_jsonb(d) ->> 'daticurules' AS rules
    FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
    WHERE d.datname = '__DB__'
) x
SQL
DBDEF_SQL="${DBDEF_SQL//__DB__/${DB}}"
read_dbdef() {
    local out
    out="$(pg_q postgres -c "$DBDEF_SQL")" || return 1
    out="${out//$'\r'/}"
    printf '%s\n' "${out%%$'\n'*}"
}
DBDEF_BEFORE="$(read_dbdef)" \
    || die "cannot read the encoding, collation and locale of ${DB} on ${SERVICE}; nothing dropped" 1
[[ -n "$DBDEF_BEFORE" ]] || \
    die "cannot read the encoding, collation and locale of ${DB} on ${SERVICE} (the query returned nothing); nothing dropped" 1
[[ "$DBDEF_BEFORE" != '!'* ]] || \
    die "BLOCKED: ${DBDEF_BEFORE#!} - nothing dropped" 3

if [[ "$CHECK_ONLY" == true ]]; then
    info "check ok: ${DUMP} can be restored into '${DB}' on ${SERVICE} (nothing changed)"
    exit 0
fi

# ── drop, recreate, load, prove ───────────────────────────────────────────
info "restoring database ${DB} on ${SERVICE} (owner ${OWNER}; encoding, collation and locale as before)"
docker compose exec -T "$SERVICE" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 \
    -v _target="$DB" -v _create="$DBDEF_BEFORE" <<'SQL' \
    || die "could not drop and recreate ${DB} on ${SERVICE}" 1
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = :'_target' AND pid <> pg_backend_pid();
SELECT format('DROP DATABASE IF EXISTS %I', :'_target') \gexec
SELECT :'_create' \gexec
SQL

# The ACL and the settings go back BEFORE the load (the load connects as the
# superuser, which the lock-down does not touch). Nothing recorded, nothing to do.
if [[ -n "${REAPPLY_BEFORE//[$'\n']/}" ]]; then
    info "putting the database-level ACL and settings of ${DB} back"
    if ! printf '%s\n' "$REAPPLY_BEFORE" \
        | docker compose exec -T "$SERVICE" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 --single-transaction -v _reapply=1 >/dev/null; then
        die "could not reapply the database-level ACL and settings of ${DB} on ${SERVICE}; the database was recreated empty and is not usable" 1
    fi
fi

# ON_ERROR_STOP plus ONE transaction: the load either lands in full or leaves
# the freshly created, empty database. pipefail makes a gzip failure fail the
# pipeline as well as a psql failure.
if ! gzip -dc "$DUMP" \
    | docker compose exec -T "$SERVICE" psql -U "$PG_USER" -v ON_ERROR_STOP=1 --single-transaction -d "$DB" >/dev/null; then
    die "restore of ${DB} on ${SERVICE} FAILED while loading ${DUMP}; the database was dropped and is not usable" 1
fi

# Post-condition, read from the restored database and not from the exit codes
# above: a dump that loaded nothing exits 0 everywhere.
TABLES="$(pg_q "$DB" -c "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")" \
    || die "restore of ${DB} on ${SERVICE} could not be verified (post-condition query failed)" 1
TABLES="${TABLES//[$'\r\n\t ']/}"
[[ "$TABLES" =~ ^[0-9]+$ ]] || \
    die "restore of ${DB} on ${SERVICE} could not be verified (post-condition read '${TABLES:-nothing}')" 1
[[ "$TABLES" -gt 0 ]] || \
    die "restore of ${DB} on ${SERVICE} FAILED: the restored database has no tables" 1
REAPPLY_AFTER="$(read_reapply)" \
    || die "restore of ${DB} on ${SERVICE} could not be verified (ACL and settings query failed)" 1
[[ "$REAPPLY_AFTER" == "$REAPPLY_BEFORE" ]] || \
    die "restore of ${DB} on ${SERVICE} FAILED: the database-level ACL or settings read back after the restore differ from the ones before" 1
DBDEF_AFTER="$(read_dbdef)" \
    || die "restore of ${DB} on ${SERVICE} could not be verified (encoding, collation and locale query failed)" 1
[[ "$DBDEF_AFTER" == "$DBDEF_BEFORE" ]] || \
    die "restore of ${DB} on ${SERVICE} FAILED: the owner, encoding, collation or locale read back after the restore differ from the ones before" 1
info "Post-condition: '${DB}' on ${SERVICE} holds ${TABLES} table(s), owner, encoding, collation, locale, database-level ACL and settings unchanged."
info "Restore complete for '${DB}' on ${SERVICE}."
