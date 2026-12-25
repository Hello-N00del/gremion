<!-- i18n-sync: source=module-defaults.md sha256=b1193f3b29ef1312a0dcce700246b23abc9073c5ae10fbdbf26d5ed0bf2c2ef7 -->
[English](./module-defaults.md) | **Deutsch**

# Modul-Standards im Pilot: was das Repository festhält, was gemessen ist, was übergeben wird

> **Status: Produktdokumentation für den Pilot (TASK-058, Teil A).** Sie legt fest, mit
> welchem Modulsatz ein Pilotkunde angelegt wird und welche Teile dieser Festlegung im
> Repository geprüft werden. Sie sagt **nicht**, was ein laufendes System ausliefert: Das
> misst Teil B, der die Verdrahtung der Stufe 1 auf einem laufenden Stack braucht (Abschnitt 3).

## 1. Der vorgesehene Pilotsatz

Ein Pilotkunde wird mit **votes, calendar, content, publishing, files, messaging und board**
angelegt. Die Anlageanfrage nennt jedes Modul ausdrücklich; wer kein Modul nennt, aktiviert
keines (`packages/provisioning/test/code-default-off.test.ts`).

| Modul | Anlageanfrage im Pilot | Grund |
|---|---|---|
| votes | aktiviert | Die zwei offenen Umfrageformen des Pilots ([poll-usage](https://github.com/Hello-N00del/gremion/wiki/Open-polls)) |
| calendar | aktiviert | Kalender des Gremiums |
| content | aktiviert | Beiträge und Redaktion; seit 2026-11-09 im Standard-Build (`modules/disabled.json` führt nur noch finance und vault) |
| publishing | aktiviert | Newsletter |
| files | aktiviert | Dokumente über Nextcloud, Bearbeitung in Collabora |
| messaging | aktiviert | Chat und Video |
| board | aktiviert | Aufgabenboard je Organisationseinheit; ein Kunde, der mit angekreuztem board angelegt wird, hat die eigene Moduldatenbank des board und das Compose-Profil `board`; ein Kunde ohne board wird im Prozess aus den Kernel-Tabellen seiner eigenen Datenbank bedient. Es wird bei der Anlage über dasselbe Isolations-Gate gewählt wie die anderen Module (der Board-Isolationsfall, `scripts/verify/suites/isolation-tenant.mjs`) |
| elections | nicht genannt | Optional, keine satzungsgemäße Wahl ([elections-scope](../compliance/elections-scope.de.md)); startet aus und wird in der App-Konfiguration ausgeschaltet gehalten (`defaultEnabled: false` im Manifest und eine Festschreibung beim Lesen und Schreiben von `config.modules`), sodass weder die Navigation noch `/votes` Wahl-Wortlaut tragen; auf jeder Seite unter `/elections` ist ein dauerhafter Hinweis eingebunden |
| finance, vault | nicht genannt | Vom Standard-Build ausgeschlossen (`modules/disabled.json`) |
| handover | nicht genannt (Opt-in) | Auf der Installation bereitgestellt (sein Compose-Profil wird wie das jedes Pilotmoduls gerendert und sein eigener Datenbankserver gehört dazu), aber ein Kunde startet ohne es: Es steht nicht in der Anlageanfrage, das Create-Formular wählt es nie vor und lässt es nicht ankreuzen (bei der Anlage gibt es keinen Isolationsnachweis), und ein Gremium kann es nicht schalten (auch eine Einstellungsänderung und das Zurücksetzen auf die Standardwerte ändern es in keine Richtung). Auf einem Zweithost steht es einem Kunden nicht zur Verfügung: Die Liste der Kernmodule hält es dort ausgeschaltet, und die Aktivierung wird abgelehnt. Auf dem Haupthost aktiviert der Betreiber es danach für einen Kunden, über dieselbe Aktivierungsanfrage wie jedes Modul, sobald dieser Kunde den Isolationsnachweis hat; der Modulwechsel setzt dann innerhalb von etwa einer Minute `config.modules.handover` |

Handover ist das eine Modul, das bereitgestellt ist, aber nicht zum Pilotsatz gehört: siehe die Zeile oben. Alle sieben Pilotmodule sind abwählbar; sie werden je Kunde bei der Anlage gewählt, und ein
ausgeschaltetes Modul muss den Kernel funktionsfähig lassen, ohne hängenden Verweis darauf (die
Navigationseinträge von calendar, files, messaging und content tragen ihre Modul-ID und
entfallen).

## 2. Was das Repository prüft (Teil A)

`node scripts/check-pilot-module-defaults.mjs`, mit den Tests in
`scripts/check-pilot-module-defaults.test.mjs`:

- (a) `test/host/fixtures/module-defaults/pilot-request.json` aktiviert votes, calendar,
  content, publishing, files, messaging und board und keines von elections, finance, vault
  (verboten) oder handover (Opt-in); jede genannte ID hat eine `module.json`.
- (b) keine `COMPOSE_PROFILES`-Zeile in `infra/host/templates/env/*.env.tmpl` nennt finance,
  board, vault, vaultwarden oder handover. Die Profile der Pilotmodule, darunter das Profil `board`
  (`board-postgres` und `board-service`), werden aus `infra/host/module-profiles.json` gerendert, nicht in
  eine Vorlage geschrieben.
- (c) keine `modules/*/module.json` enthält eine Deklaration zur Standardaktivierung.
- (d) das Create-Formular des Panels wählt kein Modul-Kontrollkästchen vor.
- (e) jedes Opt-in-Modul ist bereitgestellt: `infra/host/module-profiles.json` führt handover als
  Pilotmodul mit einem Profil, sodass die Aussage „bereitgestellt, aber je Kunde eingeschaltet“
  zutrifft.

Ebenfalls vorhanden: der Elections-Hinweis (`ElectionsNotice.svelte`, eingebunden durch
`modules/elections/app/routes/elections/+layout.svelte`, Text festgelegt in
`modules/elections/src/notice/notice.ts`) und das Schema des Nutzungsnachweises
(`poll-usage/record.schema.json`, gelintet gegen DB-MSG-POLL-USAGE).

Das sind Prüfungen am Repository. Sie zeigen, was deklariert ist, nicht, was der laufende
Stack eines Kunden ausliefert.

## 3. Was nicht behauptet wird

**Elections werden in der App-Konfiguration ausgeschaltet gehalten, auf dem laufenden System ist
das nicht gezeigt.** Das Modul-Gate (`gremion-ui/src/lib/server/module-gate.ts`) verbindet zwei Stufen: den
eigenen Schalter des Kunden (`config.modules`, Stufe 2) und den Aktivierungsstand je Kunde
(`plt.module_enablement`, Stufe 1). Stufe 1 wird einmal je Anfrage gelesen, ist nicht lesbar
gleich aus, und Stufe 2 erweitert sie nie; sie gilt auf einer Installation, auf der
`PLATFORM_ENABLEMENT_DATABASE_URL` gesetzt ist, sonst liest das Gate nur die Einstellung je
Instanz. Was das Repository festhält: `config.modules` eines frischen Mandanten liest `elections: false`
(Manifest-Standard plus eine Festschreibung, die weder ein gespeicherter Wert noch ein Schreibzugriff
der Einstellungen aufweichen kann), und `/elections`, `/api/elections`, die Navigation und der
Seitenkopf von `/votes` folgen dem. Bis der benannte Ende-zu-Ende-Nachweis (Teil B, TASK-058-B)
auf einem laufenden Stack besteht, darf kein Dokument, kein Angebot und keine Demo sagen, das
laufende System liefere keine Wahlseite aus. Die übrigen Module des Pilotsatzes (calendar,
content, publishing, files, messaging) sind bei der Anlage an und werden je Anfrage über beide
Stufen gesperrt, wo Stufe 1 gilt, sonst nur über dieselbe Konfiguration.

**Board ist bei der Anlage wählbar.** Das Aktivierungs-Gate lehnt es nicht mehr namentlich ab
(nur vault bleibt abgelehnt); es durchläuft das Gate wie jedes andere Modul, auf ein bestandenes
kundenübergreifendes Isolationsergebnis für den eingesetzten Release. Ein Kunde, der mit
angekreuztem board angelegt wird, hat von Anfang an die eigene Moduldatenbank des board; ein Kunde
ohne board behält es auf den Kernel-Tabellen seiner eigenen Datenbank. Ein Gremium kann board in den eigenen Einstellungen weiterhin nicht schalten: Dort
bleibt es zurückgehalten. Der Isolationsnachweis für board auf einem laufenden Host wird nach dem
Einsatz erfasst; solange ein Host ihn für den eingesetzten Release nicht erfasst hat, lehnt das Gate
board ab wie jedes Modul ohne Nachweis.

Ein Kunde, der ohne angekreuztes board angelegt wird, hat dafür keine Plattformzeile. Auf einem Host,
der die Modulliste der Plattform durchsetzt, wie jeder neu eingerichtete Host (`UI_ENABLEMENT_DB_USER`
ist gesetzt), hat dieser Kunde kein board. Auf einem älteren Host, der sie nicht durchsetzt, ist das
board für ihn trotzdem eingeschaltet und wird aus den Kernel-Tabellen ausgeliefert. Das spätere
Einschalten von board für einen solchen aktiven Kunden wird abgelehnt (es wird nichts geschrieben),
weil die Aktivierung eine leere board-Datenbank neben den Kernel-Zeilen anlegen würde; der Schritt,
der das board in die eigene Datenbank verschiebt, gehört nicht zu diesem Release. „Modul
aktivieren“ ist daher auch kein Weg, das board eines solchen älteren Hosts auszublenden. Zum Ausblenden `config.modules.board`
von Hand auf false setzen (siehe die board-README).

Der Runbook-Abschnitt „Board: where a customer's board lives“
([tenant-lifecycle](../runbooks/tenant-lifecycle.md), englisch) enthält die schreibgeschützte Prüfung,
die je Kunde zeigt, ob das Board in der eigenen Datenbank oder in den Kernel-Tabellen liegt, und die
Reihenfolge für die Anlage des echten Kunden: nachdem der Release läuft, mit angekreuztem board, damit
sein Board in der eigenen Datenbank beginnt.

## 4. Übergaben

| An | Was |
|---|---|
| TASK-043d (Create-Formular des Panels) | Das Formular listet die abschaltbaren `plt.module`-Zeilen (`apps/control-panel/src/lib/server/modules.ts`), content und publishing erscheinen also mit dem Katalog; votes, calendar, content, publishing, files, messaging und board ankreuzen, je mit einem DPIA-Verweis. 058 ändert `apps/control-panel` nicht. |
| TASK-044-b | In der App erledigt: Stufe 1 wird einmal je Anfrage aufgelöst, fail-closed, und PATCH auf true ohne Stufe 1 antwortet mit 409. Die Lese-Rolle und ihre URL gehören zur Deploy-Verdrahtung; bevor die URL auf einer laufenden Installation gesetzt wird, prüfen, dass jedes genutzte Modul eine aktivierte Plattformzeile hat. Voraussetzung für jede „aus“-Zeile von Teil B. |
| TASK-129 | Ein Feld `ackNotice` im Aktivierungsschritt, damit der Elections-Hinweis dort bestätigt wird, wo das Modul aktiviert wird; die Einbindung in der App ist bereits dauerhaft. |
| TASK-038 (Runbook) | Eine Zeile: Messaging plus das Compose-Profil für Messaging für die Chat-Umfrage (Matrix MSC3381). Die Umfrage gehört zum Modul Messaging und braucht votes nicht. |
| Neue Einheit (Vendor-/Automatisierungsschalter) | Jede Automatisierung von Nextcloud-Umfragen zur Abstimmung hinter einen Files-Schalter legen. Nach der Entscheidung vom 2026-10-21 gibt es **kein** Nextcloud-Umfrage-Gate für die Veröffentlichung von Protokollen; dieser Schalter betrifft nur die votes-Umfrage. Hier nicht gebaut. |
| Teil B (TASK-058-B) | Matrix der ausgeschalteten Module auf einem Scratch-Stack, sobald Stufe 1 auf diesem Stack verdrahtet ist; die Zeilen für finance und vault lassen sich früher nachweisen (sie liefern bereits 404). |
