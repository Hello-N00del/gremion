// "Neuer Mandant" action (create-harden H1/H2): a form the panel can already
// see is bad is answered fail(400) on the form, and NOTHING is submitted (no
// plt.provisioning_request row); only a valid form reaches submitCreate.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const submitCreate = vi.fn(async (..._args: unknown[]) => 'req-1')
const priorStructures = vi.fn(async (): Promise<{ slug: string; structure: unknown }[]> => [])
vi.mock('$lib/server/customer-request', () => ({ priorStructures }))
const ENV = vi.hoisted(() => ({}) as Record<string, string>)
vi.mock('$env/dynamic/private', () => ({ env: ENV }))
// what the panel says about creating right now: the reason it is disabled, and whether it has a platform database
const NOW = vi.hoisted(() => ({ disabled: null as string | null, database: true }))
vi.mock('$lib/server/config', () => ({
  loadConfig: () => ({ ok: true, config: {} }),
  newCustomerDisabledReason: () => NOW.disabled,
}))
vi.mock('$lib/server/customers', () => ({ platformDb: () => (NOW.database ? {} : null) }))
vi.mock('$lib/server/auth', () => ({
  evidenceFromRequest: async () => ({ token: 'x'.repeat(120), acr: 'loa2', authTime: new Date(), sessionAt: new Date() }),
}))
vi.mock('$lib/server/requests', async (orig) => ({
  ...(await orig<typeof import('$lib/server/requests')>()),
  submitCreate,
  heartbeatAgeSeconds: async () => 1,
  listModuleChoices: async () => [
    { id: 'files', name: 'Dateien', denied: null },
    { id: 'messaging', name: 'Chat', denied: null },
    { id: 'calendar', name: 'Kalender', denied: null },
    { id: 'votes', name: 'Abstimmungen', denied: null },
  ],
}))

const { actions, load } = await import('./+page.server')
const { SubmitRefused } = await import('$lib/server/requests')

const KEY = '0192f0c4-0000-7000-8000-00000000000a'
const OP = '8d6b9c7e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'
const GOOD: Record<string, string | string[]> = {
  intent: 'create',
  key: KEY,
  slug: 'proof-z',
  confirmSlug: 'proof-z',
  host: 'rat.proof.example',
  itAdmin: 'it@proof.example',
  councilAdmin: 'rat@proof.example',
  bodyName: 'Stadtrat',
  brandProduct: 'Rat',
  brandOrgShort: 'MS',
  enable: ['calendar'],
  dpia_calendar: 'no',
  dpiaRef_calendar: 'TOM-1',
}

async function post(fields: Record<string, string | string[] | undefined>) {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue
    for (const one of Array.isArray(v) ? v : [v]) body.append(k, one)
  }
  const request = new Request('http://127.0.0.1:3043/customers/new', { method: 'POST', body })
  try {
    const out = await actions.default!({ request, locals: { operator: { id: OP } } } as never)
    return { out, redirected: null as unknown }
  } catch (e) {
    return { out: null, redirected: e }
  }
}

function failed(r: Awaited<ReturnType<typeof post>>) {
  expect(r.redirected).toBeNull()
  const o = r.out as unknown as { status: number; data: { errors: Record<string, string> } }
  return o
}

beforeEach(() => {
  submitCreate.mockClear()
  NOW.disabled = null
  NOW.database = true
  delete ENV.PILOT_TENANT_HOST
  delete ENV.SECONDARY_TENANT_HOSTS
  delete ENV.SECONDARY_TENANT_MODULES
  delete ENV.PLATFORM_DOMAIN
  delete ENV.CONTROL_PANEL_HOST
})

