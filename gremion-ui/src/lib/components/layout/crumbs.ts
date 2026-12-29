// The top bar's section names (breadcrumbs), as a pure function of the URL.
//
// Each path segment becomes one crumb. Its name comes from, in this order:
//   1. the page's own `crumbOverrides` (a server load names an entity, e.g. the
//      committee or the minutes; `null` drops the segment). A key matches its segment
//      as written, or when both decode to the same text,
//   2. the per-tenant term for 'committees',
//   3. CRUMB_LABELS, the German name of a route folder,
//   4. nothing: a segment that is the value of a route parameter (an id) and has
//      no name is dropped, so the bar never shows a raw id,
//   5. the segment itself, URL-decoded (a folder name under /files).
//
// A crumb leads somewhere only when the server named the address up to its segment as a page this person may
// open ($lib/server/crumb-pages), or the page itself says where the name leads (`crumbLinks`, for a name that
// belongs to another page than its segment). Without either the name is text. The page's own crumb never links.
//
// route-titles.test.ts walks every routed page and fails when a route folder has
// no entry in CRUMB_LABELS.
import { termFor } from '$lib/terms'

/** German names of the route folders. Keys are URL segments. */
export const CRUMB_LABELS: Readonly<Record<string, string>> = {
  calendar: 'Kalender',
  files: 'Dokumente',
  finance: 'Finanzen',
  votes: 'Abstimmungen',
  elections: 'Wahlen',
  polls: 'Umfragen',
  members: 'Mitglieder',
  roles: 'Rollen',
  offices: 'Ämter',
  pending: 'Offene Einladungen',
  committees: 'Gremien',
  messages: 'Nachrichten',
  settings: 'Einstellungen',
  portal: 'Portal-Verwaltung',
  news: 'Neuigkeiten',
  users: 'Nutzer',
  editor: 'Editor',
  protokolle: 'Protokolle',
  beschluesse: 'Beschlüsse',
  new: 'Neu',
  edit: 'Bearbeiten',
  manage: 'Verwalten',
  preview: 'Vorschau',
  lists: 'Verteilerlisten',
  groups: 'Gruppen',
  invite: 'Einladung',
  unsubscribe: 'Abmelden',
  tasks: 'Aufgaben',
  content: 'Inhalte',
  newsletter: 'Newsletter',
  vault: 'Tresor',
  handover: 'Übergabe',
  tracks: 'Übergabestränge',
  admin: 'Verwaltung',
  events: 'Übergaben',
  signatories: 'Unterschreibende',
  snapshots: 'Versiegelte Übergaben',
  term: 'Amtszeitende',
  systemstatus: 'Systemstatus',
  'module-off': 'Modul nicht aktiv',
  // Finance sub-pages
  budget: 'Haushaltsplan',
  projects: 'Projekte',
  expenses: 'Ausgaben',
  bookings: 'Buchungen',
  'bank-accounts': 'Konten',
  approvals: 'Freigaben',
  // Settings sections (canonical keys of settings/[section])
  profil: 'Profil',
  darstellung: 'Darstellung',
  organisation: 'Organisation',
  module: 'Module',
  dienste: 'Dienste & Portal',
  rechtliches: 'Rechtliches',
  datenschutz: 'Datenschutz',
  sicherungen: 'Sicherungen',
  loeschfristen: 'Löschfristen',
  gefahrenzone: 'Gefahrenzone',
  zugriffsprotokoll: 'Zugriffsprotokoll',
  print: 'Druckansicht',
  'verzeichnis-print': 'Verarbeitungsverzeichnis',
  // Settings sections (legacy sub-route names, still resolved as aliases)
  general: 'Allgemein',
  email: 'E-Mail',
  services: 'Dienste',
  legal: 'Rechtliches',
  backups: 'Sicherungen',
  retention: 'Löschfristen',
  compliance: 'Datenschutz',
  accessibility: 'Barrierefreiheit',
  danger: 'Gefahrenzone',
}

/**
 * The customer's own word for committees (its 'gremien' term), or null when it has none, so each place that
 * names them falls back to its own wording: the breadcrumbs to CRUMB_LABELS, the command palette to the catalogue.
 */
export function committeesTerm(terms: Record<string, string> | undefined): string | null {
  return termFor(terms, 'gremien', null)
}

/** Per-segment names a page's server load supplies; `null` or '' drops the segment. */
export type CrumbOverrides = Readonly<Record<string, string | null>>

