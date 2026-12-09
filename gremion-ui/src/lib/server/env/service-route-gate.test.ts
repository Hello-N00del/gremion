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
//
// What the scan sees is static imports (a relative or `$lib` specifier, a `.js` specifier read as its `.ts`
// file, and a module file's relative import resolved where the module sits once it is overlaid onto the shell).
// A call through the data-provider registry (getDataProvider('<module>:<name>')) names no import, so it is
// outside this scan: the root layout and the dashboard ask providers, and the layout asks the messages and votes
// providers only while the module is not switched off (layout.server.test.ts covers that); the calendar
// providers read the tenant's own database.
// The protocol document port, the setup health probes (/api/health, /systemstatus), the provisioning subsystems,
// the erasure hooks and the Karenz participants also reach Nextcloud, Synapse or Helios through the runtime
// registry without an import. The document port, the health probe and provisioning check the module switch
// themselves (the status page passes the switches to its probe helper). The erasure hooks (the always-on route
// /api/settings/erasure runs the files, votes and messaging hooks) deliberately also run for a module that is
// switched off but still has a live Karenz row, because the person's data stays in the external store while the
// module is off. The Karenz participants (elections, files, messaging, votes) have their own registry
// (module-karenz/participants.ts) and are driven by the Karenz engine.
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

// One left-to-right pass: a string or template literal is kept as written, a block or line comment is dropped,
// whichever starts first wins. (Two separate passes let a glob such as /api/x/* inside a line comment open a
// block comment, or a double slash inside a block comment cut its closing marker off.)
const COMMENT_OR_STRING = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g

