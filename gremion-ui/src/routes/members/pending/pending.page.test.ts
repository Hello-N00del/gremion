// The open invitations: what a row says (when, by whom, until when, in which state), what resend and revoke send, what each
// answer looks like, and the second sign-in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import Page from './+page.svelte'
import { formatDate, formatDateTime } from '$lib/i18n/format'
import { m } from '$lib/i18n/paraglide/messages.js'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), leave: vi.fn() }))
vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: nav.invalidateAll }))
vi.mock('../roles/rights-client', async (original) => ({ ...(await original<typeof import('../roles/rights-client')>()), leaveForStepUp: nav.leave }))

const ID = '00000000-0000-7000-8000-000000000001'
const ID2 = '00000000-0000-7000-8000-000000000002'
const invite = (over: Record<string, unknown> = {}) => ({
  inviteId: ID,
  handle: 'alovelace',
  name: 'Ada Lovelace',
  language: 'de',
  unitId: 'u',
  unitName: 'Plenum',
  standing: 'voting',
  seatId: null,
  roleKeys: [],
  admin: false,
  access: { standing: true, office: null, roles: [], admin: null },
  accountOff: false,
  state: 'applied',
  invitedAt: '2030-03-01T10:00:00.000Z',
  expiresAt: '2030-03-04T10:00:00.000Z',
  mayEndAt: null,
  expired: false,
  resendCount: 0,
  lastErrorCode: null,
  errorText: null,
  invitedBy: { handle: 'ghopper', name: 'Grace Hopper' },
  ...over,
})
const data = (over: Record<string, unknown> = {}) => ({ invites: [invite()], directoryUnavailable: false, truncated: false, error: null, maxResends: 5, ...over })
const show = (over: Record<string, unknown> = {}) => render(Page, { props: { data: data(over) as never } })

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const resent = (over: Record<string, unknown> = {}) => ({ success: true, data: { result: 'resent', inviteId: ID, steps: { account: 'skipped', mail: 'ok', placement: 'skipped', roles: 'skipped' }, skipped: [], ...over } })
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), method: init?.method, body: init?.body }))

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  sessionStorage.clear()
  nav.invalidateAll.mockClear()
  nav.leave.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const row = (name: string) => screen.getByText(name).closest('li')!
const resendButton = (name = 'Ada Lovelace') => screen.getByRole('button', { name: m['members.admin.invite.pending.resendNamed']({ name }) })
const revokeButton = (name = 'Ada Lovelace') => screen.getByRole('button', { name: m['members.admin.invite.pending.revokeNamed']({ name }) })

describe('pending invitations: the list', () => {
  it('says when, by whom and until when: the end of the link with its time', () => {
    show()
    const text = row('Ada Lovelace').textContent!
    expect(text).toContain(m['members.admin.invite.pending.invitedOn']({ date: formatDate('2030-03-01T10:00:00.000Z', 'de'), name: 'Grace Hopper' }))
    expect(text).toContain(m['members.admin.invite.pending.expires']({ date: formatDateTime('2030-03-04T10:00:00.000Z', 'de') }))
    expect(text).toContain('Plenum')
    expect(text).toContain(m['members.admin.invite.pending.waiting']())
  })

  it('marks an expired invitation with an icon and a word', () => {
    show({ invites: [invite(), invite({ inviteId: ID2, name: 'Alan Turing', expired: true })] })
    const pill = within(row('Alan Turing')).getByText(m['members.admin.invite.pending.expired']()).closest('.pill')!
    expect(pill.querySelector('svg')).not.toBeNull()
    expect(row('Ada Lovelace').textContent).not.toContain(m['members.admin.invite.pending.expired']())
  })

  it('an incomplete one says what failed; a name that cannot be read is said so', () => {
    show({ invites: [invite({ state: 'failed', name: null, errorText: 'Die Einladungsmail konnte nicht gesendet werden.' })] })
    const li = row(m['members.admin.invite.pending.noName']())
    expect(li.textContent).toContain(m['members.admin.invite.pending.incomplete']())
    expect(li.textContent).toContain('Die Einladungsmail konnte nicht gesendet werden.')
  })

  it('says when the directory or the list could not give everything', () => {
    show({ directoryUnavailable: true, truncated: true })
    expect(document.body.textContent).toContain(m['members.admin.invite.pending.directoryUnavailable']())
    expect(document.body.textContent).toContain(m['members.admin.invite.pending.truncated']())
  })

  it('empty, and not loaded', () => {
    show({ invites: [] })
    expect(document.body.textContent).toContain(m['members.admin.invite.pending.empty']())
    cleanup()
    show({ invites: [], error: { message: 'Dafür fehlt dir das Recht.' } })
    expect(screen.getByRole('alert').textContent).toContain('Dafür fehlt dir das Recht.')
    expect(document.body.textContent).not.toContain(m['members.admin.invite.pending.empty']())
  })

  it('after the last allowed resend there is no button, and the reason is said', () => {
    show({ invites: [invite({ resendCount: 5 })] })
    expect(screen.queryByRole('button', { name: m['members.admin.invite.pending.resendNamed']({ name: 'Ada Lovelace' }) })).toBeNull()
    expect(row('Ada Lovelace').textContent).toContain(m['members.admin.invite.pending.resendLimit']())
    expect(revokeButton()).toBeTruthy()
  })
})

