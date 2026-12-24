// @vitest-environment node
// The storage limit of one customer. ONE Nextcloud serves every customer of an install, so the answers it gives
// here always hold a second customer's folders and accounts too: they must never be counted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  folders: [] as Array<{ id: number; mountPoint: string; groups: string[]; size?: number }>,
  usage: new Map<string, number | null>(),
  units: [] as Array<{ id: string; name: string; wants_nextcloud_folder: boolean }>,
  ledger: new Map<string, string>(),
  /** customer id -> the ids of its realm's accounts */
  accounts: new Map<string, string[]>(),
  listGroupFolders: vi.fn(),
  userUsage: vi.fn(),
  listUsers: vi.fn(),
}))

vi.mock('$lib/server/files/nextcloud-client', () => ({
  createNextcloudClient: () => ({ listGroupFolders: h.listGroupFolders, userUsage: h.userUsage }),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: async () => h.units, getOrgUnit: async () => null }))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({
  getResource: async (unitId: string) => (h.ledger.has(unitId) ? { external_id: h.ledger.get(unitId) } : null),
}))
vi.mock('$lib/server/keycloak-admin', async () => {
  const { getTenant } = await import('$lib/server/tenant/context')
  return { getKeycloakAdminClientForCurrentTenant: () => ({ listUsers: (opts: unknown) => h.listUsers(getTenant().id, opts) }) }
})

import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'
import { tenantKey, unitMountPoint } from './namespace'
import { __resetStorageLimitCache, assertRoomFor, incomingBytes, STORAGE_LIMIT_BYTES, storageOverview } from './storage-limit'

const A = 'tenant-a'
const B = 'tenant-b'
const GIB = 1024 ** 3
const MIB = 1024 ** 2
const inA = <T>(fn: () => Promise<T>): Promise<T> => runWithTenant({ id: A } as TenantContext, fn)
const inB = <T>(fn: () => Promise<T>): Promise<T> => runWithTenant({ id: B } as TenantContext, fn)
const mount = (customer: string, unitId: string) => unitMountPoint(tenantKey(customer), 'Vorstand', unitId)
const folder = (id: number, mountPoint: string, size?: number) => ({ id, mountPoint, groups: [], ...(size === undefined ? {} : { size }) })
const used = async () => (await inA(storageOverview)).usedBytes
const room = (bytes: number, reserve = false) => inA(() => assertRoomFor(bytes, { reserve }))

/** Customer A holds `bytes` in one group folder and nothing else. */
function aHolds(bytes: number): void {
  h.folders = [folder(1, mount(A, 'u1'), bytes)]
}

let logged: string[]

