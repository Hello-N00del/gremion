<!-- i18n-sync: source=README.md sha256=43dd3208454bd4e61775846a3255e25ea6bdcba154f566a5b7f17d7b67502493 -->
[English](./README.md) | **Deutsch**

# publishing

Newsletter: Mailinglisten und Mitglieder, Newsletter-Entwürfe mit Empfänger:innen (Listen oder
Kernel-Gruppen), Vorschau, zeitgesteuerter und sofortiger Versand, Zustelldatensätze je
Empfänger:in, Abmeldelinks und ein Audit-Log. Entwürfe lassen sich in Collabora bearbeiten.
Status: **unterstützt** ([docs/modules.de.md](../../docs/modules.de.md)).

Das Modul ist als `newsletter` registriert, nicht als `publishing`.

| | |
|---|---|
| Verzeichnis / `module.json`-ID | `publishing` |
| Manifest-ID (Schlüssel in `config.modules`) | `newsletter` |
| Paket | `newsletter-service` |
| Navigationssegment | `/newsletter` (Mindestrolle: finance) |
| Leaf-Service | ja, lauscht auf `PORT` (Standard 8080); er ist das einzige Backend |

## Aufbau

| Pfad | Inhalt |
|---|---|
| `app/` | Die In-Process-Hälfte, die über `gremion-ui/src/` gelegt wird: Seiten unter `/newsletter`, API-Routen, der Service-Client hinter dem Backend-Port, Hilfsfunktion für die Collabora-Konvertierung, Manifest (`app/lib/modules/manifests/newsletter.ts`). |
| `src/` | Der Leaf: `http/`, `store/`, `tenant-store.ts`, `dispatch.ts` (Versandpipeline), `outbox.ts` und das Audit-Relay (`relay.ts`), `scheduler.ts`, `kernel-client.ts`. |
| `migrations/` | Leaf-Schema und das erzeugte `manifest.json`. |
| `scripts/` | `build-migration-manifest.mjs` (läuft als `prebuild`); `backfill.ts` (einmalige Kopie aus einem früheren SQLite-Store); `seed-sample-sqlite.mjs` (erzeugt dafür eine synthetische SQLite-Fixture). |
| `test/` | Unit- und Integrationstests des Leaf. |

## Routen und API-Oberfläche

Kernel-App (`app/routes/`):

| Route | Methoden |
|---|---|
| `/newsletter`, `/newsletter/new`, `/newsletter/[id]`, `/newsletter/[id]/preview`, `/newsletter/lists`, `/newsletter/lists/[id]`, `/newsletter/unsubscribe` | Seiten |
| `/api/newsletter` | GET, POST |
| `/api/newsletter/[id]` | GET, PATCH |
| `/api/newsletter/[id]/preview` | GET |
| `/api/newsletter/[id]/schedule`, `/api/newsletter/[id]/send-now` | POST |
| `/api/newsletter/[id]/wopi-token` | GET |
| `/api/newsletter/lists`, `.../lists/[id]`, `.../lists/[id]/members`, `.../members/[memberId]` | GET, POST; DELETE; GET, POST; DELETE |
| `/api/newsletter/unsubscribe` | POST |
| `/api/internal/newsletter/{render,resolve-group,send-mail}` | POST (Callbacks vom Leaf an den Kernel; außerhalb der Routenpräfixe des Moduls, daher funktionieren sie auch bei ausgeschaltetem Modul weiter) |

Leaf (`src/http/routes.ts`), Shared-Secret-Guard außer für `/healthz`: `/api/v1/lists` (und
`/:id`, `/:id/members`, `/:id/members/:memberId`), `/api/v1/newsletters` (`GET`, `POST`,
`/:id` GET und PATCH, `/:id/recipients` GET und PUT, `/:id/schedule` POST und DELETE, `/:id/send`,
`/:id/audit`), `POST /api/v1/unsubscribe`, `GET /api/v1/stats`, `GET /healthz/tenants`.

Ein Newsletter ist erst `sent`, wenn er allen Empfängern zugestellt wurde. Schlägt der Versand an
einen Empfänger fehl, bleibt dieser 15 Minuten lang reserviert. Ein Versand in dieser Zeit erreicht
die übrigen, endet mit `failed` und lässt sich wiederholen; danach erreicht er auch den Rest. Eine
Adresse, die der Mailserver dauerhaft ablehnt, hält den Newsletter deshalb auf `failed`. Ein
Versand, der 30 Minuten dauert, wird als `failed` aufgegeben und kann neu gestartet werden, während
der erste noch läuft. Keiner der beiden nennt ihn `sent`, solange der andere einen Empfänger
hält, dem er noch nicht zugestellt hat. Hat einer ihn als `sent` abgeschlossen, bleibt er `sent`,
außer der andere scheitert danach und jemand auf dessen Liste hat ihn nicht bekommen: Dann ist er
`failed` und lässt sich erneut versenden.

„Jetzt senden“ (`POST /:id/send`) reserviert den Newsletter, bevor es mit 202 antwortet. Wird er
bereits verschickt oder wurde er nach Eingang der Anfrage zurückgenommen oder verlegt, lautet die
Antwort 409, und niemand bekommt eine Mail. Nennt der Kernel nicht binnen 3 Sekunden eine brauchbare
Link-Basis, lautet die Antwort 503, und der Newsletter bleibt, wie er war.

