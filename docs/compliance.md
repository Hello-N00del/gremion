**English** | [Deutsch](./compliance.de.md)

# Compliance — Retention, Deletion & Tenant Crypto-Shred Contract

Source of truth for how the Gremion governance kernel honours **GDPR Art. 5(1)(e)**
(storage limitation — personal data kept "no longer than necessary") and how a
whole tenant's personal data is destroyed on delete. When a retention field is
added to the per-tenant config, or a purge / shred step moves, this file changes
with it.

For the project's vision, architecture, licensing and the governance charter,
see [`docs/about-gremion.md`](./about-gremion.md). This document is the
operational compliance layer; it does not restate the architecture.

The admin shell app is `gremion-ui`, so code paths below are under `gremion-ui/`. The kernel ships exactly two non-toggleable module
manifests — `core` and `governance` — so the retention and shred contracts here
cover identity/auth, multi-tenancy, and the governance domain (committees,
members, the org-unit tree, protocols, resolutions, the public portal). Feature
modules (board, calendar, content, elections, files, finance, handover,
messaging, publishing, vault, votes) live under `modules/` in this repository
and attach over the module SDK; each owns and documents its own retention.

Cross-references:
- Infrastructure-layer log retention (reverse proxy, Keycloak, container
  stdout): [`docs/log-retention-policy.md`](./log-retention-policy.md).
- Auto-generated German-language Löschkonzept (per-tenant controller and
  data-protection-officer details; the deletion periods themselves are the product's
  fixed windows; served to data subjects): [`gremion-ui/src/lib/server/loeschkonzept.ts`](../gremion-ui/src/lib/server/loeschkonzept.ts).

---

## 1. GDPR Art. 5(1)(e) — retention principles

Art. 5(1)(e) requires personal data to be kept in a form which permits
identification of data subjects for no longer than is necessary for the
purposes for which it is processed. In the kernel that obligation is discharged
in three layers:

1. **Configurable retention windows** held per tenant in `GremionConfig.retention`
   ([`gremion-ui/src/lib/server/config.ts`](../gremion-ui/src/lib/server/config.ts)).
   The defaults and caps live in one registry
   ([`gremion-ui/src/lib/retention-tiers.ts`](../gremion-ui/src/lib/retention-tiers.ts))
   and follow the operator ceiling of 30 days for every log class
   [D R29-I6] (R29-RETENTION-30-K); the earlier BSI Mindeststandard 90/180-day
   and BayLDA tiers are superseded.
2. **A scheduled host purge job** (`gremion-purge.timer` -> `tenant-create purge-run`) that
   hard-deletes plumbing and operational rows older than their catalogue window, once per
   customer kernel database, each against that tenant's own data plane. It runs on the host,
   not in the SvelteKit server process, and reads no per-tenant config field: its windows
   are literals tied by a test to `docs/compliance/retention-catalogue.md`. The
   `audit_log` governance record is not purged by it (see §2.1).
3. **Per-tenant crypto-shred on delete** — destroying a tenant voids every
   backup it ever wrote and drops its entire data plane, so deletion is
   complete and irreversible rather than a soft tombstone over live data
   (see §3).

Every retention field has exactly one mechanism that enforces it. The mapping
in §2 and the delete contract in §3 are the contract — if personal data
survives past its configured window, or a deleted tenant's data remains
recoverable, that is a gap, not a feature.

### 1.1 Deleting a chat message

Deleting a message in the chat module (`modules/messaging`) removes it from view at once. The
stored text goes later, the attached files at once, and not all of it goes.

- **Who can delete.** The author can delete their own message; a member cannot do so once the room
  is archived. CouncilAdmin and ITAdmin can delete any message in a room of their customer that
  belongs to a committee or another org unit (not in a direct chat), also when the room is archived.
- **Audit record.** A deletion made with admin rights (another person's message, or any message in
  an archived room) is recorded in the audit log (`audit_log`, §2.1): who acted, org unit, room,
  message id and whether it succeeded. The message text and the reason are not recorded there.
  Deleting one's own message in an active room writes no entry, for an admin too.
- **What other members see.** They see "Message deleted" in place of the content, in an open chat
  at once. Sender and time stay visible.
