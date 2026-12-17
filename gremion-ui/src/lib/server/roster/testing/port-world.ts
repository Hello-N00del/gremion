// The world of the roster WRITE port's integration tests (user management, U10a): a clean kernel model with `roster.source = 'kernel'`, a stand-in kernel API
// on a real socket, a Keycloak directory and a realm, and a signed-in person to act as. Test code only.
import { randomUUID } from 'node:crypto'
import { runWithRequestStore } from '$lib/rights/request-store'
import { setRollout, resetRolloutCacheForTest } from '../../rollout'
import { requireTenant, runWithTenant } from '../../tenant/context'
import { resetPortDepsForTest, portDeps, type KcAccount } from '../kernel-port'
import { kernelWrite, systemWriter } from '../system-writer'
import { realmKc, resetRosterWorld } from './backfill-world'
import { startFakeKernel, type FakeKernel } from './fake-kernel-api'

export const TRUST = 'integration-proxy-trust'
/** The public host the fixture tenant answers under in these tests (its context carries none): sent as Host and x-forwarded-host. */
export const TENANT_HOST = 'tenant.example.org'

/** A bearer token whose payload names the signed-in subject (the port reads `sub` for the audit; the fake kernel does not verify). */
export const tokenFor = (sub: string): string => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`

export interface PortWorld {
  kernel: FakeKernel
  directory: Map<string, KcAccount>
  realm: ReturnType<typeof realmKc>
  /** runs `fn` as the signed-in person `sub` (a request store with their token) */
  as<T>(sub: string, fn: () => Promise<T>): Promise<T>
  /** a Keycloak account that exists in the directory */
  account(sub?: string, o?: Partial<KcAccount>): string
  /** an idt person with a subject (as the kernel's ensurePerson makes one) */
  person(sub?: string): Promise<{ sub: string; personId: string }>
  /** a unit with its body, as the kernel model holds them; `appUnitId` is its legacy id */
  unit(): Promise<{ bodyId: string; unitId: string; appUnitId: string }>
  close(): Promise<void>
}

const SAVED = { url: process.env.KERNEL_API_URL, trust: process.env.TENANT_PROXY_SHARED_SECRET }

export async function startPortWorld(o: { flag?: 'kernel' | 'app' } = {}): Promise<PortWorld> {
  await resetRosterWorld()
  const kernel = await startFakeKernel()
  process.env.KERNEL_API_URL = kernel.url
  process.env.TENANT_PROXY_SHARED_SECRET = TRUST
  const directory = new Map<string, KcAccount>()
  const realm = realmKc()
  resetPortDepsForTest()
  portDeps.kcAccount = async (s) => directory.get(s) ?? null
  portDeps.projection = { kc: realm.kc, mode: 'shadow', retryDelayMs: 0 }
  if ((o.flag ?? 'kernel') === 'kernel') await setRollout('roster.source', 'kernel', 'test')
  resetRolloutCacheForTest()
  return {
    kernel,
    directory,
    realm,
    as: (sub, fn) => runWithTenant({ ...requireTenant(), primaryHost: TENANT_HOST }, () => runWithRequestStore({ accessToken: tokenFor(sub) }, fn)),
    account(sub = randomUUID(), over = {}) {
      directory.set(sub, { firstName: 'Test', lastName: 'Person', username: `u${sub.slice(0, 6)}`, email: `${sub.slice(0, 8)}@example.org`, enabled: true, ...over })
      return sub
    },
    async person(sub = randomUUID()) {
      const personId = await kernelWrite((tx) => systemWriter(tx).ensurePerson(sub, { name: 'P', email: `${sub.slice(0, 8)}@example.org` }))
      return { sub, personId }
    },
    async unit() {
      const appUnitId = randomUUID()
      return kernelWrite(async (tx) => {
        const w = systemWriter(tx)
        const bodyId = await w.ensureBody({ appRootId: randomUUID(), kindKey: 'referat', name: `B ${randomUUID().slice(0, 8)}` })
        const unitId = await w.ensureOrgUnit({ appUnitId, bodyId, parentOrgUnitId: null, kindKey: 'committee', name: 'U' })
        return { bodyId, unitId, appUnitId }
      })
    },
    async close() {
      await kernel.close()
      resetPortDepsForTest()
      if (SAVED.url === undefined) delete process.env.KERNEL_API_URL
      else process.env.KERNEL_API_URL = SAVED.url
      if (SAVED.trust === undefined) delete process.env.TENANT_PROXY_SHARED_SECRET
      else process.env.TENANT_PROXY_SHARED_SECRET = SAVED.trust
    },
  }
}
