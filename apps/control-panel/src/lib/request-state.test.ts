// What the customer page says about the NEWEST request: the executor's real
// states (plt.provisioning_request.state; "verifying" is running with no
// evidence_verified_at yet), the current step and the failure in German.
// Fixtures are the strings infra/host/bin/gremion-executor (run_request) and
// request-verify really write: step names claim, verify, dispatch, create,
// phase-a, mail, record-step, phase-b, router, activate; outcomes
// "verify: ...", "<kind> <slug>: failed in <step> (exit N); ...",
// "refused: <reason>", "no handler for <kind>".
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeRequest, EXECUTOR_STEP_LABEL } from './request-state'

const base = { kind: 'create', state: 'queued', evidenceVerifiedAt: null as string | null, outcome: null as string | null, lastStep: null as string | null }
const FAILED = (step: string, n = 4) => `create proof-z: failed in ${step} (exit ${n}); a new request resumes from the ledger`

describe('describeRequest: active states', () => {
  it('queued is active and not retryable', () => {
    const d = describeRequest(base)
    expect(d).toMatchObject({ phase: 'queued', active: true, retryable: false })
    expect(d.label).toMatch(/Warteschlange/)
  })
  it('running before the evidence is verified is "verifying"', () => {
    expect(describeRequest({ ...base, state: 'running' })).toMatchObject({ phase: 'verifying', active: true, retryable: false })
  })
  it('running after verification shows the executor step in words', () => {
    const d = describeRequest({ ...base, state: 'running', evidenceVerifiedAt: '2026-10-27T10:00:00Z', lastStep: 'phase-a' })
    expect(d).toMatchObject({ phase: 'running', active: true, retryable: false, step: 'phase-a' })
    expect(d.text).toContain(EXECUTOR_STEP_LABEL['phase-a'])
  })
  it.each(['claim', 'verify', 'create', 'phase-a', 'mail', 'record-step', 'phase-b', 'router', 'activate'])('step %s has a German label', (s) => {
    expect(EXECUTOR_STEP_LABEL[s]).toBeTruthy()
    expect(describeRequest({ ...base, state: 'running', evidenceVerifiedAt: 'x', lastStep: s }).text).toContain(EXECUTOR_STEP_LABEL[s]!)
  })
  it('an unknown step is shown raw (as text), none is tolerated', () => {
    expect(describeRequest({ ...base, state: 'running', evidenceVerifiedAt: 'x', lastStep: 'weird-step' }).text).toContain('weird-step')
    expect(describeRequest({ ...base, state: 'running', evidenceVerifiedAt: 'x' }).phase).toBe('running')
  })
})

describe('describeRequest: the new user management at the end of a creation', () => {
  const NOTE = 'the new user management is not complete (step roster did not finish); repeat with: gremion-tenant adopt-kernel-roster proof-z --reason <text>'
  it.each(['kernel-migrate', 'catalogue-sync', 'roster'])('step %s has a German label', (s) => {
    expect(EXECUTOR_STEP_LABEL[s]).toBeTruthy()
    expect(describeRequest({ ...base, state: 'running', evidenceVerifiedAt: 'x', lastStep: s }).text).toContain(EXECUTOR_STEP_LABEL[s]!)
  })
  it('a success with an open point says so, shows the note and offers no retry', () => {
    const d = describeRequest({ ...base, state: 'succeeded', outcome: `create proof-z: succeeded, open: ${NOTE}` })
    expect(d).toMatchObject({ phase: 'succeeded', code: 'open_point', detail: NOTE, retryable: false, active: false })
    expect(d.text).toMatch(/offen/)
  })
  it('a success with a note is done: the note is shown, no open point and no error id', () => {
    const note = 'the customer was already active, so its user management was not changed; if it is not on the new one yet: gremion-tenant adopt-kernel-roster proof-z --reason <text>'
    const d = describeRequest({ ...base, state: 'succeeded', outcome: `create proof-z: succeeded, note: ${note}` })
    expect(d).toMatchObject({ phase: 'succeeded', label: 'Erledigt', code: null, detail: note, retryable: false, active: false })
    expect(d.text).not.toMatch(/offen/)
    expect(d.text).toMatch(/Hinweis/)
  })
  it('a plain success has no detail and no code', () => {
    expect(describeRequest({ ...base, state: 'succeeded', outcome: 'create proof-z: succeeded (last step trd-440)' })).toMatchObject({ phase: 'succeeded', code: null, detail: null, text: 'Die Anfrage wurde ausgeführt.' })
    expect(describeRequest({ ...base, state: 'succeeded' })).toMatchObject({ code: null, detail: null })
  })
})