- **What the chat server keeps.** The chat server (Synapse) keeps the original text in its database
  until its redaction retention period ends. This stack does not set `redaction_retention_period`
  ([`modules/messaging/synapse/homeserver.yaml`](../modules/messaging/synapse/homeserver.yaml)), so
  Synapse's default applies: 7 days from the deletion (Synapse v1.166.0, the version in
  [the Dockerfile](../modules/messaging/synapse/Dockerfile)). A background task then overwrites the
  stored message with its emptied form.
- **Search index.** Gremion has no message search, and the chat server adds no message to a search
  index (`enable_search: false` in `homeserver.yaml`). A server that ran before this setting was
  introduced can hold older index rows with words of earlier messages until an operator removes
  them.
- **Reason for the deletion.** The optional reason stays visible in the room: members of the room
  can see it, also after the 7 days.
- **Attached files.** Deleting a message in this chat also removes its files from the chat
  server's media store, at once: the photo, video, sound or other file, or the files of a group (up
  to 20). Only a file that the sender of the message uploaded to this chat server is removed; a
  file of another account stays, also when the message names it. A file that a second message of
  any room names too, such as a forwarded one, is then gone for that message as well. This also
  covers a message sent from another chat app, except a separate preview picture that the app
  uploaded beside the file.
- **When a file is not removed.** A deletion made in another chat app removes no file. In an
  encrypted message the address of a file is encrypted too, so its file stays. When the chat server
  cannot remove a file, Gremion tries twice more within the same request, and not at all once five
  seconds have passed. A file that still stays does not undo the deletion: the message stays
  deleted, the chat shows no error and the server log gets one line with the room, the number of
  files, the status or kind of the error and the media ids. Nothing tries again later, also not
  deleting the message again. An operator removes such a file with the admin API of the chat server
  (`DELETE /_synapse/admin/v1/media/<server name>/<media id>`). The line can also name a file of
  another account, when a message written with another chat app named one and the chat server did
  not answer who uploaded it; a `GET` of the same address says who did.
- **How long a file that is not removed stays.** It stays in the media store under
  `media_retention` (`homeserver.yaml`: `local_media_lifetime: 365d`). The 365 days count from the
  last time the file was fetched from the chat server, or from the upload if it never was, so a
  file that is still being opened stays longer.
- **Not reached.** Deleting a message does not change backups made before it, or copies on
  members' devices.

### 1.2 Erasing a person: the name goes, the content stays

An erasure request for a person, run by the administration, treats the chat like this.

- **The chat account.** The messaging step switches it off and removes its display name and its
  picture. It does not set the chat server's erase flag, so what the person wrote stays readable,
  also for people who join a room later.
- **What members see.** In place of the name the chat shows "[deleted member]", the text the rest
  of Gremion uses for an erased person, in loaded messages and in the live view. The answers carry
  a neutral sender id in place of the person's chat id. A poll still counts the vote and does not
  name the voter. A page that is open keeps what it has already shown until it is loaded again.
- **When a name is unknown.** When the sign-in service fails or does not answer in time, or the
  erasure reports cannot be read, the chat shows "Unknown" in place of the name, also for people who
  were not erased, and the answers carry one neutral sender id for all of them. While the sign-in
  service is down this is every sender whose chat account is on and whose name is not held in
  memory. The same holds for a person without a usable stored name when the chat account cannot be
  read in time. A page keeps such a label until it is loaded again.
- **When the name is left out.** When the erasure reports know the person (found through the
  sign-in account), when the sign-in account is gone, or when the chat account is switched off. A
  report counts from the start of its run, so a run that stopped halfway counts too.
- **What stays.** Messages, files and votes. A name written in a message text or in a file name is
  content and stays.
- **What the chat server keeps.** It keeps the messages under the chat id of their sender, which is
  made from the user name. Its room history also keeps the join entries with the display name as it
  was when they were written. The answers of the Gremion chat show neither.
- **Repeating a run.** The step needs the sign-in account to find the chat account. When that
  account is already removed, the report says `skipped`. When the chat server has not yet taken
  the account out of its rooms, the step fails; a repeated run ends the same.

### 1.3 Chat polls

A chat poll is an opinion poll, not a resolution. A member creates one from the paperclip menu of a
room (entry "Poll").

