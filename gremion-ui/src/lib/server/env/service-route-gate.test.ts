// One Matrix, Helios, LiveKit and Nextcloud serve an install; every tenant reads the shared endpoints
// field by field (`tenant value ?? serviceEnv(NAME)`), and what keeps a tenant away from a service it
// did not select is the per-tenant module gate (module-gate.ts, wired in hooks.server.ts). This guard
// pins the other half of that arrangement: every route module that reaches a shared-service endpoint,
// directly or through the lib files it imports, sits under a route prefix of a toggleable module, so a
// tenant with that module off gets the module-off answer before the handler runs. A route outside a
// gated module needs an entry in UNGATED_ALLOWED with the reason.
//
// The gate a request meets depends on how it is routed: a path on the session guard's public list
// (PUBLIC_PATHS in hooks.server.ts) is only checked against the public module paths, every other path
// against the module route prefixes. This guard reads that list from the hook's source and applies the
// same split.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SERVICE_ENDPOINT_NAMES } from './service-endpoint-names.js'
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import { disabledModuleForPath, disabledModuleForPublicPath } from '$lib/server/module-gate'
import type { GremionConfig } from '$lib/server/config'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..')

/** Route modules that are allowed to reach a shared-service endpoint outside every gated module. */
const UNGATED_ALLOWED: Readonly<Record<string, string>> = Object.freeze({
  '/api/internal/newsletter/render':
    'machine callback of the publishing leaf, refused without the shared-secret header before anything else; downloads one newsletter draft as the Nextcloud service account, and only from the resolved tenant draft locations',
})

// What reads a shared-service endpoint directly: the seam, the frozen name list, and the names themselves.
const DIRECT = new RegExp(['\\bserviceEnv\\b', '\\bSERVICE_ENDPOINT_NAMES\\b', `\\b(?:${SERVICE_ENDPOINT_NAMES.join('|')})\\b`].join('|'))

const ROUTE_MODULE = /^\+(?:server|page\.server|layout\.server|page|layout)\.(?:ts|js)$/
const SOURCE_FILE = /\.(?:ts|js)$/
const TEST_FILE = /\.(?:test|spec)\.(?:ts|js)$/
const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\bexport\s+\*\s+from\s*)['"]([^'"]+)['"]/g

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const abs = path.join(dir, name)
    if (statSync(abs).isDirectory()) walk(abs, out)
    else out.push(abs)
  }
  return out
}

function walkOrEmpty(dir: string): string[] {
  try {
    return walk(dir)
  } catch {
    return []
  }
}

/** The `$lib` roots and route roots of a repo-shaped root: every module's app/ plus gremion-ui/src. */
function sourceRoots(root: string): { libDirs: string[]; routeDirs: string[] } {
  const libDirs: string[] = []
  const routeDirs: string[] = []
  const modulesDir = path.join(root, 'modules')
  let modules: string[] = []
  try {
    modules = readdirSync(modulesDir)
  } catch {
    // no modules/ in this root
  }
  for (const m of modules) {
    libDirs.push(path.join(modulesDir, m, 'app', 'lib'))
    routeDirs.push(path.join(modulesDir, m, 'app', 'routes'))
  }
  libDirs.push(path.join(root, 'gremion-ui', 'src', 'lib'))
  routeDirs.push(path.join(root, 'gremion-ui', 'src', 'routes'))
  return { libDirs, routeDirs }
}

/** The URL path a route file serves: the directory below `routes/`, route groups `(x)` removed. */
function urlPathOf(routesDir: string, file: string): string {
  const segs = path.relative(routesDir, path.dirname(file)).split(path.sep).filter((s) => s !== '' && !/^\(.*\)$/.test(s))
  return '/' + segs.join('/')
}

function importsOf(src: string): string[] {
  return [...src.matchAll(IMPORT_SPECIFIER)].map((m) => m[1])
}

/**
 * How far from a direct reader a lib file still counts as reaching a shared service: the client files that read
 * an endpoint, the wrappers that import them, and the facades the routes call (`getMessagesBackend`,
 * `createNextcloudClient`, ...). A longer chain runs through hub files that import everything.
 */
const IMPORT_HOPS = 2

