// A row the system writes names no author: every idt table has a CHECK that pairs `updated_by_kind = 'system'` with
// `updated_by IS NULL`. A statement that sets the kind alone is refused as soon as a signed-in person wrote the row
// last, so the sources are read here: wherever the kind is set to system, the author is cleared next to it.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..')
const AREAS = ['roster', 'erasure', 'seed', 'governance']

const SETS_SYSTEM = /\bupdated_by_kind\s*=\s*'system'/g
const PAIRED = /^\s*,\s*updated_by\s*=\s*NULL\b/i

const sources = AREAS.flatMap((area) =>
  (readdirSync(join(SERVER, area), { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => join(SERVER, area, f)),
)

/** The source without its comment lines, line numbers kept: a comment may quote the statement. */
const code = (file: string) =>
  readFileSync(file, 'utf-8')
    .split('\n')
    .map((line) => (/^\s*(\/\/|\*|\/\*)/.test(line) ? '' : line))
    .join('\n')

/** Every place a statement sets the kind to system, with whether the author is cleared right behind it. */
const writes = sources.flatMap((file) => {
  const text = code(file)
  return [...text.matchAll(SETS_SYSTEM)].map((m) => ({
    at: `${relative(SERVER, file).replaceAll('\\', '/')}:${text.slice(0, m.index).split('\n').length}`,
    paired: PAIRED.test(text.slice(m.index + m[0].length)),
  }))
})

describe('system writes of the kernel model', () => {
  it('the scan reads the writer (it cannot pass on an empty list)', () => {
    expect(writes.filter((w) => w.at.startsWith('roster/system-writer.ts')).length).toBeGreaterThan(20)
  })

  it("every statement that sets updated_by_kind = 'system' sets updated_by = NULL right behind it", () => {
    expect(writes.filter((w) => !w.paired).map((w) => w.at)).toEqual([])
  })
})
