#!/usr/bin/env bats
# Unit tests for scripts/backup/restore-module-db.sh, the per-module database
# restore the release tree hands to gremion-restore-into for a
# <service>__<database>.sql.gz dump of a module or service Postgres server.
# docker is shimmed: this file never touches a real engine. The real restore is
# the timed drill on the host (backup.md, restore.md arm B).

load 'test_helper/host'

KERNEL_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../.." && pwd)"
HELPER_SRC="${KERNEL_ROOT}/scripts/backup/restore-module-db.sh"

# What the server's own query returns for an existing database: the complete
# CREATE DATABASE statement (owner, encoding, collation, ctype, locale provider),
# built from the catalog. The modelled database is the stock one, then one that
# a module created with a locale of its own (synapse: C, from template0).
DBDEF_UTF8="CREATE DATABASE ledger OWNER app TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'en_US.utf8' LC_CTYPE 'en_US.utf8'"
DBDEF_C="CREATE DATABASE ledger OWNER app TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'C' LC_CTYPE 'C'"

setup() {
    setup_host_root
    # The helper runs from the shadow root gremion-restore-into builds
    # (scripts/backup/<helper>, .env beside scripts/); the same shape here.
    TREE="${GREMION_ROOT}/tree"
    HELPER="${TREE}/scripts/backup/restore-module-db.sh"
    mkdir -p "${TREE}/scripts/backup"
    cp "$HELPER_SRC" "$HELPER" 2>/dev/null || true
    printf 'POSTGRES_USER=kernelsu\nCOMPOSE_FILE=/nonexistent/docker-compose.yml\n' >"${TREE}/.env"
    DUMP="${GREMION_ROOT}/mod__ledger.sql.gz"
    make_dump "$DUMP"
    printf 'modsuper\n' >"${GREMION_ROOT}/runtime/su"
    printf 'modsuper\napp\npg_database_owner\n' >"${GREMION_ROOT}/runtime/roles"
    printf 'app\n' >"${GREMION_ROOT}/runtime/dbowner"
    printf '%s\n' "$DBDEF_UTF8" >"${GREMION_ROOT}/runtime/dbdef"
    : >"${GREMION_ROOT}/runtime/reapply"
    printf '3\n' >"${GREMION_ROOT}/runtime/tablecount"
    shim_docker_pg
}

teardown() {
    teardown_host_root
}

# A plain-format pg_dump as the pipeline writes it (no -O, no -x, no -C): the
# object owners and the grants are in the file, the CREATE DATABASE is not.
make_dump() {   # <path> [extra sql lines]
    {
        printf -- '--\n-- PostgreSQL database dump\n--\n\nSET statement_timeout = 0;\n'
        printf 'CREATE TABLE public.entries (id integer NOT NULL);\n'
        printf 'ALTER TABLE public.entries OWNER TO app;\n'
        printf 'COPY public.entries (id) FROM stdin;\n1\n\\.\n'
        if [ -n "${2:-}" ]; then printf '%s\n' "$2"; fi
    } | gzip >"$1"
}

# docker shim modelling the one server: it answers the superuser lookup, the
# role list, the existing database owner, the database-level ACL and settings
# (as the statements that would put them back) and the table count from files,
# records what is piped to a DDL heredoc, to the reapply call and to the load,
# and records the ORDER of those three in order.log. The reapply query is
# answered from runtime/reapply on its first call and from runtime/reapply.after
# (when present) on every later one, which is how a test models a restore that
# loses the ACL.
shim_docker_pg() {
    shim docker '
R="$GREMION_ROOT/runtime"
args="$*"
case "$args" in
  *printenv*POSTGRES_USER*) cat "$R/su"; exit 0 ;;
  *"FROM pg_roles"*)        cat "$R/roles"; exit 0 ;;
  *pg_encoding_to_char*)
      echo "$args" >>"$R/dbdef.query"
      n="$(cat "$R/dq.n" 2>/dev/null || echo 0)"; n=$((n + 1)); echo "$n" >"$R/dq.n"
      if [ "$n" -ge 2 ] && [ -f "$R/dbdef.after" ]; then cat "$R/dbdef.after"; else cat "$R/dbdef"; fi
      exit 0 ;;
  *pg_db_role_setting*)
      echo "$args" >>"$R/reapply.query"
      n="$(cat "$R/rq.n" 2>/dev/null || echo 0)"; n=$((n + 1)); echo "$n" >"$R/rq.n"
      if [ "$n" -ge 2 ] && [ -f "$R/reapply.after" ]; then cat "$R/reapply.after"; else cat "$R/reapply"; fi
      exit 0 ;;
  *pg_get_userbyid*)        cat "$R/dbowner"; exit 0 ;;
  *pg_tables*)              cat "$R/tablecount"; exit 0 ;;
  *_reapply=*)              echo reapply >>"$R/order.log"; cat >>"$R/reapply.sql"; exit "$(cat "$R/reapplyrc" 2>/dev/null || echo 0)" ;;
  *--single-transaction*)   echo load >>"$R/order.log"; cat >>"$R/loaded.sql"; exit "$(cat "$R/loadrc" 2>/dev/null || echo 0)" ;;
  *_target=*)               echo ddl >>"$R/order.log"; cat >>"$R/ddl.sql"; exit 0 ;;
  *) exit 0 ;;