/**
 * Lib files the walk does not pass through, keyed by a path suffix, with the reason. A hub that imports a client
 * only to drop its cached per-tenant instance makes no request to a shared service.
 */
const NOT_TRAVERSED: Readonly<Record<string, string>> = Object.freeze({
  'lib/server/tenant/registry.ts':
    'imports the per-tenant client evict functions to drop cached clients when a tenant is suspended or removed; it makes no request to a shared service',
})

interface Scan {
  /** Non-test lib and route-helper files that read an endpoint or are within IMPORT_HOPS of one that does. */
  reaching: Set<string>
  /** The lib and route-helper files that read an endpoint themselves. */
  direct: string[]
  /** Route modules that reach one, keyed by URL path. */
  routes: Map<string, string[]>
}

/** The source files a specifier can point at: `$lib/x` in every lib root, relative paths from the importer. */
function resolveImport(spec: string, importer: string, libDirs: string[], known: Set<string>): string[] {
  const bases = spec.startsWith('$lib/')
    ? libDirs.map((d) => path.join(d, spec.slice('$lib/'.length)))
    : spec.startsWith('.')
      ? [path.resolve(path.dirname(importer), spec)]
      : []
  return bases.flatMap((b) => [b, `${b}.ts`, `${b}.js`, path.join(b, 'index.ts'), path.join(b, 'index.js')]).filter((c) => known.has(c))
}

const posix = (p: string): string => p.split(path.sep).join('/')

function scanRoot(root: string, honourNotTraversed = true): Scan {
  const { libDirs, routeDirs } = sourceRoots(root)
  const isSource = (f: string): boolean => SOURCE_FILE.test(f) && !TEST_FILE.test(f)
  const routeFiles = routeDirs.flatMap((d) => walkOrEmpty(d).map((file) => ({ routesDir: d, file }))).filter((r) => isSource(r.file))
  // Lib files and the helper files that sit beside routes; the route modules themselves are scanned below.
  const files = [...libDirs.flatMap(walkOrEmpty), ...routeFiles.map((r) => r.file).filter((f) => !ROUTE_MODULE.test(path.basename(f)))].filter(isSource)
  const known = new Set([...files, ...routeFiles.map((r) => r.file)])
  const sources = new Map([...known].map((f) => [f, stripComments(readFileSync(f, 'utf8'))]))
  const edges = (f: string): string[] => importsOf(sources.get(f)!).flatMap((s) => resolveImport(s, f, libDirs, known))
  const skipped = (f: string): boolean => honourNotTraversed && Object.keys(NOT_TRAVERSED).some((suffix) => posix(f).endsWith(suffix))

  const direct = files.filter((f) => DIRECT.test(sources.get(f)!))
  const reaching = new Set(direct)
  for (let hop = 0; hop < IMPORT_HOPS; hop++) {
    const next = files.filter((f) => !reaching.has(f) && !skipped(f) && edges(f).some((d) => reaching.has(d)))
    for (const f of next) reaching.add(f)
  }

  const routes = new Map<string, string[]>()
  for (const { routesDir, file } of routeFiles) {
    if (!ROUTE_MODULE.test(path.basename(file))) continue
    if (!DIRECT.test(sources.get(file)!) && !edges(file).some((d) => reaching.has(d))) continue
    const url = urlPathOf(routesDir, file)
    routes.set(url, [...(routes.get(url) ?? []), posix(path.relative(root, file))])
  }
  return { reaching, direct, routes }
}

const scanCache = new Map<string, Scan>()
/** The scan of a repo-shaped root (cached: the real tree is scanned by several tests). */
function scanOf(root: string): Scan {
  let s = scanCache.get(root)
  if (!s) {
    s = scanRoot(root)
    scanCache.set(root, s)
  }
  return s
}

/** Every route module under a repo-shaped root that reaches a shared-service endpoint, keyed by URL path. */
const serviceReachingRoutes = (root: string): Map<string, string[]> => scanOf(root).routes

/** The entries of PUBLIC_PATHS, read from the hook's source (the array literal, comments removed). */
function publicPathsOf(hooksSource: string): string[] {
  const m = /export const PUBLIC_PATHS[^=]*=\s*\[([\s\S]*?)\n\]/.exec(hooksSource)
  if (!m) return []
  return [...stripComments(m[1]).matchAll(/'([^']+)'/g)].map((x) => x[1])
}