describe('pending invitations: the link and the access', () => {
  const text = (over: Record<string, unknown>) => {
    cleanup()
    show({ invites: [invite(over)] })
    return row('Ada Lovelace').textContent!.replace(/\s+/g, ' ')
  }
  const noLink = m['members.admin.invite.pending.noLink']
  const role = (key: string, given: boolean | null) => ({ key, labelDe: `${key} auf Deutsch`, labelEn: `${key} in English`, given })

  it('says that no confirmed link was sent, with no date', () => {
    const t = text({ expiresAt: null })
    expect(t).toContain(noLink())
    expect(t).not.toMatch(/2030, |März 2030 um/)
    expect(text({})).not.toContain(noLink())
  })

  it('says of a mail that may have gone until when its link would work, and does not claim that none went', () => {
    const t = text({ expiresAt: null, mayEndAt: '2030-03-05T08:30:00.000Z' })
    expect(t).toContain(m['members.admin.invite.pending.mayHaveGone']({ date: formatDateTime('2030-03-05T08:30:00.000Z', 'de') }))
    expect(t).not.toContain(noLink())
  })

  it('says when the account is switched off', () => {
    expect(text({ accountOff: true })).toContain(m['members.admin.invite.pending.accountDisabled']())
    expect(text({})).not.toContain(m['members.admin.invite.pending.accountDisabled']())
  })

  it('names the office and the roles, and says of each what is not entered', () => {
    const t = text({
      standing: 'voting',
      admin: true,
      access: {
        standing: false,
        office: { title: 'Kasse', given: false },
        roles: [role('auditor', true), role('treasurer', false)],
        admin: true,
      },
    })
    const not = (what: string) => m['members.admin.invite.pending.notEntered']({ what })
    expect(t).toContain(not(m['members.admin.invite.standing.voting']()))
    expect(t).toContain(not(m['members.admin.invite.pending.office']({ name: 'Kasse' })))
    expect(t).toContain(m['members.admin.invite.pending.roles']({ names: `auditor auf Deutsch, ${not('treasurer auf Deutsch')}` }))
    expect(t).toContain(m['members.admin.invite.pending.admin']())
    expect(t).not.toContain(not(m['members.admin.invite.pending.admin']()))
    expect(t).not.toContain(m['members.admin.invite.pending.accessUnknown']())
  })

  it('says so when it could not be read what is entered, and claims nothing', () => {
    const t = text({ access: { standing: null, office: { title: null, given: null }, roles: [{ key: 'auditor', labelDe: null, labelEn: null, given: null }], admin: null } })
    expect(t).toContain(m['members.admin.invite.pending.accessUnknown']())
    expect(t).toContain(m['members.admin.invite.pending.officeUnnamed']())
    expect(t).toContain(m['members.admin.invite.pending.roles']({ names: m['members.admin.invite.skippedRole']() }))
    expect(t).not.toContain('auditor')
    expect(t).not.toContain(m['members.admin.invite.pending.notEntered']({ what: '' }).trim())
  })
})

