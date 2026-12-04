// `<html lang>` names the language the page is rendered in (WCAG 2.2 SC 3.1.1
// Language of Page).
//
// fu22-english-complete (operator decision 2026-12-03, "English mode: complete
// the translation and set html lang to the chosen language"): the declared
// language follows the person's locale on EVERY route, the +error page included.
// This reverses the R26-TRAIN4-FIX rule of 2026-09-27, which declared a route
// German until its page was proven translated (a fail-safe list that held only
// /auth/login), so an English person got <html lang="de"> on nearly every page.
// The page trees render from the catalogue. What is still hard-coded German is
// counted by two ratchets, neither of which may grow: content-locale.test.ts for
// the markup of every page tree (text nodes, user-facing attributes and the
// literals inside {expressions}; hard-coded-german.baseline.json, empty today)
// and hard-coded-german-code.test.ts for the string literals of the code
// (hard-coded-german-code.baseline.json: server text that reaches no person,
// seed data, German-only documents, the disabled vault module and the like).
// A page declared English while a German remnant remains is the known residual,
// named in a baseline, not a hidden state.
//
// The exception is a page whose CONTENT is a German-only document: the legal
// texts (Impressum, Datenschutz, Barrierefreiheit), the setup wizard and the
// compliance print views are written in German whatever the person's locale
// (their texts are legal documents, maintained in German). GERMAN_ONLY_ROUTE_IDS
// declares them German, as before: lang="de", the person's locale aside in
// data-ui-locale, so the catalogue strings on such a page still render in the
// person's locale and each one carries its own lang mark (WCAG 3.1.2,
// lang-marks.coverage.test.ts proves that over the files those pages render).
//
// The decision is keyed by the SvelteKit route id (event.route.id on the
// server, navigation.to.route.id on the client), not by pathname prefix: a
// route id names exactly one page. A null route id (no route matched) renders
// +error, which follows the person's locale.
//
// The person's locale still has to survive a German-only page: the client
// strategy (index.ts) reads it back from `<html lang>`, so a German-only page
// served to an English person carries it aside in `data-ui-locale`, and
// syncDocumentLang() (root +layout.svelte onNavigate/afterNavigate) restores it
// for the next page.
import { asSupportedLocale, type Locale } from './locale'

/**
 * Route ids whose pages are German-only documents, declared lang="de" for every
 * person. content-locale.test.ts checks that every id names a real page.
 */
export const GERMAN_ONLY_ROUTE_IDS: ReadonlySet<string> = new Set([
  '/legal/impressum',
  '/legal/datenschutz',
  '/legal/barrierefreiheit',
  '/settings/compliance/print',
  '/settings/compliance/verzeichnis-print'
])

/** Carries the person's locale on `<html>` while the page itself is declared in another language. */
export const UI_LOCALE_ATTRIBUTE = 'data-ui-locale'

/**
 * True when the page at `routeId` is a German-only document (declared lang="de"
 * for everyone). A null route id (no route matched, so +error) is not.
 */
export function isGermanOnlyRoute(routeId: string | null | undefined): boolean {
  return routeId != null && GERMAN_ONLY_ROUTE_IDS.has(routeId)
}

/** The language the page at `routeId` is declared in, for a person whose locale is `uiLocale`. */
export function contentLocaleFor(routeId: string | null | undefined, uiLocale: Locale): Locale {
  return isGermanOnlyRoute(routeId) ? 'de' : uiLocale
}

/** The `<html>` attributes the server renders: the content language, plus the person's locale where it differs. */
export function htmlLangAttributes(contentLocale: Locale, uiLocale: Locale): string {
  return contentLocale === uiLocale ? `lang="${contentLocale}"` : `lang="${contentLocale}" ${UI_LOCALE_ATTRIBUTE}="${uiLocale}"`
}

export interface LangRoot {
  lang: string
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
}

/** The person's locale as the document carries it: data-ui-locale on a page declared in another language, else lang. */
export function uiLocaleOf(root: Pick<LangRoot, 'lang' | 'getAttribute'>): Locale {
  return asSupportedLocale(root.getAttribute(UI_LOCALE_ATTRIBUTE)) ?? asSupportedLocale(root.lang) ?? 'de'
}

/**
 * Client-side navigation keeps no server round trip for `<html>`, so the root
 * layout calls this before the next page renders (onNavigate) and again for
 * the page that actually landed (afterNavigate, after a redirect or a failed
 * navigation): `<html lang>` becomes that page's content language, and the
 * person's locale moves to or from `data-ui-locale`. Writes only what changes,
 * so a navigation that keeps the language causes no lang mutation.
 */
export function syncDocumentLang(root: LangRoot, routeId: string | null | undefined): void {
  const uiLocale = uiLocaleOf(root)
  const contentLocale = contentLocaleFor(routeId, uiLocale)
  if (contentLocale === uiLocale) {
    if (root.getAttribute(UI_LOCALE_ATTRIBUTE) !== null) root.removeAttribute(UI_LOCALE_ATTRIBUTE)
  } else if (root.getAttribute(UI_LOCALE_ATTRIBUTE) !== uiLocale) {
    root.setAttribute(UI_LOCALE_ATTRIBUTE, uiLocale)
  }
  if (root.lang !== contentLocale) root.lang = contentLocale
}
