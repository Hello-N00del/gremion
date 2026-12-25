# Nextcloud for the pilot's files and votes modules (service `nextcloud`, image
# gremion-nextcloud). The official apache image, pinned by digest: the tag names
# the major, the digest is what runs. To re-pin after an intentional bump:
#   docker buildx imagetools inspect nextcloud:33-apache --format '{{.Manifest.Digest}}'
FROM nextcloud:33-apache@sha256:81cb09055a20142521a267cea2bc27e6a81a065871c70850d209f08803567dbc

# Custom configuration, copied into the Nextcloud source tree. On the first
# container start the entrypoint copies /usr/src/nextcloud into /var/www/html (the
# data volume), this file included, with the right ownership. It is not
# bind-mounted: a single file bound into a named-volume directory makes Docker
# create that directory root-owned, which breaks the installer's write of
# config.php.
COPY config/custom.config.php /usr/src/nextcloud/config/custom.config.php

# groupfolders, polls, user_oidc and richdocuments are pinned by version AND sha256 in
# apps.lock and baked into /usr/src/nextcloud/custom_apps at build time: `occ app:install`
# needs a configured instance that does not exist during `docker build`, but the app
# archives are plain files, so they are fetched, checked against the pin and unpacked
# here. A mismatch fails the build. The entrypoint copies that directory into the data
# volume on the FIRST start only (when the volume has no custom_apps or an empty one):
#   - a fresh install gets exactly the pinned versions;
#   - an existing volume keeps the apps it has, so a start never loses or downgrades one.
# The flip side: bumping a pin does not reach an existing volume by itself
# (`gremion-services align-apps` carries it there).
# The post-installation hooks below enable the baked apps (gremion-enable-app: never an
# app-store download) and end in a visible warning, never in a silent failure, and never
# block the install. `gremion-services wire` reads `occ app:list` back and fails if an
# app is not enabled or not at the version of the lock shipped in the image.
# The app store itself is off (config/custom.config.php, and the before-starting hook
# disable-appstore.sh on every start), so no update from the admin page can move a pinned
# app. An app that drifted all the same (a data volume that kept an older or newer copy
# across an image bump) is put back by gremion-align-app, from the copy baked here; the
# host runs it through `gremion-services align-apps`.
COPY apps.lock /usr/local/share/gremion/nextcloud-apps.lock
COPY bake-apps.sh /tmp/bake-apps.sh
RUN sh /tmp/bake-apps.sh /usr/local/share/gremion/nextcloud-apps.lock /usr/src/nextcloud/custom_apps \
 && rm /tmp/bake-apps.sh
COPY enable-pinned-app.sh /usr/local/bin/gremion-enable-app
COPY align-pinned-app.sh /usr/local/bin/gremion-align-app
# The healthcheck of the nextcloud-cron service, which runs this image with /cron.sh.
COPY cron-health.sh /usr/local/bin/gremion-cron-health
RUN chmod 0755 /usr/local/bin/gremion-enable-app /usr/local/bin/gremion-align-app /usr/local/bin/gremion-cron-health

# Entrypoint hooks:
#   post-installation  first install only
#   before-starting    every start (self-heals config drift)
# (No pre-installation hook: nothing is bind-mounted into the config directory.)
COPY hooks/post-installation/ /docker-entrypoint-hooks.d/post-installation/
COPY hooks/before-starting/   /docker-entrypoint-hooks.d/before-starting/
RUN find /docker-entrypoint-hooks.d -name "*.sh" -exec chmod +x {} \;
