// TASK-043d-1 TDD 7: the request-kind registry and the per-kind args checks
// the container's request-verify runs before the executor runs anything. The
// create args reuse validateCreate (slug, host, the two administrators, the
// enable list against the catalogue and the deny set); a kind without a
// handler is refused naming its owner; args.slug must be the request's slug.
import { describe, expect, it } from 'vitest'
import {
  checkStructure,
  DEFAULT_STRUCTURE_KINDS,
  HANDLED_KINDS,
  KIND_OWNER,
  REQUEST_KINDS,
  modulesToEnable,
  verifyRequestArgs,
  verifyEnableLoaded,
  type RequestEnvelope,
  type VerifyContext,
} from '../src/index.ts'

const OPERATOR = '5b8e0a52-2f9f-4b46-9e3a-0b5c7f1a2d33'
const CATALOGUE = ['board', 'calendar', 'content', 'finance', 'publishing', 'vault', 'votes']
const DISABLED = ['content', 'finance', 'vault']

const createArgs = (over: Record<string, unknown> = {}) => ({
  slug: 'musterstadt',
  host: 'rat.musterstadt.example',
  itAdmin: 'IT@Musterstadt.example',
  councilAdmin: 'rat@musterstadt.example',
  bodyName: 'Stadtrat',
  brand: { product: 'Ratsportal', orgShort: 'MS' },
  enable: ['votes', 'calendar', 'votes'],
  ...over,
})
const env = (over: Partial<RequestEnvelope> = {}): RequestEnvelope => ({ kind: 'create', customerSlug: 'musterstadt', args: createArgs(), operatorId: OPERATOR, ...over })
const verify = (e: RequestEnvelope) => verifyRequestArgs(e, { catalogueIds: CATALOGUE, disabledIds: DISABLED })

describe('the request kinds', () => {
  it('every kind of the DB CHECK is known; create + the TASK-031 kinds have a handler; reserved kinds name their owner', () => {
    expect([...REQUEST_KINDS].sort()).toEqual(
      ['create', 'disable_module', 'enable_module', 'import_isolation', 'import_members', 'reconcile', 'record_dpia', 'resume', 'seed_vertical', 'suspend'].sort(),
    )
    expect([...HANDLED_KINDS].sort()).toEqual(['create', 'disable_module', 'enable_module', 'import_members', 'reconcile', 'record_dpia', 'resume', 'seed_vertical', 'suspend'].sort())
    expect(KIND_OWNER.import_members).toBe('TASK-031')
    expect(KIND_OWNER.seed_vertical).toBe('TASK-031')
        expect(KIND_OWNER.import_isolation).toBe('TASK-044')
  })

  it.each([
    ['import_isolation', 'no handler (TASK-044)'],
  ])('%s is refused: %s', (kind, reason) => {
    expect(verify(env({ kind, args: {} }))).toEqual({ verdict: 'refused', reason })
  })

  it('an unknown kind is refused by name', () => {
    expect(verify(env({ kind: 'drop_everything' }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown request kind drop_everything/) })
  })
})

