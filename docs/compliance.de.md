<!-- i18n-sync: source=compliance.md sha256=5dfe3554a74080ae22aebd1a8415d965678690629ed19086d49b589d3e6cf79a -->
[English](./compliance.md) | **Deutsch**

# Compliance: Aufbewahrung, Löschung und Crypto-Shredding-Vertrag für Mandanten

Maßgebliche Quelle dafür, wie der Gremion-Governance-Kernel **Art. 5 Abs. 1 lit. e DSGVO**
(Speicherbegrenzung: personenbezogene Daten werden nicht länger als nötig aufbewahrt) einhält
und wie die gesamten personenbezogenen Daten eines Mandanten beim Löschen vernichtet werden.
Wird dem Konfigurationsobjekt eines Mandanten ein Aufbewahrungsfeld hinzugefügt oder ein
Purge- bzw. Shred-Schritt verschoben, ändert sich diese Datei mit.

Zu Vision, Architektur, Lizenzierung und zur Governance-Charta des Projekts siehe
[`docs/about-gremion.md`](./about-gremion.de.md). Dieses Dokument ist die operative
Compliance-Ebene; es wiederholt die Architektur nicht.

Die Admin-Shell-App heißt `gremion-ui`, die unten genannten Code-Pfade liegen daher unter
`gremion-ui/`. Der Kernel liefert genau zwei nicht abschaltbare Modul-Manifeste mit, `core`
und `governance`. Die hier beschriebenen Verträge zu Aufbewahrung und Shredding decken
deshalb Identität und Authentifizierung, Mandantenfähigkeit und die Governance-Domäne ab
(Gremien, Mitglieder, Organisationsbaum, Protokolle, Beschlüsse, das öffentliche Portal).
Feature-Module (board, calendar, content, elections, files, finance, handover, messaging,
publishing, vault, votes) liegen unter `modules/` in diesem Repository und docken über das
Modul-SDK an; jedes Modul verantwortet und dokumentiert seine Aufbewahrung selbst.

Querverweise:
- Aufbewahrung von Logs auf Infrastrukturebene (Reverse-Proxy, Keycloak, Container-stdout):
  [`docs/log-retention-policy.md`](./log-retention-policy.de.md).
- Automatisch erzeugtes deutschsprachiges Löschkonzept (mandantenspezifische Angaben zur
  bzw. zum Verantwortlichen und zur bzw. zum Datenschutzbeauftragten; die Löschfristen selbst sind die
  festen Fenster des Produkts; wird betroffenen Personen bereitgestellt):
  [`gremion-ui/src/lib/server/loeschkonzept.ts`](../gremion-ui/src/lib/server/loeschkonzept.ts).

---

## 1. Art. 5 Abs. 1 lit. e DSGVO: Grundsätze der Aufbewahrung

Art. 5 Abs. 1 lit. e DSGVO verlangt, personenbezogene Daten nur so lange in einer Form zu
speichern, die die Identifizierung der betroffenen Personen ermöglicht, wie es für die
Zwecke der Verarbeitung erforderlich ist. Im Kernel wird diese Pflicht in drei Schichten
erfüllt:

1. **Konfigurierbare Aufbewahrungsfenster**, je Mandant in `GremionConfig.retention`
   gehalten ([`gremion-ui/src/lib/server/config.ts`](../gremion-ui/src/lib/server/config.ts)).
   Standardwerte und Obergrenzen stehen in einem einzigen Register
   ([`gremion-ui/src/lib/retention-tiers.ts`](../gremion-ui/src/lib/retention-tiers.ts))
   und folgen der Betreiber-Obergrenze von 30 Tagen für jede Log-Klasse
   [D R29-I6] (R29-RETENTION-30-K); die früheren Stufen nach BSI-Mindeststandard (90/180
   Tage) und BayLDA sind abgelöst.
2. **Ein geplanter Purge-Job auf dem Host** (`gremion-purge.timer` -> `tenant-create purge-run`),
   der Plumbing- und Betriebszeilen, die älter als ihr Katalogfenster sind, hart löscht, und
   zwar einmal je Kernel-Datenbank eines Kunden, jeweils gegen die Datenebene des betreffenden
   Mandanten. Er läuft auf dem Host, nicht im SvelteKit-Serverprozess, und liest kein
   mandantenspezifisches Konfigurationsfeld: Seine Fenster sind Literale, die ein Test an
   `docs/compliance/retention-catalogue.md` bindet. Der Governance-Nachweis `audit_log` wird
   von ihm nicht bereinigt (siehe §2.1).
3. **Crypto-Shredding je Mandant beim Löschen**: Die Vernichtung eines Mandanten macht jedes
   von ihm je geschriebene Backup unbrauchbar und entfernt seine gesamte Datenebene. Die
   Löschung ist damit vollständig und unumkehrbar und kein weicher Tombstone über weiterhin
   vorhandenen Daten (siehe §3).

Jedes Aufbewahrungsfeld hat genau einen Mechanismus, der es durchsetzt. Die Zuordnung in §2
und der Löschvertrag in §3 sind der Vertrag. Überdauern personenbezogene Daten ihr
konfiguriertes Fenster oder bleiben die Daten eines gelöschten Mandanten wiederherstellbar,
ist das eine Lücke und kein Merkmal.

### 1.1 Eine Chat-Nachricht löschen

Wird eine Nachricht im Chat-Modul (`modules/messaging`) gelöscht, verschwindet sie sofort aus der
Ansicht. Der gespeicherte Text wird erst später entfernt, die angehängten Dateien sofort, und nicht
alles wird entfernt.

- **Wer löschen kann.** Die Autorin oder der Autor kann die eigene Nachricht löschen; ein Mitglied
  kann das nicht mehr, sobald der Raum archiviert ist. CouncilAdmin und ITAdmin können jede
  Nachricht in einem Raum ihres Kunden löschen, der zu einem Gremium oder einer anderen
  Organisationseinheit gehört (nicht in einem Direktchat), auch wenn der Raum archiviert ist.
