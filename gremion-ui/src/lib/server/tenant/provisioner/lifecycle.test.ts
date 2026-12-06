// P2.1c (T17+T21, §8.7) — tenant crypto-shred-on-delete lifecycle unit tests over
// fully-mocked subsystems. No DB, no KC, no network, no filesystem. Exercises the
// crypto-shred-FIRST ordering, the resumable mid-sequence ledger state (re-run
// completes; key-already-shredded is terminal-safe), the §7.8 tombstone (a deleted
// slug is never re-provisionable), every-tenant-equal deletion (TASK-042), and the T21
// leaf-shred step (drop newsletter_<slug> + delete catalog row on the leaf PG).
import { describe, it, expect, vi } from 'vitest'
import { deleteTenant, formatDeleteResiduals, type DeleteDeps, type LeafShredPlan } from './lifecycle'
import type { Tenant } from '$lib/server/tenant/registry'

function tenant(over: Partial<Tenant> = {}): Tenant {
  return {
    id: 'id-t2',
    slug: 't2',
    status: 'active',
    dbConnRef: 'file:/run/secrets/tenants/tenant_t2_db',
    realmName: 'verein',
    issuer: 'https://t2.council.example/auth/realms/verein',
    kcInternal: 'https://keycloak:8443/auth/realms/verein',
    kcClientId: 'gremion-ui',
    kcClientRef: 'file:/run/secrets/tenants/tenant_t2_client_gremion-admin',
    authClientRef: 'file:/run/secrets/tenants/tenant_t2_client_gremion-ui',
    ncTarget: {},
    matrixSpace: { aliasNamespace: 't2-' },
    domainProfile: { subdomain: 't2', residencyZone: 'eu' },
    brandRef: 'config:t2',
    blueprintRef: 'STURA_BLUEPRINT@1',
    connProfile: { perTenantMax: 4, prepare: true },
    backupKeyRef: 'file:/run/secrets/tenants/tenant_t2_backup_key',
    audiences: ['gremion-ui', 'gremion-mobile'],
    ...over,
  } as Tenant
}

/** A stateful harness that records the call ORDER across every subsystem so the
 *  crypto-shred-first sequence can be asserted, and backs the registry/ledger
 *  with mutable state so a mid-sequence failure + re-run can be exercised. */
function harness(opts: { row?: Tenant | null; shredFailsOnce?: boolean; dbDropFailsOnce?: boolean } = {}) {
  const order: string[] = []
  let row: Tenant | null = opts.row === undefined ? tenant() : opts.row
  const shredded = new Set<string>()
  const resources = new Map<string, { status: string }>([
    ['db', { status: 'ok' }],
    ['realm', { status: 'ok' }],
    ['nextcloud', { status: 'pending' }],
    ['matrix', { status: 'pending' }],
  ])
  let shredCalls = 0
  let dropCalls = 0
  const evict = vi.fn(() => order.push('evict'))

  const deps: DeleteDeps = {
    shredSecretFiles: vi.fn(async (paths: readonly string[]) => {
      shredCalls++
      if (opts.shredFailsOnce && shredCalls === 1) throw new Error('boom: shred failed')
      order.push('shred')
      for (const p of paths) shredded.add(p)
    }),
    db: {
      dropKernelDatabase: vi.fn(async () => {
        dropCalls++
        if (opts.dbDropFailsOnce && dropCalls === 1) throw new Error('boom: DB drop failed')
        order.push('db-drop')
      }),
      dropGovernanceDatabase: vi.fn(async () => {}),
    },
    kc: {
      deleteRealm: vi.fn(async () => {
        order.push('realm-delete')
      }),
    },
    registry: {
      getTenantBySlug: async (slug) => (row && row.slug === slug ? ({ ...row } as Tenant) : null),
      updateTenantStatus: vi.fn(async (_id: string, status) => {
        order.push(`status:${status}`)
        if (row) row = { ...row, status } as Tenant
        return row
      }),
      markTenantResourceFailed: vi.fn(async (_id, sub) => {
        order.push(`mark-manual:${sub}`)
        resources.set(sub, { status: 'failed' })
      }),
      evictTenantRuntime: evict,
    },
    tenantSecretsDir: './secrets/tenants',
    governanceSecretsDir: './secrets/governance',
    leaves: [],
  }
  return {
    deps,
    order,
    get row() {
      return row
    },
    shredded,
    resources,
  }
}