describe('Neuer Mandant action: validation before any request row', () => {
  it('a valid form is submitted once and redirects', async () => {
    const r = await post(GOOD)
    expect(submitCreate).toHaveBeenCalledTimes(1)
    expect((r.redirected as { status?: number }).status).toBe(303)
  })

  it('H1: a brand with a control character is fail(400) on brandProduct and submits nothing', async () => {
    const o = failed(await post({ ...GOOD, brandProduct: 'Rat\u0007portal' }))
    expect(o.status).toBe(400)
    expect(o.data.errors.brandProduct).toMatch(/Zeichen/)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('H1: a control character in the first body name or org short is refused the same way', async () => {
    const a = failed(await post({ ...GOOD, bodyName: 'Stadt\u0000rat' }))
    expect(a.data.errors.bodyName).toBeDefined()
    const b = failed(await post({ ...GOOD, brandOrgShort: 'M\nS' }))
    expect(b.data.errors.brandOrgShort).toBeDefined()
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('the two semester start months reach submitCreate as numbers; a form without them submits none', async () => {
    await post({ ...GOOD, termWinterMonth: '10', termSummerMonth: '4' })
    expect(submitCreate).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ termWinterMonth: 10, termSummerMonth: 4 }), OP, KEY, expect.anything())
    submitCreate.mockClear()
    await post(GOOD)
    const input = (submitCreate.mock.calls[0] as unknown as [unknown, Record<string, unknown>])[1]
    expect(input.termWinterMonth).toBeUndefined()
    expect(input.termSummerMonth).toBeUndefined()
  })

  it('equal or malformed months are fail(400) on termMonths, the chosen values come back, nothing is submitted', async () => {
    const equal = failed(await post({ ...GOOD, termWinterMonth: '4', termSummerMonth: '4' }))
    expect(equal.status).toBe(400)
    expect(equal.data.errors.termMonths).toMatch(/Semester/)
    expect((equal as unknown as { data: { values: Record<string, unknown> } }).data.values.termWinterMonth).toBe(4)
    expect(failed(await post({ ...GOOD, termWinterMonth: '13', termSummerMonth: '4' })).data.errors.termMonths).toBeDefined()
    expect(failed(await post({ ...GOOD, termWinterMonth: 'oktober', termSummerMonth: '4' })).data.errors.termMonths).toBeDefined()
    expect(failed(await post({ ...GOOD, termWinterMonth: '10' })).data.errors.termMonths).toBeDefined()
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('H1: a non-ASCII (IDN) host is refused with German text, nothing is submitted', async () => {
    const o = failed(await post({ ...GOOD, host: 'rät.müller.de' }))
    expect(o.status).toBe(400)
    expect(o.data.errors.host).toMatch(/ASCII|Punycode/i)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('H2: an enabled module with no DPIA answer is a dpia form error, nothing is submitted', async () => {
    const o = failed(await post({ ...GOOD, dpia_calendar: undefined }))
    expect(o.status).toBe(400)
    expect(o.data.errors.dpia).toMatch(/calendar/)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('H2: an unknown DPIA answer is not read as "no"', async () => {
    const o = failed(await post({ ...GOOD, dpia_calendar: 'maybe' }))
    expect(o.data.errors.dpia).toMatch(/calendar/)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('H2: yes without a document reference is a dpia form error, nothing is submitted', async () => {
    const o = failed(await post({ ...GOOD, dpia_calendar: 'yes', dpiaRef_calendar: '  ' }))
    expect(o.status).toBe(400)
    expect(o.data.errors.dpia).toMatch(/calendar/)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('H2: explicit yes with a reference and explicit no with a reference are both submitted', async () => {
    await post({ ...GOOD, dpia_calendar: 'yes' })
    await post({ ...GOOD, dpia_calendar: 'no' })
    expect(submitCreate).toHaveBeenCalledTimes(2)
  })

  it('MED-2: an enable id that is not a toggleable module row is refused even in a hand-made POST', async () => {
    const o = failed(await post({ ...GOOD, enable: ['calendar', 'ghost'], dpia_ghost: 'no', dpiaRef_ghost: 'TOM-9' }))
    expect(o.status).toBe(400)
    expect(o.data.errors.enable).toMatch(/ghost/)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('LOW-1: a non-ASCII host that folds to ASCII when lower-cased (Kelvin sign) is refused', async () => {
    const o = failed(await post({ ...GOOD, host: 'rat.\u212Aeller.de' }))
    expect(o.data.errors.host).toMatch(/ASCII/)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('HIGH-1: the answers of an unticked module survive a failed submit', async () => {
    const o = failed(await post({ ...GOOD, brandProduct: 'a\u0007', dpia_votes: 'yes', dpiaRef_votes: 'TOM-7' }))
    const dpia = (o as unknown as { data: { values: { dpia: Record<string, { requiresDpia: boolean | null; documentRef: string }> } } }).data.values.dpia
    expect(dpia.votes).toEqual({ requiresDpia: true, documentRef: 'TOM-7' })
  })

  it('HIGH-2: a reserved slug is refused on the form', async () => {
    const o = failed(await post({ ...GOOD, slug: 'keycloak' }))
    expect(o.data.errors.slug).toBeDefined()
    expect(submitCreate).not.toHaveBeenCalled()
  })
})

describe('Neuer Mandant: the control panel host is no customer host (the action reads it from the panel env)', () => {
  it('the configured custom host (outside the platform domain) is a host field error, nothing is submitted', async () => {
    ENV.PLATFORM_DOMAIN = 'platform.proof.example'
    ENV.CONTROL_PANEL_HOST = 'panel.proof.example'
    const o = failed(await post({ ...GOOD, host: 'panel.proof.example' }))
    expect(o.status).toBe(400)
    expect(o.data.errors.host).toMatch(/reserviert/)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('the default control.<platform> stays refused with no CONTROL_PANEL_HOST set', async () => {
    ENV.PLATFORM_DOMAIN = 'platform.proof.example'
    const o = failed(await post({ ...GOOD, host: 'control.platform.proof.example' }))
    expect(o.data.errors.host).toMatch(/reserviert/)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('another host is still submitted when the panel host is configured', async () => {
    ENV.PLATFORM_DOMAIN = 'platform.proof.example'
    ENV.CONTROL_PANEL_HOST = 'panel.proof.example'
    await post(GOOD)
    expect(submitCreate).toHaveBeenCalledTimes(1)
  })
})

describe('Neuer Mandant: the slug typed twice and the expected host', () => {
  it('T12: a repeated slug that differs is fail(400) on confirmSlug and submits nothing', async () => {
    const o = failed(await post({ ...GOOD, confirmSlug: 'proof-y' }))
    expect(o.status).toBe(400)
    expect(o.data.errors.confirmSlug).toMatch(/Kurzname/)
    expect(submitCreate).not.toHaveBeenCalled()
  })
  it('T12: a missing or blank repeated slug (a hand-made POST) is refused the same way', async () => {
    expect(failed(await post({ ...GOOD, confirmSlug: undefined })).data.errors.confirmSlug).toBeDefined()
    expect(failed(await post({ ...GOOD, confirmSlug: '   ' })).data.errors.confirmSlug).toBeDefined()
    expect(submitCreate).not.toHaveBeenCalled()
  })
  it('T12: the typed slug is kept on the re-rendered form, the confirmation is not read as the slug', async () => {
    const o = failed(await post({ ...GOOD, confirmSlug: 'proof-y' })) as unknown as { data: { values: { slug: string } } }
    expect(o.data.values.slug).toBe('proof-z')
    expect(submitCreate).not.toHaveBeenCalled()
  })
  it('T12: the load names the install host from PILOT_TENANT_HOST; unset or a placeholder: no hint', async () => {
    const run = () => (load as unknown as (e: unknown) => Promise<{ expectedHost: string | null }>)({})
    expect((await run()).expectedHost).toBeNull()
    ENV.PILOT_TENANT_HOST = 'CHANGE_ME_OPERATOR_pilot_tenant_host'
    expect((await run()).expectedHost).toBeNull()
    ENV.PILOT_TENANT_HOST = 'Rat.Proof.Example'
    expect((await run()).expectedHost).toBe('rat.proof.example')
  })
})

describe('Neuer Mandant: the secondary customer hosts (SECONDARY_TENANT_HOSTS, passed in like PILOT_TENANT_HOST)', () => {
  const secondary = async () => (await (load as unknown as (e: unknown) => Promise<{ secondaryHosts: string[] }>)({})).secondaryHosts

  it('S1: unset or empty: no secondary hosts', async () => {
    expect(await secondary()).toEqual([])
    ENV.SECONDARY_TENANT_HOSTS = ''
    expect(await secondary()).toEqual([])
    ENV.SECONDARY_TENANT_HOSTS = '  ,  '
    expect(await secondary()).toEqual([])
  })

  it('S2: the load names the listed hosts, lower case, in the order of the list', async () => {
    ENV.PILOT_TENANT_HOST = 'rat.proof.example'
    ENV.SECONDARY_TENANT_HOSTS = 'canary.example.org,Test.Example.Net'
    expect(await secondary()).toEqual(['canary.example.org', 'test.example.net'])
  })

  it('S3: an entry that is no host name, a repeated entry and the customer host itself are not shown', async () => {
    ENV.PILOT_TENANT_HOST = 'rat.proof.example'
    ENV.SECONDARY_TENANT_HOSTS = 'https://evil.example.org,canary.example.org,canary.example.org,rat.proof.example,*.example.org,x'
    expect(await secondary()).toEqual(['canary.example.org'])
  })

  it('S4: the panel does not enforce the list: the form is validated as before and the host-side create decides', async () => {
    ENV.SECONDARY_TENANT_HOSTS = 'canary.example.org'
    await post({ ...GOOD, host: 'canary.example.org' })
    expect(submitCreate).toHaveBeenCalledTimes(1)
    submitCreate.mockClear()
    await post({ ...GOOD, host: 'other.example.org' })
    expect(submitCreate).toHaveBeenCalledTimes(1)
  })

  it('S5: the list is read from the panel environment only, never from the posted form', async () => {
    ENV.PILOT_TENANT_HOST = 'rat.proof.example'
    const run = (load as unknown as (e: unknown) => Promise<{ secondaryHosts: string[] }>)
    const r = await run({ url: new URL('http://127.0.0.1:3043/customers/new?SECONDARY_TENANT_HOSTS=evil.example.org') })
    expect(r.secondaryHosts).toEqual([])
  })
})

describe('Neuer Mandant: the opted-in modules of a secondary host (SECONDARY_TENANT_MODULES, passed in like SECONDARY_TENANT_HOSTS)', () => {
  const modules = async () => (await (load as unknown as (e: unknown) => Promise<{ secondaryModules: string[] }>)({})).secondaryModules

  it('M1: unset or empty: no opted-in modules', async () => {
    expect(await modules()).toEqual([])
    ENV.SECONDARY_TENANT_MODULES = ''
    expect(await modules()).toEqual([])
    ENV.SECONDARY_TENANT_MODULES = '   '
    expect(await modules()).toEqual([])
  })

  it('M2: the load names the opted-in ids of the fixed set, in the order of the list', async () => {
    ENV.SECONDARY_TENANT_MODULES = 'votes files'
    expect(await modules()).toEqual(['votes', 'files'])
    ENV.SECONDARY_TENANT_MODULES = '  messaging   files '
    expect(await modules()).toEqual(['messaging', 'files'])
  })

  it('M3: an id outside the set (elections, vault, finance, an unknown or upper-case one) and a repeat are not shown', async () => {
    ENV.SECONDARY_TENANT_MODULES = 'elections files vault files Votes some-new-module messages finance'
    expect(await modules()).toEqual(['files'])
  })

  it('M3b: content and publishing are in the set, in the order of the list', async () => {
    ENV.SECONDARY_TENANT_MODULES = 'publishing files content files'
    expect(await modules()).toEqual(['publishing', 'files', 'content'])
  })

  it('M3c: handover is in the set, in the order of the list', async () => {
    ENV.SECONDARY_TENANT_MODULES = 'handover files handover'
    expect(await modules()).toEqual(['handover', 'files'])
  })

  it('M4: the opt-in is read from the panel environment only, never from the posted form or the URL', async () => {
    const run = (load as unknown as (e: unknown) => Promise<{ secondaryModules: string[] }>)
    const r = await run({ url: new URL('http://127.0.0.1:3043/customers/new?SECONDARY_TENANT_MODULES=files') })
    expect(r.secondaryModules).toEqual([])
  })
})

// ── the section "Struktur" ────────────────────────────────────────────────

interface View {
  start: string
  list: string
  template: string
  taken: string
  rows: { name: string; kind: string; visibility: string; room: boolean; folder: boolean; elected: string; appointed: string; advisory: boolean; kindLabel: string; childTerm: string; depth: number; parentName: string | null; kinds: { key: string; label: string }[] }[]
}
interface Answer {
  disabled: string | null
  key: string
  errors: Record<string, string>
  values: Record<string, unknown>
  structure: View
  issues: { field: string; text: string }[]
  note: string
}
const answerOf = (r: Awaited<ReturnType<typeof post>>): Answer => {
  expect(r.redirected).toBeNull()
  const o = r.out as unknown as { data?: Answer } & Answer
  return o.data ?? o
}

/** What a browser posts from the page drawn with this view. */
function fieldsOf(view: View): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { start: view.start, list: view.list, template: view.template, taken: view.taken }
  view.rows.forEach((r, i) => {
    for (const key of ['kind', 'visibility', 'elected', 'appointed', 'kindLabel', 'childTerm'] as const) out[`u${i}_${key}`] = r[key]
    for (const key of ['room', 'folder', 'advisory'] as const) out[`u${i}_${key}`] = r[key] ? 'on' : undefined
  })
  return out
}

const MODULES = { enable: ['messaging', 'files'], dpia_messaging: 'no', dpiaRef_messaging: 'TOM-3', dpia_files: 'no', dpiaRef_files: 'TOM-4' }
const WITH = { ...GOOD, ...MODULES, bodyName: '' }
const take = async (over: Record<string, string | string[] | undefined>) => answerOf(await post({ ...WITH, intent: 'take', ...over }))
const submitted = () => (submitCreate.mock.calls[0] as unknown[])[1] as { bodyName: string; structure?: { start: string | null; units: unknown[]; offices: unknown[] } }

describe('Neuer Mandant: "Liste übernehmen" creates nothing', () => {
  it('a post without the create intent, as Enter sends it, takes the list over', async () => {
    const a = answerOf(await post({ ...GOOD, ...MODULES, intent: undefined, start: 'empty', list: 'Assembly\r\n  Board' }))
    expect(submitCreate).not.toHaveBeenCalled()
    expect(a.structure.rows.map((r) => [r.name, r.depth, r.parentName])).toEqual([['Assembly', 0, null], ['Board', 1, 'Assembly']])
    expect(a.note).toContain('2 Gremien')
    expect(a.errors).toEqual({})
  })

  it('checks none of the other fields and keeps every one of them', async () => {
    const a = await take({ start: 'stura', slug: '', host: '', brandProduct: 'Rat' })
    expect(a.errors).toEqual({})
    expect(a.values).toMatchObject({ slug: '', host: '', brandProduct: 'Rat', enable: ['messaging', 'files'] })
    expect(a.structure).toMatchObject({ start: 'stura', list: 'Studierendenrat\n  Vorstand' })
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('a fault of the list is told with its line and the text stays as typed', async () => {
    const a = await take({ start: 'empty', list: 'A\n      B\n  C' })
    expect(a.issues[0]!.text).toContain('Zeile 2')
    // a form post carries CRLF line ends, as a browser sends them
    expect(a.structure.list.replace(/\r\n/g, '\n')).toBe('A\n      B\n  C')
  })
})

describe('Neuer Mandant: one button for all committees', () => {
  it.each([
    ['all-public', 'all_members', 'Alle Gremien stehen jetzt auf „Öffentlich“.'],
    ['all-closed', 'committee_only', 'Alle Gremien unter dem obersten stehen jetzt auf „Nicht öffentlich“'],
  ])('%s sets every committee below the top one, keeps the rest and creates nothing', async (intent, visibility, said) => {
    const a = await take({ start: 'empty', list: 'Assembly\r\n  Board\r\n    Audit' })
    // one row each way, so that either button has something to change
    const set = { u1_visibility: 'all_members', u2_visibility: 'committee_only', u1_elected: 'Chair' }
    const b = answerOf(await post({ ...WITH, slug: '', ...fieldsOf(a.structure), ...set, intent }))
    expect(submitCreate).not.toHaveBeenCalled()
    expect(b.errors).toEqual({})
    expect(b.structure.rows.map((r) => r.visibility)).toEqual(['all_members', visibility, visibility])
    expect(b.structure.rows[1]).toMatchObject({ elected: 'Chair', room: true, folder: true })
    expect(b.structure.list.replace(/\r\n/g, '\n')).toBe('Assembly\n  Board\n    Audit')
    expect(b.structure.taken).toBe(a.structure.taken)
    expect(b.note).toContain(said)
    expect(b.note).toContain('Es wurde nichts angelegt.')
  })
})

describe('Neuer Mandant: blank lines above the list', () => {
  // a browser drops a line break that begins a textarea, so the text drawn back must not begin with one
  it('go, so that the line of a fault is the line shown, and the indentation of the first line stays', async () => {
    const a = await take({ start: 'empty', list: '\r\n \r\n  Assembly\r\n    Board\r\n        Audit' })
    expect(a.structure.list.replace(/\r\n/g, '\n')).toBe('  Assembly\n    Board\n        Audit')
    expect(a.issues[0]!.text).toContain('Zeile 3:')
  })
})

describe('Neuer Mandant: the create with and without committees', () => {
  it('"Nur ein Gremium" submits what it submitted before, with no structure', async () => {
    await post({ ...GOOD, start: 'single', list: '', template: '', taken: '' })
    expect(submitted().bodyName).toBe('Stadtrat')
    expect('structure' in submitted()).toBe(false)
  })

  it('the taken rows travel as structure, and the top line is the first body', async () => {
    const a = await take({ start: 'stura' })
    const r = await post({ ...WITH, ...fieldsOf(a.structure) })
    expect((r.redirected as { status?: number }).status).toBe(303)
    expect(submitted().bodyName).toBe('Studierendenrat')
    expect(submitted().structure).toMatchObject({ start: 'stura' })
    expect(submitted().structure!.units).toHaveLength(2)
    expect(submitted().structure!.offices).toHaveLength(2)
  })

  it.each([
    ['a pasted list', { start: 'empty', list: 'Assembly\r\n  Board' }],
    ['a starting point', { start: 'stura' }],
  ])('a committee nobody touched reaches the request as not public: %s', async (_name, fields) => {
    const a = await take(fields)
    await post({ ...WITH, ...fieldsOf(a.structure) })
    const units = submitted().structure!.units as { visibility?: string }[]
    expect(units[0]).not.toHaveProperty('visibility')
    expect(units[1]!.visibility).toBe('committee_only')
  })

  it('every posted setting of a row reaches the request', async () => {
    const a = await take({ start: 'empty', list: 'Assembly\r\n  Board\r\n  Circle' })
    // Board: every setting but the kind away from what a new row has; its folder stays unposted, Circle's room does
    const set = { u1_visibility: 'all_members', u1_advisory: 'on', u1_folder: undefined, u1_kindLabel: 'Panel', u1_childTerm: 'Teams', u1_elected: 'Chair', u1_appointed: 'Clerk', u2_kind: 'group', u2_room: undefined }
    await post({ ...WITH, ...fieldsOf(a.structure), ...set })
    expect(submitted().structure).toStrictEqual({
      start: null,
      units: [
        { name: 'Assembly', kind: 'council', parent: null, room: true, folder: true },
        { name: 'Board', kind: 'committee', parent: 0, room: true, childTerm: 'Teams', kindLabel: 'Panel', authority: 'advisory' },
        { name: 'Circle', kind: 'group', parent: 0, visibility: 'committee_only', folder: true },
      ],
      offices: [
        { unit: 1, title: 'Chair', by: 'election' },
        { unit: 1, title: 'Clerk', by: 'appointment' },
      ],
    })
  })

  // the starting point has a room and a folder for every committee; the module boxes decide which are asked for
  it.each([
    ['Chat', ['files'], 'room', 'folder'],
    ['Dateien', ['messaging'], 'folder', 'room'],
  ])('asks for nothing of %s when its box is not ticked', async (_name, enable, without, kept) => {
    const a = await take({ start: 'stura', enable })
    await post({ ...WITH, enable, ...fieldsOf(a.structure) })
    const units = submitted().structure!.units
    expect(units).toHaveLength(2)
    for (const u of units) {
      expect(u).toHaveProperty(kept, true)
      expect(u).not.toHaveProperty(without)
    }
  })

  it('a first body named otherwise than the top line is refused at that field', async () => {
    const a = await take({ start: 'stura' })
    const o = answerOf(await post({ ...WITH, ...fieldsOf(a.structure), bodyName: 'Konvent' }))
    expect(o.errors.bodyName).toContain('Studierendenrat')
    expect(o.values.bodyName).toBe('Konvent')
    expect(o.structure.rows).toHaveLength(2)
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('a list changed after it was taken over is refused, and list and settings stay', async () => {
    const a = await take({ start: 'stura' })
    const fields = { ...fieldsOf(a.structure), list: `${a.structure.list}\n  Finanzen`, u1_elected: 'Sprecheramt' }
    const o = answerOf(await post({ ...WITH, ...fields }))
    expect(o.errors.structure).toBeTruthy()
    expect(o.issues[0]!.text).toContain('seit dem letzten Übernehmen geändert')
    expect(o.structure.list).toContain('Finanzen')
    expect(o.structure.rows[1]).toMatchObject({ name: 'Vorstand', elected: 'Sprecheramt' })
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('a fault in another field, and a refusal of the database, keep the rows', async () => {
    const a = await take({ start: 'stura' })
    const bad = answerOf(await post({ ...WITH, ...fieldsOf(a.structure), host: 'Nicht Gut' }))
    expect(bad.errors.host).toBeTruthy()
    expect(bad.structure.rows).toHaveLength(2)
    submitCreate.mockRejectedValueOnce(new SubmitRefused(409, 'abgelehnt'))
    const refused = answerOf(await post({ ...WITH, ...fieldsOf(a.structure) }))
    expect(refused.errors.form).toBe('abgelehnt')
    expect(refused.structure.rows).toHaveLength(2)
  })

  it('a request over the size the database takes is refused here, saying what is large', async () => {
    const long = (s: string) => s.padEnd(120, 'x')
    const list = ['Top', ...Array.from({ length: 59 }, (_, i) => `  ${long(`Board ${i} `)}`)].join('\n')
    const a = await take({ start: 'empty', list })
    const fields = fieldsOf(a.structure)
    for (let i = 1; i < 60; i++) fields[`u${i}_elected`] = long(`Office ${i} `)
    const o = answerOf(await post({ ...WITH, ...fields }))
    expect(o.issues[0]!.text).toMatch(/zu groß: \d+ Bytes, höchstens 16384/)
    expect(o.issues[0]!.text).toContain('60 Gremien, 59 Ämter')
    expect(submitCreate).not.toHaveBeenCalled()
  })
})

describe('Neuer Mandant: the starting points on offer', () => {
  const starts = async () => (await (load as unknown as (e: unknown) => Promise<{ starts: { id: string; label: string }[] }>)({})).starts

  it('one body, empty, one per vertical, and the earlier customers whose committees can be used', async () => {
    priorStructures.mockResolvedValueOnce([
      { slug: 'alt', structure: { start: null, units: [{ name: 'Rat', kind: 'council', parent: null }], offices: [] } },
      { slug: 'kaputt', structure: { start: 'gone', units: [], offices: [] } },
    ])
    const offered = await starts()
    expect(offered.map((s) => s.id)).toEqual(['single', 'empty', 'municipal', 'stura', 'university', 'like:alt'])
    expect(offered[0]!.label).toBe('Nur ein Gremium (wie bisher)')
    expect(offered.at(-1)!.label).toBe('Wie bei Mandant alt')
  })

  it('a read of earlier requests that fails costs only those entries, not the form', async () => {
    priorStructures.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '42501' }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const data = await (load as unknown as (e: unknown) => Promise<{ disabled: string | null; starts: { id: string }[] }>)({})
    expect(data.disabled).toBeNull()
    expect(data.starts.map((s) => s.id)).toEqual(['single', 'empty', 'municipal', 'stura', 'university'])
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it('the page is told when the earlier requests could not be read, and only then', async () => {
    const unread = async () => (await (load as unknown as (e: unknown) => Promise<{ priorsUnread: boolean }>)({})).priorsUnread
    expect(await unread()).toBe(false)
    priorStructures.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '42501' }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await unread()).toBe(true)
    log.mockRestore()
  })
})

describe('Neuer Mandant: the earlier requests cannot be read while the form is sent', () => {
  // the university's kinds differ from the default ones: a committee is a "Kommission", a group may stand under a group
  const ALT = {
    slug: 'alt',
    structure: {
      start: 'university',
      units: [
        { name: 'Senat', kind: 'council', parent: null },
        { name: 'Lehre', kind: 'committee', parent: 0 },
        { name: 'Kreis', kind: 'group', parent: 0 },
        { name: 'Runde', kind: 'group', parent: 2 },
      ],
      offices: [],
    },
  }
  const UNREAD = 'Die früheren Anfragen können gerade nicht gelesen werden'

  /** The rows of "Wie bei Mandant alt" as they were taken while the read worked, then posted while it fails. */
  async function postedUnread(over: Record<string, string | string[] | undefined>) {
    priorStructures.mockResolvedValueOnce([ALT])
    const taken = await take({ start: 'like:alt' })
    expect(taken.structure.rows).toHaveLength(4)
    priorStructures.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '57014' }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await post({ ...WITH, ...fieldsOf(taken.structure), u1_elected: 'Sprecheramt', u1_visibility: 'all_members', ...over })
    log.mockRestore()
    return { taken: taken.structure, r, answer: answerOf(r) }
  }

  it.each([
    ['"Liste übernehmen"', 'take'],
    ['"Mandant anlegen"', 'create'],
  ])('%s says so and keeps the choice, the list and the rows', async (_button, intent) => {
    const { taken, answer } = await postedUnread({ intent })
    expect(submitCreate).not.toHaveBeenCalled()
    expect(answer.issues.map((i) => i.field)).toEqual(['structure-start'])
    expect(answer.issues[0]!.text).toContain(UNREAD)
    expect(answer.issues[0]!.text).toContain('Panel-Log')
    expect(answer.issues[0]!.text).not.toContain('gibt es nicht')
    expect(answer.structure.start).toBe('like:alt')
    expect(answer.structure.list.replace(/\r\n/g, '\n')).toBe(taken.list.replace(/\r\n/g, '\n'))
    expect(answer.structure.taken).toBe(taken.taken)
    expect(answer.structure.rows[1]).toMatchObject({ name: 'Lehre', elected: 'Sprecheramt', visibility: 'all_members' })
    // the types keep their names, and none is called wrong: they were drawn with the same kinds before
    expect(answer.structure.rows.map((r) => r.kinds)).toEqual(taken.rows.map((r) => r.kinds))
  })

  it('"Mandant anlegen" names the read as the reason, not a fault of the structure', async () => {
    const { r, answer } = await postedUnread({ intent: 'create' })
    expect(failed(r).status).toBe(400)
    expect(answer.errors.structure).toContain('nicht gelesen')
    expect(answer.errors.structure).not.toContain('nicht in Ordnung')
  })

  it('a choice that needs no earlier request is created as ever: one body, byte for byte', async () => {
    await post({ ...GOOD, start: 'single' })
    priorStructures.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '57014' }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await post({ ...GOOD, start: 'single' })
    log.mockRestore()
    expect(submitCreate).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(submitCreate.mock.calls[1]![1])).toBe(JSON.stringify(submitCreate.mock.calls[0]![1]))
  })
})

describe('Neuer Mandant while creation is disabled: what was typed comes back', () => {
  const REASON = 'Der Ausführer meldet sich nicht.'
  const LIST = 'Assembly\r\n  Board\r\n    Audit'

  it('"Liste übernehmen" still draws the rows, and says why nothing can be created', async () => {
    NOW.disabled = REASON
    const a = await take({ start: 'empty', list: LIST })
    expect(a.disabled).toBe(REASON)
    expect(a.values).toMatchObject({ slug: 'proof-z', brandProduct: 'Rat' })
    expect(a.structure.rows.map((r) => r.name)).toEqual(['Assembly', 'Board', 'Audit'])
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('"Mandant anlegen" is answered 409 with the fields, the list and the rows, and submits nothing', async () => {
    const taken = await take({ start: 'stura' })
    NOW.disabled = REASON
    const r = await post({ ...WITH, ...fieldsOf(taken.structure), u1_elected: 'Sprecheramt' })
    expect(failed(r).status).toBe(409)
    const a = answerOf(r)
    expect(a.disabled).toBe(REASON)
    expect(a.key).toBe(KEY)
    expect(a.errors.form).toContain('nichts angelegt')
    expect(a.values).toMatchObject({ slug: 'proof-z', host: 'rat.proof.example', enable: ['messaging', 'files'] })
    expect(a.structure.start).toBe('stura')
    expect(a.structure.list.replace(/\r\n/g, '\n')).toBe('Studierendenrat\n  Vorstand')
    expect(a.structure.rows[1]).toMatchObject({ name: 'Vorstand', elected: 'Sprecheramt' })
    expect(submitCreate).not.toHaveBeenCalled()
  })

  it('without a platform database the list comes back as well', async () => {
    NOW.disabled = 'Keine Plattform-Datenbank.'
    NOW.database = false
    const r = await post({ ...WITH, start: 'empty', list: LIST })
    expect(failed(r).status).toBe(409)
    expect(answerOf(r).structure.list.replace(/\r\n/g, '\n')).toBe('Assembly\n  Board\n    Audit')
    expect(submitCreate).not.toHaveBeenCalled()
  })
})
