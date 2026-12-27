#!/usr/bin/env bash
# infra/host/lib/common.sh — shared primitives for every gremion-* host program.
#
# SOURCED, NEVER EXECUTED. It deliberately does NOT `set -euo pipefail`: shell
# options belong to the program, not to its library, and a library that flips
# them changes the behaviour of whatever sourced it. Every program under
# infra/host/bin/ sets strict mode itself, on its own second line, and
# test/host/common.bats asserts that.
#
# Sourcing convention (identical in every program):
#     SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
#     # shellcheck source=../lib/common.sh
#     . "$SCRIPT_DIR/../lib/common.sh"
# On the host that resolves to /opt/gremion/lib/common.sh, so bootstrap installs
# bin/ and lib/ as REAL FILES side by side — never symlinks, because
# ${BASH_SOURCE[0]} is the invoked path and a symlinked bin/ would resolve
# ../lib to a directory that does not exist.
#
# EXIT CODES (the whole gremion-* family):
#   0 success
#   1 an assertion or post-condition failed
#   2 usage, or a missing precondition (file, env key, tool)
#   3 blocked on an external step; the message begins "BLOCKED: "

GREMION_EXIT_OK=0
GREMION_EXIT_ASSERT=1
GREMION_EXIT_USAGE=2
GREMION_EXIT_BLOCKED=3
export GREMION_EXIT_OK GREMION_EXIT_ASSERT GREMION_EXIT_USAGE GREMION_EXIT_BLOCKED

if [[ -t 2 ]]; then
    C_OK=$'\033[32m'; C_BAD=$'\033[31m'; C_DIM=$'\033[2m'; C_OFF=$'\033[0m'
else
    C_OK=''; C_BAD=''; C_DIM=''; C_OFF=''
fi

info() { printf '%s[gremion]%s %s\n' "$C_DIM" "$C_OFF" "$*"; }
ok()   { printf '%s  OK%s   %s\n'   "$C_OK"  "$C_OFF" "$*"; }
bad()  { printf '%s  FAIL%s %s\n'   "$C_BAD" "$C_OFF" "$*" >&2; }

# die <msg> [code]
die() {
    bad "$1"
    exit "${2:-$GREMION_EXIT_ASSERT}"
}

# How many trailing lines of a failed command's output assert reproduces. Enough
# for a compose or openssl error, short enough that the FAIL line stays readable.
GREMION_ASSERT_TAIL_LINES=40

# assert <description> <command...>
# <description> names the POST-CONDITION being observed, not the action taken.
# "apt-get install returned 0" is not an assertion; "git is on PATH" is.
#
# The command's stdout AND stderr are captured and, when the post-condition does
# NOT hold, reproduced (prefixed, last $GREMION_ASSERT_TAIL_LINES lines) before
# the exit. A guard that reports only "X does not hold" and discards the reason
# costs a second trip to the host to find out why. On success the output is
# dropped: a passing assertion prints one line.
assert() {
    local what="$1"; shift
    local cap rc=0
    cap="$(mktemp)" || die "assert: could not create a temp file for command output" \
        "$GREMION_EXIT_ASSERT"
    if "$@" >"$cap" 2>&1; then
        rm -f "$cap"
        ok "$what"
    else
        rc=$?
        if [[ -s "$cap" ]]; then
            printf '       ---- output of: %s (exit %d, last %d lines) ----\n' \
                "$*" "$rc" "$GREMION_ASSERT_TAIL_LINES" >&2
            tail -n "$GREMION_ASSERT_TAIL_LINES" "$cap" | sed 's/^/       | /' >&2
        fi
        rm -f "$cap"
        die "$what" "$GREMION_EXIT_ASSERT"
    fi
}

require_root() {
    [[ "${EUID:-$(id -u)}" -eq 0 ]] || die "must run as root (or via sudo)" "$GREMION_EXIT_USAGE"
}

