**English** | [Deutsch](./README.de.md)

# messaging

Chat rooms and video calls. The kernel app serves the pages and API; the leaf is a thin,
stateless proxy to the Matrix homeserver (Synapse) and LiveKit that acts with each user's own
Matrix token. The directory also carries the Synapse image and its configuration, so the
homeserver ships with the kernel tree. Status: **supported**
([docs/modules.md](../../docs/modules.md)).

| | |
|---|---|
| Directory / `module.json` id | `messaging` |
| Manifest id (`config.modules` key) | `messages` |
| Package | `messages-service` |
| Navigation | segment `/messages` (minimum role: member); an extra entry `/messages/manage` ("Raeume", council administrators) |
| Leaf service | yes, stateless (no database, no NATS, no scheduler), listens on `PORT` (default 8080) |
| Platform server | Synapse, with PostgreSQL service `messaging-postgres` and database `synapse` (`module.json`) |

## Layout

| Path | Contents |
|---|---|
| `app/` | The in-process half, overlaid onto `gremion-ui/src/`: pages, API routes, Element Call and LiveKit endpoints, push endpoint, Matrix token routes, backend port, manifest. |
| `src/` | The leaf: `http/` (server, guard, dependencies), `matrix/` (client), `operations.ts`. |
| `synapse/` | The Synapse image: `Dockerfile`, `homeserver.yaml` template, `render-homeserver.sh`, `entrypoint.sh`, `bootstrap.sh`, `db-preflight.py`, `inject-jwt-key.py`, `healthcheck.sh`, `log.config`, `postgres-init/10-synapse-db.sh`, and its own `test/`. |
| `test/` | Leaf unit and integration tests. |

## Routes and API surface

Kernel app (`app/routes/`):

| Route | Methods |
|---|---|
| `/messages`, `/messages/manage` | pages |
| `/api/messages/sync` | GET |
| `/api/messages/rooms` | GET, POST |
| `/api/messages/rooms/[roomId]` | PATCH, DELETE |
| `/api/messages/rooms/[roomId]/{archive,unarchive,read}` | POST |
| `/api/messages/rooms/[roomId]/messages` | GET, POST |
| `/api/messages/rooms/[roomId]/messages/[eventId]` | DELETE |
| `/api/messages/rooms/[roomId]/polls` | POST |
| `/api/messages/rooms/[roomId]/polls/targets` | GET |
| `/api/messages/rooms/[roomId]/polls/[eventId]` | GET |
| `/api/messages/rooms/[roomId]/polls/[eventId]/vote` | PUT |
| `/api/messages/rooms/[roomId]/polls/[eventId]/end` | POST |
| `/api/messages/rooms/[roomId]/media` | POST, DELETE |
| `/api/messages/rooms/[roomId]/files` | POST |
| `/api/messages/rooms/[roomId]/messages/[eventId]/files/[index]` | GET |
| `/api/messages/rooms/[roomId]/typing` | PUT |
| `/api/messages/rooms/[roomId]/unit` | GET |
| `/api/auth/matrix-token` | GET |
| `/api/auth/matrix-device` | DELETE |
| `/api/video/token`, `/api/video/meeting-room`, `/api/video/matrix-widget-action` | POST |
| `/api/video/openid-token` | GET |
| `/element-call/[...path]` | GET |
| `/livekit/jwt/get_token`, `/livekit/jwt/sfu/get` | POST |
| `/api/internal/push` | POST (push notification callback) |

Leaf (`src/operations.ts`), shared-secret guard except `/healthz`, all `POST`:
`/api/v1/messages/{sync,rooms,list,send,redact,read,typing}`, `/api/v1/messages/media/{download,upload}`,
`/api/v1/video/{token,meeting-room,openid-token,widget-action}` and
`/api/v1/auth/{matrix-token,matrix-device}`. Polls and the message of files have no leaf operation
of their own: `messages/list` also reads one poll, the ids of a poll's ends or one event, and
`messages/send` also sends a poll event or a message of files.

## Missed messages

A sync holds only so much of a room: 30 messages, polls and deletions when the stream opens, 50
events while it runs. When the chat server cuts a timeline off (`timeline.limited`), the sync says
for that room where the history before the batch begins (`cutOffAt`, the `prev_batch` of the chat
server), in `/api/messages/sync` and in the leaf's `messages/sync` alike.

