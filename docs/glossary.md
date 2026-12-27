# Glossary

The domain terms of Gremion, each with the table or contract file that holds it. Where the
prose elsewhere and the code differ, this page describes the code. The overview of how the
entities relate is [at the end](#how-the-entities-relate).

## Where the data is modelled

The tree holds two models of people and bodies. Many terms below exist in both, so each entry
names which one it means.

| Name used below | What it is | Defined in |
|---|---|---|
| web app tables | The governance tables the web app `gremion-ui` reads and writes, in one kernel database per customer | [`gremion-ui/migrations/`](../gremion-ui/migrations/README.md) |
| `idt` schema | The identity model of the kernel API, in the same kernel database | [`services/kernel-api/migrations/`](../services/kernel-api/migrations) |
| `gov` schema | The meeting and motion model of the governance service, in a database of its own per customer. The tree holds its tables and contracts, not the service | [`services/governance/migrations/0001_gov_setup.sql`](../services/governance/migrations/0001_gov_setup.sql) |
| control registry | The list of tenants and their host names, in the control database | [`gremion-ui/migrations-control/`](../gremion-ui/migrations-control/001_tenant_registry.sql) |
| `plt` and `ops` schemas | What the platform records about modules, provisioning and operations across customers, in the platform database | [`platform-migrations/`](../packages/tenant-store/src/lifecycle/platform-migrations) |

In the web app tables a person is identified by their Keycloak user id; there is no users table
there.

Comments and tests also cite documents that are not in this repository, by short marks. See
[marks in comments and tests](#marks-in-comments-and-tests) and, for the cited schema document,
[what the SCHEMA citations mean](./schema-citations.md).

## Platform and product

### Kernel

The part every installation has: identity, multi-tenancy, the governance tables, the audit
log and the module SDK. The rule that separates it from modules is the direction of imports:
the kernel does not import a module. A test with a documented allow list checks this:
[`kernel-clean.test.ts`](../gremion-ui/src/lib/server/boundary/kernel-clean.test.ts). Two
manifests cannot be switched off: [`core`](../gremion-ui/src/lib/modules/manifests/core.ts) and
[`governance`](../gremion-ui/src/lib/modules/manifests/governance.ts).

### Tenant

One organisation served by an installation: a row of the table `tenant` with a slug, a status
(`provisioning`, `active`, `suspended`, `deleting`, `deleted`) and its own Keycloak realm. Its
data lives in databases of its own. Table:
[`001_tenant_registry.sql`](../gremion-ui/migrations-control/001_tenant_registry.sql); its host
names are in [`tenant_domain`](../gremion-ui/migrations-control/004_tenant_domain.sql).

### Customer

Another word for a tenant, used by the control panel, the provisioning library and the `plt`,
`idt` and `gov` schemas. There is no separate customer table: a `customer_id` is the `id` of the
tenant row, as [`registry.ts`](../packages/service-auth/src/registry.ts) shows.

### Realm

The Keycloak realm of one tenant, holding its user accounts and realm roles. The tenant row
names it (`realm_name`, unique):
[`003_tenant_uniques.sql`](../gremion-ui/migrations-control/003_tenant_uniques.sql).

### User name

The Keycloak `username` of an account. The app and the provisioner give a new account a random
one, such as `k7md-x3qp`
([`neutral-username.ts`](../gremion-ui/src/lib/server/tenant/provisioner/neutral-username.ts)):
it says nothing about the person or their address. People sign in with their address. The chat
account and the member's page address carry the user name, so it is not changed afterwards
(`editUsernameAllowed` is off). Accounts made earlier keep the name they have, and an operator
added with `gremion-tenant operator add --keycloak-container` has their address as the name. To
find a person's account, search by the address or the Keycloak id. The member page address, the
sender names in the chat and the two probes look an account up by the user name.

### Control panel

The operator's application for requests such as creating a customer:
[`apps/control-panel`](../apps/control-panel). Its requests are rows of
[`plt.provisioning_request`](../packages/tenant-store/src/lifecycle/platform-migrations/0009_plt_provisioning_request.sql).

### Provisioning

Creating what something needs outside its own row. For a customer the steps are recorded in
[`plt.provisioning_step`](../packages/tenant-store/src/lifecycle/platform-migrations/0004_plt_provisioning_step.sql).
The control registry also tracks each tenant's database, realm, file store and chat space
([`tenant_provisioning_resource`](../gremion-ui/migrations-control/001_tenant_registry.sql)).
For an org unit (its Keycloak group, chat room and folder) the state is recorded in
[`provisioning_resources`](../gremion-ui/migrations/0010_org_units.sql), and member removals in
[`provisioning_member_ops`](../gremion-ui/migrations/0037_provisioning_member_ops.sql).

### Public portal

The anonymous, read-only website [`gremion-public`](../gremion-public). Of the governance
tables it reads published protocols and org units, in both cases only where the unit's
visibility is `all_members`: [`public-db.ts`](../gremion-public/src/lib/server/public-db.ts).

## Modules and verticals

### Module

An optional feature attached to the kernel: a manifest (pages, routes, capabilities, nav) and,
for some, a leaf service. The modules are the directories under [`modules/`](../modules), each
with a `module.json`; [modules.md](./modules.md) lists them.
[`disabled.json`](../modules/disabled.json) keeps a module out of the default build. Per
customer, `config.modules` in the customer's `config.json` switches it
([`config.ts`](../gremion-ui/src/lib/server/config.ts)), and the platform records it in
[`plt.module`, `plt.module_version` and `plt.module_enablement`](../packages/tenant-store/src/lifecycle/platform-migrations/0002_plt_module.sql).
The kernel's own `core` and `governance` are manifests too, but have no directory there.

### Manifest

The declaration of one module inside the web app: its id, pages with their minimum role,
route prefixes, capabilities and what data it processes. Type:
[`types.ts`](../gremion-ui/src/lib/modules/types.ts). The manifest id is the key in
`config.modules` and can differ from the directory name; the two are mapped in
[`catalogue-map.ts`](../gremion-ui/src/lib/modules/catalogue-map.ts).

### Module SDK

Manifests plus runtime registries, through which a module plugs in without the kernel naming
it: [`runtime-registry.ts`](../gremion-ui/src/lib/server/modules/runtime-registry.ts).

### Leaf service

A module's own container with its own API, and for some modules its own database. It is built
from the `Dockerfile` in the module's directory; see [modules.md](./modules.md).

### Vertical

A directory of data that adapts the kernel to one kind of organisation:
[`verticals/`](../verticals/README.md) holds `stura`, `municipal` and `university`. It carries org unit kinds
and units, seats, wording and the roles a member list may name. The `seed-vertical` step writes
units, kinds and seats (as committee roles) into a customer's tables and merges the wording
into its `config.json`
([`member-import-adapters.ts`](../gremion-ui/src/lib/server/tenant/provisioner/member-import-adapters.ts)).
That step does not change the tenant row's blueprint reference (next entry).

### Blueprint

The starting tree of a customer: org units, offices and optional kinds. The tenant row names one
in `blueprint_ref`. A new customer's row names `KERNEL_BLUEPRINT@1`, one empty council; a
reference of the form `<ID>_BLUEPRINT@1` resolves to a vertical's `blueprint.json`
([`blueprint-registry.ts`](../gremion-ui/src/lib/server/seed/blueprint-registry.ts)).
Provisioning does not seed a new customer from the blueprint: its step `first_body_created`
creates the one top-level council itself
([`customer-adapters.ts`](../gremion-ui/src/lib/server/tenant/provisioner/customer-adapters.ts)).

### Operator

Whoever runs the installation and acts on customers from outside them. The platform and `idt`
tables record who changed a row as `person`, `operator` or `system`, for example
[`plt.module`](../packages/tenant-store/src/lifecycle/platform-migrations/0002_plt_module.sql).

### Module switch-off period (Karenz)

The 30 days after a module is switched off for a customer, during which it can be restored.
Platform record:
[`plt.module_karenz`](../packages/tenant-store/src/lifecycle/platform-migrations/0016_plt_module_karenz.sql);
steps, notices and retained copies in the customer's database:
[`0064_module_karenz.sql`](../gremion-ui/migrations/0064_module_karenz.sql).

## Bodies and people

### Org unit

A node of an organisation's tree. In the web app tables it is a row of `org_units` with a
parent, a kind, a visibility (`all_members` or `committee_only`) and an authority (`advisory`
or `deciding`). The table was called `committees` until
[`0010_org_units.sql`](../gremion-ui/migrations/0010_org_units.sql) renamed it, which is why
some routes and columns still say committee. In the `idt` schema,
[`idt.org_unit`](../services/kernel-api/migrations/bodies/0002_idt_plumbing_structure.sql) is a
unit inside a body.

The web app offers the visibility where a committee is made, starting at "not public"
(`committee_only`), and in the dialog that edits it. A change there is recorded in the audit log
with the old and the new value. `POST /api/governance/committees` keeps `all_members` for a request
that names none.

The calendar dates of a `committee_only` unit are seen by its roster and the council and IT
administrators, those of an `all_members` unit by everybody signed in. A date marked public, a date an
election entered, and one the person made, is seen whatever the unit:
[who sees a date](../modules/calendar/README.md#who-sees-a-date).

### Org unit kind

What sort of node an org unit is, and where it may sit. It is data, not a fixed list. Web app:
the table `org_unit_kind`
([`0038_org_unit_kind_catalog.sql`](../gremion-ui/migrations/0038_org_unit_kind_catalog.sql))
starts with `council`, `committee` and `group`, and a vertical may add or relabel kinds.
`idt` schema: `idt.org_unit_kind` marks each kind as a body kind or a unit kind; the vendor
defaults are in [`kinds.ts`](../services/kernel-api/src/bodies/kinds.ts).

### Body

The organisation or organ that acts and decides. In the web app tables there is no body table:
a top-level org unit (no parent) stands for it, and the quorum code calls the org unit a
protocol belongs to its body. In the `idt` schema it is a table of its own,
[`idt.body`](../services/kernel-api/migrations/bodies/0002_idt_plumbing_structure.sql), and
bodies can have parent bodies.

### Council

The org unit kind `council`: the main deciding assembly. A new customer gets one top-level org
unit of this kind. The default catalogue allows exactly one council at the root, under the
label "Gremium"; a vertical can rename it (the municipal one calls it "Gemeinderat"). In other
documents "the council" often stands for the whole customer, as in "the council's admin". The
realm role `council-admin` (see Role) administers a customer and is not a council membership. Table:
[`org_units`](../gremion-ui/migrations/0010_org_units.sql).

### Committee

The org unit kind `committee`: in the default catalogue a unit below a council or another
committee, labelled "Referat"
([`org_unit_kind`](../gremion-ui/migrations/0038_org_unit_kind_catalog.sql)). The
[kernel governance contract](../contracts/kernel/openapi.governance.json) also uses
"committees" in paths that list and edit org units of any kind.

### Group

The org unit kind `group`: in the default catalogue a unit that may sit under a council, a
committee or another group, or stand at the root. In the
[contract](../contracts/kernel/openapi.governance.json), `POST /api/groups` creates a root
group, and `GET` on the same path lists org units of every kind
([route](../gremion-ui/src/routes/api/groups/+server.ts)). A Keycloak group is something else:
the account group an org unit is provisioned into, and what `/api/groups/{id}` works on.

### Caucus

A faction (German *Fraktion*) within a council, independent of the org unit tree. A person can
be in at most one per council. Tables `caucus` and `caucus_membership`:
[`0039_caucus.sql`](../gremion-ui/migrations/0039_caucus.sql).

### Person

A human known to a customer. In the `idt` schema a row of
[`idt.person`](../services/kernel-api/migrations/bodies/0003_idt_person_membership_tenure.sql)
with an account state (`invited`, `active`, `disabled`, `erased`). The web app tables refer to a
person by the Keycloak user id.

### Member

A person who belongs to an org unit or body. Web app: a row of `org_unit_members` with a
membership type (`elected`, `unelected`, `employee`), a voting flag and optional term dates
([`0010_org_units.sql`](../gremion-ui/migrations/0010_org_units.sql); the voting flag:
[`0038`](../gremion-ui/migrations/0038_org_unit_kind_catalog.sql)). `idt` schema: a
*membership* (next entry). `member` is also a realm role (see Role) and a role key in a
vertical's [`roles.json`](../verticals/stura/roles.json).

### Membership

The dated tie of one person to a body, optionally to a unit in it, with a participation kind
such as `elected_member` or `non_voting_helper` and a voting flag. Table:
[`idt.membership`](../services/kernel-api/migrations/bodies/0003_idt_person_membership_tenure.sql).

### Seat

A position that exists whether or not someone holds it: a voting member, an office or an
advisory place, filled by direct election, delegation or appointment. Table:
[`idt.seat`](../services/kernel-api/migrations/bodies/0002_idt_plumbing_structure.sql). The web
app tables have committee roles instead (see Role).

### Tenure

One person holding one seat for a period. Table:
[`idt.tenure`](../services/kernel-api/migrations/bodies/0003_idt_person_membership_tenure.sql).

### Wahlperiode

The electoral term of a body or a unit, `planned`, `current` or `closed`. Table:
[`idt.wahlperiode`](../services/kernel-api/migrations/bodies/0003_idt_person_membership_tenure.sql).

### Mandate

The terminable entitlement to hold a role or seat. There is no table of that name: in the web
app it is a row of `role_assignments` (status `active`, `grace`, `expired` or `vacated`), with
ended ones in `role_assignment_history`
([`0001_governance_schema.sql`](../gremion-ui/migrations/0001_governance_schema.sql)); ending
one early by recall is recorded as `recalled`
([`0056`](../gremion-ui/migrations/0056_role_assignment_history_recalled.sql)). In the `idt`
schema there is no mandate table either; [`idt.tenure`](../services/kernel-api/migrations/bodies/0003_idt_person_membership_tenure.sql)
and [`idt.authz_grant`](../services/kernel-api/migrations/authz/0005_idt_authz_grant.sql) have a
`mandate_beschluss_ref` column that points to the resolution behind them.

## Rights

### Role

The word is used for several things. The four main ones:

- A **committee role** is an office of an org unit, with an election method (`helios`, `poll`,
  `manual`); a role assignment gives it to a person. Tables `committee_roles` and
  `role_assignments`: [`0001_governance_schema.sql`](../gremion-ui/migrations/0001_governance_schema.sql).
- A **realm role** is a sign-in role: `guest`, `member`, `finance`, `council-admin`,
  `vorstand`, `it-admin`, `auditor`. Defined in [`types.ts`](../gremion-ui/src/lib/auth/types.ts),
  with the ranking in [`index.ts`](../gremion-ui/src/lib/auth/index.ts).
- A **member list role** is the role column of an imported list; a vertical's `roles.json` turns
  it into a membership type, a voting flag and capability ids
  ([example](../verticals/stura/roles.json)).
- An **`idt` role** is a named set of capabilities:
  [`idt.role`](../services/kernel-api/migrations/authz/0004_idt_role_capability.sql).

### Capability

A named permission for one action, such as `gov.vote.cast`. Manifests map capability ids to the
groups that grant them ([`types.ts`](../gremion-ui/src/lib/modules/types.ts)); the `idt` schema
lists them in [`idt.capability`](../services/kernel-api/migrations/authz/0004_idt_role_capability.sql).

### Grant

A role or a capability given to a person in a body, with a validity period and a state
(`scheduled`, `active`, `expired`, `revoked`). Table:
[`idt.authz_grant`](../services/kernel-api/migrations/authz/0005_idt_authz_grant.sql). The
kernel API answers "may this person do this in this body" at `/api/v1/authz/decisions`
([contract](../services/kernel-api/openapi/kernel-core.json)).

### Step-up

A fresh, stronger sign-in demanded before a sensitive action. The session carries a level of
assurance and the time of authentication; the check is in
[`step-up.ts`](../gremion-ui/src/lib/auth/step-up.ts).

## Meetings and decisions in the web app

### Protocol

The minutes of one meeting of an org unit: status `draft`, `submitted` or `published`, with
attendance (`present`, `absent`, `excused`) and action items. Tables `protocols`,
`protocol_attendance` and `protocol_action_items`:
[`0007_protocols.sql`](../gremion-ui/migrations/0007_protocols.sql).

Who reads it in the web app: minutes that are not published (`draft`, `submitted`) are internal.
Only the persons on the unit's roster and the council and IT administrators read them, in a unit
open to all members too. Published minutes of an `all_members` unit are read by everybody signed
in; those of a `committee_only` unit by its roster and those administrators. The rule is
[`visibility.ts`](../gremion-ui/src/lib/server/governance/visibility.ts).

A set of minutes can also hold an internal part: plain text beside the minutes text (table
`protocol_internal`,
[`0075_portal_resolutions_and_internal_minutes.sql`](../gremion-ui/migrations/0075_portal_resolutions_and_internal_minutes.sql)),
written by a council or IT administrator while the minutes are a draft. It is read only by the
persons on the unit's roster and those administrators, after publishing too, and it is not part of
the published text or the PDF. The customer's full data export holds it.

### Resolution

A decision (German *Beschluss*) recorded in a protocol: its text, vote counts, the rule that
applies, and a result of `passed`, `rejected` or `withdrawn`. It gets its register number when
the protocol is published. Table `protocol_resolutions`:
[`0007_protocols.sql`](../gremion-ui/migrations/0007_protocols.sql), extended by
[`0054`](../gremion-ui/migrations/0054_resolution_adoption_mode.sql).

### Quorum

Enough voting members present to decide: more than half of the voting members of the
protocol's org unit must be marked present. Code:
[`quorum.ts`](../gremion-ui/src/lib/server/governance/quorum.ts), applied to results by
[`resolution-decision.ts`](../gremion-ui/src/lib/server/governance/resolution-decision.ts).

### Decision rule

The majority a resolution needs: `simple`, `two_thirds`, `absolute`, `consent` or
`support_threshold`. These five are the kernel's rules and the values the resolution table
accepts; the rule registry also lets a module register more. An unknown rule is refused, not
replaced by a default:
[`decision-rule.ts`](../gremion-ui/src/lib/server/governance/decision-rule.ts).

### Franchise

How the voice of the voters is counted. No table has this name. The charter lists
equal-counted, acclamation, weighted and liquid forms; a resolution's adoption mode knows two,
`tally` (counted votes) and `acclamation` (a declared outcome, with or without counts)
([`0054`](../gremion-ui/migrations/0054_resolution_adoption_mode.sql)). Who may vote is a
different thing: the voting flag of a member.

### Resource-commitment guard

The rule that one actor cannot commit collective resources alone, for example by four-eyes
approval. The code calls it the *second locus*. The kernel has a seam in which modules register such strategies and ships none itself:
[`second-locus.ts`](../gremion-ui/src/lib/server/governance/second-locus.ts). The finance
module keeps its approvals in the table
[`finance.approval`](../modules/finance/migrations/001_finance_init.sql).

### Challenge

A formal objection to a resolution (`open`, `upheld`, `dismissed`, `withdrawn`). Table
[`resolution_challenges`](../gremion-ui/migrations/0055_resolution_challenges.sql). Challenges
and recall of a mandate are how the charter's *Accountability+Contestability* primitive (and its
*mandate accountability* slot) show up in the code.

### Audit log

A record of changes in which each row carries a hash over its content and the previous row's
hash. Table `audit_log`: [`0009`](../gremion-ui/migrations/0009_audit_log.sql) and
[`0043`](../gremion-ui/migrations/0043_audit_log_hash_chain.sql).

### Invariant

A governance rule that holds for every deployment. The *charter* in
[about-gremion.md](./about-gremion.md) names four fixed ones: INV-1, INV-2, INV-3 and INV-5
(there is no INV-4). Two of them are technical invariants the kernel enforces behind no module
switch: the audit log (INV-1) and the quorum and decision-rule engine (INV-5). The same
document calls the points that may differ between organisations *strategy slots*: franchise,
resource-commitment guard and mandate accountability.

## Meetings and motions in the governance model

These are the `gov` schema tables. Their HTTP surface is described in
[`openapi.gov.json`](../contracts/governance/openapi.gov.json) and their events in
[`asyncapi.gov.json`](../contracts/governance/asyncapi.gov.json). All are defined in
[`0001_gov_setup.sql`](../services/governance/migrations/0001_gov_setup.sql).

### Meeting

A scheduled session of a body (`gov.meeting`), optionally of one org unit, with a notice period,
an optional motion deadline and a state (`planned`, `invited`, `in_session`, `suspended`,
`closed`, `cancelled`).

### Agenda section

A block of a meeting's agenda (`gov.agenda_section`), marked `public` or `non_public` (the
*publication class*).

### Agenda item

One point of the agenda (`gov.agenda_item`), with a kind such as `report` or `motion`, a state
and, once dealt with, an outcome.

### Invitation

The notice sending a meeting's agenda to its recipients (`gov.invitation`), recording whether
the notice period was met. A snapshot of the agenda is kept in `gov.agenda_snapshot`.

### Invitation recipient

One addressee of an invitation and the delivery state (`gov.invitation_recipient`).

### Notice override

The recorded decision to send although the notice period was missed (`gov.notice_override`). It
keeps a copy of the *curing basis*, the rule text that permits it, and refers to the version in
`gov.curing_basis` where the body has one configured.

### Motion

A proposal to be decided (`gov.motion`), submitted by a member, a helper or the public. The
contact data of a public submitter is kept apart, in `gov.public_submitter`.

### Motion admission

The chair's decision to admit or defer a motion that missed its deadline
(`gov.motion_admission`).

### Body settings

Per-body rules (`gov.body_settings`): notice period, motion deadline, which kinds of poll are
enabled and a list of release roles (`chair`, `protocol_taker`).

### Attendance and quorum check

Who was at a meeting, as `voting_member`, `deputy`, `helper` or `guest` (`gov.attendance`), and
a recorded evaluation of whether enough voting members were present (`gov.quorum_check`).

### Body and member references

Local copies of identity data that the `gov` schema keeps for its own use: `gov.body_ref` and
`gov.member_ref`. The originals are in the `idt` schema.

## Events, contracts and records

### Contract

The specification of an HTTP or event interface (OpenAPI or AsyncAPI), registered in
[`registry.json`](../contracts/registry.json). What a module provides and requires of them has
its own [schema](../contracts/schema/module-contracts.schema.json), which also lists the
*context codes* (such as `gov`, `idt` or `cal`) that name the area a module belongs to.

### Event envelope

The wrapper of a published event: event id, event type, tenant id, time, correlation id and
payload. Interface: [`broker.ts`](../packages/ports/src/broker.ts), whose subjects start with
`gremion`. The kernel API and governance event types have the form
`de.gremion.<context>.<entity>.<verb>.v<N>` ([contract](../services/kernel-api/asyncapi/idt.json)).

### Outbox

A table an event is written to in the same transaction as the change, and relayed from
afterwards. The receiving side records events in an *inbox*; an event that cannot be delivered
ends as a *dead letter* ([runbook](./runbooks/dead-letter.md)). For example `idt.outbox` and
`idt.inbox` in
[`0002`](../services/kernel-api/migrations/bodies/0002_idt_plumbing_structure.sql).

### Preference and customer setting

A person's language and display choices (`idt.preference`) and the customer-wide defaults
(`idt.customer_setting`):
[`0003`](../services/kernel-api/migrations/bodies/0003_idt_person_membership_tenure.sql).

### Erasure and retention

Removing a person's data on request or after its period. Results of an erasure run are in
[`erasure_report`](../gremion-ui/migrations/0060_erasure_report.sql). The periods are named by
retention profiles, listed in the draft
[retention catalogue](./compliance/retention-catalogue.md).

### Module records

The main terms of the modules, with the file that defines their tables.

| Term | Meaning | Held in |
|---|---|---|
| Calendar event | A dated entry, possibly recurring, linked to committees | [calendar](../modules/calendar/migrations/001_init.sql) |
| Post and channel | A piece of content and a way it is published (e-mail, portal, Instagram) | [content](../modules/content/migrations/001_init.sql) |
| Newsletter and mailing list | A mail to a list of recipients | [publishing](../modules/publishing/migrations/001_init.sql) |
| Board, stack, card | A task board of an org unit, its columns and tasks | [web app](../gremion-ui/migrations/0034_deck_board.sql), [board leaf](../modules/board/migrations/001_init.sql) |
| Election | A Helios ballot linked to a committee | [`committee_elections`](../gremion-ui/migrations/0004_committee_elections.sql) |
| Poll | An open poll held in Nextcloud Polls, listed together with Helios ballots | no table of its own: [votes](../modules/votes/README.md) |
| Chat poll | An opinion poll in a chat room, not a resolution; its start, votes and end are events of the room | no table of its own: [messaging](../modules/messaging/README.md) |
| File | A document in Nextcloud, browsed and edited through the module | no table of its own: [files](../modules/files/README.md) |
| Chat room, call | Matrix rooms and LiveKit calls | no table of its own: [messaging](../modules/messaging/README.md) |
| Handover track, event, snapshot | Passing an office's records to successors, and the sealed copy | [handover](../modules/handover/migrations/001_init.sql) |
| Budget plan, expense | Planned and actual spending | [finance](../modules/finance/migrations/001_finance_init.sql) |
| Vault entry | A secret held for an org unit | [vault](../modules/vault/migrations/003_vault_e2e_schema.sql) |

## How the entities relate

| From | Relation | To |
|---|---|---|
| Tenant | has | host names (`tenant_domain`, at most one of them primary) and one realm |
| Tenant | owns | its databases: kernel, governance and one per enabled module that has one |
| Tenant | has modules switched on or off through | `plt.module_enablement` and `config.modules` |
| Vertical | is seeded into a tenant as | org unit kinds, org units, committee roles and wording |
| Org unit | has at most one parent | org unit, and exactly one org unit kind |
| Org unit (web app) | has many | members, committee roles, protocols and boards |
| Committee role | is held through | role assignments |
| Council | may have many | caucuses |
| Protocol | has many | attendance rows, resolutions and action items |
| Resolution | may have many | challenges |
| Body (`idt`) | contains | org units, seats and wahlperioden |
| Person (`idt`) | is tied to a body by | memberships, and to a seat by tenures |
| Grant (`idt`) | gives a person in a body | a role or a capability |
| Meeting (`gov`) | has many | agenda sections, agenda items and invitations |
| Motion (`gov`) | may target | a meeting, and can be placed as an agenda item |

## Marks in comments and tests

Comments, test titles and some documents carry short marks that point to planning and design
documents. Most of those documents are not in this repository; where one is, its row links it. A
mark tells where a rule came from; the rule itself is in the code and its tests.

| Mark | What it points to |
|---|---|
| `SCHEMA …`, `SCHEMA-gremion.md` | a database schema document: [what the citations mean](./schema-citations.md) |
| `DB-<SCHEMA>-<NAME>` | the record of one table ([record names](./schema-citations.md#record-names-db-)) |
| `DB-PLT-API-CONTRACT`, `DB-PLT-EVENT-TYPE` | the entries of the [contract registry](../contracts/registry.json), a file and not a table |
| `TASK-<n>` | a numbered unit of work |
| `PRD-<AREA>-<n>`, `PRD §<n>` | a numbered requirement, or a section, of a requirements document |
| `TRD-<n>`, `FLOW-<AREA>-<n>` | two further numbered series of the planning |
| `DOMAIN …` | a planning document about the domain, cited by section or line |
| `PLAN §<n>` | the implementation plan |
| `Q<n>`, `brief Q<n>`, `R<n>-…`, `D R<n>-D<n>` | numbered questions, rounds and decisions of the planning |
| `[A]` | an assumption: a value or choice taken where no decision existed |
| `INTEGRATION-DELTA`, `CONFORMANCE`, `BOARD-STORE-K`, followed by `§` | further working documents |
| `UX-<n>` | a further numbered series of the planning, cited where a rule is about the user interface |
| `spec B …` | a section or unit of [design specification B](./design-specs/spec-b-kernel-portback-relocatability-release-design.md), which is in this repository. The same section number can occur in more than one of its chapters |
| `spec D …` | a section or unit of [design specification D](./design-specs/spec-d-module-sdk-split-assembler-verticals-design.md), which is in this repository. The same section number can occur in more than one of its chapters |
| `spec A …`, `spec C`, `spec §<n>` | other design specifications, which are not in this repository; more than one is cited without a letter |
| `SP-<n>` | a numbered working document, cited by section or by its review |
| `MED-<n>`, `HIGH-<n>`, `LOW-<n>` | numbered findings of a review, by severity |

The table explains frequent marks. It does not list every mark.
