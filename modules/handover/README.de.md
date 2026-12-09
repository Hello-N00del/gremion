<!-- i18n-sync: source=README.md sha256=41a60a7532b82b88e256e6019d2a4025fe25b39b41776814debcc6c0769c6f12 -->
[English](./README.md) | **Deutsch**

# handover

Übergabe der Unterlagen einer Organisation an ihre Nachfolger:innen: Übergabestränge je Amt, ein
Übergabe-Ereignis mit Unterzeichnenden und ein versiegelter Schnappschuss dessen, was übergeben
wurde. Status: **gebaut, Opt-in; vom Betreiber je Kunde aktiviert** ([docs/modules.de.md](../../docs/modules.de.md)). Dieses
Verzeichnis enthält den Leaf-Service, seine Datenbank, seine Plattform-Deklaration und die App-Hälfte (`app/`). Die Routen des Leafs
für Stränge, Playbook, Ereignisse und Schnappschüsse sind umgesetzt; die App hat die Routen für Stränge, Ereignisse und Schnappschüsse und die Bildschirme für die Strangliste, die Strangseite (das Playbook und seine versiegelten Schnappschüsse), die Verwaltungsseite, den Start einer Übergabe, die Benennung der Unterzeichnenden, die Übergabe selbst (Prüfliste, Lücken, Schritte, Fragen, Unterschrift), den versiegelten Schnappschuss mit seinem PDF und die Übersicht zum Amtszeitende. Ein Kunde startet ohne das Modul, und der Betreiber aktiviert es je Kunde.

| | |
|---|---|
| Verzeichnis / `module.json`-ID | `handover` |
| Manifest-ID (Schlüssel in `config.modules`) | `handover` (standardmäßig aus; bei der Anlage nicht wählbar, von einem Gremium nicht schaltbar) |
| Paket | `handover-service` |
| Leaf-Service | startet, prüft den Zugriff und beantwortet `/healthz`; unter `/api/v1` bedient er Stränge (Bindungen, Auswahl der Beiträge, Playbook), Ereignisse (Zustände, Unterzeichnende, Lücken, Schritte, Fragen, die gespeicherten Beiträge der Module), versiegelte Schnappschüsse mit Schwärzung sowie die Datensätze und die Löschung einer Person |

## Aufbau

| Pfad | Inhalt |
|---|---|
| `src/` | Der Leaf-Service: `app.ts` (der eine Aufbaupfad), `http/` (Router, Guard, Server, je Bereich eine Routen-Datei), `store/` (die Nahtstelle zur Mandantendatenbank und je Bereich eine Store-Datei, `people.ts` für die Löschung einer Person). |
| `app/` | Die Prozess-Hälfte, die das Zwischen-Overlay nach `gremion-ui/src` legt: das Manifest, `lib/server/handover/` (der Zuschnitt, wer welchen Strang sieht, in `access.ts`; der Client des Leafs in `backend/http.ts` und `backend/tracks-client.ts`; die Regeln, wer was mit Strängen tun darf, in `tracks-service.ts`; für Ereignisse die Rollentabelle in `roles.ts`, der Client in `backend/events-client.ts`, die Unterschrift mit Step-up in `signing.ts`, der wiederholbare Abschluss mit seinem Audit-Eintrag in `finish.ts` und `audit.ts`, die Beiträge der Module in `contributions.ts`, die Übergabevorschläge in `proposal.ts` und der Löschhaken in `erasure.ts`; die Loads und Formularaktionen der Ereignis-Seiten in `event-screens.ts` und `screen-actions.ts`; das PDF in `pdf.ts` und der Markdown-Export in `export.ts`), `lib/handover/` (Wertebereiche, Datumsformat, die Form des versiegelten Dokuments), `lib/components/handover/` (Strangliste, Playbook-Abschnitt samt Editor, die Auswahlfelder der Verwaltung und die Teile der Ereignis-Seite: Prüfliste, Schritte, Unterzeichnende, Fragen, Beiträge, Schnappschuss und Übersicht zum Amtszeitende), die Strang-Routen unter `routes/api/handover/tracks`, die Ereignis- und Schnappschuss-Routen unter `routes/api/handover/events` und `routes/api/handover/snapshots`, die Seiten `/handover` (Strangliste, mit dem Hinweis auf anstehende Amtswechsel für Admins), `/handover/tracks/[id]` (Playbook und Schnappschüsse), `/handover/admin`, `/handover/events/new` (Start), `/handover/events/[id]` (die Übergabe), `/handover/events/[id]/signatories` (Benennung), `/handover/snapshots/[id]` (der versiegelte Schnappschuss), `/handover/snapshots/[id]/pdf` (sein PDF-Download) und `/handover/term` (Übersicht zum Amtszeitende). Ihre Texte sind die `handover.*`-Schlüssel des Nachrichtenkatalogs. |
| `migrations/` | Leaf-Schema, die Versiegelungs-Migration und die erzeugte `manifest.json`. |
| `scripts/build-migration-manifest.mjs` | Schreibt `migrations/manifest.json` (SHA-256 je Migration); läuft als `prebuild`. |
| `Dockerfile` | Image des Leafs; der Build-Kontext ist die Wurzel des Repositorys. Kopiert werden nur `package.json`, `migrations`, `src` und `scripts` dieses Moduls. |
| `test/` | Unit-Tests, Integrationstests gegen eine Wegwerf-PostgreSQL, ein Bundle-Smoke-Test. |

