<!-- i18n-sync: source=README.md sha256=715f8ae3bbbb4aa3b048a672d9a76958338cbd05663d0b2f51aab5a3a414103c -->
[English](./README.md) | **Deutsch**

# messaging

Chaträume und Videoanrufe. Die Kernel-App liefert die Seiten und die API; der Leaf ist ein
dünner, zustandsloser Proxy zum Matrix-Homeserver (Synapse) und zu LiveKit, der im Namen der
jeweiligen Person mit deren eigenem Matrix-Token auftritt. Das Verzeichnis enthält außerdem das
Synapse-Image und dessen Konfiguration, sodass der Homeserver mit dem Kernel-Baum ausgeliefert
wird. Status: **unterstützt** ([docs/modules.de.md](../../docs/modules.de.md)).

| | |
|---|---|
| Verzeichnis / `module.json`-ID | `messaging` |
| Manifest-ID (Schlüssel in `config.modules`) | `messages` |
| Paket | `messages-service` |
| Navigation | Segment `/messages` (Mindestrolle: Mitglied); ein zusätzlicher Eintrag `/messages/manage` ("Raeume", Administrator:innen des Rats) |
| Leaf-Service | ja, zustandslos (keine Datenbank, kein NATS, kein Scheduler), lauscht auf `PORT` (Standard 8080) |
| Plattform-Server | Synapse, mit PostgreSQL-Dienst `messaging-postgres` und Datenbank `synapse` (`module.json`) |

## Aufbau

| Pfad | Inhalt |
|---|---|
| `app/` | Die In-Process-Hälfte, über `gremion-ui/src/` gelegt: Seiten, API-Routen, Endpunkte für Element Call und LiveKit, Push-Endpunkt, Matrix-Token-Routen, Backend-Port, Manifest. |
| `src/` | Der Leaf: `http/` (Server, Guard, Abhängigkeiten), `matrix/` (Client), `operations.ts`. |
| `synapse/` | Das Synapse-Image: `Dockerfile`, Vorlage `homeserver.yaml`, `render-homeserver.sh`, `entrypoint.sh`, `bootstrap.sh`, `db-preflight.py`, `inject-jwt-key.py`, `healthcheck.sh`, `log.config`, `postgres-init/10-synapse-db.sh` sowie ein eigenes `test/`. |
| `test/` | Unit- und Integrationstests des Leafs. |

## Routen und API-Oberfläche

Kernel-App (`app/routes/`):

| Route | Methoden |
|---|---|
| `/messages`, `/messages/manage` | Seiten |
| `/api/messages/sync` | GET |
| `/api/messages/rooms` | GET, POST |
| `/api/messages/rooms/[roomId]` | PATCH, DELETE |
| `/api/messages/rooms/[roomId]/{archive,unarchive,read}` | POST |
| `/api/messages/rooms/[roomId]/messages` | GET, POST |
| `/api/messages/rooms/[roomId]/messages/[eventId]` | DELETE |
| `/api/messages/rooms/[roomId]/polls` | POST |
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
| `/api/internal/push` | POST (Callback für Push-Benachrichtigungen) |

Leaf (`src/operations.ts`), Guard mit gemeinsamem Geheimnis außer bei `/healthz`, alle `POST`:
`/api/v1/messages/{sync,rooms,list,send,redact,read,typing}`, `/api/v1/messages/media/{download,upload}`,
`/api/v1/video/{token,meeting-room,openid-token,widget-action}` und
`/api/v1/auth/{matrix-token,matrix-device}`. Umfragen und die Nachricht mit Dateien haben keine
eigene Leaf-Operation: `messages/list` liest auch eine einzelne Umfrage, die IDs der Enden einer
Umfrage oder ein einzelnes Ereignis, und `messages/send` sendet auch ein Umfrage-Ereignis oder eine
Nachricht mit Dateien.

## Verpasste Nachrichten

Ein Sync enthält nur einen Teil eines Raums: beim Öffnen des Streams 30 Nachrichten, Umfragen und
Löschungen, im laufenden Betrieb 50 Ereignisse. Schneidet der Chat-Server einen Verlauf ab
(`timeline.limited`), nennt der Sync für diesen Raum, wo der Verlauf vor dem Stapel beginnt
(`cutOffAt`, das `prev_batch` des Chat-Servers), sowohl in `/api/messages/sync` als auch in
`messages/sync` des Leaf.

