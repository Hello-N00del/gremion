#!/usr/bin/env bats
# Static guard on gremion-ui/scripts/fresh-init-proof.sh. The script runs under `set -o pipefail`, and `grep -q`
# leaves at its first match: a writer that is still writing dies of SIGPIPE and the pipeline reads as a failure
# although the text is there. So the script reads output into a variable first and greps that.
# Run: bats test/host/fresh-init-proof.bats

setup() {
    PROOF="${BATS_TEST_DIRNAME}/../../gremion-ui/scripts/fresh-init-proof.sh"
}

@test "fresh-init-proof.sh pipes nothing into grep -q (pipefail would report a found line as missing)" {
    [ -f "$PROOF" ]
    grep -q '^set -euo pipefail' "$PROOF"
    run grep -nE '^[^#]*\|[[:space:]]*grep[[:space:]]+-[A-Za-z]*q' "$PROOF"
    if [ "$status" -ne 1 ]; then echo "piped into grep -q:"; echo "$output"; return 1; fi
}

@test "the same pattern does find a pipe into grep -q, and passes over a here-string" {
    printf '%s\n' 'if docker logs "$NAME" 2>&1 | grep -q x; then :; fi' > "${BATS_TEST_TMPDIR}/bad.sh"
    printf '%s\n' 'if grep -q x <<< "$log"; then :; fi' > "${BATS_TEST_TMPDIR}/good.sh"
    run grep -nE '^[^#]*\|[[:space:]]*grep[[:space:]]+-[A-Za-z]*q' "${BATS_TEST_TMPDIR}/bad.sh"
    [ "$status" -eq 0 ]
    run grep -nE '^[^#]*\|[[:space:]]*grep[[:space:]]+-[A-Za-z]*q' "${BATS_TEST_TMPDIR}/good.sh"
    [ "$status" -eq 1 ]
}
