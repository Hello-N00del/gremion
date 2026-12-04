# Keycloak realm template

`realm-export.base.json` is the **per-tenant realm TEMPLATE**. It is a tracked,
hand-maintained file and the single copy in this repository (enforced by check
`e5` in `scripts/kernel-hygiene-check.mjs`).

## B-01: nothing imports a realm at boot

A Keycloak started by this kernel comes up with **`master` only**. There is no
`--import-realm` argument, no `/opt/keycloak/data/import` mount, no entrypoint
wrapper and no secret-substitution script — compose, the k8s base and the
`gremion-mail-bringup` probe all assume a realm-less Keycloak.

Every tenant realm is composed at **provisioning time** by `buildTenantRealmDoc`
(`gremion-ui/src/lib/server/tenant/provisioner/realm-doc.ts`) and created through
the master bootstrap admin. That function is the only consumer of
`realm-export.base.json` **on the deploy path** — the offline generator below
(`gen-realm-export.ts`) reads the same file, and so do its vitest suites, but
nothing reads it at boot or at run time. It:

- overwrites the `"realm": "__REALM_NAME__"` sentinel with the tenant's realm
  name (which defaults to the tenant slug);
- stamps `sslRequired: "all"`;
- swaps the `__APEX_DOMAIN__` authority for the tenant host across redirect URIs,
  web origins and post-logout attributes;
- substitutes the `__GREMION_UI_OIDC_CLIENT_SECRET__`,
  `__GREMION_ADMIN_OIDC_CLIENT_SECRET__`, `__SYNAPSE_OIDC_CLIENT_SECRET__` and
  `__NEXTCLOUD_OIDC_CLIENT_SECRET__` placeholders with per-tenant generated
  secrets (`gremion-mobile` is a public PKCE client and has none);
- fills the `__SMTP_*__` sentinels from the customer's mail sender, or drops
  `smtpServer` when there is none.

To change which realm objects a module owns, edit that module's manifest fragment
(`modules/<id>/app/lib/modules/manifests/*.ts`, which
`gremion-ui/scripts/interim-module-overlay.mjs` copies into
`gremion-ui/src/lib/modules/manifests/`), not the JSON.

## `realm-export.ops.json` is the operator realm

`realm-export.ops.json` is the realm `platform`, the operator realm of the
control panel, not a tenant template. It holds the `control-panel` and
`grafana` clients and no users; the host verb `gremion-tenant init` creates it
(see `apps/control-panel/README.md`). `buildTenantRealmDoc` does not read it.

## `realm-export.json` is a generator OUTPUT

`gremion-ui/scripts/gen-realm-export.ts` writes the module-composed realm to
`docker/keycloak/realm-export.json` — the **same, unchanged path**, now
`.gitignore`d. It is never committed and never imported. It is composed from:

- `realm-export.base.json` — the module-neutral base realm (platform
  groups/roles, clients, flows, placeholders), and
- each **enabled** module's realm fragment (groups + realm-roles) declared in its
  manifest.

A module that is disabled in the target vertical's `config.json`
(`modules.<id> = false`) contributes no groups/roles. A module fragment adds
groups and realm roles only; the clients (`gremion-ui`, `gremion-admin`,
`synapse`, `nextcloud`, `gremion-mobile`) all come from the base realm.

### Regenerate

`make gen-realm` **requires** a config: it reads `CONFIG_PATH` if set, else
`./config/config.json`. With neither present it errors out (it does **not** no-op).

```sh
# Target a specific vertical by pointing CONFIG_PATH at its config.json:
CONFIG_PATH=/path/to/config.json make gen-realm

# Or place the config at ./config/config.json, then:
make gen-realm
```

There is no need to run it before `docker compose up` any more — nothing reads
the output at container start. The assembler invokes the generator explicitly
inside an assembled tree.

## German address: du in the login pages and in the e-mails

The interface addresses people with "du". Keycloak's own parent themes
(keycloak.v2, keycloak, base) ship a German bundle with "Sie", and every page or
e-mail the gremion theme does not override falls back to it. The theme therefore
overrides every formal parent key, in the German bundles only:
`themes/gremion/login/messages/messages_de.properties` and
`themes/gremion/email/messages/messages_de.properties`. The default and the
English login bundles must not carry those keys: a theme's default or `_en`
file wins over the parent's English copy, so an English-locale page would show
German text amid English labels (logout page on Keycloak 26.6.1). `t3c` and the
`german-address` test enforce it.