describe('deleteTenant — crypto-shred-first ordering', () => {
  it('shreds the backup key FIRST, then drops DB, then deletes realm, then tombstones', async () => {
    const h = harness()
    await deleteTenant('t2', h.deps)
    // the crypto-shred-first ordering, pinned (evict is incidental — assert the
    // four lifecycle steps are in the contracted order with shred strictly first).
    const lifecycle = h.order.filter(
      (s) => s === 'shred' || s === 'db-drop' || s === 'realm-delete' || s === 'status:deleted',
    )
    expect(lifecycle).toEqual(['shred', 'db-drop', 'realm-delete', 'status:deleted'])
  })

  it('shreds the backup key AND every per-tenant client/db secret file', async () => {
    const h = harness()
    await deleteTenant('t2', h.deps)
    const paths = (h.deps.shredSecretFiles as any).mock.calls[0][0] as string[]
    // the crypto-shred target = the backup key (the §7.9 exactly-one location)…
    expect(paths.some((p) => p.endsWith('tenant_t2_backup_key'))).toBe(true)
    // …plus the per-tenant DB + client secrets so no live credential outlives the tenant.
    expect(paths.some((p) => p.endsWith('tenant_t2_db'))).toBe(true)
    expect(paths.some((p) => p.endsWith('tenant_t2_client_gremion-ui'))).toBe(true)
    expect(paths.some((p) => p.endsWith('tenant_t2_client_gremion-admin'))).toBe(true)
    // TASK-043 Q11: the list of generated secrets shrank; a tenant made before the
    // shrink still has the old client files, and they are still shredded.
    expect(paths.some((p) => p.endsWith('tenant_t2_client_synapse'))).toBe(true)
    for (const legacy of ['nextcloud', 'helios', 'helios-voter']) {
      expect(paths.some((p) => p.endsWith(`tenant_t2_client_${legacy}`))).toBe(true)
    }
  })

  it('TASK-043 Q3: drops the kernel database by the tenant ID, never by the slug', async () => {
    const h = harness()
    await deleteTenant('t2', h.deps)
    expect(h.deps.db.dropKernelDatabase).toHaveBeenCalledWith('id-t2')
  })

  // TASK-084-a review: phase A creates a governance database, its three roles and a credential file for
  // every customer, so delete must not report DELETED while they survive.
  it('TASK-084-a: drops the governance database by the tenant ID and shreds its credential file, before the tombstone', async () => {
    const h = harness()
    const drop = vi.fn(async (_id: string) => {
      h.order.push('gov-drop')
    })
    h.deps.db.dropGovernanceDatabase = drop
    h.deps.governanceSecretsDir = '/gov/secrets/'
    await deleteTenant('t2', h.deps)
    expect(drop).toHaveBeenCalledWith('id-t2')
    const paths = (h.deps.shredSecretFiles as any).mock.calls[0][0] as string[]
    expect(paths).toContain('/gov/secrets/idt2')
    const lifecycle = h.order.filter((s) => s === 'shred' || s === 'db-drop' || s === 'gov-drop' || s === 'status:deleted')
    expect(lifecycle).toEqual(['shred', 'db-drop', 'gov-drop', 'status:deleted'])
  })

  it('TASK-084-a: an empty governance secrets directory is refused before anything is changed, never a silent skip of the credential shred', async () => {
    const h = harness()
    h.deps.governanceSecretsDir = ''
    await expect(deleteTenant('t2', h.deps)).rejects.toThrow(/governanceSecretsDir/)
    expect(h.deps.shredSecretFiles).not.toHaveBeenCalled()
    expect(h.deps.db.dropKernelDatabase).not.toHaveBeenCalled()
    expect(h.row?.status).not.toBe('deleting')
  })

  it('TASK-084-a: a failing governance drop aborts the delete before the tombstone and leaves it retryable', async () => {
    const h = harness()
    h.deps.db.dropGovernanceDatabase = vi.fn(async () => {
      throw new Error('boom: governance drop failed')
    })
    await expect(deleteTenant('t2', h.deps)).rejects.toThrow(/governance drop failed/)
    expect(h.row?.status).toBe('deleting')
  })

  it('marks NC + Matrix for manual teardown (silo satellites the script cannot reach)', async () => {
    const h = harness()
    await deleteTenant('t2', h.deps)
    expect(h.deps.registry.markTenantResourceFailed).toHaveBeenCalledWith(
      'id-t2',
      'nextcloud',
      expect.stringMatching(/manual teardown/i),
    )
    expect(h.deps.registry.markTenantResourceFailed).toHaveBeenCalledWith(
      'id-t2',
      'matrix',
      expect.stringMatching(/manual teardown/i),
    )
  })

  it('tombstones the row with status=deleted and evicts the runtime', async () => {
    const h = harness()
    await deleteTenant('t2', h.deps)
    expect(h.row!.status).toBe('deleted')
    expect(h.deps.registry.evictTenantRuntime).toHaveBeenCalledWith('id-t2')
  })
})