# need_cmd <name...> — names EVERY missing command, not just the first.
need_cmd() {
    local c missing=()
    for c in "$@"; do
        command -v "$c" >/dev/null 2>&1 || missing+=("$c")
    done
    if [[ ${#missing[@]} -gt 0 ]]; then
        die "missing required command(s): ${missing[*]}" "$GREMION_EXIT_USAGE"
    fi
}

gremion_root() {
    printf '%s\n' "${GREMION_ROOT:-/opt/gremion}"
}

# -- the signed release-1 waiver ledger (spec B S1.4/SG) - ONE parser --------
#
# The row shape of docs/ops/release-1-waivers.md is a machine contract: it is
# read at run time by infra/host/bin/gremion-verify and pinned by
# test/host/release-1-waivers.bats. It lives HERE, in the library both of them
# load, because two copies of a pattern drift in one direction only - the guard
# gets looser than the reader, and then a row the reader silently dropped is
# still counted green by the guard.
#
# Measured before this was shared: one markdown-legal escaped pipe inside a
# cell cost gremion-verify the `apex-dns` waiver - five printed where six were
# declared, `waivers[]` of length 5, exit 0 - while every suite stayed green.
# Under-reporting a waiver is precisely the "deployed read as gated" misreading
# the ledger exists to prevent.
#
# Row shape:
#   | `<id>` | SL:<n> | <GATE-ID> | <what is waived> | <why> | <lifted by> |
# (S is the section sign in the file itself; it is spelled out here because
# this comment is also read on terminals that mangle it.)

# A line that LOOKS like a waiver row: the id cell and the section-L cell,
# nothing more. It is deliberately looser than waiver_rows() below, because it
# is the floor the parse is measured against - a row that looks like a waiver
# and does not parse is a DROPPED waiver, not an absent one.
# NOTE the unescaped pipes: this is a BRE, and GNU grep reads `\|` there as
# ALTERNATION, not as a literal bar. Written the other way `^\|` matches every
# line in the file, the candidate count comes back 62, and the post-condition
# below turns into a permanent false alarm. Measured.
# shellcheck disable=SC2016  # the backticks are the ledger's own literal
# markdown code fences, not a command substitution.
WAIVER_ROW_CANDIDATE='^| `[a-z0-9-]\{1,\}` | §L:'

# waiver_candidate_count <ledger> -> how many lines look like a waiver row.
waiver_candidate_count() {
    grep -c "$WAIVER_ROW_CANDIDATE" "$1" 2>/dev/null || true
}

# waiver_rows <ledger> -> one `id|litem|gate|why` record per PARSED row.
# The caller compares its count with waiver_candidate_count and refuses to
# continue when they disagree; this function never decides that on its own.
# shellcheck disable=SC2016  # the sed script is deliberately literal: its
# backreferences are sed's, not the shell's, and must not expand here.
waiver_rows() {
    sed -n 's/^| `\([a-z0-9-]\{1,\}\)` | §L:\([0-9]\{1,\}\) | \(G[0-9]-[A-Z]\{1,\}\) | \([^|]*\) |.*/\1|\2|\3|\4/p' \
        "$1"
}

# fs_carries_modes <dir>
# 0 when the filesystem under <dir> really stores POSIX permission bits.
# Git Bash on NTFS does not, so a 0600 assertion there would be a lie; the mode
# post-condition is asserted on Debian and skipped (loudly) elsewhere.
#
# The probe answers exactly one question: does this filesystem PERSIST a mode it
# was given? A chmod that failed answers nothing, so it is fatal here rather
# than folded into "no modes". Read the other way it would silently disable
# every 0600/0700 post-condition on a host that does carry modes — the guard
# still installed, still green, enforcing nothing. Only a chmod that SUCCEEDS
# and does not stick returns 1.
fs_carries_modes() {
    local dir="$1" probe rc=1
    probe="${dir}/.mode-probe.$$"
    : > "$probe" 2>/dev/null || return 1
    if ! chmod 600 "$probe" 2>/dev/null; then
        rm -f "$probe"
        die "fs_carries_modes: chmod 600 failed on ${probe} — the mode probe is inconclusive, not negative" \
            "$GREMION_EXIT_ASSERT"
    fi
    [[ "$(stat -c '%a' "$probe" 2>/dev/null)" == "600" ]] && rc=0
    rm -f "$probe"
    return "$rc"
}

# atomic_write <path> <mode>
# Body on stdin. Writes <path>.tmp, chmods it, then renames it over <path>.
# The rename is atomic within one filesystem, so no reader — Traefik's file
# watcher above all — ever observes a half-written file.
atomic_write() {
    local path="${1:-}" mode="${2:-}" dir tmp
    [[ -n "$path" && -n "$mode" ]] \
        || die "atomic_write: usage: atomic_write <path> <mode>" "$GREMION_EXIT_USAGE"
    dir="$(dirname "$path")"
    [[ -d "$dir" ]] \
        || die "atomic_write: directory does not exist: ${dir}" "$GREMION_EXIT_USAGE"
    tmp="${path}.tmp"
    # Every step is checked by hand. Callers run this as the tail of a
    # pipeline, usually inside `if ! ... | atomic_write`, and bash ignores
    # errexit in that context: a `cat` whose redirection fails (a directory
    # at <path>.tmp, a full disk) would otherwise fall through to chmod and
    # mv, rename whatever sits at <path>.tmp into place and return 0. The
    # caller would then report a written file that is not there.
    #
    # A symlink left at <path>.tmp would send the write through it and then
    # install the link itself; it is removed first. `mv -T` refuses to move
    # the file INTO a directory that occupies <path> (plain `mv -f` would,
    # and return 0). Nothing here removes a directory it did not create.
    if [[ -L "$tmp" ]] && ! rm -f -- "$tmp"; then
        return 1
    fi
    if ! cat > "$tmp"; then
        if [[ -f "$tmp" ]]; then rm -f -- "$tmp"; fi
        return 1
    fi
    if ! chmod "$mode" "$tmp"; then
        rm -f -- "$tmp"
        return 1
    fi
    if ! mv -f -T "$tmp" "$path"; then
        rm -f -- "$tmp"
        return 1
    fi
}

# Where the env templates live. In a source tree or release checkout that is
# <lib>/../templates/env. The INSTALLED layout (bootstrap puts only bin/ and
# lib/ under /opt/gremion) has none there, so the active release's copy under
# <root>/current is tried next. GREMION_ENV_TEMPLATE_DIR overrides both, and is
# then the ONLY place looked in.
GREMION_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

env_template_dirs() {
    if [[ -n "${GREMION_ENV_TEMPLATE_DIR:-}" ]]; then
        printf '%s\n' "$GREMION_ENV_TEMPLATE_DIR"
        return 0
    fi
    printf '%s\n' "${GREMION_LIB_DIR}/../templates/env" \
        "$(gremion_root)/current/infra/host/templates/env"
}

# env_template_name <env-file> -> the template file name a host env file is
# rendered from, or nothing for a file that is not one of the five.
env_template_name() {
    case "$(basename "$1")" in
        state.env)                  printf '%s\n' state.env.tmpl ;;
        app-blue.env|app-green.env) printf '%s\n' app.env.tmpl ;;
        mail.env)                   printf '%s\n' mail.env.tmpl ;;
        ops.env)                    printf '%s\n' ops.env.tmpl ;;
        *) ;;
    esac
}

