import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// TASK-044-b guard: level 2 (config.modules) never decides on its own whether a module is served. Everything that
// serves or hides a module reads the effective state (module-gate.ts: effectiveModuleState, moduleGateResponse,
// disabledModuleForPath, effectiveModules, isModuleServed), which folds in level 1 (the platform enablement). A file
// that reads config.modules directly for a serving decision would let a customer's own switch widen what the
// platform enabled.
//
// The scan finds every non-test source file under gremion-ui/src and modules/*/app that reads a config's modules
// map (config.modules, cfg.modules, readConfig().modules, tenant.config.modules, ...) and requires each to be on
// one of the lists below. A new reader fails this test until it is routed through the effective state or listed
// here with its reason, so the decision is made on purpose.

const here = dirname(fileURLToPath(import.meta.url))
const uiRoot = join(here, '..', '..', '..') // gremion-ui
const repoRoot = join(uiRoot, '..')

/** The places that may read config.modules for the effective-state rule itself or to write it (the spec's list). */
const OWNERS: readonly string[] = [
  'gremion-ui/src/lib/server/config.ts',
  'gremion-ui/src/lib/server/module-level1.ts',
  'gremion-ui/src/lib/server/module-gate.ts',
  'gremion-ui/src/lib/server/module-migrations.ts',
  'gremion-ui/src/lib/modules/realm.ts',
  'gremion-ui/src/routes/api/settings/', // directory prefix: the settings routes read it to write it back
]

/**
 * Level-2 state machinery and diagnostics, none of which decides whether a request is served: the council switch
 * (the reconciler, the service, the Karenz engine) manages level 2 itself; erasure, the processing register and the
 * health probe look at what data a module holds or what is deployed, not at who may use it. The seed port of the
 * member import and the structure of a new customer (apply-structure.ts) carry a `modules` field that is a seed
 * list made from the platform enablement (seedModulesFor), not a config map. The same holds for the handover
 * track: its `modules` is the list of modules whose contributions the track selects (a payload field of the track,
 * shown on the track page by track-screens.ts), and whether such a module is served is asked through
 * moduleStateForCurrentTenant, never by reading a config.
 */
const LEVEL2_STATE_AND_DIAGNOSTICS: readonly string[] = [
  'gremion-ui/src/lib/server/module-switch/',
  'gremion-ui/src/lib/server/module-karenz/',
  'gremion-ui/src/lib/server/erasure/service.ts',
  'gremion-ui/src/lib/server/verarbeitungsverzeichnis.ts',
  'gremion-ui/src/lib/server/tenant/provisioner/member-import-adapters.ts',
  'gremion-ui/src/lib/server/tenant/provisioner/apply-structure.ts',
  'modules/handover/app/lib/server/handover/contributions.ts',
  'modules/handover/app/lib/server/handover/events-service.ts',
  'modules/handover/app/lib/server/handover/tracks-service.ts',
  'modules/handover/app/lib/server/handover/track-screens.ts',
  'gremion-ui/src/routes/api/health/+server.ts',
  'gremion-ui/src/routes/systemstatus/',
]

/**
 * Readers that hand the modules map to the effective-state helper and use only what it returns. Each entry names
 * the helper call the third test pins in the file.
 */
const ROUTED_THROUGH_EFFECTIVE_STATE: Readonly<Record<string, string>> = {
  'gremion-ui/src/routes/+layout.server.ts': 'effectiveModules(',
  'modules/votes/app/routes/votes/+page.server.ts': "isModuleServed('elections'",
  'gremion-ui/src/lib/server/protocols/document-port.ts': "moduleStateFor('files'",
  'gremion-ui/src/lib/server/governance/provisioning/orchestrator.ts': 'effectiveModulesForCurrentTenant(',
  'modules/files/app/lib/server/files/retained-sink.ts': "moduleStateForTenant('files'",
}

/**
 * Any read of a modules map: a property access on anything (config.modules, readConfig(tenant).modules, a
 * line-broken receiver with the dot on the next line), a destructuring that takes the modules key (also renamed
 * or with a default), or a bracket access. The scan is receiver-agnostic on purpose: a new spelling of the same
 * read cannot slip past a list of receiver names. A hit that is not a config read (a port field, a payload) is
 * classified by file above. Only server-side files are scanned: a .svelte file cannot import the server config
 * and runs on the layout payload, which is already the effective map.
 */