describe('describeRequest: failed (real outcome formats)', () => {
  it('"<kind> <slug>: failed in <step> (exit N)": code, German step, technical detail; retryable', () => {
    const d = describeRequest({ ...base, state: 'failed', outcome: FAILED('phase-a', 4) })
    expect(d).toMatchObject({ phase: 'failed', code: 'step_failed:phase-a', active: false, retryable: true, retryNote: null })
    expect(d.text).toContain(EXECUTOR_STEP_LABEL['phase-a'])
    expect(d.text).toMatch(/fehlgeschlagen/)
    expect(d.text).toMatch(/Exit 4/)
  })
  it('a failure naming the kind itself as step (no marker seen)', () => {
    expect(describeRequest({ ...base, state: 'failed', outcome: FAILED('create', 1) })).toMatchObject({ code: 'step_failed:create' })
  })
  it('"verify: request-verify could not decide ..." is verify_failed', () => {
    const d = describeRequest({ ...base, state: 'failed', outcome: 'verify: request-verify could not decide (exit 2); nothing ran' })
    expect(d).toMatchObject({ code: 'verify_failed', retryable: true })
    expect(d.text).toMatch(/nichts ausgeführt/)
  })
  it('"verify: request-verify printed no verdict" and "could not mark the request verified" too', () => {
    for (const o of ['verify: request-verify printed no verdict; nothing ran', 'verify: could not mark the request verified; nothing ran']) {
      expect(describeRequest({ ...base, state: 'failed', outcome: o })).toMatchObject({ code: 'verify_failed', retryable: true })
    }
  })
  it('an unrecognised outcome still has a code and is retryable', () => {
    expect(describeRequest({ ...base, state: 'failed', outcome: 'huh' })).toMatchObject({ code: 'failed', retryable: true })
    expect(describeRequest({ ...base, state: 'failed' })).toMatchObject({ code: 'failed', retryable: true })
  })
  it('a step name that is not a plain token is not echoed', () => {
    const d = describeRequest({ ...base, state: 'failed', outcome: 'create x: failed in <script>alert(1)</script> (exit 1)' })
    expect(d.text).not.toContain('<script>')
  })
})

describe('describeRequest: refused', () => {
  it('evidence refusals (sign-in) are retryable; the English reason is the technical detail', () => {
    for (const reason of ['evidence: the sign-in (auth_time) is 4000 s before the request; at most 3600 s before (or 60 s after) is accepted', 'a panel request without its signed evidence']) {
      const d = describeRequest({ ...base, state: 'refused', outcome: `refused: ${reason}` })
      expect(d).toMatchObject({ phase: 'refused', code: 'refused_evidence', retryable: true, retryNote: null, detail: reason })
      expect(d.text).toMatch(/Anmeldung/)
    }
  })
  it('other verify refusals (args, modules, operator, no handler) are not retryable and say why', () => {
    for (const o of [
      'refused: module vault is disabled in this build (modules/disabled.json)',
      'refused: dpia.calendar.document_ref is required: the written decision (TOM-annex entry) must be named for every module, whatever requires_dpia says',
      'refused: operator 8d6b9c7e is disabled in the ops realm',
      'no handler for import_isolation',
    ]) {
      const d = describeRequest({ ...base, state: 'refused', outcome: o })
      expect(d).toMatchObject({ phase: 'refused', retryable: false })
      expect(d.retryNote).toMatch(/Formular|Angaben|korrig/)
      expect(d.detail).not.toContain('refused:')
    }
  })
  it('the refused reason is the detail, not in the German sentence verbatim', () => {
    const d = describeRequest({ ...base, state: 'refused', outcome: 'refused: board ist noch nicht mandantengetrennt' })
    expect(d.code).toBe('refused')
    expect(d.detail).toBe('board ist noch nicht mandantengetrennt')
  })
})

describe('describeRequest: retry only for kind create', () => {
  it.each(['suspend', 'resume', 'reconcile', 'enable_module', 'import_members'])('a failed %s request is not retryable here', (kind) => {
    const d = describeRequest({ ...base, kind, state: 'failed', outcome: FAILED('phase-a') })
    expect(d.retryable).toBe(false)
    expect(d.retryNote).toBeTruthy()
  })
})