# env_template_for <env-file> -> the first existing template for it along
# env_template_dirs, or nothing (not one of the five, or no template reachable).
env_template_for() {
    local name dir
    name="$(env_template_name "$1")"
    [[ -n "$name" ]] || return 0
    while IFS= read -r dir; do
        if [[ -f "${dir}/${name}" ]]; then
            printf '%s\n' "${dir}/${name}"
            return 0
        fi
    done < <(env_template_dirs)
}

# secret_marked_keys <template> -> every key whose template value carries a
# generated sentinel (CHANGE_ME_GEN_), whole or embedded (a URL's password).
secret_marked_keys() {
    grep -E '^[A-Za-z_][A-Za-z0-9_]*=.*CHANGE_ME_GEN_' "$1" | sed 's/=.*//' || true
}

# load_env <file> [<template>]
# THE single env reader under infra/host/ (spec B section 6, TRD-039; a guard in
# test/host/validate-env.bats fails on a second one). Exports every KEY=VALUE.
# Refuses, with exit 2:
#   - a missing file
#   - any line that is not a comment, blank, or KEY=VALUE. The line itself is
#     never echoed, only its number: a malformed line may hold a secret.
#   - ANY duplicate key. StuRaOS #476: validate-env.sh read the FIRST occurrence
#     (head -n1) while compose takes the LAST, so the validator and the
#     container disagreed about which value was live. Here a duplicate is never
#     resolved, it is refused.
#   - any value beginning CHANGE_ME_ , unless ALLOW_SENTINELS=1. That is the
#     one gate that makes the two-shape sentinel scheme of section G real:
#     an env file the operator has not finished filling in cannot be loaded.
#   - an EMPTY value for a key the template marks secret (its template value
#     carries CHANGE_ME_GEN_). ALLOW_SENTINELS does not waive this: an empty
#     secret is not an unfinished file, it is a broken one. The template is
#     <template> when given -- then it MUST exist -- else the one the file name
#     maps to (state.env, app-blue.env, app-green.env, mail.env, ops.env),
#     looked up along env_template_dirs; with GREMION_ENV_TEMPLATE_DIR set it
#     must exist there too.
#     ONE deliberate exception: an installed program (no templates beside
#     lib/) with no release under <root>/current cannot find the template at
#     all. Refusing there would stop gremion-verify and gremion-backup on the
#     host itself, so load_env says LOUDLY on stderr that this one check did
#     not run, and runs every other refusal. gremion-validate-env, the gate an
#     operator runs before `up`, never takes this exception.
load_env() {
    local file="${1:-}" tmpl="${2:-}"
    [[ -n "$file" ]] || die "load_env: usage: load_env <file> [<template>]" "$GREMION_EXIT_USAGE"
    [[ -f "$file" ]] || die "load_env: no such env file: ${file}" "$GREMION_EXIT_USAGE"

    if [[ -z "$tmpl" && -n "$(env_template_name "$file")" ]]; then
        tmpl="$(env_template_for "$file")"
        if [[ -z "$tmpl" ]]; then
            if [[ -n "${GREMION_ENV_TEMPLATE_DIR:-}" ]]; then
                die "load_env: ${file}: no $(env_template_name "$file") template in GREMION_ENV_TEMPLATE_DIR=${GREMION_ENV_TEMPLATE_DIR}; cannot tell which keys are secret" \
                    "$GREMION_EXIT_USAGE"
            fi
            printf '%s  WARN%s load_env: %s: no %s reachable (not beside lib/, not under %s/current); the empty-secret check did NOT run -- run gremion-validate-env from a release tree\n' \
                "$C_BAD" "$C_OFF" "$file" "$(env_template_name "$file")" "$(gremion_root)" >&2
        fi
    fi
    local -A secret_key=()
    if [[ -n "$tmpl" ]]; then
        [[ -f "$tmpl" ]] \
            || die "load_env: ${file}: its template ${tmpl} is missing; cannot tell which keys are secret" \
                "$GREMION_EXIT_USAGE"
        local k
        while IFS= read -r k; do
            [[ -n "$k" ]] && secret_key["$k"]=1
        done < <(secret_marked_keys "$tmpl")
    fi

    local dupes
    dupes="$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$file" \
             | sed 's/=.*//' | sort | uniq -d || true)"
    if [[ -n "$dupes" ]]; then
        bad "load_env: ${file}: duplicate key(s):"
        # shellcheck disable=SC2086
        printf '    %s\n' $dupes >&2
        exit "$GREMION_EXIT_USAGE"
    fi

    # Read the waiver ONCE, before the file can say anything: a file line
    # `ALLOW_SENTINELS=1` would otherwise be exported mid-loop and waive the
    # refusal for every line after it.
    local allow_sentinels="${ALLOW_SENTINELS:-0}"
    local line key value n=0
    while IFS= read -r line || [[ -n "$line" ]]; do
        n=$((n + 1))
        line="${line%$'\r'}"
        [[ "$line" =~ ^[[:space:]]*(#.*)?$ ]] && continue
        if [[ ! "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; then
            bad "load_env: ${file}: line ${n} is not KEY=VALUE (content not shown)"
            exit "$GREMION_EXIT_USAGE"
        fi
        key="${line%%=*}"
        value="${line#*=}"
        # Keys that steer this loader, the shell, the dynamic linker or this
        # library's own state (exit codes, colours) are not configuration:
        # exported, they would change how every later line -- and the verdict
        # of the program that loaded the file -- is judged.
        case "$key" in
            ALLOW_SENTINELS|GREMION_ENV_TEMPLATE_DIR|PATH|IFS|ENV|BASH_ENV|BASH_*|SHELLOPTS|BASHOPTS|PS4|LD_*|\
            GREMION_EXIT_*|GREMION_LIB_DIR|GREMION_ASSERT_TAIL_LINES|WAIVER_ROW_CANDIDATE|C_OK|C_BAD|C_DIM|C_OFF)
                bad "load_env: ${file}: line ${n} sets ${key}, which an env file may not set"
                exit "$GREMION_EXIT_USAGE"
                ;;
        esac
        # strip one layer of matching quotes, the way compose --env-file does
        if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then
            value="${value:1:${#value}-2}"
        fi
        if [[ -z "${value//[[:space:]]/}" && -n "${secret_key[$key]:-}" ]]; then
            bad "load_env: ${file}: ${key} is empty, but its template marks it a generated secret"
            exit "$GREMION_EXIT_USAGE"
        fi
        if [[ "$value" == CHANGE_ME_* && "$allow_sentinels" != "1" ]]; then
            bad "load_env: ${file}: ${key} still holds the sentinel ${value}"
            exit "$GREMION_EXIT_USAGE"
        fi
        export "${key}=${value}"
    done < "$file"
}

# state_kc_cid <stack> -> the id of the ONE running Keycloak container of the
# <stack>-state compose project (TASK-015, Q12). Found by its compose labels,
# never by a name: only the mail project sets container_name, so the real name
# is <stack>-state-keycloak-1 and every `docker inspect <stack>-state-keycloak`
# answered "no such object". Its kcadm serves under the /auth relative path
# (docker-compose.yml KC_HTTP_RELATIVE_PATH), so callers use
# --server http://127.0.0.1:8080/auth. Returns 1 with no output when none, or
# more than one, is running; 2 when docker itself could not be asked.
# Used by gremion-mail-bringup, gremion-neuter and gremion-vendor-mail.
state_kc_cid() {
    # Not named `stack`: every program that sources this library reads the
    # env's STACK, and shellcheck (SC2153) reads a lowercase twin as a typo.
    local kc_stack="$1" ids n
    ids="$(docker ps -q --filter "label=com.docker.compose.project=${kc_stack}-state" \
                        --filter "label=com.docker.compose.service=keycloak")" || return 2
    n="$(printf '%s\n' "$ids" | sed '/^[[:space:]]*$/d' | wc -l)"
    [[ "$n" -eq 1 ]] || return 1
    printf '%s\n' "${ids//[[:space:]]/}"
}

# executor_unit_action <restart|try-restart> - (re)start gremion-executor.service
# where a release becomes usable. A host without the unit (a scratch tree, a
# test) is a skip; a systemctl failure is a warning, never a failed deploy/init.
executor_unit_action() {
    local action="${1:?restart|try-restart}" unit=/etc/systemd/system/gremion-executor.service
    command -v systemctl >/dev/null 2>&1 && [[ -f "$unit" ]] || return 0
    local -a sc=(systemctl)
    [[ "${EUID:-$(id -u)}" -eq 0 ]] || sc=(sudo -n systemctl)
    "${sc[@]}" "$action" gremion-executor.service         || printf 'WARNING: systemctl %s gremion-executor.service failed; start it by hand
' "$action" >&2
    return 0
}

# ca_bundle_problem <pem file> [seconds] - is <file> fit to be the operator CA
# bundle the edge verifies client certificates against? Prints the FIRST reason
# it is not, as a phrase that completes "<file> ...", and returns 1; prints
# nothing and returns 0 when it is fit. Every certificate in the file is held to
# the same rules, not only the first: no private key anywhere in the file, at
# least one PEM certificate, each one readable, a CA (basicConstraints CA:TRUE)
# and still valid for <seconds> more seconds (default 0: not expired). Used by
# gremion-render, gremion-verify and gremion-operator-ca, so that the three agree.
ca_bundle_problem() {
    local f="$1" secs="${2:-0}" tmp n i c
    if [[ -d "$f" || ! -f "$f" || ! -s "$f" ]]; then printf 'is missing or empty'; return 1; fi
    if grep -q 'PRIVATE KEY' "$f"; then printf 'contains a private key'; return 1; fi
    tmp="$(mktemp -d)" || { printf 'could not be examined (no temporary directory)'; return 1; }
    awk -v d="$tmp" '/BEGIN CERTIFICATE/ {n++; on=1} on {print > (d "/c" n ".pem")} /END CERTIFICATE/ {on=0}' "$f"
    n="$(find "$tmp" -name 'c*.pem' | wc -l | tr -d '[:space:]')"
    if [[ "$n" -lt 1 ]]; then rm -rf -- "$tmp"; printf 'holds no PEM certificate'; return 1; fi
    for (( i = 1; i <= n; i++ )); do
        c="${tmp}/c${i}.pem"
        if ! openssl x509 -in "$c" -noout >/dev/null 2>&1; then
            rm -rf -- "$tmp"; printf 'holds a certificate (#%s of %s) that cannot be read' "$i" "$n"; return 1
        fi
        if ! openssl x509 -in "$c" -noout -ext basicConstraints 2>/dev/null | grep -q 'CA:TRUE'; then
            rm -rf -- "$tmp"; printf 'holds a certificate (#%s of %s) that is not a CA certificate (basicConstraints CA:TRUE)' "$i" "$n"; return 1
        fi
        if ! openssl x509 -in "$c" -noout -checkend "$secs" >/dev/null 2>&1; then
            rm -rf -- "$tmp"
            if [[ "$secs" -gt 0 ]]; then printf 'holds a certificate (#%s of %s) that expires within %s days' "$i" "$n" "$(( secs / 86400 ))"
            else printf 'holds a certificate (#%s of %s) that has expired' "$i" "$n"; fi
            return 1
        fi
    done
    rm -rf -- "$tmp"
    return 0
}

# compose_file_names <env file> -> the basename of every entry of the file's
# COMPOSE_FILE line (the last one), one per line; nothing when the key is absent.
# A reader for agreement checks, NOT a validator: gremion-deploy's
# compose_file_basenames is the strict one that refuses spellings compose reads
# differently.
compose_file_names() {
    local f="$1" v e
    local -a parts=()
    [[ -f "$f" ]] || return 0
    v="$(tr -d '\r' < "$f" | grep -E '^COMPOSE_FILE=' | tail -n 1 || true)"
    v="${v#COMPOSE_FILE=}"; v="${v#\"}"; v="${v%\"}"
    [[ -n "$v" ]] || return 0
    IFS=':' read -r -a parts <<< "$v"
    for e in "${parts[@]}"; do
        [[ -n "$e" ]] && printf '%s\n' "${e##*/}"
    done
    return 0
}

# control_panel_key_of <env file> <KEY> -> the value of KEY in the file, nothing when
# the file or the key is absent. THE reader of the two control panel keys for every
# tool that does not source the file through load_env (gremion-render for the app
# envs, gremion-deploy, gremion-tenant, gremion-operator-ca): a trailing CR is dropped
# and ONE layer of matching quotes is stripped, as load_env and `docker compose
# --env-file` do, so that KEY="https://control.<domain>" and KEY="" mean the same thing
# to every tool and to the panel's ORIGIN. A private reader per tool is how one of them
# took the quotes into the value. A key that appears on more than one line is REFUSED
# (exit 2 inside the command substitution that calls it: a caller writes
# `v="$(control_panel_origin_of ...)" || exit $?`, because errexit is off inside a nested
# substitution and in an `if` or `||` context), the way load_env refuses a duplicate key:
# compose would take the last line and a tool that took the first would name another host,
# and nobody can tell which line was meant.
control_panel_key_of() {
    local f="$1" k="$2" v n
    [[ -f "$f" ]] || return 0
    n="$(tr -d '\r' < "$f" | grep -cE "^${k}=" || true)"
    if (( n > 1 )); then
        die "${f}: ${k} is set on ${n} lines; keep one (the control panel keys are read from one line, as load_env reads every key)" "$GREMION_EXIT_USAGE"
    fi
    v="$(tr -d '\r' < "$f" | grep -E "^${k}=" | tail -n 1 || true)"
    v="${v#"${k}"=}"
    if [[ "$v" == \"*\" || "$v" == \'*\' ]]; then v="${v:1:${#v}-2}"; fi
    printf '%s' "$v"
}

control_panel_origin_of() { control_panel_key_of "$1" CONTROL_PANEL_ORIGIN; }

# control_panel_host_of <env file> -> CONTROL_PANEL_HOST in the file, read as above.
control_panel_host_of() { control_panel_key_of "$1" CONTROL_PANEL_HOST; }

# control_panel_host_problem <host> <platform domain> [<tenant hosts file>] [<pilot host>]
# -> prints what is wrong with <host> as the control panel's host and returns 1;
# prints nothing and returns 0 when it is acceptable. A lowercase DNS host name of
# at least two labels: no wildcard, port, scheme, path, user part, trailing dot,
# white space or IP literal (the last label of a host name is never all digits,
# which refuses every IPv4 literal; an IPv6 literal has a colon). It must not be a
# name the platform or a customer is served on: the platform domain, the platform's
# own labels (www, sales, mail, rs1, mta-sts, autoconfig, autodiscover), the video
# relay's customer host (PILOT_TENANT_HOST), or a line of the tenant hosts file. A
# name the operator gives a customer LATER cannot be seen here: the runbook says not
# to.
control_panel_host_problem() {
    local h="$1" apex="${2:-}" tfile="${3:-}" pilot="${4:-}" label line t
    local label_re='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
    local -a labels=()
    if [[ -z "$h" ]]; then printf 'it is empty'; return 1; fi
    if [[ "$h" == *'*'* ]]; then printf 'a wildcard is not a host name'; return 1; fi
    if [[ "$h" == *://* || "$h" == *'@'* ]]; then printf 'it carries a scheme or a user part: give the bare host name, not a URL'; return 1; fi
    if [[ "$h" == */* || "$h" == *'?'* || "$h" == *'#'* ]]; then printf 'it carries a path or a query: give the bare host name'; return 1; fi
    if [[ "$h" == *:* ]]; then printf 'it carries a port (or is an IPv6 literal): give the bare host name'; return 1; fi
    if [[ "$h" == *. ]]; then printf 'it ends in a dot: give the host name without the trailing dot'; return 1; fi
    if [[ "$h" == *[[:space:]]* ]]; then printf 'it contains white space'; return 1; fi
    if [[ "$h" != "${h,,}" ]]; then printf 'it is not lowercase'; return 1; fi
    if (( ${#h} > 253 )); then printf 'it is longer than 253 characters'; return 1; fi
    IFS='.' read -r -a labels <<< "$h"
    if (( ${#labels[@]} < 2 )); then printf 'it is a single label: give a full host name'; return 1; fi
    for label in "${labels[@]}"; do
        if [[ ! "$label" =~ $label_re ]]; then
            printf 'it is not a DNS host name (label "%s": lowercase letters, digits and hyphens only, none at either end)' "$label"
            return 1
        fi
    done
    if [[ "${labels[${#labels[@]}-1]}" =~ ^[0-9]+$ ]]; then printf 'it is an IP address, not a host name'; return 1; fi
    if [[ -n "$apex" ]]; then
        if [[ "$h" == "$apex" ]]; then printf 'it is the platform domain itself'; return 1; fi
        for label in www sales mail rs1 mta-sts autoconfig autodiscover; do
            if [[ "$h" == "${label}.${apex}" ]]; then printf 'it is the platform host %s.%s' "$label" "$apex"; return 1; fi
        done
    fi
    if [[ -n "$pilot" && "$h" == "${pilot,,}" ]]; then printf 'it is the customer host PILOT_TENANT_HOST'; return 1; fi
    if [[ -n "$pilot" && "$h" == "turn.${pilot,,}" ]]; then printf 'it is the video relay host turn.PILOT_TENANT_HOST'; return 1; fi
    if [[ -n "$tfile" && -f "$tfile" ]]; then
        while IFS= read -r line || [[ -n "$line" ]]; do
            t="${line%%#*}"
            t="$(printf '%s' "$t" | tr -d '[:space:]')"; t="${t,,}"
            if [[ -n "$t" && "$t" == "$h" ]]; then printf 'it is a customer host (a line of %s)' "$tfile"; return 1; fi
        done < "$tfile"
    fi
    return 0
}

# resolve_control_panel_host -> prints THE control panel host and returns 0, or prints
# why it is refused and returns 1. CONTROL_PANEL_HOST (state.env, exported by load_env)
# empty or absent means the default control.<PLATFORM_DOMAIN>, so an install that never
# set it behaves exactly as before; set, it names a host that may lie OUTSIDE the
# platform domain (the pilot's platform domain is a sub-domain, and the operator wants
# the panel on a name beside it) and is validated by control_panel_host_problem. The one
# value the router's Host rule, the certificate host, the host pin, the ORIGIN the panel
# answers and every verifier check are built from.
resolve_control_panel_host() {
    local h="${CONTROL_PANEL_HOST:-}" why
    if [[ -z "$h" ]]; then
        [[ -n "${PLATFORM_DOMAIN:-}" ]] || { printf 'PLATFORM_DOMAIN is not set'; return 1; }
        printf 'control.%s' "$PLATFORM_DOMAIN"
        return 0
    fi
    if ! why="$(control_panel_host_problem "$h" "${PLATFORM_DOMAIN:-}" "$(gremion_root)/etc/tenant-hosts.txt" "${PILOT_TENANT_HOST:-}")"; then
        printf 'CONTROL_PANEL_HOST is refused: %s' "$why"
        return 1
    fi
    printf '%s' "$h"
}

# ---------------------------------------------------------------------------
# SECONDARY_TENANT_HOSTS (state.env, optional): extra customer hosts, each a
# core-only customer
# ---------------------------------------------------------------------------
# PILOT_TENANT_HOST is the install's one customer host: collabora, the call and
# office URLs, the video relay, Synapse's and Nextcloud's login provider and the
# leaves' public base URL carry it. The operator may allow further hosts, each for
# a customer that knowingly has no chat, files, office editing, video or votes (the
# modules that live on the shared Synapse and Nextcloud). The list is read from
# state.env only, never from a request.

# The modules a customer on a secondary host may enable with no further say-so: the
# leaves that keep their data in their own database and never reach the shared Synapse
# or Nextcloud for what they are for, and never write the customer host into a link.
# DEFAULT DENY: a module that is not named here (a new one included) is refused there
# unless the install opts it in (SECONDARY_TENANT_MODULES_SET below). Calendar stays:
# its pages and data are the customer's own; only the optional CalDAV mirror into the
# shared Nextcloud has no collection there (created by `gremion-services wire`, which
# refuses such a customer), so nothing is written to the shared service.
SECONDARY_HOST_MODULES="board calendar"

# The same split in the app's own vocabulary: the manifest ids (config.modules keys) that a secondary-host
# customer's tenant config is created with switched OFF. A customer's config reads every toggleable module as
# ON until it says otherwise, whatever the platform enabled, so refusing the enable alone leaves the routes
# open. scripts/check-panel-host-reserved.test.mjs pins this list and SECONDARY_HOST_MODULES against the
# manifests under modules/*/app: a manifest id that is in neither fails the check.
# shellcheck disable=SC2034  # read by infra/host/lib/executor/handlers/create.sh, which sources this file
SECONDARY_HOST_MODULES_OFF="content elections files handover messages newsletter vault votes"

# OPT-IN (state.env SECONDARY_TENANT_MODULES, optional, space-separated catalogue ids): a module a customer on a
# secondary host may have once the install names it. The set is FIXED here: an id outside it is never allowed,
# whatever the key says. In it: files, votes and messaging (the shared Nextcloud and Synapse; messaging needs
# three switches, secondary_tenant_modules_problem), content and publishing, and handover. The mail links of content
# and of the newsletter (the unsubscribe link) are built from the SENDING customer's own host, asked of the kernel
# through the link-base callback, so they need no process-wide host. Their drafts live on the shared
# Nextcloud: the news drafts are keyed per customer, and publishing is listed in the key only once its newsletter
# drafts are keyed per customer too. The handover reaches no shared service and writes no host into a link: its
# leaf opens the customer's own database (t_<tenant>__handover) by tenant id, and the app resolves the customer by
# the request host like every module. Not in the set: elections and vault. The key
# absent or empty: exactly the default deny above.
# shellcheck disable=SC2034  # read by scripts/check-panel-host-reserved.test.mjs, which pins it against the manifests
SECONDARY_TENANT_MODULES_SET="files votes messaging content publishing handover"

# secondary_optin_manifest_id <catalogue id> -> prints the manifest id (the app's config.modules key) of an
# opt-in id, the vocabulary of SECONDARY_HOST_MODULES_OFF (the catalogue ids messaging and publishing are the
# manifest ids messages and newsletter); returns 1 for anything outside the fixed set.
secondary_optin_manifest_id() {
    case "${1:-}" in
        files)     printf '%s' files ;;
        votes)     printf '%s' votes ;;
        messaging) printf '%s' messages ;;
        content)   printf '%s' content ;;
        publishing) printf '%s' newsletter ;;
        handover)  printf '%s' handover ;;
        *) return 1 ;;
    esac
}

# secondary_host_module_allowed <module> -> 0 when a customer on a secondary host may enable it: a core module,
# or an id of the fixed opt-in set that SECONDARY_TENANT_MODULES lists. The variable is set from state.env by
# secondary_optin_load (which validates it); unset or empty, only the core modules are allowed.
secondary_host_module_allowed() {
    local m="${1:-}" a
    local -a optin=()
    [[ -n "$m" ]] || return 1
    for a in $SECONDARY_HOST_MODULES; do
        [[ "$m" == "$a" ]] && return 0
    done
    secondary_optin_manifest_id "$m" >/dev/null || return 1
    read -r -a optin <<< "${SECONDARY_TENANT_MODULES:-}"
    for a in ${optin[@]+"${optin[@]}"}; do
        [[ "$m" == "$a" ]] && return 0
    done
    return 1
}

# secondary_host_modules_pinned_off -> prints, one per line, the manifest ids a secondary-host customer is
# created with switched OFF and pinned off: SECONDARY_HOST_MODULES_OFF less the opted-in ids. With no opt-in it
# is that list, in its order.
secondary_host_modules_pinned_off() {
    local m c opted=" " id
    local -a optin=()
    read -r -a optin <<< "${SECONDARY_TENANT_MODULES:-}"
    for c in ${optin[@]+"${optin[@]}"}; do
        id="$(secondary_optin_manifest_id "$c")" || continue
        opted+="${id} "
    done
    for m in $SECONDARY_HOST_MODULES_OFF; do
        [[ "$opted" == *" ${m} "* ]] || printf '%s\n' "$m"
    done
}

# secondary_tenant_modules_problem <list> <SECONDARY_TENANT_HOSTS> <SYNAPSE_JWT_LOGIN> <MATRIX_IDENTITY of
# app-blue.env> <MATRIX_IDENTITY of app-green.env> -> prints what is wrong with the opt-in and returns 1; prints
# nothing and returns 0 when it is acceptable (an empty list is: the feature is off). The list is space-
# separated ids of the fixed set, no id twice; it needs SECONDARY_TENANT_HOSTS; messaging also needs Synapse's
# JWT login off and the namespaced Matrix identity on both colours, and the output names only the switches that
# are missing. Entries are named by position, never by value.
secondary_tenant_modules_problem() {
    local list="${1:-}" hosts="${2:-}" jwt="${3:-}" blue="${4:-}" green="${5:-}" e n=0 k joined=""
    local -a entries=() missing=()
    [[ -n "${list//[[:space:]]/}" ]] || return 0
    if [[ -z "$hosts" ]]; then
        printf 'it needs SECONDARY_TENANT_HOSTS: a module of a secondary host is meaningless without a secondary host'
        return 1
    fi
    read -r -a entries <<< "$list"
    for e in "${entries[@]}"; do
        n=$((n + 1))
        if ! secondary_optin_manifest_id "$e" >/dev/null; then
            printf 'entry %s: not an id of the opt-in set (%s; separate them with spaces, lower case)' "$n" "$SECONDARY_TENANT_MODULES_SET"
            return 1
        fi
        for (( k = 1; k < n; k++ )); do
            if [[ "${entries[k-1]}" == "$e" ]]; then
                printf 'entry %s: it is a duplicate of entry %s' "$n" "$k"
                return 1
            fi
        done
        if [[ "$e" == messaging ]]; then
            [[ "$jwt" == off ]] || missing+=("SYNAPSE_JWT_LOGIN=off in state.env")
            [[ "$blue" == namespaced ]] || missing+=("MATRIX_IDENTITY=namespaced in app-blue.env")
            [[ "$green" == namespaced ]] || missing+=("MATRIX_IDENTITY=namespaced in app-green.env")
            if (( ${#missing[@]} > 0 )); then
                for k in "${missing[@]}"; do joined+="${joined:+; }${k}"; done
                printf 'entry %s: messaging needs %s' "$n" "$joined"
                return 1
            fi
        fi
    done
    return 0
}

# secondary_optin_load <state.env> -> sets SECONDARY_TENANT_MODULES to the VALIDATED opt-in of that file ("" when
# the file is absent, the key is absent or empty), whatever the caller's environment held, and returns 0. A refused
# opt-in leaves it empty, sets SECONDARY_OPTIN_WHY to the reason (no value in it) and returns 1; the caller says
# so in its own words. The one reader of the key for the create and the module guard: it reads state.env, and the
# app-blue.env / app-green.env beside it for the messaging switch, never a request.
# shellcheck disable=SC2034  # SECONDARY_OPTIN_WHY is read by create.sh and customer-ops.sh, which source this file
secondary_optin_load() {
    local state="${1:-}" dir list hosts jwt blue green why
    SECONDARY_TENANT_MODULES=""
    SECONDARY_OPTIN_WHY=""
    [[ -f "$state" ]] || return 0
    dir="$(dirname "$state")"
    list="$(control_panel_key_of "$state" SECONDARY_TENANT_MODULES)" || exit $?
    [[ -n "${list//[[:space:]]/}" ]] || return 0
    hosts="$(control_panel_key_of "$state" SECONDARY_TENANT_HOSTS)" || exit $?
    jwt="$(control_panel_key_of "$state" SYNAPSE_JWT_LOGIN)" || exit $?
    blue="$(control_panel_key_of "${dir}/app-blue.env" MATRIX_IDENTITY)" || exit $?
    green="$(control_panel_key_of "${dir}/app-green.env" MATRIX_IDENTITY)" || exit $?
    if why="$(secondary_tenant_modules_problem "$list" "$hosts" "$jwt" "$blue" "$green")"; then
        SECONDARY_TENANT_MODULES="$list"
        return 0
    fi
    SECONDARY_OPTIN_WHY="$why"
    return 1
}

# secondary_hosts_has <list> <host> -> 0 when <host> equals ONE entry of the comma-separated
# list, compared whole and case-insensitively (the right side is quoted: never a glob or a
# substring). An empty host or an empty entry matches nothing.
secondary_hosts_has() {
    local list="${1:-}" h="${2:-}" e
    local -a entries=()
    [[ -n "$h" && -n "$list" ]] || return 1
    h="${h,,}"
    IFS=',' read -r -a entries <<< "$list"
    for e in ${entries[@]+"${entries[@]}"}; do
        [[ -n "$e" && "${e,,}" == "$h" ]] && return 0
    done
    return 1
}

# secondary_hosts_problem <list> <platform domain> <pilot host> <control host>
# -> prints what is wrong with the list and returns 1; prints nothing and returns 0 when it
# is acceptable (an empty list is: the feature is off). Every entry must be a lowercase DNS
# host name (control_panel_host_problem: no scheme, port, path, wildcard, upper case, white
# space, IP literal, trailing dot) that is not the platform domain, a platform host, the
# customer host PILOT_TENANT_HOST or its video relay turn.<it>, nor the control panel's
# host; no entry twice; no empty entry. Entries are named by position, never by value.
secondary_hosts_problem() {
    local list="${1:-}" apex="${2:-}" pilot="${3:-}" control="${4:-}" e why n=0 m
    local -a entries=()
    [[ -n "$list" ]] || return 0
    if [[ "$list" == ,* || "$list" == *, || "$list" == *,,* ]]; then
        printf 'it has an empty entry (a leading, doubled or trailing comma)'
        return 1
    fi
    IFS=',' read -r -a entries <<< "$list"
    for e in "${entries[@]}"; do
        n=$((n + 1))
        if ! why="$(control_panel_host_problem "$e" "$apex" "" "$pilot")"; then
            printf 'entry %s: %s' "$n" "$why"
            return 1
        fi
        if [[ -n "$control" && "$e" == "${control,,}" ]]; then
            printf 'entry %s: it is the control panel host' "$n"
            return 1
        fi
        for (( m = 1; m < n; m++ )); do
            if [[ "${entries[m-1]}" == "$e" ]]; then
                printf 'entry %s: it is a duplicate of entry %s' "$n" "$m"
                return 1
            fi
        done
    done
    return 0
}

# -- the look at the sign-in page ---------------------------------------------
# ONE look, shared by gremion-verify and by the clean-up after a release
# (lib/cd/watch.sh): the authorization page of a realm, asked for through the
# edge, is 200 and holds a form. Nobody signs in: no name, no password, and the
# code challenge is the published example of RFC 7636 (nothing is exchanged).

# signin_customers ROUTERS_JSON - "<sign-in host> <realm>" for every customer's
# realm router (tenant-<slug>.kc@file, the realm is the slug) of the edge's
# router list.
signin_customers() {
    printf '%s' "$1" | jq -r '.[]
        | select(.name | test("^tenant-[a-z0-9-]{1,30}\\.kc@file$"))
        | (.name | ltrimstr("tenant-") | rtrimstr(".kc@file")) as $realm
        | (.rule // "" | capture("^Host\\(`(?<h>[a-z0-9.-]+)`\\)")) as $rule
        | "\($rule.h) \($realm)"' 2>/dev/null
}

# signin_look HOST PORT EDGE_IP REALM CLIENT REDIRECT_URI SECONDS [CURL_OPTION ...]
# Prints one word: ok, no_answer, http_<status> or no_form. The page is held in
# memory, curl's stderr (it names the host) is discarded.
signin_look() {
    local host="$1" port="$2" ip="$3" realm="$4" client="$5" redirect="$6" t="$7"
    shift 7
    local base="https://${host}" resolve query out code
    [[ "$port" == 443 ]] || base="${base}:${port}"
    if [[ "$ip" == *:* ]]; then resolve="${host}:${port}:[${ip}]"; else resolve="${host}:${port}:${ip}"; fi
    redirect="${redirect//:/%3A}"
    query="client_id=${client}&redirect_uri=${redirect//\//%2F}&response_type=code&scope=openid&state=signin-look"
    query="${query}&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256"
    out="$(curl -sS --max-time "$t" --connect-timeout "$t" --max-filesize 262144 "$@" \
        --resolve "$resolve" -w $'\n%{http_code}' \
        "${base}/auth/realms/${realm}/protocol/openid-connect/auth?${query}" </dev/null 2>/dev/null)" || true
    code="${out##*$'\n'}"
    [[ "$code" =~ ^[0-9]{3}$ ]] || code=000
    if [[ "$code" == 000 ]]; then
        printf 'no_answer\n'
    elif [[ "$code" != 200 ]]; then
        printf 'http_%s\n' "$code"
    elif [[ "${out,,}" == *'<form'* ]]; then
        printf 'ok\n'
    else
        printf 'no_form\n'
    fi
}
