// queueRequest (suspend, resume, enable_module, disable_module, record_dpia,
// reconcile): TRD-092 -- the vendor-access record is written by
// oac.record_access in the SAME statement as the request, like submitCreate and
// retryRequest. A request whose record cannot be written is refused.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createdWithStructure, priorStructures, queueRequest } from './customer-request'
import { retryRequest } from './retry'
import { SubmitRefused, type Evidence } from './requests'

const OP = '8d6b9c7e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'
const EVIDENCE: Evidence = { token: 'x'.repeat(120), acr: 'loa2', authTime: new Date('2026-10-21T10:00:00Z'), sessionAt: new Date('2026-10-21T10:00:01Z') }
const KINDS = ['suspend', 'resume', 'enable_module', 'disable_module', 'record_dpia', 'reconcile'] as const

/** Answers the in-flight read with no rows and the submit with an id; records every statement. */
function fakeSql(fail?: unknown) {
  const calls: { text: string; values: unknown[] }[] = []
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?')
      calls.push({ text, values })
      if (text.includes('provisioning_request_status')) return Promise.resolve([])
      return fail ? Promise.reject(fail) : Promise.resolve([{ id: 'req-1' }])
    },
    { json: (v: unknown) => ({ json: v }) },
  )
  return { sql: sql as never, calls }
}

describe('queueRequest writes the vendor-access record in the same statement', () => {
  for (const kind of KINDS) {
    it(`${kind}: the submit statement carries oac.record_access with the operator as actor`, async () => {
      const f = fakeSql()
      await queueRequest(f.sql, kind, 'alpha-rat', {}, OP, EVIDENCE)
      const submits = f.calls.filter((c) => c.text.includes('plt.submit_provisioning_request('))
      expect(submits).toHaveLength(1)
      const c = submits[0]!
      expect(c.text).toContain('oac.record_access(')
      expect(c.values).toContain('panel_request')
      expect(c.values.filter((v) => v === OP)).toHaveLength(2) // the request's operator and the record's actor
      expect(c.values.some((v) => typeof v === 'string' && v.includes(`Anfrage ${kind} für alpha-rat`))).toBe(true)
      // the signed evidence token is in the request only, never in the record's words
      expect(c.values.filter((v) => typeof v === 'string' && v.includes(EVIDENCE.token))).toHaveLength(1)
    })
  }
  it('a database refusal (the record cannot be written) refuses the request', async () => {
    const f = fakeSql(Object.assign(new Error('db'), { code: '42501' }))
    const err = await queueRequest(f.sql, 'suspend', 'alpha-rat', {}, OP, EVIDENCE).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SubmitRefused)
  })
})

describe('retryRequest re-queues a failed disable_module (the resumable disable, with its access record)', () => {
  it('replays the same args as a new request, in one statement with oac.record_access', async () => {
    const calls: { text: string; values: unknown[] }[] = []
    const row = { kind: 'disable_module', state: 'failed', outcome: 'disable_module alpha-rat: failed in disable_module (exit 1); a new request resumes from the ledger', evidence_verified_at: new Date(), args: { slug: 'alpha-rat', module: 'votes' } }
    const sql = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?')
        calls.push({ text, values })
        if (text.includes('args FROM plt.provisioning_request_status')) return Promise.resolve([row])
        if (text.includes('provisioning_request_status')) return Promise.resolve([])
        return Promise.resolve([{ id: 'req-2' }])
      },
      { json: (v: unknown) => ({ json: v }) },
    )
    await expect(retryRequest(sql as never, 'alpha-rat', OP, EVIDENCE)).resolves.toBe('req-2')
    const submit = calls.find((c) => c.text.includes('plt.submit_provisioning_request('))!
    expect(submit.text).toContain('oac.record_access(')
    expect(submit.values).toContain('disable_module')
    expect((submit.values.find((v) => (v as { json?: unknown })?.json) as { json: unknown }).json).toEqual({ slug: 'alpha-rat', module: 'votes' })
  })
})

