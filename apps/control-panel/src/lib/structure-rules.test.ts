// The panel image has no dependency on @gremion/provisioning, so it carries the rules of a customer's structure as an
// identical copy. The rules themselves are tested there (test/structure-rules.test.ts).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const text = (path: string): string => readFileSync(join(HERE, path), 'utf8').replace(/\r\n/g, '\n')

describe('the structure rules of the panel', () => {
  it('are those of @gremion/provisioning, character for character', () => {
    expect(text('structure-rules.ts')).toBe(text('../../../../packages/provisioning/src/structure-rules.ts'))
  })
})
