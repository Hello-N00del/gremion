// modules/handover/test/support/tenants.ts
//
// The handover suites' fixture tenants: fixed canonical UUIDv7 ids (kernel tenant
// ids are v7; the leaf's guard refuses anything else). Their (tenant, handover)
// databases t_<hex32>__handover are the ONLY tenant databases a destructive suite
// may create, migrate or drop (assertScratchTenantDb in pg-test-guard.ts).
import type { TenantRef } from '../../src/store/index.ts'

export const TENANT_A: TenantRef = { id: '01920000-0000-7000-8000-00000000000a', slug: 'tenant-a' }
export const TENANT_B: TenantRef = { id: '01920000-0000-7000-8000-00000000000b', slug: 'tenant-b' }

export const FIXTURE_TENANTS: readonly TenantRef[] = [TENANT_A, TENANT_B]
