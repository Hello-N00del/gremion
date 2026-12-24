// TASK-043 TDD 19 (G4): the tenant-create image (gremion-ui/Dockerfile's
// builder stage) carries everything the verbs load: every module.json of the
// catalogue, the migration directory of every module that declares a database,
// and the manifest AND source of every workspace package @gremion/provisioning
// reaches. A dropped COPY goes RED here, not on a host.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { formerOpsTemplates } from './ops-realm-repair'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..')
const dockerfile = readFileSync(join(REPO, 'gremion-ui', 'Dockerfile'), 'utf-8')
const copies = dockerfile
  .split('\n')
  .map((l) => /^COPY\s+(?!--from)(\S+)\s+(\S+)\s*$/.exec(l.trim()))
  .filter((m): m is RegExpExecArray => m !== null)
  .map((m) => m[1]!)

function workspaceDeps(pkg: string, seen = new Set<string>()): Set<string> {
  const json = JSON.parse(readFileSync(join(REPO, 'packages', pkg, 'package.json'), 'utf-8')) as { dependencies?: Record<string, string> }
  for (const [name, range] of Object.entries(json.dependencies ?? {})) {
    if (!range.startsWith('workspace:') || !name.startsWith('@gremion/')) continue
    const dir = name.slice('@gremion/'.length)
    if (seen.has(dir)) continue
    seen.add(dir)
    workspaceDeps(dir, seen)
  }
  return seen
}

describe('the tenant-create image (G4)', () => {
  const modules = readdirSync(join(REPO, 'modules')).filter((d) => existsSync(join(REPO, 'modules', d, 'module.json')))

  it('the catalogue is non-empty (the check is not vacuous)', () => {
    expect(modules.length).toBeGreaterThan(5)
  })

  it.each(modules)('module %s: its module.json is copied, and its migrations when it declares a database', (id) => {
    expect(copies).toContain(`modules/${id}/module.json`)
    const mj = JSON.parse(readFileSync(join(REPO, 'modules', id, 'module.json'), 'utf-8')) as { runtime: { database: { migrations: string } | null } }
    // a module without a database needs no migrations COPY: expect exactly what it declares
    const wanted = mj.runtime.database ? [`modules/${id}/${mj.runtime.database.migrations}`] : []
    expect(copies).toEqual(expect.arrayContaining(wanted))
  })

  it('every workspace package @gremion/provisioning reaches is copied, manifest first and then source', () => {
    const deps = [...workspaceDeps('provisioning'), 'provisioning']
    expect(deps).toEqual(expect.arrayContaining(['tenant-store', 'module-catalogue', 'edge-routers', 'nats-auth', 'db']))
    for (const d of deps) {
      const manifest = copies.indexOf(`packages/${d}/package.json`)
      const source = copies.indexOf(`packages/${d}`)
      expect(manifest, `COPY packages/${d}/package.json`).toBeGreaterThan(-1)
      expect(source, `COPY packages/${d}`).toBeGreaterThan(manifest)
    }
  })

  // The compose file mounts the present ops template only: the earlier ones init repairs from ride in with
  // gremion-ui/, beside the repair module.
  it('carries the earlier ops templates', () => {
    expect(copies).toContain('gremion-ui')
    expect(formerOpsTemplates().length).toBeGreaterThan(0)
    expect(readFileSync(join(REPO, '.dockerignore'), 'utf-8')).not.toContain('ops-realm-former')
  })

  it('no module package.json is copied (it would join the frozen install as a workspace project)', () => {
    expect(copies.filter((c) => /^modules\/[^/]+\/package\.json$/.test(c))).toEqual([])
  })
})

// R6: the blueprint registry serves `<ID>_BLUEPRINT@1` from verticals/<id>/ at runtime
// (existing tenants' STURA_BLUEPRINT@1, /api/setup/seed). The runtime stage (the last FROM)
// must copy the directory from the builder and point GREMION_VERTICALS_DIR at it, or the
// running image refuses every vertical ref as unknown.
describe('the runtime image carries the vertical data (R6)', () => {
  const stages = dockerfile.split(/^(?=FROM\s)/m)
  const runtime = stages[stages.length - 1]!

  it('the runtime stage is not the builder (the check is not vacuous)', () => {
    expect(stages.length).toBeGreaterThan(1)
    expect(runtime).not.toMatch(/\bAS\s+builder\b/i)
  })

  it('copies /repo/verticals from the builder into the runtime stage', () => {
    expect(runtime).toMatch(/^COPY\s+--from=builder\s+\/repo\/verticals\s+\.\/verticals\/?\s*$/m)
  })

  it('points GREMION_VERTICALS_DIR at the copied directory', () => {
    expect(runtime).toMatch(/^ENV\s+GREMION_VERTICALS_DIR=\/app\/verticals\s*$/m)
  })
})
