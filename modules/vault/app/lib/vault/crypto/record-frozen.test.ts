// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { recordFrozen } from './test/support/record-frozen'

// The format freeze must not be bypassable: recording is allowed once, for a file that does not exist yet.
// With the file present, VAULT_RECORD_FROZEN=1 used to overwrite it before the comparison, so the freeze passed for any change.

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vault-frozen-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('recordFrozen', () => {
  it('records a file that does not exist yet when asked to', () => {
    const file = pathToFileURL(join(dir, 'frozen.json'))
    recordFrozen(file, { a: '01' }, '1')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ a: '01' })
  })

  it('never overwrites a recorded file, even when asked to', () => {
    const file = pathToFileURL(join(dir, 'frozen.json'))
    writeFileSync(file, '{"a":"01"}\n')
    expect(() => recordFrozen(file, { a: '02' }, '1')).toThrow(/frozen/)
    expect(readFileSync(file, 'utf8')).toBe('{"a":"01"}\n')
  })

  it('writes nothing unless asked to', () => {
    const file = pathToFileURL(join(dir, 'frozen.json'))
    recordFrozen(file, { a: '01' }, undefined)
    recordFrozen(file, { a: '01' }, '0')
    expect(existsSync(file)).toBe(false)
  })
})
