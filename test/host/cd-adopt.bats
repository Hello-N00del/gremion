#!/usr/bin/env bats
# test/host/cd-adopt.bats -- cd-adopt: infra/host/lib/cd/adopt.sh, adoption of a running host,
# the host manifest, the deploy-user side of the apply of host programs, the apply of the state
# tier and the self-test of gremion-cd.
#
# Run: MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo:ro" -w /repo gremion-bats:local test/host/cd-adopt.bats
#
# Nothing here touches a real docker, sudo, systemctl, curl or network: they are recording
# shims over a throwaway $GREMION_ROOT (test_helper/cd-adopt) whose two release trees are real
# git work trees. The libraries that other units own and that are not built yet (traffic, watch)
# are the stubs of test_helper/cd; a refusal test flips the stub and watches adopt refuse.
# Every name is a reserved example name; no customer is ever named.

bats_require_minimum_version 1.5.0
load 'test_helper/host'
load 'test_helper/cd'
load 'test_helper/cd-notify'
load 'test_helper/cd-adopt'

setup() {
    ad_setup
}

teardown() {
    cd_teardown
}

STATE="data/cd/state.json"

# ad_adopted -- the first adoption of the fake host, which must succeed.
ad_adopted() {
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
}

# ad_state_edit FILTER -- rewrite state.json through jq (the test's own hand on the record).
ad_state_edit() {
    jq "$1" "${GREMION_ROOT}/${STATE}" > "${GREMION_ROOT}/.state.new"
    mv -f "${GREMION_ROOT}/.state.new" "${GREMION_ROOT}/${STATE}"
    chmod 600 "${GREMION_ROOT}/${STATE}"
}

# ad_order PATTERN... -- every pattern is in the shim log, in this order.
ad_order() {
    local last=0 n p
    for p in "$@"; do
        n="$(grep -nF -m1 -- "$p" "$SHIM_LOG" | cut -d: -f1)"
        if [[ -z "$n" ]]; then
            echo "ad_order: not in the shim log: ${p}" >&2
            cat "$SHIM_LOG" >&2
            return 1
        fi
        if ((n <= last)); then
            echo "ad_order: out of order: ${p}" >&2
            cat "$SHIM_LOG" >&2
            return 1
        fi
        last="$n"
    done
}

# ---------------------------------------------------------------- the manifest

@test "manifest: written from the manifest set of the tree, mode 0600, with the sha12 and the time" {
    run adlib 'cd_manifest_write "${GREMION_ROOT}/releases/${A12}"'
    [ "$status" -eq 0 ]
    f="${GREMION_ROOT}/data/cd/host-manifest.json"
    [ "$(stat -c %a "$f")" = 600 ]
    jq -e --arg s "$A12" '.v == 1 and .sha12 == $s and (.applied_at | test("^2023-")) and (.files | length) == 8
        and (.files | has("infra/host/bin/gremion-x")) and (.files | has("infra/host/bootstrap.sh"))
        and (.files | has("infra/host/lib/cd/core.sh")) and (.files | has("infra/host/templates/env/x.env.tmpl"))
        and (.files | has("README.md") | not)' "$f"
}

@test "manifest: the classifier finds no host-program difference against what was written (parity with classify.sh)" {
    run adlib 'cd_manifest_write "${GREMION_ROOT}/releases/${A12}"
        t="${GREMION_ROOT}/releases/${A12}"
        cd_classify "$t" "$t" --no-compose | jq -c "{changed: .host.changed, held: ([.holds[].reason] | index(\"host_programs\"))}"'
    [ "$status" -eq 0 ]
    [[ "$output" == *'"changed":0'* ]]
    [[ "$output" == *'"held":null'* ]]
}

@test "manifest: a tree with no file of the manifest set is refused and no manifest appears" {
    w="${GREMION_ROOT}/releases/aaaaaaaaaaaa-empty"
    mkdir -p "$w"
    ad_git -C "$w" init -q -b main
    printf 'x\n' > "$w/README.md"
    ad_git -C "$w" add -A
    ad_git -C "$w" commit -q -m e
    run adlib 'rc=0; cd_manifest_write "'"$w"'" || rc=$?; echo rc=$rc'
    [[ "$output" == *"rc=1"* ]]
    run test -e "${GREMION_ROOT}/data/cd/host-manifest.json"
    [ "$status" -ne 0 ]
}

@test "manifest diff: no output when the tree is what was applied" {
    run adlib 'cd_manifest_write "${GREMION_ROOT}/releases/${A12}"; rc=0; cd_manifest_diff "${GREMION_ROOT}/releases/${A12}" || rc=$?; echo "rc=$rc"'
    [ "$status" -eq 0 ]
    [ "$output" = "rc=0" ]
}

@test "manifest diff: the current link is accepted as the tree (status passes it), and a change under it is seen" {
    run adlib 'cd_manifest_write "${GREMION_ROOT}/releases/${A12}"; rc=0; cd_manifest_diff "${GREMION_ROOT}/current" || rc=$?; echo "rc=$rc"'
    [ "$output" = "rc=0" ]
    printf '# core changed\n' > "${GREMION_ROOT}/releases/${A12}/infra/host/lib/cd/core.sh"
    ad_git -C "${GREMION_ROOT}/releases/${A12}" commit -q -a -m changed
    run adlib 'cd_manifest_diff "${GREMION_ROOT}/current"'
    [ "$output" = "infra/host/lib/cd/core.sh" ]
}

@test "manifest diff: lists exactly the changed files, and a file the tree no longer has" {
    run adlib 'cd_manifest_write "${GREMION_ROOT}/releases/${A12}"'
    [ "$status" -eq 0 ]
    # tree B differs from A in every file of the set (the mark is in each); a changed file,
    # an added file and a removed file in a third tree: the one change is the one line
    w="${GREMION_ROOT}/.work-C"
    cp -a "${GREMION_ROOT}/releases/${A12}" "$w"
    printf '# core changed\n' > "$w/infra/host/lib/cd/core.sh"
    printf 'new\n' > "$w/infra/host/bin/gremion-new"
    git -C "$w" rm -q infra/host/templates/env/x.env.tmpl
    ad_git -C "$w" add -A
    ad_git -C "$w" commit -q -m c
    run adlib 'cd_manifest_diff "'"$w"'"'
    [ "$status" -eq 0 ]
    [ "$output" = "$(printf '%s\n' infra/host/bin/gremion-new infra/host/lib/cd/core.sh infra/host/templates/env/x.env.tmpl)" ]
}

@test "manifest diff: an unreadable or missing manifest prints nothing and is not 0 (status counts the lines)" {
    run adlib 'rc=0; cd_manifest_diff "${GREMION_ROOT}/releases/${A12}" 2>/dev/null || rc=$?; echo "rc=$rc"'
    [ "$output" = "rc=2" ]
    printf 'garbage\n' > "${GREMION_ROOT}/data/cd/host-manifest.json"
    run adlib 'rc=0; cd_manifest_diff "${GREMION_ROOT}/releases/${A12}" 2>/dev/null || rc=$?; echo "rc=$rc"'
    [ "$output" = "rc=2" ]
}

# ---------------------------------------------------------------- adopt

@test "adopt: records live and previous from the running system, writes the manifest and queues the adopted mail" {
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 0 ]
    jq -e --arg a "$SHA_A" --arg b "$SHA_B" --arg root "$GREMION_ROOT" '
        .phase == "idle" and .hold == null and .release == null
        and .live.sha == $a and .live.tag == ("pilot-" + $a[0:12]) and .live.colour == "blue"
        and .live.tree == ($root + "/releases/" + $a[0:12]) and .live.proof == false
        and .previous.sha == $b and .previous.colour == "green" and .previous.startable == true
        and .previous.tree == ($root + "/releases/" + $b[0:12])' "${GREMION_ROOT}/${STATE}"
    jq -e --arg a "$A12" '.sha12 == $a' "${GREMION_ROOT}/data/cd/host-manifest.json"
    [ "$(mail_count)" = 1 ]
    mail_files | grep -q -- '-adopted\.eml$'
    # names only: no host, no address
    [[ "$output" != *"example.org"* ]]
}

@test "adopt: refuses when a container does not run the image its env tag resolves to, and writes nothing" {
    printf 'gremion-ui:pilot-%s sha256:%s\n' "$A12" "$(printf 'f%.0s' $(seq 1 64))" > "${DK}/imgline.cidblue"
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"does not run the image"* ]]
    ad_nothing_written
}

@test "adopt: refuses when current is not the tree of the live tag, and writes nothing" {
    ln -sfn "${GREMION_ROOT}/releases/${B12}" "${GREMION_ROOT}/current"
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"current link"* ]]
    ad_nothing_written
}

@test "adopt: refuses when the release tree HEAD is not the commit of the tag, and writes nothing" {
    cp -a "${GREMION_ROOT}/releases/${A12}" "${GREMION_ROOT}/releases/cccccccccccc"
    ad_set_live blue cccccccccccccccccccccccccccccccccccccccc
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"HEAD is not the commit"* ]]
    ad_nothing_written
}

@test "adopt: refuses a release tree with changes" {
    printf 'x\n' >> "${GREMION_ROOT}/releases/${A12}/README.md"
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"has changes"* ]]
    ad_nothing_written
}