// TASK-042 TDD 6 (TRD-042 [D R15-2]): there is no bootstrap tenant, so a
// tenant whose slug happens to be `default` is deleted exactly like any other.
describe('deleteTenant — every tenant is equal (no default-tenant guard)', () => {
  function forSlug(slug: string): Tenant {
    return tenant({
      id: `id-${slug}`,
      slug,
      dbConnRef: `file:/run/secrets/tenants/tenant_${slug}_db`,
      kcClientRef: `file:/run/secrets/tenants/tenant_${slug}_client_gremion-admin`,
      authClientRef: `file:/run/secrets/tenants/tenant_${slug}_client_gremion-ui`,
      backupKeyRef: `file:/run/secrets/tenants/tenant_${slug}_backup_key`,
    })
  }

  async function runDelete(slug: string) {
    const h = harness({ row: forSlug(slug) })
    const result = await deleteTenant(slug, h.deps)
    const paths = ((h.deps.shredSecretFiles as any).mock.calls[0][0] as string[]).map((p) =>
      p.split(slug).join('<slug>'),
    )
    return { result: { ...result, slug: '<slug>', shreddedPaths: result.shreddedPaths.map((p) => p.split(slug).join('<slug>')) }, order: h.order, paths, status: h.row!.status }
  }

  it('deletes a tenant whose slug is `default`: shred, drop, realm delete, tombstone', async () => {
    const d = await runDelete('default')
    expect(d.status).toBe('deleted')
    expect(d.result.shredded).toBe(true)
    expect(d.paths.some((p) => p.endsWith('tenant_<slug>_backup_key'))).toBe(true)
  })

  it('`default` and `alpha` go through byte-equal delete sequences', async () => {
    expect(await runDelete('default')).toEqual(await runDelete('alpha'))
  })
})

describe('deleteTenant — §7.8 tombstone is terminal (slug never reusable)', () => {
  it('a re-run on an already-deleted tenant is a terminal-safe no-op (idempotent), nothing re-shredded', async () => {
    const h = harness({ row: tenant({ status: 'deleted' }) })
    await deleteTenant('t2', h.deps)
    expect(h.deps.shredSecretFiles).not.toHaveBeenCalled()
    expect(h.deps.db.dropKernelDatabase).not.toHaveBeenCalled()
    expect(h.deps.kc.deleteRealm).not.toHaveBeenCalled()
  })

  it('refuses an unknown slug (no tombstone to act on)', async () => {
    const h = harness({ row: null })
    await expect(deleteTenant('t2', h.deps)).rejects.toThrow(/unknown tenant/i)
  })

  it('refuses an invalid slug before any subsystem touch', async () => {
    const h = harness()
    await expect(deleteTenant('Bad Slug!', h.deps)).rejects.toThrow(/invalid slug/i)
    expect(h.deps.shredSecretFiles).not.toHaveBeenCalled()
  })
})

