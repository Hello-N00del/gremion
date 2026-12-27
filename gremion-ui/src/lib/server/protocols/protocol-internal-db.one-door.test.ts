// The internal part of the minutes reaches nobody by a second way. Its table is named in the one
// file of the app that reads and writes it, and in the list of the customer's full export; that file
// is imported by four routes only. So no list, search, calendar offer, handover, mail, notification,
// document, audit entry or log line can carry it. A new reader turns this test red: decide who may
// read it there (governance/visibility.ts, canReadInternalPart), then add it here.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../../..')
const ROOTS = ['gremion-ui/src', 'gremion-public/src', 'modules', 'services', 'packages', 'apps']

/** Without comments: a mention in one is no reader. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
    .replace(/<!--[\s\S]*?-->/g, '')
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    // paraglide: the generated message functions, not source
    if (['node_modules', '.svelte-kit', 'build', 'dist', 'paraglide', 'test', 'tests'].includes(name)) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|js|mjs|svelte|sql)$/.test(name) && !/\.(test|spec)\.[tj]s$/.test(name)) out.push(full)
  }
}

const files: string[] = []
for (const root of ROOTS) walk(join(repoRoot, root), files)
const sources = files.map((file) => ({
  file: relative(repoRoot, file).split(sep).join('/'),
  code: stripComments(readFileSync(file, 'utf8')),
}))

const naming = (pattern: RegExp) => sources.filter((s) => pattern.test(s.code)).map((s) => s.file).sort()

const DOOR = 'gremion-ui/src/lib/server/protocols/protocol-internal-db.ts'
const ROUTES = 'gremion-ui/src/routes/api/protocols/[id]'
const IMPORT = /import\s*\{([^}]*)\}\s*from\s*['"][^'"]*\/protocol-internal-db['"]/

describe('the internal part of the minutes has one door', () => {
  it('reads the sources (a scan of nothing proves nothing)', () => {
    expect(sources.length).toBeGreaterThan(500)
  })

  it('names the table in the one file that stores it and in the export list, nowhere else', () => {
    expect(naming(/protocol_internal/)).toEqual([DOOR, 'packages/tenant-store/src/export/export.ts'])
  })

  it('imports that file in the reading route, the saving route, the preview and publish only', () => {
    expect(naming(/protocol-internal-db['"]/)).toEqual(
      [`${ROUTES}/+server.ts`, `${ROUTES}/internal-part/+server.ts`, `${ROUTES}/public-preview/+server.ts`, `${ROUTES}/publish/+server.ts`].sort(),
    )
  })

  it('gives publish the digest and nothing else, so that no text reaches a document', () => {
    const publish = sources.find((s) => s.file === `${ROUTES}/publish/+server.ts`)!
    expect(publish.code.match(IMPORT)?.[1].trim()).toBe('internalPartDigest')
  })
})