esac'
}

# A DROP DATABASE on a database with open sessions fails, and a terminate that
# hits the wrong sessions (no database filter) takes the whole server down or,
# without the own-pid exclusion, the restore's own connection. The statement has
# to (1) filter on the target database variable, (2) exclude its own backend and
# (3) come BEFORE the drop: the check reads the statement, not just the word.
assert_sessions_terminated_first() {   # <ddl.sql>
    local term_line drop_line
    term_line="$(grep -n 'pg_terminate_backend' "$1" | head -n 1 | cut -d: -f1)"
    drop_line="$(grep -n 'DROP DATABASE' "$1" | head -n 1 | cut -d: -f1)"
    [ -n "$term_line" ] && [ -n "$drop_line" ] && [ "$term_line" -lt "$drop_line" ]
    # the lines of the terminate statement, up to its terminating semicolon
    sed -n "${term_line},/;/p" "$1" | tr '\n' ' ' | grep -q "WHERE datname = :'_target' AND pid <> pg_backend_pid()"
}

run_helper() {   # <service> <database> <dump>
    run bash -c 'printf "yes\n" | "$0" "$@"' "$HELPER" "$@"
}

@test "restore-module-db.sh exists, is executable strict-mode bash and shellchecks clean" {
    [ -x "$HELPER_SRC" ]
    grep -q '^#!/usr/bin/env bash$' "$HELPER_SRC"
    grep -q '^set -euo pipefail$' "$HELPER_SRC"
    if command -v shellcheck >/dev/null 2>&1; then shellcheck -x "$HELPER_SRC"; fi
}

@test "restore-module-db.sh refuses a malformed service name with exit 2 and touches nothing" {
    local bad
    for bad in 'a;b' '-x' 'a b' '' 'a"b' 'a$(id)'; do
        run_helper "$bad" ledger "$DUMP"
        [ "$status" -eq 2 ]
    done
    [ ! -s "$SHIM_LOG" ]
}

@test "restore-module-db.sh refuses a malformed database name with exit 2 and touches nothing" {
    local bad
    for bad in 'a;b' '-x' 'a b' '' 'a"b' "a'b" 'a$(id)'; do
        run_helper modsvc "$bad" "$DUMP"
        [ "$status" -eq 2 ]
    done
    [ ! -s "$SHIM_LOG" ]
}

# The restore sessions connect through the maintenance database, so it cannot be
# dropped by them; the templates are not user data. Refused before any docker call.
@test "restore-module-db.sh refuses the maintenance and template databases with exit 2" {
    local db
    for db in postgres template0 template1; do
        run_helper modsvc "$db" "$DUMP"
        [ "$status" -eq 2 ]
        [[ "$output" == *"maintenance or template database"* ]]
    done
    [ ! -s "$SHIM_LOG" ]
}

# restore.sh exports every key of ./.env before its compose calls; compose
# resolves the model of the whole file (required ${VAR:?} included) on every
# exec, so the helper must hand it the same environment.
@test "restore-module-db.sh exports the keys of ./.env to every compose call" {
    printf 'COMPOSE_PROJECT_NAME=stg-state\nPOSTGRES_USER=kernelsu\nQUOTED="a b"\n' >"${TREE}/.env"
    shim docker '
R="$GREMION_ROOT/runtime"
echo "env project=${COMPOSE_PROJECT_NAME:-unset} quoted=${QUOTED:-unset}" >>"$R/env.log"
case "$*" in
  *printenv*POSTGRES_USER*) cat "$R/su"; exit 0 ;;
  *"FROM pg_roles"*)        cat "$R/roles"; exit 0 ;;
  *pg_encoding_to_char*)    cat "$R/dbdef"; exit 0 ;;
  *pg_db_role_setting*)     exit 0 ;;
  *pg_get_userbyid*)        cat "$R/dbowner"; exit 0 ;;
  *pg_tables*)              cat "$R/tablecount"; exit 0 ;;
  *) cat >/dev/null; exit 0 ;;