describe('describeRequest: final states', () => {
  it('succeeded is final and not retryable', () => {
    expect(describeRequest({ ...base, state: 'succeeded' })).toMatchObject({ phase: 'succeeded', active: false, retryable: false })
  })
  it('expired and dead (lease lost) offer retry for create', () => {
    for (const state of ['expired', 'dead']) expect(describeRequest({ ...base, state })).toMatchObject({ phase: state, active: false, retryable: true })
  })
  it('expired and dead of another kind do not', () => {
    for (const state of ['expired', 'dead']) expect(describeRequest({ ...base, kind: 'suspend', state }).retryable).toBe(false)
  })
})

describe('describeRequest: the module and reconcile kinds (TRD-044)', () => {
  it('a failed disable_module IS retryable: its export step fails AFTER module_enablement went to disabled, so the module is gone from the Module section and only the retry can resume it', () => {
    const failed = describeRequest({ ...base, kind: 'disable_module', state: 'failed', outcome: 'disable_module proof-z: failed in disable_module (exit 1); a new request resumes from the ledger' })
    expect(failed).toMatchObject({ phase: 'failed', retryable: true, retryNote: null })
    for (const state of ['expired', 'dead']) expect(describeRequest({ ...base, kind: 'disable_module', state }).retryable).toBe(true)
    // a refusal of the request's own args is no retry (same as create)
    expect(describeRequest({ ...base, kind: 'disable_module', state: 'refused', outcome: 'refused: module x is not in the catalogue' }).retryable).toBe(false)
  })
  it.each(['enable_module', 'record_dpia', 'reconcile'])('a failed %s is never retried as a copy: the page says to trigger the action again', (kind) => {
    const d = describeRequest({ ...base, kind, state: 'failed', outcome: `${kind} proof-z: failed in ${kind} (exit 1); a new request resumes from the ledger` })
    expect(d.retryable).toBe(false)
    expect(d.retryNote).toMatch(/Bereich „Module“/)
    expect(d.step).toBe(kind)
  })
  it('the running step is named in German', () => {
    expect(describeRequest({ ...base, kind: 'reconcile', state: 'running', evidenceVerifiedAt: '2026-10-27T10:00:30Z', lastStep: 'reconcile' }).text).toMatch(/Abgleich/)
    expect(describeRequest({ ...base, kind: 'disable_module', state: 'running', evidenceVerifiedAt: '2026-10-27T10:00:30Z', lastStep: 'disable_module' }).text).toMatch(/Modul deaktivieren/)
  })
})

describe('describeRequest: the structure of a creation request', () => {
  it('the step the host announces for it has a German label, running and failed', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../infra/host/lib/customer-ops.sh'), 'utf8')
    expect(src).toContain('executor_step structure;')
    expect(EXECUTOR_STEP_LABEL.structure).toBeTruthy()
    expect(describeRequest({ ...base, state: 'running', evidenceVerifiedAt: 'x', lastStep: 'structure' }).text).toContain(EXECUTOR_STEP_LABEL.structure!)
    const failed = describeRequest({ ...base, state: 'failed', outcome: 'create proof-z: failed in structure (exit 1); a new request resumes from the ledger' })
    expect(failed).toMatchObject({ code: 'step_failed:structure', retryable: true })
    expect(failed.text).toContain(EXECUTOR_STEP_LABEL.structure!)
  })
  it('a structure that was kept is an open point, and the sentence promises no command for it', () => {
    const open = 'the units and offices of this request were not written: the top unit already has another name, from an earlier request. Set up the structure in the app.'
    const d = describeRequest({ ...base, state: 'succeeded', outcome: `create proof-z: succeeded, open: ${open}` })
    expect(d).toMatchObject({ code: 'open_point', detail: open })
    expect(d.text).toBe('Die Anfrage wurde ausgeführt, ein Punkt ist noch offen. Die technische Begründung nennt ihn und, wo es einen gibt, den Befehl dazu.')
  })
})

describe('describeRequest: a host program too old for the structure', () => {
  // the sentence request-verify really writes, read from its source
  const script = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../gremion-ui/scripts/tenant-provision-requests.ts'), 'utf8')
  const reason = /refuse\('(structure refused: the program on the host[^']*)'\)/.exec(script)?.[1]

  it('is no fault of the data: the repeat is offered and the sentence names the program on the host', () => {
    expect(reason).toBeTruthy()
    const d = describeRequest({ ...base, state: 'refused', outcome: `refused: ${reason}` })
    expect(d).toMatchObject({ phase: 'refused', retryable: true, retryNote: null, code: 'host_outdated', detail: reason })
    expect(d.text).toContain('gremion-executor')
    expect(d.text).toContain('neu gestartet')
    expect(d.text).not.toContain('Angaben der Anfrage selbst')
  })
  it('a structure that breaks a rule stays refused without a repeat', () => {
    const d = describeRequest({ ...base, state: 'refused', outcome: 'refused: structure refused (positions count from 0): unit 2 kind_place' })
    expect(d).toMatchObject({ retryable: false, code: 'refused' })
  })
})