## Was `module.json` deklariert

Schema-Version 1, Runtime-Version `1.0.0`. Das Modul hat eine eigene Datenbank auf dem
PostgreSQL-Dienst `handover-postgres` (Migrationen in `migrations/`) und einen Export (`pg_dump`,
Aufbewahrungsprofil `rp-hnd-record`, ein RC-HND-*-Profil des Aufbewahrungskatalogs). Keine
zeitgesteuerten Jobs, kein Plattform-Server. Eine Datenbank je Kunde, `t_<hex32>__handover`: Das
Aktivieren des Moduls legt sie an und wendet `migrations/` über `runMigrations` aus
`@gremion/tenant-store` an; der Leaf öffnet sie nur, legt nichts an, migriert nicht und verbindet sich
als App-Rolle `m_handover_app` des Moduls.

## Datenbank

`001_init.sql` legt die zehn operativen Tabellen an: `handover_track`, `handover_track_binding`,
`handover_track_module`, `handover_section`, `handover_event`, `handover_event_signatory`,
`handover_event_gap`, `handover_event_step`, `handover_event_question` und
`handover_event_contribution`. Kennungen aus dem Kernel (Nutzer, Rollen, Organisationseinheiten)
stehen als einfaches `uuid` oder `text` ohne Fremdschlüssel, weil diese Datenbankgrenzen
überschreiten würden. Eine Person hat je Strang höchstens ein offenes Ereignis (partieller
Unique-Index).

`002_snapshot_immutability.sql` legt die drei Schnappschuss-Tabellen `handover_snapshot`,
`handover_snapshot_value` und `handover_snapshot_redaction` an und versiegelt sie in derselben Datei,
sodass keine von ihnen je unversiegelt existiert. Ein Trigger verweigert jedes UPDATE und DELETE,
sofern die verbundene Rolle nicht Eigentümerin der Tabelle ist (die Rolle, die die Migrationen
ausgeführt hat), und verweigert ein DELETE auf `handover_snapshot` für alle. Drei
`SECURITY DEFINER`-Funktionen sind der einzige Weg, eine versiegelte Zeile zu ändern, jede tut genau
eine Sache: `handover_finalize_snapshot` setzt den Audit-Anker einmalig, `handover_redact_value`
entfernt Wert und Salt eines Feldes und protokolliert die Schwärzung,
`handover_pseudonymise_redaction_actor` ersetzt eine Nutzerkennung im Schwärzungsprotokoll. Auch
Einfügungen sind so geschützt: Eine Schnappschuss-Zeile wird ohne Audit-Anker eingefügt, ein
abgeschlossener Schnappschuss nimmt keine weiteren Werte auf, und eine Schwärzungs-Zeile entsteht nur
durch `handover_redact_value`. Keine
Sitzungsvariable und keine Einstellung schaltet den Schutz ab. Der Schutz ist der Trigger und nicht
die Rechte, weil der Lebenszyklus der App-Rolle nach jedem Migrationslauf UPDATE und DELETE auf allen
Tabellen wieder gewährt. Die Datei gewährt die drei Funktionen an `m_handover_app`; diese Rolle muss
also existieren, wenn sie läuft: Der Lebenszyklus legt sie zuvor an, und eine auf anderem Weg
migrierte Datenbank muss sie vorher anlegen (sonst schlägt die Migration laut fehl).

Ein Schema-Gate prüft die angewendeten Dateien gegen `migrations/manifest.json`, bevor die Datenbank
eines Kunden benutzt wird; der Leaf antwortet mit `404 tenant_not_provisioned` für einen Kunden ohne
solche Datenbank und mit `503 schema_not_current`, solange sie zurückliegt.