describe('create args', () => {
  it('valid: normalised (emails lower-cased, enable sorted and unique, brand kept)', () => {
    const r = verify(env())
    expect(r).toEqual({
      verdict: 'ok',
      args: {
        slug: 'musterstadt',
        host: 'rat.musterstadt.example',
        itAdmin: 'it@musterstadt.example',
        councilAdmin: 'rat@musterstadt.example',
        bodyName: 'Stadtrat',
        brand: { product: 'Ratsportal', orgShort: 'MS' },
        enable: ['calendar', 'votes'],
        dpia: {},
      },
    })
  })

  it.each([
    ['vault', /vault cannot be enabled: the password vault stays off/],
    ['nosuchmodule', /not in the catalogue/],
    ['finance', /finance is disabled in this build \(modules\/disabled\.json\)/],
  ])('enable %s is refused by name', (id, why) => {
    expect(verify(env({ args: createArgs({ enable: ['calendar', id] }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(why) })
  })

  it('a create naming a reserved host (the control panel host) is refused; another host and an absent check still verify', () => {
    const PANEL = 'panel.musterstadt.example'
    const isReservedHost = (h: string) => h === PANEL
    const guarded = (e: RequestEnvelope) => verifyRequestArgs(e, { catalogueIds: CATALOGUE, disabledIds: DISABLED, isReservedHost })
    expect(guarded(env({ args: createArgs({ host: PANEL }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/host .* control panel/) })
    expect(guarded(env())).toMatchObject({ verdict: 'ok' })
    expect(verify(env({ args: createArgs({ host: PANEL }) }))).toMatchObject({ verdict: 'ok' })
  })

  it('a bad host, a missing administrator, a host path in the args or an unknown field are refused', () => {
    expect(verify(env({ args: createArgs({ host: 'Rat.Example' }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/host/) })
    expect(verify(env({ args: createArgs({ councilAdmin: 'not-an-address' }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/admin email/) })
    expect(verify(env({ args: createArgs({ configFile: '/etc/shadow' }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown field configFile/) })
    expect(verify(env({ args: createArgs({ brand: { product: '', orgShort: 'MS' } }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/brand\.product/) })
    expect(verify(env({ args: createArgs({ brand: { product: 'X', orgShort: 'MS', logo: 'x' } }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown field brand\.logo/) })
  })

  it('brand.termMonths is OPTIONAL: an older stored create without it still verifies and normalises to a brand with no months', () => {
    const r = verify(env({ args: createArgs({ brand: { product: 'Ratsportal', orgShort: 'MS' } }) }))
    expect(r).toMatchObject({ verdict: 'ok', args: { brand: { product: 'Ratsportal', orgShort: 'MS' } } })
    expect('termMonths' in (r as { args: { brand: object } }).args.brand).toBe(false)
  })

  it('brand.termMonths: two different integer months 1-12 are carried; the normalised shape has exactly those two keys', () => {
    const r = verify(env({ args: createArgs({ brand: { product: 'Ratsportal', orgShort: 'MS', termMonths: { winter: 10, summer: 4 } } }) }))
    expect(r).toMatchObject({ verdict: 'ok', args: { brand: { product: 'Ratsportal', orgShort: 'MS', termMonths: { winter: 10, summer: 4 } } } })
    expect(verify(env({ args: createArgs({ brand: { product: 'X', orgShort: 'MS', termMonths: { winter: 3, summer: 9 } } }) }))).toMatchObject({ verdict: 'ok', args: { brand: { termMonths: { winter: 3, summer: 9 } } } })
  })

  it.each([
    ['equal months', { winter: 4, summer: 4 }],
    ['month 0', { winter: 0, summer: 4 }],
    ['month 13', { winter: 10, summer: 13 }],
    ['a fraction', { winter: 10.5, summer: 4 }],
    ['strings', { winter: '10', summer: '4' }],
    ['only one month', { winter: 10 }],
    ['a null', null],
    ['an array', [10, 4]],
    ['an extra key', { winter: 10, summer: 4, label: 'WiSe 99/00' }],
  ])('brand.termMonths with %s is refused', (_name, termMonths) => {
    expect(verify(env({ args: createArgs({ brand: { product: 'X', orgShort: 'MS', termMonths } }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/brand\.termMonths must be/) })
  })

  it('args.slug must be the request slug', () => {
    expect(verify(env({ customerSlug: 'anderstadt' }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/args\.slug musterstadt is not the request's slug anderstadt/) })
  })

  it('a non-uuid operator is refused', () => {
    expect(verify(env({ operatorId: 'root' }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/operator id/) })
  })

  it('C13: optional DPIA decisions per enabled module, carried to CreateSpec.dpia; a decision for a module not enabled, or a malformed one, is refused', () => {
    const dpia = { votes: { requires_dpia: false, reason_codes: ['no_special_category'], document_ref: 'TOM-3' } }
    // translated ONCE, here, to the library's DpiaSpec (what --dpia-json carries)
    expect(verify(env({ args: createArgs({ dpia }) }))).toMatchObject({
      verdict: 'ok',
      args: { dpia: { votes: { requiresDpia: 'no', reasonCodes: ['no_special_category'], documentRef: 'TOM-3' } } },
    })
    expect(verify(env({ args: createArgs({ dpia: { votes: { ...dpia.votes, requires_dpia: true } } }) }))).toMatchObject({ verdict: 'ok', args: { dpia: { votes: { requiresDpia: 'yes' } } } })
    expect(verify(env({ args: createArgs({ dpia: { votes: { ...dpia.votes, document_ref: null } } }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/dpia\.votes\.document_ref is required/) })
    expect(verify(env({ args: createArgs({ dpia: { votes: { ...dpia.votes, reason_codes: [] } } }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/dpia\.votes\.reason_codes/) })
    expect(verify(env({ args: createArgs({ dpia: { publishing: dpia.votes } }) }))).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/dpia names publishing, which is not enabled/) })
    expect(verify(env({ args: createArgs({ dpia: { votes: { requires_dpia: 'no', reason_codes: ['x_y'], document_ref: 'TOM-3' } } }) }))).toMatchObject({
      verdict: 'refused',
      reason: expect.stringMatching(/dpia\.votes\.requires_dpia/),
    })
    expect(verify(env({ args: createArgs({ dpia: { votes: { requires_dpia: true, reason_codes: ['Bad Code'], document_ref: 'DSFA-1' } } }) }))).toMatchObject({
      verdict: 'refused',
      reason: expect.stringMatching(/dpia\.votes\.reason_codes/),
    })
  })
})

describe('a create with a structure', () => {
  const asked: Array<{ structure: unknown; enable: readonly string[] }> = []
  const context: NonNullable<VerifyContext['structureContext']> = (structure, enable) => {
    asked.push({ structure, enable })
    if ((structure as { start?: unknown }).start === 'nowhere') return null
    return { kinds: DEFAULT_STRUCTURE_KINDS, messaging: enable.includes('messaging'), files: enable.includes('files') }
  }
  const catalogue = [...CATALOGUE, 'files', 'messaging']
  const verifyTree = (args: Record<string, unknown>) => verifyRequestArgs(env({ args: createArgs(args) }), { catalogueIds: catalogue, disabledIds: DISABLED, structureContext: context })
  const tree = (over: Record<string, unknown> = {}) => ({
    start: null,
    units: [
      { name: 'Stadtrat', kind: 'council', parent: null },
      { name: '  Haupt\u0061\u0308mter   und  Finanzen ', kind: 'committee', parent: 0 },
    ],
    offices: [{ unit: 1, title: ' Vorsitz ', by: 'election' }],
    ...over,
  })

  it('without one (absent or null) the verified args are, byte for byte, those of a create that knows no structure', () => {
    const today =
      '{"slug":"musterstadt","host":"rat.musterstadt.example","itAdmin":"it@musterstadt.example","councilAdmin":"rat@musterstadt.example","bodyName":"Stadtrat","brand":{"product":"Ratsportal","orgShort":"MS"},"enable":["calendar","votes"],"dpia":{}}'
    for (const over of [{}, { structure: null }, { structure: undefined }]) {
      const r = verifyTree(over)
      expect(r.verdict).toBe('ok')
      expect(JSON.stringify((r as { args: unknown }).args)).toBe(today)
    }
  })

  it('is carried in its normal form, bodyName is the top unit, and what is carried passes the same rules unchanged', () => {
    asked.length = 0
    const r = verifyTree({ structure: tree(), bodyName: '  Stadtrat ' })
    expect(r.verdict).toBe('ok')
    const args = (r as { args: { bodyName: string; structure: unknown } }).args
    expect(args.bodyName).toBe('Stadtrat')
    expect(args.structure).toMatchObject({
      start: null,
      units: [
        { name: 'Stadtrat', kind: 'council', parent: null, visibility: 'all_members', room: false, folder: false },
        { name: 'Haupt\u00e4mter und Finanzen', kind: 'committee', parent: 0, authority: 'deciding', childTerm: null, kindLabel: null },
      ],
      offices: [{ unit: 1, title: 'Vorsitz', by: 'election' }],
    })
    // the container checks the file it is given once more: what it gets has to pass, and to stay as it is
    const sent = JSON.parse(JSON.stringify(args.structure)) as unknown
    expect(checkStructure(sent, { kinds: DEFAULT_STRUCTURE_KINDS, messaging: false, files: false })).toEqual({ ok: true, structure: sent })
    // the context is asked with the request's own structure and the checked enable list
    expect(asked).toEqual([{ structure: tree(), enable: ['calendar', 'votes'] }])
  })

  it('a bodyName written with other spaces than the top unit is carried as the name of the top unit', () => {
    const units = [{ name: 'Rat der  Stadt', kind: 'council', parent: null }]
    const r = verifyTree({ structure: tree({ units, offices: [] }), bodyName: 'Rat  der Stadt' })
    // phase A creates the first body from bodyName, so it gets the spelling the structure step looks for
    expect(r).toMatchObject({ verdict: 'ok', args: { bodyName: 'Rat der Stadt', structure: { units: [{ name: 'Rat der Stadt' }] } } })
  })

  it('a room needs chat and a folder needs files among the modules of this request', () => {
    const units = [{ name: 'Stadtrat', kind: 'council', parent: null, room: true, folder: true }]
    const structure = tree({ units, offices: [] })
    expect(verifyTree({ structure })).toEqual({
      verdict: 'refused',
      reason: 'structure refused (positions count from 0): unit 0 room_without_chat; unit 0 folder_without_files',
    })
    expect(verifyTree({ structure, enable: ['files', 'messaging'] })).toMatchObject({ verdict: 'ok', args: { structure: { units: [{ room: true, folder: true }] } } })
  })

  it('a tree that breaks a rule is refused by code and position, never by name', () => {
    const units = [
      { name: 'Stadtrat', kind: 'council', parent: null },
      { name: 'Bauamt', kind: 'committee', parent: 0 },
      { name: 'bauamt', kind: 'committee', parent: 0 },
    ]
    const r = verifyTree({ structure: tree({ units, offices: [{ unit: 1, title: '-Leitung', by: 'election' }] }) })
    expect(r).toEqual({ verdict: 'refused', reason: 'structure refused (positions count from 0): unit 2 name_twice; office 0 title_dash' })
    expect(verifyTree({ structure: tree({ units: [] }) })).toEqual({ verdict: 'refused', reason: 'structure refused (positions count from 0): unit_count' })
    expect(verifyTree({ structure: 'Stadtrat' })).toEqual({ verdict: 'refused', reason: 'structure refused (positions count from 0): shape' })
  })

  it.each([
    ['absent', undefined],
    ['null', null],
    ['another one', 'Gemeinderat'],
    ['another spelling', 'STADTRAT'],
  ])('bodyName %s is refused: it names the first body, which is the top unit', (_name, bodyName) => {
    expect(verifyTree({ structure: tree(), bodyName })).toEqual({ verdict: 'refused', reason: 'bodyName must be the name of the top unit of the structure' })
  })

  it('an unknown starting point is refused, and so is a structure where nothing can check it', () => {
    expect(verifyTree({ structure: tree({ start: 'nowhere' }) })).toEqual({ verdict: 'refused', reason: 'structure refused: this build holds no starting point of that id' })
    expect(verify(env({ args: createArgs({ structure: tree() }) }))).toEqual({ verdict: 'refused', reason: 'structure cannot be checked here' })
  })

  it('a create that is refused for something else is refused for that, without asking for the structure context', () => {
    asked.length = 0
    expect(verifyTree({ structure: tree(), enable: ['nosuchmodule'] })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/not in the catalogue/) })
    expect(asked).toEqual([])
  })
})

describe('verifyEnableLoaded', () => {
  it('names the modules init loaded no version for, and passes an empty list without asking', async () => {
    let asked = 0
    const unloaded = async (ids: readonly string[]) => {
      asked++
      return ids.filter((i) => i === 'calendar')
    }
    expect(await verifyEnableLoaded(['calendar', 'votes'], unloaded)).toMatch(/calendar/)
    expect(await verifyEnableLoaded(['votes'], unloaded)).toBeNull()
    expect(await verifyEnableLoaded([], unloaded)).toBeNull()
    expect(asked).toBe(2)
  })
})

// TASK-031: the member import and the vertical seed are request kinds. The
// list rides in the request (platform 0010 raises its cap and purges it on
// any final state); the container reads it from STDIN.
describe('import_members args (TASK-031)', () => {
  const SHA = 'a'.repeat(64)
  const imp = (args: Record<string, unknown>) => verify(env({ kind: 'import_members', args }))
  const validate = { slug: 'musterstadt', phase: 'validate', vertical: 'demo', csv: 'name,email,body\nA B,a@x.example,Rat\n' }

  it('a validate is accepted and normalised', () => {
    expect(imp(validate)).toEqual({ verdict: 'ok', args: validate })
  })
  it('an apply must name the validated sha256; a validate must not carry one', () => {
    expect(imp({ ...validate, phase: 'apply' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/names the sha256/) })
    expect(imp({ ...validate, phase: 'apply', expectSha256: 'XYZ' })).toMatchObject({ verdict: 'refused' })
    expect(imp({ ...validate, phase: 'apply', expectSha256: SHA })).toEqual({ verdict: 'ok', args: { ...validate, phase: 'apply', expectSha256: SHA } })
    expect(imp({ ...validate, expectSha256: SHA })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/validate carries no expectSha256/) })
  })
  it('refuses another customer, an unknown field, a path-like vertical, an empty or oversized list', () => {
    expect(imp({ ...validate, slug: 'other' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/not the request's slug/) })
    expect(imp({ ...validate, members: [] })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown field members/) })
    expect(imp({ ...validate, vertical: '../x' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/vertical id/) })
    expect(imp({ ...validate, csv: '  ' })).toMatchObject({ verdict: 'refused' })
    expect(imp({ ...validate, csv: 'x'.repeat(1_048_577) })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/exceeds/) })
    expect(imp({ ...validate, phase: 'wipe' })).toMatchObject({ verdict: 'refused' })
  })
})

describe('seed_vertical args (TASK-031)', () => {
  const seed = (args: Record<string, unknown>) => verify(env({ kind: 'seed_vertical', args }))
  it('accepts a vertical id for the request customer only', () => {
    expect(seed({ slug: 'musterstadt', vertical: 'demo' })).toEqual({ verdict: 'ok', args: { slug: 'musterstadt', vertical: 'demo' } })
    expect(seed({ slug: 'other', vertical: 'demo' })).toMatchObject({ verdict: 'refused' })
    expect(seed({ slug: 'musterstadt', vertical: 'Demo!' })).toMatchObject({ verdict: 'refused' })
    expect(seed({ slug: 'musterstadt', vertical: 'demo', force: true })).toMatchObject({ verdict: 'refused' })
  })
})

describe('suspend and resume args (TRD-044)', () => {
  it.each(['suspend', 'resume'])('%s: the request customer only, nothing else', (kind) => {
    const v = (args: unknown, slug = 'musterstadt') => verify(env({ kind, customerSlug: slug, args }))
    expect(v({ slug: 'musterstadt' })).toEqual({ verdict: 'ok', args: { slug: 'musterstadt' } })
    expect(v({ slug: 'other' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/not the request's slug/) })
    expect(v({})).toMatchObject({ verdict: 'refused' })
    expect(v(null)).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/must be an object/) })
    expect(v([])).toMatchObject({ verdict: 'refused' })
    expect(v({ slug: 'musterstadt', wipe: true })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown field wipe/) })
  })
  it('KIND_OWNER names TRD-044', () => {
    expect(KIND_OWNER.suspend).toBe('TRD-044')
    expect(KIND_OWNER.resume).toBe('TRD-044')
  })
})

// TRD-044 remainder: the module and reconcile kinds.
describe('enable_module / disable_module / record_dpia / reconcile args (TRD-044)', () => {
  const v = (kind: string, args: unknown, slug = 'musterstadt') => verify(env({ kind, customerSlug: slug, args }))
  const dpia = { requires_dpia: false, reason_codes: ['operator_decision'], document_ref: 'TOM-3' }

  it('enable_module: slug + module, the DPIA decision optional (recorded or carried), normalised to the library DpiaSpec', () => {
    expect(v('enable_module', { slug: 'musterstadt', module: 'votes' })).toEqual({ verdict: 'ok', args: { slug: 'musterstadt', module: 'votes', dpia: null, actorKind: 'operator' } })
    expect(v('enable_module', { slug: 'musterstadt', module: 'votes', dpia })).toEqual({
      verdict: 'ok',
      args: { slug: 'musterstadt', module: 'votes', dpia: { requiresDpia: 'no', reasonCodes: ['operator_decision'], documentRef: 'TOM-3' }, actorKind: 'operator' },
    })
    expect(v('enable_module', { slug: 'musterstadt', module: 'votes', dpia: { ...dpia, document_ref: '  ' } })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/document_ref is required/) })
    expect(v('enable_module', { slug: 'musterstadt', module: 'votes', dpia: { ...dpia, requires_dpia: 'yes' } })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/requires_dpia/) })
  })

  it.each(['enable_module', 'disable_module'])('%s: the module must be in the catalogue, not in disabled.json, and enable not on the deny list', (kind) => {
    expect(v(kind, { slug: 'musterstadt', module: 'nosuchmodule' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/not in the catalogue/) })
    // an enable is refused for a module in disabled.json; a disable is not (a build that stops shipping a module must still be able to disable it for a customer)
    const refusedAsDisabled = { verdict: 'refused', reason: expect.stringMatching(/finance is disabled in this build \(modules\/disabled\.json\)/) }
    const acceptedAsDisabling = { verdict: 'ok', args: { slug: 'musterstadt', module: 'finance', actorKind: 'operator' } }
    expect(v(kind, { slug: 'musterstadt', module: 'finance' })).toMatchObject(kind === 'enable_module' ? refusedAsDisabled : acceptedAsDisabling)
    expect(v(kind, { slug: 'musterstadt', module: 'Votes' })).toMatchObject({ verdict: 'refused' })
    expect(v(kind, { slug: 'musterstadt' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/module/) })
    expect(v(kind, { slug: 'other', module: 'votes' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/not the request's slug/) })
    expect(v(kind, { slug: 'musterstadt', module: 'votes', force: true })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown field force/) })
    expect(v(kind, null)).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/must be an object/) })
  })

  it('disable_module and record_dpia accept a module that modules/disabled.json now lists (a build that stops shipping a module must still export and drop it); enable_module does not', () => {
    expect(v('disable_module', { slug: 'musterstadt', module: 'finance' })).toEqual({ verdict: 'ok', args: { slug: 'musterstadt', module: 'finance', actorKind: 'operator' } })
    expect(v('record_dpia', { slug: 'musterstadt', module: 'finance', requiresDpia: true, documentRef: 'TOM-3' })).toMatchObject({ verdict: 'ok' })
    expect(v('enable_module', { slug: 'musterstadt', module: 'finance' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/disabled in this build/) })
    // the catalogue still bounds the id
    expect(v('disable_module', { slug: 'musterstadt', module: 'nosuchmodule' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/not in the catalogue/) })
  })

  it('enable_module accepts board and refuses vault by name; disable_module carries no dpia', () => {
    expect(v('enable_module', { slug: 'musterstadt', module: 'board' })).toMatchObject({ verdict: 'ok', args: { slug: 'musterstadt', module: 'board', actorKind: 'operator' } })
    expect(v('enable_module', { slug: 'musterstadt', module: 'vault' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/vault cannot be enabled/) })
    expect(v('disable_module', { slug: 'musterstadt', module: 'votes' })).toEqual({ verdict: 'ok', args: { slug: 'musterstadt', module: 'votes', actorKind: 'operator' } })
    expect(v('disable_module', { slug: 'musterstadt', module: 'votes', dpia })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown field dpia/) })
  })

  it('record_dpia: an explicit boolean and a document reference are both required', () => {
    const ok = { slug: 'musterstadt', module: 'votes', requiresDpia: true, documentRef: 'TOM-9' }
    expect(v('record_dpia', ok)).toEqual({
      verdict: 'ok',
      args: { slug: 'musterstadt', module: 'votes', requiresDpia: 'yes', reasonCodes: ['operator_decision'], documentRef: 'TOM-9' },
    })
    expect(v('record_dpia', { ...ok, requiresDpia: false })).toMatchObject({ verdict: 'ok', args: { requiresDpia: 'no' } })
    expect(v('record_dpia', { ...ok, requiresDpia: undefined })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/requiresDpia must be true or false/) })
    expect(v('record_dpia', { ...ok, requiresDpia: 'yes' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/requiresDpia/) })
    expect(v('record_dpia', { ...ok, documentRef: '' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/documentRef/) })
    expect(v('record_dpia', { ...ok, documentRef: undefined })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/documentRef/) })
    expect(v('record_dpia', { ...ok, documentRef: 'x'.repeat(501) })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/documentRef/) })
    expect(v('record_dpia', { ...ok, documentRef: 'a\u0000b' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/documentRef/) })
    expect(v('record_dpia', { ...ok, documentRef: '--operator x' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/documentRef must not start with a dash/) })
    expect(v('record_dpia', { ...ok, module: 'nosuchmodule' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/not in the catalogue/) })
    expect(v('record_dpia', { ...ok, reasonCodes: ['x'] })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown field reasonCodes/) })
  })

  it('reconcile: slug + a strict boolean apply', () => {
    expect(v('reconcile', { slug: 'musterstadt', apply: false })).toEqual({ verdict: 'ok', args: { slug: 'musterstadt', apply: false } })
    expect(v('reconcile', { slug: 'musterstadt', apply: true })).toEqual({ verdict: 'ok', args: { slug: 'musterstadt', apply: true } })
    expect(v('reconcile', { slug: 'musterstadt' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/apply must be true or false/) })
    expect(v('reconcile', { slug: 'musterstadt', apply: 'true' })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/apply must be true or false/) })
    expect(v('reconcile', { slug: 'musterstadt', apply: true, all: true })).toMatchObject({ verdict: 'refused', reason: expect.stringMatching(/unknown field all/) })
    expect(v('reconcile', { slug: 'other', apply: true })).toMatchObject({ verdict: 'refused' })
  })

  it('modulesToEnable names the module an enable_module (and a create) will enable, for the loaded-version check', () => {
    const a = v('enable_module', { slug: 'musterstadt', module: 'votes' })
    if (a.verdict !== 'ok') throw new Error('x')
    expect(modulesToEnable(a.args)).toEqual(['votes'])
    const d = v('disable_module', { slug: 'musterstadt', module: 'votes' })
    if (d.verdict !== 'ok') throw new Error('x')
    expect(modulesToEnable(d.args)).toEqual([])
  })
})