- **Audit-Eintrag.** Eine Löschung mit Admin-Rechten (die Nachricht einer anderen Person oder eine
  beliebige Nachricht in einem archivierten Raum) wird im Audit-Log festgehalten (`audit_log`,
  §2.1): wer gehandelt hat, Organisationseinheit, Raum, Nachrichten-ID und ob es gelungen ist. Der
  Nachrichtentext und der Grund werden dort nicht festgehalten. Das Löschen der eigenen Nachricht
  in einem aktiven Raum erzeugt keinen Eintrag, auch bei einem Admin.
- **Was andere Mitglieder sehen.** Sie sehen anstelle des Inhalts „Nachricht gelöscht“, in einem
  geöffneten Chat sofort. Absender und Uhrzeit bleiben sichtbar.
- **Was der Chat-Server behält.** Der Chat-Server (Synapse) behält den ursprünglichen Text in
  seiner Datenbank, bis seine Aufbewahrungsfrist für gelöschte Ereignisse endet. Dieser Stack setzt
  `redaction_retention_period` nicht
  ([`modules/messaging/synapse/homeserver.yaml`](../modules/messaging/synapse/homeserver.yaml)),
  daher gilt der Standardwert von Synapse: 7 Tage ab der Löschung (Synapse v1.166.0, die Version im
  [Dockerfile](../modules/messaging/synapse/Dockerfile)). Danach überschreibt eine
  Hintergrundaufgabe die gespeicherte Nachricht mit ihrer geleerten Form.
- **Suchindex.** Gremion hat keine Nachrichtensuche, und der Chat-Server nimmt keine Nachricht in
  einen Suchindex auf (`enable_search: false` in `homeserver.yaml`). Ein Server, der schon vor der
  Einführung dieser Einstellung lief, kann ältere Indexzeilen mit Wörtern früherer Nachrichten
  enthalten, bis ein Betreiber sie entfernt.
- **Grund der Löschung.** Der optionale Grund bleibt im Raum sichtbar: Die Mitglieder des Raums
  können ihn sehen, auch nach den 7 Tagen.
- **Angehängte Dateien.** Wird eine Nachricht in diesem Chat gelöscht, werden auch ihre Dateien
  sofort aus dem Medienspeicher des Chat-Servers entfernt: das Foto, das Video, die Tonaufnahme oder
  die andere Datei, oder die Dateien einer Gruppe (bis zu 20). Entfernt wird nur eine Datei, die der
  Absender der Nachricht auf diesen Chat-Server hochgeladen hat; die Datei eines anderen Kontos
  bleibt, auch wenn die Nachricht sie nennt. Eine Datei, die auch eine zweite Nachricht in einem
  beliebigen Raum nennt, etwa eine weitergeleitete, ist dann auch für diese Nachricht weg. Das gilt
  auch für eine Nachricht, die aus einer anderen Chat-App gesendet wurde, außer für ein eigenes
  Vorschaubild, das die App neben der Datei hochgeladen hat.
- **Wann eine Datei nicht entfernt wird.** Eine Löschung in einer anderen Chat-App entfernt keine
  Datei. In einer verschlüsselten Nachricht ist auch die Adresse der Datei verschlüsselt, ihre Datei
  bleibt deshalb. Kann der Chat-Server eine Datei nicht entfernen, versucht Gremion es innerhalb
  derselben Anfrage noch zweimal, und gar nicht mehr, sobald fünf Sekunden vergangen sind. Bleibt
  eine Datei auch dann, macht das die Löschung nicht rückgängig: Die Nachricht bleibt gelöscht, der
  Chat zeigt keinen Fehler, und das Server-Log erhält eine Zeile mit dem Raum, der Zahl der Dateien,
  dem Status oder der Art des Fehlers und den Medien-IDs. Später wird es nicht erneut versucht, auch
  nicht durch erneutes Löschen der Nachricht. Eine solche Datei entfernt der Betreiber über die
  Admin-API des Chat-Servers (`DELETE /_synapse/admin/v1/media/<Servername>/<Medien-ID>`). Die Zeile
  kann auch eine Datei eines anderen Kontos nennen, wenn eine mit einer anderen Chat-App geschriebene
  Nachricht sie genannt und der Chat-Server nicht beantwortet hat, wer sie hochgeladen hat; ein
  `GET` auf dieselbe Adresse nennt das Konto.
- **Wie lange eine nicht entfernte Datei bleibt.** Sie bleibt im Medienspeicher und unterliegt
  `media_retention` (`homeserver.yaml`: `local_media_lifetime: 365d`). Die 365 Tage zählen ab dem
  letzten Abruf der Datei vom Chat-Server, oder ab dem Hochladen, wenn sie nie abgerufen wurde. Eine
  Datei, die weiterhin geöffnet wird, bleibt also länger erhalten.
- **Nicht erfasst.** Das Löschen einer Nachricht ändert weder Backups, die davor erstellt wurden,
  noch Kopien auf den Geräten der Mitglieder.

### 1.2 Eine Person löschen: Der Name geht, der Inhalt bleibt

Ein Löschantrag für eine Person, den die Verwaltung ausführt, behandelt den Chat so.

- **Das Chat-Konto.** Der Schritt des Moduls Messaging schaltet es ab und entfernt seinen
  Anzeigenamen und sein Bild. Er setzt das Erase-Kennzeichen des Chat-Servers nicht. Was die Person
  geschrieben hat, bleibt deshalb lesbar, auch für Personen, die einem Raum später beitreten.
- **Was Mitglieder sehen.** Anstelle des Namens zeigt der Chat „[gelöschtes Mitglied]“, den Text,
  den Gremion auch sonst für eine gelöschte Person verwendet, in geladenen Nachrichten und in der
  Live-Ansicht. Die Antworten tragen anstelle der Chat-ID der Person eine neutrale Absender-ID. Eine
  Umfrage zählt die Stimme weiter und nennt die Person nicht. Eine geöffnete Seite behält, was sie
  schon angezeigt hat, bis sie neu geladen wird.
