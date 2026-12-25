#!/usr/bin/env bash
# TEMPORARY, never merged: the background jobs of Nextcloud in the real image, started as docker-compose.yml starts
# the service nextcloud-cron (entrypoint /cron.sh, the data volume and network of nextcloud, no first-install login).
# Runs after files-import-server.sh prepare and up. Every check prints what it saw; the script ends red when one failed.
set -uo pipefail
WORK="${PROOF_WORK:?PROOF_WORK is required}"
NC=proof-nc
JOBS=proof-nc-cron
NET=proof-files
IMAGE=proof-nextcloud
failed=0
ok() { echo "ok    $*"; }
bad() {
  echo "FAIL  $*"
  failed=$((failed + 1))
}
seen() { echo "seen  $*"; }
occ() { docker exec -u www-data "$NC" php occ "$@"; }
setting() { occ config:app:get core "$1" 2>/dev/null || true; }
# The health check without its first 30 minutes: PROC names a folder that does not tell the age of the container.
health_now() { docker exec -e PROC=/nowhere "$JOBS" gremion-cron-health 2>&1; }

mode="$(setting backgroundjobs_mode)"
if [[ "$mode" == cron ]]; then ok "the job mode is cron after the first install"; else bad "the job mode is '$mode'"; fi
before="$(setting lastcron)"
seen "last completed run before the service started: '$before'"

# Two unfinished uploads through Nextcloud itself, which registers their clean-up. The limit of 24 hours is lowered to
# 100 seconds for this run; one upload is left alone, the other gets its part again and again until the jobs ran.
occ config:system:set cache_chunk_gc_ttl --type=integer --value=100 >/dev/null || bad 'the limit could not be lowered'
dav="${NEXTCLOUD_URL:?}/remote.php/dav/uploads/$NEXTCLOUD_ADMIN_USER"
for upload in proof-old proof-new; do
  made="$(curl -sS -o /dev/null -w '%{http_code}' -u "$NEXTCLOUD_ADMIN_USER:$NEXTCLOUD_ADMIN_PASSWORD" -X MKCOL "$dav/$upload")"
  sent="$(curl -sS -o /dev/null -w '%{http_code}' -u "$NEXTCLOUD_ADMIN_USER:$NEXTCLOUD_ADMIN_PASSWORD" -X PUT --data-binary 'part' "$dav/$upload/00001")"
  if [[ "$made $sent" == '201 201' ]]; then ok "$upload: folder and part made"; else bad "$upload: folder $made, part $sent"; fi
done

sed -e 's/^NEXTCLOUD_ADMIN_USER=.*/NEXTCLOUD_ADMIN_USER=/' -e 's/^NEXTCLOUD_ADMIN_PASSWORD=.*/NEXTCLOUD_ADMIN_PASSWORD=/' \
  "$WORK/nextcloud.env" >"$WORK/cron.env"
docker run -d --name "$JOBS" --network "$NET" --memory 1g --cpus 1 --env-file "$WORK/cron.env" --volumes-from "$NC" \
  --entrypoint /cron.sh --health-cmd gremion-cron-health --health-interval 60s --health-timeout 30s --health-retries 3 \
  "$IMAGE" >/dev/null || bad "the job container does not start"
started=$SECONDS
if docker exec "$JOBS" gremion-cron-health; then ok "healthy right after the start"; else bad "unhealthy right after the start"; fi

last=""
while ((SECONDS - started < 660)); do
  curl -sS -o /dev/null -u "$NEXTCLOUD_ADMIN_USER:$NEXTCLOUD_ADMIN_PASSWORD" -X PUT --data-binary "part $SECONDS" "$dav/proof-new/00001"
  last="$(setting lastcron)"
  [[ "$last" =~ ^[0-9]+$ && "$last" != "$before" ]] && break
  sleep 10
done
seen "after $((SECONDS - started)) s the last completed run is recorded as '$last'"
if [[ "$last" =~ ^[0-9]+$ && "$last" != "$before" ]]; then ok "the service completed a run"; else bad "no completed run within 11 minutes"; fi

seen "processes: $(docker top "$JOBS" -eo user,args 2>&1 | tr '\n' ';')"
root_files="$(docker exec "$JOBS" find /var/www/html/data -maxdepth 2 -user root 2>/dev/null)"
if [[ -z "$root_files" ]]; then ok "root owns no file in the data folder"; else bad "root owns: $root_files"; fi

if out="$(health_now)"; then ok "healthy after a run"; else bad "unhealthy after a run: $out"; fi
occ config:app:set core lastcron --value=1000 >/dev/null
if out="$(health_now)"; then bad "healthy with an old run"; else ok "unhealthy with an old run: $out"; fi
occ config:app:delete core lastcron >/dev/null
if out="$(health_now)"; then bad "healthy without a run"; else ok "unhealthy without a run: $out"; fi

list="$(occ background-job:list --limit=500 2>&1)"
seen "jobs that ran:"
grep '|' <<<"$list" | grep -v '1970-01-01' | sed 's/^/      /' | head -60
seen "jobs that did not run yet:"
grep '1970-01-01' <<<"$list" | sed 's/^/      /' | head -40
folders="$(docker exec "$NC" ls /var/www/html/data/admin/uploads 2>&1 | tr '\n' ' ')"
seen "upload folders after the runs: $folders"
if [[ "$folders" != *proof-old* && "$folders" == *proof-new* ]]; then ok "the upload left alone is gone, the one still being written stays"; else bad "expected proof-new only"; fi
seen "health as docker reports it: $(docker inspect -f '{{.State.Health.Status}}' "$JOBS")"
seen "log of the job container:"
docker logs "$JOBS" 2>&1 | tail -20 | sed 's/^/      /'

begin=$SECONDS
docker stop "$JOBS" >/dev/null
seen "stopping took $((SECONDS - begin)) s, exit code $(docker inspect -f '{{.State.ExitCode}}' "$JOBS")"
if docker start "$JOBS" >/dev/null; then ok "starts again after a stop"; else bad "does not start again"; fi

if ((failed > 0)); then
  echo "$failed check(s) failed"
  exit 1
fi
echo "ALL OK"
