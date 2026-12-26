// "Neuer Mandant" as a request (TASK-043d D2/D7/D8, A3/A4 at unit level):
// validation, the normalised args, the single submit call, the refusal map.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { moduleUnavailability } from '../module-availability'
import { DEFAULT_STRUCTURE_KINDS } from '../structure-rules'
import { CREATE_TIME_CLOSED, createArgs, DENY_REASONS, jsonbTextBytes, MAX_ARGS_BYTES, listModuleChoices, PRINTABLE, PROVEN_MODULES, RESERVED_PLATFORM_LABELS, RESERVED_SLUGS, reservedHostCheck, submitCreate, submitRefusal, SubmitRefused, validateNewCustomer, type Evidence, type NewCustomerInput } from './requests'

const OP = '8d6b9c7e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'
const KEY = '0192f0c4-0000-7000-8000-00000000000a'
const GOOD: NewCustomerInput = {
  slug: 'proof-z',
  host: 'Rat.Proof.Example',
  itAdmin: 'IT@Proof.Example',
  councilAdmin: 'rat@proof.example',
  bodyName: 'Stadtrat',
  brandProduct: 'Rat',
  brandOrgShort: 'MS',
  enable: ['votes', 'calendar', 'votes'],
  dpia: { votes: { requiresDpia: false, documentRef: 'TOM-2' }, calendar: { requiresDpia: true, documentRef: 'TOM-1' } },
}
const EVIDENCE: Evidence = { token: 'x'.repeat(120), acr: 'loa2', authTime: new Date('2026-10-21T10:00:00Z'), sessionAt: new Date('2026-10-21T10:00:01Z') }

describe('the panel deny set is the gate deny set (no second list that can drift)', () => {
  it("names exactly the modules in @gremion/provisioning's DENY_REASONS (read from its source, the panel image has no such dependency)", () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/provisioning/src/operator-gate.ts'), 'utf8')
    const block = /DENY_REASONS[^=]*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/.exec(src)?.[1] ?? ''
    const gate = [...block.matchAll(/^\s*([a-z_]+):/gm)].map((m) => m[1]!).sort()
    expect(gate.length).toBeGreaterThan(0)
    expect(Object.keys(DENY_REASONS).sort()).toEqual(gate)
    expect(Object.keys(DENY_REASONS)).toEqual(['vault'])
  })
})

describe('only the modules with isolation evidence can be ticked at creation', () => {
  it('the panel constant is the list in gremion-isolation (the panel image cannot read the script, so one test pins the two)', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../infra/host/bin/gremion-isolation'), 'utf8')
    const line = /^PILOT_MODULES="([^"]+)"/m.exec(src)?.[1] ?? ''
    const proven = line.split(/\s+/).filter(Boolean).sort()
    expect(proven.length).toBe(7)
    expect([...PROVEN_MODULES].sort()).toEqual(proven)
  })
  it('handover has isolation evidence but is an opt-in module: the script lists it apart (OPT_IN_MODULES), the create-time set does not name it, and a create that names it is refused', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../infra/host/bin/gremion-isolation'), 'utf8')
    const optIn = (/^OPT_IN_MODULES="([^"]+)"/m.exec(src)?.[1] ?? '').split(/\s+/).filter(Boolean)
    expect(optIn).toEqual(['handover'])
    expect(PROVEN_MODULES.has('handover')).toBe(false)
    expect(Object.keys(CREATE_TIME_CLOSED)).toEqual(['handover'])
    // a crafted request cannot tick it either: the refusal is on the server side of the form, not only a disabled checkbox
    const errors = validateNewCustomer({ ...GOOD, enable: ['calendar', 'handover'], dpia: { calendar: { requiresDpia: false, documentRef: 'TOM-1' }, handover: { requiresDpia: true, documentRef: 'TOM-9' } } })
    expect(errors.enable).toMatch(/handover/)
    expect(errors.enable).toMatch(/nach dem Anlegen/)
    expect(validateNewCustomer({ ...GOOD, enable: ['calendar'], dpia: { calendar: { requiresDpia: false, documentRef: 'TOM-1' } } }).enable).toBeUndefined()
  })
  it('a module outside the set is listed but disabled with a reason, the gate deny reasons keep priority', async () => {
    const rows = ['board', 'calendar', 'elections', 'files', 'handover', 'vault', 'votes'].map((module_key) => ({ module_key, name: module_key.toUpperCase() }))
    const sql = (async () => rows) as never
    const out = await listModuleChoices(sql)
    const by = Object.fromEntries(out.map((m) => [m.id, m.denied]))
    expect(by.board).toBeNull()
    expect(by.calendar).toBeNull()
    expect(by.files).toBeNull()
    expect(by.votes).toBeNull()
    // what the install cannot run is said first, with the reason of the one helper (module-availability.ts)
    // handover runs on this install and has isolation evidence, but it is switched on per customer after creation: it is listed and cannot be ticked at creation
    expect(by.handover).toMatch(/nach dem Anlegen/)
    for (const id of ['elections', 'vault']) expect(by[id]).toBe(`Auf dieser Installation nicht verfügbar: ${moduleUnavailability(id)!.reason}`)
    // the gate's deny list still refuses vault by name for a request that names it
    expect(Object.keys(DENY_REASONS)).toContain('vault')
    expect(out).toHaveLength(rows.length)
  })
})