@test "adopt: refuses when the public /readyz is not ready through the edge (guard: the probe is really asked)" {
    cd_stub_set cd_watch_probe_public 1
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"/readyz is not ready"* ]]
    grep -q '^stub cd_watch_probe_public' "$SHIM_LOG"
    ad_nothing_written
}

@test "adopt: refuses when the edge and runtime/active-colour disagree" {
    cd_stub_set cd_traffic_truth 1
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    ad_nothing_written
    cd_stub_set cd_traffic_truth 0 green
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    ad_nothing_written
}

@test "adopt: refuses on a repository without the rules, or without squash-only merging" {
    cd_stub_set cd_gh_rules_ok 3
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"repository rules"* ]]
    ad_nothing_written
    cd_stub_set cd_gh_rules_ok 0
    cd_stub_set cd_gh_merge_methods_ok 1
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"merge methods"* ]]
    ad_nothing_written
}

@test "adopt: the REAL rules and merge-method checks (github.sh) pass on the recorded answer, with no state file and no lock held by the caller" {
    ad_real_github "${HOST_TEST_DIR}/fixtures/cd/github/rules-main.json"
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    jq -e '.live.colour == "blue"' "${GREMION_ROOT}/${STATE}"
}

@test "adopt: the REAL checks refuse a repository without a rule, or without linear history" {
    jq 'map(select(.type != "deletion"))' "${HOST_TEST_DIR}/fixtures/cd/github/rules-main.json" > "${GREMION_ROOT}/.rules-nodel.json"
    ad_real_github "${GREMION_ROOT}/.rules-nodel.json"
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"repository rules"* ]]
    ad_nothing_written
    jq 'map(select(.type != "required_linear_history"))' "${HOST_TEST_DIR}/fixtures/cd/github/rules-main.json" > "${GREMION_ROOT}/.rules-nolin.json"
    ad_real_github "${GREMION_ROOT}/.rules-nolin.json"
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 1 ]
    [[ "$output" == *"merge methods"* ]]
    ad_nothing_written
}

@test "adopt: refuses when the state file already exists (no silent re-adopt) and leaves it as it was" {
    ad_adopted
    cp "${GREMION_ROOT}/${STATE}" "${GREMION_ROOT}/.state.before"
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 2 ]
    [[ "$output" == *"already adopted"* ]]
    cmp "${GREMION_ROOT}/.state.before" "${GREMION_ROOT}/${STATE}"
}

@test "adopt: a missing active-colour file or an env file without a release tag is a precondition (2), nothing written" {
    rm -f "${GREMION_ROOT}/runtime/active-colour"
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 2 ]
    ad_nothing_written
    printf 'blue\n' > "${GREMION_ROOT}/runtime/active-colour"
    ad_set_env_tag blue latest
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 2 ]
    ad_nothing_written
}

@test "adopt: a previous colour whose tree is missing or whose tag is no release tag gives previous null, said out loud" {
    ad_set_other green ffffffffffffffffffffffffffffffffffffffff
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 0 ]
    [[ "$output" == *"previous: none"* ]]
    jq -e '.previous == null' "${GREMION_ROOT}/${STATE}"
    rm -f "${GREMION_ROOT}/${STATE}" "${GREMION_ROOT}/data/cd/host-manifest.json"
    ad_set_other green none
    run adlib 'cd_cmd_adopt'
    [ "$status" -eq 0 ]
    jq -e '.previous == null' "${GREMION_ROOT}/${STATE}"
}

@test "adopt: the verb is wired into the dispatcher (a usage error exits 2 before anything is read)" {
    run cd_prog adopt --reason nothing
    [ "$status" -eq 2 ]
    run cd_prog adopt --re-adopt
    [ "$status" -eq 2 ]
    [[ "$output" == *"--reason"* ]]
}

# ---------------------------------------------------------------- re-adopt

# ad_hand_upgrade -- the host is upgraded by hand to a new release C on green; blue keeps A.
ad_hand_upgrade() {
    SHA_C="$(ad_make_tree C)"
    C12="${SHA_C:0:12}"
    export SHA_C C12
    ad_set_live green "$SHA_C"
    ad_set_other blue "$SHA_A"
    ad_container blue "$SHA_A"
}

@test "re-adopt: after a hand upgrade it rewrites live, previous and the manifest from the running system" {
    ad_adopted
    ad_hand_upgrade
    run adlib 'cd_cmd_adopt --re-adopt --reason "hand upgrade to the board release"'
    [ "$status" -eq 0 ]
    jq -e --arg c "$SHA_C" --arg a "$SHA_A" '.live.sha == $c and .live.colour == "green"
        and .previous.sha == $a and .previous.colour == "blue" and .previous.startable == true' "${GREMION_ROOT}/${STATE}"
    jq -e --arg c "$C12" '.sha12 == $c' "${GREMION_ROOT}/data/cd/host-manifest.json"
}

@test "re-adopt: keeps blocked.json, history.jsonl and the notified map byte for byte, and the hold (guard: it must not clear the blocks)" {
    ad_adopted
    printf '[{"sha":"%s","sha12":"%s","tag":"pilot-%s","at":"2026-11-01T00:00:00Z","rule":"build_failed","detail":"x","cleared":null}]\n' \
        "$SHA_B" "$B12" "$B12" > "${GREMION_ROOT}/data/cd/blocked.json"
    ad_state_edit '.notified = {"held:abc": "2026-11-01T00:00:00Z"} | .hold = {kind: "blocked", reason: "build_failed", sha12: "'"$B12"'", since: "2026-11-01T00:00:00Z"}'
    ad_hand_upgrade
    cp "${GREMION_ROOT}/data/cd/blocked.json" "${GREMION_ROOT}/.blocked.before"
    cp "${GREMION_ROOT}/data/cd/history.jsonl" "${GREMION_ROOT}/.hist.before"
    jq -S .notified "${GREMION_ROOT}/${STATE}" > "${GREMION_ROOT}/.notified.before"
    run adlib 'cd_cmd_adopt --re-adopt --reason "hand upgrade"'
    [ "$status" -eq 0 ]
    cmp "${GREMION_ROOT}/.blocked.before" "${GREMION_ROOT}/data/cd/blocked.json"
    cmp -n "$(stat -c %s "${GREMION_ROOT}/.hist.before")" "${GREMION_ROOT}/.hist.before" "${GREMION_ROOT}/data/cd/history.jsonl"
    jq -S .notified "${GREMION_ROOT}/${STATE}" | cmp - "${GREMION_ROOT}/.notified.before"
    jq -e '.hold.kind == "blocked" and .phase == "idle"' "${GREMION_ROOT}/${STATE}"
}

@test "re-adopt: logs the reason and queues the adopted mail (the mail carries a code, never the text)" {
    ad_adopted
    ad_hand_upgrade
    run adlib 'cd_cmd_adopt --re-adopt --reason "hand upgrade to the board release"'
    [ "$status" -eq 0 ]
    tail -n 5 "${GREMION_ROOT}/data/cd/history.jsonl" | grep -F '"event":"adopted"' | grep -qF '"reason":"hand upgrade to the board release"'
    [ "$(mail_count)" = 2 ]
    last="$(grep -l 're_adopt' $(mail_files))"
    [ -n "$last" ]
    refute_in "$last" "board release"
}

@test "re-adopt: the same release keeps what the record learned about it (since, reconcile counts)" {
    ad_adopted
    ad_state_edit '.live.since = "2026-11-02T00:00:00Z" | .live.reconcile = {at: "2026-11-02T00:10:00Z", total: 3, ok: 3, failed: 0, timeout: 0, busy: 0, skipped: 0, invalid: 0, seconds: 40, reason: null}'
    run adlib 'cd_cmd_adopt --re-adopt --reason "check"'
    [ "$status" -eq 0 ]
    jq -e '.live.since == "2026-11-02T00:00:00Z" and .live.reconcile.total == 3' "${GREMION_ROOT}/${STATE}"
}

@test "re-adopt: refused without a reason, with a reason that is not one line, and with no state to re-adopt" {
    ad_adopted
    run adlib 'cd_cmd_adopt --re-adopt'
    [ "$status" -eq 2 ]
    run adlib 'cd_cmd_adopt --re-adopt --reason "$(printf "a\nb")"'
    [ "$status" -eq 2 ]
    rm -f "${GREMION_ROOT}/${STATE}"
    run adlib 'cd_cmd_adopt --re-adopt --reason "x"'
    [ "$status" -eq 2 ]
    [[ "$output" == *"no state file"* ]]
}

@test "re-adopt: refused while a release is in flight (releasing, watching, rolling_back), the state untouched" {
    ad_adopted
    ad_hand_upgrade
    for ph in releasing watching rolling_back; do
        ad_state_edit ".phase = \"$ph\""
        cp "${GREMION_ROOT}/${STATE}" "${GREMION_ROOT}/.state.before"
        run adlib 'cd_cmd_adopt --re-adopt --reason "x"'
        [ "$status" -eq 3 ]
        [[ "$output" == *"in flight"* ]]
        cmp "${GREMION_ROOT}/.state.before" "${GREMION_ROOT}/${STATE}"
    done
}

@test "re-adopt: refused while another gremion-cd holds the cd lock" {
    cd_need_flock
    ad_adopted
    cd_bg 'cd_lock_take; echo ready; exec sleep 300'
    run adlib 'cd_cmd_adopt --re-adopt --reason "x"'
    [ "$status" -eq 3 ]
}