/** Per-address targets a page's server load supplies, keyed by the path up to the crumb's segment; null: no link. */
export type CrumbLinks = Readonly<Record<string, string | null>>

export interface Crumb {
  name: string
  /** Where the name leads, or null when it is text. */
  href: string | null
  /** The crumb of the page itself. No crumb is current when the page's own segment has no name. */
  current: boolean
}

export interface CrumbInput {
  pathname: string
  /** The matched route (`page.route.id`), e.g. '/polls/[id]'; null on an unmatched path. */
  routeId?: string | null
  /** The route parameters of the current page (`page.params`). */
  params?: Readonly<Record<string, string | undefined>>
  overrides?: CrumbOverrides
  /** The addresses above the page that are pages this person may open (`page.data.crumbPages`). */
  pages?: readonly string[]
  /** What the page says about where a name leads (`page.data.crumbLinks`); it decides before `pages`. */
  links?: CrumbLinks
  terms?: Record<string, string>
  /** The `$t` of the bar: a route folder's name is looked up as `crumbs.<segment>`; without it, or without that key, the German name. */
  translate?: (key: string) => string
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** An address with the spelling of its escapes taken out, segment by segment. */
function plainAddress(address: string): string {
  return JSON.stringify(address.split('/').map(decoded))
}

/**
 * The override for a path segment: the key that is the segment itself, else the key that decodes to
 * the same text. A segment reaches the bar escaped by whoever built the link (the file browser uses
 * Nextcloud's lowercase %5b where the server saw %5B), so the escaping must not decide the match.
 */
function overrideFor(
  overrides: CrumbOverrides,
  seg: string,
): { found: false } | { found: true; value: string | null } {
  if (Object.hasOwn(overrides, seg)) return { found: true, value: overrides[seg] ?? null }
  const plain = decoded(seg)
  for (const key of Object.keys(overrides)) {
    if (decoded(key) === plain) return { found: true, value: overrides[key] ?? null }
  }
  return { found: false }
}

/** `[id]`, `[[id]]` and `[id=matcher]`, but not the rest form `[...path]`. */
const SINGLE_PARAM = /\[\[?(?!\.\.\.)([^\]=]+)(?:=[^\]]+)?\]\]?/g

/**
 * The path segments that are the value of a single-segment route parameter. A
 * rest parameter (`[...path]`) is left out on purpose: its segments are folder
 * names a person chose, not ids.
 */
function idSegments(
  routeId: string | null | undefined,
  params: Readonly<Record<string, string | undefined>>,
): Set<string> {
  const ids = new Set<string>()
  for (const match of (routeId ?? '').matchAll(SINGLE_PARAM)) {
    const value = match[1] ? params[match[1]] : undefined
    if (!value) continue
    // SvelteKit hands out decoded parameter values; the path is still encoded.
    ids.add(value)
    ids.add(encodeURIComponent(value))
  }
  return ids
}

export function crumbsFor({
  pathname,
  routeId,
  params = {},
  overrides = {},
  pages = [],
  links = {},
  terms,
  translate,
}: CrumbInput): Crumb[] {
  const ids = idSegments(routeId, params)
  const named = (seg: string, german: string): string => {
    const key = `crumbs.${seg}`
    const text = translate?.(key)
    return text && text !== key ? text : german
  }
  const nameOf = (seg: string): string | null => {
    const override = overrideFor(overrides, seg)
    if (override.found) return override.value
    if (seg === 'committees') return committeesTerm(terms) ?? named(seg, CRUMB_LABELS.committees ?? seg)
    if (Object.hasOwn(CRUMB_LABELS, seg)) return named(seg, CRUMB_LABELS[seg] ?? seg)
    if (ids.has(seg)) return null
    return decoded(seg)
  }
  // Matched by the decoded text, as the overrides are: the server may have seen other escapes than the bar.
  const linkFor = (address: string): string | null => {
    const plain = plainAddress(address)
    const said = Object.keys(links).find((key) => plainAddress(key) === plain)
    if (said !== undefined) return links[said] ?? null
    return pages.some((page) => plainAddress(page) === plain) ? address : null
  }
  const segments = pathname.split('/').filter(Boolean)
  return segments.flatMap((seg, i): Crumb[] => {
    const name = nameOf(seg)
    if (!name) return []
    const current = i === segments.length - 1
    // The address is the path as written up to here, dropped segments included, without the query.
    return [{ name, href: current ? null : linkFor(`/${segments.slice(0, i + 1).join('/')}`), current }]
  })
}