Ein geplanter Newsletter lässt sich auf eine andere Zeit verlegen (`POST /:id/schedule`) oder zum
Entwurf zurücknehmen (`DELETE /:id/schedule`), bis der Versand beginnt; danach antworten beide mit 409. Der
Scheduler verschickt nur, was im Moment des Versandbeginns noch geplant und fällig ist. In der App
laufen beide über `POST /api/newsletter/[id]/schedule`, wobei `scheduled_at: null` den Newsletter
zurücknimmt, mit denselben Rechten wie das Planen.

Die App wartet 5 Sekunden auf den Dienst. Wird ein Versand, eine neue Zeit oder ein Zurücknehmen nicht
in dieser Zeit beantwortet, kann es trotzdem noch geschehen: Die App antwortet 503 mit
`outcome_unknown: true`, und die Seite sagt, dass der Ausgang nicht bekannt ist und dass man sie vor
einer Wiederholung neu laden und Status und Termin prüfen soll.

## Migrationen

Je Mandant eine Datenbank (`newsletter_<slug>`, dazu eine Kontrolldatenbank
`newsletter_control` mit dem Mandantenkatalog), angelegt vom Tenant-Store des Leaf.
`migrations/001_init.sql` legt `mailing_lists`, `mailing_list_members`, `newsletters`,
`newsletter_recipients`, `unsubscribes`, `send_tokens`, `newsletter_audit`, `deliveries` und
`outbox` an. Der Leaf prüft jede Datei gegen `migrations/manifest.json`.

Wird das Modul für einen Mandanten deaktiviert, wird die Datenbank mit `pg_dump`
exportiert (Aufbewahrungsprofil `rp-nws-module-data`), unter Auslassung von
`public.unsubscribes.token` und `public.send_tokens.token` (`module.json`).

## Konfiguration

| Variable | Verwendet von | Bedeutung |
|---|---|---|
| `NEWSLETTER_BACKEND` | Kernel-App | `service` (Standard) ist der einzige gültige Wert; jeder andere Wert führt zu einem Auflösungsfehler. |
| `NEWSLETTER_SERVICE_URL` | Kernel-App | Basis-URL des Leaf. |
| `INTERNAL_NEWSLETTER_SECRET` | beide | Shared Secret in `x-internal-auth`. |
| `NEWSLETTER_PG_URL` | Leaf | PostgreSQL-Server des Moduls; Pflicht, kein Standardwert. |
| `NATS_URL` | Kernel-App | Startet den Audit-Consumer der App am Bus. Der Leaf liest die Variable nicht. |
| `KERNEL_BASE_URL` | Leaf | Basis-URL des Kernels für die Callbacks render, resolve-group, send-mail, link-base und Audit-Relay. |
| `PUBLIC_BASE_URL`, `ORIGIN` | Leaf, App | Öffentliche Basis-URL. Der Leaf protokolliert sie nur beim Start: die Basis der Links in einer Mail (der Abmelde-Link) ist der eigene Host des sendenden Mandanten, den der Leaf bei jedem Versand beim Kernel erfragt (`GET /api/internal/newsletter/link-base`). |
| `NEWSLETTER_ALLOW_LOOPBACK_LINKS` | Leaf | Erlaubt Loopback-Basen für Links (Entwicklung). |
| `NEWSLETTER_SCHEDULER_ENABLED`, `SCHEDULER_ENABLED` | Leaf | Schalten den Versand-Scheduler; die modulspezifische Variable hat Vorrang, wenn sie nicht leer ist. |
| `COLLABORA_INTERNAL_URL` | App | Interne Collabora-URL für die Konvertierung von Entwürfen. |
| `SHUTDOWN_TIMEOUT_MS`, `PORT`, `TRACE_EXPORTER` | Leaf, App | Zeitlimit beim Herunterfahren, Listen-Port, Tracing. |

Der PostgreSQL-Server des Moduls ist `newsletter-postgres` unter dem Compose-Profil
`newsletter` (`NEWSLETTER_PG_USER`, `NEWSLETTER_PG_PASSWORD`).

## Externe Dienste

- Der PostgreSQL-Server des Moduls.
- SMTP, erreicht über den Send-Mail-Callback des Kernels; das Modul hält keine
  Mail-Zugangsdaten. Die Systemmails des Kernels (Passwort-Reset, Benachrichtigungen)
  laufen nicht über dieses Modul.
- Collabora, für die Bearbeitung und Konvertierung von Entwürfen.

## Aktivieren und Deaktivieren

- Build: im Standard-Build enthalten.
- Je Kunde: `--enable publishing` bei der Anlage (die Katalog-ID ist die ID aus
  `module.json`) oder die Panel-Anfragen `enable_module` und `disable_module`
  ([runbooks/tenant-lifecycle.md](../../docs/runbooks/tenant-lifecycle.md) (englisch)).
- Instanzeinstellung: `config.modules.newsletter = false` sperrt die Newsletter-Seiten und
  `/api/newsletter`, entfernt den Navigationseintrag und lässt den Demo-Seed das Modul
  überspringen.
- Leaf: `docker build -f modules/publishing/Dockerfile .` aus dem Repository-Root.

## Tests

- `pnpm --filter newsletter-service test` (Unit, `test/`), `typecheck`, `typecheck:tests`.
- `pnpm --filter newsletter-service test:integration`: benötigt ein Wegwerf-PostgreSQL über
  `NEWSLETTER_TEST_PG_URL`.
- Tests unter `app/` liegen neben dem Code und werden vom `test`-Skript des Pakets nicht
  eingesammelt.

## Nicht aus dem Code belegt

- Welche der Variablen `PUBLIC_BASE_URL` und `ORIGIN` jede Hälfte liest, wurde aus einer
  Suche nach Zugriffen auf Umgebungsvariablen übernommen, nicht aus einer vollständigen
  Nachverfolgung.
