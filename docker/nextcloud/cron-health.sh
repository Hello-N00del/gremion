#!/bin/sh
# gremion-cron-health: the healthcheck of the nextcloud-cron service (docker-compose.yml).
#
# Nextcloud records the time of the last completed cron.php run as core lastcron. The service is
# healthy while that run is at most 2 hours old: cron.php starts every 5 minutes, one at a time, and
# a single job, for example after a large import, can run for a long time. A stale service is not
# only an alert: gremion-cd refuses a release while a state service is unhealthy.
# For the first 30 minutes after the container started no run is needed, so a release does not wait
# for the first one. That Nextcloud answers as the web server's user is asked from the start.
set -u
MAX_AGE=7200
GRACE=1800
OCC="${OCC:-/var/www/html/occ}"
PROC="${PROC:-/proc}"

# occ refuses any user but the owner of config.php, and a healthcheck runs as root. Without the
# default a missing value and a failing occ would look the same.
if ! answer="$(runuser -u www-data -- php "$OCC" config:app:get --default-value=0 core lastcron 2>&1)"; then
  echo "Nextcloud does not answer: $(printf '%s\n' "$answer" | grep -v '^ *$' | head -n 1)"
  exit 1
fi
last="$(printf '%s\n' "$answer" | tail -n 1)"
case "$last" in
  '' | *[!0-9]*) last=0 ;;
esac
age=$(($(date +%s) - last))
[ "$age" -le "$MAX_AGE" ] && exit 0

# Age of the container: the machine's uptime less the start of process 1 (field 22 of its stat line,
# clock ticks after boot; the program name before it may hold spaces).
up="$(cut -d. -f1 "$PROC/uptime" 2>/dev/null)"
start="$(sed 's/.*) //' "$PROC/1/stat" 2>/dev/null | cut -d' ' -f20)"
ticks="$(getconf CLK_TCK 2>/dev/null)"
if [ -n "$up" ] && [ -n "$start" ] && [ -n "$ticks" ] && [ $((up - start / ticks)) -lt "$GRACE" ]; then
  exit 0
fi

if [ "$last" -eq 0 ]; then
  echo "no completed background run is recorded"
else
  echo "the last completed background run was ${age} s ago"
fi
exit 1