describe('deleteTenant — resumable mid-sequence ledger state', () => {
  it('a shred failure leaves status=deleting (resumable); a re-run completes to deleted', async () => {
    const h = harness({ shredFailsOnce: true })
    await expect(deleteTenant('t2', h.deps)).rejects.toThrow(/shred failed/i)
    // status flipped to 'deleting' BEFORE the shred, so the partial state is visible
    expect(h.row!.status).toBe('deleting')
    expect(h.deps.db.dropKernelDatabase).not.toHaveBeenCalled()
    // re-run from the resumable 'deleting' state completes
    await deleteTenant('t2', h.deps)
    expect(h.row!.status).toBe('deleted')
    expect(h.deps.shredSecretFiles).toHaveBeenCalledTimes(2)
    expect(h.deps.db.dropKernelDatabase).toHaveBeenCalledTimes(1)
  })

  it('a DB-drop failure after the shred is resumable; re-run re-shreds (terminal-safe) and completes', async () => {
    const h = harness({ dbDropFailsOnce: true })
    await expect(deleteTenant('t2', h.deps)).rejects.toThrow(/DB drop failed/i)
    expect(h.row!.status).toBe('deleting')
    // re-run: key-already-shredded is terminal-safe (re-shred is harmless), DB drop now succeeds
    await deleteTenant('t2', h.deps)
    expect(h.row!.status).toBe('deleted')
    expect(h.deps.db.dropKernelDatabase).toHaveBeenCalledTimes(2)
  })
})