@test "re-adopt: allowed when parked, and clears nothing else (the hold stays)" {
    ad_adopted
    ad_state_edit '.phase = "parked" | .hold = {kind: "failure", reason: "watch_pause_cap", sha12: "", since: "2026-11-01T00:00:00Z"}'
    run adlib 'cd_cmd_adopt --re-adopt --reason "rolled back by hand"'
    [ "$status" -eq 0 ]
    jq -e '.phase == "parked" and .hold.kind == "failure"' "${GREMION_ROOT}/${STATE}"
}

@test "re-adopt: a state without live (a first adopt that stopped half way) is repaired, not refused" {
    ad_adopted
    ad_state_edit '.live = null | .previous = null'
    run adlib 'cd_cmd_adopt --re-adopt --reason "finish the adoption"'
    [ "$status" -eq 0 ]
    jq -e --arg a "$SHA_A" '.live.sha == $a' "${GREMION_ROOT}/${STATE}"
}

@test "re-adopt: refuses on any mismatch like adopt does, and leaves the record as it was" {
    ad_adopted
    ad_hand_upgrade
    ln -sfn "${GREMION_ROOT}/releases/${A12}" "${GREMION_ROOT}/current"
    cp "${GREMION_ROOT}/${STATE}" "${GREMION_ROOT}/.state.before"
    run adlib 'cd_cmd_adopt --re-adopt --reason "x"'
    [ "$status" -eq 1 ]
    cmp "${GREMION_ROOT}/.state.before" "${GREMION_ROOT}/${STATE}"
}

# ---------------------------------------------------------------- apply of host programs

# the snippet that holds both locks like release-now does, then applies tree B
ad_apply_host() {
    adlib 'cd_lock_take; cd_hostlock_take
        rc=0; cd_adopt_apply_host "${GREMION_ROOT}/releases/${B12}" || rc=$?; echo "rc=$rc"'
}

@test "apply-host: the installed set is copied to host-backup/<time> first, pending points at it, then the shim is started with exactly the documented argv" {
    run adlib 'cd_manifest_write "${GREMION_ROOT}/releases/${A12}"'
    before="$(sha256sum < "${GREMION_ROOT}/data/cd/host-manifest.json" | cut -c1-64)"
    run ad_apply_host
    [[ "$output" == *"rc=0"* ]]
    assert_recorded sudo "-n systemctl start --wait gremion-cd-apply@${B12}.service"
    # at the moment the unit started: the pending link existed and the manifest was still the old one
    grep -q "^pending=${GREMION_ROOT}/data/cd/host-backup/" "${DK}/sudo.seen"
    grep -q "^manifest=${before}$" "${DK}/sudo.seen"
    pend="${GREMION_ROOT}/data/cd/host-backup/pending"
    [ -L "$pend" ]
    dir="$(readlink "$pend")"
    [ "$(stat -c %a "$dir")" = 700 ]
    [ "$(stat -c %a "${GREMION_ROOT}/data/cd/host-backup")" = 700 ]
    cmp "${dir}/bin/gremion-x" "${GREMION_ROOT}/bin/gremion-x"
    cmp "${dir}/bin/gremion-cd" "${GREMION_ROOT}/bin/gremion-cd"
    cmp "${dir}/lib/cd/core.sh" "${GREMION_ROOT}/lib/cd/core.sh"
    cmp "${dir}/lib/cd/apply-root.sh" "${GREMION_ROOT}/lib/cd/apply-root.sh"
    cmp "${dir}/units/gremion-cd.service" "${GREMION_CD_SYSTEMD_DIR}/gremion-cd.service"
    cmp "${dir}/units/gremion-cd-apply@.service" "${GREMION_CD_SYSTEMD_DIR}/gremion-cd-apply@.service"
}

