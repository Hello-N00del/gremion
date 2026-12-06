// Test helper for the ratchet over the string literals of the CODE (hard-coded-german-code.test.ts):
// is this literal a German sentence or word a person would read?
//
// The page-tree ratchet in content-locale.test.ts reads the markup. This one reads the code: the
// <script> of every component and every .ts file, where the messages of a load function, an API
// route, a view-model table or an error class live. It is a heuristic and says so: a literal counts
// when it carries a German letter (ä ö ü ß), or, for a literal of several words, a German function
// or content word, or, for a single capitalised word, a word from the German-only list, or, for a single lowercase
// word, a status word from LOWERCASE_STATUS_WORDS (a stored code such as 'aktiv' is not text). Identifiers,
// paths, CSS classes, SQL and English text do not match.
import { GERMAN_ONLY_WORDS } from './german-words.testkit'
import de from './messages/de.json'
import en from './messages/en.json'

const FUNCTION_WORDS = [
  'und', 'oder', 'nicht', 'keine', 'keinen', 'kein', 'noch', 'für', 'wird', 'werden', 'wurde', 'wurden', 'diese', 'dieser',
  'diesen', 'dieses', 'dein', 'deine', 'deinen', 'deiner', 'dich', 'dir', 'bitte', 'bei', 'mit', 'von', 'zum', 'zur', 'auf',
  'der', 'die', 'das', 'dem', 'den', 'ein', 'eine', 'einen', 'einem', 'einer', 'ist', 'sind', 'hat', 'kann', 'können', 'wenn',
  'alle', 'neue', 'konnte', 'konnten', 'aus', 'nach', 'über', 'ohne', 'beim', 'ihr', 'sie', 'es', 'wir'
]
const CONTENT_WORDS = [
  ...GERMAN_ONLY_WORDS,
  'fehlgeschlagen', 'verbindungsfehler', 'erfolgreich', 'gespeichert', 'gelöscht', 'geloescht', 'angelegt', 'ungültig',
  'ungueltig', 'erledigt', 'entwurf', 'eingereicht', 'veröffentlicht', 'veroeffentlicht', 'bearbeiten', 'vorschau',
  'suchen', 'senden', 'zuweisen', 'verwalten', 'beendet', 'laufend', 'geplant', 'frist', 'untergruppe', 'untergruppen',
  'raum', 'räume', 'gruppe', 'gruppen', 'rolle', 'rollen', 'zugriff', 'passwort', 'wiederherstellen', 'archivieren',
  'umbenennen', 'zeitüberschreitung', 'berechtigung', 'karte', 'karten', 'fehlt', 'erstelle', 'speichere', 'lade',
  // fu22 review round 2: single words the first list missed (a label, a count noun, a fallback name, a view switch)
  'stimme', 'stimmen', 'unbekannt', 'monat', 'woche', 'wochen', 'zugewiesen', 'beratend', 'beschlussfähig', 'kalender',
  'inhalte', 'verwaltung', 'beenden', 'abmelden', 'anmelden', 'übersicht', 'suche', 'benachrichtigungen', 'videoanruf',
  'vollbild', 'seitenleiste', 'heute', 'morgen', 'gestern', 'gast', 'gäste', 'weiter', 'zurück', 'bestätigen',
  'ablehnen', 'annehmen', 'zustimmen', 'enthaltung', 'enthaltungen', 'anwesend', 'abwesend', 'entschuldigt', 'vorsitz',
  'schriftführung', 'referat', 'referate', 'fraktion', 'amt', 'ämter', 'anhang', 'anhänge', 'ordnerinhalt', 'kommentar',
  'kommentare', 'einladen', 'einladung', 'teilnehmer', 'teilnehmende', 'ort', 'beginn', 'ende', 'dauer', 'ganztägig',
  'wöchentlich', 'täglich', 'monatlich', 'jährlich', 'nie', 'beschreibung', 'titel', 'betreff', 'absender', 'empfänger',
  // fu22 review round 3: the status words a view-model table maps a stored value to
  'manuell', 'offen', 'stattgegeben', 'abgewiesen', 'automatisch', 'abgeschlossen', 'geschlossen', 'ausstehend', 'genehmigt',
  'abgelehnt', 'angenommen', 'verworfen', 'öffentlich', 'oeffentlich', 'eingeladen', 'zugesagt', 'abgesagt', 'vorläufig'
]
// Status words a view-model table maps a stored value to. A lone lowercase literal is an identifier or a stored code
// far more often than text ('aktiv', 'vorstand', 'gremien', 'fehler' are state codes and slugs), so it counts only when
// it is one of THESE.
const LOWERCASE_STATUS_WORDS = [
  'anwesend', 'abwesend', 'entschuldigt', 'manuell', 'offen', 'stattgegeben', 'abgewiesen', 'automatisch', 'abgeschlossen',
  'geschlossen', 'ausstehend', 'genehmigt', 'abgelehnt', 'angenommen', 'verworfen', 'eingeladen', 'zugesagt', 'abgesagt',
  'erledigt', 'entwurf', 'eingereicht', 'geplant', 'laufend', 'beendet', 'unbekannt', 'heute', 'morgen', 'gestern', 'beratend',
  'zugewiesen', 'unbeantwortet', 'ungelesen', 'gelesen'
]
// The catalogue itself is the word list: a word of five letters or more that the German catalogue uses and the English
// catalogue never does is German (a hand-kept list always misses one: 'Unbekannte', 'erfordert', 'Abstimmungsregel').
// Words English text and code share ('detail', 'status', 'dashboard') are in both catalogues and so never listed;
// the few that only the German one happens to hold are named in SHARED_WITH_CODE.
const SHARED_WITH_CODE = new Set(['detail', 'details', 'archiv', 'finanzen', 'systemstatus', 'listen', 'liste', 'daten', 'seite', 'export', 'import', 'online', 'offline', 'server', 'status', 'login', 'logout', 'portal', 'profil', 'modul', 'module', 'chat', 'video', 'audio', 'foto', 'fotos', 'medien', 'mail', 'email', 'team', 'dashboard', 'format', 'formular', 'start', 'zeit', 'normal', 'aktion', 'aktionen', 'person', 'personen', 'name', 'namen', 'text', 'texte', 'tabelle', 'kontakt', 'optional', 'automatisch', 'manuell', 'ordner'])
const wordsOf = (values: Record<string, string>): string[] =>
  Object.values(values).flatMap((v) => v.replace(/\{[^}]*\}/g, ' ').match(/\p{L}+/gu) ?? [])