describe('deleteTenant — leaf databases (content, publishing, finance)', () => {
  const MODULES = ['content', 'publishing', 'finance'] as const
  const PREFIX: Record<string, string> = { content: 'content_', publishing: 'newsletter_', finance: 'finance_' }

  /** One fake leaf per module; every call lands in the harness's order list. */
  function leafHarness(opts: { dropFailsOnce?: string } = {}) {
    const h = harness()
    const calls: Record<string, { catalog: number; drop: number; close: number }> = {}
    let failed = false
    const plans: LeafShredPlan[] = MODULES.map((module) => {
      calls[module] = { catalog: 0, drop: 0, close: 0 }
      return {
        module,
        state: 'ready' as const,
        open: () => ({
          deleteCatalogRow: async (tenantId: string) => {
            calls[module].catalog++
            h.order.push(`${module}:catalog-delete:${tenantId}`)
          },
          dropDatabase: async (slug: string) => {
            calls[module].drop++
            if (opts.dropFailsOnce === module && !failed) {
              failed = true
              throw new Error(`boom: ${module} drop failed`)
            }
            h.order.push(`${module}:drop:${PREFIX[module]}${slug}`)
            return true
          },
          close: async () => {
            calls[module].close++
          },
        }),
      }
    })
    h.deps.leaves = plans
    return Object.assign(h, { calls, plans })
  }

  it('deletes the catalog row BEFORE dropping the database, for every leaf', async () => {
    const h = leafHarness()
    await deleteTenant('t2', h.deps)
    for (const m of MODULES) {
      const catalog = h.order.indexOf(`${m}:catalog-delete:id-t2`)
      const drop = h.order.indexOf(`${m}:drop:${PREFIX[m]}t2`)
      expect(catalog, `${m} catalog row`).toBeGreaterThanOrEqual(0)
      expect(drop, `${m} database`).toBeGreaterThan(catalog)
    }
  })

  it('runs after the governance drop and before the realm delete', async () => {
    const h = leafHarness()
    await deleteTenant('t2', h.deps)
    const first = h.order.findIndex((s) => s.includes(':catalog-delete:'))
    const last = h.order.map((s) => s.includes(':drop:')).lastIndexOf(true)
    expect(first).toBeGreaterThan(h.order.indexOf('db-drop'))
    expect(last).toBeLessThan(h.order.indexOf('realm-delete'))
  })

  it('closes every leaf connection it opened, a failing one included', async () => {
    const h = leafHarness({ dropFailsOnce: 'publishing' })
    await expect(deleteTenant('t2', h.deps)).rejects.toThrow(/publishing/)
    expect(h.calls.content.close).toBe(1)
    expect(h.calls.publishing.close).toBe(1)
  })

  it('a failing leaf drop stops the delete before the tombstone, names the module, and a re-run completes it', async () => {
    const h = leafHarness({ dropFailsOnce: 'publishing' })
    await expect(deleteTenant('t2', h.deps)).rejects.toThrow(/publishing.*boom: publishing drop failed/s)
    expect(h.row!.status).toBe('deleting')
    expect(h.order).not.toContain('realm-delete')
    expect(h.order).not.toContain('status:deleted')
    expect(h.calls.finance.drop).toBe(0)
    const again = await deleteTenant('t2', h.deps)
    expect(h.row!.status).toBe('deleted')
    expect(again.shredded).toBe(true)
    expect(h.calls.publishing.drop).toBe(2)
    expect(h.calls.finance.drop).toBe(1)
  })

  it('a deployed leaf without a usable credential is refused before anything is changed, naming the module', async () => {
    const h = leafHarness()
    h.deps.leaves = [...h.plans, { module: 'newsletter-x', state: 'no-credential', detail: 'MODULE_PG_ADMIN_X_FILE is not set' }]
    await expect(deleteTenant('t2', h.deps)).rejects.toThrow(/newsletter-x.*MODULE_PG_ADMIN_X_FILE is not set/s)
    expect(h.deps.shredSecretFiles).not.toHaveBeenCalled()
    expect(h.deps.db.dropKernelDatabase).not.toHaveBeenCalled()
    expect(h.row!.status).toBe('active')
    expect(h.order).toEqual([])
  })

  it('a leaf that is not deployed is skipped and named in the result, never silent', async () => {
    const h = harness()
    h.deps.leaves = [{ module: 'finance', state: 'not-deployed', detail: 'not part of this release' }]
    const result = await deleteTenant('t2', h.deps)
    expect(h.row!.status).toBe('deleted')
    expect(result.outcomes).toContainEqual(expect.objectContaining({ module: 'finance', kind: 'not-deployed' }))
  })

  it('the result lists a per-module outcome: dropped leaves, and the manual Nextcloud and Matrix teardown', async () => {
    const h = leafHarness()
    const result = await deleteTenant('t2', h.deps)
    const kinds = Object.fromEntries(result.outcomes.map((o) => [o.module, o.kind]))
    expect(kinds).toEqual({ content: 'dropped', publishing: 'dropped', finance: 'dropped', nextcloud: 'manual', matrix: 'manual' })
  })

  it('the tombstone no-op reports no outcomes', async () => {
    const h = leafHarness()
    await deleteTenant('t2', h.deps)
    const second = await deleteTenant('t2', h.deps)
    expect(second.shredded).toBe(false)
    expect(second.outcomes).toEqual([])
  })

  it('formatDeleteResiduals names everything the delete did not remove, and nothing that it dropped', async () => {
    const h = leafHarness()
    h.deps.leaves = [...h.plans, { module: 'calendarish', state: 'not-deployed', detail: 'not part of this release' }]
    const result = await deleteTenant('t2', h.deps)
    const text = formatDeleteResiduals(result.outcomes).join('\n')
    expect(text).toMatch(/nextcloud/)
    expect(text).toMatch(/matrix/)
    expect(text).toMatch(/calendarish/)
    expect(text).not.toMatch(/content|publishing|finance/)
  })

  it('an install with no leaf plans at all still deletes (the list is the install, not a requirement)', async () => {
    const h = harness()
    await expect(deleteTenant('t2', h.deps)).resolves.toMatchObject({ slug: 't2', shredded: true })
    expect(h.row!.status).toBe('deleted')
  })
})

