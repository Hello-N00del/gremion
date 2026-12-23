// The move of a customer's roster to the kernel model is an operation of its own (user management, U14). The create asks for it at the very end of phase B
// while the customer is still being created (its control row is `provisioning` when phase B begins, a resumed create and a deferred activation included)
// and reports the answer; whatever the answer, the create completes, the ledger is complete and nothing else changes. Switching a customer that is already
// active is a decision of its own: a phase B run on it asks for nothing and reports `not_asked`, naming the explicit `adopt-kernel-roster` verb, which asks
// for it alone and works for an active customer as before.
import { describe, expect, it } from 'vitest'
import {
  adoptKernelRosterBySlug,
  createPhaseA,
  createPhaseB,
  isComplete,
  provisioningStatus,
  recordHostStep,
  type CreateSpec,
  type ProvisioningDeps,
  type RosterAdoption,
} from '../src/index.ts'
import { ADMINS, deps, DPIA, hostStamp, OPERATOR, world } from './fakes.ts'

const spec = (over: Partial<CreateSpec> = {}): CreateSpec => ({
  slug: 'musterstadt',
  host: 'rat.musterstadt.example',
  enable: ['calendar'],
  operatorId: OPERATOR,
  admins: ADMINS,
  dpia: { calendar: DPIA },
  ...over,
})

type Recorded = ReturnType<typeof deps> & { asked: string[] }