beforeEach(() => {
  __resetStorageLimitCache()
  h.folders = []
  h.usage = new Map()
  h.units = []
  h.ledger = new Map()
  h.accounts = new Map([[A, []], [B, []]])
  h.listGroupFolders.mockReset().mockImplementation(async () => h.folders)
  h.userUsage.mockReset().mockImplementation(async () => h.usage)
  h.listUsers.mockReset().mockImplementation(async (customer: string, opts: { first: number; max: number }) =>
    (h.accounts.get(customer) ?? []).slice(opts.first, opts.first + opts.max).map((id) => ({ id })))
  logged = []
  const keep = (...args: unknown[]) => void logged.push(JSON.stringify(args))
  vi.spyOn(console, 'error').mockImplementation(keep)
  vi.spyOn(console, 'warn').mockImplementation(keep)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('what is counted', () => {
  it("is the customer's own group folders and own accounts, never a second customer's", async () => {
    h.folders = [folder(1, mount(A, 'u1'), 10), folder(2, mount(B, 'u2'), 1000), folder(3, 'Vorstand', 7000)]
    h.accounts = new Map([[A, ['a1', 'a2']], [B, ['b1']]])
    h.usage = new Map([['a1', 1], ['a2', 2], ['b1', 4000], ['admin', 8000]])
    expect(await inA(storageOverview)).toEqual({ usedBytes: 13, limitBytes: STORAGE_LIMIT_BYTES, personalFoldersMissing: false, groupFoldersMissing: false })
    expect(await inB(storageOverview)).toEqual({ usedBytes: 5000, limitBytes: STORAGE_LIMIT_BYTES, personalFoldersMissing: false, groupFoldersMissing: false })
  })

  it('includes a folder of a unit without the folder flag and a keyed folder no ledger row names, each once', async () => {
    h.units = [
      { id: 'u1', name: 'Vorstand', wants_nextcloud_folder: false },
      { id: 'u3', name: 'Vorstand', wants_nextcloud_folder: true },
    ]
    // u1: a folder from before the namespace (plain mount point), found by the ledger only
    h.ledger = new Map([['u1', '1:ou-u1'], ['u3', '3:ou-u3']])
    h.folders = [folder(1, 'Vorstand', 1), folder(2, mount(A, 'gone'), 20), folder(3, mount(A, 'u3'), 300)]
    expect(await used()).toBe(321)
  })

  it('counts a folder that is not scanned yet as 0, marks the figure and logs how many there are', async () => {
    h.folders = [folder(1, mount(A, 'u1'), -1), folder(2, mount(A, 'u2'), 7), folder(3, mount(B, 'u3'), -1)]
    expect(await inA(storageOverview)).toMatchObject({ usedBytes: 7, groupFoldersMissing: true })
    await expect(room(1)).resolves.toBeTypeOf('function')
    expect(logged.join()).toContain('[files:storage]')
    expect(logged.join()).toContain('"folders":2,"withoutFigure":1')
    expect(logged.join()).not.toContain('Vorstand')
  })

  it('takes the mark away once every folder has a figure', async () => {
    aHolds(-1)
    expect(await inA(storageOverview)).toMatchObject({ groupFoldersMissing: true })
    aHolds(3)
    vi.advanceTimersByTime(5 * 60_000)
    expect(await inA(storageOverview)).toMatchObject({ usedBytes: 3, groupFoldersMissing: false })
  })

  it('sums more than one page of realm accounts', async () => {
    const ids = Array.from({ length: 1002 }, (_, i) => `a${i}`)
    h.accounts.set(A, ids)
    h.usage = new Map(ids.map((id) => [id, 1]))
    expect(await used()).toBe(1002)
    expect(h.listUsers.mock.calls.map((c) => c[1])).toEqual([{ first: 0, max: 500 }, { first: 500, max: 500 }, { first: 1000, max: 500 }])
  })

  it('says that personal folders are missing when an account reports no figure', async () => {
    h.accounts.set(A, ['a1', 'a2'])
    h.usage = new Map([['a1', 5], ['a2', null]])
    expect(await inA(storageOverview)).toMatchObject({ usedBytes: 5, personalFoldersMissing: true })
  })

  it('logs how many accounts have no personal folder, as a number without ids', async () => {
    h.accounts.set(A, ['person-one', 'person-two'])
    expect(await inA(storageOverview)).toMatchObject({ usedBytes: 0, personalFoldersMissing: false })
    expect(logged.join()).toContain('"withoutNextcloudAccount":2')
    expect(logged.join()).not.toContain('person-')
  })
})

describe('the limit', () => {
  it('is 200 GB', () => {
    expect(STORAGE_LIMIT_BYTES).toBe(200 * GIB)
  })

  it('allows an upload that fills it exactly and refuses one byte more with 507', async () => {
    aHolds(STORAGE_LIMIT_BYTES - 100)
    await expect(room(100)).resolves.toBeTypeOf('function')
    await expect(room(101)).rejects.toMatchObject({ status: 507 })
  })

  it('counts a request without a usable Content-Length as the largest upload, 100 MiB', () => {
    const request = (headers: Record<string, string>) => new Request('http://localhost/', { method: 'PUT', body: 'x', headers })
    expect(incomingBytes(request({ 'Content-Length': '1234' }))).toBe(1234)
    expect(incomingBytes(request({}))).toBe(100 * MIB)
    expect(incomingBytes(request({ 'Content-Length': '-1' }))).toBe(100 * MIB)
  })

  it('counts a request without a body as 0 bytes, whatever length it declares', () => {
    const request = new Request('http://localhost/', { method: 'PUT', headers: { 'Content-Length': '1234' } })
    expect(incomingBytes(request)).toBe(0)
  })

  it('adds what it let through to the figure it keeps, without measuring again', async () => {
    aHolds(STORAGE_LIMIT_BYTES - 100)
    await room(60, true)
    await room(40, true)
    await room(1, false).catch(() => undefined)
    expect(h.listGroupFolders.mock.calls.length).toBeLessThanOrEqual(2)
    expect(await used()).toBe(STORAGE_LIMIT_BYTES)
  })

  it('does not add what it was only asked about', async () => {
    aHolds(5)
    await room(60, false)
    expect(await used()).toBe(5)
  })

  it('keeps counting a write that still runs when it measures again', async () => {
    aHolds(STORAGE_LIMIT_BYTES - 100)
    await room(100, true)
    vi.advanceTimersByTime(31_000)
    await expect(room(1)).rejects.toMatchObject({ status: 507 })
    vi.advanceTimersByTime(6 * 60_000)
    expect(await used()).toBe(STORAGE_LIMIT_BYTES)
  })

  it('drops a finished write with a measurement that begins after it ended, not with one already under way', async () => {
    aHolds(10)
    const settle = await room(5, true)
    let answer: (folders: typeof h.folders) => void = () => undefined
    h.listGroupFolders.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    vi.advanceTimersByTime(5 * 60_000)
    const during = used()
    await vi.advanceTimersByTimeAsync(0)
    settle(true)
    answer(h.folders)
    expect(await during).toBe(15)
    aHolds(15)
    vi.advanceTimersByTime(5 * 60_000)
    expect(await used()).toBe(15)
  })

  it('keeps a finished write to a personal folder counted until the personal figure of a later measurement is there', async () => {
    h.accounts.set(A, ['a1'])
    h.usage = new Map([['a1', 90 * GIB]])
    const settle = await room(100 * GIB, true)
    settle(true)
    h.usage = new Map([['a1', 190 * GIB]])
    let answer: (usage: typeof h.usage) => void = () => undefined
    h.userUsage.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    vi.advanceTimersByTime(31_000)
    const answers: unknown[] = []
    const ask = () => room(100 * GIB, true).then(() => 200, (e: { status: number }) => e.status).then((status) => answers.push(status))
    const first = ask()
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.userUsage).toHaveBeenCalledTimes(2)
    // the group folders have answered, the accounts have not
    const second = ask()
    await vi.advanceTimersByTimeAsync(1000)
    expect(answers).not.toContain(200)
    answer(h.usage)
    await Promise.all([first, second])
    expect(answers).toEqual([507, 507])
    expect(await used()).toBe(190 * GIB)
  })

  it('lets an upload that seems not to fit wait for the end of a measurement under way', async () => {
    aHolds(150 * GIB)
    const settle = await room(40 * GIB, true)
    settle(true)
    aHolds(190 * GIB)
    let answer: (usage: typeof h.usage) => void = () => undefined
    h.userUsage.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    vi.advanceTimersByTime(5 * 60_000)
    const overview = used()
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.userUsage).toHaveBeenCalledTimes(2)
    // the group folders have answered with the finished write in them, the accounts have not answered
    const upload = room(5 * GIB).then(() => 200, (e: { status: number }) => e.status)
    await vi.advanceTimersByTimeAsync(1000)
    answer(h.usage)
    expect(await upload).toBe(200)
    expect(await overview).toBe(190 * GIB)
  })

  it('gives the bytes of a failed write back at once', async () => {
    aHolds(STORAGE_LIMIT_BYTES - 100)
    const settle = await room(100, true)
    settle(false)
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 100)
    await expect(room(100)).resolves.toBeTypeOf('function')
  })

  it('ends a reservation once: a second call changes nothing', async () => {
    aHolds(10)
    const failed = await room(5, true)
    failed(false)
    failed(false)
    expect(await used()).toBe(10)
    const stored = await room(5, true)
    stored(true)
    stored(true)
    expect(await used()).toBe(15)
  })

  it('measures again before it refuses, so freed space is seen', async () => {
    aHolds(STORAGE_LIMIT_BYTES)
    await expect(room(1)).rejects.toMatchObject({ status: 507 })
    aHolds(0)
    vi.advanceTimersByTime(31_000)
    await expect(room(1)).resolves.toBeTypeOf('function')
  })

  it('does not measure again for every refused upload', async () => {
    aHolds(STORAGE_LIMIT_BYTES)
    await expect(room(1)).rejects.toMatchObject({ status: 507 })
    const calls = h.userUsage.mock.calls.length
    for (let i = 0; i < 3; i++) await expect(room(1)).rejects.toMatchObject({ status: 507 })
    expect(h.userUsage.mock.calls.length).toBe(calls)
  })

  it('measures again after five minutes, and the new figure replaces what was added', async () => {
    aHolds(10)
    const settle = await room(5, true)
    settle(true)
    aHolds(12)
    vi.advanceTimersByTime(5 * 60_000 - 1)
    expect(await used()).toBe(15)
    expect(h.userUsage).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(await used()).toBe(12)
    expect(h.userUsage).toHaveBeenCalledTimes(2)
  })
})