- **Wann ein Name unbekannt ist.** Wenn der Anmeldedienst ausfällt oder nicht rechtzeitig antwortet
  oder die Löschberichte nicht gelesen werden können, zeigt der Chat anstelle des Namens
  „Unbekannt“, auch für Personen, die nicht gelöscht wurden, und die Antworten tragen für sie alle
  eine gemeinsame neutrale Absender-ID. Solange der Anmeldedienst ausgefallen ist, betrifft das
  jeden Absender, dessen Chat-Konto eingeschaltet ist und dessen Name nicht im Zwischenspeicher
  liegt. Dasselbe gilt für eine Person ohne verwendbaren gespeicherten Namen, wenn das Chat-Konto
  nicht rechtzeitig gelesen werden kann. Eine Seite behält eine solche Bezeichnung, bis sie neu
  geladen wird.
- **Wann der Name wegbleibt.** Wenn die Löschberichte die Person kennen (gefunden über das
  Anmeldekonto), wenn es das Anmeldekonto nicht mehr gibt oder wenn das Chat-Konto abgeschaltet
  ist. Ein Bericht zählt ab dem Beginn seines Laufs, also auch ein Lauf, der auf halbem Weg
  stehen geblieben ist.
- **Was bleibt.** Nachrichten, Dateien und Stimmen. Ein Name, der in einem Nachrichtentext oder in
  einem Dateinamen steht, ist Inhalt und bleibt.
- **Was der Chat-Server behält.** Er behält die Nachrichten unter der Chat-ID ihres Absenders, die
  aus dem Benutzernamen gebildet ist. Sein Raumverlauf behält außerdem die Beitrittseinträge mit
  dem Anzeigenamen, wie er beim Schreiben war. Die Antworten des Gremion-Chats zeigen beides nicht.
- **Einen Lauf wiederholen.** Der Schritt braucht das Anmeldekonto, um das Chat-Konto zu finden.
  Ist dieses Konto schon entfernt, meldet der Bericht `skipped`. Hat der Chat-Server das Konto noch
  nicht aus seinen Räumen genommen, schlägt der Schritt fehl; ein wiederholter Lauf endet gleich.

### 1.3 Chat-Umfragen

Eine Chat-Umfrage ist ein Stimmungsbild, kein Beschluss. Ein Mitglied legt sie über das
Büroklammer-Menü eines Raums an (Eintrag „Umfrage“).

- **Was gespeichert wird.** Der Start einer Umfrage (Frage und Antworten), jede Stimme und das Ende
  einer Umfrage sind Ereignisse des Chatraums auf dem Chat-Server, jedes mit seinem Absender. Eine
  Stimme enthält die Nummern der gewählten Antworten. Der Text des Ende-Ereignisses enthält die
  Frage und jede Antwort mit ihrer Anzahl. Der Start enthält auch das Enddatum, wenn die erstellende
  Person eines festgelegt hat.
- **Was Mitglieder sehen.** Nur Anzahlen, außer die erstellende Person hat eine Umfrage mit Namen
  gewählt („Zeigen, wer wofür gestimmt hat“, gedacht für die Terminsuche). Dann sehen alle, die den
  Raum lesen können, die Namen je Antwort, sobald das Ergebnis sichtbar ist. Die Karte sagt das vor
  der Stimmabgabe, und die Wahl lässt sich später nicht ändern. Eine andere Matrix-App kann bei jeder
  Umfrage zeigen, wer wofür gestimmt hat.
- **Wer genannt wird.** Abstimmende werden mit dem gespeicherten Namen der Person genannt, nie mit
  einem aus der Chat-ID gebildeten Namen, und nur solange das Chat-Konto eingeschaltet ist. Alle
  anderen werden als Personen ohne Namen gezählt. Die App hält einen Namen und den Zustand eines
  Chat-Kontos bis zu 5 Minuten im Speicher; ein Löschlauf, der das Chat-Konto erreicht, leert ihn.
  Was eine Löschung bewirkt, steht in §1.2: Die Stimme zählt weiter, der Name wird nicht gezeigt.
- **Wer eine Umfrage beendet.** In Gremion nur die erstellende Person. Ein Ende, das aus einer
  anderen Matrix-App gesendet wird, zählt ebenfalls, wenn die absendende Person in diesem Raum
  Nachrichten anderer löschen darf.
- **Enddatum.** Die erstellende Person kann einen Tag und eine Uhrzeit festlegen, höchstens ein Jahr
  voraus, zu der die Umfrage von selbst endet; das lässt sich später nicht ändern. Dann wird kein
  Ende-Ereignis gesendet, also kommt kein Text mit den Anzahlen in den Raum. Gremion behandelt die
  Umfrage ab diesem Zeitpunkt als beendet. Eine andere Matrix-App kennt das Datum nicht und nimmt
  vielleicht noch Stimmen an, die Gremion nicht zählt.
- **Verborgenes Ergebnis.** Beim Erstellen lässt sich wählen, dass das Ergebnis erst nach dem Ende
  gezeigt wird. Wird der Raum archiviert, wird das Ergebnis einer solchen, nicht beendeten Umfrage den
  Mitgliedern gezeigt, die den archivierten Raum lesen können. Wird der Raum wiederhergestellt, ist
  die Umfrage wieder offen und ihr Ergebnis wieder verborgen, außer ihr
  Enddatum ist erreicht: Dann bleibt sie beendet.
- **Stimme zurückziehen.** Ein Mitglied kann seine Stimme zurückziehen. Sie zählt dann nicht mehr.
  Die Ereignisse der früheren Stimmen bleiben auf dem Chat-Server.