/** The fakes with a roster port that answers `answer` (or throws) and records when it was asked, in the order of the other mutations. */
function withRoster(w: ReturnType<typeof world>, answer: RosterAdoption | Error): Recorded {
  const d = deps(w) as Recorded
  d.asked = []
  const roster: NonNullable<ProvisioningDeps['roster']> = {
    async adoptKernelRoster(c) {
      d.asked.push(c.slug)
      w.mutations.push(`roster:adopt ${c.slug}`)
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  d.roster = roster
  return d
}

async function createAll(w: ReturnType<typeof world>, d: ProvisioningDeps, s = spec()) {
  const a = await createPhaseA(s, d)
  if (!w.realms.get(a.customer.realm)?.smtp.user) hostStamp(w, a.customer)
  await recordHostStep(s.slug, 'mail_principal_issued', s.operatorId, d)
  return { a, b: await createPhaseB(s, d) }
}

const PENDING: RosterAdoption = { status: 'pending', code: 'idt_missing', next: 'adopt-kernel-roster musterstadt' }
const NOT_ASKED = { status: 'not_asked', code: 'customer_active', next: 'adopt-kernel-roster musterstadt' }

describe('the create asks for the move at the very end of phase B', () => {
  it('after the ledger is complete, the enable, the broker and the setup flag, and the answer is in the create report', async () => {
    const w = world()
    const d = withRoster(w, PENDING)
    const { b } = await createAll(w, d)
    expect(d.asked).toEqual(['musterstadt'])
    expect(b.roster).toEqual(PENDING)
    const at = w.mutations.indexOf('roster:adopt musterstadt')
    expect(at).toBe(w.mutations.length - 1)
    expect(w.mutations.slice(0, at).some((m) => m.startsWith('ledger:first_accounts_created=done'))).toBe(true)
  })

  it('a pending answer does not fail the create and leaves the ledger complete', async () => {
    const w = world()
    const d = withRoster(w, PENDING)
    const { b } = await createAll(w, d)
    expect(b.run.ran).toContain('first_accounts_created')
    const s = await provisioningStatus('musterstadt', d)
    expect(s.complete).toBe(true)
    expect(isComplete(new Set(s.steps.filter((x) => x.status === 'done').map((x) => x.kind)))).toBe(true)
  })

  it.each([
    ['refused', { status: 'refused', code: 'no_council_admin', quarantined: 0 } as RosterAdoption],
    ['failed', { status: 'failed', code: 'db_42p01' } as RosterAdoption],
    ['adopted', { status: 'adopted', runId: 'r', admins: { council_admin: 1, it_admin: 1 }, projection: null } as RosterAdoption],
  ])('a %s answer is reported and the create completes', async (_name, answer) => {
    const w = world()
    const d = withRoster(w, answer)
    const { b } = await createAll(w, d)
    expect(b.roster).toEqual(answer)
    expect((await provisioningStatus('musterstadt', d)).complete).toBe(true)
  })

  it('a port that throws is netted: the create completes and reports a failure token, never the message', async () => {
    const w = world()
    const d = withRoster(w, new Error('connection to db.example refused for user@example.org'))
    const { b } = await createAll(w, d)
    expect(b.roster).toEqual({ status: 'failed', code: 'error' })
    expect(JSON.stringify(b.roster)).not.toContain('example')
    expect((await provisioningStatus('musterstadt', d)).complete).toBe(true)
  })

  it('the net logs the class and the code of what was thrown, never the message, and reports the code as its token', async () => {
    const w = world()
    const d = withRoster(w, Object.assign(new TypeError('connection to db.example refused for user@example.org'), { code: '42P01' }))
    const lines: string[] = []
    d.log = (line) => void lines.push(line)
    const { b } = await createAll(w, d)
    expect(b.roster).toEqual({ status: 'failed', code: 'db_42p01' })
    const said = lines.find((l) => l.startsWith('roster:'))!
    expect(said).toContain('TypeError')
    expect(said).toContain('42P01')
    expect(said).not.toMatch(/@|example/)

    const again = withRoster(w, Object.assign(new Error('no control row'), { name: 'ProvisioningError', code: 'PRECONDITION' }))
    expect((await adoptKernelRosterBySlug('musterstadt', again)).roster).toEqual({ status: 'failed', code: 'precondition' })
  })

  it('a port set without the port reports nothing and moves nothing', async () => {
    const w = world()
    const { b } = await createAll(w, deps(w))
    expect(b.roster).toBeNull()
  })

  it('a rerun of the create for a finished (active) customer asks for nothing, reports not_asked and mutates nothing else', async () => {
    const w = world()
    const d = withRoster(w, PENDING)
    await createAll(w, d)
    expect(w.control.get('musterstadt')!.status).toBe('active')
    w.mutations.length = 0
    d.asked.length = 0
    const again = await createPhaseB(spec(), d)
    expect(d.asked).toEqual([])
    expect(again.roster).toEqual(NOT_ASKED)
    expect(w.mutations).toEqual([])
  })

  it('an active customer whose kernel model would be ready is not switched by phase B', async () => {
    const w = world()
    const d = withRoster(w, { status: 'adopted', runId: 'r', admins: { council_admin: 1, it_admin: 1 }, projection: null })
    await createAll(w, d)
    d.asked.length = 0
    w.mutations.length = 0
    const again = await createPhaseB(spec(), d)
    expect(again.roster).toEqual(NOT_ASKED)
    expect(d.asked).toEqual([])
    expect(w.mutations.some((m) => m.startsWith('roster:'))).toBe(false)
  })

  it('the not_asked outcome names the verb for the customer it is about, and says it stably', async () => {
    const w = world()
    const d = withRoster(w, PENDING)
    await createAll(w, d, spec({ slug: 'otherstadt', host: 'rat.otherstadt.example' }))
    const again = await createPhaseB(spec({ slug: 'otherstadt', host: 'rat.otherstadt.example' }), d)
    expect(again.roster).toEqual({ status: 'not_asked', code: 'customer_active', next: 'adopt-kernel-roster otherstadt' })
  })

  it('a customer created with deferred activation is still being created: the create asks, and so does its resume', async () => {
    const w = world()
    const d = withRoster(w, PENDING)
    const s = spec({ deferActivation: true })
    const a = await createPhaseA(s, d)
    hostStamp(w, a.customer)
    await recordHostStep(s.slug, 'mail_principal_issued', s.operatorId, d)
    const first = await createPhaseB(s, d)
    expect(first.activated).toBe(false)
    expect(w.control.get('musterstadt')!.status).toBe('provisioning')
    expect(first.roster).toEqual(PENDING)
    const resumed = await createPhaseB(s, d)
    expect(resumed.roster).toEqual(PENDING)
    expect(d.asked).toEqual(['musterstadt', 'musterstadt'])
  })

  it('a create that stopped inside phase B and is resumed asks at the end of the resume only', async () => {
    const w = world()
    const d = withRoster(w, PENDING)
    const s = spec()
    const a = await createPhaseA(s, d)
    hostStamp(w, a.customer)
    await recordHostStep(s.slug, 'mail_principal_issued', s.operatorId, d)
    const ensureAdmins = d.realm.ensureAdmins
    d.realm.ensureAdmins = async () => {
      throw new Error('keycloak is down')
    }
    await expect(createPhaseB(s, d)).rejects.toThrow('keycloak is down')
    expect(d.asked).toEqual([])
    d.realm.ensureAdmins = ensureAdmins
    const resumed = await createPhaseB(s, d)
    expect(resumed.activated).toBe(true)
    expect(resumed.roster).toEqual(PENDING)
    expect(d.asked).toEqual(['musterstadt'])
  })

  it('the status is read before phase B activates anything: the run that activates still asks, the next one does not', async () => {
    const w = world()
    const d = withRoster(w, PENDING)
    const { b } = await createAll(w, d)
    expect(b.activated).toBe(true)
    expect(b.roster).toEqual(PENDING)
    const next = await createPhaseB(spec(), d)
    expect(next.activated).toBe(false)
    expect(next.roster).toEqual(NOT_ASKED)
    expect(d.asked).toEqual(['musterstadt'])
  })

  it('a port set without the port reports nothing for an active customer either', async () => {
    const w = world()
    const d = deps(w)
    await createAll(w, d)
    expect((await createPhaseB(spec(), d)).roster).toBeNull()
  })
})

describe('adoptKernelRosterBySlug (the adopt-kernel-roster verb)', () => {
  it('asks the port for a finished customer and returns the answer', async () => {
    const w = world()
    const d = withRoster(w, { status: 'already_kernel' })
    await createAll(w, d)
    expect(w.control.get('musterstadt')!.status).toBe('active')
    d.asked.length = 0
    expect(await adoptKernelRosterBySlug('musterstadt', d)).toMatchObject({ roster: { status: 'already_kernel' }, customer: { slug: 'musterstadt' } })
    expect(d.asked).toEqual(['musterstadt'])
  })

  it('still adopts an active customer, the answer of the port unchanged: it is the deliberate act', async () => {
    const w = world()
    const adopted: RosterAdoption = { status: 'adopted', runId: 'r', admins: { council_admin: 1, it_admin: 1 }, projection: null }
    const d = withRoster(w, adopted)
    await createAll(w, d)
    d.asked.length = 0
    // the phase B rerun did not switch it; the verb does
    expect((await createPhaseB(spec(), d)).roster).toEqual(NOT_ASKED)
    expect(d.asked).toEqual([])
    expect((await adoptKernelRosterBySlug('musterstadt', d)).roster).toEqual(adopted)
    expect(d.asked).toEqual(['musterstadt'])
  })

  it('refuses an unknown customer and a customer that is neither provisioning nor active', async () => {
    const w = world()
    const d = withRoster(w, PENDING)
    await expect(adoptKernelRosterBySlug('nobody', d)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await createAll(w, d)
    w.control.get('musterstadt')!.status = 'suspended'
    await expect(adoptKernelRosterBySlug('musterstadt', d)).rejects.toMatchObject({ code: 'CUSTOMER_STATE' })
  })

  it('a port set without the port is refused by name', async () => {
    const w = world()
    const d = deps(w)
    await createAll(w, d)
    await expect(adoptKernelRosterBySlug('musterstadt', d)).rejects.toMatchObject({ code: 'PRECONDITION' })
  })
})