Enthält ein solcher Stapel nichts, was die Seite schon zeigt, markiert die Seite die Stelle in der
Liste: Dort können Nachrichten fehlen. Dasselbe tut sie, wenn eine Verlaufsseite ab der neuesten
Nachricht nichts erreicht, was beim Anfragen schon vorhanden war. Eine Antwort des Verlaufs, die vor
dem Markieren einer Stelle angefragt wurde, verwendet sie nicht; ein Klick fragt dann erneut, und
solange die Liste leer ist, fragt die Seite von selbst erneut. Das Fehlende wird
nur auf Wunsch geladen, eine Seite des Verlaufs je Klick (höchstens drei Anfragen, wenn Seiten nichts
Neues bringen), bis eine Seite an das Vorhandene anschließt. Die Lesestelle bleibt. Auch der Knopf
am Anfang der Liste nimmt eine Markierung weg, sobald seine Seiten bis zum Eintrag vor der Stelle
zurückreichen, sofern sie an eine Seite ab der neuesten Nachricht anschließen, die nach dem Markieren
der Stelle gelesen wurde. Die Zeile für den Beginn eines Raums erscheint erst, wenn der Verlauf ihn
erreicht hat.

## Umfragen

Eine Chat-Umfrage ist ein Stimmungsbild, kein Beschluss
([`docs/compliance.de.md`](../../docs/compliance.de.md) §1.3 sagt, was gespeichert wird und wer Namen
sieht).

- **Ereignisse** aus MSC3381 unter ihren instabilen Namen: `org.matrix.msc3381.poll.start`,
  `.response` und `.end`. Die stabilen Namen (`m.poll.*`) gehören zu einer späteren Raumversion und
  werden nicht gelesen.
- **Start-Ereignis.** Frage, 2 bis 20 Antworten, ob mehrere Antworten erlaubt sind und ob das Ergebnis
  bis zum Ende verborgen bleibt. Unser eigener Schlüssel `org.gremion.poll.show_voters` verlangt ein
  Ergebnis mit Namen; ohne ihn enthält das Ergebnis nur Anzahlen. Bearbeitungen einer Umfrage werden
  nicht übernommen. Andere Matrix-Apps finden im Ereignis einen Klartext aus Frage und Antworten.
- **Enddatum.** Freiwillig: unser eigener Schlüssel `org.gremion.poll.ends_at`, in Millisekunden seit
  1970. Die Route zum Anlegen nimmt einen Zeitpunkt, der nach der Uhr des Servers in der Zukunft und
  höchstens ein Jahr (366 Tage) voraus liegt, und beantwortet alles andere mit 400 `invalid_end`. Er
  wird später nicht geändert. Wenn er erreicht ist, wird nichts gesendet: Wer die Umfrage liest, nimmt
  das erste gültige Ende-Ereignis oder das Datum als Ende, je nachdem, was früher war, sobald dieser
  Zeitpunkt erreicht ist (`pollEndedAt` in `poll-events.ts`). Ab dann zählen spätere Stimmen nicht,
  eine Stimmabgabe wird mit `poll_ended` beantwortet und ein verborgenes Ergebnis wird gezeigt. Die
  erstellende Person kann die Umfrage weiterhin früher beenden. Ein Wert, der vom Start-Ereignis aus
  gesehen kein solcher Zeitpunkt ist (mit einer Minute Spielraum), wird übergangen. Die Karte einer
  offenen Umfrage fragt das Ergebnis neu ab, wenn der Zeitpunkt erreicht ist. **Bekannte Grenze:**
  Andere Matrix-Apps kennen das Datum nicht. Sie zeigen die Umfrage als offen oder lassen ein
  verborgenes Ergebnis verborgen und nehmen vielleicht noch Stimmen an; Gremion zählt diese nicht.
- **Löschen.** Eine Umfrage wird über dieselbe Route gelöscht wie eine Nachricht. Sie löscht den
  Start und danach die Ende-Ereignisse, deren Text Frage, Antworten und Anzahlen enthält
  ([`docs/compliance.de.md`](../../docs/compliance.de.md) §1.3 sagt, welche Enden und wann eines
  bleibt).
