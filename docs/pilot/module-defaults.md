**English** | [Deutsch](./module-defaults.de.md)

# Pilot module defaults: what the repo states, what is measured, what is handed over

> **Status: product documentation for the pilot (TASK-058, part A).** It states the
> module set a pilot customer is created with and which parts of that statement are
> checked in the repository. It does **not** state what a running system serves: that is
> measured by part B, which needs the level 1 wiring on a running stack (section 3).

## 1. The intended pilot set

A pilot customer is created with **votes, calendar, content, publishing, files,
messaging and board**. The create request names every module explicitly; naming no module enables
none (`packages/provisioning/test/code-default-off.test.ts`).

| Module | Pilot create request | Why |
|---|---|---|
| votes | enabled | The two open-poll forms of the pilot ([poll-usage](https://github.com/Hello-N00del/gremion/wiki/Open-polls)) |
| calendar | enabled | Council calendar |
| content | enabled | News and content authoring; in the default build since 2026-11-09 (`modules/disabled.json` lists finance and vault only) |
| publishing | enabled | Newsletter |
| files | enabled | Documents over Nextcloud, editing in Collabora |
| messaging | enabled | Chat and video |
| board | enabled | Task board per organisational unit; a customer created with board ticked has the board's own module database and the `board` compose profile; one created without it is served in-process from the kernel tables of its own database. It is chosen at creation through the same isolation gate as the other modules (the board isolation case, `scripts/verify/suites/isolation-tenant.mjs`) |
| elections | not named | Optional, no statutory election ([elections-scope](../compliance/elections-scope.md)); starts off and is held off in the app config (`defaultEnabled: false` on its manifest and a pin on read and write of `config.modules`), so the rail and `/votes` carry no election wording; a permanent notice is mounted on every `/elections` page |
| finance, vault | not named | Excluded from the default build (`modules/disabled.json`) |
| handover | not named (opt-in) | Deployed on the install (its compose profile is rendered like every pilot module's and its own database server is part of it), but a customer starts without it: it is not in the create request, the create form never preselects it and cannot tick it (no isolation evidence at creation), and a council cannot switch it (neither a settings write nor the reset to defaults changes it, in either direction). It is not available to a customer on a secondary host: that list of core-only modules keeps it pinned off and the enable is refused there. On the primary host the operator enables it for a customer afterwards, through the same enable request as any module, once that customer has the isolation evidence; the module switch then sets `config.modules.handover` within about a minute |

Handover is the one module that is deployed but not part of the pilot set: see the row above. All seven pilot modules are deselectable; they are chosen per customer at creation, and a
module that is off must leave the kernel working with no dangling link to it (the rail
entries of calendar, files, messaging and content carry their module id and drop out).

## 2. What the repository checks (part A)

`node scripts/check-pilot-module-defaults.mjs`, with its tests in
`scripts/check-pilot-module-defaults.test.mjs`:

- (a) `test/host/fixtures/module-defaults/pilot-request.json` enables votes, calendar,
  content, publishing, files, messaging and board and none of elections, finance, vault
  (forbidden) or handover (opt-in); every named id has a `module.json`.
- (b) no `COMPOSE_PROFILES` line in `infra/host/templates/env/*.env.tmpl` names finance,
  board, vault, vaultwarden or handover. The profiles of the pilot modules, the profile `board` among them
  (`board-postgres` and `board-service`), are rendered from `infra/host/module-profiles.json`, not
  written into a template.
- (c) no `modules/*/module.json` carries a default-enable declaration.
- (d) the panel create form preselects no module checkbox.
- (e) every opt-in module is deployed: `infra/host/module-profiles.json` lists handover as a pilot
  module with a profile, so the statement "deployed, but switched on per customer" stays true.

Also in place: the elections notice (`ElectionsNotice.svelte`, mounted by
`modules/elections/app/routes/elections/+layout.svelte`, text pinned to
`modules/elections/src/notice/notice.ts`) and the usage-record schema
(`poll-usage/record.schema.json`, linted against DB-MSG-POLL-USAGE).

These are repository checks. They show what is declared, not what a customer's running
stack serves.

## 3. What is not claimed

**Elections are held off in the app config, not shown to be off on the running system.**
The module gate (`gremion-ui/src/lib/server/module-gate.ts`) combines two levels: the
customer's own switch (`config.modules`, level 2) and the per-customer enablement record
(`plt.module_enablement`, level 1). Level 1 is read once per request, fails closed when it
cannot be read, and level 2 never widens it; it is enforced on an install where
`PLATFORM_ENABLEMENT_DATABASE_URL` is set, and the gate reads the per-instance setting only
where it is not. What the repository does state: a fresh tenant's `config.modules` reads `elections: false` (the
manifest default plus a pin that no stored value and no settings write can widen), and
`/elections`, `/api/elections`, the rail and the `/votes` page head follow it. Until the
named end-to-end proof (part B, TASK-058-B) passes on a running stack, no document, offer
or demo may say that the running system serves no election page. The other modules of the
pilot set, calendar, content, publishing, files and messaging, are on at creation and
gated per request by both levels where level 1 is enforced, and by the same config only
elsewhere.

**Board is selectable at creation.** The enable gate no longer refuses it by name (only vault
stays refused); it passes the gate like every other module, on a passed cross-customer
isolation result for the release in use. A customer created with board ticked has the
board's own module database from the start; a customer created without it keeps the board on the
kernel tables of its own database. A council still cannot
switch board in its own settings: it stays held back there. The isolation evidence for board
on a running host is recorded after deployment; until a host has recorded it for the release in
use, the gate refuses board like any module without evidence.

A customer created with board left unticked has no platform row for it. On a host that enforces the
platform's module list, as every newly installed host does (`UI_ENABLEMENT_DB_USER` is set), that
customer has no board. On an older host that does not enforce it, the board is still on for that
customer, served from the kernel tables. Switching board on later for such an active
customer is refused (nothing is written), because the enable would create an empty board database
beside the kernel rows; the step that moves the board into its own database is not part of this
release. So "Modul aktivieren" is not a way to hide the board of such an older host either. To hide it, set
`config.modules.board` to false by hand (see the board README).

The runbook section "Board: where a customer's board lives"
([tenant-lifecycle](../runbooks/tenant-lifecycle.md)) has the read-only check that shows, per
customer, whether the board is in its own database or in the kernel tables, and the order for creating
the real customer: after the release is live, with board ticked, so that its board starts in its own
database.

## 4. Hand-offs

| To | What |
|---|---|
| TASK-043d (panel create form) | The form lists the toggleable `plt.module` rows (`apps/control-panel/src/lib/server/modules.ts`), so content and publishing appear with the catalogue; tick votes, calendar, content, publishing, files, messaging and board, each with a DPIA reference. 058 does not edit `apps/control-panel`. |
| TASK-044-b | Done in the app: level 1 is resolved once per request, fail closed, and PATCH to true without level 1 answers 409. The read-only role and its URL belong to the deploy wiring; before the URL is set on a running install, check that every module in use has an enabled platform row. Precondition for every "off" row of part B. |
| TASK-129 | An `ackNotice` field on the enable step, so the elections notice is acknowledged where the module is enabled; the in-app mount is already permanent. |
| TASK-038 (runbook) | One line: messaging plus the messaging compose profile for the chat poll (Matrix MSC3381). The poll is part of the messaging module and does not need votes. |
| New unit (vendor/automation switch) | Put any Nextcloud-polls-to-voting automation behind a files-on switch. Per the 2026-10-21 decision there is **no** Nextcloud-poll gate on protocol publishing; this switch concerns the votes poll only. Not built here. |
| Part B (TASK-058-B) | Module OFF matrix on a scratch stack once level 1 is wired on that stack; rows for finance and vault can be proven earlier (they are 404 already). |
