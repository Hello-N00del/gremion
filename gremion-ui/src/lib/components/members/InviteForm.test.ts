// The invite form: what it posts, what each answer of the invite route looks like on the page, the second sign-in, and that
// what was typed is kept after every refusal.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import InviteForm from './InviteForm.svelte'
import { installDomShims } from '$lib/components/primitives/__tests__/dom-shims'
import { formatDateTime } from '$lib/i18n/format'
import { m } from '$lib/i18n/paraglide/messages.js'

const nav = vi.hoisted(() => ({ leave: vi.fn() }))
vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => {}) }))
vi.mock('../../../routes/members/roles/rights-client', async (original) => ({
  ...(await original<typeof import('../../../routes/members/roles/rights-client')>()),
  leaveForStepUp: nav.leave,
}))

installDomShims()

const UNIT = '00000000-0000-7000-8000-000000000001'
const UNIT2 = '00000000-0000-7000-8000-000000000002'
const OFFICE = '00000000-0000-7000-8000-000000000003'
const INVITE = '00000000-0000-7000-8000-000000000004'

const office = (over: Record<string, unknown> = {}) => ({ id: OFFICE, title: 'Kassenwart', state: 'active', holders: 0, ...over })
const role = (key: string, labelDe: string, over: Record<string, unknown> = {}) => ({ key, labelDe, labelEn: labelDe, scope: 'unit', grantable: true, ...over })
const ROLES = [role('chair', 'Vorsitz'), role('body_admin', 'Gremienverwaltung'), role('cr_000000000001', 'Nicht vergebbar', { grantable: false })]

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const steps = (over: Record<string, string> = {}) => ({ account: 'ok', mail: 'ok', placement: 'ok', roles: 'skipped', ...over })
const done = (over: Record<string, unknown> = {}) => ({ success: true, data: { result: 'created', inviteId: INVITE, steps: steps(), skipped: [], ...over } })

let inviteAnswer: () => Response
const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
  const u = String(url)
  if (u.startsWith('/api/rights/offices')) return answer(200, { success: true, data: [office(), office({ id: 'x', title: 'Stillgelegtes Amt', state: 'retired' })] })
  if (u.startsWith('/api/rights/roles')) return answer(200, { success: true, data: ROLES })
  if (u === '/api/members/invite' && init?.method === 'POST') return inviteAnswer()
  return answer(404, {})
})
const posted = () =>
  fetchMock.mock.calls
    .filter(([u, i]) => String(u) === '/api/members/invite' && i?.method === 'POST')
    .map(([, i]) => JSON.parse(i!.body as string) as Record<string, unknown>)

beforeEach(() => {
  fetchMock.mockClear()
  nav.leave.mockClear()
  inviteAnswer = () => answer(201, done())
  vi.stubGlobal('fetch', fetchMock)
  sessionStorage.clear()
  document.body.style.pointerEvents = ''
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const props = (over: Record<string, unknown> = {}) => ({
  units: [{ id: UNIT, name: 'Plenum' }, { id: UNIT2, name: 'Referat' }],
  customerWide: false,
  customerRoles: [],
  ...over,
})

const choose = async (label: string, option: string) => {
  const user = userEvent.setup()
  await user.click(screen.getByRole('combobox', { name: label }))
  await user.click(await screen.findByRole('option', { name: option }))
}
const type = (label: string, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } })
const valueOf = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value
const fillPerson = async () => {
  await type(m['members.admin.invite.firstName'](), 'Ada')
  await type(m['members.admin.invite.lastName'](), 'Lovelace')
  await type(m['members.admin.invite.email'](), 'ada@example.org')
}
const chooseUnit = async () => {
  await choose(m['members.admin.invite.unit'](), 'Plenum')
  await screen.findByRole('checkbox', { name: 'Vorsitz' })
}
const standing = (key: 'elected' | 'voting' | 'non_voting') => choose(m['members.admin.invite.standing'](), m[`members.admin.invite.standing.${key}`]())
const basisKind = (value: 'election' | 'decision' | 'paper') => fireEvent.change(screen.getByLabelText(m['members.admin.detail.basis.kind']()), { target: { value } })
const submit = () => fireEvent.click(screen.getByRole('button', { name: m['members.admin.invite.send']() }))
const kept = () => {
  expect(valueOf(m['members.admin.invite.firstName']())).toBe('Ada')
  expect(valueOf(m['members.admin.invite.lastName']())).toBe('Lovelace')
  expect(valueOf(m['members.admin.invite.email']())).toBe('ada@example.org')
}