describe('validateNewCustomer', () => {
  it('a good form has no errors; no module is required (code default: none ticked)', () => {
    expect(validateNewCustomer(GOOD)).toEqual({})
    expect(validateNewCustomer({ ...GOOD, enable: [], dpia: {} })).toEqual({})
  })
  it('vault is refused BY NAME with its reason; board is no longer refused', () => {
    expect(validateNewCustomer({ ...GOOD, enable: ['board'], dpia: { board: { requiresDpia: false, documentRef: 'TOM-4' } } }).enable).toBeUndefined()
    expect(validateNewCustomer({ ...GOOD, enable: ['calendar', 'vault'] }).enable).toMatch(/vault/)
  })
  it('a ticked module without a document reference is a dpia field error (panel-level)', () => {
    const blank = validateNewCustomer({ ...GOOD, enable: ['calendar'], dpia: { calendar: { requiresDpia: false, documentRef: '   ' } } })
    expect(blank.dpia).toMatch(/calendar/)
    const absent = validateNewCustomer({ ...GOOD, enable: ['calendar', 'votes'], dpia: { votes: { requiresDpia: false, documentRef: 'TOM-2' } } })
    expect(absent.dpia).toMatch(/calendar/)
    expect(absent.dpia).not.toMatch(/votes/)
  })
  it('the document reference is capped at 500 characters, like request-verify', () => {
    const at = validateNewCustomer({ ...GOOD, enable: ['calendar'], dpia: { calendar: { requiresDpia: false, documentRef: 'x'.repeat(500) } } })
    expect(at).toEqual({})
    const over = validateNewCustomer({ ...GOOD, enable: ['calendar'], dpia: { calendar: { requiresDpia: false, documentRef: 'x'.repeat(501) } } })
    expect(over.dpia).toMatch(/500/)
  })
  it('H1: the panel text rule is the provisioning text rule (same pattern, same verdict on one corpus; the panel image has no such dependency)', async () => {
    const { isPrintableText, PRINTABLE_TEXT } = await import('../../../../../packages/provisioning/src/printable-text')
    expect(PRINTABLE.source).toBe(PRINTABLE_TEXT.source)
    const corpus = [
      'Rat', 'Stadtrat Süd', 'a'.repeat(80), 'a'.repeat(81), '', '   ', 'a\u0000b', 'a\nb', 'a\tb', 'a\u007fb', 'a\u001fb', 'emoji \u{1F600}',
      'a\u0085b', 'a\u0080b', 'a\u009fb', 'a\u202eb', 'a\u202ab', 'a\u2066b', 'a\u2069b', 'a\u2028b', 'a\u2029b', 'a\ud800b', 'a\udfffb', 'a\ud83dz',
    ]
    for (const v of corpus) {
      const panel = validateNewCustomer({ ...GOOD, brandProduct: v }).brandProduct === undefined
      expect(panel, JSON.stringify(v)).toBe(isPrintableText(v, 80))
    }
    for (const v of ['a\u0085b', 'a\u202eb', 'a\u2028b', 'a\ud800b']) expect(isPrintableText(v, 80), JSON.stringify(v)).toBe(false)
  })
  it('HIGH-2: the reserved slugs are the provisioning list (equal sets, read from its source), refused with German text', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/provisioning/src/slug.ts'), 'utf8')
    const block = /RESERVED_SLUGS[^=]*=\s*new Set\(\[([\s\S]*?)\]\)/.exec(src)?.[1] ?? ''
    const gate = [...block.matchAll(/'([a-z0-9]+)'/g)].map((m) => m[1]!)
    expect(gate.length).toBeGreaterThan(0)
    expect([...RESERVED_SLUGS].sort()).toEqual([...gate].sort())
    for (const slug of gate) expect(validateNewCustomer({ ...GOOD, slug }).slug, slug).toMatch(/reserviert/)
  })
  it('the control panel host is no customer host: the configured name and the default control.<platform> are field errors, another host is not', () => {
    const refuse = reservedHostCheck({ PLATFORM_DOMAIN: 'platform.proof.example', CONTROL_PANEL_HOST: 'Panel.Proof.Example' })
    const errs = (host: string) => validateNewCustomer({ ...GOOD, host }, DENY_REASONS, null, refuse)
    expect(errs('panel.proof.example').host).toMatch(/reserviert/)
    expect(errs('PANEL.proof.example').host).toMatch(/reserviert/)
    expect(errs('control.platform.proof.example').host).toMatch(/reserviert/)
    expect(errs('rat.proof.example').host).toBeUndefined()
    expect(validateNewCustomer({ ...GOOD, host: 'panel.proof.example' })).toEqual({}) // no check passed: unchanged behaviour
    // the opt-in origin names the same host
    expect(reservedHostCheck({ PLATFORM_DOMAIN: 'platform.proof.example', ORIGIN: 'https://panel.proof.example' })('panel.proof.example')).toBe(true)
  })
  it('the reserved labels and the check are the tenancy-core ones (the panel image has no such dependency, so one test pins the two)', async () => {
    const core = await import('../../../../../packages/tenancy-core/src/reserved-hosts')
    expect([...RESERVED_PLATFORM_LABELS]).toEqual([...core.RESERVED_PLATFORM_LABELS])
    const corpus = ['panel.proof.example', 'Panel.Proof.Example.', 'panel.proof.example:443', 'origin.proof.example', 'platform.proof.example', 'www.platform.proof.example', 'control.platform.proof.example', '_dmarc.platform.proof.example', 'rat.proof.example', 'panel.proof.example.evil.example']
    const envs = [
      { PLATFORM_DOMAIN: 'platform.proof.example' },
      { PLATFORM_DOMAIN: 'platform.proof.example', CONTROL_PANEL_HOST: 'panel.proof.example' },
      { PLATFORM_DOMAIN: 'platform.proof.example', CONTROL_PANEL_ORIGIN: 'https://origin.proof.example' },
      { PLATFORM_DOMAIN: 'platform.proof.example', CONTROL_PANEL_HOST: 'Panel.Proof.Example.', CONTROL_PANEL_ORIGIN: 'not an origin' },
    ]
    for (const env of envs) {
      const mine = reservedHostCheck(env)
      const theirs = core.reservedHostCheck(env)
      for (const h of corpus) expect(mine(h), `${JSON.stringify(env)} ${h}`).toBe(theirs(h))
    }
  })
  it('the two differences from the core check are deliberate: the panel reads ORIGIN too, and an unset PLATFORM_DOMAIN does not throw', async () => {
    const core = await import('../../../../../packages/tenancy-core/src/reserved-hosts')
    const env = { PLATFORM_DOMAIN: 'platform.proof.example', ORIGIN: 'https://panel.proof.example' }
    expect(reservedHostCheck(env)('panel.proof.example')).toBe(true) // compose hands the panel its origin as ORIGIN
    expect(core.reservedHostCheck(env)('panel.proof.example')).toBe(false)
    expect(() => core.reservedHostCheck({})).toThrow(/PLATFORM_DOMAIN/)
    expect(reservedHostCheck({})('rat.proof.example')).toBe(false) // the form still answers; request-verify and the registry are the fail-closed ones
  })
  it('MED-2: with a known-module list, an id outside it is an enable error', () => {
    expect(validateNewCustomer({ ...GOOD, enable: ['calendar'], dpia: GOOD.dpia }, DENY_REASONS, ['calendar', 'votes'])).toEqual({})
    expect(validateNewCustomer({ ...GOOD, enable: ['ghost'], dpia: { ghost: { requiresDpia: false, documentRef: 'x' } } }, DENY_REASONS, ['calendar']).enable).toMatch(/ghost/)
  })
  it('LOW-1: the non-ASCII host check sees the raw value (Kelvin sign U+212A lower-cases to k)', () => {
    expect(validateNewCustomer({ ...GOOD, host: 'rat.\u212Aeller.de' }).host).toMatch(/ASCII/)
  })
  it('H1: control characters in bodyName, brandProduct and brandOrgShort are field errors', () => {
    const e = validateNewCustomer({ ...GOOD, bodyName: 'a\u0000b', brandProduct: 'a\nb', brandOrgShort: 'a\u007f' })
    expect(Object.keys(e).sort()).toEqual(['bodyName', 'brandOrgShort', 'brandProduct'])
  })
  it('H1: a non-ASCII host gets its own German message (no punycode in the pilot)', () => {
    expect(validateNewCustomer({ ...GOOD, host: 'rät.müller.de' }).host).toMatch(/ASCII/)
    expect(validateNewCustomer({ ...GOOD, host: 'xn--rt-pka.example' }).host).toBeUndefined()
  })
  it('H2: every enabled module needs an explicit yes/no (null/absent is an error), yes needs a reference', () => {
    const base = { ...GOOD, enable: ['calendar'] }
    expect(validateNewCustomer({ ...base, dpia: { calendar: { requiresDpia: null, documentRef: 'TOM-1' } } }).dpia).toMatch(/calendar/)
    expect(validateNewCustomer({ ...base, dpia: {} }).dpia).toMatch(/calendar/)
    expect(validateNewCustomer({ ...base, dpia: { calendar: { requiresDpia: true, documentRef: '' } } }).dpia).toMatch(/calendar/)
    expect(validateNewCustomer({ ...base, dpia: { calendar: { requiresDpia: false, documentRef: 'TOM-1' } } })).toEqual({})
    expect(validateNewCustomer({ ...base, dpia: { calendar: { requiresDpia: true, documentRef: 'TOM-1' } } })).toEqual({})
  })
  it('bad slug, platform, host, admins, brand are field errors', () => {
    const e = validateNewCustomer({ ...GOOD, slug: 'platform', host: 'nohost', itAdmin: 'x', councilAdmin: 'y', brandProduct: '', brandOrgShort: 'x'.repeat(21) })
    expect(Object.keys(e).sort()).toEqual(['brandOrgShort', 'brandProduct', 'councilAdmin', 'host', 'itAdmin', 'slug'])
  })
})

