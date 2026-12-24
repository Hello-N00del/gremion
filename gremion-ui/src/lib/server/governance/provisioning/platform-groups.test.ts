// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import { isPlatformGroupName } from './platform-groups'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..')
const realm = JSON.parse(readFileSync(join(REPO, 'docker', 'keycloak', 'realm-export.base.json'), 'utf8')) as {
  groups: { name: string }[]
}

describe('platform groups', () => {
  it('covers every group of the base realm', () => {
    expect(realm.groups.length).toBeGreaterThan(0)
    expect(realm.groups.map((g) => g.name).filter((n) => !isPlatformGroupName(n))).toEqual([])
  })

  it('covers every group a module manifest declares', () => {
    const declared = MODULE_MANIFESTS.flatMap((m) => [
      ...Object.values(m.groups ?? {}),
      ...(m.realm?.groups ?? []).map((g) => g.name),
      ...Object.values(m.capabilities ?? {}).flat(),
    ])
    expect(declared.length).toBeGreaterThan(0)
    expect(declared.filter((n) => !isPlatformGroupName(n))).toEqual([])
  })

  it('leaves the name of an ordinary unit alone', () => {
    expect(['Vorstand', 'Referat Finanzen', 'Admin Referat'].filter(isPlatformGroupName)).toEqual([])
  })
})