## Konfiguration

| Variable | Verwendet von | Bedeutung |
|---|---|---|
| `HANDOVER_SERVICE_URL` | Kernel-App | Basis-URL des Leafs; die Env-Vorlage der App zeigt auf den Leaf derselben Farbe. |
| `INTERNAL_HANDOVER_SECRET` | beide | Gemeinsames Geheimnis im Header `x-internal-auth`. Nicht gesetzt: der Leaf startet, und jede geschützte Route antwortet mit 403. |
| `GREMION_HANDOVER_PG_URL` | Leaf | PostgreSQL-Server des Moduls als App-Rolle des Moduls; der Datenbankname wird je Mandant ersetzt. Erforderlich, es gibt keinen Standardwert; ohne sie startet der Leaf nicht. |
| `HANDOVER_APP_PASSWORD` | Leaf | Das Passwort von `m_handover_app`; `gremion-init-secrets` übernimmt es aus der Datei, aus der der Modul-Lebenszyklus die Rolle setzt, sodass URL und Rolle nicht auseinanderlaufen. |
| `PORT` | Leaf | Listen-Port, Standard 8080. |
| `HANDOVER_PG_USER`, `HANDOVER_PG_PASSWORD` | Compose | Superuser des Dienstes `handover-postgres` (Profil `handover`). Das Passwort hat keinen Standardwert. |

Der PostgreSQL-Server des Moduls ist der Dienst `handover-postgres` und der Leaf ist `handover-service`, beide
unter dem Compose-Profil `handover`, das ein Pilot-Host aus `infra/host/module-profiles.json` rendert.

## Tests

`pnpm --filter handover-service test` führt die Unit-Tests aus. Die Integrationstests brauchen eine
Wegwerf-PostgreSQL auf einem anderen Port als 5432 und die Variable `HANDOVER_TEST_PG_URL`; ohne sie
schlägt der Lauf fehl, statt zu überspringen. `pnpm --filter handover-service test:bundle` baut das
Bundle und startet es. Die Lifecycle-Suite (`test/lifecycle.integration.test.ts`) führt auch `disableModule` aus, dessen
Export `pg_dump` im Scratch-Container braucht: sie nimmt den Container aus `HANDOVER_TEST_PG_CONTAINER` oder den,
der den Port von `HANDOVER_TEST_PG_URL` veröffentlicht, und schlägt fehl, wenn sie keinen findet.

## Aktivierung und Nachweis

Ein Kunde startet ohne das Modul, und beim Anlegen eines Kunden lässt es sich nicht ankreuzen; der Betreiber stellt
für den Kunden die Panel-Anfrage `enable_module`, in der Reihenfolge von
[docs/runbooks/handover-enable.md](../../docs/runbooks/handover-enable.md) (Release und Compose-Profil,
Isolationsnachweis, die Anfrage mit ihrer DPIA-Entscheidung, der Reconciler, die End-to-End-Spec gegen das laufende
System und die Fragen an die Rechtsberatung, die vor der ersten echten Übergabe geklärt werden).

Was es belegt, und wo:

| Nachweis | Wo |
|---|---|
| Der Aktivierungsweg auf dem echten Lifecycle: Datenbank anlegen und migrieren, der Leaf bedient sie; das Abschalten exportiert unter `rp-hnd-record` und sperrt (`404 tenant_not_provisioned`); das erneute Einschalten bringt dieselben Stränge zurück | `test/lifecycle.integration.test.ts` |
| Isolation zwischen Kunden (drei Kunden, der echte Leaf und die echten Route-Handler); das ist der `isolation:tenant`-Fall des Moduls | `app/lib/server/handover/tenant-isolation.integration.test.ts` |
| Abnahme einer ganzen Übergabe auf echtem Postgres: Strang, Vorschlag, Ereignis, Unterschrift mit Step-up, der Audit-Eintrag und seine Kette, das PDF, eine fremde Person, das Modul aus | `app/lib/server/handover/acceptance.integration.test.ts` |
| Dasselbe gegen den laufenden Testkunden, im Telefon-Viewport | `gremion-ui/tests/e2e/handover.spec.ts` (vom Betreiber ausgeführt; übersprungen, wenn `HANDOVER_E2E_BASE_URL` nicht gesetzt ist) |

Die beiden Suiten der App-Seite laufen im Integrationslauf von `gremion-ui` (das Overlay legt sie unter
`gremion-ui/src` ab) und teilen `app/lib/server/handover/integration.testkit.ts`.
