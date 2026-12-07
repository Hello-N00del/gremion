// One Matrix, Helios, LiveKit and Nextcloud serve an install; every tenant reads the shared endpoints
// field by field (`tenant value ?? serviceEnv(NAME)`), and what keeps a tenant away from a service it
// did not select is the per-tenant module gate (module-gate.ts, wired in hooks.server.ts). This guard
// pins the other half of that arrangement: every route module that reads a shared-service endpoint
// sits under a route prefix of a toggleable module, so a tenant with that module off gets the
// module-off answer before the handler runs. A route outside a gated module needs an entry in
// UNGATED_ALLOWED with the reason.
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

/** Route modules that are allowed to read a shared-service endpoint outside every gated module. */
const UNGATED_ALLOWED: Readonly<Record<string, string>> = Object.freeze({
  '/api/internal/newsletter/render':
    'machine callback of the publishing leaf, authenticated by a shared-secret header before anything else; reads only the name of the Nextcloud service account',
})

// The names themselves, the seam, the route-facing helpers that resolve an endpoint for a handler, and the
// clients of the shared services a route can import directly.
const ACCESSOR = new RegExp(
  [
    '\\bserviceEnv\\b',
    '\\bSERVICE_ENDPOINT_NAMES\\b',
    '\\b(?:matrixBaseUrl|matrixServerName|heliosBase)\\b',
    '\\b(?:getSynapseAdmin|getMatrixClient|getMessagesBackend)\\b',
    "/(?:matrix-client|synapse-admin|livekit-client|livekit-jwt|helios-client|nextcloud-client|caldav-client)['\"]",
    `\\b(?:${SERVICE_ENDPOINT_NAMES.join('|')})\\b`,
  ].join('|'),
)

const ROUTE_MODULE = /^\+(?:server|page\.server|layout\.server|page|layout)\.(?:ts|js)$/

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

/** The URL path a route file serves: the directory below `routes/`, route groups `(x)` removed. */
function urlPathOf(routesDir: string, file: string): string {
  const segs = path.relative(routesDir, path.dirname(file)).split(path.sep).filter((s) => s !== '' && !/^\(.*\)$/.test(s))
  return '/' + segs.join('/')
}

/** Every route module under a repo-shaped root that reads a shared-service endpoint, keyed by URL path. */
function serviceReadingRoutes(root: string): Map<string, string[]> {
  const found = new Map<string, string[]>()
  const routeDirs: string[] = []
  const modulesDir = path.join(root, 'modules')
  try {
    for (const m of readdirSync(modulesDir)) routeDirs.push(path.join(modulesDir, m, 'app', 'routes'))
  } catch {
    // no modules/ in this root
  }
  routeDirs.push(path.join(root, 'gremion-ui', 'src', 'routes'))
  for (const routesDir of routeDirs) {
    let files: string[]
    try {
      files = walk(routesDir)
    } catch {
      continue
    }
    for (const file of files) {
      if (!ROUTE_MODULE.test(path.basename(file))) continue
      if (!ACCESSOR.test(stripComments(readFileSync(file, 'utf8')))) continue
      const url = urlPathOf(routesDir, file)
      found.set(url, [...(found.get(url) ?? []), path.relative(root, file).split(path.sep).join('/')])
    }
  }
  return found
}

/** The config of a tenant that switched every toggleable module off. */
const ALL_MODULES_OFF = {
  modules: Object.fromEntries(MODULE_MANIFESTS.filter((m) => m.toggleable).map((m) => [m.id, false])),
} as unknown as GremionConfig

/** The module-off answer the gate gives for a path when every module is off, or null when it lets it through. */
function gateAnswer(urlPath: string): string | null {
  return disabledModuleForPath(urlPath, ALL_MODULES_OFF) ?? disabledModuleForPublicPath(urlPath, ALL_MODULES_OFF)
}

function ungatedRoutes(routes: Map<string, string[]>): string[] {
  return [...routes.keys()].filter((p) => gateAnswer(p) === null && !(p in UNGATED_ALLOWED)).sort()
}

describe('shared-service routes sit under the module gate', () => {
  const tmp: string[] = []
  afterAll(() => {
    for (const d of tmp) rmSync(d, { recursive: true, force: true })
  })

  it('every route module that reads a shared-service endpoint is gated by a toggleable module', () => {
    const routes = serviceReadingRoutes(REPO_ROOT)
    expect(routes.size).toBeGreaterThan(5)
    expect(ungatedRoutes(routes)).toEqual([])
  })

  it('the route scan sees the routes this guard exists for', () => {
    const routes = serviceReadingRoutes(REPO_ROOT)
    for (const p of ['/api/auth/matrix-token', '/api/video/openid-token', '/api/messages/rooms', '/api/auth/matrix-device', '/elections/manage', '/api/newsletter']) {
      expect(routes.has(p), p).toBe(true)
    }
  })

  it('every allow-list entry names a route that still reads a service endpoint and is still outside the gate', () => {
    const routes = serviceReadingRoutes(REPO_ROOT)
    for (const p of Object.keys(UNGATED_ALLOWED)) {
      expect(routes.has(p), `${p} no longer reads a service endpoint: remove it from UNGATED_ALLOWED`).toBe(true)
      expect(gateAnswer(p), `${p} is gated now: remove it from UNGATED_ALLOWED`).toBeNull()
      expect(UNGATED_ALLOWED[p].length).toBeGreaterThan(20)
    }
  })

  it('a route that reads serviceEnv outside every gated module is reported', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'service-route-gate-'))
    tmp.push(root)
    const dir = path.join(root, 'modules', 'fake', 'app', 'routes', 'api', 'fake-ungated')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      path.join(dir, '+server.ts'),
      "import { serviceEnv } from '$lib/server/env/service-env'\nexport const GET = () => new Response(serviceEnv('NEXTCLOUD_URL') ?? '')\n",
    )
    expect(ungatedRoutes(serviceReadingRoutes(root))).toEqual(['/api/fake-ungated'])
  })

  it('a route that only mentions a service name in a comment is not a reader', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'service-route-gate-'))
    tmp.push(root)
    const dir = path.join(root, 'modules', 'fake', 'app', 'routes', 'api', 'fake-quiet')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, '+server.ts'), '// the shared MATRIX_URL is not read here\nexport const GET = () => new Response("ok")\n')
    expect(serviceReadingRoutes(root).size).toBe(0)
  })
})