- **Stimmen** werden über die Relationsliste des Start-Ereignisses gelesen. Je Person zählt die neueste
  Stimme vor dem Ende.
- **Verlauf.** Stimmen und Enden fehlen im ersten Sync und im Verlauf. Der erste Sync betrachtet
  höchstens die neuesten 300 Ereignisse eines Raums, und die Seite füllt sich aus dem Verlauf auf. Ein
  laufender Sync nennt die Umfragen, die eine Stimme oder ein Ende erhalten haben, und die Seite fragt
  ihre Ergebnisse neu ab.
- **Ungelesen.** Mit der Einstellung `msc3381_polls_enabled` des Chat-Servers zählt eine neue Umfrage
  als ungelesen. Stimmen und beendete Umfragen zählen nicht.

## Dateien

| | Typen |
|---|---|
| Im Chat angezeigt | Bilder in JPEG, PNG, GIF, WebP und AVIF; Videos in MP4, WebM und QuickTime; Ton in MP3, M4A, Ogg, WebM und WAV |
| Nur zum Herunterladen | HEIC, PDF, reiner Text (`.txt`), Word, Excel und PowerPoint (`.docx`, `.xlsx`, `.pptx`), OpenDocument (`.odt`, `.ods`, `.odp`); Bilder und Videos, die als „Datei“ gesendet werden |
| Abgelehnt | alles andere, darunter SVG, HTML und Office-Dokumente mit Makros |

Der Typ wird aus den Bytes der Datei gelesen. Der Name zählt nur bei reinem Text, bei
Office-Dokumenten und bei MP4. Bei WebM sagt die Seite, ob es Ton oder Video ist. Eine MP4-Datei mit
einer allgemeinen Kennung wie `mp42` oder `isom` gilt als Ton, wenn ihr Name auf `.m4a` oder `.m4b`
endet oder die Seite es sagt, außer sie hat eine Videospur.

**Grenzen.**

- 20 MB je Datei.
- Eine Nachricht enthält bis zu 20 Fotos und Videos oder eine andere Datei, mit bis zu 2000 Zeichen
  Text.
- Je App-Prozess laufen drei Uploads einer Person gleichzeitig und insgesamt 120 MB angekündigte
  Uploads. Hat in den letzten 10 Minuten ein anderer Kunde einen Upload angefragt, bekommt ein Kunde
  keinen neuen Upload, der ihn davon über 78 MB brächte; laufende Uploads laufen weiter. Ein Upload,
  der keinen Platz bekommt, wird mit `busy` und `Retry-After` beantwortet.
- Ein Upload endet mit `upload_timeout` nach 60 Sekunden ohne ein Byte oder nach einer Zeit, die sich
  aus seiner angekündigten Länge ergibt: 120 Sekunden, beim größten bis zu etwa 524 Sekunden.
- Eine Tagesmenge je Person ist nicht eingestellt. Wer eine setzen will, trägt `media_upload_limits`
  (eine Liste aus `time_period` und `max_size`) in
  [`synapse/homeserver.yaml`](./synapse/homeserver.yaml) ein und baut das Synapse-Image neu. Die
  Upload-Route antwortet dann mit `upload_limit`. Die Render-Tests in `synapse/test` und ihre
  Golden-Dateien sind dann ebenfalls anzupassen.

**Vom Upload zur Nachricht.** `POST .../media` speichert eine Datei auf dem Chat-Server und antwortet
mit einer Quittung: signiert, an Raum und Person gebunden, 60 Minuten gültig. `POST .../files` baut
eine Nachricht nur aus Quittungen, der Server übernimmt also keine Dateiadresse von der Seite. Sync
und Verlauf führen die Dateien einer Nachricht ohne ihre Adressen auf. `DELETE .../media` entfernt
Uploads, die nicht gesendet wurden. Es lehnt ab und entfernt nichts, wenn eine Quittung abgelaufen
ist (`upload_expired`), die Person kein Mitglied des Raums mehr ist (`forbidden`), der Raum
archiviert ist (`room_archived`) oder eine Nachricht der Person im Raum eine der Dateien enthält
(`file_sent`).

