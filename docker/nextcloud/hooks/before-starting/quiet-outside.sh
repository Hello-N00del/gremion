#!/bin/sh
# before-starting hook: runs on EVERY container start (after Nextcloud's install or
# upgrade step, before apache accepts traffic).
#
# The files service asks no outside service on its own behalf:
#   lookup_server               no directory of accounts on other installs
#   connectivity_check_domains  no connectivity check against outside domains
#   nextcloud_announcements     no news from the vendor
#   updatenotification          no update notices (versions are pinned in the image)
#   survey_client               no usage survey
#   support                     no subscription and support app
#
# config/custom.config.php carries the two settings for a fresh install, but that file
# reaches a persistent volume only on the first start, so the hook re-asserts them
# through occ. An empty list needs --type=json: without it occ stores a string.
#
# The apps are disabled in one call, because every occ call delays the start.
#
# Best-effort: every step is guarded, so a hiccup here never blocks the container from starting.
set -u
OCC="${OCC:-php /var/www/html/occ}"

# Only meaningful once Nextcloud is installed.
$OCC status 2>/dev/null | grep -q "installed: true" || exit 0

# set_empty <key> <what an empty value reads back as> <set arguments...>
set_empty() {
  key="$1"
  want="$2"
  shift 2
  if ! $OCC config:system:set "$key" "$@" >/dev/null 2>&1; then
    echo "quiet-outside: WARNING $key set failed (non-fatal)"
    return 0
  fi
  now="$($OCC config:system:get "$key" --output=json 2>/dev/null | tr -d '[:space:]')"
  if [ "$now" = "$want" ]; then
    echo "quiet-outside: ensured $key is empty"
  else
    echo "quiet-outside: WARNING $key reads back as '${now:-nothing}', not $want (non-fatal)"
  fi
}

set_empty lookup_server '""' --value=
set_empty connectivity_check_domains '[]' '--value=[]' --type=json

if $OCC app:disable nextcloud_announcements updatenotification survey_client support >/dev/null 2>&1; then
  echo "quiet-outside: ensured the announcement, update notice, usage survey and support apps are off"
else
  echo "quiet-outside: WARNING the notice and reporting apps could not be disabled (non-fatal)"
fi

exit 0