describe('semester start months (brand.termMonths)', () => {
  const months = (winter: unknown, summer: unknown) => ({ ...GOOD, termWinterMonth: winter as number, termSummerMonth: summer as number })

  it('a form without months stays valid (an older caller); with two different whole months 1-12 it is valid', () => {
    expect(validateNewCustomer(GOOD).termMonths).toBeUndefined()
    expect(validateNewCustomer(months(10, 4))).toEqual({})
    expect(validateNewCustomer(months(3, 9))).toEqual({})
  })
  it('equal, out-of-range, fractional, NaN and one-sided months are a termMonths field error, in German', () => {
    for (const [w, s] of [[4, 4], [0, 4], [10, 13], [10.5, 4], [Number.NaN, 4], [10, Number.NaN], [10, undefined], [undefined, 4], [-1, 4]]) {
      const e = validateNewCustomer(months(w, s))
      expect(e.termMonths, `${w}/${s}`).toMatch(/Semester/)
    }
  })
  it('the panel rule is the provisioning rule (same verdict on one corpus; the panel image has no such dependency)', async () => {
    const { isTermMonths } = await import('../../../../../packages/provisioning/src/term-months')
    const corpus: Array<[unknown, unknown]> = [[10, 4], [4, 10], [1, 12], [12, 1], [4, 4], [0, 4], [10, 13], [10.5, 4], ['10', 4], [10, '4'], [10, null], [-1, 4], [13, 1], [Number.NaN, 4], [Infinity, 4]]
    for (const [w, s] of corpus) {
      const panel = validateNewCustomer(months(w, s)).termMonths === undefined
      expect(panel, `${String(w)}/${String(s)}`).toBe(isTermMonths({ winter: w, summer: s }))
    }
  })
  it('createArgs carries brand.termMonths in the verifier wire shape, and omits it when no months were given', () => {
    expect(createArgs(months(10, 4)).brand).toEqual({ product: 'Rat', orgShort: 'MS', termMonths: { winter: 10, summer: 4 } })
    expect(createArgs(GOOD).brand).toEqual({ product: 'Rat', orgShort: 'MS' })
  })
})