describe('invite form: what is posted', () => {
  it('a voting member: the fields of the invitation and nothing that was left empty', async () => {
    render(InviteForm, { props: props() })
    await fillPerson()
    await chooseUnit()
    await standing('voting')
    await submit()
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0]).toEqual({ firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.org', language: 'de', unitId: UNIT, standing: 'voting' })
  })

  it('offers exactly the three standings, none chosen, and a non-voting participant is posted as such', async () => {
    render(InviteForm, { props: props() })
    await fillPerson()
    await chooseUnit()
    const box = screen.getByRole('combobox', { name: m['members.admin.invite.standing']() })
    expect(box.textContent).toContain(m['members.admin.invite.standing.placeholder']())
    await submit()
    expect((await screen.findByRole('alert')).textContent).toContain(m['members.admin.invite.standing']())
    expect(posted()).toHaveLength(0)
    const user = userEvent.setup()
    await user.click(box)
    expect((await screen.findAllByRole('option')).map((o) => o.textContent!.trim())).toEqual([
      m['members.admin.invite.standing.elected'](),
      m['members.admin.invite.standing.voting'](),
      m['members.admin.invite.standing.non_voting'](),
    ])
    await user.click(screen.getByRole('option', { name: m['members.admin.invite.standing.non_voting']() }))
    await submit()
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0]!.standing).toBe('non_voting')
  })

  it('an elected member is not sent without a basis, and carries it with the office, roles and committee admin', async () => {
    render(InviteForm, { props: props() })
    await fillPerson()
    await chooseUnit()
    await standing('elected')
    await submit()
    expect((await screen.findByRole('alert')).textContent).toContain(m['members.admin.detail.basis.kind']())
    expect(posted()).toHaveLength(0)
    await basisKind('election')
    await type(m['members.admin.detail.basis.note'](), 'Wahl im Plenum')
    await choose(m['members.admin.invite.office'](), 'Kassenwart')
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Vorsitz' }))
    await fireEvent.click(screen.getByRole('checkbox', { name: m['members.admin.invite.admin']() }))
    await submit()
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0]).toMatchObject({
      unitId: UNIT,
      standing: 'elected',
      basis: { kind: 'election', note: 'Wahl im Plenum' },
      seatId: OFFICE,
      roleKeys: ['chair'],
      admin: true,
    })
  })

  it('the basis has the shared fields: a reference is posted, and a note with an address is not sent', async () => {
    render(InviteForm, { props: props() })
    await fillPerson()
    await chooseUnit()
    await standing('elected')
    await basisKind('paper')
    await type(m['members.admin.detail.basis.note'](), 'siehe ada@example.org')
    await submit()
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain(m['members.admin.invite.basisNoteAddress']())
    expect(posted()).toHaveLength(0)
    await type(m['members.admin.detail.basis.note'](), '')
    await type(m['members.admin.detail.basis.ref'](), ' 00000000-0000-4000-8000-00000000000a ')
    await submit()
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0]!.basis).toEqual({ kind: 'paper', ref: '00000000-0000-4000-8000-00000000000a' })
  })

  it('says that the roles of the organisation could not be read, and reads again on request', async () => {
    const { invalidateAll } = await import('$app/navigation')
    render(InviteForm, { props: props({ customerWide: true, customerRolesFailed: true }) })
    expect(screen.getByText(m['members.admin.invite.customerRolesFailed']())).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.invite.choicesRetry']() }))
    expect(invalidateAll).toHaveBeenCalled()
  })

  it('offers only roles that can be given by hand (the committee admin has its own box) and offices that exist', async () => {
    render(InviteForm, { props: props() })
    await chooseUnit()
    expect(screen.queryByRole('checkbox', { name: 'Gremienverwaltung' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Nicht vergebbar' })).toBeNull()
    const user = userEvent.setup()
    await user.click(screen.getByRole('combobox', { name: m['members.admin.invite.office']() }))
    expect((await screen.findAllByRole('option')).map((o) => o.textContent!.trim())).toEqual([m['members.admin.invite.office.none'](), 'Kassenwart'])
  })

  it('a committee admin has to choose a committee and is not offered "no committee"', async () => {
    render(InviteForm, { props: props() })
    await fillPerson()
    await submit()
    expect((await screen.findByRole('alert')).textContent).toContain(m['members.admin.invite.unit']())
    expect(posted()).toHaveLength(0)
    const user = userEvent.setup()
    await user.click(screen.getByRole('combobox', { name: m['members.admin.invite.unit']() }))
    expect((await screen.findAllByRole('option')).map((o) => o.textContent!.trim())).toEqual(['Plenum', 'Referat'])
  })

  it('a council admin may invite without a committee', async () => {
    render(InviteForm, { props: props({ customerWide: true, customerRoles: [{ key: 'auditor', labelDe: 'Kassenprüfung', labelEn: 'Auditor' }] }) })
    await fillPerson()
    await choose(m['members.admin.invite.unit'](), m['members.admin.invite.unit.none']())
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Kassenprüfung' }))
    await submit()
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0]).toEqual({ firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.org', language: 'de', roleKeys: ['auditor'] })
  })

  it('the address is in the request body only: no query string carries it, and the form cannot submit it by GET', async () => {
    const { container } = render(InviteForm, { props: props() })
    await fillPerson()
    await chooseUnit()
    await standing('voting')
    await submit()
    await waitFor(() => expect(posted()).toHaveLength(1))
    for (const [u] of fetchMock.mock.calls) expect(String(u)).not.toContain('example')
    const form = container.querySelector('form')!
    expect(form.getAttribute('method')).toBe('post')
    expect([...form.querySelectorAll('input[name]')].filter((i) => (i as HTMLInputElement).value.includes('@'))).toEqual([])
  })
})

const send = async (status: number, body: unknown) => {
  inviteAnswer = () => answer(status, body)
  render(InviteForm, { props: props() })
  await fillPerson()
  await chooseUnit()
  await standing('voting')
  await submit()
  await waitFor(() => expect(posted()).toHaveLength(1))
}
const result = () => screen.findByTestId('invite-result')
const line = (key: string) => (m as unknown as Record<string, () => string>)[`members.admin.invite.${key}`]!()

describe('invite form: what was done', () => {
  it('a new invitation: each step, the date the link is good until, and the form is free for the next person', async () => {
    // the date and time the server recorded for the link, whatever the clock of this computer says
    const ends = '2030-03-04T10:15:00.000Z'
    await send(201, done({ linkEndsAt: ends }))
    const r = await result()
    for (const k of ['result.created', 'step.account.done', 'step.placement.done', 'step.roles.none', 'step.mail.done']) expect(r.textContent).toContain(line(k))
    expect(r.textContent).toContain(m['members.admin.invite.linkUntil']({ date: formatDateTime(ends, 'de') }))
    expect(valueOf(m['members.admin.invite.email']())).toBe('')
  })

  it('an account that exists: placed directly, no mail', async () => {
    await send(200, done({ result: 'existing_placed', inviteId: null, steps: steps({ account: 'skipped', mail: 'skipped' }) }))
    const r = await result()
    for (const k of ['result.placed', 'step.account.present', 'step.placement.done', 'step.mail.none']) expect(r.textContent).toContain(line(k))
  })

  it('an open invitation with the same choices: nothing was sent again, with the way to the open invitations', async () => {
    await send(200, done({ result: 'existing_placed', steps: steps({ account: 'skipped', mail: 'skipped', placement: 'skipped' }) }))
    const r = await result()
    expect(r.textContent).toContain(line('result.stillOpen'))
    expect(r.querySelector('a[href="/members/pending"]')).not.toBeNull()
  })

  it('partly done: says what is missing and what to do, keeps the input', async () => {
    await send(200, done({ result: 'partial', code: 'mail_failed', message: 'Die Einladungsmail konnte nicht gesendet werden.', steps: steps({ mail: 'failed' }) }))
    const r = await result()
    for (const k of ['result.partial', 'step.account.done', 'step.placement.done', 'step.mail.failed', 'next.resend']) expect(r.textContent).toContain(line(k))
    expect(r.textContent).toContain('Die Einladungsmail konnte nicht gesendet werden.')
    kept()
  })

  it('the entry failed: the mail waits, and sending the form again completes it', async () => {
    await send(200, done({ result: 'partial', code: 'kernel_unavailable', message: 'x', steps: steps({ placement: 'failed', mail: 'skipped' }) }))
    const r = await result()
    for (const k of ['step.placement.failed', 'step.mail.held', 'next.repeat']) expect(r.textContent).toContain(line(k))
    kept()
  })

  it('a lost answer: the step is unclear, not failed', async () => {
    await send(200, done({ result: 'partial', code: 'outcome_unknown', message: 'x', steps: steps({ placement: 'failed', mail: 'skipped' }) }))
    const r = await result()
    expect(r.textContent).toContain(line('step.placement.unclear'))
    expect(r.textContent).not.toContain(line('step.placement.failed'))
  })

  it('the entry stands but the sign-in rights do not yet: says that', async () => {
    await send(200, done({ result: 'partial', code: 'projection_failed', message: 'x', steps: steps({ placement: 'failed', mail: 'skipped' }) }))
    const r = await result()
    expect(r.textContent).toContain(line('step.placement.signIn'))
    expect(r.textContent).not.toContain(line('step.placement.failed'))
  })

  it('a role that is gone by now is named as not given, and a warning is shown', async () => {
    inviteAnswer = () => answer(201, { ...done({ skipped: [{ key: 'chair', code: 'role_unavailable' }] }), warnings: [{ code: 'audit_failed', error: 'Kein Protokolleintrag.' }] })
    render(InviteForm, { props: props() })
    await fillPerson()
    await chooseUnit()
    await standing('voting')
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Vorsitz' }))
    await submit()
    const r = await result()
    expect(r.textContent).toContain(m['members.admin.invite.skipped']({ names: 'Vorsitz' }))
    expect(r.textContent).toContain(line('step.roles.notGiven'))
    expect(r.textContent).toContain('Kein Protokolleintrag.')
  })
})

describe('invite form: refusals keep what was typed', () => {
  it('the own address shows the catalogue message', async () => {
    await send(403, { success: false, code: 'self_grant', error: m['api.rights.self_grant']() })
    expect((await screen.findByRole('alert')).textContent).toContain(m['api.rights.self_grant']())
    kept()
  })

  it('an open invitation shows the catalogue message and the way to resend it', async () => {
    await send(409, { success: false, code: 'resend_available', error: m['api.invite.resend_available'](), inviteId: INVITE })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(m['api.invite.resend_available']())
    expect(screen.getByRole('link', { name: m['members.admin.invite.openInvitations']() })).toHaveAttribute('href', '/members/pending')
    kept()
  })

  it('too many requests: the text of the limit, which has no code', async () => {
    await send(429, { success: false, error: m['api.invite.rate_limited']() })
    expect((await screen.findByRole('alert')).textContent).toContain(m['api.invite.rate_limited']())
    kept()
  })

  it.each([
    ['a gateway answer', () => new Response('<html>', { status: 502 })],
    ['an error without the API shape', () => answer(500, { message: 'Internal Error', errorId: 'x' })],
    ['an answer that says it may be done', () => answer(502, { success: false, code: 'outcome_unknown', error: 'x', outcomeUnknown: true })],
  ])('%s: it may have happened, look before repeating', async (_name, make) => {
    inviteAnswer = make
    render(InviteForm, { props: props() })
    await fillPerson()
    await chooseUnit()
    await standing('voting')
    await submit()
    expect((await screen.findByRole('alert')).textContent).toContain(m['members.admin.invite.unknown']())
    kept()
  })

  it('the second sign-in: keeps everything, leaves once, and on return sends the same invitation', async () => {
    inviteAnswer = () => answer(401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    const first = render(InviteForm, { props: props() })
    await fillPerson()
    await chooseUnit()
    await standing('voting')
    await fireEvent.click(screen.getByRole('checkbox', { name: m['members.admin.invite.admin']() }))
    await submit()
    await waitFor(() => expect(nav.leave).toHaveBeenCalledWith('/members/invite'))
    const sent = posted()[0]
    first.unmount()

    render(InviteForm, { props: props() })
    await waitFor(() => expect(valueOf(m['members.admin.invite.email']())).toBe('ada@example.org'))
    expect(screen.getByRole('status').textContent).toContain(m['members.admin.invite.stepUpReturned']())
    await screen.findByRole('checkbox', { name: 'Vorsitz' })
    await submit()
    await waitFor(() => expect(posted()).toHaveLength(2))
    expect(posted()[1]).toEqual(sent)
    // still not confirmed: said, with a button, and no second departure by itself
    expect((await screen.findByRole('alert')).textContent).toContain(m['members.admin.invite.stepUpMissing']())
    expect(nav.leave).toHaveBeenCalledTimes(1)
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.invite.stepUpAgain']() }))
    expect(nav.leave).toHaveBeenCalledTimes(2)
  })
})

describe('invite form: a committee where the person may not give roles', () => {
  it('offers neither the committee admin nor a committee role', async () => {
    render(InviteForm, { props: { units: [{ id: UNIT, name: 'Plenum', canGrant: false }], customerWide: false, customerRoles: [], lifespanSeconds: 259200 } as never })
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith('/api/rights/roles'))).toBe(true))
    await waitFor(() => expect(screen.getByText(m['members.admin.invite.office']())).toBeTruthy())
    expect(screen.queryByRole('checkbox', { name: m['members.admin.invite.admin']() })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Vorsitz' })).toBeNull()
  })

  it('offers both where nothing says otherwise', async () => {
    render(InviteForm, { props: { units: [{ id: UNIT, name: 'Plenum' }], customerWide: false, customerRoles: [], lifespanSeconds: 259200 } as never })
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Vorsitz' })).toBeTruthy())
    expect(screen.getByRole('checkbox', { name: m['members.admin.invite.admin']() })).toBeTruthy()
  })
})