const READS: readonly RegExp[] = [
  /[\w)\]]\s*\??\.\s*modules\b/,
  /\{(?:[^{}]|\{[^{}]*\})*\bmodules\b(?:[^{}]|\{[^{}]*\})*\}\s*=/,
  /\[\s*['"]modules['"]\s*\]/,
]
const reads = (src: string): boolean => READS.some((r) => r.test(src))

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
    .replace(/<!--[\s\S]*?-->/g, '')
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    // paraglide: the generated message functions, not source
    if (name === 'node_modules' || name === '.svelte-kit' || name === 'build' || name === 'dist' || name === 'paraglide') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (/\.(ts|js|mjs)$/.test(name) && !/\.(test|spec)\.[tj]s$/.test(name) && !/\.testkit\./.test(name)) out.push(full)
  }
}

/** The files under gremion-ui/src and modules/<id>/app whose code (comments stripped) reads a config's modules map. */
function readers(root = repoRoot, only?: string[]): string[] {
  const files: string[] = []
  if (only) files.push(...only)
  else {
    walk(join(root, 'gremion-ui', 'src'), files)
    for (const id of readdirSync(join(root, 'modules'))) {
      const app = join(root, 'modules', id, 'app')
      try {
        if (statSync(app).isDirectory()) walk(app, files)
      } catch {
        /* a module without an app directory */
      }
    }
  }
  return files
    .filter((f) => reads(stripComments(readFileSync(f, 'utf8'))))
    .map((f) => relative(root, f).split(sep).join('/'))
}

const covered = (file: string, lists: readonly string[]): boolean => lists.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p))

/** The generated overlay copies of modules/<id>/app files live under gremion-ui/src; the module source is the one to edit. */
function overlayCopyOfModuleFile(file: string): boolean {
  if (!file.startsWith('gremion-ui/src/')) return false
  const rel = file.slice('gremion-ui/src/'.length)
  for (const id of readdirSync(join(repoRoot, 'modules'))) {
    try {
      if (statSync(join(repoRoot, 'modules', id, 'app', rel)).isFile()) return true
    } catch {
      /* not a copy of this module's file */
    }
  }
  return false
}

const routedFiles = Object.keys(ROUTED_THROUGH_EFFECTIVE_STATE)
const isListed = (file: string): boolean =>
  covered(file, OWNERS) || covered(file, LEVEL2_STATE_AND_DIAGNOSTICS) || covered(file, routedFiles)

describe('no reader of config.modules decides serving on level 2 alone', () => {
  it('every reader is the effective-state owner, level-2 machinery, or routed through the effective state', () => {
    const found = readers().filter((f) => !overlayCopyOfModuleFile(f))
    const stray = found.filter((f) => !isListed(f))
    expect(stray, 'read the modules map without going through module-gate.ts (effective state): ' + stray.join(', ')).toEqual([])
  })

  it('the allow lists carry no dead entries', () => {
    const found = new Set(readers().filter((f) => !overlayCopyOfModuleFile(f)))
    const readsSomewhere = (entry: string) => [...found].some((f) => (entry.endsWith('/') ? f.startsWith(entry) : f === entry))
    // OWNERS may name a file that only writes; the other two lists must each match a real reader.
    for (const entry of [...LEVEL2_STATE_AND_DIAGNOSTICS, ...routedFiles]) {
      expect(readsSomewhere(entry), entry + ' no longer reads the modules map: drop it from the list').toBe(true)
    }
  })

  it('every routed reader calls its effective-state helper', () => {
    for (const [file, call] of Object.entries(ROUTED_THROUGH_EFFECTIVE_STATE)) {
      expect(readFileSync(join(repoRoot, file), 'utf8'), file).toContain(call)
    }
  })

  // Guard efficacy: the scan must actually see a seeded read. A scanner that matched nothing would pass forever.
  it('SEEDED: every spelling of a modules read is found, a commented one is not', () => {
    const seeded = [
      'const on = readConfig().modules.board === true',
      'if (!cfg.modules[id]) return',
      'return tenant.config.modules?.board !== false',
      'const m = config.modules',
      'return readConfig(tenant).modules?.files === true',
      'const { modules } = readConfig()',
      'const { modules: mods } = await loadConfig(tenant)',
      'const { brand, modules = {} } = cfg',
      'const on = cfg\n    .modules.files',
      "const m = cfg['modules']",
    ]
    for (const line of seeded) expect(reads(stripComments(line)), line).toBe(true)
    expect(reads(stripComments('// config.modules is level 2\nconst x = 1'))).toBe(false)
    expect(reads(stripComments('/* cfg.modules */ const x = 1'))).toBe(false)
    expect(reads(stripComments("import { registry } from '$lib/modules/registry'"))).toBe(false)
  })

  it('SEEDED: a stray file outside every list fails the check', () => {
    expect(isListed('gremion-ui/src/lib/server/some-new-reader.ts')).toBe(false)
  })
})