describe('the committees of creation requests, as the panel reads them', () => {
  /** Answers every statement with `rows` and records it. */
  function reading(rows: unknown[]) {
    const calls: { text: string; values: unknown[] }[] = []
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: strings.join('?').replace(/\s+/g, ' '), values })
      return Promise.resolve(rows)
    }
    return { sql: sql as never, calls }
  }

  it('priorStructures: the newest tree of each customer, of create requests only', async () => {
    const rows = [{ slug: 'alt', structure: { start: null, units: [], offices: [] } }]
    const f = reading(rows)
    expect(await priorStructures(f.sql)).toEqual(rows)
    expect(f.calls[0]!.text).toContain("SELECT DISTINCT ON (customer_slug) customer_slug AS slug, args -> 'structure' AS structure")
    expect(f.calls[0]!.text).toContain("WHERE kind = 'create' AND args -> 'structure' IS NOT NULL ORDER BY customer_slug, created_at DESC")
  })

  it('createdWithStructure: reads every create request of the customer that carried committees', async () => {
    const f = reading([])
    expect(await createdWithStructure(f.sql, 'alt')).toBe(false)
    expect(f.calls[0]!.text).toContain("WHERE customer_slug = ? AND kind = 'create' AND args -> 'structure' IS NOT NULL")
    expect(f.calls[0]!.values).toEqual(['alt'])
  })
})

describe('createdWithStructure: whether a create request may have written its committees', () => {
  const row = (state: string, outcome: string | null, attempt = 0) => ({ state, attempt, outcome })
  const failedIn = (step: string, attempt = 0) => row('failed', `create alt: failed in ${step} (exit 1); a new request resumes from the ledger`, attempt)
  const asked = (...rows: unknown[]) => createdWithStructure((() => Promise.resolve(rows)) as never, 'alt')

  type Case = [what: string, request: ReturnType<typeof row>]

  it.each<Case>([
    ['one that was never claimed', row('expired', 'expired: not claimed within 30 minutes of its submission')],
    ['one refused before anything ran', row('refused', 'refused: the operator no longer holds the operator role')],
    ['one that could not be verified', row('failed', 'verify: request-verify could not decide (exit 1); nothing ran')],
    ...['create', 'phase-a', 'mail', 'record-step', 'phase-b', 'kernel-migrate', 'catalogue-sync', 'roster'].map((step): Case => [`one that failed in ${step}`, failedIn(step)]),
  ])('no: %s', async (_what, r) => {
    expect(await asked(r)).toBe(false)
  })

  it.each<Case>([
    ['one that succeeded', row('succeeded', 'create alt: succeeded (last step activate)')],
    ['one that is waiting', row('queued', null)],
    ['one that is running', row('running', null)],
    ['one the executor gave up', row('dead', 'dead: the lease expired on attempt 3 (last claimed by host-a)', 3)],
    ...['structure', 'router', 'activate', 'trd-440', 'a-new-step'].map((step): Case => [`one that failed in ${step}`, failedIn(step)]),
    // the step file can be behind where the handler was stopped from outside
    ['one that was aborted, whatever step it names', row('failed', 'create alt: aborted in phase-a: lease fence: no successful renewal for 480 s')],
    // an earlier attempt of the same request may have got further than the last one says
    ['a second attempt that failed early', failedIn('phase-a', 1)],
    ['a second attempt that was refused', row('refused', 'refused: the operator no longer holds the operator role', 1)],
    ['a second attempt that could not be verified', row('failed', 'verify: request-verify could not decide (exit 1); nothing ran', 1)],
    ['one with no outcome to read', row('failed', null)],
    ['one whose outcome was withheld', row('failed', '(line withheld)')],
    ['a state this panel does not know', row('paused', null)],
  ])('yes: %s', async (_what, r) => {
    expect(await asked(r)).toBe(true)
  })

  it('one request that may have written them is enough, among others that did not', async () => {
    expect(await asked(failedIn('create'), failedIn('structure'), row('expired', null))).toBe(true)
    expect(await asked(failedIn('create'), failedIn('phase-a'), row('expired', null))).toBe(false)
  })

  // what "failed in <step>" proves rests on this order: the committees are written after every step called safe above
  it('the host writes the committees after the steps that leave no doubt, and before the router', () => {
    const sh = readFileSync(new URL('../../../../../infra/host/lib/customer-ops.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const body = /^customer_create\(\) \{$([\s\S]*?)^\}$/m.exec(sh)![1]!
    const at = ['tc phase-a ', 'mail_step "', 'tc phase-b ', 'creation_roster "', 'creation_structure "', 'write_router "', 'tc activate '].map((call) => body.indexOf(call))
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(sh.match(/creation_structure "/g)).toHaveLength(1)
  })
})