- **Eine Terminumfrage, die ihr Ergebnis einträgt.** Ein Mitglied des Gremiums, das den Raum hält, kann
  beim Anlegen einer Umfrage wählen, dass der gewählte Termin in den Kalender eingetragen wird, solange
  der Kalender eingeschaltet ist. Der Dialog sagt vor dem Senden, für welches Gremium eingetragen wird,
  wer das lesen kann und dass niemand es noch einmal bestätigt. Für eine solche Umfrage hält die App eine
  Zeile (Raum, Umfrage, Gremium, die Konto-ID der erstellenden Person sowie der gewählte Titel, Ort und
  die Termine) und schreibt Audit-Einträge mit IDs und dem Ergebnis, ohne Titel, Antworten oder
  Stimmenzahlen. Haben mindestens zwei Personen abgestimmt, wird nach dem Ende der Termin mit den meisten
  Stimmen eingetragen, als Termin des Gremiums im Namen der erstellenden Person. Er wird nie als öffentlich
  markiert. Bei einem für alle Mitglieder offenen Gremium kann jede angemeldete Person Titel, Ort und
  Zeit lesen, auch Gäste; bei einem nicht öffentlichen Gremium nur seine Mitglieder, die
  Administratoren und die erstellende Person. Der Raum erhält eine Nachricht, die
  keine Person und keine Stimmenzahl nennt. Ist die erstellende Person nicht mehr im Gremium oder ihr
  Konto ausgeschaltet, wird nichts eingetragen, und der Raum erfährt den Grund nicht. Wird die Umfrage vor
  dem Ende gelöscht, wird nichts eingetragen; ein schon eingetragener Termin bleibt. Die Zeile fällt unter
  RC-MSG-ACTION des [Aufbewahrungskatalogs](./compliance/retention-catalogue.md).
- **Umfrage löschen.** Eine Umfrage wird wie eine Nachricht gelöscht, von denselben Personen (§1.1).
  Frage und Antworten verschwinden aus der Ansicht. Der Chat-Server behandelt das Start-Ereignis wie
  eine gelöschte Nachricht und die Ende-Ereignisse der Umfrage ebenso, sodass deren Frage, Antworten
  und Anzahlen denselben Weg gehen. Das sind die Enden, die die erstellende Person gesendet hat oder
  jemand, der in diesem Raum Nachrichten anderer löschen darf. Die Stimmen bleiben, mit Absender und
  Antwortnummern, ohne die Antworttexte. Ein Ende, das jemand anderes gesendet hat, zählt nicht und
  wird nicht gelöscht; es behält, was diese App hineingeschrieben hat.
- **Wann ein Ende nicht gelöscht wird.** Wer die eigene Umfrage löscht, tut das mit dem eigenen
  Chat-Konto. Ein Ende, das jemand anderes aus einer anderen Matrix-App gesendet hat, bleibt dann,
  außer die erstellende Person darf in diesem Raum Nachrichten anderer löschen. Lässt sich ein Ende
  nicht löschen, gilt die Umfrage trotzdem als gelöscht, und das Serverprotokoll erhält eine Zeile mit
  dem Raum. Ein erneut gesendetes Löschen versucht es wieder; die Seite bietet dafür keinen Knopf.
  Sendet es eine Administratorin oder ein Administrator, die die Umfrage nicht erstellt haben, in
  einem Raum, in dem sie Nachrichten löschen können (§1.1), entfernt es auch ein Ende, das die
  erstellende Person nicht entfernen konnte. Ein Löschen in einer anderen Matrix-App entfernt kein
  Ende, und eine Bearbeitung einer Umfrage aus einer anderen Matrix-App wird nicht mitgelöscht.
- **Wie lange.** Umfragen und Stimmen sind Ereignisse des Chatraums. Sie fallen unter die Zeile
  RC-MSG-ROOM des [Aufbewahrungskatalogs](./compliance/retention-catalogue.md) und bestehen so lange
  wie ihr Raum.

### 1.4 Dateien im Chat

Ein Mitglied sendet Fotos, Videos, Tonaufnahmen und Dokumente in einer Chat-Nachricht, über das
Büroklammer-Menü („Foto oder Video“ oder „Datei“).

- **Wo eine Datei liegt.** Im Medienspeicher des Chat-Servers. Die Nachricht nennt sie.
- **Wer sie öffnen kann.** Gremion gibt eine Datei nur an ein angemeldetes Mitglied des Raums heraus,
  das die Nachricht lesen darf, und prüft Anmeldung, Mitgliedschaft und Nachricht jedes Mal. Ein
  Browser darf eine Kopie behalten und zeigt sie erst nach derselben Prüfung. Eine Datei, die ein
  Mitglied gespeichert hat, bleibt auf dessen Gerät.
- **Das Löschen einer Nachricht** entfernt ihre Dateien sofort. §1.1 nennt die Ausnahmen, darunter
  eine in einer anderen Matrix-App gelöschte Nachricht.
- **Das Löschen eines Raums** (durch ITAdmin oder am Ende der 30 Tage, nachdem das Modul abgeschaltet
  wurde) entfernt zuerst die Dateien, die die Nachrichten des Raums nennen und die ihre Absender
  hochgeladen haben. Solange eine davon nicht entfernt werden kann, bleibt der Raum bestehen, und das
  Löschen lässt sich wiederholen. Dateien verschlüsselter Nachrichten, Dateien von Nachrichten, die in
  einer anderen Matrix-App gelöscht wurden oder deren Dateien sich damals nicht entfernen ließen, und
  Uploads, die keine Nachricht nennt, sind über den Raum nicht zu finden.
- **Das Archivieren eines Raums** behält seine Dateien.
- **Beim Löschen einer Person** bleiben ihre Dateien wie ihre Nachrichten (§1.2). Ein Name in einer
  Datei oder in einem Dateinamen bleibt.
- **365 Tage.** Der Chat-Server entfernt eine Datei, die vor mehr als 365 Tagen zuletzt geöffnet wurde
  (`local_media_lifetime`), auch in einem archivierten Raum. Die Nachricht bleibt, und der Chat
  meldet, dass die Datei nicht mehr verfügbar ist. „Geöffnet“ heißt vom Chat-Server abgerufen: Die
  Anzeige der Kopie, die ein Browser behalten hat, zählt nicht. Bei einer nie abgerufenen Datei zählen
  die Tage ab dem Hochladen.
