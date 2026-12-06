// Test helper for the ratchet over the string literals of the CODE (hard-coded-german-code.test.ts):
// is this literal a German sentence or word a person would read?
//
// The page-tree ratchet in content-locale.test.ts reads the markup. This one reads the code: the
// <script> of every component and every .ts file, where the messages of a load function, an API
// route, a view-model table or an error class live. It is a heuristic and says so: a literal counts
// when it carries a German letter (ä ö ü ß), or, for a literal of several words, a German function
// or content word, or, for a single capitalised word, a word from the German-only list. Identifiers,
// paths, CSS classes, SQL and English text do not match.
import { GERMAN_ONLY_WORDS } from './german-words.testkit'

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
  'wöchentlich', 'täglich', 'monatlich', 'jährlich', 'nie', 'beschreibung', 'titel', 'betreff', 'absender', 'empfänger'
]
const FUNCTION_RE = new RegExp(`(^|[^\\p{L}])(${FUNCTION_WORDS.join('|')})(?![\\p{L}])`, 'iu')
const CONTENT_RE = new RegExp(`(^|[^\\p{L}])(${CONTENT_WORDS.join('|')})(?![\\p{L}])`, 'iu')
const GERMAN_LETTER = /[äöüßÄÖÜ]/
// A German compound noun or participle with no space: Verbindungsfehler, Zugriffsprotokoll, geloescht.
const COMPOUND_RE = /^[A-ZÄÖÜ][a-zäöüß]{4,}(fehler|protokoll|protokolle|ung|ungen|keit|schaft)[.!…:]?$/

/** True when `text` reads as German to a person (see the heuristic above). */
export function isGermanLiteral(text: string): boolean {
  const s = text.trim()
  if (!/\p{L}{3,}/u.test(s)) return false
  // Not text a person reads: a path, a URL, an identifier, a CSS class list, a regular expression.
  if (/^(\/|\.|#|https?:|[a-z][a-z0-9_.:/-]*$)/.test(s) && !GERMAN_LETTER.test(s)) return false
  if (GERMAN_LETTER.test(s)) return true
  if (/\s/.test(s)) return FUNCTION_RE.test(s) || CONTENT_RE.test(s)
  return CONTENT_RE.test(s) || COMPOUND_RE.test(s)
}