/** How the hook matches an entry of the public list (a mirror of hooks.server.ts matchesPublicPath). */
function matchesPublicPath(entry: string, urlPath: string): boolean {
  if (entry.endsWith('/')) return urlPath.startsWith(entry)
  if (!entry.includes('*')) return urlPath === entry
  const want = entry.split('/')
  const got = urlPath.split('/')
  if (want.length !== got.length) return false
  return want.every((seg, i) => (seg === '*' ? got[i].length > 0 : seg === got[i]))
}

const REAL_PUBLIC_PATHS = publicPathsOf(readFileSync(path.join(REPO_ROOT, 'gremion-ui', 'src', 'hooks.server.ts'), 'utf8'))

/** The config of a tenant that switched every toggleable module off. */
const ALL_MODULES_OFF = {
  modules: Object.fromEntries(MODULE_MANIFESTS.filter((m) => m.toggleable).map((m) => [m.id, false])),
} as unknown as GremionConfig

/**
 * The module-off answer the hook gives for a path when every module is off, or null when it lets the request
 * through: a public path only meets the public module paths, every other path the module route prefixes.
 */
function gateAnswer(urlPath: string, publicPaths: readonly string[] = REAL_PUBLIC_PATHS): string | null {
  return publicPaths.some((e) => matchesPublicPath(e, urlPath))
    ? disabledModuleForPublicPath(urlPath, ALL_MODULES_OFF)
    : disabledModuleForPath(urlPath, ALL_MODULES_OFF)
}

function ungatedRoutes(routes: Map<string, string[]>, publicPaths: readonly string[] = REAL_PUBLIC_PATHS): string[] {
  return [...routes.keys()].filter((p) => gateAnswer(p, publicPaths) === null && !(p in UNGATED_ALLOWED)).sort()
}