- **Wie lange sonst.** So lange wie der Raum: Zeile RC-MSG-ROOM des
  [Aufbewahrungskatalogs](./compliance/retention-catalogue.md).
- **Nicht gesendete Uploads.** Dateien werden beim Senden der Nachricht hochgeladen. Wird das Senden
  aufgegeben und kann keine Nachricht sie enthalten, entfernt die Seite, was sie hochgeladen hat. Der
  Server tut das nur, solange die Upload-Quittung gültig ist (60 Minuten), für ein Mitglied des Raums
  und solange der Raum nicht archiviert ist. Vor dem Entfernen sucht er nach einer Nachricht dieser
  Person im Raum, die die Datei enthält, und lehnt ab, wenn es eine gibt: Eine gesendete Datei geht
  mit dem Löschen ihrer Nachricht. Er versucht das Entfernen einmal. Eine übrig gebliebene Datei
  verschwindet nach der 365-Tage-Regel.
- **Was eine Datei enthält.** Ein Foto, das als „Foto oder Video“ gewählt wird, wird vor dem Hochladen
  im Browser neu gezeichnet; dabei werden der Ort und die übrigen Kameradaten entfernt. Videos, GIFs
  und alles, was als „Datei“ gesendet wird, werden unverändert gespeichert und können den Aufnahmeort
  enthalten. Das Neuzeichnen übernimmt die Gremion-Seite; der Server speichert, was er erhält.
- **Kein Virenscan.** Dateien werden nicht auf Viren geprüft.

---

## 2. Aufbewahrungsfelder in der Konfiguration

Schema:
[`gremion-ui/src/lib/server/config.ts`](../gremion-ui/src/lib/server/config.ts)
(`GremionConfig.retention`). Harte Obergrenzen setzt `clampRetentionDays` aus dem
Stufenregister durch: in `writeConfig` und **bei jedem Lesen** der gespeicherten Konfiguration
(ein vor der Obergrenze gespeicherter Wert wie 90 wird also begrenzt; die Begrenzung schreibt
je Feld eine Warnung ins Log). Seit TASK-033-a sind die vier Felder nicht mehr editierbar: Die
Settings-API weist den gesamten Schlüssel `retention` mit HTTP 400 ab, und der Tab „Einstellungen“
ist schreibgeschützt. Die festen Fenster sind `RETENTION_DEFAULTS`; ein Test bindet sie an die
Fenster, die das Aufbewahrungsregister in den Log-Speicher rendert (`packages/retention`).

| Feld | Standard | Harte Obergrenze | Grundlage | Umsetzung |
|---|---|---|---|---|
| `access_logs_days` | 14 | **29** | Betreiber-Obergrenze 30 Tage [D R29-I6]; Art. 5 Abs. 1 lit. e DSGVO | bisher keine in der Anwendung (siehe Hinweis unten); die Edge-Dateien sind durch `docs/log-retention-policy.md` begrenzt |
| `app_logs_days` | 28 | **29** | Betreiber-Obergrenze 30 Tage [D R29-I6]; Art. 5 Abs. 1 lit. e DSGVO; Art. 6 Abs. 1 lit. f DSGVO (berechtigtes Interesse) | bisher keine in der Anwendung (siehe Hinweis unten) |
| `security_logs_days` | 27 | **29** | Betreiber-Obergrenze 30 Tage [D R29-I6] | keine in der Anwendung (siehe Hinweis unten); das Fenster des Log-Speichers (RC-LOG-SEC, 27 Tage). Die Tabelle `audit_log` ist nicht dieses Feld (siehe §2.1) |
| `security_nopii_logs_days` | 27 | **30** | Betreiber-Obergrenze 30 Tage [D R29-I6]; Betreiberwert [R31-I4a] | bisher keine in der Anwendung (siehe Hinweis unten) |

> **Betreiber-Obergrenze 30 Tage [D R29-I6] (R29-RETENTION-30-K).** Keine Log-Klasse wird
> länger als 30 Tage aufbewahrt. Die Obergrenzen betragen 29 Tage dort, wo ein täglicher
> Purge das Fenster durchsetzen würde (29 Tage + 24 h Takt = 30 Tage);
> `security_nopii_logs_days` behält die Obergrenze 30.
> **In gremion-ui bereinigt nichts nach einem der vier Felder** (TASK-033-a): Der
> prozessinterne Purge-Takt für `audit_log` ist entfernt, und kein Feld wird gelesen, um
> etwas zu löschen. Die Werte sind die festen Fenster des Log-Speichers (Loki, aus dem
> Register gerendert) und des Löschkonzept-Textes; der Tab „Einstellungen“ und das erzeugte
> Löschkonzept sagen das auch. Das einzige Datenbankfenster, das der tägliche Host-Purge
> anwendet, ist `plt.job_run`: 29 Tage (RC-OPS-RUN folgt RC-LOG-APP, 30 Tage regulär und als
> Obergrenze, abzüglich des täglichen Takts). Die Logs von Edge und Identity-Provider sind
> unabhängig davon begrenzt und halten die Obergrenze bereits ein: rohe Zugriffs- und
> Traefik-Logs 14 Tage, pseudonymisierte Sicherheits- und Retained-Logs höchstens
> 29 Tage 2 h 5 min, Keycloak-Login- und Admin-Events 29 Tage
> (`docs/log-retention-policy.md`, „Upper bound“).

### 2.1 `audit_log` (Postgres): ein Governance-Nachweis, nie durch einen Timer bereinigt

Das Postgres-`audit_log` ist die globale, manipulationserkennbare Audit-Spur der Governance,
die die Audit-Oberfläche der Betreiber:innen und externe Compliance-Prüfer:innen heranziehen.
**Es ist ein Governance-Nachweis** (RC-GOV-CHAIN in
[`compliance/retention-catalogue.md`](compliance/retention-catalogue.md); Betreiberentscheidung
vom 2026-10-28): Kein Timer löscht daraus, es gehört nicht zu den vier oben genannten Log-Stufen,
und die Anwendungsrolle kann ausschließlich anhängen.