const ENGLISH_WORDS = new Set(wordsOf(en as Record<string, string>).map((w) => w.toLowerCase()))
export const GERMAN_CATALOGUE_WORDS: ReadonlySet<string> = new Set(
  wordsOf(de as Record<string, string>)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 5 && !ENGLISH_WORDS.has(w) && !SHARED_WITH_CODE.has(w))
)
const TOKEN_RE = /\p{L}+/gu
const hasCatalogueGermanWord = (s: string): boolean => (s.match(TOKEN_RE) ?? []).some((w) => GERMAN_CATALOGUE_WORDS.has(w.toLowerCase()))
const FUNCTION_RE = new RegExp(`(^|[^\\p{L}])(${FUNCTION_WORDS.join('|')})(?![\\p{L}])`, 'iu')
const CONTENT_RE = new RegExp(`(^|[^\\p{L}])(${CONTENT_WORDS.join('|')})(?![\\p{L}])`, 'iu')
const STATUS_RE = new RegExp(`^(${LOWERCASE_STATUS_WORDS.join('|')})$`)
const GERMAN_LETTER = /[äöüßÄÖÜ]/
// A German compound noun or participle with no space: Verbindungsfehler, Zugriffsprotokoll, geloescht.
const COMPOUND_RE = /^[A-ZÄÖÜ][a-zäöüß]{4,}(fehler|protokoll|protokolle|ung|ungen|keit|schaft)[.!…:]?$/

/** True when `text` reads as German to a person (see the heuristic above). */
export function isGermanLiteral(text: string): boolean {
  const s = text.trim()
  if (!/\p{L}{3,}/u.test(s)) return false
  if (GERMAN_LETTER.test(s)) return true
  // Not text a person reads: a path, a URL, a CSS class list, a dotted or snake_case identifier.
  if (/^(\/|\.|#|https?:)/.test(s)) return false
  // A lone lowercase word is an identifier ('draft', 'open', 'aktiv') or a status word a table maps a value to
  // ('anwesend'): it counts only when it is on the status list. (This test used to return before any list was read.)
  if (/^[a-z][a-z0-9]*$/.test(s)) return STATUS_RE.test(s)
  if (/^[a-z][a-z0-9_.:/-]*$/.test(s)) return false
  if (/\s/.test(s)) return FUNCTION_RE.test(s) || CONTENT_RE.test(s) || hasCatalogueGermanWord(s)
  // A lone capitalised word ('Unbekannter', 'Tresor') is text; a lone word with a dash, dot or slash is an id or a path.
  return CONTENT_RE.test(s) || COMPOUND_RE.test(s) || (/^[A-ZÄÖÜ][\p{L}]+[.!…:]?$/u.test(s) && hasCatalogueGermanWord(s))
}
