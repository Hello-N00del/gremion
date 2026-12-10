#!/bin/sh
# Enable the Polls app after Nextcloud's first installation (the votes module's
# Polls client talks to it). The app is baked into the image at the version
# docker/nextcloud/apps.lock pins; gremion-enable-app enables that copy and never
# downloads one. A failure prints a warning instead of vanishing, and never blocks
# the install: `gremion-services wire` reads `occ app:list` back and fails while
# polls is not enabled or not at the pinned version.
set -u

gremion-enable-app polls \
  || echo "WARNING: polls could not be enabled (not in the image, or occ failed); gremion-services wire will refuse until it is" >&2

echo "polls hook finished"
exit 0
