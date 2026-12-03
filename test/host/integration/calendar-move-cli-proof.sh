#!/usr/bin/env bash
#
# INTEGRATION (Docker on this box). Not collected by `make test-unit`.
#
# Proves, with a REAL docker and the REAL images, the one fact the launcher infra/host/bin/
# gremion-calendar-move stands on and test/host/calendar-move.bats can only assume (docker is a
# recording shim there): the docker CLI taken out of the digest-pinned CLI image runs inside the
# digest-pinned node image, under the hardening of the launcher's preflight (no network, read-only
# root, no capabilities, caller's uid, no socket).
#
# What it does, with throwaway objects only:
#   - `docker create` of CLI_IMAGE (the pin of the launcher), `docker cp` of /usr/local/bin/docker
#     into a temp directory, `docker rm` of that container by name;
#   - `docker run --rm` of the node image (the pin of mail.env.tmpl, or CAL_MOVE_PROOF_NODE_IMAGE)
#     with the copy mounted read-only, running `docker --version`;
#   - removal of the temp directory, and a post-condition check that the container and the
#     directory are gone.
# It never touches a compose project, a volume or the docker socket. It pulls nothing: both images
# must be present locally (`docker pull <ref>` first), as the bats-free proofs of this directory do.
#
# Prints: CALENDAR-MOVE-CLI-PROOF: ok cli=<ref> node=<ref> version=<docker --version>
# Exit codes: 0 ok, 1 an assertion failed, 2 a missing precondition (no docker, an image that is
# not present locally).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

# Git Bash rewrites arguments that look like absolute paths; the container paths below must
# reach docker as they are.
export MSYS_NO_PATHCONV=1

fail() { echo "FAIL: $*" >&2; exit 1; }
need() { echo "PRECONDITION: $*" >&2; exit 2; }

command -v docker >/dev/null 2>&1 || need "docker is not installed"

launcher="${REPO_ROOT}/infra/host/bin/gremion-calendar-move"
tmpl="${REPO_ROOT}/infra/host/templates/env/mail.env.tmpl"
cli_image="$(sed -n "s/^CLI_IMAGE='\(.*\)'\$/\1/p" "$launcher")"
[[ -n "$cli_image" ]] || fail "no CLI_IMAGE in ${launcher}"
node_image="${CAL_MOVE_PROOF_NODE_IMAGE:-$(sed -n 's/^VENDOR_MAIL_NODE_IMAGE=//p' "$tmpl" | tr -d '\r' | tail -n1)}"
[[ -n "$node_image" ]] || fail "no VENDOR_MAIL_NODE_IMAGE in ${tmpl}"

for ref in "$cli_image" "$node_image"; do
    docker image inspect "$ref" >/dev/null 2>&1 || need "image ${ref} is not present locally (docker pull it, or set CAL_MOVE_PROOF_NODE_IMAGE)"
done

prefix="${CAL_MOVE_PROOF_PREFIX:-calmove-proof}"
ctr="${prefix}-cli-$$"
work="$(mktemp -d)"
cleanup() {
    docker rm -f "$ctr" >/dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT

docker create --name "$ctr" "$cli_image" >/dev/null || fail "docker create of ${cli_image} failed"
native_work="$work"
if command -v cygpath >/dev/null 2>&1; then native_work="$(cygpath -m "$work")"; fi
docker cp "${ctr}:/usr/local/bin/docker" "${native_work}/docker" >/dev/null || fail "docker cp of the CLI failed"
chmod 0755 "${work}/docker"

# the launcher's preflight, line for line
mount_src="${native_work}/docker"
version="$(docker run --rm --name "${prefix}-run-$$" --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --log-driver none --pids-limit 128 --memory 512m \
    --user "$(id -u):$(id -g)" --tmpfs /tmp -e HOME=/tmp -e DOCKER_CONFIG=/tmp/.docker \
    -v "${mount_src}:/usr/local/bin/docker:ro" "$node_image" docker --version)" \
    || fail "the docker CLI of ${cli_image} does not run inside ${node_image}"
[[ "$version" == "Docker version "* ]] || fail "unexpected output of docker --version: ${version}"

cleanup
trap - EXIT
if docker container inspect "$ctr" >/dev/null 2>&1; then fail "the helper container ${ctr} is still there"; fi
[[ ! -e "$work" ]] || fail "the temp directory ${work} is still there"

echo "CALENDAR-MOVE-CLI-PROOF: ok cli=${cli_image} node=${node_image} version=${version}"