describe('shared-service routes sit under the module gate', { timeout: 60_000 }, () => {
  const tmp: string[] = []
  afterAll(() => {
    for (const d of tmp) rmSync(d, { recursive: true, force: true })
  })

  function fixtureRoot(): string {
    const root = mkdtempSync(path.join(os.tmpdir(), 'service-route-gate-'))
    tmp.push(root)
    return root
  }
  function writeFixture(root: string, rel: string, content: string): void {
    const abs = path.join(root, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }

  it('every route module that reaches a shared-service endpoint is gated by a toggleable module', () => {
    const routes = serviceReachingRoutes(REPO_ROOT)
    expect(routes.size).toBeGreaterThan(5)
    expect(ungatedRoutes(routes)).toEqual([])
  })

  it('the route scan sees the routes this guard exists for', () => {
    const routes = serviceReachingRoutes(REPO_ROOT)
    for (const p of ['/api/auth/matrix-token', '/api/video/openid-token', '/api/messages/rooms', '/api/auth/matrix-device', '/elections/manage', '/api/newsletter']) {
      expect(routes.has(p), p).toBe(true)
    }
  })

  it('the route scan follows imports: routes that use the shared-service clients are found', () => {
    const routes = serviceReachingRoutes(REPO_ROOT)
    // These routes name no endpoint themselves; they reach one through the Nextcloud and Matrix clients.
    for (const p of ['/api/files/[...path]', '/api/messages/rooms/[roomId]/typing', '/api/auth/matrix-device']) {
      expect(routes.has(p), p).toBe(true)
    }
  })

  it('every lib file that reads serviceEnv or a service endpoint name is found by the scan', () => {
    const { reaching, direct } = scanOf(REPO_ROOT)
    expect(direct.length).toBeGreaterThan(10)
    for (const f of direct) expect(reaching.has(f), f).toBe(true)
    // The clients of the shared services a route can import directly.
    for (const f of ['polls-client.ts', 'room-admin.ts', 'protocol-documents.ts', 'inprocess-client.ts', 'nextcloud-client.ts', 'helios-client.ts', 'livekit-client.ts']) {
      expect(direct.some((d) => path.basename(d) === f), f).toBe(true)
    }
  })

  it('every entry of NOT_TRAVERSED names a file that would otherwise reach a service endpoint', () => {
    const open = scanRoot(REPO_ROOT, false)
    for (const [suffix, reason] of Object.entries(NOT_TRAVERSED)) {
      expect(reason.length).toBeGreaterThan(20)
      const hits = [...open.reaching].filter((f) => posix(f).endsWith(suffix))
      expect(hits.length, `${suffix} no longer reaches a service endpoint: remove it from NOT_TRAVERSED`).toBeGreaterThan(0)
      expect(scanOf(REPO_ROOT).reaching.has(hits[0])).toBe(false)
    }
  })

  it('the public list is read from the hook source', () => {
    expect(REAL_PUBLIC_PATHS).toContain('/api/health')
    expect(REAL_PUBLIC_PATHS).toContain('/livekit/')
    expect(REAL_PUBLIC_PATHS).toContain('/api/public/protocols/*/pdf')
    expect(REAL_PUBLIC_PATHS.length).toBeGreaterThan(10)
  })

  it('every allow-list entry names a route that still reaches a service endpoint and is still outside the gate', () => {
    const routes = serviceReachingRoutes(REPO_ROOT)
    for (const p of Object.keys(UNGATED_ALLOWED)) {
      expect(routes.has(p), `${p} no longer reaches a service endpoint: remove it from UNGATED_ALLOWED`).toBe(true)
      expect(gateAnswer(p), `${p} is gated now: remove it from UNGATED_ALLOWED`).toBeNull()
      expect(UNGATED_ALLOWED[p].length).toBeGreaterThan(20)
    }
  })

  it('a route that reads serviceEnv outside every gated module is reported', () => {
    const root = fixtureRoot()
    writeFixture(
      root,
      'modules/fake/app/routes/api/fake-ungated/+server.ts',
      "import { serviceEnv } from '$lib/server/env/service-env'\nexport const GET = () => new Response(serviceEnv('NEXTCLOUD_URL') ?? '')\n",
    )
    expect(ungatedRoutes(serviceReachingRoutes(root))).toEqual(['/api/fake-ungated'])
  })

  it('a route that reaches a service only through a lib client is reported', () => {
    const root = fixtureRoot()
    writeFixture(
      root,
      'modules/fake/app/lib/server/fake/fake-client.ts',
      "import { serviceEnv } from '$lib/server/env/service-env'\nexport const base = () => serviceEnv('HELIOS_URL')\n",
    )
    writeFixture(
      root,
      'modules/fake/app/lib/server/fake/facade.ts',
      "import { base } from './fake-client'\nexport const facade = () => base()\n",
    )
    writeFixture(
      root,
      'modules/fake/app/routes/api/fake-indirect/+server.ts',
      "import { facade } from '$lib/server/fake/facade'\nexport const GET = () => new Response(String(facade()))\n",
    )
    expect(ungatedRoutes(serviceReachingRoutes(root))).toEqual(['/api/fake-indirect'])
  })

  it('a public path under a module prefix does not count as gated by that prefix', () => {
    // The hook sends a path on the public list past the module route prefixes; only the public module
    // paths apply to it. /api/messages/rooms is under the messages prefix, so it is gated unless it is public.
    expect(gateAnswer('/api/messages/rooms', [])).toBe('messages')
    expect(gateAnswer('/api/messages/rooms', ['/api/messages/rooms'])).toBeNull()
    const root = fixtureRoot()
    writeFixture(
      root,
      'modules/fake/app/routes/api/messages/rooms/+server.ts',
      "import { serviceEnv } from '$lib/server/env/service-env'\nexport const GET = () => new Response(serviceEnv('MATRIX_URL') ?? '')\n",
    )
    const routes = serviceReachingRoutes(root)
    expect(ungatedRoutes(routes, [])).toEqual([])
    expect(ungatedRoutes(routes, ['/api/messages/rooms'])).toEqual(['/api/messages/rooms'])
  })

  it('a route that only mentions a service name in a comment is not a reader', () => {
    const root = fixtureRoot()
    writeFixture(root, 'modules/fake/app/routes/api/fake-quiet/+server.ts', '// the shared MATRIX_URL is not read here\nexport const GET = () => new Response("ok")\n')
    expect(serviceReachingRoutes(root).size).toBe(0)
  })
})