- **What is stored.** The start of a poll (question and answers), each vote and the end of a poll are
  events of the chat room in the chat server, each with its sender. A vote holds the numbers of the
  chosen answers. The text of the end event holds the question and each answer with its count. The
  start also holds the end date, when the creator set one.
- **What members see.** Counts only, unless the creator chose a poll with names ("Show who voted for
  what", meant for finding a date). Then everybody who can read the room sees the names per answer,
  once the result is visible. The card says so before the vote, and the choice cannot be changed
  later. Another Matrix client can show who voted for what in any poll.
- **Who is named.** A voter is named by the stored name of the person, never by a name made from the
  chat id, and only while the chat account is switched on. Every other voter is counted as a person
  without a name. The app keeps a name and the state of a chat account in memory for up to 5
  minutes; an erasure run that reaches the chat account clears them. §1.2 says what an erasure does:
  the vote stays counted, the name is not shown.
- **Who ends a poll.** In Gremion only its creator. An end sent from another Matrix client also
  counts when its sender may delete other people's messages in that room.
- **End date.** The creator can set a day and time, at most a year ahead, at which the poll ends by
  itself; it cannot be changed later. No end event is sent then, so no text with the counts is added
  to the room. Gremion treats the poll as ended from that time on. Another Matrix client does not
  know the date and may still take votes, which Gremion does not count.
- **Hidden result.** The creator can choose to show the result only after the end. When the room is
  archived, the result of such a poll that was not ended is shown to the members who can read the
  archived room. If the room is restored, the poll is open again and its result is hidden again, unless
  its end date has passed: then it stays ended.
- **Withdrawing a vote.** A member can withdraw their vote. It leaves the count. The events of the
  earlier votes stay in the chat server.
- **A date poll that enters its result.** A member of the committee that holds the room can choose,
  when creating a poll, that the winning date is entered into the calendar, as long as the calendar is
  switched on. The dialog says before sending for which committee it is entered, who can read it and that
  nobody confirms it again. For such a poll the app keeps one row (room, poll, committee, the creator's
  account id, and the chosen title, place and dates) and writes audit entries with ids and the outcome,
  without title, answers or counts. When at least two people have voted, the date with the most votes is
  entered after the end, as an event of the committee in the creator's name. It is never marked public.
  For a committee open to all members everybody who is signed in can read its title, place and time,
  guests too; for a committee that is not public only its members, the administrators and the creator. The room gets one message that names no
  person and no vote count. Nothing is entered for a creator who has left the committee or whose account
  is switched off, and the room is not told why. Deleting the poll before the end means nothing is
  entered; an event already entered stays. The row falls under RC-MSG-ACTION of the
  [retention catalogue](./compliance/retention-catalogue.md).
- **Deleting a poll.** A poll is deleted like a message, by the same people (§1.1). Question and
  answers leave the view. The chat server treats the start event like a deleted message, and the end
  events of the poll too, so their question, answers and counts go the same way. These are the ends
  sent by the creator, or by somebody who may delete other people's messages in the room. The votes
  stay, with their sender and the answer numbers, without the answer texts. An end sent by anybody
  else does not count and is not deleted; it keeps what that client wrote.
- **When an end is not deleted.** A creator deleting their own poll does so with their own chat
  account. An end that somebody else sent from another Matrix client then stays, unless the creator
  may delete other people's messages in that room. When an end cannot be deleted, the poll counts as
  deleted all the same and the server log gets a line with the room. A deletion that is sent again
  tries it again; the page offers no button for that. Sent by an administrator who did not create
  the poll, in a room where they can delete messages (§1.1), it also removes an end that the creator
  could not. A deletion made in another Matrix client removes no end, and an edit of a poll made in
  another Matrix client is not deleted with the poll.
- **How long.** Polls and votes are events of the chat room. They fall under the row RC-MSG-ROOM of
  the [retention catalogue](./compliance/retention-catalogue.md) and live as long as their room.

### 1.4 Files in the chat

A member sends photos, videos, sound and documents in a chat message, from the paperclip menu
("Photo or video" or "File").

- **Where a file is.** In the media store of the chat server. The message names it.
- **Who can open it.** Gremion hands a file out only to a signed-in member of the room who may read
  the message, and checks sign-in, membership and message each time. A browser may keep a copy and
  shows it only after the same check. A file that a member saved stays on their device.
- **Deleting a message** removes its files at once. §1.1 lists the exceptions, among them a message
  deleted in another Matrix client.
- **Deleting a room** (by an ITAdmin, or at the end of the 30 days after the module was switched
  off) first removes the files that the messages of the room name and that their sender uploaded.
  While one of them cannot be removed, the room stays and the deletion can be repeated. Files of
  encrypted messages, files of messages that were deleted in another Matrix client or whose files
  could not be removed then, and uploads that no message names cannot be found through the room.
- **Archiving a room** keeps its files.
- **Erasing a person** keeps their files like their messages (§1.2). A name inside a file or in a
  file name stays.
- **365 days.** The chat server removes a file that was last opened more than 365 days ago
  (`local_media_lifetime`), also in an archived room. The message stays, and the chat says that the
  file is no longer available. "Opened" means fetched from the chat server: showing the copy that a
  browser kept does not count. A file that was never fetched counts from its upload.
- **How long otherwise.** As long as the room: row RC-MSG-ROOM of the
  [retention catalogue](./compliance/retention-catalogue.md).
- **Uploads that are not sent.** Files are uploaded when the message is sent. When a send is given
  up and no message can hold them, the page removes what it had uploaded. The server does this only
  while the upload receipt is valid (60 minutes), for a member of the room and while the room is not
  archived. Before it removes, it looks for a message of that person in the room that holds the file,
  and refuses when there is one: a sent file goes with the deletion of its message. It tries the
  removal once. A file that is left over goes by the 365 days.
- **What a file carries.** A photo chosen as "Photo or video" is drawn again in the browser before
  the upload, which removes the place and the other camera data. Videos, GIFs and everything sent as
  "File" are stored unchanged and can contain the place where they were taken. The drawing is done by
  the Gremion page; the server stores what it receives.
- **No virus scan.** Files are not scanned for viruses.

---

## 2. Retention config fields

Schema:
[`gremion-ui/src/lib/server/config.ts`](../gremion-ui/src/lib/server/config.ts)
(`GremionConfig.retention`). Hard caps are enforced by `clampRetentionDays` from the
tier registry: inside `writeConfig`, and **on every read** of the stored config (so a
value persisted before the ceiling, such as 90, is clamped; the clamp logs one warning
per field). Since TASK-033-a the four fields are not editable: the settings API refuses
the whole `retention` key with HTTP 400 and the Settings tab is read-only. The fixed
windows are `RETENTION_DEFAULTS`, tied by a test to the windows the retention registry
renders into the log store (`packages/retention`).

| Field | Default | Hard cap | Basis | Implementation |
|---|---|---|---|---|
| `access_logs_days` | 14 | **29** | Operator ceiling 30 d [D R29-I6]; Art. 5(1)(e) | none in the application yet (see the note below); the edge files are bounded by `docs/log-retention-policy.md` |
| `app_logs_days` | 28 | **29** | Operator ceiling 30 d [D R29-I6]; Art. 5(1)(e); Art. 6(1)(f) legitimate interest | none in the application yet (see the note below) |
| `security_logs_days` | 27 | **29** | Operator ceiling 30 d [D R29-I6] | none in the application (see the note below); the log store's window (RC-LOG-SEC, 27 d). The `audit_log` table is not this field (see §2.1) |
| `security_nopii_logs_days` | 27 | **30** | Operator ceiling 30 d [D R29-I6]; operator value [R31-I4a] | none in the application yet (see the note below) |

> **Operator ceiling 30 d [D R29-I6] (R29-RETENTION-30-K).** No log class is kept
> longer than 30 days. The caps are 29 d where a daily purge would enforce the
> window (29 d + 24 h tick = 30 d); `security_nopii_logs_days` keeps cap 30.
> **Nothing in gremion-ui purges by any of the four fields** (TASK-033-a): the
> in-process `audit_log` purge tick is gone, and no field is read to delete
> anything. The values are the fixed windows of the log store (Loki, rendered from the
> registry) and Löschkonzept text; the Settings tab and the generated Löschkonzept say
> so. The one database window the daily host purge applies is `plt.job_run`:
> 29 d (RC-OPS-RUN follows RC-LOG-APP, 30 d regular and cap, minus the daily tick).
> The edge and
> identity-provider logs are bounded independently and already obey the ceiling:
> raw access and Traefik logs 14 d, pseudonymised security and retained logs at most
> 29 d 2 h 5 min, Keycloak login and admin events 29 d
> (`docs/log-retention-policy.md`, "Upper bound").

### 2.1 `audit_log` (Postgres) — a governance record, never purged by a timer

The Postgres `audit_log` is the global, tamper-**evident** governance audit
trail consulted by the operator audit UI and by external compliance auditors.
**It is a governance record** (RC-GOV-CHAIN in
[`compliance/retention-catalogue.md`](compliance/retention-catalogue.md); operator
decision 2026-10-28): no timer deletes from it, it is not one of the four log tiers
above, and the application role can only append to it.

- **Table:** `audit_log` (columns: `id`, `created_at`, `user_id`, `field`,
  `old_value`, `new_value`, `correlation_id`, plus the chain columns
  `prev_hash` / `row_hash`).
- **Writer:** `writeAuditEntry` in
  [`gremion-ui/src/lib/server/audit-db.ts`](../gremion-ui/src/lib/server/audit-db.ts).
  Governance-domain writes (settings changes, committee / org-unit
  provisioning, protocol and resolution events) all land here. The actor
  (`user_id`) is a person's uuid or a component's `<token>-service` principal,
  never a name (migration 0061, TRD-147); a session without a `sub` is refused at the
  door (`hooks.server.ts`), so no actor is ever invented.
- **Tamper-evidence (governance invariant INV-1):** a `BEFORE INSERT` trigger
  hash-chains every row — `row_hash = sha256(prev_hash || canonical(row))` —
  serialized per-DB via an advisory xact lock
  ([`gremion-ui/migrations/0043_audit_log_hash_chain.sql`](../gremion-ui/migrations/0043_audit_log_hash_chain.sql)).
  `verifyAuditChain()` (in `audit-db.ts`) calls the in-DB
  `audit_log_verify_chain()` verifier and returns the id of the first broken
  row, or `{ ok: true }` when intact.
- **Append-only:** `ensureKernelAuditAppendOnly` (`packages/tenant-store`) revokes
  DELETE, UPDATE and TRUNCATE on `audit_log` (and every write on the chain anchor)
  from PUBLIC, the app role and the owner role, through the hardened admin path
  (pinned `search_path`, server-side `format('%I')`, qualified names), at
  provisioning and on `reconcile` (check `audit-append-only`). Until TASK-192 the
  app role is a member of the owner role, so this is a speed bump against a bug or
  a stray statement, not isolation from a tenant that runs arbitrary SQL as its
  own owner.
- **Erasure:** answered by redaction, not by deleting the chain (catalogue §8).
- **Not a purge:** gremion-ui schedules no purge (`purgeAuditLogsOlderThan` and the
  in-process `audit-retention` tick are removed), and neither does the host job
  `gremion-purge.timer` (`purge-run`): `PURGE_RULES` has no `audit_log` rule, and a
  test fails if one appears. The SQL function `audit_log_purge_before` of migration
  0059 stays defined but has no caller.

### 2.2 Per-module retention

The kernel does not own the data of feature modules. A module that persists
personal data ships its own retention windows and purge jobs alongside its
schema, and a tenant delete reaches it through the paths in §3. Each module's windows
are rows of [`compliance/retention-catalogue.md`](compliance/retention-catalogue.md)
(handover, which keeps its data in its own database `t_<hex32>__handover`:
RC-HND-TRACK and RC-HND-SNAP).
The kernel only guarantees the windows in the table above and the
tenant-delete crypto-shred contract.

### 2.3 Files in Nextcloud: trash, versions and unfinished uploads

Where the files module runs, the file contents are in Nextcloud, and Nextcloud's
own background jobs (every 5 minutes, the `nextcloud-cron` service) expire them.
The kernel sets no retention there: these are Nextcloud's shipped defaults, not
windows of this document.

- **Trash** (`trashbin_retention_obligation`, default `auto`): a deleted file is
  not removed because of its age alone. It stays in the trash until the account or
  the group folder is short of space.
- **Versions** (`versions_retention_obligation`, default `auto`): older versions of
  a file are thinned out, in the end to one a day for 30 days and one a week after
  that. In a group folder a job does this regularly as the versions age. In a
  personal account it happens when the file is next saved (or moved, or an old
  version restored), so a file nobody touches again keeps the versions it has. No
  maximum age is set.
- **Unfinished uploads** are removed once they are at least 24 hours old, at the
  latest about two days after the last part, and **deleted calendar
  entries** for good after 30 days.

A controller who needs a fixed period for trash or versions has the operator set it
in Nextcloud (`occ config:system:set`); [`ops/pilot-services.md`](ops/pilot-services.md)
lists what the jobs do.

---

## 3. Tenant delete — crypto-shred contract

Deleting a tenant must make every piece of that tenant's personal data
unrecoverable, including data already written to backups. The kernel achieves
this with **crypto-shred-first** ordering rather than a soft status flip.

- **Implementation:**
  [`gremion-ui/src/lib/server/tenant/provisioner/lifecycle.ts`](../gremion-ui/src/lib/server/tenant/provisioner/lifecycle.ts)
  (`deleteTenant`). It is pure orchestration over injected dependencies (a
  secret shredder, DB-drop executors for the kernel and governance databases, one
  shred plan per leaf module, the Keycloak realm-delete and registry functions); the
  operator CLI (`scripts/tenant-provision.ts`) supplies the live dependencies.

The ordering is fail-closed and each step is idempotent and terminal-safe:

1. **Status → `deleting`** *before* the first destructive step, so a crash
   mid-sequence leaves a visible, resumable control-plane state. The tenant
   resolver only resolves `active` rows, so a `deleting` tenant is immediately
   non-resolvable — no stale resolution during teardown.
2. **Crypto-shred the per-tenant backup key first.** The backup key is the
   single canonical location for that tenant's backup encryption; destroying it
   instantly voids **every** backup the tenant ever wrote. The same step shreds
   every live per-tenant credential file (the data-plane DB connection secret
   and every confidential-client secret). Shredding an already-gone file is a
   no-op, so a re-run is safe.
3. **Drop the databases.** The kernel database `t_<hex32>__kernel` with its three
   roles, then the governance database `t_<hex32>__governance` with its three roles
   (`DROP DATABASE … WITH (FORCE)`, idempotent; the names follow the tenant id, never
   the slug).
4. **Run the leaf shred plans.** For each leaf module deployed on the install
   (content, publishing, finance) the delete removes the tenant's catalog row and
   then drops its slug database; both are idempotent. A leaf that is not part of the
   install is named in the result as not deployed. A deployed leaf whose server has no
   usable admin credential refuses the delete before anything is changed, and a real
   error propagates and aborts the delete **before** the tombstone is written, leaving
   the tenant in `deleting` and the delete retryable. The operator CLI also refuses
   while the tenant still has a module database that is not yet dropped (a blocked
   one inside its Karenz included); the Karenz job drops those (retention catalogue,
   RC-MOD-EXPORT).
5. **Delete the Keycloak realm** (`DELETE /admin/realms/<realm>`; a 404 is a
   no-op), removing the tenant's identities, sessions and event tables.
6. **Flag the shared subsystems.** Nextcloud and Matrix are shared by the install and
   cannot be torn down by this script; the delete records them in the provisioning
   ledger as needing manual teardown and names them in its result.
7. **Tombstone:** status → `deleted` (terminal) and the runtime is evicted.

**Identifier reuse is forbidden (subdomain-takeover defence).** The tombstone is
terminal: re-provisioning a deleted slug is refused (guarded in
[`packages/provisioning/src/customer.ts`](../packages/provisioning/src/customer.ts)),
and re-running delete on a tombstoned row is a
terminal-safe no-op. The slug stays reserved forever.

**Every tenant is deletable, a slug spelled `default` included:** there is no
bootstrap tenant (TASK-042), so `deleteTenant` has no slug exception.

---

## 4. Per-tenant data isolation

Crypto-shred-on-delete is only complete because each tenant's data is physically
isolated up front. The customer create path (started from the control panel; the step
machine in [`packages/provisioning`](../packages/provisioning/src/customer.ts) with its
adapters in
[`gremion-ui/src/lib/server/tenant/provisioner/customer-adapters.ts`](../gremion-ui/src/lib/server/tenant/provisioner/customer-adapters.ts))
gives every tenant:

- its **own Postgres kernel database** (`t_<hex32>__kernel`, three roles) and its own
  governance database (`t_<hex32>__governance`), named after the tenant id, with the
  connection credential in a per-tenant secret file (never the shared control-plane DB);
- its **own Keycloak realm** (identities, sessions, OIDC clients, event tables),
  stamped `sslRequired:'all'`;
- its **own backup encryption key** — the §3 crypto-shred target;
- its own confidential-client secrets.

Because the data, the credentials and the backup key are all per-tenant, one
tenant's purge or delete can never touch another's, and a single crypto-shred
voids exactly one tenant's backups.

---

## 5. Löschkonzept reference

The German-language Löschkonzept (deletion concept) required for data-subject
requests is **generated on demand**. The controller, data-protection-officer and
purpose fields come from the live per-tenant config; the **deletion periods are the
product's fixed windows** (`RETENTION_DEFAULTS`, tied by tests to the log-store registry
and to the catalogue), so a stored `config.retention.*` value, which nothing enforces,
can never be printed as a period that is not applied.

