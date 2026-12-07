// modules/handover/test/deploy-drift.test.ts
//
// Two drifts that would only show at deploy time, caught at commit time:
//   1. migrations/manifest.json against the *.sql files on disk: every file has an entry,
//      every entry a file, every sha256(hex) matches. The schema gate refuses a database
//      whose ledger disagrees with the manifest (fail-closed), so a stale manifest is a
//      503 for every tenant.
//   2. the Dockerfile's COPY lines: the image build context is the repo root, and the
//      leaf copies ONLY its own package.json, migrations, src and scripts (plus the
//      tenant store's workspace tree). Anything else under modules/handover (the
//      kernel-side app/ half, tests, READMEs) in the image is a layer that busts the
//      cache on every unrelated edit and ships code the leaf never runs.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const MIGRATIONS_DIR = path.join(ROOT, 'migrations')
const MANIFEST_PATH = path.join(MIGRATIONS_DIR, 'manifest.json')

function sha256hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

/** The build-context sources of every COPY line of a Dockerfile that name a modules/ path. */
export function moduleCopySources(dockerfileText: string): string[] {
  const out: string[] = []
  for (const raw of dockerfileText.split(/\r?\n/)) {
    const line = raw.trim()
    // a COPY --from=<stage> reads another stage, not the build context
    if (!/^COPY\s/.test(line) || /^COPY\s+--from=/.test(line)) continue
    const args = line.slice(4).trim().split(/\s+/).filter((a) => !a.startsWith('--'))
    for (const src of args.slice(0, -1)) if (src.includes('modules/')) out.push(src.replace(/\/+$/, ''))
  }
  return out
}

export const ALLOWED_COPY = [
  'modules/handover/package.json',
  'modules/handover/migrations',
  'modules/handover/src',
  'modules/handover/scripts',
]

describe('moduleCopySources (self-test)', () => {
  it('reads the sources of COPY lines, with flags and trailing slashes', () => {
    expect(moduleCopySources('COPY modules/handover/src ./modules/handover/src/\nCOPY --from=builder /repo/x ./y\nRUN echo modules/')).toEqual(['modules/handover/src'])
    expect(moduleCopySources('COPY modules/handover ./modules/handover/')).toEqual(['modules/handover'])
    expect(moduleCopySources('COPY modules/handover/app ./a/ \nCOPY modules/board/src ./b/')).toEqual(['modules/handover/app', 'modules/board/src'])
  })
})

describe('handover leaf migrations: manifest drift', () => {
  it('manifest.json exists and is valid JSON', () => {
    expect(fs.existsSync(MANIFEST_PATH), `${MANIFEST_PATH} does not exist`).toBe(true)
    expect(() => JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'))).not.toThrow()
  })

  it('001_init.sql and 002_snapshot_immutability.sql exist on disk, and there is no other file', () => {
    const sqlFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    expect(sqlFiles).toEqual(['001_init.sql', '002_snapshot_immutability.sql'])
  })

  it('no migration name matches the shapes scripts/check-unshipped-migrations.mjs refuses', () => {
    for (const f of fs.readdirSync(MIGRATIONS_DIR)) expect(f).not.toMatch(/\d{3,4}_handover_(schema|event|module_binding)\.sql/)
  })

  it('every *.sql file declares its phase on the first line', () => {
    for (const f of fs.readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql'))) {
      const first = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf-8').split('\n')[0]
      expect(first, f).toMatch(/^-- gremion:phase (expand|migrate|contract)$/)
    }
  })

  it('every *.sql file has a manifest entry and every entry a file', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8')) as Record<string, string>
    const sqlFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    expect(Object.keys(manifest).sort()).toEqual(sqlFiles)
  })

  it('every migration file sha256 matches its recorded manifest hash', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8')) as Record<string, string>
    for (const [file, expected] of Object.entries(manifest)) {
      const actual = sha256hex(fs.readFileSync(path.join(MIGRATIONS_DIR, file)))
      expect(actual, `hash drift for ${file}: run scripts/build-migration-manifest.mjs`).toBe(expected)
    }
  })

  it('001_init.sql declares no cross-database foreign key (kernel ids are plain uuid or text)', () => {
    const ddl = fs
      .readFileSync(path.join(MIGRATIONS_DIR, '001_init.sql'), 'utf-8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
    for (const kernel of ['org_units', 'role_assignments', 'roles', 'users', 'audit_log']) {
      expect(ddl, kernel).not.toMatch(new RegExp(`REFERENCES\\s+${kernel}\\b`, 'i'))
    }
    // the leaf's own foreign keys stay
    expect(ddl).toMatch(/REFERENCES\s+handover_track\(id\)/i)
    expect(ddl).toMatch(/REFERENCES\s+handover_event\(id\)/i)
  })
})

describe('handover leaf image: Dockerfile COPY lines', () => {
  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf-8')
  const sources = moduleCopySources(dockerfile)

  it('copies exactly package.json, migrations, src and scripts of modules/handover', () => {
    expect([...sources].sort()).toEqual([...ALLOWED_COPY].sort())
  })

  it('has no COPY of the whole module directory, its app/ half or its tests', () => {
    for (const s of sources) expect(ALLOWED_COPY, s).toContain(s)
  })

  it('copies migrations into the runtime stage next to the bundle (MIGRATIONS_DIR is one level above dist)', () => {
    expect(dockerfile).toMatch(/COPY --from=builder \/repo\/modules\/handover\/migrations \.\/migrations/)
    expect(dockerfile).toMatch(/COPY --from=builder \/repo\/modules\/handover\/dist \.\/dist/)
  })

  it('runs as the non-root node user and probes /healthz', () => {
    expect(dockerfile).toMatch(/^USER node$/m)
    expect(dockerfile).toMatch(/\/healthz/)
  })
})