describe('createArgs: the args request-verify accepts', () => {
  it('lower-cases the identities, sorts and dedupes the modules, carries brand and the DPIA decisions, and no host path', () => {
    const a = createArgs(GOOD)
    expect(a).toEqual({
      slug: 'proof-z',
      host: 'rat.proof.example',
      itAdmin: 'it@proof.example',
      councilAdmin: 'rat@proof.example',
      bodyName: 'Stadtrat',
      brand: { product: 'Rat', orgShort: 'MS' },
      enable: ['calendar', 'votes'],
      dpia: {
        calendar: { requires_dpia: true, reason_codes: ['operator_decision'], document_ref: 'TOM-1' },
        votes: { requires_dpia: false, reason_codes: ['operator_decision'], document_ref: 'TOM-2' },
      },
    })
    expect(JSON.stringify(a)).not.toMatch(/configFile|\/opt\/|tenant-config/)
  })
  it('with no module ticked: enable [] and dpia {} (the module-OFF default)', () => {
    const a = createArgs({ ...GOOD, enable: [], dpia: {}, bodyName: '' })
    expect(a.enable).toEqual([])
    expect(a.dpia).toEqual({})
    expect('bodyName' in a).toBe(false)
  })
})

/** A recording stand-in for the postgres tagged template: returns the query's values. */
function fakeSql(result: unknown, fail?: unknown) {
  const calls: { text: string; values: unknown[] }[] = []
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: strings.join('?'), values })
      return fail ? Promise.reject(fail) : Promise.resolve(result)
    },
    { json: (v: unknown) => ({ json: v }) },
  )
  return { sql: sql as never, calls }
}