When such a batch holds nothing the page already shows, the page marks the place in the list:
messages may be missing there. It does the same when a history page from the newest message reaches
nothing that was held as the page asked for it. A history answer that was asked for before a place
was marked is not used; a click then asks again, and while the list is empty the page asks again by
itself. The missing messages are loaded only on request, a history page per click (at most three
requests when pages bring nothing new), until a page meets what was there. The reading position
stays. The button at the top of the list removes a mark as well once its pages reach back to the
entry before the place, provided they go on from a page from the newest message that was read after
the place was marked. The line for the start of a room appears only once the history reached it.

## Polls

A chat poll is an opinion poll, not a resolution
([`docs/compliance.md`](../../docs/compliance.md) §1.3 says what is stored and who sees names).

- **Events** of MSC3381 under their unstable names: `org.matrix.msc3381.poll.start`, `.response` and
  `.end`. The stable names (`m.poll.*`) belong to a later room version and are not read.
- **Start event.** Question, 2 to 20 answers, whether several answers are allowed and whether the
  result is hidden until the end. Our own key `org.gremion.poll.show_voters` asks for a result with
  names; without it the result has counts only. Edits of a poll are not applied. Other Matrix clients
  find a plain text of the question and the answers in the event.
- **End date.** Optional: our own key `org.gremion.poll.ends_at`, in milliseconds since 1970. The
  create route takes a time in the future and at most a year (366 days) ahead by the clock of the
  server, and answers anything else with 400 `invalid_end`. It is not changed later. Nothing is sent
  when it passes: whoever reads the poll takes the first valid end event or the date, whichever came
  first, as its end once that time is reached (`pollEndedAt` in `poll-events.ts`). From then on later
  votes are not counted, a vote is answered `poll_ended` and a hidden result is shown. The creator can
  still end the poll earlier. A value that is no such time, seen from the start event with a minute to
  spare, is ignored. The card of an open poll asks for the result again when the time has passed.
  **Known limit:** other Matrix clients do not know the date. They show the poll as open, or keep a
  hidden result hidden, and may still take votes; Gremion does not count them.
- **Deleting.** A poll is deleted by the route that deletes a message. It redacts the start and then
  the end events, whose text holds the question, the answers and the counts
  ([`docs/compliance.md`](../../docs/compliance.md) §1.3 says which ends and when one stays).
- **Votes** are read through the relations list of the start event. Per person the newest vote before
  the end counts.
- **Timeline.** Votes and ends are left out of the first sync and of the history. The first sync
  looks at the newest 300 events of a room at most, and the page fills up from the history. A running
  sync names the polls that got a vote or an end, and the page asks for their results again.
- **Unread.** With the chat server setting `msc3381_polls_enabled` a new poll counts as unread.
  Votes and ended polls do not.

### A date poll that enters its result

The dialog asks what should happen with the result: nothing, which is the plain poll, or entering a
date into the calendar.

- **In the dialog.** The second choice is inactive with its reason where it is not possible. It takes a
  title, 2 to 20 days with a start time, one length and a place, in the person's own time zone, and needs
  an end at least two minutes before the first date. Several answers and visible names are on in advance.
  Before sending it says for which committee the date will be entered, that everybody who is signed in
  sees the title, place and time, guests too (for a committee that is not public, only its members and the
  administrators), and that nobody confirms it again. The send id is kept
  after `action_failed`, and a changed poll or one after `poll_deleted` or `poll_taken_back` gets a new one.
- **Asking first.** `GET polls/targets` answers `{ meeting: { possible, reason?, committee? } }`, where
  `committee` is the name of the committee the date would be entered for. The reason is
  `forbidden` (a guest), `no_committee` (no committee holds the room), `not_member` or `module_off`
  (the calendar is off). Outside the room it answers 403, and 503 `unavailable` where it cannot be found
  out.
- **Creating.** `POST polls` takes `action` in place of `answers`:
  `{ kind: 'meeting', title, place?, minutes, starts }`, with a title of up to 200 characters, a place
  of up to 200, a length of 1 to 1440 minutes and 2 to 20 start times with an offset or `Z`. No meeting
  ends after 31.12.9999. The server writes the answers from the start times as German time, the earliest
  first. `endsAt` is required (400 `invalid_end` without it) and lies at least two minutes
  before the first start, else 400 `end_too_close`. The reasons above refuse it too, and nothing is sent.
