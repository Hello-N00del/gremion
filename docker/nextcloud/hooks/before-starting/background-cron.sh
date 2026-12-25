#!/bin/sh
# before-starting hook: runs on EVERY container start (after Nextcloud's install or
# upgrade step, before apache accepts traffic).
#
# Background jobs run from the nextcloud-cron service (docker-compose.yml), every 5
# minutes. This sets Nextcloud's background job mode to match (the default is AJAX,
# one job per page a browser loads), for a fresh install and for an existing one.
#
# Best-effort: a failure warns but never blocks the container from starting.
set -u
OCC="php /var/www/html/occ"

# Only meaningful once Nextcloud is installed.
$OCC status 2>/dev/null | grep -q "installed: true" || exit 0

if $OCC background:cron >/dev/null 2>&1; then
  echo "background-cron: ensured the background job mode is cron"
else
  echo "background-cron: WARNING the background job mode could not be set (non-fatal)"
fi

exit 0
