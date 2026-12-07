// Test helper: German words that are not English words, for the guards that keep English mode English
// (the en.json guard in catalogue.test.ts and the English render guard in english-render.ssr.test.ts).
// Matched on word boundaries, case-insensitively. Proper names (Matrix, Helios, ...) are not on it, and
// pronouns that collide with English words (die, der, das) are left out on purpose.
export const GERMAN_ONLY_WORDS = [
  'protokoll', 'protokolle', 'gremium', 'gremien', 'einheit', 'einheiten', 'abstimmung', 'abstimmungen',
  'speichern', 'abbrechen', 'loeschen', 'löschen', 'ordner', 'hochladen', 'herunterladen', 'beschluss',
  'beschlüsse', 'beschluesse', 'mitglieder', 'mitglied', 'aufgabe', 'aufgaben', 'termin', 'termine',
  'einstellungen', 'nachricht', 'nachrichten', 'schließen', 'schliessen', 'zurück', 'wähle', 'bitte',
  'nicht', 'keine', 'kein', 'noch', 'oder', 'und', 'für', 'wird', 'werden', 'wurde', 'diese', 'dieser',
  'dein', 'deine', 'deinen', 'deiner', 'dich', 'dir', 'ihre', 'aktiv', 'anzeigen', 'ändern', 'erstellen',
  'hinzufügen', 'entfernen', 'öffnen', 'laden', 'fehler', 'wahl', 'wahlen', 'umfrage', 'umfragen',
  'datei', 'dateien', 'vorstand', 'sitzung', 'tagesordnung'
]

export const wordRe = new RegExp(`(^|[^\\p{L}])(${GERMAN_ONLY_WORDS.join('|')})(?![\\p{L}])`, 'iu')
export const germanLetters = /[äöüßÄÖÜ]/

/** True when `text` holds a German-only word or a German letter. */
export const containsGerman = (text: string): boolean => wordRe.test(text) || germanLetters.test(text)

/**
 * Stems of German words that are part of no English word, matched anywhere in a text: a German compound such as
 * "Zugriffsprotokolle" or "Anwendungsprotokolle" carries its stem inside the word, where the whole-word list above
 * cannot see it.
 */
export const germanStemRe = /protokoll|beschlu|gremi|mitglied|einstellung|abstimm|nachricht|zugriff|verwalt|speicher|lösch|loesch|fehler|anwendung|einladung|veröffentlich|erfolg|verbindung|benutzer|passwort/iu

/** True when `text` holds a German-only word, a German letter or the stem of a German compound. */
export const containsGermanOrStem = (text: string): boolean => containsGerman(text) || germanStemRe.test(text)