# ad_backup_contract DIR -- the layout the root restore (apply-root.sh) accepts, restated: the
# directories are exactly bin, lib, lib/cd and units, every file is bin/<file>, lib/common.sh,
# lib/cd/<name>.sh or one of the six unit files, nothing is a link, and the files the restore
# needs are all there. A backup outside it is refused by the root side on every apply.
ad_backup_contract() {
    local dir="$1" f rel u odd
    while IFS= read -r -d '' f; do
        rel="${f#"${dir}"/}"
        case "$rel" in
            bin | lib | lib/cd | units) ;;
            *) echo "contract: directory outside the layout: ${rel}" >&2; return 1 ;;
        esac
    done < <(find "$dir" -mindepth 1 -type d -print0)
    odd="$(find "$dir" -mindepth 1 ! -type f ! -type d)"
    [ -z "$odd" ] || { echo "contract: a link or special file: ${odd}" >&2; return 1; }
    while IFS= read -r -d '' f; do
        rel="${f#"${dir}"/}"
        [[ "$rel" =~ ^(bin/[^/]+|lib/common\.sh|lib/cd/[^/]+\.sh)$ ]] && continue
        if [[ "$rel" == units/* ]]; then
            for u in "${AD_CD_UNITS[@]}"; do [[ "${rel#units/}" == "$u" ]] && continue 2; done
        fi
        echo "contract: file outside the layout: ${rel}" >&2
        return 1
    done < <(find "$dir" -type f -print0)
    for rel in bin/gremion-cd lib/common.sh lib/cd/core.sh lib/cd/apply-root.sh; do
        [ -f "${dir}/${rel}" ] || { echo "contract: missing ${rel}" >&2; return 1; }
    done
    for u in "${AD_CD_UNITS[@]}"; do
        [ -f "${dir}/units/${u}" ] || { echo "contract: missing units/${u}" >&2; return 1; }
    done
}

@test "apply-host: a file directly under lib is a FILE of the backup, never a directory of its own name (guard: lib/common.sh)" {
    run ad_apply_host
    [[ "$output" == *"rc=0"* ]]
    dir="$(readlink "${GREMION_ROOT}/data/cd/host-backup/pending")"
    [ -f "${dir}/lib/common.sh" ]
    cmp "${dir}/lib/common.sh" "${GREMION_ROOT}/lib/common.sh"
}

@test "apply-host: the backup holds exactly the layout the root restore accepts and nothing else (no set/, no INDEX, no decoy file)" {
    run ad_apply_host
    [[ "$output" == *"rc=0"* ]]
    dir="$(readlink "${GREMION_ROOT}/data/cd/host-backup/pending")"
    ad_backup_contract "$dir"
    # outside the layout: not taken, because the root side refuses a backup that holds them
    for rel in set INDEX lib/access-log.sh lib/cd/notes.txt units/gremion-backup.service units/unrelated.service; do
        run test -e "${dir}/${rel}"
        [ "$status" -ne 0 ] || { echo "taken into the backup: ${rel}" >&2; return 1; }
    done
}

@test "apply-host: the contract check itself rejects a backup in the old layout (guard of the guard)" {
    mkdir -p "${GREMION_ROOT}/.bk/set/lib" "${GREMION_ROOT}/.bk/units"
    : > "${GREMION_ROOT}/.bk/INDEX"
    run ad_backup_contract "${GREMION_ROOT}/.bk"
    [ "$status" -ne 0 ]
    [[ "$output" == *"outside the layout"* ]]
}

@test "apply-host: a set that lacks a file the root restore needs is refused before the unit is started, backup removed, no pending link" {
    for rel in bin/gremion-cd lib/common.sh lib/cd/core.sh lib/cd/apply-root.sh; do
        mv "${GREMION_ROOT}/${rel}" "${GREMION_ROOT}/${rel}.hold"
        : > "$SHIM_LOG"
        run ad_apply_host
        [[ "$output" == *"rc=1"* ]] || { echo "$rel: $output" >&2; return 1; }
        [[ "$output" == *"${rel}"* ]]
        refute_recorded sudo "systemctl"
        run test -e "${GREMION_ROOT}/data/cd/host-backup/pending"
        [ "$status" -ne 0 ]
        run find "${GREMION_ROOT}/data/cd/host-backup" -mindepth 1
        [ -z "$output" ]
        mv "${GREMION_ROOT}/${rel}.hold" "${GREMION_ROOT}/${rel}"
    done
    rm -f "${GREMION_CD_SYSTEMD_DIR}/gremion-cd.timer"
    : > "$SHIM_LOG"
    run ad_apply_host
    [[ "$output" == *"rc=1"* ]]
    [[ "$output" == *"gremion-cd.timer"* ]]
    refute_recorded sudo "systemctl"
}

@test "apply-host: a file that cannot be copied fails the backup, nothing is started and the half backup is removed" {
    shim cp 'case "$*" in *core.sh*) echo "cp: simulated failure" >&2; exit 1 ;; esac; exec /bin/cp "$@"'
    run ad_apply_host
    [[ "$output" == *"rc=1"* ]]
    refute_recorded sudo "systemctl"
    run test -e "${GREMION_ROOT}/data/cd/host-backup/pending"
    [ "$status" -ne 0 ]
    run find "${GREMION_ROOT}/data/cd/host-backup" -mindepth 1
    [ -z "$output" ]
}

@test "apply-host: the manifest is still the old tree's while the unit runs, and the new tree's once it exited 0" {
    run adlib 'cd_manifest_write "${GREMION_ROOT}/releases/${A12}"'
    before="$(sha256sum < "${GREMION_ROOT}/data/cd/host-manifest.json" | cut -c1-64)"
    run ad_apply_host
    [[ "$output" == *"rc=0"* ]]
    # what the unit's call saw: the manifest of the tree that was applied before
    grep -q "^manifest=${before}$" "${DK}/sudo.seen"
    jq -e --arg b "$B12" '.sha12 == $b' "${GREMION_ROOT}/data/cd/host-manifest.json"
}

@test "apply-host: when the unit fails the function fails, the manifest is untouched and the backup is left for the restore" {
    run adlib 'cd_manifest_write "${GREMION_ROOT}/releases/${A12}"'
    cp "${GREMION_ROOT}/data/cd/host-manifest.json" "${GREMION_ROOT}/.manifest.before"
    printf '1\n' > "${GREMION_ROOT}/.sudo.rc"
    run ad_apply_host
    [[ "$output" == *"rc=1"* ]]
    cmp "${GREMION_ROOT}/.manifest.before" "${GREMION_ROOT}/data/cd/host-manifest.json"
    [ -L "${GREMION_ROOT}/data/cd/host-backup/pending" ]
}

@test "apply-host: nothing in the deploy-user process writes the systemd directory" {
    before="$(cd "$GREMION_CD_SYSTEMD_DIR" && sha256sum ./* | sha256sum)"
    run ad_apply_host
    [[ "$output" == *"rc=0"* ]]
    [ "$before" = "$(cd "$GREMION_CD_SYSTEMD_DIR" && sha256sum ./* | sha256sum)" ]
}

@test "apply-host: a pending link that points outside data/cd is refused before anything is touched" {
    mkdir -p "${GREMION_ROOT}/data/cd/host-backup" "${GREMION_ROOT}/elsewhere"
    chmod 700 "${GREMION_ROOT}/data/cd/host-backup"
    ln -s "${GREMION_ROOT}/elsewhere" "${GREMION_ROOT}/data/cd/host-backup/pending"
    run ad_apply_host
    [[ "$output" == *"rc=2"* ]]
    [[ "$output" == *"outside"* ]]
    refute_recorded sudo "systemctl"
    run find "${GREMION_ROOT}/data/cd/host-backup" -mindepth 1 -maxdepth 1 -not -name pending
    [ -z "$output" ]
}

@test "apply-host: host-backup as a symlink, or pending as a plain directory, is refused" {
    mkdir -p "${GREMION_ROOT}/elsewhere"
    ln -s "${GREMION_ROOT}/elsewhere" "${GREMION_ROOT}/data/cd/host-backup"
    run ad_apply_host
    [[ "$output" == *"rc=2"* ]]
    refute_recorded sudo "systemctl"
    rm -f "${GREMION_ROOT}/data/cd/host-backup"
    mkdir -p "${GREMION_ROOT}/data/cd/host-backup/pending"
    chmod 700 "${GREMION_ROOT}/data/cd/host-backup"
    run ad_apply_host
    [[ "$output" == *"rc=2"* ]]
    refute_recorded sudo "systemctl"
}

@test "apply-host: a tree that is not releases/<sha12> of its own HEAD, or no locks, are refused" {
    cp -a "${GREMION_ROOT}/releases/${A12}" "${GREMION_ROOT}/releases/dddddddddddd"
    run adlib 'cd_lock_take; cd_hostlock_take
        rc=0; cd_adopt_apply_host "${GREMION_ROOT}/releases/dddddddddddd" || rc=$?; echo "rc=$rc"'
    [[ "$output" == *"rc=2"* ]]
    run adlib 'rc=0; cd_adopt_apply_host "${GREMION_ROOT}/releases/${B12}" || rc=$?; echo "rc=$rc"'
    [[ "$output" == *"rc=2"* ]]
    run adlib 'cd_lock_take; rc=0; cd_adopt_apply_host "${GREMION_ROOT}/releases/${B12}" || rc=$?; echo "rc=$rc"'
    [[ "$output" == *"rc=2"* ]]
    refute_recorded sudo "systemctl"
}

# ---------------------------------------------------------------- apply of the state tier

CLASS_STATE='{"v":1,"app_only":false,"state_tier":["compose_state:legal"],"holds":[{"kind":"state_tier","reason":"compose_state:legal"}],"hold":null}'
CLASS_PLATFORM='{"v":1,"app_only":false,"state_tier":["compose_state:legal","platform_migration"],"holds":[{"kind":"state_tier","reason":"compose_state:legal"}],"hold":null}'

# ad_state_setup CLASS_JSON -- the live record, the stubs that record, and a tenant program
# that writes what it saw into the shim log.
ad_state_setup() {
    if [[ ! -e "${GREMION_ROOT}/${STATE}" ]]; then ad_adopted; fi
    : > "$SHIM_LOG"
    export AD_OVERRIDE="cd_data_dumpset_take cd_classify cd_prepare_render cd_wait_healthy"
    cd_stub_set cd_classify 0 "$1"
    printf '#!/bin/sh\nprintf "tenant-init args=%%s lock_held=%%s release_dir=%%s\\n" "$*" "${GREMION_HOST_LOCK_HELD:-unset}" "${GREMION_RELEASE_DIR:-}" >> "$SHIM_LOG"\n[ -f "$DK/tenant.fail" ] && exit 1\nexit 0\n' \
        > "${GREMION_ROOT}/releases/${B12}/infra/host/bin/gremion-tenant"
    # what each stub saw of state.env and of the previous-state-tag at the moment it ran
    export AD_SEEN="${DK}/seen"
    : > "$AD_SEEN"
}

# ad_platform_ready -- the active colour's env file names this release's image tag, the one
# case in which the platform step runs this release's migrations.
ad_platform_ready() {
    ad_set_env_tag blue "pilot-${B12}"
}

ad_apply_state() {
    adlib 'cd_data_dumpset_take() { local r=0; _cd_stub_call cd_data_dumpset_take "$@" || r=$?
            printf "dump tag=%s prev=%s\n" "$(grep ^IMAGE_TAG= "${GREMION_ROOT}/etc/env/state.env")" "$([ -e "${GREMION_ROOT}/data/cd/previous-state-tag" ] && echo yes || echo no)" >> "$AD_SEEN"; return "$r"; }
        cd_prepare_render() { local r=0; _cd_stub_call cd_prepare_render "$@" || r=$?
            printf "render tag=%s prev=%s\n" "$(grep ^IMAGE_TAG= "${GREMION_ROOT}/etc/env/state.env")" "$(cat "${GREMION_ROOT}/data/cd/previous-state-tag" 2>/dev/null)" >> "$AD_SEEN"; return "$r"; }
        cd_lock_take; cd_hostlock_take
        rc=0; cd_adopt_apply_state "${GREMION_ROOT}/releases/${AD_TARGET:-$B12}" || rc=$?; echo "rc=$rc applied=$CD_ADOPT_STATE_APPLIED"'
}

@test "apply-state: the state dump set first, then the previous tag is recorded, then retag, build, render, up, healthy and the edge, in that order" {
    ad_state_setup "$CLASS_STATE"
    run ad_apply_state
    [[ "$output" == *"rc=0 applied=1"* ]]
    # the dump saw the OLD tag and no previous-state-tag; the render saw the NEW tag and the old one recorded
    grep -q "^dump tag=IMAGE_TAG=pilot-aaaaaaaaaaaa prev=no$" "$AD_SEEN"
    grep -q "^render tag=IMAGE_TAG=pilot-${B12} prev=pilot-aaaaaaaaaaaa$" "$AD_SEEN"
    [ "$(cat "${GREMION_ROOT}/data/cd/previous-state-tag")" = "pilot-aaaaaaaaaaaa" ]
    [ "$(stat -c %a "${GREMION_ROOT}/data/cd/previous-state-tag")" = 600 ]
    grep -q "^IMAGE_TAG=pilot-${B12}$" "${GREMION_ROOT}/etc/env/state.env"
    # `up --pull never` needs every non-buildable image of the state project (database, login
    # server, edge ...) on the host already: the pull of those comes first, after the retag
    ad_order "stub cd_data_dumpset_take state-pilot-${B12} state" \
        "pull --ignore-buildable" " build" "stub cd_prepare_render" "up -d --pull never" \
        "stub cd_wait_healthy state" "stub cd_watch_probe_public"
    # the dump set is the state scope, never an app set, and compose is only ever the state project
    refute_recorded stub "cd_data_dumpset_take state-pilot-${B12} app"
    grep -q "state.env" <<<"$(grep '^docker compose' "$SHIM_LOG" | grep ' build')"
}

@test "apply-state: the output says the state tier is not rolled back automatically" {
    ad_state_setup "$CLASS_STATE"
    run ad_apply_state
    [[ "$output" == *"NOT rolled back automatically"* ]]
    [[ "$output" == *"previous-state-tag"* ]]
}

@test "apply-state: gremion-tenant init only when the class has platform_migration, with GREMION_HOST_LOCK_HELD=1 exported" {
    ad_state_setup "$CLASS_STATE"
    run ad_apply_state
    [[ "$output" == *"rc=0"* ]]
    refute_recorded tenant-init "args="
    ad_state_setup "$CLASS_PLATFORM"
    ad_platform_ready
    run ad_apply_state
    [[ "$output" == *"rc=0"* ]]
    assert_recorded tenant-init "args=init lock_held=1 release_dir=${GREMION_ROOT}/releases/${B12}"
    ad_order "stub cd_prepare_render" "tenant-init" "up -d --pull never"
}

@test "apply-state: a hold stage 1 cannot apply is refused even when it is not the first hold, and nothing changes" {
    ad_state_setup '{"v":1,"app_only":false,"state_tier":["edge"],"holds":[{"kind":"state_tier","reason":"edge"},{"kind":"unsupported_chain","reason":"module_declaration_changed:board"}],"hold":null}'
    run ad_apply_state
    [[ "$output" == *"rc=2"* ]]
    [[ "$output" == *"unsupported_chain"* ]]
    refute_recorded stub "cd_data_dumpset_take"
    grep -q "^IMAGE_TAG=pilot-aaaaaaaaaaaa$" "${GREMION_ROOT}/etc/env/state.env"
    run test -e "${GREMION_ROOT}/data/cd/previous-state-tag"
    [ "$status" -ne 0 ]
    for k in contract_migration waived_migration classify_failed; do
        cd_stub_set cd_classify 0 "{\"v\":1,\"app_only\":false,\"state_tier\":[],\"holds\":[{\"kind\":\"$k\",\"reason\":\"x\"}],\"hold\":null}"
        run ad_apply_state
        [[ "$output" == *"rc=2"* ]]
    done
    refute_recorded stub "cd_data_dumpset_take"
}

@test "apply-state: a failed dump set stops everything before the first change (4 for an infrastructure failure)" {
    ad_state_setup "$CLASS_STATE"
    cd_stub_set cd_data_dumpset_take 4
    run ad_apply_state
    [[ "$output" == *"rc=4"* ]]
    grep -q "^IMAGE_TAG=pilot-aaaaaaaaaaaa$" "${GREMION_ROOT}/etc/env/state.env"
    run test -e "${GREMION_ROOT}/data/cd/previous-state-tag"
    [ "$status" -ne 0 ]
    refute_recorded stub "cd_prepare_render"
}

@test "apply-state: a failed build (an infrastructure failure is 4, the commit's own is 1) never reaches up; the previous tag stays recorded" {
    ad_state_setup "$CLASS_STATE"
    printf 'no space left on device\n' > "${DK}/build.fail"
    run ad_apply_state
    [[ "$output" == *"rc=4"* ]]
    refute_recorded docker "up -d"
    [ "$(cat "${GREMION_ROOT}/data/cd/previous-state-tag")" = "pilot-aaaaaaaaaaaa" ]
    printf 'failed to solve: dockerfile parse error on line 3\n' > "${DK}/build.fail"
    run ad_apply_state
    [[ "$output" == *"rc=1"* ]]
    refute_recorded docker "up -d"
    # the second try finds state.env already retagged: it must not record the NEW tag as the
    # one to go back to (the record of the first try stays)
    [ "$(cat "${GREMION_ROOT}/data/cd/previous-state-tag")" = "pilot-aaaaaaaaaaaa" ]
}

@test "apply-state: a failed pull of the state project's own images (registry or network is 4, anything else 1) never reaches the build or up" {
    ad_state_setup "$CLASS_STATE"
    printf 'toomanyrequests: rate limit reached\n' > "${DK}/pull.fail"
    run ad_apply_state
    [[ "$output" == *"rc=4 applied=0"* ]]
    refute_recorded docker "up -d"
    refute_recorded docker " build"
    [ "$(cat "${GREMION_ROOT}/data/cd/previous-state-tag")" = "pilot-aaaaaaaaaaaa" ]
    printf 'manifest for example/image@sha256:0000 not found: manifest unknown\n' > "${DK}/pull.fail"
    run ad_apply_state
    [[ "$output" == *"rc=1 applied=0"* ]]
    refute_recorded docker "up -d"
    refute_recorded docker " build"
    # a pull failure leaves no log of image names behind on stdout
    [[ "$output" != *"example/image"* ]]
}

@test "apply-state: a failed apply of one release followed by the apply of a different one keeps the last good tag as the way back (guard: never record a tag that never ran)" {
    ad_state_setup "$CLASS_STATE"
    SHA_C="$(ad_make_tree C)"
    C12="${SHA_C:0:12}"
    # release B: the pull fails after the retag, so state.env names B's never-started tag
    printf 'manifest for example/image@sha256:0000 not found: manifest unknown\n' > "${DK}/pull.fail"
    run ad_apply_state
    [[ "$output" == *"rc=1 applied=0"* ]]
    grep -q "^IMAGE_TAG=pilot-${B12}$" "${GREMION_ROOT}/etc/env/state.env"
    [ "$(cat "${GREMION_ROOT}/data/cd/previous-state-tag")" = "pilot-aaaaaaaaaaaa" ]
    [ -f "${GREMION_ROOT}/data/cd/state-apply-pending" ]
    # the operator releases the named fix C: the way back is still the tag that last ran
    rm -f "${DK}/pull.fail"
    export AD_TARGET="$C12"
    run ad_apply_state
    [[ "$output" == *"rc=0 applied=1"* ]]
    grep -q "^IMAGE_TAG=pilot-${C12}$" "${GREMION_ROOT}/etc/env/state.env"
    [ "$(cat "${GREMION_ROOT}/data/cd/previous-state-tag")" = "pilot-aaaaaaaaaaaa" ]
    run test -e "${GREMION_ROOT}/data/cd/state-apply-pending"
    [ "$status" -ne 0 ]
    # a success ends the failed history: the next release records the tag that now runs
    SHA_D="$(ad_make_tree D)"
    export AD_TARGET="${SHA_D:0:12}"
    run ad_apply_state
    [[ "$output" == *"rc=0 applied=1"* ]]
    [ "$(cat "${GREMION_ROOT}/data/cd/previous-state-tag")" = "pilot-${C12}" ]
}

@test "apply-state: a failed apply followed by a different release whose way back was never recorded is a refusal, nothing taken" {
    ad_state_setup "$CLASS_STATE"
    SHA_C="$(ad_make_tree C)"
    printf 'manifest for example/image@sha256:0000 not found: manifest unknown\n' > "${DK}/pull.fail"
    run ad_apply_state
    [[ "$output" == *"rc=1 applied=0"* ]]
    rm -f "${DK}/pull.fail" "${GREMION_ROOT}/data/cd/previous-state-tag"
    : > "$SHIM_LOG"
    export AD_TARGET="${SHA_C:0:12}"
    run ad_apply_state
    [[ "$output" == *"rc=2"* ]]
    [[ "$output" == *"no record"* ]]
    refute_recorded stub "cd_data_dumpset_take state-pilot-${SHA_C:0:12}"
}

@test "apply-state: state.env already at the target tag and no record of the tag before it is a refusal, nothing taken" {
    ad_state_setup "$CLASS_STATE"
    sed -i "s#^IMAGE_TAG=.*#IMAGE_TAG=pilot-${B12}#" "${GREMION_ROOT}/etc/env/state.env"
    run ad_apply_state
    [[ "$output" == *"rc=2"* ]]
    [[ "$output" == *"no record"* ]]
    refute_recorded stub "cd_data_dumpset_take"
}

@test "apply-state: a state project that does not become healthy, or an edge that does not answer, is a failure (1)" {
    ad_state_setup "$CLASS_STATE"
    cd_stub_set cd_wait_healthy 3
    run ad_apply_state
    [[ "$output" == *"rc=1 applied=0"* ]]
    cd_stub_set cd_wait_healthy 0
    cd_stub_set cd_watch_probe_public 1
    run ad_apply_state
    [[ "$output" == *"rc=1 applied=0"* ]]
}

@test "apply-state: a platform migration whose one-shot would run from another release's image is refused before anything changes (guard: no success for work that never ran)" {
    ad_state_setup "$CLASS_PLATFORM"
    # the active colour (blue) still names the live release's image tag, not this release's
    grep -q "^IMAGE_TAG=pilot-${A12}$" "${GREMION_ROOT}/etc/env/app-blue.env"
    run ad_apply_state
    [[ "$output" == *"rc=2 applied=0"* ]]
    [[ "$output" == *"platform_migration"* ]]
    [[ "$output" == *"pilot-${A12}"* ]]
    refute_recorded stub "cd_data_dumpset_take"
    refute_recorded tenant-init "args="
    refute_recorded docker "compose"
    grep -q "^IMAGE_TAG=pilot-aaaaaaaaaaaa$" "${GREMION_ROOT}/etc/env/state.env"
    run test -e "${GREMION_ROOT}/data/cd/previous-state-tag"
    [ "$status" -ne 0 ]
    # an unreadable active colour is no better: refused, not guessed
    : > "${GREMION_ROOT}/runtime/active-colour"
    run ad_apply_state
    [[ "$output" == *"rc=2 applied=0"* ]]
    refute_recorded tenant-init "args="
    # a class without the platform step does not look at the tag at all
    ad_state_setup "$CLASS_STATE"
    printf 'blue\n' > "${GREMION_ROOT}/runtime/active-colour"
    run ad_apply_state
    [[ "$output" == *"rc=0 applied=1"* ]]
}

@test "apply-state: a failing platform init is a failure and compose up is never reached" {
    ad_state_setup "$CLASS_PLATFORM"
    ad_platform_ready
    : > "${DK}/tenant.fail"
    run ad_apply_state
    [[ "$output" == *"rc=1"* ]]
    refute_recorded docker "up -d"
}

@test "apply-state: without the cd lock and the host lock it refuses and changes nothing" {
    ad_state_setup "$CLASS_STATE"
    run adlib 'rc=0; cd_adopt_apply_state "${GREMION_ROOT}/releases/${B12}" || rc=$?; echo "rc=$rc"'
    [[ "$output" == *"rc=2"* ]]
    run adlib 'cd_lock_take; rc=0; cd_adopt_apply_state "${GREMION_ROOT}/releases/${B12}" || rc=$?; echo "rc=$rc"'
    [[ "$output" == *"rc=2"* ]]
    refute_recorded stub "cd_data_dumpset_take"
}

# ---------------------------------------------------------------- scope of the state apply
# A state apply recreates only what changed. The fake host (ad_scope_world) renders another
# tree path and another release tag for EVERY service with every release, as compose does on the
# host: compose's own hash would change for all of them, so a test that only changes one thing
# proves the comparison looks at the content.

# sc_hist FIELD -- a field of the last state_applied event of the history.
sc_hist() { jq -rs --arg f "$1" '[.[] | select(.event == "state_applied")] | last | .[$f]' "${GREMION_ROOT}/data/cd/history.jsonl"; }

# sc_last_up -- the last compose `up` call in the shim log.
sc_last_up() { grep '^docker compose' "$SHIM_LOG" | grep ' up -d' | tail -n 1; }

# sc_recreated_last -- the services the fake host recreated in its last `up`, comma separated.
sc_recreated_last() {
    awk '/^--$/ { last = r; r = ""; next } { r = r (r == "" ? "" : ",") $0 } END { print last }' "${DK}/recreated.log"
}

# sc_next MARK [THEME] -- the next release tree, its mounted files written; it becomes the target.
sc_next() {
    local sha
    sha="$(ad_make_tree "$1")"
    ad_scope_tree "${sha:0:12}" "${2:-theme one}"
    export AD_TARGET="${sha:0:12}"
    SC_TREE="${GREMION_ROOT}/releases/${sha:0:12}"
    : > "$SHIM_LOG"
}

# sc_baseline -- the first apply, release B. It has no record of what runs.
sc_baseline() {
    ad_scope_world
    run ad_apply_state
    [[ "$output" == *"rc=0 applied=1"* ]] || { echo "$output" >&2; return 1; }
}

# sc_apply_ok -- the next apply succeeded.
sc_apply_ok() {
    run ad_apply_state
    [[ "$output" == *"rc=0 applied=1"* ]] || { echo "$output" >&2; return 1; }
}

@test "state scope: the first apply has no record of what runs, so it brings the whole project up and says why" {
    sc_baseline
    [ "$(sc_hist scope)" = full ]
    [ "$(sc_hist reason)" = no_record ]
    [ "$(sc_recreated_last)" = "traefik,postgres,keycloak,nextcloud" ]
    [[ "$(sc_last_up)" != *"--no-deps"* ]]
    f="${GREMION_ROOT}/data/cd/state-scope.json"
    [ "$(stat -c %a "$f")" = 600 ]
    jq -e '.v == 1 and (.services | keys | length) == 4 and (.services.keycloak.cid | startswith("c-keycloak-"))' "$f"
    # no value of the render reaches the record, the history or the output
    run grep -rq "example-secret-value" "$f" "${GREMION_ROOT}/data/cd/history.jsonl"
    [ "$status" -ne 0 ]
    [[ "$output" != *example-secret-value* ]]
}

@test "state scope: one service changed (its mounted theme), only that service is recreated and the edge and the database keep running" {
    sc_baseline
    t="$(ad_scope_cid traefik)"; p="$(ad_scope_cid postgres)"; n="$(ad_scope_cid nextcloud)"; k="$(ad_scope_cid keycloak)"
    sc_next C "theme two"
    sc_apply_ok
    [ "$(sc_recreated_last)" = keycloak ]
    [[ "$(sc_last_up)" == *" up -d --pull never --force-recreate --no-deps keycloak" ]]
    [ "$(ad_scope_cid traefik)" = "$t" ]
    [ "$(ad_scope_cid postgres)" = "$p" ]
    [ "$(ad_scope_cid nextcloud)" = "$n" ]
    [ "$(ad_scope_cid keycloak)" != "$k" ]
    [ "$(sc_hist scope)" = scoped ]
    [ "$(sc_hist recreated)" = keycloak ]
    # the project is still judged healthy and the edge still has to answer
    ad_order "up -d --pull never --force-recreate --no-deps keycloak" "stub cd_wait_healthy state" "stub cd_watch_probe_public"
}

@test "state scope: the edge's own config file changed, so the edge is recreated and nothing else is" {
    sc_baseline
    sc_next C
    printf 'entryPoints: websecure\n' > "${SC_TREE}/docker/traefik/traefik.yml"
    sc_apply_ok
    [ "$(sc_recreated_last)" = traefik ]
    [[ "$(sc_last_up)" == *" --force-recreate --no-deps traefik" ]]
    [ "$(sc_hist recreated)" = traefik ]
}

@test "state scope: a changed setting of the render recreates that service only (the tree path and the tag moved for all of them)" {
    sc_baseline
    sc_next C
    sed -i 's#"MODE":"one"#"MODE":"two"#' "${DK}/state.config.tmpl"
    sc_apply_ok
    [ "$(sc_recreated_last)" = nextcloud ]
}

@test "state scope: a changed image id recreates that service although its reference only moved with the tag" {
    sc_baseline
    sc_next C
    ad_image_ref "example.org/app/nextcloud:pilot-${AD_TARGET}" "$(ad_image_id another-image)"
    sc_apply_ok
    [ "$(sc_recreated_last)" = nextcloud ]
}

@test "state scope: an unchanged release recreates nothing and makes no up call, and the healthy and edge checks still run" {
    sc_baseline
    t="$(ad_scope_cid traefik)"; p="$(ad_scope_cid postgres)"; n="$(ad_scope_cid nextcloud)"; k="$(ad_scope_cid keycloak)"
    sc_next C
    sc_apply_ok
    run grep ' up -d' "$SHIM_LOG"
    [ "$status" -ne 0 ]
    [ "$(ad_scope_cid traefik)" = "$t" ]
    [ "$(ad_scope_cid postgres)" = "$p" ]
    [ "$(ad_scope_cid nextcloud)" = "$n" ]
    [ "$(ad_scope_cid keycloak)" = "$k" ]
    [ "$(sc_hist scope)" = scoped ]
    [ "$(sc_hist recreated)" = none ]
    ad_order "stub cd_wait_healthy state" "stub cd_watch_probe_public"
    # the retag still happened: the apply is the release's, only no container needed to move
    grep -q "^IMAGE_TAG=pilot-${AD_TARGET}$" "${GREMION_ROOT}/etc/env/state.env"
    [ "$(jq -r '.sha12' "${GREMION_ROOT}/data/cd/state-scope.json")" = "$AD_TARGET" ]
}

@test "state scope: a changed network or volume definition falls back to the whole project, and the reason is recorded" {
    sc_baseline
    sc_next C
    sed -i 's#"name":"teststack_state"#"name":"teststack_state_two"#' "${DK}/state.config.tmpl"
    sc_apply_ok
    [ "$(sc_hist scope)" = full ]
    [ "$(sc_hist reason)" = networks_volumes_changed ]
    [ "$(sc_recreated_last)" = "traefik,postgres,keycloak,nextcloud" ]
    [[ "$(sc_last_up)" != *"--no-deps"* ]]
    # the full apply wrote the record again: the next release is scoped
    sc_next D
    sed -i 's#"name":"teststack-state_pg-data"#"name":"teststack-state_pg-data2"#' "${DK}/state.config.tmpl"
    sc_apply_ok
    [ "$(sc_hist scope)" = full ]
    [ "$(sc_hist reason)" = networks_volumes_changed ]
    sc_next E
    sc_apply_ok
    [ "$(sc_hist scope)" = scoped ]
    [ "$(sc_hist recreated)" = none ]
}

@test "state scope: a container the record does not name (made by another tool), a service that does not run and a container on another image are recreated" {
    sc_baseline
    # keycloak was recreated by hand: it runs the right image, but not the container the record saw
    cp "${DK}/img.$(ad_scope_cid keycloak)" "${DK}/img.c-keycloak-hand"
    printf 'c-keycloak-hand\n' > "${DK}/cid.teststack-state.keycloak"
    # postgres does not run
    rm -f "${DK}/cid.teststack-state.postgres"
    # traefik runs, recorded, but on another image than the render names
    printf 'sha256:%064d\n' 7 > "${DK}/img.$(ad_scope_cid traefik)"
    sc_next C
    sc_apply_ok
    [ "$(sc_recreated_last | tr ',' '\n' | sort | paste -sd,)" = "keycloak,postgres,traefik" ]
    [[ "$(sc_last_up)" == *" --no-deps "* ]]
    [[ "$(sc_last_up)" != *nextcloud* ]]
}

@test "state scope: a render that cannot be read, or lists no service, is never read as unchanged: the whole project comes up" {
    sc_baseline
    sc_next C
    : > "${DK}/config.fail"
    sc_apply_ok
    [ "$(sc_hist scope)" = full ]
    [ "$(sc_hist reason)" = render_failed ]
    [ "$(sc_recreated_last)" = "traefik,postgres,keycloak,nextcloud" ]
    rm -f "${DK}/config.fail"
    sc_next D
    sc_apply_ok
    [ "$(sc_hist scope)" = scoped ]
    cp "${DK}/state.services" "${DK}/state.services.keep"
    : > "${DK}/state.services"
    sc_next E
    sc_apply_ok
    [ "$(sc_hist scope)" = full ]
    [ "$(sc_hist reason)" = render_failed ]
}

@test "state scope: a failed read of the mount sources is a render that does not answer, never a set of mounts without content" {
    sc_baseline
    sc_next C
    # a jq that fails on the one program which lists the mounted sources, and nothing else
    real_jq="$(command -v jq)"
    shim jq "[[ -f \"${DK}/jq.fail\" && \"\$*\" == *'.type == \"bind\") | .source'* ]] && exit 5
exec ${real_jq} \"\$@\""
    : > "${DK}/jq.fail"
    sc_apply_ok
    [ "$(sc_hist scope)" = full ]
    [ "$(sc_hist reason)" = render_failed ]
    [ "$(sc_recreated_last)" = "traefik,postgres,keycloak,nextcloud" ]
}

@test "state scope: a damaged or foreign record is no baseline, the whole project comes up" {
    sc_baseline
    printf 'garbage\n' > "${GREMION_ROOT}/data/cd/state-scope.json"
    sc_next C
    sc_apply_ok
    [ "$(sc_hist scope)" = full ]
    [ "$(sc_hist reason)" = no_record ]
    jq -e '.v == 1' "${GREMION_ROOT}/data/cd/state-scope.json"
}

@test "state scope: a failed apply leaves the record alone and a retry recreates the service again, nothing is skipped" {
    sc_baseline
    cp "${GREMION_ROOT}/data/cd/state-scope.json" "${GREMION_ROOT}/rec.keep"
    sc_next C "theme two"
    cd_stub_set cd_wait_healthy 3
    run ad_apply_state
    [[ "$output" == *"rc=1 applied=0"* ]]
    cmp "${GREMION_ROOT}/data/cd/state-scope.json" "${GREMION_ROOT}/rec.keep"
    # what was about to be touched is in the history even though the apply did not end
    jq -e -s '[.[] | select(.event == "state_scope")] | last | .scope == "scoped" and .recreated == "keycloak"' "${GREMION_ROOT}/data/cd/history.jsonl"
    cd_stub_set cd_wait_healthy 0
    sc_apply_ok
    [ "$(sc_recreated_last)" = keycloak ]
    [ "$(sc_hist recreated)" = keycloak ]
}

@test "state scope: the content id of a mounted directory never skips what it cannot read, and a content change moves it" {
    [ "$(id -u)" != 0 ] || skip "root reads every file; the guard needs the deploy user"
    ad_scope_world
    d="${GREMION_ROOT}/dg"
    mkdir -p "$d/sub"
    printf 'one\n' > "$d/a.txt"
    printf 'two\n' > "$d/sub/b.txt"
    run adlib 'a="$(_cd_ad_digest_path "$1")"; echo "dg=$a"' "$d"
    [[ "$output" =~ dg=[0-9a-f]{64} ]]
    first="${output#dg=}"
    printf 'three\n' > "$d/sub/b.txt"
    run adlib 'a="$(_cd_ad_digest_path "$1")"; echo "dg=$a"' "$d"
    [ "$output" != "dg=${first}" ]
    # an unreadable file, and an unreadable subdirectory: no id at all, never the id of the rest. Run
    # with the caller's pipefail on AND off: the walk must not lean on its caller's shell options
    for opt in "-o" "+o"; do
        chmod 000 "$d/a.txt"
        run adlib "set ${opt} pipefail; "'rc=0; a="$(_cd_ad_digest_path "$1")" || rc=$?; echo "rc=$rc a=[${a}]"' "$d"
        chmod 600 "$d/a.txt"
        [[ "$output" == *"rc=1 a=[]"* ]] || { echo "unreadable file, pipefail ${opt}: $output" >&2; return 1; }
        chmod 000 "$d/sub"
        run adlib "set ${opt} pipefail; "'rc=0; a="$(_cd_ad_digest_path "$1")" || rc=$?; echo "rc=$rc a=[${a}]"' "$d"
        chmod 755 "$d/sub"
        [[ "$output" == *"rc=1 a=[]"* ]] || { echo "unreadable subdirectory, pipefail ${opt}: $output" >&2; return 1; }
    done
    # an unreadable single file as well
    printf 'x\n' > "$d/f"
    chmod 000 "$d/f"
    run adlib 'rc=0; a="$(_cd_ad_digest_path "$1")" || rc=$?; echo "rc=$rc"' "$d/f"
    chmod 600 "$d/f"
    [[ "$output" == *"rc=1"* ]]
}

@test "state scope: a single file mounted from outside the tree counts by its content, and an unchanged one recreates nothing" {
    sc_baseline
    f="${GREMION_ROOT}/example-extra.conf"
    printf 'level one\n' > "$f"
    jq --arg f "$f" '.services.keycloak.volumes += [{"type":"bind","source":$f,"target":"/opt/extra.conf","read_only":true}]' "${DK}/state.config.tmpl" > "${DK}/state.config.new"
    mv "${DK}/state.config.new" "${DK}/state.config.tmpl"
    # the mount itself is a change of keycloak's render
    sc_next C
    sc_apply_ok
    [ "$(sc_recreated_last)" = keycloak ]
    k="$(ad_scope_cid keycloak)"
    sc_next D
    sc_apply_ok
    [ "$(sc_hist recreated)" = none ]
    [ "$(ad_scope_cid keycloak)" = "$k" ]
    # the content of that file moves: keycloak is recreated, nothing else
    printf 'level two\n' > "$f"
    sc_next E
    sc_apply_ok
    [ "$(sc_recreated_last)" = keycloak ]
    [ "$(ad_scope_cid keycloak)" != "$k" ]
}

# ---------------------------------------------------------------- selftest

# ad_green -- adopted, and everything a green selftest needs behind it.
ad_green() {
    ad_adopted
    printf 'cidpg\n' > "${DK}/cid.teststack-state.postgres"
    cd_write_cfg CD_MIN_FREE_GB=0
}

# ad_selftest [ARGS] -- the verb under a fresh shell.
ad_selftest() {
    adlib "cd_cmd_selftest $*"
}

# ad_one_failure CHECK -- exactly one failing check, and it is CHECK.
ad_one_failure() {
    [ "$status" -eq 1 ]
    [[ "$output" == *"FAIL  $1"* ]] || { echo "$output" >&2; return 1; }
    [ "$(printf '%s\n' "$output" | grep -c '^FAIL')" -eq 1 ] || { echo "$output" >&2; return 1; }
}

@test "selftest: all green exits 0, every check says ok, one test mail of kind selftest goes out and no address is printed" {
    ad_green
    run ad_selftest
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    for c in config state dump_dir lock_span mirror rules merge_methods docker disk locks mail_transport probe_host probe_customer timers test_mail; do
        [[ "$output" == *"ok    ${c}"* ]] || { echo "missing ok ${c}"; echo "$output"; return 1; }
    done
    # the queued adopted mail goes with the flush; exactly one of the sent mails is the test mail
    [ "$(grep -l 'kind: selftest' "${GREMION_ROOT}"/.sent.* | wc -l | tr -d ' ')" = 1 ]
    [[ "$output" != *"@"* ]]
    # the probe host reaches psql on stdin only
    run grep -c 'app.example.org' "${DK}/psql.argv"
    [ "$output" = 0 ]
    grep -q "app.example.org" "${DK}/psql.stdin"
}

@test "selftest: a bad config is refused by the dispatcher (exit 2) before any check" {
    ad_green
    cd_write_cfg CD_MAIL_TO=CHANGE_ME_OPERATOR_MAIL
    run cd_prog selftest
    [ "$status" -eq 2 ]
}

@test "selftest: a missing state file, a broken state file and a state with no live release fail the state check" {
    ad_green
    ad_state_edit '.v = 7'
    run ad_selftest
    ad_one_failure state
    ad_state_edit '.v = 1 | .live = null'
    run ad_selftest
    ad_one_failure state
    rm -f "${GREMION_ROOT}/${STATE}"
    run ad_selftest
    ad_one_failure state
}

@test "selftest: a missing dump directory fails dump_dir" {
    ad_green
    rmdir "${GREMION_ROOT}/data/migration-dumps"
    run ad_selftest
    ad_one_failure dump_dir
    mkdir "${GREMION_ROOT}/data/migration-dumps"
    chmod 755 "${GREMION_ROOT}/data/migration-dumps"
    run ad_selftest
    ad_one_failure dump_dir
}

@test "selftest: a lock span below the sum of the stage caps fails lock_span" {
    ad_green
    cd_write_cfg CD_MIN_FREE_GB=0 CD_LOCK_SPAN_MAX_MIN=20
    run ad_selftest
    ad_one_failure lock_span
}

@test "selftest: an unreachable mirror fails mirror" {
    ad_green
    cd_stub_set cd_gh_tip 1
    run ad_selftest
    ad_one_failure mirror
}

@test "selftest: repository rules that are not in force fail rules, wrong merge methods fail merge_methods" {
    ad_green
    cd_stub_set cd_gh_rules_ok 1 non_fast_forward
    run ad_selftest
    ad_one_failure rules
    [[ "$output" == *"non_fast_forward"* ]]
    cd_stub_set cd_gh_rules_ok 0
    cd_stub_set cd_gh_merge_methods_ok 1
    run ad_selftest
    ad_one_failure merge_methods
}

@test "selftest: docker down fails docker (and disk, which asks it for its root)" {
    ad_green
    cd_write_cfg CD_MIN_FREE_GB=0
    : > "${DK}/docker.down"
    run ad_selftest
    ad_one_failure docker
}

@test "selftest: low disk fails disk" {
    ad_green
    cd_write_cfg CD_MIN_FREE_GB=999999999
    run ad_selftest
    ad_one_failure disk
}

@test "selftest: a lock that is held fails the lock check, the host lock and the cd lock each" {
    ad_green
    hold_host_lock 30
    run ad_selftest
    ad_one_failure locks
    [[ "$output" == *"host lock is held"* ]]
    release_host_lock
    cd_bg 'cd_lock_take; echo ready; exec sleep 300'
    run ad_selftest
    ad_one_failure locks
    [[ "$output" == *"cd lock is held"* ]]
}

@test "selftest: a mail transport that is not the relay fails mail_transport, a warning when CD_ALLOW_NO_MAIL=1" {
    ad_green
    printf 'stalwart\n' > "${GREMION_ROOT}/.transport"
    run ad_selftest
    ad_one_failure mail_transport
    cd_write_cfg CD_MIN_FREE_GB=0 CD_ALLOW_NO_MAIL=1
    run ad_selftest
    [ "$status" -eq 0 ]
    [[ "$output" == *"warn  mail_transport"* ]]
    [ "$(sent_count)" = 0 ]
}

@test "selftest: a test mail the relay refuses fails test_mail" {
    ad_green
    : > "${GREMION_ROOT}/.curl-fail"
    run ad_selftest
    ad_one_failure test_mail
}

@test "selftest: a probe host that is neither configured nor listed fails probe_host" {
    ad_green
    cd_write_cfg CD_MIN_FREE_GB=0 CD_PROBE_HOST=
    run ad_selftest
    ad_one_failure probe_host
}

@test "selftest: a probe host that maps to no active customer, or a registry that cannot be asked, fails probe_customer" {
    ad_green
    printf '0\n' > "${DK}/psql.count"
    run ad_selftest
    ad_one_failure probe_customer
    printf '1\n' > "${DK}/psql.count"
    : > "${DK}/psql.fail"
    run ad_selftest
    ad_one_failure probe_customer
}

@test "selftest: a guard timer missing from systemctl list-timers fails timers" {
    ad_green
    ad_timers_json gremion-purge.timer
    run ad_selftest
    ad_one_failure timers
}

@test "selftest: a backup timer that is installed, disabled and inactive is ok with a note, not a failure" {
    ad_green
    ad_timers_json gremion-backup.timer
    ad_unit_state gremion-backup.timer loaded disabled inactive
    run ad_selftest
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"ok    timers: backup timer is switched off"* ]] || { echo "$output" >&2; return 1; }
    [[ "$output" != *"purge timer is switched off"* ]]
    [ "$(printf '%s\n' "$output" | grep -c '^FAIL')" -eq 0 ]
}

@test "selftest: both guard timers switched off is ok with both notes" {
    ad_green
    echo '[]' > "${DK}/timers.json"
    ad_unit_state gremion-backup.timer loaded disabled inactive
    ad_unit_state gremion-purge.timer loaded disabled inactive
    run ad_selftest
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"ok    timers: backup timer is switched off; purge timer is switched off"* ]] || { echo "$output" >&2; return 1; }
}

@test "selftest: a guard timer that is enabled but has no readable next elapse still fails timers" {
    ad_green
    ad_timers_json gremion-backup.timer
    ad_unit_state gremion-backup.timer loaded enabled active
    run ad_selftest
    ad_one_failure timers
}

@test "selftest: a guard timer whose unit file does not exist still fails timers even when the other is switched off" {
    ad_green
    echo '[]' > "${DK}/timers.json"
    ad_unit_state gremion-purge.timer loaded disabled inactive
    run ad_selftest
    ad_one_failure timers
}

@test "selftest: a backup that is running now (its timer has no next elapse) is a warning that says so, not a failure; a run that outlasts its longest run still fails timers" {
    ad_green
    ad_timers_json
    jq -c 'map(if .unit == "gremion-backup.timer" then .next = null else (.) end)' "${DK}/timers.json" > "${DK}/timers.tmp"
    mv "${DK}/timers.tmp" "${DK}/timers.json"
    ad_unit_state gremion-backup.timer loaded enabled active running
    ad_service_running gremion-backup.service 71
    run ad_selftest
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"warn  timers: a backup run is in progress"* ]] || { echo "$output" >&2; return 1; }
    [ "$(printf '%s\n' "$output" | grep -c '^FAIL')" -eq 0 ]
    # a hung backup is still reported
    ad_service_running gremion-backup.service $((90 * 60 + 60))
    run ad_selftest
    ad_one_failure timers
    # and the line says what is wrong: a run that is too old, not a timer missing from the list
    [[ "$output" == *"FAIL  timers: the backup has been running for longer than its longest run"* ]] || { echo "$output" >&2; return 1; }
    [[ "$output" != *"missing from systemctl list-timers"* ]]
}

@test "selftest: a ping that fails once is a warning, not a failure" {
    ad_green
    cd_write_cfg CD_MIN_FREE_GB=0 CD_PING_URL=https://ping.example.org/secret-token-path
    # the relay answers; only the ping URL's request fails
    shim curl "$(cat <<'EOF'
cfg="$(cat)"
printf '%s\n' "$cfg" >> "$GREMION_ROOT/.curl-stdin.all"
case "$cfg" in
  *ping.example.org*) exit 22 ;;
esac
up="$(printf '%s\n' "$cfg" | sed -n 's/^upload-file = "\(.*\)"$/\1/p')"
[ -n "$up" ] && [ -f "$up" ] && cp "$up" "$GREMION_ROOT/.sent.$(date +%s%N)"
exit 0
EOF
)"
    run ad_selftest
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"warn  ping"* ]]
    # the URL (it may carry a token) is on curl's stdin only: no argv, no output
    [[ "$output" != *"secret-token-path"* ]]
    refute_recorded curl "secret-token-path"
    grep -q "ping.example.org/secret-token-path" "${GREMION_ROOT}/.curl-stdin.all"
}

@test "selftest: a ping that answers is ok" {
    ad_green
    cd_write_cfg CD_MIN_FREE_GB=0 CD_PING_URL=https://ping.example.org/x
    run ad_selftest
    [ "$status" -eq 0 ]
    [[ "$output" == *"ok    ping"* ]]
}

@test "selftest --post-apply: the locks ARE held by the caller, so it passes the lock check, sends no mail, and exits 0" {
    cd_need_flock
    ad_green
    cd_bg 'cd_lock_take; cd_hostlock_take; echo ready; exec sleep 300'
    before="$(mail_count)"
    run ad_selftest --post-apply
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"ok    locks"* ]]
    [ "$(sent_count)" = 0 ]
    [ "$(mail_count)" = "$before" ]
    [ "$(curl_calls)" = 0 ]
}

@test "selftest --post-apply: the REAL rules and merge-method checks need neither the cd lock nor a state write (the caller holds the locks)" {
    cd_need_flock
    ad_green
    ad_real_github "${HOST_TEST_DIR}/fixtures/cd/github/rules-main.json"
    cd_bg 'cd_lock_take; cd_hostlock_take; echo ready; exec sleep 300'
    cp "${GREMION_ROOT}/${STATE}" "${GREMION_ROOT}/.state.before"
    run ad_selftest --post-apply
    [ "$status" -eq 0 ] || { echo "$output" >&2; return 1; }
    [[ "$output" == *"ok    rules"* ]]
    [[ "$output" == *"ok    merge_methods"* ]]
    cmp "${GREMION_ROOT}/.state.before" "${GREMION_ROOT}/${STATE}"
}

@test "selftest --post-apply: still fails on any other bad check" {
    cd_need_flock
    ad_green
    cd_bg 'cd_lock_take; cd_hostlock_take; echo ready; exec sleep 300'
    : > "${DK}/docker.down"
    run ad_selftest --post-apply
    ad_one_failure docker
}

@test "selftest: a plain selftest while both locks are held fails (guard: the post-apply logic must not run in the plain mode)" {
    cd_need_flock
    ad_green
    cd_bg 'cd_lock_take; cd_hostlock_take; echo ready; exec sleep 300'
    run ad_selftest
    ad_one_failure locks
}

@test "selftest --post-apply: with the locks free it fails, because the apply is started by a process that holds them" {
    ad_green
    run ad_selftest --post-apply
    ad_one_failure locks
}

@test "selftest: an unknown argument is a usage error" {
    ad_green
    run ad_selftest --nope
    [ "$status" -eq 2 ]
}
