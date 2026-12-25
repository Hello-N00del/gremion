#!/bin/sh
# gremion-cron-health: the healthcheck of the nextcloud-cron service (docker-compose.yml).
#
# Nextcloud records the time of the last completed cron.php run as core lastcron. The service is
# healthy while that run is at most 30 minutes old: cron.php starts every 5 minutes, one at a time,
# and takes new jobs for up to 14 minutes. For the first 30 minutes after the container started it
# is healthy without one, so a release does not wait for the first run.
set -u
MAX_AGE=1800
OCC="${OCC:-/var/www/html/occ}"
PROC="${PROC:-/proc}"

# Age of the container: the machine's uptime less the start of process 1 (field 22 of its stat line,
# clock ticks after boot; the program name before it may hold spaces).
up="$(cut -d. -f1 "$PROC/uptime" 2>/dev/null)"
start="$(sed 's/.*) //' "$PROC/1/stat" 2>/dev/null | cut -d' ' -f20)"
ticks="$(getconf CLK_TCK 2>/dev/null)"
if [ -n "$up" ] && [ -n "$start" ] && [ -n "$ticks" ] && [ $((up - start / ticks)) -lt "$MAX_AGE" ]; then
  exit 0
fi

# occ refuses any user but the owner of config.php, and a healthcheck runs as root.
last="$(runuser -u www-data -- php "$OCC" config:app:get core lastcron 2>/dev/null)" || last=''
case "$last" in
  '' | *[!0-9]*)
    echo "no completed background run is recorded"
    exit 1
    ;;
esac
age=$(($(date +%s) - last))
[ "$age" -le "$MAX_AGE" ] && exit 0
echo "the last completed background run was ${age} s ago"
exit 1