describe('when measuring fails', () => {
  it('keeps a finished write counted when the group folders could not be measured after it', async () => {
    aHolds(STORAGE_LIMIT_BYTES - 100)
    const settle = await room(100, true)
    settle(true)
    h.listGroupFolders.mockRejectedValueOnce(new Error('down'))
    vi.advanceTimersByTime(31_000)
    await expect(room(1)).rejects.toMatchObject({ status: 507 })
  })

  it('refuses with 503 while there was never a figure, and measures again on the next request', async () => {
    h.listGroupFolders.mockRejectedValueOnce(new Error('down'))
    await expect(room(1)).rejects.toMatchObject({ status: 503 })
    await expect(room(1)).resolves.toBeTypeOf('function')
  })

  it('logs why the group folders could not be measured: that is what an operator has to mend', async () => {
    h.listGroupFolders.mockRejectedValue(new Error('Nextcloud group folders: OCS status 997'))
    await expect(room(1)).rejects.toMatchObject({ status: 503 })
    expect(logged.join()).toContain('OCS status 997')
  })

  it('uses the last figure when there is one', async () => {
    aHolds(STORAGE_LIMIT_BYTES - 10)
    await room(1)
    h.listGroupFolders.mockRejectedValue(new Error('down'))
    vi.advanceTimersByTime(6 * 60_000)
    await expect(room(10)).resolves.toBeTypeOf('function')
    await expect(room(11)).rejects.toMatchObject({ status: 507 })
  })

  it('treats a folder of its own without a size as a failure, a folder of another customer not', async () => {
    h.folders = [folder(1, mount(A, 'u1'))]
    await expect(room(1)).rejects.toMatchObject({ status: 503 })
    __resetStorageLimitCache()
    h.folders = [folder(1, mount(A, 'u1'), 3), folder(2, mount(B, 'u2'))]
    await expect(room(1)).resolves.toBeTypeOf('function')
  })

  it('does not stop uploads when only the personal folders cannot be measured', async () => {
    aHolds(STORAGE_LIMIT_BYTES - 10)
    h.accounts.set(A, ['person-one'])
    h.userUsage.mockRejectedValue(Object.assign(new Error('answer names person-one'), { status: 500 }))
    await expect(room(10)).resolves.toBeTypeOf('function')
    await expect(room(11)).rejects.toMatchObject({ status: 507 })
    expect(await inA(storageOverview)).toEqual({ usedBytes: STORAGE_LIMIT_BYTES - 10, limitBytes: STORAGE_LIMIT_BYTES, personalFoldersMissing: true, groupFoldersMissing: false })
    expect(logged.join()).toContain('"status":500')
    expect(logged.join()).not.toContain('person-one')
  })

  it('keeps the last personal figure when a later listing of the accounts fails', async () => {
    h.accounts.set(A, ['a1'])
    h.usage = new Map([['a1', 9]])
    expect(await used()).toBe(9)
    h.listUsers.mockRejectedValue(new Error('down'))
    vi.advanceTimersByTime(6 * 60_000)
    expect(await inA(storageOverview)).toMatchObject({ usedBytes: 9, personalFoldersMissing: true })
  })

  it('answers no figure instead of failing when there is none', async () => {
    h.listGroupFolders.mockRejectedValue(new Error('down'))
    expect(await inA(storageOverview)).toMatchObject({ usedBytes: null })
  })
})

describe('a measurement that hangs', () => {
  const hang = () => new Promise<never>(() => undefined)

  it('is started once, however many wait for it, and the account figures are given up after 10 s', async () => {
    aHolds(5)
    let signal: AbortSignal | undefined
    h.userUsage.mockImplementation((opts: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      signal = opts.signal
      opts.signal.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    const first = room(1)
    const second = room(1)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(Promise.all([first, second])).resolves.toBeDefined()
    expect(signal?.aborted).toBe(true)
    expect(h.userUsage).toHaveBeenCalledTimes(1)
  })

  it('refuses with 503 after 15 s when the folders never answer, and does not start a second one', async () => {
    h.listGroupFolders.mockImplementation(hang)
    for (let request = 0; request < 2; request++) {
      const answered = room(1).then(() => 200, (e: { status: number }) => e.status)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await answered).toBe(503)
    }
    expect(h.listGroupFolders).toHaveBeenCalledTimes(1)
  })
})