describe('the vertical and member kinds (seed_vertical, import_members)', () => {
  it.each(['seed_vertical', 'import_members', 'validate', 'dump', 'apply', 'rerun', 'discard', 'import-apply'])('executor step %s has a German label', (s) => {
    expect(EXECUTOR_STEP_LABEL[s]).toBeTruthy()
    expect(describeRequest({ ...base, kind: 'import_members', state: 'running', evidenceVerifiedAt: 'x', lastStep: s }).text).toContain(EXECUTOR_STEP_LABEL[s]!)
  })
  it('the import-apply marker tenant-provision.ts writes on stderr is the one that is labelled', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../gremion-ui/scripts/tenant-provision.ts'), 'utf8')
    const m = /@@executor-step (import-apply)\\n/.exec(src)
    expect(m).not.toBeNull()
    expect(EXECUTOR_STEP_LABEL[m![1]!]).toBeTruthy()
  })
  it.each(['seed_vertical', 'import_members'])('a failed %s is never retried as a copy: the page says to trigger the action again (the list is purged from the row)', (kind) => {
    const d = describeRequest({ ...base, kind, state: 'failed', outcome: `${kind} proof-z: failed in apply (exit 1); a new request resumes from the ledger` })
    expect(d.retryable).toBe(false)
    expect(d.retryNote).toMatch(/Bereich „Vertikale und Mitglieder“/)
    expect(d.step).toBe('apply')
  })
  it.each(['expired', 'dead'])('a %s import is not retried as a copy either', (state) => {
    const d = describeRequest({ ...base, kind: 'import_members', state })
    expect(d.retryable).toBe(false)
    expect(d.retryNote).toMatch(/Bereich „Vertikale und Mitglieder“/)
  })
  it('the seed_vertical handler marks its step "seed": it has a German label, running and failed', () => {
    expect(EXECUTOR_STEP_LABEL.seed).toBeTruthy()
    const run = describeRequest({ ...base, kind: 'seed_vertical', state: 'running', evidenceVerifiedAt: 'x', lastStep: 'seed' })
    expect(run.text).toContain(EXECUTOR_STEP_LABEL.seed!)
    const failed = describeRequest({ ...base, kind: 'seed_vertical', state: 'failed', outcome: 'seed_vertical proof-z: failed in seed (exit 1); a new request resumes from the ledger' })
    expect(failed.text).toContain(EXECUTOR_STEP_LABEL.seed!)
  })
  it('a failed or expired seed_vertical does not say a member list is uploaded again; import_members does', () => {
    for (const state of ['failed', 'expired', 'dead']) {
      const seed = describeRequest({ ...base, kind: 'seed_vertical', state, outcome: 'seed_vertical proof-z: failed in seed (exit 1); x' })
      expect(seed.retryNote).toMatch(/Bereich „Vertikale und Mitglieder“/)
      expect(seed.retryNote).not.toMatch(/Mitgliederliste/)
      const imp = describeRequest({ ...base, kind: 'import_members', state, outcome: 'import_members proof-z: failed in apply (exit 1); x' })
      expect(imp.retryNote).toMatch(/Mitgliederliste wird dafür neu hochgeladen/)
    }
  })
  it.each(['seed_vertical', 'import_members'])('a refused %s points to its own section, not to the "Neuer Mandant" form', (kind) => {
    for (const outcome of ['refused: the member list exceeds 1048576 bytes', 'no handler for x']) {
      const d = describeRequest({ ...base, kind, state: 'refused', outcome })
      expect(d.retryNote).toMatch(/Bereich „Vertikale und Mitglieder“/)
      expect(d.retryNote).not.toMatch(/Neuer Mandant/)
    }
  })
  it('a refused create still points to the "Neuer Mandant" form', () => {
    expect(describeRequest({ ...base, kind: 'create', state: 'refused', outcome: 'refused: bad slug' }).retryNote).toMatch(/Neuer Mandant/)
  })
  it('"no handler" is shown only for the outcome the executor wrote, never derived from a handled kind', () => {
    expect(describeRequest({ ...base, kind: 'import_members', state: 'succeeded' }).code).toBeNull()
    expect(describeRequest({ ...base, kind: 'import_members', state: 'refused', outcome: 'refused: the member list exceeds 1048576 bytes' }).code).toBe('refused')
  })
})