**In Matrix.** Eine Nachricht mit einer Datei hat die Standardform. Eine Nachricht mit mehreren Dateien
trägt die Standardfelder der ersten und alle unter `org.gremion.message.files`
(`{ text, items }`). Eine andere Matrix-App zeigt die erste Datei, mit dem Text und allen Dateinamen.

**Herunterladen.** Die Adresse `.../messages/[eventId]/files/[index]` nennt eine Nachricht und die
Stelle der Datei darin. Jede Anfrage prüft Anmeldung, Mitgliedschaft und Nachricht. Die Antwort ist
immer ein Anhang, mit `nosniff` und einer Content-Security-Policy mit Sandbox, und ein Typ außerhalb
einer festen Liste geht als `application/octet-stream` hinaus. Ein Byte-Bereich wird mit 206
beantwortet, was Video-Player nutzen, ein Bereich außerhalb der Datei mit 416.

**Service-Modus.** Ein Aufruf des Leafs hat 5 Sekunden, und eine Datei reist darin als base64. Für
große Dateien ist das zu kurz.

## Erneutes Senden

Ein Text, eine Nachricht mit Dateien und eine neue Umfrage lassen sich nach einer verlorenen Antwort erneut
senden und stehen dann einmal im Raum. Die Seite erzeugt für jede davon eine Sende-ID und behält sie, solange
derselbe Inhalt erneut versucht wird. Der Server bildet aus Sende-ID und Inhalt einen Schlüssel und legt ihn
im Ereignis ab (`org.gremion.send_id`). Die Seite sagt, welche Anfrage der erste Versuch einer Sende-ID ist
(`firstTry`): Diese wird sofort gesendet, weil noch nichts im Raum einen neuen Schlüssel tragen kann. Vor jeder
anderen Sendung mit Sende-ID liest der Server die neuesten Ereignisse dieser Art, die die absendende Person in
diesem Raum geschickt hat, und eine Wiederholung antwortet mit dem ersten. Eine Nachricht mit Dateien wird bei
jedem Versuch nachgeschlagen. Der Schlüssel steht im Ereignis und übersteht so ein neues Chat-Token, einen
Neustart und einen Wechsel des App-Prozesses. Eine Anfrage ohne Sende-ID wird gesendet, wie sie ist: Derselbe
Text oder dieselbe Umfrage, zweimal gesendet, steht zweimal da.

Die Seite sagt, dass keine Antwort kam, und behält den Text im Feld oder die Umfrage im Dialog. Auf einen Text
oder eine Umfrage wartet sie höchstens 30 Sekunden. Wird ein späterer Versuch abgelehnt, sagt die Seite
trotzdem, dass der Text oder die Umfrage vielleicht schon im Raum steht.

Grenzen:

- Die Seite hält die Sende-ID nur im Speicher. Nach einem Neuladen, nach dem Leeren des Feldes oder des
  Dialogs, nachdem ein anderer Text oder eine andere Umfrage gesendet wurde und in einem anderen Raum sind
  dieselben Worte eine neue Nachricht. Ein Feld, das geleert oder geändert wird, während sein Text noch
  unterwegs ist, zählt erst zwei Minuten, nachdem die Antwort ausblieb: Stehen dieselben Worte vorher wieder
  darin, behalten sie die Sende-ID, auch wenn sie später gesendet werden.
- Ein Schlüssel wird mindestens 65 Minuten lang gefunden. Das Lesen endet mit der ersten Seite von 100
  Ereignissen, die so weit zurückreicht; eine spätere Wiederholung kann deshalb ein zweites Mal dastehen.
- Die Wiederholung eines Textes oder einer Umfrage und jede Nachricht mit Dateien wird nicht gesendet, wenn
  die Person innerhalb dieser 65 Minuten mehr als 1.000 Nachrichten (oder Umfragen) in einem Raum geschickt
  hat oder wenn die früheren Ereignisse nicht gelesen werden können.
- Zwei Sendungen mit demselben Schlüssel, die gleichzeitig laufen, werden nur unter demselben Chat-Token zu
  einer. Unter zwei Tokens, etwa bei zwei App-Prozessen oder einem inzwischen erneuerten Token, können beide
  erscheinen.