- **Tabelle:** `audit_log` (Spalten: `id`, `created_at`, `user_id`, `field`,
  `old_value`, `new_value`, `correlation_id`, dazu die Kettenspalten
  `prev_hash` / `row_hash`).
- **Schreibzugriff:** `writeAuditEntry` in
  [`gremion-ui/src/lib/server/audit-db.ts`](../gremion-ui/src/lib/server/audit-db.ts).
  Schreibvorgänge der Governance-Domäne (Einstellungsänderungen, Bereitstellung von Gremien
  und Organisationseinheiten, Protokoll- und Beschlussereignisse) landen alle hier. Der Akteur
  (`user_id`) ist die UUID einer Person oder das Principal `<token>-service` einer Komponente,
  nie ein Name (Migration 0061, TRD-147); eine Sitzung ohne `sub` wird bereits am Eingang
  (`hooks.server.ts`) abgewiesen, sodass nie ein Akteur erfunden wird.
- **Manipulationserkennung (Governance-Invariante INV-1):** Ein `BEFORE INSERT`-Trigger
  verkettet jede Zeile per Hash: `row_hash = sha256(prev_hash || canonical(row))`,
  serialisiert je Datenbank über ein Advisory-Xact-Lock
  ([`gremion-ui/migrations/0043_audit_log_hash_chain.sql`](../gremion-ui/migrations/0043_audit_log_hash_chain.sql)).
  `verifyAuditChain()` (in `audit-db.ts`) ruft den datenbankinternen Prüfer
  `audit_log_verify_chain()` auf und liefert die ID der ersten gebrochenen Zeile oder
  `{ ok: true }`, wenn die Kette intakt ist.
- **Nur anhängend (append-only):** `ensureKernelAuditAppendOnly` (`packages/tenant-store`)
  entzieht PUBLIC, der App-Rolle und der Owner-Rolle DELETE, UPDATE und TRUNCATE auf
  `audit_log` (und jeden Schreibzugriff auf den Kettenanker). Das geschieht über den
  gehärteten Admin-Pfad (fixierter `search_path`, serverseitiges `format('%I')`, qualifizierte
  Namen) bei der Bereitstellung und bei `reconcile` (Prüfung `audit-append-only`). Bis TASK-192
  ist die App-Rolle Mitglied der Owner-Rolle; das ist daher eine Hürde gegen einen Fehler oder
  eine verirrte Anweisung, keine Isolation gegenüber einem Mandanten, der als sein eigener
  Owner beliebiges SQL ausführt.
- **Löschersuchen:** werden durch Schwärzung beantwortet, nicht durch Löschen der Kette
  (Katalog §8).
- **Kein Purge:** gremion-ui plant keinen Purge ein (`purgeAuditLogsOlderThan` und der
  prozessinterne Takt `audit-retention` sind entfernt), und der Host-Job
  `gremion-purge.timer` (`purge-run`) tut es ebenso wenig: `PURGE_RULES` enthält keine Regel
  für `audit_log`, und ein Test schlägt fehl, sobald eine auftaucht. Die SQL-Funktion
  `audit_log_purge_before` aus Migration 0059 bleibt definiert, hat aber keinen Aufrufer.

### 2.2 Aufbewahrung je Modul

Der Kernel besitzt die Daten der Feature-Module nicht. Ein Modul, das personenbezogene Daten
speichert, bringt seine eigenen Aufbewahrungsfenster und Purge-Jobs zusammen mit seinem Schema
mit; eine Mandantenlöschung erreicht es über die Wege aus §3. Die Fenster jedes Moduls sind
Zeilen von [`compliance/retention-catalogue.md`](compliance/retention-catalogue.md) (Übergabe,
das seine Daten in einer eigenen Datenbank `t_<hex32>__handover` hält: RC-HND-TRACK und
RC-HND-SNAP). Der Kernel garantiert nur die Fenster der obigen Tabelle und den
Crypto-Shredding-Vertrag bei Mandantenlöschung.

### 2.3 Dateien in Nextcloud: Papierkorb, Versionen und unvollendete Uploads

Wo das Dateimodul läuft, liegen die Dateiinhalte in Nextcloud, und die
Hintergrundaufgaben von Nextcloud (alle 5 Minuten, der Dienst `nextcloud-cron`)
lassen sie verfallen. Der Kernel setzt dort keine Aufbewahrung: Es gelten die
ausgelieferten Voreinstellungen von Nextcloud, keine Fenster dieses Dokuments.

- **Papierkorb** (`trashbin_retention_obligation`, Voreinstellung `auto`): Eine
  gelöschte Datei wird nicht allein wegen ihres Alters entfernt. Sie bleibt im
  Papierkorb, bis im Konto oder im Gruppenordner der Platz knapp wird.
- **Versionen** (`versions_retention_obligation`, Voreinstellung `auto`): Ältere
  Versionen einer Datei werden ausgedünnt, am Ende auf eine je Tag für 30 Tage und
  danach eine je Woche. Im Gruppenordner erledigt das eine Aufgabe regelmäßig,
  während die Versionen altern. In einem persönlichen Konto geschieht es, wenn die
  Datei das nächste Mal gespeichert (oder verschoben, oder eine alte Version
  wiederhergestellt) wird; eine Datei, die niemand mehr anfasst, behält also die
  vorhandenen Versionen. Ein Höchstalter ist nicht gesetzt.
- **Unvollendete Uploads** werden entfernt, sobald sie mindestens 24 Stunden alt sind,
  spätestens etwa zwei Tage nach dem letzten Teil, **gelöschte
  Kalendereinträge** nach 30 Tagen endgültig.

Braucht ein Verantwortlicher eine feste Frist für Papierkorb oder Versionen, setzt
der Betreiber sie in Nextcloud (`occ config:system:set`);
[`ops/pilot-services.md`](ops/pilot-services.md) führt auf, was die Aufgaben tun.