- **The row.** The poll is sent first, then its row in `poll_action` and an audit entry are written
  together. Where that fails and the poll has no row, the poll is taken back with the creator's token and
  the answer is 503 `poll_taken_back`, which promises no repeat. Where the row is there all the same, from
  an earlier try of the same send or from a write whose answer was lost, the answer is success. Where the
  poll cannot be taken back, or its row cannot be looked for, the answer is 503 `action_failed` and the
  poll stays: without its row as an ordinary one. A repeat of the same send then writes the row or answers
  success. With a
  send id the poll is read back before its row is written. Where that read fails the answer is 503
  `chat_unavailable` and nothing is written or taken back: after a first try the poll then stands as an
  ordinary one, and a repeat writes its row.
- **After the end** a job of the web app looks once a minute. With at least two voters it enters the
  date that has the most votes, of tied dates the earlier one, and says in the room what happened. Where
  the message cannot be sent it is tried again every five minutes: for 24 hours from the first attempt,
  and at least an hour from when the outcome was kept.
- **On the card.** The answers about such a poll (result, vote, end) carry
  `action: { kind, title }` while it waits, then `{ kind, outcome, answerId?, day? }`. The outcome
  `not_entered` says no more than that nothing was entered. The card says above the vote buttons what will
  happen, what happened or why nothing was entered, and names no person. Once a winning answer is kept the
  event may stand in the calendar, as after a create whose answer was lost: for a calendar that is switched
  off or a room that has left the committee the card then asks to look and does not say that nothing was
  entered. Where the viewer's clock differs from the German one, the card says that the dates are in
  German time. An entered date links to its day
  in the calendar where the person's navigation has the calendar. After the end the card asks again each
  minute, at most ten times, while the entry is still to come.

## Files

| | Types |
|---|---|
| Shown in the chat | JPEG, PNG, GIF, WebP and AVIF pictures; MP4, WebM and QuickTime videos; MP3, M4A, Ogg, WebM and WAV sound |
| Download only | HEIC, PDF, plain text (`.txt`), Word, Excel and PowerPoint (`.docx`, `.xlsx`, `.pptx`), OpenDocument (`.odt`, `.ods`, `.odp`); pictures and videos sent as "File" |
| Refused | everything else, among it SVG, HTML and office documents with macros |

The type is read from the bytes of the file. The name counts only for plain text, office documents
and MP4. For WebM the page says whether it is sound or video. An MP4 file of a general brand, such as
`mp42` or `isom`, is sound when its name ends in `.m4a` or `.m4b` or the page says so, unless it has
a video track.

**Limits.**

- 20 MB per file.
- One message holds up to 20 photos and videos, or one other file, with up to 2000 characters of
  text.
- Per app process, three uploads of one person run at the same time, and 120 MB of announced uploads
  in all. While another customer has asked for an upload within the last 10 minutes, one customer
  gets no new upload that would take it past 78 MB of them; uploads already running go on. An upload
  that gets no place is answered `busy` with `Retry-After`.
- An upload ends with `upload_timeout` after 60 seconds without a byte, or after a time that follows
  from its announced length: 120 seconds, up to about 524 seconds for the largest.
- No daily amount per person is configured. To set one, add `media_upload_limits` (a list of
  `time_period` and `max_size`) to [`synapse/homeserver.yaml`](./synapse/homeserver.yaml) and rebuild
  the Synapse image. The upload route then answers `upload_limit`. The render tests of
  `synapse/test` and their golden files then have to be changed too.

**From upload to message.** `POST .../media` stores one file in the chat server and answers with a
receipt: signed, bound to the room and the person, valid for 60 minutes. `POST .../files` builds one
message from receipts only, so the server takes no file address from the page. Sync and history
list the files of a message without their addresses. `DELETE .../media` removes uploads that were
not sent. It refuses, and removes nothing, when a receipt has expired (`upload_expired`), the person
is no member of the room any more (`forbidden`), the room is archived (`room_archived`) or a message
of the person in the room holds one of the files (`file_sent`).

**In Matrix.** A message with one file has the standard form. A message with several files carries
the standard fields of the first one and all of them under `org.gremion.message.files`
(`{ text, items }`). Another Matrix client shows the first file, with the text and every file name.