function stripComments(src: string): string {
  return src.replace(COMMENT_OR_STRING, (m) => (m.startsWith('/*') || m.startsWith('//') ? ' ' : m))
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
 * Files that define the seam or list endpoint names without reading an endpoint: the serviceEnv seam, the frozen
 * list of service-endpoint names, and the list of per-tenant names that platformEnv refuses. They are keyed by a
 * path suffix and are not direct readers, so the files that import them for a name are not counted either.
 */
const NAME_LISTS: readonly string[] = Object.freeze([
  'lib/server/env/service-env.ts',
  'lib/server/env/service-endpoint-names.js',
  'lib/server/env/per-tenant-env-names.js',
])

interface Scan {
  /** Non-test lib and route-helper files that read an endpoint, or import a file that reaches one (the fixed point). */
  reaching: Set<string>
  /** The lib and route-helper files that read an endpoint themselves. */
  direct: string[]
  /** Route modules that reach one, keyed by URL path. */
  routes: Map<string, string[]>
}

/** Where a module file sits once the module's app/ is overlaid onto gremion-ui/src (null for any other file). */
function overlayMirror(importer: string): string | null {
  const m = /^(.*)[\\/]modules[\\/][^\\/]+[\\/]app[\\/](.*)$/.exec(importer)
  return m ? path.join(m[1], 'gremion-ui', 'src', m[2]) : null
}

/**
 * The source files a specifier can point at: `$lib/x` in every lib root, relative paths from the importer (and,
 * for a module file, from the place it occupies in the overlaid shell). A `.js` specifier names the `.ts` file.
 */
function resolveImport(spec: string, importer: string, libDirs: string[], known: Set<string>): string[] {
  const importers = [importer, overlayMirror(importer)].filter((x): x is string => x !== null)
  const bases = spec.startsWith('$lib/')
    ? libDirs.map((d) => path.join(d, spec.slice('$lib/'.length)))
    : spec.startsWith('.')
      ? importers.map((i) => path.resolve(path.dirname(i), spec))
      : []
  return bases
    .flatMap((b) => [b, `${b}.ts`, `${b}.js`, `${b.replace(/\.js$/, '')}.ts`, path.join(b, 'index.ts'), path.join(b, 'index.js')])
    .filter((c) => known.has(c))
}

const posix = (p: string): string => p.split(path.sep).join('/')

function scanRoot(root: string): Scan {
  const { libDirs, routeDirs } = sourceRoots(root)
  const isSource = (f: string): boolean => SOURCE_FILE.test(f) && !TEST_FILE.test(f)
  const routeFiles = routeDirs.flatMap((d) => walkOrEmpty(d).map((file) => ({ routesDir: d, file }))).filter((r) => isSource(r.file))
  // Lib files and the helper files that sit beside routes; the route modules themselves are scanned below.
  const files = [...libDirs.flatMap(walkOrEmpty), ...routeFiles.map((r) => r.file).filter((f) => !ROUTE_MODULE.test(path.basename(f)))].filter(isSource)
  const known = new Set([...files, ...routeFiles.map((r) => r.file)])
  const sources = new Map([...known].map((f) => [f, stripComments(readFileSync(f, 'utf8'))]))
  const edges = (f: string): string[] => importsOf(sources.get(f)!).flatMap((s) => resolveImport(s, f, libDirs, known))
  const isNameList = (f: string): boolean => NAME_LISTS.some((suffix) => posix(f).endsWith(suffix))

  const direct = files.filter((f) => !isNameList(f) && DIRECT.test(sources.get(f)!))
  const reaching = new Set(direct)
  for (let changed = true; changed; ) {
    changed = false
    for (const f of files) {
      if (reaching.has(f) || isNameList(f)) continue
      if (edges(f).some((d) => reaching.has(d))) {
        reaching.add(f)
        changed = true
      }
    }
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
async function gateAnswer(urlPath: string, publicPaths: readonly string[] = REAL_PUBLIC_PATHS): Promise<string | null> {
  const verdict = publicPaths.some((e) => matchesPublicPath(e, urlPath))
    ? await disabledModuleForPublicPath(urlPath, ALL_MODULES_OFF)
    : await disabledModuleForPath(urlPath, ALL_MODULES_OFF)
  return verdict?.moduleId ?? null
}

async function ungatedRoutes(routes: Map<string, string[]>, publicPaths: readonly string[] = REAL_PUBLIC_PATHS): Promise<string[]> {
  const answers = await Promise.all([...routes.keys()].map(async (p) => [p, await gateAnswer(p, publicPaths)] as const))
  return answers.filter(([p, answer]) => answer === null && !(p in UNGATED_ALLOWED)).map(([p]) => p).sort()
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

  it('every route module that reaches a shared-service endpoint is gated by a toggleable module', async () => {
    const routes = serviceReachingRoutes(REPO_ROOT)
    expect(routes.size).toBeGreaterThan(5)
    expect(await ungatedRoutes(routes)).toEqual([])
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

  it('the scan finds the clients of the shared services as direct readers', () => {
    const { direct } = scanOf(REPO_ROOT)
    for (const f of ['polls-client.ts', 'room-admin.ts', 'protocol-documents.ts', 'inprocess-client.ts', 'nextcloud-client.ts', 'helios-client.ts', 'livekit-client.ts']) {
      expect(direct.some((d) => path.basename(d) === f), f).toBe(true)
    }
  })

  it('every name-list file exists and is not counted as a reader', () => {
    const { direct } = scanOf(REPO_ROOT)
    const { libDirs } = sourceRoots(REPO_ROOT)
    const all = libDirs.flatMap(walkOrEmpty).map(posix)
    for (const suffix of NAME_LISTS) {
      expect(all.some((f) => f.endsWith(suffix)), `${suffix} no longer exists: remove it from NAME_LISTS`).toBe(true)
      expect(direct.some((f) => posix(f).endsWith(suffix)), suffix).toBe(false)
    }
  })

  it('the public list is read from the hook source', () => {
    expect(REAL_PUBLIC_PATHS).toContain('/api/health')
    expect(REAL_PUBLIC_PATHS).toContain('/livekit/')
    expect(REAL_PUBLIC_PATHS).toContain('/api/public/protocols/*/pdf')
    expect(REAL_PUBLIC_PATHS.length).toBeGreaterThan(10)
  })

  it('every allow-list entry names a route that still reaches a service endpoint and is still outside the gate', async () => {
    const routes = serviceReachingRoutes(REPO_ROOT)
    for (const p of Object.keys(UNGATED_ALLOWED)) {
      expect(routes.has(p), `${p} no longer reaches a service endpoint: remove it from UNGATED_ALLOWED`).toBe(true)
      expect(await gateAnswer(p), `${p} is gated now: remove it from UNGATED_ALLOWED`).toBeNull()
      expect(UNGATED_ALLOWED[p].length).toBeGreaterThan(20)
    }
  })

  it('a route that reads serviceEnv outside every gated module is reported', async () => {
    const root = fixtureRoot()
    writeFixture(
      root,
      'modules/fake/app/routes/api/fake-ungated/+server.ts',
      "import { serviceEnv } from '$lib/server/env/service-env'\nexport const GET = () => new Response(serviceEnv('NEXTCLOUD_URL') ?? '')\n",
    )
    expect(await ungatedRoutes(serviceReachingRoutes(root))).toEqual(['/api/fake-ungated'])
  })

  it('a route that reaches a service only through a lib client is reported', async () => {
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
    expect(await ungatedRoutes(serviceReachingRoutes(root))).toEqual(['/api/fake-indirect'])
  })

  it('a public path under a module prefix does not count as gated by that prefix', async () => {
    // The hook sends a path on the public list past the module route prefixes; only the public module
    // paths apply to it. /api/messages/rooms is under the messages prefix, so it is gated unless it is public.
    expect(await gateAnswer('/api/messages/rooms', [])).toBe('messages')
    expect(await gateAnswer('/api/messages/rooms', ['/api/messages/rooms'])).toBeNull()
    const root = fixtureRoot()
    writeFixture(
      root,
      'modules/fake/app/routes/api/messages/rooms/+server.ts',
      "import { serviceEnv } from '$lib/server/env/service-env'\nexport const GET = () => new Response(serviceEnv('MATRIX_URL') ?? '')\n",
    )
    const routes = serviceReachingRoutes(root)
    expect(await ungatedRoutes(routes, [])).toEqual([])
    expect(await ungatedRoutes(routes, ['/api/messages/rooms'])).toEqual(['/api/messages/rooms'])
  })

  it('a line comment that holds a glob does not hide the code after it', async () => {
    const root = fixtureRoot()
    writeFixture(
      root,
      'modules/fake/app/routes/api/fake-glob/+server.ts',
      [
        '// served under /api/x/* only',
        "import { serviceEnv } from '$lib/server/env/service-env'",
        "export const GET = () => new Response(serviceEnv('NEXTCLOUD_URL') ?? '')",
        '/** the end of a later doc comment */',
        '',
      ].join('\n'),
    )
    expect(await ungatedRoutes(serviceReachingRoutes(root))).toEqual(['/api/fake-glob'])
  })

  it('a block comment that holds a double slash does not hide the code after it', async () => {
    const root = fixtureRoot()
    writeFixture(
      root,
      'modules/fake/app/routes/api/fake-block/+server.ts',
      [
        "/* see // the old call */ import { serviceEnv } from '$lib/server/env/service-env'",
        "export const GET = () => new Response(serviceEnv('NEXTCLOUD_URL') ?? '')",
        '/** the end of a later doc comment */',
        '',
      ].join('\n'),
    )
    expect(await ungatedRoutes(serviceReachingRoutes(root))).toEqual(['/api/fake-block'])
  })

  it('an import written with a .js specifier is followed to the .ts file', async () => {
    const root = fixtureRoot()
    writeFixture(
      root,
      'modules/fake/app/lib/server/fake/base.ts',
      "import { serviceEnv } from '$lib/server/env/service-env'\nexport const base = () => serviceEnv('HELIOS_URL')\n",
    )
    writeFixture(root, 'modules/fake/app/lib/server/fake/facade.ts', "import { base } from './base.js'\nexport const facade = () => base()\n")
    writeFixture(
      root,
      'modules/fake/app/routes/api/fake-js-specifier/+server.ts',
      "import { facade } from '$lib/server/fake/facade'\nexport const GET = () => new Response(String(facade()))\n",
    )
    expect(await ungatedRoutes(serviceReachingRoutes(root))).toEqual(['/api/fake-js-specifier'])
  })

  it('a relative import from a module into the shell is followed through the overlay layout', async () => {
    // A module file that imports '../shared.js' meets, once the module is overlaid onto the shell,
    // gremion-ui/src/lib/server/shared.ts: the scan resolves it there when the module has no such file.
    const root = fixtureRoot()
    writeFixture(
      root,
      'gremion-ui/src/lib/server/shared.ts',
      "import { serviceEnv } from '$lib/server/env/service-env'\nexport const shared = () => serviceEnv('NEXTCLOUD_URL')\n",
    )
    writeFixture(root, 'modules/fake/app/lib/server/fake/uses-shell.ts', "import { shared } from '../shared.js'\nexport const usesShell = () => shared()\n")
    writeFixture(
      root,
      'modules/fake/app/routes/api/fake-overlay/+server.ts',
      "import { usesShell } from '$lib/server/fake/uses-shell'\nexport const GET = () => new Response(String(usesShell()))\n",
    )
    expect(await ungatedRoutes(serviceReachingRoutes(root))).toEqual(['/api/fake-overlay'])
  })

  it('a route that only mentions a service name in a comment is not a reader', () => {
    const root = fixtureRoot()
    writeFixture(root, 'modules/fake/app/routes/api/fake-quiet/+server.ts', '// the shared MATRIX_URL is not read here\nexport const GET = () => new Response("ok")\n')
    expect(serviceReachingRoutes(root).size).toBe(0)
  })
})
