/**
 * The current-page rule (TASK-208, UX-071a AC-6): exactly one nav link carries
 * aria-current="page". The LONGEST nav href that equals the path or is a
 * whole-segment prefix of it wins, so /messages/manage marks only the manage
 * entry, never /messages as well.
 */
import type { NavItem } from './nav-schema'

export function navHrefs(nav: NavItem[]): string[] {
  return nav.flatMap((n) => (n.kind === 'section' ? navHrefs(n.children) : [n.href]))
}

function normalise(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.replace(/\/+$/, '') || '/' : path
}

function under(path: string, href: string): boolean {
  if (href === '/') return path === '/'
  return path === href || path.startsWith(href + '/')
}

function longest(candidates: string[]): string | null {
  return candidates.reduce<string | null>((best, h) => (best === null || h.length > best.length ? h : best), null)
}

export function resolveActiveHref(hrefs: readonly string[], path: string): string | null {
  const p = normalise(path)
  return longest(hrefs.filter((h) => under(p, h)))
}