describe('submitCreate (A3/A4 at unit level): ONE call of plt.submit_provisioning_request, as the panel role', () => {
  it('passes kind create, the slug, the normalised args, the form key, the operator and the evidence; no reason, no host actor', async () => {
    const f = fakeSql([{ id: 'req-1' }])
    await expect(submitCreate(f.sql, GOOD, OP, KEY, EVIDENCE)).resolves.toBe('req-1')
    expect(f.calls).toHaveLength(1)
    const c = f.calls[0]!
    expect(c.text).toContain('plt.submit_provisioning_request(')
    expect(c.text).not.toMatch(/INSERT|UPDATE|DELETE/i)
    expect(c.values).toContain('proof-z')
    expect(c.values).toContain(KEY)
    expect(c.values).toContain(OP)
    expect(c.values).toContain('loa2')
    expect(c.values).toContain(EVIDENCE.token)
    expect((c.values.find((v) => (v as { json?: unknown })?.json) as { json: unknown }).json).toEqual(createArgs(GOOD))
  })
  it('TRD-092: the same statement writes the vendor-access record (oac.record_access) with who, what and why', async () => {
    const f = fakeSql([{ id: 'req-1' }])
    await submitCreate(f.sql, GOOD, OP, KEY, EVIDENCE)
    expect(f.calls).toHaveLength(1)
    const c = f.calls[0]!
    expect(c.text).toContain('oac.record_access(')
    expect(c.values).toContain('panel_request')
    expect(c.values.filter((v) => v === OP)).toHaveLength(2) // the request's operator and the record's actor
    expect(c.values.some((v) => typeof v === 'string' && v.includes('Mandant anlegen für proof-z'))).toBe(true)
    // the signed evidence token is in the request only, never in the record's words
    expect(c.values.filter((v) => typeof v === 'string' && v.includes(EVIDENCE.token))).toHaveLength(1)
  })
  it('a non-uuid operator or key never reaches the database', async () => {
    const f = fakeSql([{ id: 'x' }])
    await expect(submitCreate(f.sql, GOOD, 'not-a-uuid', KEY, EVIDENCE)).rejects.toBeInstanceOf(SubmitRefused)
    await expect(submitCreate(f.sql, GOOD, OP, 'nope', EVIDENCE)).rejects.toBeInstanceOf(SubmitRefused)
    expect(f.calls).toHaveLength(0)
  })
  it('a database refusal becomes a German message with the right status', async () => {
    for (const [code, status] of [['28000', 403], ['42501', 403], ['23505', 409], ['22023', 400], ['XX000', 503]] as const) {
      const f = fakeSql(null, Object.assign(new Error('db'), { code }))
      const err = await submitCreate(f.sql, GOOD, OP, KEY, EVIDENCE).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(SubmitRefused)
      expect((err as SubmitRefused).status).toBe(status)
    }
    expect(submitRefusal(null).status).toBe(503)
  })
  it('an unclassified database error is logged by name and SQLSTATE once, never its message (the 503 sends the operator to the log)', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      submitRefusal(Object.assign(new Error('value too long for rat@proof.example'), { code: '53100', name: 'PostgresError' }))
      expect(spy).toHaveBeenCalledTimes(1)
      const line = String(spy.mock.calls[0]![0])
      expect(line).toContain('PostgresError')
      expect(line).toContain('53100')
      expect(line).not.toContain('proof.example')
      expect(line).not.toContain('value too long')
    } finally {
      spy.mockRestore()
    }
  })
  it('a refusal the operator can act on is not logged as a failure', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const code of ['28000', '42501', '23505', '22023']) submitRefusal(Object.assign(new Error('x'), { code }))
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