esac'
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    [ "$(sort -u "${GREMION_ROOT}/runtime/env.log")" = "env project=stg-state quoted=a b" ]
}

@test "restore-module-db.sh exits 2 without ./.env" {
    rm -f "${TREE}/.env"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 2 ]
    [ ! -s "$SHIM_LOG" ]
}

@test "restore-module-db.sh refuses a wrong argument count and a missing dump file with exit 2" {
    run_helper modsvc ledger
    [ "$status" -eq 2 ]
    run_helper modsvc ledger "${GREMION_ROOT}/does-not-exist.sql.gz"
    [ "$status" -eq 2 ]
    [ ! -s "$SHIM_LOG" ]
}

@test "restore-module-db.sh does nothing without the typed confirmation" {
    run bash -c 'printf "no\n" | "$0" modsvc ledger "$1"' "$HELPER" "$DUMP"
    [ "$status" -eq 2 ]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    run bash -c '"$0" modsvc ledger "$1" </dev/null' "$HELPER" "$DUMP"
    [ "$status" -eq 2 ]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
}

@test "restore-module-db.sh drops, recreates and loads the database on the named service as that server's superuser" {
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    [[ "$output" == *"holds 3 table(s)"* ]]
    # the superuser came from the TARGET container's environment, not the kernel's
    assert_recorded docker "exec -T modsvc printenv POSTGRES_USER"
    assert_recorded docker "exec -T modsvc psql -U modsuper -d postgres"
    refute_recorded docker "kernelsu"
    # sessions terminated, then drop, then create, then load, in one transaction
    grep -q 'pg_terminate_backend' "${GREMION_ROOT}/runtime/ddl.sql"
    grep -q 'DROP DATABASE' "${GREMION_ROOT}/runtime/ddl.sql"
    # the CREATE statement is the one the server built from the existing database
    grep -q ":'_create'" "${GREMION_ROOT}/runtime/ddl.sql"
    assert_recorded docker "_create=${DBDEF_UTF8}"
    assert_sessions_terminated_first "${GREMION_ROOT}/runtime/ddl.sql"
    assert_recorded docker "exec -T modsvc psql -U modsuper -v ON_ERROR_STOP=1 --single-transaction -d ledger"
    # what reached the server is the dump, byte for byte
    [ "$(gzip -dc "$DUMP" | sha256sum | cut -d' ' -f1)" = "$(sha256sum <"${GREMION_ROOT}/runtime/loaded.sql" | cut -d' ' -f1)" ]
    # the post-condition was read from the restored database
    assert_recorded docker "exec -T modsvc psql -U modsuper -d ledger"
}

@test "restore-module-db.sh falls back to the kernel POSTGRES_USER, announced, when the server cannot answer" {
    : >"${GREMION_ROOT}/runtime/su"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    [[ "$output" == *"could not read POSTGRES_USER from modsvc; using kernelsu"* ]]
    assert_recorded docker "exec -T modsvc psql -U kernelsu -d postgres"
}

@test "restore-module-db.sh keeps the owner the existing database had" {
    printf 'app\n' >"${GREMION_ROOT}/runtime/dbowner"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    assert_recorded docker "_create=CREATE DATABASE ledger OWNER app TEMPLATE"
}

# WATCH IT FAIL: the database that did not exist used to be created owned by the
# server superuser. The tenant lifecycle refuses a database owned by anything but
# its owner role (DATABASE_FOREIGN_OWNER), and the lock-down it carries
# (database-level ACL) cannot be known for a database that is not there, so the
# run is BLOCKED before anything is dropped or created.
@test "restore-module-db.sh exits 3 BLOCKED for a database that does not exist on the server and creates nothing" {
    : >"${GREMION_ROOT}/runtime/dbowner"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"ledger"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    [ ! -f "${GREMION_ROOT}/runtime/loaded.sql" ]
    run_check modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
}

# WATCH IT FAIL: gzip of nothing is ~20 bytes and a header-only dump is a few
# comment lines; both used to load as success and leave an empty database.
@test "restore-module-db.sh exits 1 for an empty dump and drops nothing" {
    : | gzip >"$DUMP"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
}