- Eine gelöschte erste Nachricht oder Umfrage wird nicht erkannt: Die Wiederholung kann erneut erscheinen.
- Eine Umfrage, deren Enddatum beim erneuten Senden vorbei ist, wird mit `invalid_end` beantwortet, auch wenn
  die erste Sendung sie angelegt hat.
- Die Wiederholung eines Textes oder einer Umfrage und jede Nachricht mit Dateien lesen vor dem Senden den
  Raum: bis zu zehn Seiten zu je 100 Ereignissen.
- Eine App eines früheren Releases ignoriert die Sende-ID eines Textes oder einer Umfrage, ein
  Messages-Service eines früheren Releases die einer Umfrage. Bei einem Text liest ein solcher Service den
  Raum unter Umständen auch vor dem ersten Versuch.

## Migrationen

Keine für die eigenen Daten des Moduls (`database: null`). Die Synapse-Datenbank legt das
initdb-Skript `synapse/postgres-init/10-synapse-db.sh` beim ersten Start von
`messaging-postgres` an: eine Rolle `synapse` ohne Superuser-Recht und eine Datenbank `synapse`
mit der Kollation `C`. Das Skript bricht die erste Initialisierung ab, wenn
`SYNAPSE_DB_PASSWORD` leer ist. Bei jedem Start von Synapse prüft `db-preflight.py` die
Kollation und die PostgreSQL-Hauptversion.

## Konfiguration

Kernel-App und Leaf:

| Variable | Bedeutung |
|---|---|
| `MESSAGES_BACKEND` | `inprocess` (Standard) oder `service`; jeder andere Wert wird abgelehnt. |
| `MESSAGES_SERVICE_URL`, `INTERNAL_MESSAGES_SECRET` | Basis-URL des Leafs und gemeinsames Geheimnis (`x-internal-auth`). |
| `MATRIX_URL` | Interne URL des Homeservers; ist sie nicht gesetzt, gibt der Leaf eine Warnung aus und weicht auf `http://matrix:8008` aus. |
| `MATRIX_PUBLIC_URL` | URL des Homeservers, wie der Browser sie erreicht. |
| `SYNAPSE_SERVER_NAME`, `SYNAPSE_ADMIN_TOKEN`, `SYNAPSE_ADMIN_BOT_USER_ID` | Name des Homeservers, Admin-Zugriffstoken, ID des Bots für die Raumverwaltung. |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Zugangsdaten für LiveKit-Beitrittstokens. Pflichtgeheimnis: Der Leaf startet nicht, wenn `LIVEKIT_API_SECRET` oder `SYNAPSE_ADMIN_TOKEN` nicht gesetzt oder leer ist. |
| `ELEMENT_CALL_INTERNAL_URL`, `PUBLIC_ELEMENT_CALL_URL` | Element Call, intern und aus Sicht des Browsers. |
| `INTERNAL_PUSH_SECRET`, `GOOGLE_SERVICE_ACCOUNT_JSON` | Geheimnis des Push-Endpunkts; Dienstkonto für Firebase Cloud Messaging. |
| `AUTH_SECRET`, `PUBLIC_BASE_URL`, `PORT` | Sitzungsgeheimnis, öffentliche Basis-URL, Listen-Port des Leafs. |

Synapse-Container (`docker-compose.yml`, Dienst `matrix`): `SYNAPSE_SERVER_NAME` und
`MATRIX_PUBLIC_URL` (beide aus `PLATFORM_DOMAIN` abgeleitet), `SYNAPSE_DB_*`,
`SYNAPSE_KEYCLOAK_ISSUER_URL`, `SYNAPSE_KEYCLOAK_FETCH_URL`, `SYNAPSE_OIDC_CLIENT_SECRET`,
`SYNAPSE_REGISTRATION_SHARED_SECRET` (wird nur bei einem Bootstrap-Start gerendert),
`SYNAPSE_ADMIN_BOT_USER_ID`, `SYNAPSE_BOOTSTRAP_MODE`, `SYNAPSE_KC_MAX`, `SYNAPSE_JWT_LOGIN`.
Der Render-Schritt lehnt einen leeren Issuer und jede andere Datenbank als PostgreSQL ab.
`SYNAPSE_JWT_LOGIN` ist `on` (Standard) oder `off`: Mit `off` rendert der Homeserver weder die
JWT-Anmeldung noch den OIDC-Provider, ein Issuer wird nicht gebraucht, und der Health-Check
meldet unhealthy, solange eine der beiden Anmeldearten angeboten wird.