- **Generator:** `generateLoeschkonzept(config, asOf)` in
  [`gremion-ui/src/lib/server/loeschkonzept.ts`](../gremion-ui/src/lib/server/loeschkonzept.ts).
- **Inputs:** the per-tenant `compliance.controller_*` / `compliance.dpo_*` /
  `compliance.purpose_description` fields. The stored `retention` block is **not** read.
- **Output:** a Markdown document covering: responsible party (`§1`),
  processing purpose + Art. 6 GDPR lawful basis (`§2`), retention table per
  data category (`§3`; the basis column names the operator ceiling, and a tier
  without a purge consumer carries the `RETENTION_CAVEATS` hint that it is
  configuration, not an enforced deletion window; one further row states that the
  `audit_log` table is a governance record (RC-GOV-CHAIN) that no timer deletes),
  technical deletion mechanisms (`§4` — IP pseudonymisation, Vector + logrotate,
  encrypted backups with automatic cleanup, daily pseudonymisation-key rotation, the
  host job's daily deletion of operational rows), and the statement that the periods
  are fixed and change only with a program version (`§5`).

If a new retention category is added to `GremionConfig.retention`, the
Löschkonzept template **must** be extended in the same change — otherwise the
generated document under-reports retention to data subjects.

---

## 6. Hard caps

`writeConfig` ([`config.ts`](../gremion-ui/src/lib/server/config.ts)) clamps every
retention field to its policy maximum on every PATCH, and `readConfig` does the same
for a stored value:

```ts
// gremion-ui/src/lib/retention-tiers.ts — the one place the numbers live
RETENTION_CAPS = { access_logs_days: 29, app_logs_days: 29,
                   security_logs_days: 29, security_nopii_logs_days: 30 }
```

Operator ceiling 30 d [D R29-I6]: the caps are 29 d where a daily purge would enforce
the window (29 d + 24 h = 30 d), 30 d for the no-PII tier (§2). The caps bound what
`writeConfig` stores; the settings API accepts no `retention` key (§2), so they guard a
hand-edited config file, not a UI.

Additional non-retention hard limits enforced in the same function:

- `backups.retention_days` is floored at **7** (`Math.max(7, ...)`) — a tenant
  cannot disable backups by setting the window to zero.
- `REQUIRED_MODULES` ids are force-pinned to `true` on every write. In the
  governance-only kernel this set is **empty** (`core` and `governance` are
  non-toggleable manifests, not entries in `REQUIRED_MODULES`), so no feature
  module is forced on by the kernel; a feature module contributes its own
  required ids when present.
- `setup_complete` is append-only (`current.setup_complete || update === true`)
  — once it is set, no config write clears it.

There is no UI surface for raising a cap. To change a cap, edit
`gremion-ui/src/lib/retention-tiers.ts` (the settings API, the Settings tab and
`infra/hardening/values.yaml` follow it; a guard test fails if one keeps a private
copy), extend the Löschkonzept template (§5), and update §2 of this document.
