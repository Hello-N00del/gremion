**English** | [Deutsch](./README.de.md)

# calendar

Events and event types with recurrence, per-committee calendar settings, a public flag for
portal display, and automations that create events (holiday sync, Helios ballots, protocol
minutes). Events are pushed to CalDAV, and change events are delivered to the app's
audit log over HTTP from a transactional outbox. Status: **supported** ([docs/modules.md](../../docs/modules.md)).

| | |
|---|---|
| Directory / `module.json` id | `calendar` |
| Manifest id (`config.modules` key) | `calendar` |
| Package | `calendar-service` |
| Navigation segment | `/calendar` (minimum role: guest) |
| Leaf service | yes, listens on `PORT` (default 8080) |

## Layout

| Path | Contents |
|---|---|
| `app/` | The in-process half, overlaid onto `gremion-ui/src/`: pages, API routes, calendar components, CalDAV client and sync, notification scheduler, audit consumer, backend port, manifest, seeder. |
| `src/` | The leaf service: `http/`, `store/`, `tenant-store.ts`, `caldav/`, `outbox.ts` and the audit relay (`relay.ts`), `scheduler.ts`. |
| `migrations/` | Leaf schema and the generated `manifest.json`. |
| `scripts/` | `build-migration-manifest.mjs` (runs as `prebuild`), `backfill.ts`, a one-shot copy of calendar rows from a kernel tenant database into the tenant's lifecycle database (verify-only mode available), and `move-to-lifecycle-db.mjs`, the operator script that moves an earlier `calendar_<slug>` database into the lifecycle database. |
| `test/` | Leaf unit and integration tests. |

## Who sees a date

A signed-in person sees an event when one of these holds: it names no committee; at least one of its
committees is open to all members (guests see these dates too), has the person on its roster, or the
person is a council or IT administrator; the event is marked public (`isPublic`, which puts it into the
shared calendar); an election entered it (`source` is `helios`); or the person made it. So the dates of a
committee that is not public are seen by its roster and the administrators, except the dates an election
enters: everybody signed in sees those, guests too, because people outside the committee may be entitled
to vote. Only the election automation sets that source, and such a date is read-only and not marked public.
A date of the type "Wahl" that a person enters by hand follows the committee's rule. An event of an open
and a closed committee is shown to everybody signed in. The app applies this on every way an event leaves it
([`event-visibility.ts`](./app/lib/server/calendar/event-visibility.ts)): the event API, the invite page
and its `.ics`, the dashboard, the command palette and the handover section. The leaf service answers the
app, not people, and does not filter. A handover section is refused as a whole to an actor who may not
see the dates of one of its units; a committee that no longer exists is no reason to refuse it. Only events marked public are pushed to CalDAV. The event form has no control for that mark;
it is set over the API, by a member of one of the event's committees or an administrator.

A failed look-up never shows more. When the committees cannot be read, every committee counts as not
public; when the memberships cannot be read, the person counts as on no roster. For an event left out for
that reason the event API and the invite page answer "try again" (503), not "not found". The event list,
the calendar page and the dashboard say that dates may be missing whenever a look-up fails, whatever the
period shown holds; they do not say it to an administrator, who needs no look-up. The dashboard also says
it when the calendar cannot be read at all; a calendar that is switched off shows nothing there. When the
memberships cannot be read, changing or deleting an event answers 503 too, except for administrators and
for a date an election entered, which answers "read-only" as always.

## Routes and API surface

Kernel app (`app/routes/`):

| Route | Methods |
|---|---|
| `/calendar`, `/calendar/invite/[uid]` | pages |
| `/api/calendar/events` | GET, POST |
| `/api/calendar/events/[id]` | GET, PATCH, DELETE |
| `/api/calendar/event-types`, `/api/calendar/event-types/[id]` | GET, POST; DELETE |
| `/api/calendar/settings/shared` | GET, PATCH |
| `/api/calendar/settings/committees/[id]` | GET, PATCH |
| `/api/calendar/automations/holidays/sync` | POST |
| `/api/calendar/automations/helios` | POST |
| `/api/calendar/automations/minutes`, `.../minutes/confirm` | POST |
| `/api/calendar/automations/minutes/protocol/[id]` | GET, POST |