---

## 3. Mandantenlöschung: Crypto-Shredding-Vertrag

Das Löschen eines Mandanten muss sämtliche personenbezogenen Daten des Mandanten unwiederherstellbar
machen, einschließlich der bereits in Backups geschriebenen Daten. Der Kernel erreicht das mit
der Reihenfolge **Crypto-Shredding zuerst** statt mit einem weichen Statuswechsel.

- **Umsetzung:**
  [`gremion-ui/src/lib/server/tenant/provisioner/lifecycle.ts`](../gremion-ui/src/lib/server/tenant/provisioner/lifecycle.ts)
  (`deleteTenant`). Es ist reine Orchestrierung über injizierte Abhängigkeiten (ein
  Secret-Shredder, Executoren zum Löschen der Kernel- und der Governance-Datenbank, ein
  Shred-Plan je Leaf-Modul, das Löschen des Keycloak-Realms und Registerfunktionen); die
  Betreiber-CLI (`scripts/tenant-provision.ts`) liefert die echten Abhängigkeiten.

Die Reihenfolge ist fail-closed, und jeder Schritt ist idempotent und auch auf einen Mandanten im Endzustand
gefahrlos anwendbar:

1. **Status -> `deleting`** *vor* dem ersten zerstörenden Schritt, damit ein Absturz mitten in
   der Sequenz einen sichtbaren, fortsetzbaren Zustand der Control Plane hinterlässt. Der
   Mandanten-Resolver löst nur Zeilen mit `active` auf; ein Mandant in `deleting` ist daher
   sofort nicht mehr auflösbar, und während des Abbaus gibt es keine veraltete Auflösung.
2. **Zuerst den Backup-Schlüssel des Mandanten crypto-shreddern.** Der Backup-Schlüssel ist
   der einzige maßgebliche Ort der Backup-Verschlüsselung dieses Mandanten; seine Vernichtung
   macht sofort **jedes** Backup unbrauchbar, das der Mandant je geschrieben hat. Derselbe
   Schritt vernichtet jede aktive Credential-Datei des Mandanten (das
   Verbindungs-Secret der Datenebenen-DB und jedes Secret eines Confidential Clients). Das
   Vernichten einer bereits fehlenden Datei ist ein No-Op, ein erneuter Lauf ist also sicher.
3. **Datenbanken löschen.** Die Kernel-Datenbank `t_<hex32>__kernel` mit ihren drei Rollen,
   dann die Governance-Datenbank `t_<hex32>__governance` mit ihren drei Rollen
   (`DROP DATABASE … WITH (FORCE)`, idempotent; die Namen folgen der Mandanten-ID, nie dem Slug).
4. **Die Shred-Pläne der Leaf-Module ausführen.** Für jedes auf der Installation bereitgestellte
   Leaf-Modul (content, publishing, finance) entfernt das Löschen die Katalogzeile des Mandanten und
   löscht dann seine Slug-Datenbank; beides ist idempotent. Ein Leaf, das nicht Teil der
   Installation ist, wird im Ergebnis als nicht bereitgestellt genannt. Ein bereitgestelltes Leaf,
   dessen Server keine nutzbaren Admin-Zugangsdaten hat, lehnt das Löschen ab, bevor etwas
   geändert wird, und ein echter Fehler bricht das Löschen ab, **bevor** der Tombstone
   geschrieben wird; der Mandant bleibt dann in `deleting`, und das Löschen lässt sich
   wiederholen. Die Betreiber-CLI lehnt das Löschen außerdem ab, solange der Mandant noch eine
   Moduldatenbank hat, die noch nicht gelöscht ist (auch eine gesperrte innerhalb ihrer Karenz);
   diese Datenbanken löscht der Karenz-Job (Aufbewahrungskatalog, RC-MOD-EXPORT).
5. **Keycloak-Realm löschen** (`DELETE /admin/realms/<realm>`; ein 404 ist ein No-Op). Damit
   verschwinden die Identitäten, Sitzungen und Event-Tabellen des Mandanten.
6. **Gemeinsame Subsysteme markieren.** Nextcloud und Matrix teilen sich alle Mandanten der
   Installation und lassen sich von diesem Skript nicht abbauen; das Löschen vermerkt sie im
   Provisionierungs-Ledger als manuell abzubauen und nennt sie in seinem Ergebnis.
7. **Tombstone:** Status -> `deleted` (Endzustand), und die Laufzeitinstanz wird verdrängt.

**Die Wiederverwendung von Bezeichnern ist verboten (Schutz gegen Subdomain-Takeover).** Der
Tombstone ist endgültig: Die erneute Bereitstellung eines gelöschten Slugs wird abgelehnt
(abgesichert in [`packages/provisioning/src/customer.ts`](../packages/provisioning/src/customer.ts)), und ein erneutes Löschen einer Tombstone-Zeile
ist ein No-Op, der den Endzustand respektiert. Der Slug bleibt für immer reserviert.

**Jeder Mandant ist löschbar, auch ein Slug namens `default`:** Es gibt keinen Bootstrap-Mandanten
(TASK-042), `deleteTenant` kennt also keine Slug-Ausnahme.

---

## 4. Datenisolation je Mandant

Das Crypto-Shredding beim Löschen ist nur deshalb vollständig, weil die Daten jedes Mandanten
von Anfang an physisch isoliert sind. Der Anlegepfad für Kunden (im Control-Panel gestartet; die
Schrittmaschine in [`packages/provisioning`](../packages/provisioning/src/customer.ts) mit ihren
Adaptern in
[`gremion-ui/src/lib/server/tenant/provisioner/customer-adapters.ts`](../gremion-ui/src/lib/server/tenant/provisioner/customer-adapters.ts))
gibt jedem Mandanten:

- seine **eigene Postgres-Kernel-Datenbank** (`t_<hex32>__kernel`, drei Rollen) und seine eigene
  Governance-Datenbank (`t_<hex32>__governance`), benannt nach der Mandanten-ID, wobei die
  Zugangsdaten in einer mandantenspezifischen Secret-Datei liegen (nie in der gemeinsamen
  Control-Plane-DB);