Der PostgreSQL-Server des Moduls ist `messaging-postgres`, der Homeserver ist `matrix`; beide
laufen unter dem Compose-Profil `messaging` (`MESSAGING_PG_USER`, `MESSAGING_PG_PASSWORD`,
`SYNAPSE_DB_PASSWORD`).

## Externe Dienste

- Matrix/Synapse: wird aus diesem Verzeichnis gebaut und vom Profil `messaging` gestartet.
- LiveKit und Element Call für Video: in den Compose-Dateien im Wurzelverzeichnis des
  Repositorys nicht definiert; Betreiber:innen stellen sie bereit.
- Keycloak als OpenID-Provider für Synapse.
- Firebase Cloud Messaging, nur für Push-Benachrichtigungen.

## Aktivieren und Deaktivieren

- Build: im Standard-Build enthalten.
- Pro Kunde: `--enable messaging` beim Anlegen (die Katalog-ID ist die `module.json`-ID; der
  unten genannte Instanzschlüssel ist die Manifest-ID), oder über die Anfragen `enable_module`
  und `disable_module` des Panels ([runbooks/tenant-lifecycle.md](../../docs/runbooks/tenant-lifecycle.md), englisch).
  Die Chat-Umfrage gehört zu diesem Modul und benötigt das Profil `messaging`
  ([pilot/module-defaults.de.md](../../docs/pilot/module-defaults.de.md)).
- Instanzeinstellung: `config.modules.messages = false` beantwortet `/messages` mit der Seite
  für deaktivierte Module, `/api/messages` und `/api/video` mit einem bloßen 403 ohne Inhalt und entfernt
  beide Navigationseinträge.
- Leaf: `docker build -f modules/messaging/Dockerfile .` im Wurzelverzeichnis des Repositorys.
  Synapse: `docker build modules/messaging/synapse` (der Compose-Dienst baut es).

## Löschung einer Person

Der Name geht, der Inhalt bleibt. Der Löschschritt (`app/lib/server/messages/erasure.ts`) schaltet
das Chat-Konto ohne das Erase-Kennzeichen des Chat-Servers ab, wartet, bis das Konto seine Räume
verlassen hat, und entfernt dann Bild und Anzeigenamen. Jeder Schritt lässt sich wiederholen. Die
Antworten des Chats (`sender-names.ts`) zeigen für einen Absender, den die Löschberichte kennen,
dessen Anmeldekonto es nicht mehr gibt oder dessen Chat-Konto abgeschaltet ist, den neutralen Text
für eine gelöschte Person und eine neutrale Absender-ID und nennen ihn auch nicht als Abstimmenden.
Ein Absender, zu dem der Anmeldedienst keine Antwort gegeben hat, für den die Löschberichte nicht
gelesen werden können oder der keinen verwendbaren gespeicherten Namen hat, während das Chat-Konto
nicht gelesen werden kann, erscheint als unbekannt, mit einer zweiten neutralen ID, die für alle
diese Absender dieselbe ist; die Routen markieren deshalb die eigenen Nachrichten, bevor die Namen
gesetzt werden.
Was erhalten bleibt, steht in [`docs/compliance.de.md`](../../docs/compliance.de.md) §1.2.

## Tests

- `pnpm --filter messages-service test` (Unit, `test/`), `test:integration`, `typecheck`.
- Tests des Synapse-Images: `node --test modules/messaging/synapse/test/`;
  `scripts/check-synapse-stack.mjs` prüft die Verdrahtung des Stacks.
  `synapse/test/scratch-proof.sh` ist ein Shell-Nachweis, der eine Container-Laufzeit
  benötigt (für diese README nicht ausgeführt).
- Tests unter `app/` liegen neben dem Code und werden vom Skript `test` des Pakets nicht
  erfasst.

## Aus dem Code nicht belegt

- Ob die Synapse-Tests unter `synapse/test/` von der CI ausgeführt werden, wurde nicht
  geprüft.
- Die genaue Menge der Keycloak-Objekte, die Synapse benötigt, wird außerhalb dieses
  Verzeichnisses angelegt.