- `parent-formal-keys.json` lists those parent keys for the pinned Keycloak
  version. `node scripts/check-parent-formal-keys.mjs` compares it with the
  parent `messages_de.properties` bundles inside the pinned image's themes jar
  (keys whose value contains Sie/Ihr/Ihnen, in any case) and fails on a formal key
  the list lacks and on a listed key that is not formal any more. It needs docker
  and the image from `docker-compose.yml`; without them it prints one `SKIP` line
  and exits 0, and with `--require` (the CI step) the same absence fails.

  **Keycloak bump checklist** (in this order):
  1. Change the image tag and digest in `docker-compose.yml` (and `k8s/base`).
  2. Run `node scripts/check-parent-formal-keys.mjs`. It fails at once while
     `parent-formal-keys.json` still names the old Keycloak version (that is the
     expected red here; it also pulls the new image if it is not local).
  3. Regenerate the lists: `node scripts/check-parent-formal-keys.mjs --print`
     prints `keycloak`, `login` and `email` for the image `docker-compose.yml`
     pins now. `--print` does not compare the old file, so it runs at this point;
     without docker or the image it fails instead of skipping. Put its `keycloak`,
     `login` and `email` values into `parent-formal-keys.json` (keep the `note`).
  4. Override every new key with du wording in the German bundles of the login
     and e-mail theme (see above), drop the overrides of keys that left the list.
  5. Run the script again (it must print `OK`), `node scripts/kernel-hygiene-check.mjs`
     (`t3c`) and the `german-address` test in `gremion-ui`.
- The e-mail theme has no default and no English file on purpose: either wins
  over the parent's English copy and gave an English-locale e-mail an English
  subject over a German body. An English-locale e-mail uses the parent's English
  copy complete.
- `realm-export.base.json` selects the theme with `emailTheme`. A realm created
  before that was added would keep the stock formal e-mail theme: the tenant
  reconcile (`email-theme` check, run with `--apply` for every customer on an
  upgrade, see `docs/runbooks/tenant-lifecycle.md`) sets `emailTheme=gremion` on
  it, one partial realm update, idempotent. By hand it is
  `kcadm.sh update realms/<realm> -s emailTheme=gremion`.

## Login-theme realm attributes (opt-in, v12 apex topology)

The login theme reads **realm attributes**. Every one is optional and strictly
validated; a realm that does not set an attribute renders byte-identically to a
realm from before the feature existed. The attributes are set on the realm (Realm
settings → Attributes, or the tenant provisioner's realm doc), not on a client.

| Attribute | Read by | Effect when set | Effect when absent/invalid |
| --- | --- | --- | --- |
| `gremion.portal-url` | `login/portal-back.ftl` (all four auth states) | "← Zurück zum öffentlichen Portal" link | no link rendered |

`gremion.portal-url` is validated by `login/url-guard.ftl`: the value must be
**either** a same-origin absolute path (a single leading `/`, never `//`) **or** a
lowercase `https://` absolute URL, ≤200 chars, drawn from a URL-safe character
allow-list. Anything else — other schemes, protocol-relative `//host`, `@` in the
authority, whitespace, quotes, angle brackets, control characters — is rejected
and **nothing at all is emitted**. See the comment block at the top of
`url-guard.ftl` for the full rule.

There is no default that turns the link on: a kernel deployment that runs no
public portal simply leaves the attribute unset.

### Not carried in the kernel

Two neighbours of this mechanism live in the product vertical only:

- `instance-accent.ftl` (`gremion.i-h` / `gremion.i-c`, per-realm OKLCH accent) —
  part of the deferred instance-engine parity gap, see `KNOWN_ISSUES.md`.
- `demo-hint.ftl` (`gremion.demo-url`) — a demo affordance is an instance
  decision, not kernel behaviour.

An RP-initiated logout that wants to land on a portal mounted under a path also
needs that exact path in the client's `post.logout.redirect.uris` — Keycloak
matches those entries **exactly**, so a bare-origin entry does not cover
`<origin>/portal`. The kernel's default topology serves the portal on its own
host, so no such entry is committed here.