@test "restore-module-db.sh exits 1 for a header-only dump and drops nothing" {
    printf -- '--\n-- PostgreSQL database dump\n--\n\nSET statement_timeout = 0;\n' | gzip >"$DUMP"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
}

@test "restore-module-db.sh exits 1 for a file that is not gzip" {
    printf 'not a dump\n' >"$DUMP"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
}

# WATCH IT FAIL: the post-condition is read from the restored database. A load
# that exits 0 and leaves no table (the shim answers 0) must fail the run.
@test "restore-module-db.sh exits 1 when the restored database has no tables" {
    printf '0\n' >"${GREMION_ROOT}/runtime/tablecount"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"no tables"* ]]
}

@test "restore-module-db.sh exits 1 when the post-condition cannot be read" {
    printf 'oops\n' >"${GREMION_ROOT}/runtime/tablecount"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
}

@test "restore-module-db.sh exits 1 and says the database is not usable when the load fails" {
    printf '3\n' >"${GREMION_ROOT}/runtime/loadrc"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"dropped and is not usable"* ]]
}

# WATCH IT FAIL: the owner role named in the dump is missing on the target
# server. The load would die on its first ALTER ... OWNER TO inside the single
# transaction, AFTER the drop; it is refused before anything is dropped.
@test "restore-module-db.sh exits 3 BLOCKED for an owner role missing on the server and drops nothing" {
    printf 'modsuper\n' >"${GREMION_ROOT}/runtime/roles"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"app"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    [ ! -f "${GREMION_ROOT}/runtime/loaded.sql" ]
}

@test "restore-module-db.sh exits 3 for a role that only a GRANT or REVOKE names, quoted names included" {
    make_dump "$DUMP" 'GRANT SELECT ON TABLE public.entries TO "report-ro" WITH GRANT OPTION;'
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"report-ro"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    make_dump "$DUMP" 'REVOKE ALL ON TABLE public.entries FROM ghost;'
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"ghost"* ]]
}

@test "restore-module-db.sh restores when every named role exists, PUBLIC and predefined roles aside" {
    printf 'modsuper\napp\nreport-ro\npg_read_all_data\n' >"${GREMION_ROOT}/runtime/roles"
    make_dump "$DUMP" 'GRANT SELECT ON TABLE public.entries TO "report-ro";
GRANT SELECT ON TABLE public.entries TO PUBLIC;
GRANT USAGE ON SCHEMA public TO pg_read_all_data;'
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
}

# Row data is not SQL: a line inside a COPY block that merely looks like a GRANT
# must not be read as one.
@test "restore-module-db.sh ignores lines inside COPY data when it reads the roles" {
    {
        printf 'CREATE TABLE public.notes (t text);\nALTER TABLE public.notes OWNER TO app;\n'
        printf 'COPY public.notes (t) FROM stdin;\n'
        printf 'GRANT ALL ON TABLE public.x TO ghostrole;\nALTER TABLE y OWNER TO ghostrole;\n\\.\n'
    } | gzip >"$DUMP"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
}

# WATCH IT FAIL: a role that ONLY a row-level-security policy names (the shipped
# content module's public reader is one) is part of what the dump needs. Read
# from GRANT and ALTER OWNER alone, the check let such a dump through, the
# database was dropped and the load died on the policy: an empty database and
# exit 1. It is refused before the drop, like every other role.
@test "restore-module-db.sh exits 3 for a role that only a CREATE POLICY names and drops nothing" {
    make_dump "$DUMP" 'CREATE POLICY public_read ON public.entries FOR SELECT TO policy_only_reader USING ((id > 0));'
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"policy_only_reader"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    [ ! -f "${GREMION_ROOT}/runtime/loaded.sql" ]
}

@test "restore-module-db.sh reads every role of a CREATE POLICY list, quoted and restrictive forms included" {
    printf 'modsuper\napp\npg_database_owner\nsees-all\n' >"${GREMION_ROOT}/runtime/roles"
    make_dump "$DUMP" 'CREATE POLICY p1 ON public.entries AS RESTRICTIVE FOR ALL TO "sees-all", ghost_two USING (true) WITH CHECK (true);'
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"ghost_two"* ]]
    [[ "$output" != *"sees-all"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    # a policy with a WITH CHECK clause and no USING clause is read the same way
    make_dump "$DUMP" 'CREATE POLICY p2 ON public.entries FOR INSERT TO ghost_three WITH CHECK ((id > 0));'
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"ghost_three"* ]]
}

