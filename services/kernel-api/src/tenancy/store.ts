// services/kernel-api/src/tenancy/store.ts — the control registry reader is
// @gremion/service-auth's. The kernel API connects it as its SELECT-only reader
// role (ensureKernelApiReader, C13).
export { controlTenancyStore } from '@gremion/service-auth'
