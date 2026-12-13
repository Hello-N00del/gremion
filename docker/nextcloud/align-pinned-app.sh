#!/bin/sh
# Put a pinned Nextcloud app back at exactly the version apps.lock pins, from the copy
# baked into the image. Installed in the image as gremion-align-app; the supported way
# to run it is `gremion-services align-apps` on the host (docs/ops/pilot-services.md),
# which also runs `occ upgrade` afterwards and reads the result back.
#
#   gremion-align-app [--allow-downgrade] <app id>
#
# What it does, for one app:
#   - checks the app has a pin and that the baked copy declares exactly that version;
#   - refuses an app on the volume that is NEWER than the pin unless --allow-downgrade is
#     given (the newer release has already changed the database, and that stays);
#   - when the copy on the volume is not at the pin (or absent): disables the app, replaces
#     the whole directory with the baked copy (nothing of the old one stays), and says what
#     it moved from and to;
#   - enables the app through gremion-enable-app, which never reaches the app store.
# An app already at the pin on disk is left alone and only enabled.
#
# The staging and the old copy live in a scratch directory beside custom_apps and are removed
# before the script ends: Nextcloud scans custom_apps for apps, so nothing of the kind may stay in it.
#
# GREMION_NC_ROOT, GREMION_NC_APPS_LOCK, GREMION_NC_BAKED, GREMION_ENABLE_APP and OCC are
# overridable for the tests. Run as the web server's user (docker exec -u www-data).
set -u

ALLOW_DOWNGRADE=0
if [ "${1:-}" = "--allow-downgrade" ]; then
  ALLOW_DOWNGRADE=1
  shift
fi
APP="${1:-}"
ROOT="${GREMION_NC_ROOT:-/var/www/html}"
LOCK="${GREMION_NC_APPS_LOCK:-/usr/local/share/gremion/nextcloud-apps.lock}"
BAKED="${GREMION_NC_BAKED:-/usr/src/nextcloud/custom_apps}"
ENABLE="${GREMION_ENABLE_APP:-gremion-enable-app}"
OCC="${OCC:-php /var/www/html/occ}"
# gremion-enable-app reads the same three
export OCC
export GREMION_NC_ROOT="$ROOT" GREMION_NC_APPS_LOCK="$LOCK"

fail() {
  echo "gremion-align-app: $*" >&2
  exit 1
}

printf '%s' "$APP" | grep -Eq '^[a-z][a-z_]*$' || fail "'$APP' is not a plain app id"

pin="$(awk -v a="$APP" '$1 == a { print $2; exit }' "$LOCK" 2>/dev/null)"
[ -n "$pin" ] || fail "$APP has no pin in $LOCK; not touching an unpinned app"

declared() {
  sed -n 's:.*<version>\([^<]*\)</version>.*:\1:p' "$1" 2>/dev/null | head -n 1
}

# newer <a> <b> -- success when version a is greater than version b (both x.y.z)
newer() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    n = split(a, x, "."); split(b, y, ".")
    for (i = 1; i <= n; i++) { if (x[i] + 0 > y[i] + 0) exit 0; if (x[i] + 0 < y[i] + 0) exit 1 }
    exit 1 }'
}

src="$BAKED/$APP"
[ -f "$src/appinfo/info.xml" ] || fail "$APP (pinned $pin) is not baked into this image ($src); not downloading a release"
baked_version="$(declared "$src/appinfo/info.xml")"
[ "$baked_version" = "$pin" ] || fail "the image's baked copy of $APP declares ${baked_version:-an unreadable version}, the lock pins $pin; rebuild the image"

dest="$ROOT/custom_apps/$APP"
have=""
[ -f "$dest/appinfo/info.xml" ] && have="$(declared "$dest/appinfo/info.xml")"

if [ "$have" = "$pin" ]; then
  echo "gremion-align-app: $APP is already at $pin on disk"
else
  if [ -n "$have" ] && printf '%s' "$have" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' && newer "$have" "$pin"; then
    [ "$ALLOW_DOWNGRADE" -eq 1 ] \
      || fail "$APP is at $have on the volume, NEWER than the pin $pin: moving it back keeps the database changes the newer release made. Pass --allow-downgrade to do it anyway"
    echo "gremion-align-app: WARNING $APP goes from $have back to $pin; the database changes of $have are not undone"
  fi

  mkdir -p "$ROOT/custom_apps" || fail "cannot create $ROOT/custom_apps"
  scratch="$(mktemp -d "$ROOT/.gremion-align.XXXXXX")" || fail "cannot create a scratch directory in $ROOT"
  trap 'rm -rf "$scratch"' EXIT

  # the copy is staged BEFORE the live app is disabled: a failed copy leaves the app running as it was
  cp -a "$src" "$scratch/new" || fail "cannot copy the baked $APP; the app on the volume was not touched"
  if [ -d "$dest" ]; then
    # shellcheck disable=SC2086 # $OCC is a command line
    $OCC app:disable "$APP" || true
  fi
  if [ -d "$dest" ]; then
    mv "$dest" "$scratch/old" || fail "cannot move the copy of $APP on the volume out of the way"
  fi
  if ! mv "$scratch/new" "$dest"; then
    [ -d "$scratch/old" ] && mv "$scratch/old" "$dest"
    fail "cannot put the baked $APP in place; the previous copy was restored"
  fi
  now="$(declared "$dest/appinfo/info.xml")"
  [ "$now" = "$pin" ] || fail "$APP reads $now after the swap, expected $pin"
  echo "gremion-align-app: $APP ${have:-absent} -> $pin"
fi

"$ENABLE" "$APP" || fail "$APP is at $pin on disk but could not be enabled (occ app:enable failed)"
