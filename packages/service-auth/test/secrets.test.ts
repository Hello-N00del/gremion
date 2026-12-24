// @gremion/service-auth: the secret-ref resolver every service shares. The
// opt-in for env: refs is an option of the resolver; which environment variable
// switches it on stays with each service.
import { describe, expect, it } from 'vitest'
import { createSecretResolver, SECRET_PREFIX, SecretRefError } from '../src/index.ts'

function recordingReader(content: string) {
  const reads: string[] = []
  const readFile = (path: string) => {
    reads.push(path)
    return content
  }
  return { reads, readFile }
}

const thrownBy = (fn: () => unknown): unknown => {
  try {
    fn()
  } catch (err) {
    return err
  }
  return undefined
}

describe('file: refs', () => {
  it('reads a ref under /run/secrets, trimmed', () => {
    const { reads, readFile } = recordingReader('  fixture-value\n')
    const resolve = createSecretResolver({ env: {}, readFile })
    expect(SECRET_PREFIX).toBe('/run/secrets/')
    expect(resolve('file:/run/secrets/kernel_db')).toBe('fixture-value')
    expect(reads).toEqual(['/run/secrets/kernel_db'])
  })

  it.each([
    ['a path elsewhere', 'file:/etc/hostname'],
    ['a traversal out of the mount', 'file:/run/secrets/../other'],
    ['a sibling of the mount', 'file:/run/secrets-other/x'],
    ['a relative path', 'file:run/secrets/x'],
  ])('refuses %s outside /run/secrets, reading nothing', (_name, ref) => {
    const { reads, readFile } = recordingReader('fixture-value')
    const err = thrownBy(() => createSecretResolver({ env: {}, readFile })(ref))
    expect(err).toBeInstanceOf(SecretRefError)
    expect(String(err)).toMatch(/outside \/run\/secrets\//)
    expect(reads).toEqual([])
  })
})

describe('env: refs', () => {
  it('are refused without the opt-in, although the variable is set', () => {
    const env = { FIXTURE_DB: 'fixture-value', KERNEL_API_ALLOW_ENV_SECRET_REFS: '1' }
    const err = thrownBy(() => createSecretResolver({ env })('env:FIXTURE_DB'))
    expect(err).toBeInstanceOf(SecretRefError)
    expect(String(err)).toMatch(/not enabled/)
    expect(String(err)).not.toContain('fixture-value')
  })

  it('are read from the handed-in env with the opt-in', () => {
    const resolve = createSecretResolver({ env: { FIXTURE_DB: 'fixture-value' }, allowEnvRefs: true })
    expect(resolve('env:FIXTURE_DB')).toBe('fixture-value')
  })
})
