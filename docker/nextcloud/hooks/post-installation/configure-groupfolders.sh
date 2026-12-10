#!/bin/sh
# Enable Group Folders after Nextcloud's first installation. The app id is still
# `groupfolders` despite the "Team folders" display name. The app is baked into the
# image at the version docker/nextcloud/apps.lock pins; gremion-enable-app enables
# that copy and never downloads one. A failure is NOT silent: it prints a warning
# the container log keeps, and `gremion-services wire` reads `occ app:list` back and
# fails while the app is not enabled or not at the pinned version. It never blocks
# the install.
set -u

gremion-enable-app groupfolders \
  || echo "WARNING: groupfolders could not be enabled (not in the image, or occ failed); gremion-services wire will refuse until it is" >&2

echo "groupfolders hook finished"
exit 0
