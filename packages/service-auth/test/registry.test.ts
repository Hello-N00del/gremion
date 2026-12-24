// @gremion/service-auth: the customer registry reader, over a recording SQL
// tag: what a row maps to and how often a host is looked up.
import { describe, expect, it } from 'vitest'
import { controlTenancyStore, type TenancyStore, type TenantRow } from '../src/index.ts'

const ID = '0192f0c1-2b3c-7d4e-8f00-000000000001'
const HOST = 'a.example.org'

function recordingControl(rows: Record<string, string>[]) {
  const queries: unknown[][] = []
  const tag = (_strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push(values)
    return Promise.resolve(rows)
  }
  const store: TenancyStore = controlTenancyStore(tag as unknown as Parameters<typeof controlTenancyStore>[0])
  return { store, queries }
}

describe('controlTenancyStore', () => {
  it('maps a registry row and looks the host up exactly once', async () => {
    const { store, queries } = recordingControl([
      {
        id: ID,
        slug: 'a',
        status: 'suspended',
        realm_name: 'realm-a',
        issuer: 'https://a.example.org/realms/realm-a',
        kc_internal: 'http://keycloak.example.org/realms/realm-a',
        db_conn_ref: 'file:/run/secrets/kernel_db_a',
      },
    ])
    const expected: TenantRow = {
      customerId: ID,
      slug: 'a',
      status: 'suspended',
      realm: 'realm-a',
      issuer: 'https://a.example.org/realms/realm-a',
      kcInternal: 'http://keycloak.example.org/realms/realm-a',
      dbConnRef: 'file:/run/secrets/kernel_db_a',
    }
    expect(await store.lookupHost(HOST)).toEqual(expected)
    expect(queries).toEqual([[HOST]])
  })

  it('answers null for a host with no row, after one lookup', async () => {
    const { store, queries } = recordingControl([])
    expect(await store.lookupHost(HOST)).toBeNull()
    expect(queries).toEqual([[HOST]])
  })
})