# Not a role: the default (no TO clause, everybody) and a TO that sits inside an
# expression's string literal. Both must restore.
@test "restore-module-db.sh does not read a role out of a policy without a TO clause" {
    make_dump "$DUMP" "CREATE POLICY p3 ON public.entries USING ((note = 'sent TO nobody'::text));
CREATE POLICY p4 ON public.entries FOR SELECT TO PUBLIC USING (true);
CREATE POLICY p5 ON public.entries FOR SELECT TO app, CURRENT_USER USING (true);"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
}

# --check is the pre-flight mode gremion-restore-into runs for every helper dump
# BEFORE the first database of the whole restore is dropped: the names, the dump
# and the roles are checked against the server, nothing is confirmed, dropped or
# loaded. WATCH IT FAIL: without it a missing role showed up only when the helper
# reached that database, after the databases sorted before it were replaced.
run_check() {   # <service> <database> <dump>
    run bash -c '"$0" --check "$@" </dev/null' "$HELPER" "$@"
}

@test "restore-module-db.sh --check passes a restorable dump without confirmation and changes nothing" {
    run_check modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    [ ! -f "${GREMION_ROOT}/runtime/loaded.sql" ]
}

@test "restore-module-db.sh --check exits 3 for a missing role and exits 1 for a dump without a table" {
    printf 'modsuper\npg_database_owner\n' >"${GREMION_ROOT}/runtime/roles"
    run_check modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    printf -- '--\nSET statement_timeout = 0;\n' | gzip >"${GREMION_ROOT}/hdr.sql.gz"
    run_check modsvc ledger "${GREMION_ROOT}/hdr.sql.gz"
    [ "$status" -eq 1 ]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
}

@test "restore-module-db.sh --check still refuses a bad identifier with exit 2" {
    run_check 'a;b' ledger "$DUMP"
    [ "$status" -eq 2 ]
    run_check modsvc postgres "$DUMP"
    [ "$status" -eq 2 ]
}

# Database-level state is not in a plain pg_dump (no -C): the ACL (the tenant
# lock-down: PUBLIC loses CONNECT and TEMPORARY, only the app role may connect,
# a Karenz block takes that away too) and the ALTER DATABASE / ALTER ROLE IN
# DATABASE settings (timezone UTC) live on the database row, and a drop and
# create resets them to the defaults. The helper reads them before the drop and
# puts them back after the create, and proves the result by reading them again.
# WATCH IT FAIL: before this, none of it was read.
set_reapply() {   # <line>...
    printf '%s\n' "$@" >"${GREMION_ROOT}/runtime/reapply"
}

@test "restore-module-db.sh reads the database ACL and settings before it drops anything" {
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    local q="${GREMION_ROOT}/runtime/reapply.query"
    [ -f "$q" ]
    grep -q 'aclexplode' "$q"
    grep -q 'datacl' "$q"
    grep -q 'pg_db_role_setting' "$q"
    grep -q "datname = 'ledger'" "$q"
}

@test "restore-module-db.sh puts the recorded database ACL and settings back after the create and before the load" {
    set_reapply \
        'REVOKE ALL ON DATABASE ledger FROM PUBLIC;' \
        'REVOKE ALL ON DATABASE ledger FROM app;' \
        'GRANT CONNECT ON DATABASE ledger TO m_ledger_app;' \
        'GRANT CONNECT ON DATABASE ledger TO app;' \
        "ALTER DATABASE ledger SET timezone TO 'UTC';"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    [ "$(tr '\n' ' ' <"${GREMION_ROOT}/runtime/order.log")" = "ddl reapply load " ]
    [ "$(cat "${GREMION_ROOT}/runtime/reapply.sql")" = "$(cat "${GREMION_ROOT}/runtime/reapply")" ]
    # one transaction, on the maintenance database, as the server superuser
    assert_recorded docker "exec -T modsvc psql -U modsuper -d postgres -v ON_ERROR_STOP=1 --single-transaction -v _reapply=1"
    [[ "$output" == *"database-level ACL and settings"* ]]
}

@test "restore-module-db.sh makes no reapply call for a database whose ACL and settings are the defaults" {
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    [ ! -f "${GREMION_ROOT}/runtime/reapply.sql" ]
    [ "$(tr '\n' ' ' <"${GREMION_ROOT}/runtime/order.log")" = "ddl load " ]
}

@test "restore-module-db.sh exits 1 when the database ACL read back after the restore differs from the one before" {
    set_reapply 'REVOKE ALL ON DATABASE ledger FROM PUBLIC;' 'GRANT CONNECT ON DATABASE ledger TO m_ledger_app;'
    : >"${GREMION_ROOT}/runtime/reapply.after"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"database-level ACL or settings"* ]]
}