// The host's own verifier, loaded at run time from the package source: the panel image has no such dependency and its
// type check must not follow the package's .ts import specifiers.
const PKG_REQUESTS = join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/provisioning/src/requests.ts')
const { verifyRequestArgs } = (await import(/* @vite-ignore */ PKG_REQUESTS)) as {
  verifyRequestArgs: (
    e: { kind: string; customerSlug: string; args: unknown; operatorId: string },
    ctx: { catalogueIds: string[]; disabledIds: string[]; structureContext: () => unknown },
  ) => { verdict: string; reason?: string; args?: unknown }
}

describe('createArgs: the committees of a new customer', () => {
  const structure = {
    start: null,
    units: [
      { name: 'Stadtrat', kind: 'council', parent: null, room: true },
      { name: 'Bau', kind: 'committee', parent: 0, visibility: 'committee_only' },
    ],
    offices: [{ unit: 1, title: 'Leitung', by: 'election' }],
  }

  it('without them the args are, byte for byte, those of a create without the field', () => {
    expect(JSON.stringify(createArgs(GOOD))).toBe(
      '{"slug":"proof-z","host":"rat.proof.example","itAdmin":"it@proof.example","councilAdmin":"rat@proof.example",' +
        '"brand":{"product":"Rat","orgShort":"MS"},"enable":["calendar","votes"],' +
        '"dpia":{"calendar":{"requires_dpia":true,"reason_codes":["operator_decision"],"document_ref":"TOM-1"},' +
        '"votes":{"requires_dpia":false,"reason_codes":["operator_decision"],"document_ref":"TOM-2"}},"bodyName":"Stadtrat"}',
    )
  })

  it('with them they travel as the field structure, which the host verifier accepts', () => {
    const args = createArgs({ ...GOOD, enable: ['messaging'], dpia: {}, structure })
    expect(args.structure).toEqual(structure)
    const verdict = verifyRequestArgs(
      { kind: 'create', customerSlug: GOOD.slug, args, operatorId: OP },
      { catalogueIds: ['messaging'], disabledIds: [], structureContext: () => ({ kinds: DEFAULT_STRUCTURE_KINDS, messaging: true, files: false }) },
    )
    expect(verdict).toMatchObject({ verdict: 'ok', args: { bodyName: 'Stadtrat', structure: { start: null, offices: structure.offices } } })
  })
})

describe('jsonbTextBytes: the size as the database counts it', () => {
  it('counts the space PostgreSQL prints after every colon and comma, and bytes, not characters', () => {
    const value = { a: 1, b: [true, null, 'ü "x"'], c: {}, d: [] }
    expect(jsonbTextBytes(value)).toBe(Buffer.byteLength('{"a": 1, "b": [true, null, "ü \\"x\\""], "c": {}, "d": []}', 'utf8'))
  })
  it('is held against the cap of the database migration', () => {
    const sql = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/tenant-store/src/lifecycle/platform-migrations/0010_plt_request_payload.sql'), 'utf8')
    expect(sql).toContain(`ELSE ${MAX_ARGS_BYTES} END)`)
  })
  it('leaves out what JSON leaves out', () => {
    expect(jsonbTextBytes({ a: undefined, b: 2 })).toBe('{"b": 2}'.length)
  })
})