**Download.** The address `.../messages/[eventId]/files/[index]` names a message and the place of the
file in it. Each request checks sign-in, membership and the message. The answer is always an
attachment, with `nosniff` and a sandboxing Content-Security-Policy, and a type outside a fixed list
goes out as `application/octet-stream`. One byte range is answered with 206, which video players use, a
range outside the file with 416.

**Service mode.** A call to the leaf has 5 seconds, and a file travels in it as base64. That is too
short for large files.

## Sending again

A text, a message of files and a new poll can be sent again after a lost answer and stand in the room
once. The page makes a send id for each of them and keeps it while the same content is tried again. The
server makes a key of the send id and the content and stores it in the event (`org.gremion.send_id`).
The page says which request is the first try of a send id (`firstTry`): that one is sent at once, because
nothing in the room can carry a new key. Before any other send with a send id, the server reads the
sender's newest events of that kind in the room, and a repeat answers with the first one. A message of
files is looked up on every try. The key is in the event, so it outlives a new chat token, a restart and a
change of the app process. A request without a send id is sent as it is: the same text or poll sent twice
stands twice.

The page says that no answer came and keeps the text in the field, or the poll in its dialog. It gives up
waiting for a text or a poll after 30 seconds. When a later try is refused, the page still says that the text
or the poll may be in the room.

Limits:

- The page holds the send id in memory. After a reload, after the field or the dialog was emptied, after
  another text or poll was sent, or in another room, the same words are a new message. A field emptied or
  changed while its text is still on the way counts only two minutes after the answer was lost: the same
  words standing there again before that keep the send id, also when they are sent later.
- A key is found for at least 65 minutes. The read ends at the first page of 100 events that reaches
  back that far, so a later repeat can stand a second time.
- A repeat of a text or a poll, and every message of files, is not sent for a person with more than 1,000
  messages (or polls) in one room within those 65 minutes, or whenever the earlier events cannot be read.
- Two sends of one key that run at the same time become one only under one chat token. Under two tokens,
  as with two app processes or a token that was renewed in between, both can be posted.
- A deleted first message or poll is not recognised: the repeat can be posted again. A poll with an
  action is read back before its row is written: where the chat server answers the repeat with the
  deleted poll, the answer is 409 `poll_deleted`, nothing is written and a new poll needs a new send id.
- For a poll with an action the key also covers the title and the place, which are not in the event, so
  another one is a new poll. A repeat writes no second row. Of two tries of one key that run at the same
  time, one that cannot write its row and looks for it before the other has written it still takes the
  poll back. The other one can then answer success, a row is left for a poll that was taken back, and the
  job closes it without a word.
- A repeat is checked like a first try. It can therefore be refused although the first send made the
  poll: with `invalid_end` when the end date has passed; and for a poll with an action with `forbidden`
  (outside the room, or a guest), `no_committee`, `not_member`, `module_off` or 503 `unavailable`. The
  poll and its row stay as they are.
- A repeat of a text or a poll, and every message of files, costs a read of the room before it: up to ten
  pages of 100 events.
- An app of an earlier release ignores the send id of a text or a poll, and a messages service of an earlier
  release that of a poll. For a text, such a service may read the room before the first try as well.

## Migrations

None for the module's own data (`database: null`). The Synapse database is created by the
initdb script `synapse/postgres-init/10-synapse-db.sh` on the first start of
`messaging-postgres`: a `synapse` role without superuser and a `synapse` database with `C`
collation. It aborts the first initialisation when `SYNAPSE_DB_PASSWORD` is empty. At every
Synapse start `db-preflight.py` checks the collation and the PostgreSQL major version.

## Configuration

Kernel app and leaf:

| Variable | Meaning |
|---|---|
| `MESSAGES_BACKEND` | `inprocess` (default) or `service`; any other value is refused. |
| `MESSAGES_SERVICE_URL`, `INTERNAL_MESSAGES_SECRET` | Leaf base URL and shared secret (`x-internal-auth`). |
| `MATRIX_URL` | Internal homeserver URL; the leaf warns and falls back to `http://matrix:8008` when unset. |
| `MATRIX_PUBLIC_URL` | Browser-facing homeserver URL. |
| `SYNAPSE_SERVER_NAME`, `SYNAPSE_ADMIN_TOKEN`, `SYNAPSE_ADMIN_BOT_USER_ID` | Homeserver name, admin access token, id of the room-administration bot. |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Credentials for LiveKit join tokens. Required secret: the leaf refuses to boot when `LIVEKIT_API_SECRET` or `SYNAPSE_ADMIN_TOKEN` is unset or blank. |
| `ELEMENT_CALL_INTERNAL_URL`, `PUBLIC_ELEMENT_CALL_URL` | Element Call, internal and browser-facing. |
| `INTERNAL_PUSH_SECRET`, `GOOGLE_SERVICE_ACCOUNT_JSON` | Push endpoint secret; Firebase Cloud Messaging service account. |
| `AUTH_SECRET`, `PUBLIC_BASE_URL`, `PORT` | Session secret, public base URL, leaf listen port. |