- seinen **eigenen Keycloak-Realm** (Identitäten, Sitzungen, OIDC-Clients, Event-Tabellen),
  gesetzt auf `sslRequired:'all'`;
- seinen **eigenen Backup-Verschlüsselungsschlüssel**, das Ziel des Crypto-Shreddings aus §3;
- seine eigenen Secrets für Confidential Clients.

Weil Daten, Credentials und Backup-Schlüssel allesamt mandantenspezifisch sind, kann der
Purge oder das Löschen eines Mandanten nie einen anderen berühren, und ein einzelnes
Crypto-Shredding macht genau die Backups eines Mandanten unbrauchbar.

---

## 5. Verweis auf das Löschkonzept

Das deutschsprachige Löschkonzept, das für Anfragen betroffener Personen erforderlich ist,
wird **bei Bedarf erzeugt**. Die Angaben zur bzw. zum Verantwortlichen, zur bzw. zum
Datenschutzbeauftragten und zum Zweck stammen aus der aktuellen Konfiguration des Mandanten; die
**Löschfristen sind die festen Fenster des Produkts** (`RETENTION_DEFAULTS`, durch Tests an das
Register des Log-Speichers und an den Katalog gebunden). Ein gespeicherter Wert
`config.retention.*`, den nichts durchsetzt, kann daher nie als Frist ausgegeben werden, die
nicht angewendet wird.

- **Generator:** `generateLoeschkonzept(config, asOf)` in
  [`gremion-ui/src/lib/server/loeschkonzept.ts`](../gremion-ui/src/lib/server/loeschkonzept.ts).
- **Eingaben:** die mandantenspezifischen Felder `compliance.controller_*` /
  `compliance.dpo_*` / `compliance.purpose_description`. Der gespeicherte Block `retention`
  wird **nicht** gelesen.
- **Ausgabe:** ein Markdown-Dokument mit: verantwortlicher Stelle (`§1`),
  Verarbeitungszweck und Rechtsgrundlage nach Art. 6 DSGVO (`§2`), Aufbewahrungstabelle je
  Datenkategorie (`§3`; die Spalte „Grundlage“ nennt die Betreiber-Obergrenze, und eine Stufe
  ohne Purge-Verbraucher trägt den Hinweis `RETENTION_CAVEATS`, dass es sich um Konfiguration
  und nicht um ein durchgesetztes Löschfenster handelt; eine weitere Zeile stellt fest, dass
  die Tabelle `audit_log` ein Governance-Nachweis (RC-GOV-CHAIN) ist, den kein Timer löscht),
  technischen Löschmechanismen (`§4`: IP-Pseudonymisierung, Vector + logrotate, verschlüsselte
  Backups mit automatischer Bereinigung, tägliche Rotation des Pseudonymisierungsschlüssels,
  tägliche Löschung der Betriebszeilen durch den Host-Job) sowie der Aussage, dass die Fristen
  fest sind und sich nur mit einer Programmversion ändern (`§5`).

Wird `GremionConfig.retention` um eine neue Aufbewahrungskategorie erweitert, **muss** die
Vorlage des Löschkonzepts in derselben Änderung erweitert werden, sonst weist das erzeugte
Dokument betroffenen Personen die Aufbewahrung unvollständig aus.

---

## 6. Harte Obergrenzen

`writeConfig` ([`config.ts`](../gremion-ui/src/lib/server/config.ts)) begrenzt bei jedem PATCH
jedes Aufbewahrungsfeld auf sein Richtlinienmaximum, und `readConfig` tut dasselbe mit einem
gespeicherten Wert:

```ts
// gremion-ui/src/lib/retention-tiers.ts — the one place the numbers live
RETENTION_CAPS = { access_logs_days: 29, app_logs_days: 29,
                   security_logs_days: 29, security_nopii_logs_days: 30 }
```

Betreiber-Obergrenze 30 Tage [D R29-I6]: Die Obergrenzen betragen 29 Tage dort, wo ein
täglicher Purge das Fenster durchsetzen würde (29 Tage + 24 h = 30 Tage), und 30 Tage für die
Stufe ohne personenbezogene Daten (§2). Die Obergrenzen beschränken, was `writeConfig`
speichert; die Settings-API nimmt keinen Schlüssel `retention` an (§2), sie schützen also vor
einer von Hand bearbeiteten Konfigurationsdatei, nicht vor einer Oberfläche.

Weitere harte Grenzen ohne Bezug zur Aufbewahrung, die in derselben Funktion durchgesetzt
werden:

- `backups.retention_days` ist nach unten auf **7** begrenzt (`Math.max(7, ...)`); ein Mandant
  kann Backups also nicht abschalten, indem er das Fenster auf null setzt.
- Die IDs aus `REQUIRED_MODULES` werden bei jedem Schreibvorgang fest auf `true` gesetzt. Im
  reinen Governance-Kernel ist diese Menge **leer** (`core` und `governance` sind nicht
  abschaltbare Manifeste und keine Einträge in `REQUIRED_MODULES`), der Kernel erzwingt also
  kein Feature-Modul; ein Feature-Modul steuert seine eigenen erforderlichen IDs bei, wenn es
  vorhanden ist.
- `setup_complete` ist nur anhängend (`current.setup_complete || update === true`): Ist es
  einmal gesetzt, setzt kein Schreibzugriff auf die Konfiguration es zurück.

Es gibt keine Oberfläche, um eine Obergrenze anzuheben. Um sie zu ändern, ist
`gremion-ui/src/lib/retention-tiers.ts` zu bearbeiten (die Settings-API, der Tab „Einstellungen“
und `infra/hardening/values.yaml` folgen ihr; ein Guard-Test schlägt fehl, wenn eine davon eine
eigene Kopie führt), die Vorlage des Löschkonzepts zu erweitern (§5) und §2 dieses Dokuments
zu aktualisieren.