@test "restore-module-db.sh exits 1 and says the database is not usable when the reapply fails" {
    set_reapply 'REVOKE ALL ON DATABASE ledger FROM PUBLIC;'
    printf '3\n' >"${GREMION_ROOT}/runtime/reapplyrc"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"could not reapply"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/loaded.sql" ]
}

# A setting the helper cannot write back faithfully (a list-valued setting with
# characters outside a safe set, a value with a line break) is not skipped: it
# is named, and the run is BLOCKED before the drop, --check included.
@test "restore-module-db.sh exits 3 BLOCKED for a database setting it cannot reproduce and drops nothing" {
    set_reapply "!setting 'search_path' of database ledger cannot be reproduced"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"search_path"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    run_check modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
}

# The statements are generated by the server from the catalog, with quote_ident
# and quote_literal, never by splicing a value into shell text.
@test "restore-module-db.sh builds the reapply statements with quote_ident and quote_literal on the server" {
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    local q="${GREMION_ROOT}/runtime/reapply.query"
    grep -q 'quote_ident' "$q"
    grep -q 'quote_literal' "$q"
    # psql runs the piped statements one by one: each needs its terminating
    # semicolon (a real server showed 'syntax error at or near REVOKE' without it)
    grep -q "|| ';'" "$q"
}

# Encoding, collation, ctype and locale provider live on the database row too,
# and a bare CREATE DATABASE takes the cluster's defaults from template1. The
# synapse database is created from template0 with locale C, and the module's
# boot check refuses any other collation or ctype, so a restore that put it back
# under the cluster locale reported success and left a stack that cannot start.
# WATCH IT FAIL: the helper used to run `CREATE DATABASE <db> OWNER <owner>`.
@test "restore-module-db.sh recreates the database from template0 with the locale the existing one had" {
    printf '%s\n' "$DBDEF_C" >"${GREMION_ROOT}/runtime/dbdef"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    assert_recorded docker "_create=${DBDEF_C}"
    # the statement is run from the variable, after the drop
    local d="${GREMION_ROOT}/runtime/ddl.sql"
    [ "$(grep -n 'DROP DATABASE' "$d" | head -n 1 | cut -d: -f1)" -lt "$(grep -n ":'_create'" "$d" | head -n 1 | cut -d: -f1)" ]
    [[ "$output" == *"encoding, collation and locale"* ]]
}

# The statement is generated by the server from the catalog (never spliced from
# shell text), covers every locale property of the row and reads the columns
# that exist only on some server versions through the row's JSON form.
@test "restore-module-db.sh builds the CREATE DATABASE statement on the server from the catalog" {
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 0 ]
    local q="${GREMION_ROOT}/runtime/dbdef.query"
    [ -f "$q" ]
    local w
    for w in pg_encoding_to_char datcollate datctype datlocprovider datlocale daticulocale daticurules \
             'TEMPLATE template0' 'format(' "datname = 'ledger'"; do
        grep -qF -- "$w" "$q" || { echo "query lacks: $w" >&2; return 1; }
    done
    grep -q '%I' "$q"
    grep -q '%L' "$q"
}

@test "restore-module-db.sh exits 1 when the locale read back after the restore differs from the one before" {
    printf '%s\n' "$DBDEF_C" >"${GREMION_ROOT}/runtime/dbdef"
    printf '%s\n' "$DBDEF_UTF8" >"${GREMION_ROOT}/runtime/dbdef.after"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [[ "$output" == *"encoding, collation or locale"* ]]
}

# A provider this helper does not know how to write back is named and BLOCKED
# before the drop, --check included; never recreated under another locale.
@test "restore-module-db.sh exits 3 BLOCKED for a locale it cannot reproduce and drops nothing" {
    printf '%s\n' "!locale provider 'x' of database ledger cannot be reproduced" >"${GREMION_ROOT}/runtime/dbdef"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
    [[ "$output" == *"BLOCKED:"* ]]
    [[ "$output" == *"locale provider"* ]]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
    run_check modsvc ledger "$DUMP"
    [ "$status" -eq 3 ]
}

@test "restore-module-db.sh exits 1 and drops nothing when the database definition cannot be read" {
    : >"${GREMION_ROOT}/runtime/dbdef"
    run_helper modsvc ledger "$DUMP"
    [ "$status" -eq 1 ]
    [ ! -f "${GREMION_ROOT}/runtime/ddl.sql" ]
}
