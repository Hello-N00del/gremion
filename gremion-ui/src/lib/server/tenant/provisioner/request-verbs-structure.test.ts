// What `request-verify` prints for a create that carries a structure: the kinds of the starting point it names are read
// from the image's verticals, as apply-structure reads them. The database is faked; a break-glass row needs no signed
// evidence. The host program says that it can apply a structure (customer-ops.sh tc).
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const held = vi.hoisted(() => ({ row: undefined as Record<string, unknown> | undefined }))

vi.mock('postgres', () => ({
  default: () => {
    const sql = async () => (held.row ? [held.row] : [])
    sql.end = async () => {}
    return sql
  },
}))
vi.mock('@gremion/tenant-store/lifecycle', async (orig) => ({ ...(await orig<typeof import('@gremion/tenant-store/lifecycle')>()), lookupModuleVersion: async () => ({ moduleVersionId: 'v1' }) }))

import { requestVerb, type RequestVerbContext } from '../../../../../scripts/tenant-provision-requests'
import type { KcTransport } from './kc-admin-api'

const PERSON = '5b8e0a52-2f9f-4b46-9e3a-0b5c7f1a2d33'
const REQUEST_ID = '11111111-1111-4111-8111-111111111111'

const kc: KcTransport = async (_m, path) => (path.endsWith('/composite') ? [{ name: 'operator' }] : { enabled: true })

const ctx: RequestVerbContext = {
  args: [REQUEST_ID],
  reqEnv: (n) => (n === 'PLATFORM_DOMAIN' ? 'platform.example' : 'x'),
  optEnv: (n) => (n === 'GREMION_HOST_APPLIES_STRUCTURE' ? '1' : undefined),
  directPostgresUrl: (_n, v) => v,
  loadModules: () => ['calendar', 'files', 'messaging'].map((id) => ({ id, moduleJson: { runtime: { version: '1.0.0' } } })) as never,
  modulesDir: join(process.cwd(), '..', 'modules'),
  kcInternalBase: () => 'http://keycloak:8080',
  provisionerTransport: () => kc,
  customerRealmForSlug: async () => null,
  usage: (m) => new Error(`USAGE ${m}`),
  log: () => {},
}

const createArgs = {
  slug: 'musterstadt',
  host: 'rat.musterstadt.example',
  itAdmin: 'it@musterstadt.example',
  councilAdmin: 'rat@musterstadt.example',
  bodyName: 'Gemeinderat',
  brand: { product: 'Ratsportal', orgShort: 'MS' },
  enable: ['calendar'],
}

/** A committee under a committee: the default kinds allow it, the municipal starting point does not. */
const nested = (start: string | null) => ({
  start,
  units: [
    { name: 'Gemeinderat', kind: 'council', parent: null },
    { name: 'Bauausschuss', kind: 'committee', parent: 0 },
    { name: 'Unterausschuss', kind: 'committee', parent: 1 },
  ],
  offices: [],
})

async function verify(args: Record<string, unknown>, context: RequestVerbContext = ctx): Promise<Record<string, unknown>> {
  held.row = { kind: 'create', customer_slug: 'musterstadt', args, origin: 'host', operator_id: PERSON, host_actor: 'ops', reason: 'a test', state: 'running', created_at: new Date(), actor_kind: 'operator' }
  const written: string[] = []
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    written.push(String(chunk))
    return true
  })
  try {
    await requestVerb('request-verify', context)
  } finally {
    spy.mockRestore()
  }
  expect(written).toHaveLength(1)
  return JSON.parse(written[0]!) as Record<string, unknown>
}

afterEach(() => {
  held.row = undefined
  vi.restoreAllMocks()
})

describe('request-verify of a create with a structure', () => {
  it('checks it against the default kinds when it names no starting point, and prints it in its normal form', async () => {
    const out = await verify({ ...createArgs, structure: nested(null) })
    expect(out).toMatchObject({ verdict: 'ok', args: { bodyName: 'Gemeinderat', structure: { start: null, units: [{}, {}, { name: 'Unterausschuss', parent: 1, room: false }] } } })
  })

  it('checks it against the kinds of the starting point it names', async () => {
    const out = await verify({ ...createArgs, structure: nested('municipal') })
    expect(out).toEqual({ verdict: 'refused', reason: 'structure refused (positions count from 0): unit 2 kind_place' })
  })

  it('takes chat and files from the modules of the request', async () => {
    const structure = { start: 'stura', units: [{ name: 'Gemeinderat', kind: 'council', parent: null, room: true, folder: true }], offices: [] }
    expect(await verify({ ...createArgs, structure })).toEqual({ verdict: 'refused', reason: 'structure refused (positions count from 0): unit 0 room_without_chat; unit 0 folder_without_files' })
    expect(await verify({ ...createArgs, enable: ['files', 'messaging'], structure })).toMatchObject({ verdict: 'ok', args: { structure: { start: 'stura' } } })
  })

  it.each(['nowhere', '../municipal'])('refuses the starting point %s, which the image does not hold', async (start) => {
    expect(await verify({ ...createArgs, structure: nested(start) })).toEqual({ verdict: 'refused', reason: 'structure refused: this build holds no starting point of that id' })
  })

  it('refuses a structure when the host program does not say that it can apply one, and only then', async () => {
    const older: RequestVerbContext = { ...ctx, optEnv: () => undefined }
    expect(await verify({ ...createArgs, structure: nested(null) }, older)).toEqual({
      verdict: 'refused',
      reason: 'structure refused: the program on the host cannot apply one yet; update the installed copy of gremion-executor there and restart it, then send the request again',
    })
    expect((await verify(createArgs, older)).verdict).toBe('ok')
  })

  it('prints a create without a structure with no such key', async () => {
    const out = await verify(createArgs)
    expect(out.verdict).toBe('ok')
    expect(Object.keys(out.args as object)).toEqual(['slug', 'host', 'itAdmin', 'councilAdmin', 'bodyName', 'brand', 'enable', 'dpia'])
  })
})
