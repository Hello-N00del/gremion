#!/bin/sh
# Install hooks: enable a Nextcloud app that is already on disk (baked into the image
# or already on the data volume). Installed in the image as gremion-enable-app.
#
#   gremion-enable-app <app id>
#
# This never falls back to the app store: `occ app:install` and `occ app:enable` of an
# app that is not on disk both download the NEWEST release, which is exactly what the
# pin in apps.lock exists to prevent. An app that is missing is a failure the hook turns
# into a warning (gremion-services wire refuses until it is fixed).
# An app on disk at another version than the pin is enabled all the same (a live app is
# never lost) and the drift is said out loud; wire refuses it as well.
#
# GREMION_NC_ROOT, GREMION_NC_APPS_LOCK and OCC are overridable for the tests.
set -u

APP="${1:-}"
ROOT="${GREMION_NC_ROOT:-/var/www/html}"
LOCK="${GREMION_NC_APPS_LOCK:-/usr/local/share/gremion/nextcloud-apps.lock}"
OCC="${OCC:-php /var/www/html/occ}"

printf '%s' "$APP" | grep -Eq '^[a-z][a-z_]*$' || { echo "gremion-enable-app: '$APP' is not a plain app id" >&2; exit 1; }

pin="$(awk -v a="$APP" '$1 == a { print $2; exit }' "$LOCK" 2>/dev/null)"
[ -n "$pin" ] || { echo "gremion-enable-app: $APP has no pin in $LOCK; not enabling an unpinned app" >&2; exit 1; }

info=""
for dir in "$ROOT/custom_apps" "$ROOT/apps"; do
  if [ -f "$dir/$APP/appinfo/info.xml" ]; then
    info="$dir/$APP/appinfo/info.xml"
    break
  fi
done
if [ -z "$info" ]; then
  echo "gremion-enable-app: $APP (pinned $pin) is not on disk; not downloading an unpinned release" >&2
  exit 1
fi

have="$(sed -n 's:.*<version>\([^<]*\)</version>.*:\1:p' "$info" | head -n 1)"
if [ "$have" != "$pin" ]; then
  echo "gremion-enable-app: WARNING $APP is at ${have:-an unreadable version} on disk, the image pins $pin" >&2
fi

# shellcheck disable=SC2086 # $OCC is a command line
$OCC app:enable "$APP" || { echo "gremion-enable-app: occ app:enable $APP failed" >&2; exit 1; }
