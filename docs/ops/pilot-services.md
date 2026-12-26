# Pilot services

The services a host install runs beside the kernel, for one customer by default
(a second customer is an opt-in: see "Two customers on one install"): files
(Nextcloud, Collabora), chat and video (Matrix, LiveKit, Element Call) and the
module leaves (calendar, content, newsletter, board, handover). They are compose services
in the state and app projects, switched on by profile, so a host that does not
want one never starts it. This page is the contract between the compose files,
the env templates, `gremion-init-secrets`, `gremion-render` and
`gremion-services`.

## Services

| Service | Project | Profile | Networks | Reachable by | Secrets it holds |
|---|---|---|---|---|---|
| `nextcloud-postgres` | state | `nextcloud` | `state` | `nextcloud` only | `NEXTCLOUD_DB_PASSWORD` |
| `nextcloud-redis` | state | `nextcloud` | `state` | `nextcloud` only | `REDIS_PASSWORD` |
| `nextcloud` | state | `nextcloud` | `state` | gremion-ui and the calendar leaf as `http://nextcloud`; no router | `NEXTCLOUD_ADMIN_PASSWORD` |
| `nextcloud-cron` | state | `nextcloud` | `state` | nobody: it serves nothing (see [Nextcloud's background jobs](#nextclouds-background-jobs)) | `NEXTCLOUD_DB_PASSWORD`, `REDIS_PASSWORD` |
| `collabora` | state | `collabora` | `edge`, `state` | Nextcloud over `state`; browsers through a `/office` router on the tenant host | none |
| `livekit` | state | `video` | `edge` | signalling at `/livekit-sfu` on the platform host; RTC ports below | `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` |
| `element-call` | state | `video` | `state` | gremion-ui proxies `/element-call`; no router | none |
| `messaging-postgres`, `matrix` | state | `messaging` (post-realm) | `matrix`: `edge`, `state` | `/_matrix` on the platform host | see Synapse below |
| `calendar-service`, `content-service`, `newsletter-service` | app (per colour) | `calendar`, `content`, `newsletter` | `app`, `state` | `<leaf>-<colour>` alias only: no edge network, no port, no router | `INTERNAL_<ID>_SECRET`, `<ID>_PG_PASSWORD`, and for calendar `CALENDAR_APP_PASSWORD` |
| `board-service`, `handover-service` | app (per colour) | `board`, `handover` | `app`, `state` | `<leaf>-<colour>` alias only, like the other leaves | `INTERNAL_BOARD_SECRET` and `BOARD_APP_PASSWORD`; `INTERNAL_HANDOVER_SECRET` and `HANDOVER_APP_PASSWORD` |

The leaves' database servers are the state project's `calendar-postgres`,
`content-postgres` and `newsletter-postgres`, which share their profile name
with the leaf. The content and newsletter leaves connect as that server's admin
and create one database per customer themselves. The calendar leaf does not: a
customer's calendar is the lifecycle database `t_<hex32>__calendar` (created,
migrated, exported and blocked by the module lifecycle), which the leaf only opens,
as the module's app role `m_calendar_app` (`GREMION_CALENDAR_PG_URL`, password
`CALENDAR_APP_PASSWORD`, derived from the file the role is set from). The leaf keeps
the server admin (`CALENDAR_PG_URL`) for one thing: its catalogue database
`calendar_control`, which binds each customer id to its slug and lists the customers
the CalDAV drain and the outbox relay walk. It holds no calendar data.

Nextcloud, Collabora, Element Call and the leaves run as first-party images
built from this repository (`ghcr.io/hello-n00del/gremion-*`, tagged
`IMAGE_TAG`); every upstream base is pinned by digest in its Dockerfile.

## Profiles

`infra/host/module-profiles.json` states, per catalogue module, which compose
profiles it needs and why. `gremion-init-secrets` renders
`COMPOSE_PROFILES=production,<the profiles of every pilot module>` into
`state.env` and both `app-<colour>.env`; the env templates keep the bare
`production`. The pilot set today:

| Module | Profiles | Backend |
|---|---|---|
| board | `board` | leaf for a board in its own database `t_<tenant>__board` on `board-postgres` (`BOARD_BACKEND=auto` follows each customer's location flag) |
| calendar | `calendar` | leaf (`CALENDAR_BACKEND=service`) |
| handover | `handover` | leaf in a database of its own `t_<tenant>__handover` on `handover-postgres` (an opt-in module: deployed on the install, switched on per customer after the create) |
| content | `content` | leaf (`CONTENT_BACKEND=service`) |
| publishing | `newsletter` | leaf (`NEWSLETTER_BACKEND=service`, its only backend) |
| votes | `nextcloud` | in-process (the Polls client) |
| files | `nextcloud`, `collabora` | in-process (WebDAV with the user's own bearer) |
| messaging | `video`; post-realm `messaging` | in-process |

Board has a database of its own on `board-postgres`, created and exported by the module lifecycle.
Handover has a database of its own on `handover-postgres`, rendered with the `handover` profile (the profile
starts the database server and the leaf `handover-service`; a customer's database is created when the module is
enabled for that customer). The leaf opens it as the module's app role `m_handover_app` (`GREMION_HANDOVER_PG_URL`,
password `HANDOVER_APP_PASSWORD`, derived from the file the role is set from), holds no admin login and has no
catalogue database of its own, like board. Its data is migrated and exported by the module lifecycle, so it is not
one of the leaves the deployment's leaf step runs (`infra/host/lib/cd/leaves.sh` lists calendar, content and
newsletter only).
Finance, vault and elections render no profile. `messaging`
(`messaging-postgres` and `matrix`) is post-realm: Synapse refuses a blank
issuer at boot (unless `SYNAPSE_JWT_LOGIN=off`), so `gremion-services wire` adds the profile once the
customer's realm exists. The messaging module has no database of its own, so a
create with messaging ticked never connects to `messaging-postgres`.
`scripts/check-module-profiles.test.mjs` pins the map against
`modules/*/module.json` and the compose files.

## Ports and routing

- Nothing binds `0.0.0.0`. LiveKit publishes `7881/tcp` and
  `45000-45100/udp` on `EDGE_BIND_IP` and `[EDGE_BIND_IP6]` only; the
  nftables template already opens exactly those on the edge addresses
  (`infra/host/templates/nftables/gremion.nft.tmpl`). Nextcloud, Collabora,
  Matrix and Element Call need no other inbound port.
- Routers on the platform host, by docker label on the container: `/_matrix`
  to `matrix` and `/livekit-sfu` (prefix stripped) to `livekit`. Each carries
  `org.gremion.stack`, `traefik.docker.network=${STACK}_edge`, an explicit
  `tls.certresolver`, and a chain whose members the `traefik` service itself
  declares (`edge-hostpin-apex`, `edge-hsts-platform`, `edge-ratelimit-app`,
  `livekit-sfu-strip`). `/_synapse` (the admin API) is never routed.
- Sign-in form posts have their own rate tier, `edge-ratelimit-signin` (60 a
  minute, burst 120, per connection address): POSTs under the realm paths, taken
  by the `keycloak-signin` router on the platform host and by
  `tenant-<slug>.signin` on a customer host. Page loads and theme files stay on
  the app tier. A request over the limit is answered with 429. The ops realm
  keeps the stricter auth tier. The customer create flow writes the `.signin`
  router into the customer's router file. The file of a customer created before
  this tier existed is not written again: its form posts stay on the app tier.
- Collabora is routed per tenant host: `@gremion/edge-routers` emits a
  `tenant-<slug>.office` router (`Host(...) && PathPrefix(/office)`, service
  `collabora@docker`) beside each host's app router, with the same chain minus
  the proxy-trust stamp. The `collabora` container declares the service and a
  loopback-only anchor router on a reserved `.invalid` host, so Traefik
  generates no default router for it.
- Nextcloud and Element Call get no router: gremion-ui reaches Nextcloud
  directly and proxies `/element-call` so the call frame is same-origin with
  the tenant host (the CSP `frame-src` is `self`).

## Secrets and the pilot host key