Synapse container (`docker-compose.yml`, service `matrix`): `SYNAPSE_SERVER_NAME` and
`MATRIX_PUBLIC_URL` (both derived from `PLATFORM_DOMAIN`), `SYNAPSE_DB_*`,
`SYNAPSE_KEYCLOAK_ISSUER_URL`, `SYNAPSE_KEYCLOAK_FETCH_URL`, `SYNAPSE_OIDC_CLIENT_SECRET`,
`SYNAPSE_REGISTRATION_SHARED_SECRET` (only rendered in a bootstrap boot),
`SYNAPSE_ADMIN_BOT_USER_ID`, `SYNAPSE_BOOTSTRAP_MODE`, `SYNAPSE_KC_MAX`, `SYNAPSE_JWT_LOGIN`.
The render step refuses a blank issuer and anything but PostgreSQL. `SYNAPSE_JWT_LOGIN` is
`on` (default) or `off`: with `off` the homeserver renders neither the JWT login nor the OIDC
provider, so no issuer is needed and the health check reads unhealthy while either login flow
is offered.

The module's PostgreSQL server is `messaging-postgres` and the homeserver is `matrix`, both
under the compose profile `messaging` (`MESSAGING_PG_USER`, `MESSAGING_PG_PASSWORD`,
`SYNAPSE_DB_PASSWORD`).

## External services

- Matrix/Synapse: built from this directory and started by the `messaging` profile.
- LiveKit and Element Call, for video: not defined in the compose files at the repository
  root; the operator supplies them.
- Keycloak, as the OpenID provider for Synapse.
- Firebase Cloud Messaging, only for push notifications.

## Enabling and disabling

- Build: included in the default build.
- Per customer: `--enable messaging` at creation (the catalogue id is the `module.json` id;
  the instance key below is the manifest id), or the panel's `enable_module` and
  `disable_module` requests ([runbooks/tenant-lifecycle.md](../../docs/runbooks/tenant-lifecycle.md)).
  The chat poll is part of this module and needs the `messaging` profile
  ([pilot/module-defaults.md](../../docs/pilot/module-defaults.md)).
- Instance setting: `config.modules.messages = false` answers `/messages` with the
  module-disabled page, `/api/messages` and `/api/video` with a bare 403, and drops both
  navigation entries.
- Leaf: `docker build -f modules/messaging/Dockerfile .` from the repository root. Synapse:
  `docker build modules/messaging/synapse` (the compose service builds it).

## Erasing a person

The name goes, the content stays. The erasure step (`app/lib/server/messages/erasure.ts`) switches
the chat account off without the chat server's erase flag, waits until the account has left its
rooms and then removes its picture and display name. Every step can be repeated. The answers of the
chat (`sender-names.ts`) show the neutral text of an erased person and a neutral sender id for a
sender whom the erasure reports know, whose sign-in account is gone or whose chat account is
switched off, and name no such voter. A sender whom the sign-in service gave no answer about, whom
the erasure reports cannot be read for, or who has no usable stored name while the chat account
cannot be read, is shown as unknown, with a second neutral id that is the same for all of them; the
routes therefore mark the caller's own messages before naming. What is kept is described in
[`docs/compliance.md`](../../docs/compliance.md) §1.2.

## Tests

- `pnpm --filter messages-service test` (unit, `test/`), `test:integration`, `typecheck`.
- Synapse image tests: `node --test modules/messaging/synapse/test/`; `scripts/check-synapse-stack.mjs`
  checks the stack wiring. `synapse/test/scratch-proof.sh` is a shell proof that needs a
  container runtime (not run for this README).
- Tests under `app/` sit next to the code and are not collected by the package's `test`
  script.

## Not established from the code

- Whether the Synapse tests under `synapse/test/` are run by CI was not checked.
- The exact set of Keycloak objects Synapse requires is created outside this directory.