**Dates from published minutes.** Publishing a protocol writes nothing to the calendar. Its page
offers the dates found in the text and the due dates of open tasks, to a council admin or a voting
member of the body. Only the dates that person confirms are written, with the title and place they
leave; times are read as Europe/Berlin. The entries are dates of the body ([who sees a date](#who-sees-a-date)).
Before writing, the app looks each date up and skips one that is already there. This is a check in
the app, not a unique constraint in the database. Existing events are not changed. The earliest 50
dates are offered, and the page says when there are more.

What is understood in the text:

- Dates in digits: `16.06.2027`, `15. 06. 2027` (blanks need a four-digit year), `16.06.27`,
  `16/06/2027`, `16-06-2027`. Both separators are the same. Month names are not read.
- A time directly after the date, on the same line: `18:00`, `18.00 Uhr`, `18 Uhr`, `um 18 Uhr`,
  `(18:00)`, `at 18:00`, `18:00h`. A time written with a dot or as a bare hour needs `Uhr`. A lower-case
  `h` counts as `Uhr` only behind a time with a colon, so `3h` is not a time and `H 3` stays a place.
  `s.t.` is accepted, and so is `morgens`, `vormittags` or `in the morning` behind the time.
- With an end, which becomes the end of the event: `von 18:00 bis 20:00 Uhr`, `18-20 Uhr`,
  `18:00 - 20:00 Uhr`, `from 18:00 to 20:00`, `18:00 until 20:00`, and `18:00-20` where the phrase ends
  behind it. Without one a timed event lasts one hour.
- The rest of a `Nächstes Treffen: <date> <time>` line is offered as the place, unless it names
  another date.

A row is not preselected, and says why, when:

- text after the date looks like a time but is not understood (for example `18 Uhr c.t.`,
  `um halb 7`, `6 pm`, `18:00 oder 19:00`, `18.00-20.00`, `3h`), when the end of a time is not
  understood (`18:00 bis etwa 20:00`, `18:00 bis Mitternacht`, `18:00-20 Raum 2`, an end on another
  day), or when a time is one that the change to or from summer time skips or repeats. The date is then offered as all day, without a
  place. Such a row is kept beside a timed one of the same day; a date without any time is not.
- a part of the day after noon, or the night, stands directly behind the time or its end (`6 Uhr abends`,
  `from 6:00 to 8 pm`), or directly before the date of a time before 12 (`Mittwochabend, 16.06.2027 um
  6 Uhr`). The hour is not worked out. The date is offered as above.
- several dates follow each other and only the last has a time (`16.06.2027 und 23.06.2027 um 18 Uhr`):
  the earlier ones are marked and offered as all day.
- a number in running text with a two-digit year and a one-digit day or month (`1.2.27`) has no
  time, as it may be a version number.

Known limits, which are not marked. What is not read stays in the place on a `Nächstes Treffen` line:

- A dotted time that is not on a quarter hour and has no `Uhr` (`18.20`, `18.10-19.40`) looks like a room
  number.
- Behind an understood time, only what follows it directly is checked. An end or a part of the day
  further on (`18:00 Uhr, Raum 2 bis 20:00 Uhr`, `6 Uhr in Raum 2, abends`) is not noticed.
- A bare `Abend` behind the time (`6 Uhr Abend`) may be a title, such as `Abend der offenen Tür`.

Leaf (`src/http/routes.ts`), shared-secret guard except `/healthz`:

`/api/v1/events` (GET, POST), `/api/v1/events/:id` (GET, PATCH, DELETE),
`/api/v1/events/by-external/:source/:externalId` (GET, DELETE), `/api/v1/event-types` (GET,
POST), `/api/v1/event-types/:id` (GET, DELETE), `/api/v1/committee-settings/:committeeId`
(GET, PUT), `GET /api/v1/caldav/failed`, and `GET /healthz/tenants`.

## Migrations

A tenant's calendar is the database the module lifecycle owns, `t_<tenant uuid as 32 hex>__calendar`.
`enableModule` creates it, runs `migrations/*.sql` in order (the one runner of `@gremion/tenant-store`,
which verifies each file's SHA-256 against `migrations/manifest.json`) and grants the module's app role
`m_calendar_app` its DML. The leaf never creates or migrates a tenant database: it opens this one as
`m_calendar_app` (`GREMION_CALENDAR_PG_URL`, the database name replaced per tenant) behind the schema gate.
A database that is missing or blocked (the module is switched off) answers `404 tenant_not_provisioned`; one
that is behind the migrations answers `503 schema_not_current`. The control database `calendar_control`
(created with the admin `CALENDAR_PG_URL`) holds only the tenant catalogue: it binds each tenant id to one
slug and lists the tenants the CalDAV drain and the outbox relay walk. Earlier releases kept each tenant in
`calendar_<slug>`; `scripts/move-to-lifecycle-db.mjs` moves such a database once (dry run first; see
`docs/ops/pilot-services.md`).

| File | Content |
|---|---|
| `001_init.sql` | `event_types`, `calendar_events`, `event_recurrence`, `event_committees`, `committee_calendar_settings`, `caldav_sync_queue`, `calendar_audit`, `outbox` |
| `002_add_is_public.sql` | `is_public` flag on `calendar_events` |
| `003_holiday_unique.sql` | partial unique index on holiday events by `(source, external_id)` |

Disabling the module for a tenant exports the database with `pg_dump` under the retention
profile `rp-cal-module-data` (`module.json`).

## Configuration

| Variable | Used by | Meaning |
|---|---|---|
| `CALENDAR_BACKEND` | kernel app | `inprocess` (default) or `service`. |
| `CALENDAR_SERVICE_URL` | kernel app | Base URL of the leaf when the backend is `service`. |
| `INTERNAL_CALENDAR_SECRET` | both | Shared secret in `x-internal-auth`. |
| `CALENDAR_PG_URL` | leaf | PostgreSQL server of the module as its admin, for the catalogue database `calendar_control` only; required, no default. |
| `GREMION_CALENDAR_PG_URL` | leaf | PostgreSQL server of the module as the module's app role `m_calendar_app`; the database name is replaced per tenant (`t_<hex32>__calendar`). Required, no default. |
| `NATS_URL` | kernel app | Starts the app's audit consumer on the bus. The leaf does not read it. |
| `KERNEL_BASE_URL` | leaf | Kernel base URL the audit relay posts the outbox rows to; unset, the rows wait in the outbox. |
| `NEXTCLOUD_URL`, `NEXTCLOUD_ADMIN_USER`, `NEXTCLOUD_ADMIN_PASSWORD` | both | CalDAV push target and credentials. |
| `CALDAV_SHARED_CALENDAR`, `CALDAV_SHARED_USER`, `CALDAV_TENANT_CALENDARS`, `CALDAV_CALENDAR_TEMPLATE` | both | Which CalDAV calendar receives which events. |
| `CALENDAR_SCHEDULER_ENABLED`, `SCHEDULER_ENABLED` | leaf | Switch the 30-second CalDAV drain. A non-empty `CALENDAR_SCHEDULER_ENABLED` wins over the shared `SCHEDULER_ENABLED`; only the exact string `false` disables; default on. |
| `SHUTDOWN_TIMEOUT_MS` | leaf | Graceful shutdown limit. |
| `PORT`, `TRACE_EXPORTER` | leaf, app | Listen port; tracing exporter. |

The module's PostgreSQL server is `calendar-postgres` under the compose profile `calendar`
(`CALENDAR_PG_USER`, `CALENDAR_PG_PASSWORD`; the app role's password is `CALENDAR_APP_PASSWORD`).

## External services

- Nextcloud, for CalDAV.
- The module's PostgreSQL server.

## Enabling and disabling

- Build: included in the default build.
- Per customer: `--enable calendar` at creation, or the panel's `enable_module` and
  `disable_module` requests ([runbooks/tenant-lifecycle.md](../../docs/runbooks/tenant-lifecycle.md)).
- Instance setting: `config.modules.calendar = false` answers `/calendar` and
  `/api/calendar` with the module-disabled surface.
- Leaf: `docker build -f modules/calendar/Dockerfile .` from the repository root.

## Tests

- `pnpm --filter calendar-service test` (unit, `test/`), `typecheck`, `typecheck:tests`.
- `pnpm --filter calendar-service test:integration`: needs a throwaway PostgreSQL via
  `CALENDAR_TEST_PG_URL` (see `vitest.integration.config.ts` and the guard in `test/`).
- Tests under `app/` sit next to the code and are not collected by the package's `test`
  script.

## Not established from the code

- Which of the variables listed as "both" the kernel app (as opposed to the leaf) reads for
  the in-process CalDAV client was taken from a search for environment reads, not from a
  full trace of both halves.