describe('pending invitations: resend', () => {
  it('calls the resend route of that invitation, with no body, says what was done and reads the list again', async () => {
    fetchMock.mockResolvedValue(answer(200, resent()))
    show()
    await fireEvent.click(resendButton())
    await waitFor(() => expect(nav.invalidateAll).toHaveBeenCalled())
    expect(calls()).toEqual([{ url: `/api/members/invite/${ID}/resend`, method: 'POST', body: undefined }])
    const r = screen.getByTestId('invite-result')
    expect(r.textContent).toContain(m['members.admin.invite.result.resent']())
    expect(r.textContent).toContain(m['members.admin.invite.step.mail.done']())
  })

  it('a refusal shows the catalogue message', async () => {
    fetchMock.mockResolvedValue(answer(409, { success: false, code: 'invite_accepted', error: m['api.invite.invite_accepted']() }))
    show()
    await fireEvent.click(resendButton())
    expect((await screen.findByRole('alert')).textContent).toContain(m['api.invite.invite_accepted']())
  })

  it('the second sign-in: leaves with the invitation noted, and on return says to press again', async () => {
    fetchMock.mockImplementation(async () => answer(401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }))
    const first = show()
    await fireEvent.click(resendButton())
    await waitFor(() => expect(nav.leave).toHaveBeenCalledWith('/members/pending'))
    first.unmount()
    show()
    await waitFor(() => expect(row('Ada Lovelace').textContent).toContain(m['members.admin.invite.pending.stepUpResend']()))
    expect(calls()).toHaveLength(1)
    await fireEvent.click(resendButton())
    expect((await screen.findByRole('alert')).textContent).toContain(m['members.admin.invite.pending.stepUpMissing']())
    expect(nav.leave).toHaveBeenCalledTimes(1)
  })
})

describe('pending invitations: revoke', () => {
  const confirm = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: m['members.admin.invite.pending.revokeConfirm']() }))

  it('asks first, then calls the revoke route and says that the account was switched off', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, data: { inviteId: ID, accountDisabled: true } }))
    show()
    await fireEvent.click(revokeButton())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').textContent).toContain('Ada Lovelace')
    await confirm()
    await waitFor(() => expect(nav.invalidateAll).toHaveBeenCalled())
    expect(calls()).toEqual([{ url: `/api/members/invite/${ID}/revoke`, method: 'POST', body: undefined }])
    expect(document.body.textContent).toContain(m['members.admin.invite.pending.revoked']())
    expect(document.body.textContent).toContain(m['members.admin.invite.pending.accountOff']())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says when the account could not be switched off', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, data: { inviteId: ID, accountDisabled: false }, warnings: [{ code: 'projection_failed', error: 'x', detail: 'account_not_disabled' }] }))
    show()
    await fireEvent.click(revokeButton())
    await confirm()
    await waitFor(() => expect(nav.invalidateAll).toHaveBeenCalled())
    expect(document.body.textContent).toContain(m['members.admin.invite.pending.accountStillOn']())
    expect(document.body.textContent).not.toContain(m['members.admin.invite.pending.accountOff']())
  })

  it('a refusal stays in the question', async () => {
    fetchMock.mockResolvedValue(answer(403, { success: false, code: 'unit_scope', error: m['api.rights.unit_scope']() }))
    show()
    await fireEvent.click(revokeButton())
    await confirm()
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain(m['api.rights.unit_scope']()))
  })

  it('a lost answer: unclear, and the list is read again', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'))
    show()
    await fireEvent.click(revokeButton())
    await confirm()
    expect((await screen.findByRole('alert')).textContent).toContain(m['members.admin.invite.pending.unknown']())
    expect(nav.invalidateAll).toHaveBeenCalled()
  })

  it('the second sign-in: on return the question is open again and nothing was sent by itself', async () => {
    fetchMock.mockImplementation(async () => answer(401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }))
    const first = show()
    await fireEvent.click(revokeButton())
    await confirm()
    await waitFor(() => expect(nav.leave).toHaveBeenCalledWith('/members/pending'))
    first.unmount()
    show()
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain(m['members.admin.invite.pending.stepUpRevoke']()))
    expect(calls()).toHaveLength(1)
    await confirm()
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain(m['members.admin.invite.pending.stepUpMissing']()))
    expect(nav.leave).toHaveBeenCalledTimes(1)
  })
})

describe('pending invitations: only what the person may do', () => {
  it('shows neither button where the server would refuse it, and both where it says nothing', () => {
    show({ invites: [invite({ canResend: false }), invite({ inviteId: ID2, name: 'Alan Turing', canRevoke: false })] })
    const name = 'Alan Turing'
    expect(screen.queryByRole('button', { name: m['members.admin.invite.pending.resendNamed']({ name: 'Ada Lovelace' }) })).toBeNull()
    expect(revokeButton()).toBeTruthy()
    expect(resendButton(name)).toBeTruthy()
    expect(screen.queryByRole('button', { name: m['members.admin.invite.pending.revokeNamed']({ name }) })).toBeNull()
  })
})
