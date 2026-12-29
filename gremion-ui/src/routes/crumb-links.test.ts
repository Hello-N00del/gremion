// @vitest-environment node
//
// Every link in the top bar's path leads to a page that exists.
//
// The walk takes each routed page (kernel and modules), asks for the path a person who may open everything would
// see there, and resolves every address against the route folders on disk, read here and not through the list the
// app keeps. The addresses pages declare themselves (`crumbLinks`) are read from their server sources.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PAGE_ACCESS, Role } from '$lib/auth'
import { crumbsFor } from '$lib/components/layout/crumbs'
import { openableAncestors } from '$lib/server/crumb-pages'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const MODULES_DIR = join(REPO_ROOT, 'modules')
const ROUTE_DIRS = [
  HERE,
  ...readdirSync(MODULES_DIR)
    .map((id) => join(MODULES_DIR, id, 'app', 'routes'))
    .filter((dir) => existsSync(dir)),
]

function walk(dir: string, found: (file: string) => void) {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name)
    if (statSync(abs).isDirectory()) walk(abs, found)
    else found(abs)
  }
}

const pageRoutes = new Set<string>()
/** The addresses written into a `crumbLinks` object of a server load, with the file that says them. */
const declared: { file: string; address: string }[] = []
for (const root of ROUTE_DIRS) {
  walk(root, (file) => {
    const rel = relative(root, file).split(sep).join('/')
    if (rel === '+page.svelte') pageRoutes.add('/')
    else if (rel.endsWith('/+page.svelte')) pageRoutes.add(`/${rel.slice(0, -'/+page.svelte'.length)}`)
    else if (/\+(page|layout)\.server\.ts$/.test(rel)) {
      for (const [, object] of readFileSync(file, 'utf8').matchAll(/crumbLinks(?: =|:) \{([^}]*)\}/g)) {
        for (const [, address] of object!.matchAll(/:\s*'([^']+)'/g)) declared.push({ file: rel, address: address! })
      }
    }
  })
}

/** The page route that serves an address, as SvelteKit ranks them: a folder of that name, a parameter, the rest. */
function serves(address: string): string | undefined {
  const path = address.split('/').filter(Boolean)
  const rank = (segment: string) => (segment.startsWith('[...') ? 2 : segment.startsWith('[') ? 1 : 0)
  return [...pageRoutes]
    .map((route) => ({ route, segments: route.split('/').filter(Boolean) }))
    .filter(({ segments }) => {
      const rest = segments.findIndex((s) => rank(s) === 2)
      if (rest < 0 ? segments.length !== path.length : path.length < rest) return false
      return segments.every((s, i) => rank(s) > 0 || s === path[i])
    })
    .sort((a, b) => {
      for (let i = 0; i < path.length; i++) {
        const diff = rank(a.segments[i] ?? '[...]') - rank(b.segments[i] ?? '[...]')
        if (diff !== 0) return diff
      }
      return 0
    })[0]?.route
}

/** An address of the route: every parameter filled, the rest with two folders. */
function sample(route: string): { pathname: string; params: Record<string, string> } {
  const params: Record<string, string> = {}
  const pathname = route.replace(/\[(\.\.\.)?([^\]=]+)(?:=[^\]]+)?\]/g, (_m, rest: string | undefined, name: string) => {
    params[name] = rest ? 'Ordner%20A/Ordner%20B' : `id-${name}`
    return params[name]
  })
  return { pathname, params }
}

async function links(route: string): Promise<{ name: string; href: string }[]> {
  const { pathname, params } = sample(route)
  const pages = await openableAncestors({ routeId: route, pathname, roles: [Role.ITAdmin], pageAccess: PAGE_ACCESS, isOff: async () => false })
  return crumbsFor({ pathname, routeId: route, params, pages }).flatMap((c) => (c.href ? [{ name: c.name, href: c.href }] : []))
}

/** Routes outside the app shell: they have no top bar. */
const inShell = [...pageRoutes].filter((route) => !/^\/(auth|legal)(\/|$)/.test(route)).sort()

describe('the links in the top bar path', () => {
  it('walks the real route tree (kernel and modules), not an empty one', () => {
    expect(inShell.length).toBeGreaterThanOrEqual(40)
    expect(inShell).toContain('/members/committees/[id]')
    expect(inShell).toContain('/files/[...path]')
    expect(inShell).toContain('/polls/[id]')
  })

  it('every address leads to a page that exists', async () => {
    const all: string[] = []
    const dead: string[] = []
    for (const route of inShell) {
      for (const { name, href } of await links(route)) {
        all.push(href)
        if (!serves(href)) dead.push(`${route}: ${name} -> ${href}`)
      }
    }
    expect(dead).toEqual([])
    expect(all.length, 'the walk found links to check').toBeGreaterThanOrEqual(25)
  })

  it('every address a page declares itself leads to a page that exists', () => {
    expect(declared.map((d) => d.address)).toEqual(expect.arrayContaining(['/votes', '/committees', '/settings/datenschutz']))
    expect(declared.filter((d) => !serves(d.address))).toEqual([])
  })

  it('resolves addresses the way the routes are ranked', () => {
    expect(serves('/members/committees/new')).toBe('/members/committees/new')
    expect(serves('/members/committees/x')).toBe('/members/committees/[id]')
    expect(serves('/members/committees')).toBeUndefined()
    expect(serves('/handover/events')).toBeUndefined()
    expect(serves('/files/a/b')).toBe('/files/[...path]')
    expect(serves('/files/edit/a')).toBe('/files/edit/[...path]')
  })
})
