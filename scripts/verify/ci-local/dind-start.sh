#!/usr/bin/env bash
# Start a Docker daemon inside this (privileged) job container and wait until it answers.
# The cgroup v2 step follows moby's hack/dind: move this container's processes into a
# child cgroup so the daemon may enable controllers for the containers it starts.
set -euo pipefail
if [ -f /sys/fs/cgroup/cgroup.controllers ]; then
  mkdir -p /sys/fs/cgroup/init
  xargs -rn1 < /sys/fs/cgroup/cgroup.procs > /sys/fs/cgroup/init/cgroup.procs 2>/dev/null || :
  sed -e 's/ / +/g' -e 's/^/+/' < /sys/fs/cgroup/cgroup.controllers > /sys/fs/cgroup/cgroup.subtree_control || :
fi
rm -f /var/run/docker.pid /var/run/docker.sock
dockerd --host=unix:///var/run/docker.sock --data-root=/var/lib/docker >/tmp/dockerd.log 2>&1 &
for _ in $(seq 1 60); do
  if docker info >/dev/null 2>&1; then echo '::ci-local dind ready'; exit 0; fi
  sleep 1
done
echo '::ci-local dind failed to start' >&2
tail -50 /tmp/dockerd.log >&2
exit 1
