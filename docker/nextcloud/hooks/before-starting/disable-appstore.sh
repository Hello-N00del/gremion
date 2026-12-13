#!/bin/sh
# before-starting hook: runs on EVERY container start (after Nextcloud's install or
# upgrade step, before apache accepts traffic).
#
# The four pilot apps are pinned by version in apps.lock and baked into the image;
# `gremion-services wire` requires each of them at exactly its pin. With the app store
# enabled, an update from the admin page (or the app updates an `occ upgrade` fetches on
# an image bump) would move an app to the newest release and the next wire would refuse.
# This hook switches the store off, so no page or command can download an app. The shipped
# config/custom.config.php carries the same value for a fresh install, but that file reaches
# a persistent volume only on the first start, so the hook re-asserts it through occ on every
# start, for an install of any age.
#
# A pinned app that has drifted anyway is put back by `gremion-services align-apps`
# (docs/ops/pilot-services.md); it works from the copy baked into the image, not the store.
#
# The value must be the boolean false: occ stores `--value=false` as the STRING "false" unless
# the type is given, and Nextcloud reads that string as true. The read-back says so if it is not.
#
# Best-effort: every step is guarded, so a hiccup here never blocks the container from starting.
set -u
OCC="${OCC:-php /var/www/html/occ}"

# Only meaningful once Nextcloud is installed.
$OCC status 2>/dev/null | grep -q "installed: true" || exit 0

if $OCC config:system:set appstoreenabled --value=false --type=boolean >/dev/null 2>&1; then
  now="$($OCC config:system:get appstoreenabled --output=json 2>/dev/null | tr -d '[:space:]')"
  if [ "$now" = "false" ]; then
    echo "disable-appstore: ensured appstoreenabled=false"
  else
    echo "disable-appstore: WARNING appstoreenabled reads back as '${now:-nothing}', not the boolean false (non-fatal); an app update from the admin page could still move a pinned app"
  fi
else
  echo "disable-appstore: WARNING appstoreenabled set failed (non-fatal); an app update from the admin page could still move a pinned app"
fi

exit 0