All secrets are generated on the host by `gremion-init-secrets` and never
committed (see the table in [../ENVIRONMENT.md](../ENVIRONMENT.md#pilot-services-host-install)).
`PILOT_TENANT_HOST` is the one operator key the services add: the host of the
single pilot customer, permanent for the install. `gremion-render` renders
`docker/element-call/config.json` from its template (platform domain and
`PILOT_TENANT_HOST`; the output is gitignored, so a render never dirties the
release tree) and compose binds it at both paths Element Call reads it from.

`SYNAPSE_ADMIN_TOKEN` is not a free secret. It is the admin bot's access
token, printed once by `modules/messaging/synapse/bootstrap.sh`; the template
value is a placeholder that `gremion-services wire` replaces.

`TENANT_SECRETS_DIR` is rendered as `/opt/gremion/etc/secrets/tenants`,
outside the release tree (compose's default, `./secrets/tenants`, lies inside
it). `gremion-tenant` creates it `0700` for the deploy user before every run of
the tenant-create container and refuses a value that is absent, relative,
inside the release tree, or not a leaf apart from `etc/secrets/tenant-create`
and `etc/secrets/governance`.

## Host build

A host that builds the images from a git checkout has no release pins layers
(`docker-compose.state-pins.yml`, `docker-compose.pins.yml`: only the release
workflow writes them), and `gremion-validate-env` fails an absent
`COMPOSE_FILE` entry. `gremion-init-secrets --host-build` renders `COMPOSE_FILE`
without them. `IMAGE_TAG` then names the commit that was built.

## Wiring a customer: `gremion-services wire <slug>`

Run after the create request succeeded, once per install (it is idempotent).
Order of the whole install: `bootstrap.sh`, `gremion-init-secrets`, operator
keys filled, `gremion-render`, `nats-auth init`, images built from the pinned
commit, state and app up, `gremion-switch <colour>` (on an install that opted in
to the public control panel the switch also renders the control router, from
`current`: the router can only be written once the switch has written the panel
service; if the switch says it did not, run `gremion-render --release <dir>
--control-panel-only` and read what it refuses), `gremion-tenant init`, the isolation evidence (`gremion-isolation run`, then `record`), the create
request from the panel, `gremion-services wire <slug>`, then the vertical seed
and the member import.

`wire`:

1. checks that the customer's realm answers through the edge with the issuer
   `https://<PILOT_TENANT_HOST>/auth/realms/<slug>`, before it writes anything;
2. copies the realm's `synapse` client secret to
   `etc/secrets/synapse/oidc_client_secret` (`0600`; matrix mounts the
   directory read-only);
3. writes `SYNAPSE_KEYCLOAK_ISSUER_URL` and `SYNAPSE_KEYCLOAK_FETCH_URL` (the
   public issuer: the realm is `sslRequired=all`, which refuses a plain-http
   fetch of `keycloak:8080`; `GREMION_WIRE_FETCH_URL` overrides it) and adds
   the post-realm profile to `COMPOSE_PROFILES`;
4. starts `matrix` in a boot with `SYNAPSE_BOOTSTRAP_MODE=1` handed from the
   shell and runs the bot bootstrap unless the bot's token is already recorded
   and verified (`whoami`); the token is captured without being echoed or
   logged and written into `state.env` and both `app-<colour>.env`. A failure
   from here to step 5 recreates `matrix` without bootstrap mode on the way
   out (shared-secret registration is not left open), and the bootstrap's own
   error is shown;
5. boots `matrix` again without bootstrap mode (that closes shared-secret
   registration) and asserts `GET /_matrix/client/versions` and
   `GET /_matrix/client/v3/login` through the edge, the latter listing
   `org.matrix.login.jwt` (the chat container waits for the realm key and ends
   instead of booting without it; `/versions` answers regardless). Both reads
   are retried for up to 60 s (`GREMION_SERVICES_EDGE_WAIT_S`, every
   `GREMION_SERVICES_EDGE_POLL_S` = 3 s) because the edge may not route the
   recreated container at once; a failure names the last HTTP status and the
   first 200 bytes of the body. With `SYNAPSE_JWT_LOGIN=off` in
   `state.env` (default on; see "Chat switch-over runbook") steps 2 to 5 change:
   no synapse client secret is copied, no issuer or fetch URL is written (the
   profiles still are), the running `matrix` must carry `SYNAPSE_JWT_LOGIN=off`
   and the login flows must be exactly `m.login.application_service`. A value
   other than `on` or `off` is refused before anything is written;
6. registers Nextcloud's `user_oidc` provider (`--clientid=nextcloud`,
   bearer validation, `--unique-uid=0`), runs `occ richdocuments:activate-config`
   and reads back that `polls`, `user_oidc`, `richdocuments` and `groupfolders`
   are enabled (the image's install hooks warn instead of failing) and each at
   the version the image pins (`docker/nextcloud/apps.lock`, baked into the
   image by checksum and read back from the running container; an existing data
   volume keeps the apps it has, so a bumped pin reaches it only through
   `gremion-services align-apps`, see below; `wire` itself refuses a drifted app
   and never changes one), that
   richdocuments has both `wopi_url` and `public_wopi_url` set, and that
   the provider has `settings.checkBearer` true and id 1, which
   `NEXTCLOUD_OIDC_PROVIDER_ID` defaults to; it also fetches the discovery URI
   from inside the `nextcloud` container (a certificate from an ACME staging
   directory fails here). When the calendar leaf runs it then creates the
   customer's CalDAV collection by `occ dav:create-calendar`, for the leaf's
   shared account, named by the `CALDAV_CALENDAR_TEMPLATE` the running leaf
   carries (`gremion-{slug}`), and reads it back; the leaf has no way to create
   the collection, and without a per-tenant target its CalDAV drain refuses
   every customer; under `MAIL_TRANSPORT=relay` it also wires the customer's
   mail login (step 6c below);
7. recreates `gremion-ui` and reads the bot token back from the running
   container;
8. the creation order (below): marks the customer wired and retries the unit
   resources that failed before the wiring.

### Nextcloud apps stay at their pins: `gremion-services align-apps`

The four apps (`groupfolders`, `polls`, `richdocuments`, `user_oidc`) are pinned
by version and checksum in `docker/nextcloud/apps.lock` and baked into the
Nextcloud image. Two things keep them there:

- The app store is off. `config/custom.config.php` carries
  `appstoreenabled => false` for a fresh install, and the before-starting hook
  `disable-appstore.sh` sets it again on every start (as the boolean false, read
  back), so an update from the Nextcloud admin page cannot move an app. The
  admin page no longer offers app updates or the app store.
- Every enable goes through `gremion-enable-app`, which enables the copy on disk
  and never downloads one: the install hooks and the per-start
  `reconcile-oidc-bearer.sh` (which enables `groupfolders`) alike.

`wire` refuses an app that is not enabled at its pin and never changes one. A
drift that still happens (a data volume that kept an older copy across an image
bump, an app moved by hand before the store was switched off) is put back
explicitly:

```
gremion-services align-apps [--allow-downgrade]
```

It reads `occ app:list` against the pins of the running image and, for each app
that is not enabled at its pin (older, newer, disabled or absent), runs the
image's `gremion-align-app` as the web server's user: the baked copy replaces
the app's directory on the data volume wholesale, and the app is enabled from it.
Then it runs `occ upgrade` and reads `occ app:list` back; every pinned app must
be enabled at its pin or the verb fails naming the app. From before the first
app moves until after that read-back it keeps the job service `nextcloud-cron`
stopped, where that runs, and starts it again on every way out, failures
included (only an `align-apps` that is killed outright leaves it stopped:
`docker start` it). It takes the host lock,
prints and logs (system log, tag `gremion-services`) each move
(`ALIGN: polls 7.9.0 -> 8.0.1`), and changes nothing when every app already sits
at its pin. An app NEWER than its pin is refused before anything is changed:
the newer release has already changed the database and moving the code back
keeps those changes. `--allow-downgrade` does it anyway and says so. Run `wire`
again afterwards: its app check passes.

### A customer on a secondary host

`wire <slug>` for a customer registered on a host listed in
`SECONDARY_TENANT_HOSTS` (see "A secondary customer host" below) runs a narrower
branch. The shared chat service is not touched (a secondary customer's chat, when
it is opted in, needs no wire step: the app makes the accounts and provisioning
the rooms) and the primary customer's Nextcloud provider `Keycloak` is never
set, so:

- step 1 checks the realm on the customer's registered host (issuer
  `https://<registered host>/auth/realms/<slug>`);
- steps 2 to 5 do not run: no synapse secret copy, no `state.env` write, no
  `matrix` start or recreate, no bot;
- before anything is written, the primary customer must be wired: the provider
  `Keycloak` must read back (read only) with `checkBearer` true and id 1, and the
  bot token the running `gremion-ui` carries must be the one in `state.env`.
  On an install whose primary wire never ran, the secondary wire stops here
  instead of taking provider id 1, which the primary's provider needs
  (`NEXTCLOUD_OIDC_PROVIDER_ID` defaults to 1);
- step 6 registers the provider `Keycloak-<slug>` with the realm's `nextcloud`
  client secret and `--unique-uid=1` (the primary's `Keycloak` uses raw Keycloak
  ids; a secondary realm's ids are hashed with its provider id, so it can never
  name an existing account of the primary customer), reads it back by that
  identifier (`checkBearer` true, unique-uid not off, the customer's discovery
  URI), prints its numeric id, and keeps the app and office
  checks (read only; `richdocuments:activate-config` and the callback URL stay
  the primary wire's); the provider id is not recorded anywhere. The key
  `NC_PROVIDER_PER_CUSTOMER` in `state.env` accepts `off` only for now (absent
  or empty means `off`, the default): `on` is refused by `gremion-validate-env`
  and by the wire, before anything is written, and so is any other value. The
  reason: accounts under a provider of the customer's own carry the ids
  user_oidc derives for it (see `--unique-uid=1` above), not the raw Keycloak
  id, and the app does not address them that way yet (group membership, file
  access and erasure use the raw Keycloak id). Every customer, the primary
  included, keeps `NEXTCLOUD_OIDC_PROVIDER_ID`. The app would take a different
  id from `nc_target.providerId` of the customer's registry row if the row held
  one, and nothing in the product writes it. A row that does hold it (set by
  hand, or by an earlier build of the wire) is cleared in the control database
  with `UPDATE tenant SET nc_target = nc_target - 'providerId', updated_at =
  now() WHERE slug = '<slug>';`; the app re-reads the row within about 30
  seconds. Accounts already created under such an id stay where they are; 6b
  creates the customer's CalDAV collection and 6c the mail login;
- step 7 does not recreate `gremion-ui`: the mail login writes the customer's
  registry row and `config.json`, which the app re-reads within about a minute,
  so no other customer's app restarts;
- step 8, the creation order, runs as for any customer.

A registered host that is neither `PILOT_TENANT_HOST` nor listed is refused
before anything is written. This is a host program (a CD state-tier hold): it
reaches the install through the operator's apply.

### Step 8: the creation order (create, wire, seed)

The order is create, then `wire`, then the vertical seed. Nothing forbids the
other order, and a vertical seeded before `wire` leaves every unit's chat room
failed, because the app had no bot token yet; the app's own retry backs off for
up to an hour and gives up after a day. So `wire` ends with two things, both
after `gremion-ui` is recreated with the token:

- it merges `servicesWiredAt` into the customer's registry row
  (`domain_profile`; the keys it holds stay). The control panel reads it: the
  customer page warns before a vertical is seeded for a customer that is not
  wired yet, names the order, and still queues the seed;
- it puts every `failed` row of the customer's provisioning ledger back to
  `pending` and due now (attempts and the give-up clock cleared), waits for the
  app's worker (a tick a minute; `GREMION_SERVICES_RETRY_WAIT_S`, default 150 s)
  and reports how many org units it repaired. Rows that fail again, or that
  the worker has not reached in time, are reported as warnings and do not fail
  the wire: the wiring is done, and the committee page's "Erneut provisionieren"
  retries a single unit.

With nothing failed the step says so and changes nothing. A customer wired
before this step existed is recognised by the relay `smtp` entry the same wire
wrote; under another mail transport it shows the panel's warning until `wire`
has run once more (it is idempotent).

`wire` takes the host lock (`runtime/hostd.lock`, non-blocking: another host
operation holding it is `busy`, exit 3), and when run under `sudo` it hands each
file it rewrites back to the owner it had.

Post-conditions are read from the running system (container environment, the
edge's answers, `occ`), never from an exit code. No secret is on a host argv:
the client secret reaches `docker exec` by name (`-e NAME`), and the bot token
only through files and shell variables. The one named exception is `occ`'s own
argument vector inside the `nextcloud` container, which carries the client
secret for the length of the call because `occ` has no other input.

### Step 6c: the customer's mail login (relay transport only)

With `MAIL_TRANSPORT=relay` (`etc/env/mail.env`) every mail of the app, the
invitations and the newsletter included, goes through the one relay login.
`wire` sets it up after the calendar collection and before the `gremion-ui`
recreate, so no separate restart and no hand step remain. Under any other
transport it does nothing and says so.

Preconditions, checked with the other facts before anything is written: the
password file named by `RELAY_SMTP_PASSWORD_REF` (default
`etc/secrets/mail/relay-password`) exists, is not empty, belongs to the owner of
`etc/secrets` and is mode `0600`; `RELAY_SMTP_HOST`, `RELAY_SMTP_PORT`,
`RELAY_SMTP_USER` and `RELAY_FROM_DOMAIN` (the domain the relay signs; it
defaults to `PLATFORM_DOMAIN`) are read from `mail.env`, none is hardcoded. An
empty `RELAY_SMTP_USER` is a relay that allows the host by address: no password
is copied and the entry carries no login.

1. copies the password file to `<TENANT_SECRETS_DIR>/relay-smtp-password`
   (`0600`, the directory's owner), on every run, so a rotated password
   propagates. It goes through a pipe: it is in no variable, no argv and no
   output;
2. merges `smtp` into `tenant.domain_profile` of the control database
   (`domain_profile || jsonb_build_object('smtp', ...)`, so `residencyZone` and
   every other key stay): `host`, `port`, `from` (`"Gremion"
   <no-reply@<from domain>>`), `user` and `passwordRef`
   (`file:/run/secrets/tenants/relay-smtp-password`). The values are psql
   variables, never part of the SQL text; the row is read back and every other
   key must be unchanged;
3. writes `smtp.configured: true`, `host`, `port` and `from_address` into the
   tenant's `config.json` from inside the `gremion-ui` container that owns the
   volume (a temporary file, then a rename, owner and mode of the old file
   kept) and reads the file back. Without `configured` every app mail throws
   `SmtpUnconfiguredError`, even though the registry entry is set. This replaces
   the hand edit of the Settings page's mail step;
4. reads from the running container, before and after the recreate, that
   `/run/secrets/tenants/relay-smtp-password` is readable and not empty.

A restored copy of the instance does not keep this login: `gremion-neuter`
points the row's `smtp` entry (`host`, `port`) at the sink, removes its `user`
and `passwordRef`, and empties `<TENANT_SECRETS_DIR>/relay-smtp-password`,
beside the env files, the `config.json` files and the realms.

Not done by `wire`: one test mail to the operator's address (named residual
below), and the first Settings save, which is not needed any more.

## Nextcloud's background jobs

`nextcloud-cron` runs the image's `/cron.sh`: `cron.php` every 5 minutes as
`www-data`, on the same image, data volume and settings as `nextcloud`, one run at
a time. The before-starting hook `background-cron.sh` sets Nextcloud's background
job mode to `cron`. There is no hand step: the `nextcloud` profile starts both.

**What the jobs delete**, with the shipped defaults of Nextcloud 33 (this
repository sets none of these values):

| What | When it goes | Setting |
|---|---|---|
| parts of an upload that was not finished | once at least 24 hours old, at the latest about two days after the last part | `cache_chunk_gc_ttl` |
| deleted calendar entries | for good after 30 days | `calendarRetentionObligation` (app `dav`) |
| trashed files | not because of their age alone; when the account or the group folder is short of space | `trashbin_retention_obligation` = `auto` |
| older file versions | thinned out, in the end to one a day for 30 days and then one a week, more when space is short: in a group folder by an hourly job as they age, in a user's own account only when the file is next saved, moved or restored | `versions_retention_obligation` = `auto` |
| entries of the activity list | after 365 days | `activity_expire_days` |

The jobs of the enabled apps (polls, group folders, sign-in, office) run too.
Reminder and notification mail leaves only if Nextcloud's mail settings are filled
in; they are empty by default.

**Stopping the service** (`docker stop`, a release that recreates the container,
`align-apps`, `gremion-backup` while it archives the data volume) does not wait
for a running job: `crond` does not act on the image's stop signal, so Docker
kills the container, job included, when the stop period runs out. Nextcloud takes
the interrupted job up again after 12 hours; the other jobs run as before.
`align-apps` and `gremion-backup` start the service again. `gremion-backup` also
fails by name when the service is there and does not run, stopped on purpose
included ([runbook/backup.md](runbook/backup.md)).

**Health.** The container is unhealthy when the last completed run (Nextcloud's
`core lastcron`) is more than 2 hours old, or when Nextcloud does not answer; for
the first 30 minutes after a start it is healthy without a run. Monitoring raises
`container_unhealthy` for it, and `gremion-cd` refuses every release while a state
service is unhealthy (`state_unhealthy`), this one included. The health gate of the
release that starts the service cannot show that the jobs run: look once after the
first ten minutes. To read the time of the last run:

```sh
docker exec -u www-data <nextcloud container> php occ config:app:get core lastcron
```

**An existing install.** `gremion-cd` holds the release that brings the service,
for two reasons: it changes a CI workflow (the hold its notice names first) and
the state tier. `gremion-cd release-now <sha12> --with-state` covers both; it
recreates `nextcloud` and starts `nextcloud-cron`. The first runs apply the rules
above to everything already stored, so they can take longer than later ones, and
unfinished uploads and deleted calendar entries past those times are deleted then,
and versions in group folders are thinned as the hourly job reaches each folder.

## Video: relay over TLS on 443

Media reaches LiveKit on `45000-45100/udp` or, from a network that blocks UDP, on
`7881/tcp`. A client behind a network that allows only 443 uses LiveKit's TURN
relay over TLS instead: it connects to `turn.<PILOT_TENANT_HOST>` on 443,
Traefik terminates TLS there (an ACME certificate from the same resolver as the
HTTP routers) and hands the plain stream to LiveKit's TURN port `5349`. LiveKit
gives its ICE servers to the client, so no client change is involved.

- **Where it is configured.** `PILOT_TENANT_HOST` in `state.env` reaches both
  halves. `gremion-render` renders `docker/livekit/livekit.yaml` from
  `docker/livekit/livekit.yaml.tmpl` (gitignored, bound read-only; a config that
  was not rendered refuses `up`) with `turn.enabled: true` and
  `domain: turn.<PILOT_TENANT_HOST>`. `docker compose --env-file state.env` reads
  the same key for the Traefik labels of the `livekit` service in
  `docker-compose.prod.yml`: one TCP router `livekit-turn`, rule
  ``HostSNI(`turn.<PILOT_TENANT_HOST>`)`` on `websecure`, `tls=true`, the
  `TRAEFIK_CERT_RESOLVER` resolver, never passthrough, to port `5349`.
- **No outside STUN server.** The template names one STUN entry, the relay's own
  `turn.` name (a reserved placeholder without a customer host), so that LiveKit
  does not give browsers its built-in list of public servers. `3478/udp` is not
  published and the entry answers nothing.
- **Port split.** The published block is unchanged: `45000-45100/udp`. Media
  takes `45000-45050`, the relay's allocations `45051-45100`. `3478/udp` is not
  published. `7881/tcp` stays the media fallback. Nothing in the firewall
  template or the edge guard changes.
- **Capacity.** The relay has 50 ports, about 25 relayed participants at once (a
  relayed participant uses a port to send and one to receive). A call between
  clients that reach the media ports directly does not use them. LiveKit has one
  CPU core (and 512 MiB) for the relay's crypto and the media it forwards.
- **Install prerequisite.** A DNS record `turn.<customer host>` pointing at the
  host's edge address, in place before the first `up` of the video profile:
  without it the certificate cannot be issued and relayed clients cannot connect
  (direct media is unaffected).
- **Without `PILOT_TENANT_HOST`** the relay is off exactly as before: no TCP
  router label is read by Traefik, no certificate is ordered, and LiveKit keeps
  the whole `45000-45100` block for media. `gremion-render` refuses a value that
  is not a lower-case host name.
- **Verification.** `gremion-verify` still refuses every TCP or UDP router on
  `web` or `websecure`, with one exception: the TCP router named exactly
  `livekit-turn@docker` on `websecure` alone, rule exactly
  ``HostSNI(`turn.<PILOT_TENANT_HOST>`)``, a non-empty `tls.certResolver`, not
  passthrough. A second TCP router next to it, a UDP router, and any router when
  `PILOT_TENANT_HOST` is unset stay failures.

## Uploading and importing files

The files page takes files and whole folders, by button or dropped onto the list. There is no size limit per file
of its own, and no limit per day or per person; what a customer may keep is the storage limit below.

- A file up to 10 MiB goes up as one request. A larger one goes in parts of 10 MiB (larger parts only above about
  97 GiB, Nextcloud numbers at most 10,000), through `/api/files/upload-chunk`, with the signed-in person's own token.
- One request is at most 100 MiB (`BODY_SIZE_LIMIT`, `docker-compose.app.yml`), and it has to arrive within 600
  seconds (Traefik's `readTimeout` and the app's request timeout).
- Three files go up at a time, of them one at most in parts. The edge allows 3000 requests a minute from one address, with bursts of 1500, and 500
  at the same time; where it says 429 the page waits and goes on.
- A file that is already there with the same name and size is skipped; the content is not compared. So an import
  that was interrupted is finished by choosing the same selection again. For another size the page asks once:
  replace, keep both, or skip.
- Two chosen files with the same folder and name are both kept: the second gets a numbered name, such as
  `minutes (2).pdf`. A file that is there already under that numbered name with the same size counts as this one.
- A part without content, and an upload in parts of 0 bytes, are refused. An empty file goes up as one request.
- Leaving the files area or reloading the page ends the import; opening another folder does not. When the sign-in
  ends during an import, the list of what is missing stays, and the person signs in again in a new tab.
- A folder that the person may only read, an archived one included, offers no upload. Every write is Nextcloud's to
  decide all the same.
- Imported files carry the time of the upload, not the time they had on the computer they came from. A folder picker
  names no empty folders; a dropped folder keeps them.
- An upload that was cancelled or broke off can leave parts behind in the person's upload folder in Nextcloud. They
  are not part of the files. Look at the free space on the disk during and after a large import.

After an install or an upgrade, upload one file larger than 10 MiB on a test customer and download it again: an
upload in parts runs against a real Nextcloud only there.

With `FILES_BACKEND=service` the files service holds each request in memory as a whole, the app gives up on a call
to it after 5 seconds, and a folder that may only be read still shows the upload buttons.

## Storage limit per customer

Each customer may keep 200 GB of files (counted in 1024 steps). The app applies the limit itself: a group folder
quota is per folder, and a customer has many folders. There is no setting; the figure is a constant of the files
module. The limit reserves nothing: the disk has to hold what the customers use, and the backups.

**Counted**

- the customer's group folders: every folder whose mount point carries its key, and folders its units' records name;
- the personal folders of the accounts in its realm.

**Not counted:** trash and old file versions; what the app stores under the Nextcloud service account (protocol
drafts, retention copies, news drafts, newsletter drafts); finance receipts, in the app's own storage or under the
service account with `STORAGE_BACKEND=nextcloud`. Files sent in chat are not counted yet.

**Checked** before an upload, a copy and a chunked upload through the app. What does not fit is answered with 507
and a plain sentence. Creating folders, moving, renaming and deleting are never refused. Files saved by the online
editor are not checked; they count at the next measurement.

**Measured** when needed and kept for five minutes. Before an upload is refused the use is measured again, so
deleted files free room; a figure younger than 30 seconds is not measured again.

**Writes on top of the figure**

- A write that is still running is counted from the moment it is let through.
- A write that fails gives its bytes back at once. Should Nextcloud have stored it all the same, the next
  measurement finds it.
- A write that Nextcloud does not answer in time counts as failed, although Nextcloud may still be carrying it out,
  as with a very large copy. It is then not counted until a measurement finds what was stored.
- A write that succeeded stays added until a measurement that began after it ended is complete, group folders and
  personal folders both. While a measurement runs, and after one taken while a write ran, the figure can count such
  bytes twice. An upload that does not seem to fit while a measurement runs waits for its end, up to 15 seconds, or twice that when the
  request had already waited for the same measurement.
- The chunks of a chunked upload that is not finished are not counted. Each chunk is checked against the limit, and
  the file counts once it is assembled. While Nextcloud assembles it, at most 100 MiB of it is counted.

**When a figure is missing**

- As long as the group folders have never been measured (Nextcloud or the database does not answer), uploads are
  answered with 503 "cannot be checked".
- When only the personal folders cannot be measured (Keycloak or the Nextcloud user list does not answer), uploads
  go on with the last personal figure, or none, and the figure says that it is incomplete. What was written to
  personal folders since that figure counts until the next measurement, and then again once they can be measured.
- A group folder that Nextcloud has not scanned yet (it reports a negative size) counts as 0. Uploads go on, and the
  figure says that it is incomplete.
- All of these, and accounts without a personal folder, are logged by the app under `[files:storage]`, without names
  or ids.

Administrators (`council-admin`, `it-admin`) see the figure under the heading of the files page. After an install
or an upgrade, open that page once as an administrator: a figure shows that the measurement works.

For a customer on a secondary host, the accounts created by its members' own sign-in are not found by this count
(see "Nextcloud account addressing" below), so their personal folders count as empty.

## Two customers on one install

An install has one customer, and that is the default. Everything above this
section describes it, and nothing in this section changes it: every switch below
is **off by default** (absent or empty means off, or the old behaviour), and an
install with one customer renders, starts and answers exactly as it does without
them. This section is for an operator who adds a second customer on a host of its
own, for example a canary or test customer beside the real one. It says what that
customer gets, in which order to set it up, how to switch chat over, and what
stays shared.

The second customer has its own host, realm, kernel database, module databases
and tenant config. It shares the install's one Nextcloud (with Collabora), one
Synapse (with LiveKit and Element Call), one Keycloak, one Postgres server per
service and one edge. What a module gives it therefore depends on where that
module's data lives: in the customer's own database (board, calendar) or on a
shared service (files, votes, messaging and video).

### The switches

Read from the code that acts on them, not from a plan.

| Switch | File | Default | Read by | Applying it recreates |
|---|---|---|---|---|
| `SECONDARY_TENANT_HOSTS` | `state.env`; the same line in both `app-<colour>.env` | empty: one customer host | the host-side create, the module guard, `gremion-services wire`, `gremion-validate-env`; the state compose reads it for Nextcloud's trusted editor hosts and Collabora's `server_name`; the app compose passes it to the control panel for the note on "Neuer Mandant" only | with a value, `nextcloud` and `collabora` of the state project (their environment changes: the first customer's files and office restart once) and, on the next deploy, the control panel |
| `SECONDARY_TENANT_MODULES` | `state.env`; the same line in both `app-<colour>.env` | empty: only `board` and `calendar` | the create and the module guard (through `secondary_optin_load`), `gremion-validate-env` | nothing: it is read when a customer is created or a module is enabled. The app compose passes it to the control panel, so the note on "Neuer Mandant" names the modules the install opts in |
| `SYNAPSE_JWT_LOGIN` | `state.env` | `on` (absent counts as on) | the `matrix` container (render, entrypoint, health check), `gremion-services wire`, `gremion-validate-env` | `matrix` (chat restarts for every customer) |
| `MATRIX_IDENTITY` | both `app-<colour>.env` | `legacy` (absent counts as legacy) | the chat code of `gremion-ui` on every call; the validator, for the messaging opt-in | `gremion-ui` of that colour: the active one when `wire` step 7 or a deploy recreates it, the other when it is next switched to |
| `NC_PROVIDER_PER_CUSTOMER` | `state.env` | `off` | `gremion-services wire`, secondary branch, step 6a | nothing; read when a secondary customer is wired. NOT YET SAFE: see the operating limits below |

`gremion-validate-env` accepts only `on` or `off` for `SYNAPSE_JWT_LOGIN` and
`NC_PROVIDER_PER_CUSTOMER`, judges `SECONDARY_TENANT_MODULES` (a space-separated
list of the fixed opt-in ids, refused without `SECONDARY_TENANT_HOSTS`), and reads
`MATRIX_IDENTITY` only for the messaging opt-in. The app judges `MATRIX_IDENTITY`
itself: an unknown value is not read as `legacy`, chat refuses with the German
503, so a typo can never fall back to the shared-username identity.

### A secondary customer host

`PILOT_TENANT_HOST` stays the first customer's host. These stay bound to it: the
video relay's name (`turn.<PILOT_TENANT_HOST>`), the Element Call config file the
install renders, the leaves' `PUBLIC_BASE_URL` setting (the links of a mail no
longer use it), `COLLABORA_PUBLIC_URL`
as Nextcloud's installer reads it, the first customer's Nextcloud login provider
`Keycloak`, and the Synapse issuer while `SYNAPSE_JWT_LOGIN` is `on`. What the
code makes per request host is described per module below.

**Switch it on.** Add `SECONDARY_TENANT_HOSTS=canary.example.org` (comma-separated
lowercase DNS names, no scheme, port, path or wildcard) to `etc/env/state.env`, and
the same line to both `app-<colour>.env` so that "Neuer Mandant" shows it (the
panel only displays the list; the host-side create reads `state.env` and nothing
the request says). `gremion-validate-env` refuses a malformed list, a duplicate,
the platform domain, a platform host, the control panel host, `PILOT_TENANT_HOST`
and its `turn.` relay host. Empty or absent means exactly one customer host, as
before, with the state compose rendering unchanged. With a value, Nextcloud's
trusted editor hosts (`NEXTCLOUD_PUBLIC_HOSTS`) grow by the listed hosts, and
Collabora's `server_name` is left empty so that it names the host of each request
(Traefik keeps it): with one fixed name a page on the second host would be told
to use the first.

**The default is core-only.** A customer on a secondary host gets login, board
and calendar, each on its own host, realm and databases. The calendar's own data
is the customer's; only its optional CalDAV mirror into the shared Nextcloud
needs the customer's own collection, which `gremion-services wire <slug>` creates
for it (the leaf cannot create one itself; a push that finds no collection fails
and is given up after three attempts per entry). Until `wire` has run for the
customer, nothing is written to the shared service. Every other module is refused
by default (default deny: `SECONDARY_HOST_MODULES` in `infra/host/lib/common.sh`).

**The host side enforces it** instead of leaving it to the operator:

- the create accepts `PILOT_TENANT_HOST` and a listed host and refuses every other
  host, naming what is allowed; on a secondary host it refuses, before anything is
  created, any module that is neither `board`, `calendar` nor opted in below;
- the customer's tenant config is created with every other module switched off
  (`SECONDARY_HOST_MODULES_OFF`, less the opted-in ids), because a config reads a
  module as on until it says otherwise, and with those ids listed as
  `pinned_off_modules`. The app pins every listed module off on each read and
  write of the module switches, and the list is not part of any settings update:
  neither a settings change nor "Konfiguration zurücksetzen" by the customer's own
  IT admin can switch such a module back on, and the provisioning worker and the
  route gate read the pinned value;
- the protocol routes (create, editor URL, publish, public PDF, detail) are
  governance and always on, so they read the current customer's files switch
  instead of the build-wide document port: with it off, minutes live in the app
  only (the in-app text), and the shared Nextcloud and Collabora are not called
  for that customer;
- the module enable (executor, council admin and break-glass alike) refuses the
  same modules for a customer registered on a secondary host;
- `gremion-services wire <slug>` takes a customer registered on a listed secondary
  host through its own, narrower branch (see "A customer on a secondary host"
  under the wire steps), and refuses a customer whose registered host is neither
  `PILOT_TENANT_HOST` nor an entry of `SECONDARY_TENANT_HOSTS`, before it copies a
  secret, writes a key or starts a container.

### What a secondary customer gets per opted-in module

`SECONDARY_TENANT_MODULES` is a space-separated list of catalogue ids from a
**fixed set**: `files`, `votes`, `messaging`, `content`, `publishing`, `handover`. An id
outside the set is refused by `gremion-validate-env` and never allowed, whatever
the key says; so is a duplicate. `publishing` is the newsletter: the customer's
switch and pin carry its manifest id `newsletter`. The
list is read from `state.env` when a customer is created and when a module is
enabled for it: the create leaves the listed modules out of the customer's
switches and out of `pinned_off_modules`, and the module guard lets them through.
A refused list is handled differently by its two readers. The **create** of a
customer on a secondary host stops at once with "nothing was created", even for a
customer that wants board only, because the list is judged before anything is
made. The **module enable** (the guard in the host's customer operations) opts
nothing in: a refused list leaves the core modules and lets a first customer's
enable through unchanged, and a refusal for a secondary customer then names the
list. The create of the first customer never reads the list.

| Module | What the customer gets | What stays shared or is not given |
|---|---|---|
| board (core) | its own board, in its own kernel or board database as its location flag says (`t_<hex32>__board` once the board lives in the board module's database) | nothing shared |
| calendar (core) | its own calendar database (`t_<hex32>__calendar`, the lifecycle's); the CalDAV mirror goes to the customer's own collection (`gremion-<slug>`) of the leaf's shared Nextcloud account, created by `wire` step 6b | the Nextcloud account that owns the collections is the one install-wide account |
| files | one group folder per org unit on the shared Nextcloud, named `<unit name> (<key>-<fragment>)` and with its own group `ou-<key>-<unit id>`, where `<key>` is the customer's namespace key (the first 10 hex digits of sha256 of its tenant id; `gremion-files-namespace --key-of <tenant id>` prints it) and `<fragment>` the first 8 hex digits of sha256 of the unit id (`--fragment-of <unit id>`), so two customers can each have a unit of the same name and so can two units of one customer; members are shown the plain unit name and never the suffix, a Files address is `/files/<unit id>/...` (it carries neither name nor key and survives a rename), and the app finds a folder by the folder id of the provisioning ledger, never by name; renaming a unit renames its folder's mount point (the ledger row goes back to pending in the same transaction as the name, the next provisioning pass renames the folder found by its recorded id, and a refused rename is retried by the worker); a folder is adopted on a retry only when it carries that unit's own group (the mount point alone proves nothing on a shared instance); folders made before the namespace (and those of the first namespace release, `<unit name> (<key>)`) keep their name and group, whatever a member sync or a resync does, until [the move](#moving-existing-group-folders-into-the-customer-namespace); only when their unit is renamed does the app rename such a folder, to the current form, keeping its group; the editor URL is built on the request's own host, which Nextcloud trusts and Collabora names; the retained-records folder and its groups are named per tenant | one Nextcloud, one Collabora, one `richdocuments` configuration; the Nextcloud accounts are the open point named in the operating limits |
| votes | polls on the shared Nextcloud Polls: every poll is created by the install's one Nextcloud admin account and bound to the customer by a leading marker `[gt:<tenant id>]` in its title; every list and by-id read checks it, and another customer's poll answers 404; the poll pages and routes read and vote with the acting member's own bearer when the request has one (Karenz and retained copies use the admin account) | the Polls app and its database are shared; the binding is the app's marker, not a Nextcloud group |
| messaging | its own Matrix accounts `<slug>.<escaped username>`, its own unit rooms (alias `#stura.<slug>.<unit>`), archive aliases (`#stura-archiv.<slug>.<unit>-<time>`) and meeting rooms (`#meeting.<slug>.<event>`); every room carries a tenant marker state event written by the admin bot, and a room found behind an alias is adopted only when that marker names the customer; video calls: the call frame's config names the requesting host's own token service, and the participants' names drop the customer prefix | one Synapse and one LiveKit; the alias directory is global; see the switch-over below, the three switches it needs, and the operating limits |
| handover | its own database (`t_<hex32>__handover` on `handover-postgres`), opened by the leaf as the module's app role by tenant id; the pages and `/api/handover` are served by the app on whichever customer host the request names, and a request answers only for the customer that host resolves to; it is enabled for the customer after the create (it cannot be ticked on the create form), and its isolation test covers three customers' databases and, for one customer with several bodies, the isolation between those bodies (it does not exercise the host resolution or the module guard of a secondary host) | nothing shared: no chat, files or mail link; the module stays off for a customer until the operator enables it |
| content, publishing | the e-mail links (the unsubscribe link included) are built from the sending customer's own host: the leaves ask the kernel for it on every send (`/api/internal/content/link-base`, `/api/internal/newsletter/link-base`); the news drafts are keyed per customer on the shared Nextcloud. List `publishing` only once the release that keys the newsletter drafts per customer is live | one Nextcloud and one Collabora hold the drafts; the mail goes out through the install's relay, so the sender address and the EHLO name are the install's |

`messaging` needs three switches before the list is accepted, and the validator
names only the ones that are missing: `SYNAPSE_JWT_LOGIN=off` in `state.env` and
`MATRIX_IDENTITY=namespaced` in `app-blue.env` and in `app-green.env`. They are the
chat switch-over below. The check reads those env files and nothing else: neither
the create nor `gremion-validate-env` asks the running `matrix` or `gremion-ui`. So
the three lines being written is not the switch-over being done. With the lines
written but not applied, the create passes while `matrix` still offers the JWT
login and the running `gremion-ui` is still on the legacy identity, which builds
chat without the namespaced accounts. Apply the switch-over and read it back first
(the login flows read back from the running `matrix`, then the wire of the first
customer, which recreates `gremion-ui`), and only then list `messaging`.

### Order for a second customer

1. DNS for the second host, pointing at the host's edge address. The realm must
   answer publicly on it, with a certificate the install trusts: the secondary
   wire stops at its first step otherwise (an ACME staging certificate fails
   there).
2. `SECONDARY_TENANT_HOSTS` in `state.env` and both app files; `gremion-validate-env`;
   apply it (Nextcloud and Collabora recreate, see the switches).
3. Only for messaging: steps 1 to 5 of the chat switch-over below, applied and read
   back from the running services (the next step's check reads only the env files),
   before the next step.
4. `SECONDARY_TENANT_MODULES` in `state.env` and both app files (`gremion-validate-env`
   again; it names a missing chat switch).
5. Create the customer from the panel with the secondary host. Add the host to
   `etc/tenant-hosts.txt` (certificate and DNS checks), and point `CD_PROBE_HOST` at
   it if it is to be the CD canary. A customer that exists already keeps the pins
   it was created with (there is no unpin verb): to give it a module that was
   outside the list at its creation, it is deleted and a new customer is created
   under a new slug (a deleted slug stays reserved). The one exception is
   `handover`: the app lifts that single pin when the platform enables the module
   for the customer, and no other pin; the enable itself is refused by the host
   until the id is in `SECONDARY_TENANT_MODULES`. That host guard is the only check of the
   list, and it does nothing while `SECONDARY_TENANT_HOSTS` is empty. Removing `handover`
   from `SECONDARY_TENANT_MODULES` later does not re-pin a customer that already has the
   module enabled.
6. The first customer must be wired before the second: `gremion-services wire <primary
   slug>`, then `gremion-services wire <slug>` for the second (its secondary branch).
   The secondary wire reads the first customer's provider and the bot token the
   running app carries, and stops before writing anything when either is missing.
7. The probe's fixture, made by hand in both customers (header of
   `infra/host/bin/gremion-isolation-live`): an org unit named `isoprobe` with its
   chat room and files folder, a member `isoprobe` in it
   (create this user in the customer realm's admin console with that user name; the
   app's invitation draws a random one), a file
   `isoprobe-<slug>.odt` in the folder, a poll and a calendar event titled
   `isoprobe-<slug>`.
8. `gremion-isolation-live <slugA> <slugB>`, and read every section. It is
   report-only and does not feed the enable gate; what its verdicts prove is on
   [Isolation evidence](https://github.com/Hello-N00del/gremion/wiki/Isolation-evidence). A customer that opted in only to
   files and votes has no chat: the chat and call sections read NOT-ENABLED and the
   run exits 3, which is not a pass.

Decommission a secondary-host customer before removing its host from the list, and
remove its objects on the shared services by hand
([../runbooks/tenant-lifecycle.md](../runbooks/tenant-lifecycle.md), "A customer on
the shared Nextcloud and Synapse").

### Chat switch-over runbook

Chat on a homeserver that several customers share needs the chat service to offer
no login of its own and the app to name every account by customer. Both are
deployment switches, and they are one change: chat is down for every customer,
the first included, between the first step and the last. Plan a window.

- With `SYNAPSE_JWT_LOGIN=off` and `MATRIX_IDENTITY=legacy`, the app's login (by
  JWT) has no flow to use and chat is broken.
- With `MATRIX_IDENTITY=namespaced` and the JWT or single sign-on login still
  offered, chat refuses with the German 503 (the app asks the homeserver's login
  flows and remembers a clean answer for a minute): in that mode the app is the
  only party that decides which Matrix account a login is.
- `MATRIX_IDENTITY=namespaced` renames every chat identity: `@max:<server>` becomes
  `@<slug>.max:<server>`, and new unit rooms get `#stura.<slug>.<unit>` aliases.
  Existing legacy accounts are not renamed or merged: members get new accounts.

**The decision.** The operator decides, and records it, between two ways:

- **a wipe**, only while chat holds test data. It removes every account, room,
  message and media file of every customer on that homeserver, and the admin
  bot's registration. The data is two volumes of the state project:
  `messaging-pg-data` (the Synapse database) and `synapse-data` (media and the
  homeserver's signing key), which compose names `<project>_<volume>`: read the
  full names from `docker volume ls`. Stop `matrix` and `messaging-postgres`, remove
  those two containers by name (`docker volume rm` refuses a volume that even a
  stopped container still references), then remove the two volumes by name. Never
  the project's other volumes and never with `down -v`. Applying the state project
  in step 3 creates the containers and empty volumes again;
- **a migration of the existing accounts** to the namespaced names. It is **not
  built**: nothing in this repository renames accounts or moves rooms. A homeserver
  that holds a real customer's chat is not wiped, and until a migration exists it
  does not take the switch-over.

One more fact belongs to the decision. A unit whose chat room was provisioned
before keeps its room id in the customer's provisioning ledger as a finished
resource, and the app reuses a finished row as it is. After a wipe those room ids
no longer exist, and the committee page's "Erneut provisionieren" and the retry in
`wire` step 8 (which only puts failed rows back) do not create the room again. No
verb in this repository clears those rows: settle how before wiping, or the
first customer's existing units stay without a room.

**The steps.**

1. Stop chat: announce the window and stop `matrix` (state project).
2. Wipe or migrate, as decided above. A migration has no step here.
3. `SYNAPSE_JWT_LOGIN=off` in `etc/env/state.env`; `gremion-validate-env`. Applying
   it recreates `matrix`: the render then has no JWT login and no single sign-on
   provider (no realm key fetch, no issuer needed), and the container's health
   check reads unhealthy while either flow is offered. Read the flows back from the
   running service: `GET /_matrix/client/v3/login` through the edge lists exactly
   `m.login.application_service`.
4. `MATRIX_IDENTITY=namespaced` in **both** `app-blue.env` and `app-green.env`. With
   `SYNAPSE_JWT_LOGIN=off` a colour left on `legacy` has no login flow to use, so
   chat is broken as soon as that colour is switched to (the first bullet above),
   and it would provision accounts under the legacy identity. Applying it recreates `gremion-ui` of the colour: `wire` step 7 recreates the
   active one in the next step, the other colour carries it when it is next
   deployed or switched to.
5. Re-wire the first customer: `gremion-services wire <primary slug>`. With the
   switch off it copies no Synapse client secret, writes no issuer or fetch URL,
   recreates `matrix` out of bootstrap mode, keeps the admin bot's recorded token
   when it still verifies, registers the bot only when its account is absent (after
   a wipe it is registered afresh; on a homeserver that still holds the bot account
   with a token that no longer verifies the bootstrap fails and the wire stops, and
   the token is restored by hand), asserts the
   login flows are exactly the expected set, and recreates `gremion-ui`.
6. For a second customer with chat: list `messaging` in `SECONDARY_TENANT_MODULES`
   (the validator now accepts it), create the customer, and `gremion-services wire
   <slug>`. The secondary wire does not touch `matrix`: that customer's accounts are
   made by the app on first use and its rooms by provisioning.
7. Probe: log in as a member of each customer and open a room (the app mints the
   token itself), then `gremion-isolation-live`. Both customers need messaging
   for the chat and call sections to judge anything.

### Operating limits of two customers on one install

What is shared or not available, named so that nobody reads more into the setup
than it gives:

- **One TURN relay name.** The video relay on 443 is `turn.<PILOT_TENANT_HOST>`
  with one certificate, one LiveKit key pair and one signalling endpoint
  (`/livekit-sfu` on the platform host) for every customer; its 50 relay ports are
  shared. A second customer's calls use the first customer's relay name.
- **Shared Synapse and Nextcloud databases and backups.** All customers' chat is
  in one Synapse database and media volume and all customers' files and polls in
  one Nextcloud database and data volume. The install's backups of them are
  per install: there is no per-customer restore, and a deleted customer's data
  stays in those backups until they rotate out. Teardown on the shared services
  is manual.
- **No unpin verb.** A secondary customer keeps the `pinned_off_modules` it was
  created with. Changing the opt-in does not change an existing customer; a
  customer that needs another module is created again under a new slug.
- **Device continuity is lost under app-minted Matrix logins.** The login the app
  mints for a namespaced account belongs to no device and ends at a time the app
  sets; a device id the client presents is ignored. The admin login takes no device
  id, so a client that needs a device, for end-to-end encryption keys, cannot use
  it: it gets no device at all, not a new one per login.
- **`MESSAGES_BACKEND=service` is held.** The service backend still logs in by JWT.
  With `MATRIX_IDENTITY=namespaced` chat refuses (the German 503) in that mode;
  the pilot compose sets no such key.
- **Nextcloud account addressing (open).** The secondary wire registers the
  customer's provider `Keycloak-<slug>` with `--unique-uid=1`, so an account
  created for its members by a bearer carries an id that `user_oidc` derives from
  the provider and the Keycloak id. The files module creates the accounts it
  provisions under the provider named by `NEXTCLOUD_OIDC_PROVIDER_ID` (the first
  customer's, raw Keycloak ids), or, with `NC_PROVIDER_PER_CUSTOMER=on`, under the
  customer's own provider id, and in both cases names the account by the raw
  Keycloak id in group, file and erasure calls. Whether a secondary customer's
  member then reaches its group folders is not shown by anything in this
  repository. The switch is **off** and says it is not safe: leave it off and treat
  files for a secondary customer as unproven. The probe's files section does not
  settle it: it addresses the fixture user's Nextcloud account by the Keycloak
  subject (WebDAV path and `occ user:info`), so for accounts under derived ids it
  does not PASS (a failed positive control reads FAIL, a missing account
  NOT-READY): read that as a finding about the setup. The votes code does not name
  Nextcloud accounts by id: it acts with the member's bearer or the admin account.
- **Content and publishing** are opt-in for a secondary customer (table above); without the opt-in they are created pinned off.

### Moving existing group folders into the customer namespace

A group folder made before the namespace is named by its unit alone (`Vorstand`) and sits in
the group `ou-<unit id>`. The app keeps working on such a folder (it goes by the folder id in
the ledger). A folder made from now on is named `<unit name> (<key>-<fragment>)` (the fragment is
the unit's, see `--fragment-of`), so it never meets an old plain name, a second customer's unit of
the same name gets its own folder, and so does a second unit of the same customer. The old folders
are moved into the same form so that every folder looks alike.
`infra/host/bin/gremion-files-namespace` moves them, once, for every customer:

```
gremion-files-namespace                      # dry run: lists every move, changes nothing
gremion-files-namespace --slug <slug>        # the same for one customer
gremion-backup                               # first
gremion-files-namespace --apply --backed-up --reason "<why, 10 to 500 characters>" [--slug <slug>]
```

It reads the customers from the control registry, each customer's ledger (and the folder bindings a
module switch-off keeps) from its kernel database, and Nextcloud's folder and group lists through the
Nextcloud container's own admin credentials. Per folder it renames the mount point to
`<unit name> (<key>-<fragment>)` (the unit's current name from `org_units`, the base of the old
mount point only for a unit that no longer exists), creates the group `ou-<key>-<unit id>` with the old group's members and
permission bits, repoints the ledger and the Karenz binding in one statement, then takes the old group
off the folder and deletes it (kept while another folder still carries it). The folder id never
changes: no file is moved. A folder it cannot move without guessing (not on Nextcloud, not carrying the
recorded group, the target name taken, another customer's key on it, a unit name with a slash, a backslash, a
percent sign or a control character (the app does not give a folder such a
mount point on a rename either), or one folder id named in the ledgers of more than one customer) is printed as `PROBLEM`, in the dry run as well, and left alone; the
exit code is 1. A folder that two customers' ledgers both name (it can happen where two customers were
built from the same demo seed, because the old adopt rule matched on name and unit id) is a `PROBLEM`
for each of them: decide by hand whose it is before moving anything, because whichever customer went
first would take it from the other. A group that more than one folder carries, or a unit id that
occurs in more than one customer, is copied by the unit's roster only; if none of the group's members
is on the roster (for instance Nextcloud accounts with ids derived from the identity provider) the run
stops with the old group untouched.

- It is idempotent: a second run prints `already in the namespace` for every folder and changes
  nothing, and an interrupted folder is finished by the next run.
- `--apply` needs `--backed-up` (take `gremion-backup` first: the kernel databases and the Nextcloud
  data are what a way back needs) and `--reason`. It takes `runtime/hostd.lock`, writes an access record
  per customer before it touches that customer, and writes the state it is about to change to
  `<root>/runtime/files-namespace/<time>.json` (mode 0600) before the first change.
- `--apply` starts only when the bindings of every customer in the registry could be read, whether or
  not `--slug` selects it: which customers name a folder is known only then. If one cannot be read it
  prints a `PROBLEM` line per customer, exits 1 and changes nothing; the dry run still plans the others.
- A folder made before the namespace whose ledger row never stored its folder id is not adopted by the
  app: it makes a new, empty folder in the namespaced form (a mount point alone proves nothing on a
  shared instance). The program only moves folders a ledger or a Karenz binding names, so a folder
  like that stays under its plain name; find it by comparing `/files` with the Nextcloud folder list
  after `--apply`.
- Run the dry run first and read it. After `--apply`, open `/files` as a member of each customer: the
  units are listed by their plain name, and a document opens.
- Until it has run, the app is unchanged for the folders that exist; only a folder made from now on
  carries the key.
- Not carried over: step 4 deletes the old group `ou-<unit id>`. Nextcloud shares made to that group
  (members can share from `/cloud`) and folder permission rules keyed on it go with it; the program
  neither detects nor copies them, and the saved pre-change file records only the folder list. Look for
  them before `--apply` if members use them. A member removed through the app while a folder is being
  moved is removed from the old group only and would stay in the new one: run `--apply` when nobody is
  changing rosters and compare the new groups' members with the rosters afterwards.
- Units whose folder failed before the deploy (for instance with `Mount point already exists`) are
  retried by the app on its own only for 24 hours after their first failure; after that the ledger
  stops retrying them. If the deploy lands later than that, give those rows a fresh start, per
  customer, after the deploy and before the check in `/files`:
  `docker exec -i <state postgres container> psql -U <postgres user> -d t_<tenant id without dashes>__kernel -c "UPDATE provisioning_resources SET attempts = 0, first_failed_at = NULL, next_attempt_at = NULL WHERE subsystem = 'nextcloud' AND status = 'failed'"`.
  The next provisioning pass then makes the folder in the namespaced form.

### Evidence for two customers

What exists: the recorded cross-customer cases at the app layer against recording
fakes of one shared Nextcloud and one shared Synapse, including two customers on
one homeserver in the namespaced identity (see
[Isolation evidence](https://github.com/Hello-N00del/gremion/wiki/Isolation-evidence)); and `gremion-isolation-live`, the
host program that probes the running stack in both directions. What is owed:
one host run of that program on the install that uses this, with its output kept
beside the run; nothing in this repository records one. Do not cite the app-layer
cases as a statement about Nextcloud's or Synapse's own authorisation.

Also owed after the deploy that first uses it: the realm's discovery document at
the secondary host names that host as issuer; a login on it; the customer's edge
router listed and enabled in `gremion-verify`; a CD run with `CD_PROBE_HOST` set to
it; a document of each customer opened by hand on its own host, with save and
close (the probe leaves them unproven); with messaging, one message and one call
between two members of each customer.

**Operating notes.**

- A secondary-host customer's tenant config file carries its `pinned_off_modules`
  list: back it up and restore it as a whole.
- The CD canary: with `CD_PROBE_HOST` set to the secondary host, the public probe
  asks only that customer's `/readyz` and login page. It catches nothing about
  chat, files, office editing or video, which run on the shared services whatever
  the canary's modules; those need their own checks.


## Calendar: move to the lifecycle database

Before this release the calendar leaf kept each customer in `calendar_<slug>` on
`calendar-postgres`, a database it created itself. The platform lifecycle (switch-off,
export, Karenz block, purge) acts on `t_<hex32>__calendar`, which stayed empty, so a
switch-off, an export or a purge acted on the wrong database. The leaf now opens the
lifecycle database. A customer that already has data needs it copied once.

**Order.** The leaf must not write to the old database while the data is copied. A release
that starts before the script ran is safe, not silent: the new leaf answers `503 move_pending`
for every customer whose catalogue row still names `calendar_<slug>`, and serves nothing and
writes nothing (into the empty lifecycle database) until the script has recorded the lifecycle
name, which is its last step per customer. A customer without a catalogue row is new and is
served at once. Even so, hold continuous deployment (or run the script before the release) so
customers are not left on 503 longer than the move takes. So:

1. Add `CALENDAR_APP_PASSWORD` to both `app-<colour>.env` files (upgrade runbook,
   step 2) and enable the calendar module for each customer that has calendar data
   (the lifecycle then creates and migrates `t_<hex32>__calendar`; the script refuses
   a customer without it and never creates a database).
2. Stop `calendar-service` of the running colour.
3. Dry run. The host has no Node, so the program `gremion-calendar-move` (in
   `infra/host/bin`, installed in `/opt/gremion/bin`) runs the script as `docker run --rm` of the
   digest-pinned node image that `mail.env` names (`VENDOR_MAIL_NODE_IMAGE`, the image
   `gremion-vendor-mail` runs in). The script reaches the server by `docker exec` as its admin
   over the container's own socket, so that one container gets a docker CLI (read-only)
   and the docker socket (read-write) for the run: it is capability-less, has no network, runs as
   your uid and mounts only the script, the CLI, the socket and, with `--apply`, the backup
   directory. The CLI is not the host's own binary (the build of the host's docker package is not
   assumed to run in the node image): the program copies it out of the digest-pinned docker CLI image
   named in the program (`CLI_IMAGE`) with `docker create` and `docker cp`, into a private temporary
   directory, and removes the helper container and the copy when it ends. The first run therefore
   pulls that image; on a host without registry access, `docker pull` that reference beforehand. A
   preflight runs the copied CLI once inside the node image without the socket; a CLI that does not
   run there is refused by name before anything is touched. The
   database container defaults to `${STACK}-state-calendar-postgres-1`
   (`--container` names another). The default admin login (`--admin-user`) is `calendar`, the
   compose default of `CALENDAR_PG_USER`: an install whose `state.env` sets another
   `CALENDAR_PG_USER` passes that value as `--admin-user`.

   The script is taken from the release clone you name with `--release`: this step runs BEFORE
   the deploy, and until `gremion-deploy` switches the symlink at its step 12, `/opt/gremion/current`
   is still the previous release, which carries no move script (a bare run of the installed
   program is refused with exit 2 and points at `--release`). `$REL` is the release clone of the
   upgrade runbook (`export REL="/opt/gremion/releases/${TAG}"`, cloned at its step 1, before
   anything is stopped). Read what it plans:

   ```bash
   gremion-calendar-move --release "$REL"
   ```

4. `--apply`, with a backup directory on the host (it is created `0700` when absent, its absent
   parents with the default mode; an existing one is used as it is, its mode is not changed, and it must be owned by
   the user who runs the program, because the move container runs as that uid without
   capabilities and a directory of another user is refused by name before anything is copied;
   a second `--apply` with the same directory is a no-op that takes no new backup; the script's
   lines name it as `/backup/...`, the launcher prints the host path):

   ```bash
   gremion-calendar-move --release "$REL" --apply --backup-dir /opt/gremion/backups/calendar-move-$(date +%Y%m%d)
   ```

   Per customer it takes a `pg_dump -Fc` of `calendar_<slug>` into the directory first and
   checks that `pg_restore` reads it, copies every table in one transaction, compares the
   row count and a checksum of every table with the source inside that transaction (any
   difference rolls the whole copy back; the source is read once more just before the
   commit, and a write or a new connection that arrived meanwhile rolls it back too), then
   marks the source database retired (a
   database comment it reads on the next run) and records the lifecycle name in the
   catalogue. It refuses a customer (dry run and `--apply` alike) while another session is
   connected to `calendar_<slug>`: the message names the number of connections. That check sees
   only sessions that are open when it looks, so it does not replace the order above: stop
   `calendar-service` first, because a leaf that connects after the mark would write into a
   database that is retired. It never drops, renames or empties a database. It is idempotent: a second
   run skips what is marked, and finishes a customer whose run stopped between the copy
   and the mark. Exit 0 means every customer is moved or was already; 1 means at least
   one was refused (nothing refused was changed) or failed (a failure after the copy committed,
   while marking or updating the catalogue, leaves the copy in place and the next run finishes it); 2 is a usage error or an unreachable
   server.
5. Start the release that carries the new leaf. Its first request per customer binds the
   customer in the catalogue and opens `t_<hex32>__calendar`; the schema gate answers 503
   `schema_not_current` for a customer whose lifecycle database is not at this release's
   migrations (the module step of the release applies them, the leaf never does).

The retired `calendar_<slug>` databases and `calendar_control` stay on the server. The CD
leaf step's dump set still names them (it dumps every database of the server that is not a
lifecycle database), and `calendar-service --migrate-only` migrates nothing any more; drop
the retired databases by hand after the retention you want, not before. Rolling back to the
earlier leaf image works while they exist, in one direction only: it reads `calendar_<slug>`
again, without what the new leaf wrote since, and from then on it writes into
`calendar_<slug>` (the retired database, kept as it was). Rolling forward again does NOT carry
those writes over: the script sees the retired mark (or a catalogue that already names the
lifecycle database) and skips the customer, and it does not compare the retired database with
the mark. So a rollback after the move is a decision about data: either accept that what was
written while the earlier leaf ran is not in `t_<hex32>__calendar`, or, before rolling
forward, take those rows out of `calendar_<slug>` by hand (`pg_dump` of the tables) and enter
them again through the running release. Do not run the script again to repair this; it will
not.

## Named residuals

- **Audit entries of the leaves.** Calendar, content and newsletter deliver their outbox rows to
  the app of their own colour over HTTP, not over NATS (`POST
  /api/internal/leaf-audit/<service>`, the service's own internal secret and the customer's id).
  About every 30 s (each wait is drawn between 25 and 35 s, so that the three leaves do not keep in
  step) a leaf sends each customer's waiting rows, oldest first, one call per row and at most
  50 in a pass; rows written before the first release with this relay are delivered the same way.
  No row is given up. A row that is not taken shows as an `[audit-relay]` line in the leaf's log.
  A delivered row is removed 7 days after the change. Until then it holds the id of the person
  the change was made for, and an erasure report names it.
- **Leaf databases.** The calendar leaf now uses the lifecycle database (see
  "Calendar: move to the lifecycle database" above); an install that ran an earlier
  release moves its customers once with the operator script. The content and
  publishing leaves, and the finance leaf, still create their own
  `<module>_<slug>` database while the module enable gate creates a different, empty
  `t_<hex>__<module>` one: they have the same pattern calendar had, and the same
  fix is owed. Do not disable content or publishing until the two are reconciled.
  Content and publishing are not council-switchable at all. The panel refuses
  `disable_module` for these (`DISABLE_LOCKED`); only the host break-glass request is
  not refused by code, so that stays an operator rule. The council switch-off guard for a
  leaf-backed calendar (`calendarLeafSwitchOffGuard`, the reason it states is now out of
  date) and the panel's `DISABLE_LOCKED` for calendar stay in force on purpose: lift them
  only after the check owed below (a switch-off exports the moved rows and the next request
  answers 404) has been seen on the running install.
- **Calendar catalogue login.** `calendar-service` still holds the module server's admin login
  next to the app-role URL, for the catalogue database `calendar_control` only (the id-to-slug
  binding and the tenant list). A customer's calendar is opened with the app-role URL alone, and
  the tests pin that. A catalogue-only role (owner of `calendar_control`, no CONNECT on any
  `t_*__calendar`) would let the service drop the admin login altogether; it needs that role
  created at bootstrap and is a follow-up.
- **Calendar move.** The calendar leaf stays in the CD leaf step's fixed list with a
  `--migrate-only` entry that answers zero counts and opens no database, so the
  retired `calendar_<slug>` databases and `calendar_control` stay in the dump set until
  dropped by hand; removing calendar from the list is a follow-up that touches
  `infra/host/lib/cd/leaves.sh` and its bats. The move itself is owed on the running
  install (the script, then the check under "Owed after deploy").
- **Isolation evidence.** The case table behind the enable gate covers the
  backends this install runs, at the app layer: votes, files and messaging
  against recording fakes of a shared Nextcloud and Synapse, board through the
  router and the board service. For two customers on one install the app-layer
  cases are not enough: `gremion-isolation-live` probes the running stack, and one
  host run of it, kept with the install's records, is owed (nothing in this
  repository records one). See "Evidence for two customers" and
  [Isolation evidence](https://github.com/Hello-N00del/gremion/wiki/Isolation-evidence).
- **Office router.** The `.office` router is emitted for every routed host
  whether or not Collabora runs; on a host without it traefik lists that router
  as not enabled, and `gremion-verify` reports it as not live. Making it
  conditional on the collabora profile is one follow-up (the router input),
  owed with the post-deploy verification.
- **Mail login proof.** Step 6c reads its writes back (row, config file, the
  password file inside the container) but sends no message: whether the relay
  accepts the login is proven by one real mail from the running app (owed after
  deploy, below). A reset removes the copied password file and the control
  database, so `wire` is part of every install that follows one.
- **Install checklist for the mail login.** The control panel's install steps
  do not yet list step 6c, and no verify yet fails when the tenant row has no
  `smtp` entry or the tenant's `config.json` is not `smtp.configured`. Both live
  outside this repository's host tooling and are a named follow-up.
- **Two customers on one install.** The shared TURN relay name, the shared
  Synapse and Nextcloud databases and backups (no per-customer restore), the
  missing unpin verb, the device continuity lost under app-minted Matrix logins,
  the held `MESSAGES_BACKEND=service`, and the open Nextcloud account addressing
  are named under "Operating limits of two customers on one install"; the
  control panel's note on "Neuer Mandant" names the modules the install opts in
  because the app compose passes `SECONDARY_TENANT_MODULES` on.
- **Platform pins.** Only the apex host pin is declared on the `traefik`
  service; the `www`, `control` and `sales` pins belong to the static routers
  that are not part of this install.

## Owed after deploy

After the calendar move: on a customer with data, the events listed by the running app
are those of the old `calendar_<slug>` (counts compared by the script), a switch-off of
the calendar module exports `t_<hex32>__calendar` with them and the next calendar request
answers 404 `tenant_not_provisioned`, and a switch-on within the 30 days brings them back.

`docker compose ps` shows each pilot service healthy; `gremion-verify`; the JWT
login flow listed and `/livekit-sfu` through the edge; one file opened in
Collabora and one poll created from the running app in a browser; one calendar
event, one content post and one newsletter draft saved and read back through
the leaves, and that event listed in the customer's CalDAV collection of
Nextcloud (the collection step of `wire` reads `occ dav:list-calendars`, whose
table layout is not yet seen against a running Nextcloud); a video call between two accounts, with the TCP fallback checked
from a network that blocks UDP. With the relay transport: after `wire`, one
invitation or newsletter test mail sent from the running app arrives (the relay
accepts the login and signs the From domain), and the Settings page's mail step
shows the relay as configured without a hand edit. On an install with a second
customer: the items under "Evidence for two customers", and, after a chat
switch-over, the login flows read back from the running `matrix`.

After the deploy that first carries the namespace: the dry run of `gremion-files-namespace` read on the
running install, then its `--apply`, and `/files` opened as a member of each customer (plain unit names, a
document opened); and, for a unit whose folder failed more than 24 hours before the deploy, the fresh start
of its ledger row described in the section on moving the folders. The group folders and OCS calls it makes (the `mountpoint` route, removing a group from a
folder) are proven only against a stand-in until that run.
