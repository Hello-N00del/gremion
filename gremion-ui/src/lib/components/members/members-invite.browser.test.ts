// The invite and pending pages in real Chromium at phone width: nothing scrolls sideways, every control is at least a 44 px
// target and every text field at least 16 px, and the form is filled and sent with the keyboard.
import '../../../app.css'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page, userEvent } from 'vitest/browser'
import InvitePage from '../../../routes/members/invite/+page.svelte'
import PendingPage from '../../../routes/members/pending/+page.svelte'

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => {}) }))

const LONG = 'Kassenverantwortungsgesamtzuständigkeitsstelle'
const row = { inviteId: 'a', name: LONG, unitId: 'u', unitName: LONG, standing: 'voting', seatId: 's', roleKeys: ['auditor'], admin: true, access: { standing: false, office: { title: LONG, given: false }, roles: [{ key: 'auditor', labelDe: LONG, labelEn: LONG, given: false }], admin: false }, accountOff: true, mayEndAt: '2030-03-05T10:00:00.000Z', state: 'failed', invitedAt: '2030-03-01T10:00:00.000Z', expiresAt: '2030-03-04T10:00:00.000Z', expired: true, resendCount: 0, errorText: LONG, invitedBy: { name: LONG } }

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const noSidewaysScroll = () => expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)

const sized = (root: ParentNode) => {
  const boxes = [...root.querySelectorAll<HTMLElement>('input[type=checkbox]')].map((i) => i.closest('label')!)
  const controls = [...boxes, ...root.querySelectorAll<HTMLElement>('input[type=email], input:not([type]), button, a[href]')]
  expect(controls.length).toBeGreaterThan(0)
  for (const el of controls) {
    const box = el.getBoundingClientRect()
    if (box.width === 0) continue
    expect(box.height, el.outerHTML.slice(0, 120)).toBeGreaterThanOrEqual(43.5)
  }
  for (const el of root.querySelectorAll<HTMLElement>('input:not([type=checkbox]):not([type=hidden])')) {
    if (el.getBoundingClientRect().width <= 1) continue
    expect(parseFloat(getComputedStyle(el).fontSize), el.outerHTML.slice(0, 120)).toBeGreaterThanOrEqual(16)
  }
}

describe('at 375 px', () => {
  test('the invite form: targets, text size and the keyboard', async () => {
    await page.viewport(375, 700)
    document.documentElement.lang = 'de'
    const sent: unknown[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push(JSON.parse(init.body as string))
      return new Response(JSON.stringify({ success: false, code: 'self_grant', error: LONG }), { status: 403 })
    })
    const data = { units: [{ id: 'u', name: LONG }], customerWide: false, customerRoles: [{ key: 'auditor', labelDe: LONG, labelEn: LONG }] }
    const r = render(InvitePage, { props: { data: data as never } })
    noSidewaysScroll()
    const first = r.container.querySelector<HTMLInputElement>('form input')!
    first.focus()
    await userEvent.keyboard('Ada{Tab}Lovelace{Tab}ada@example.org')
    // the standing is chosen with the keyboard alone
    const standing = page.getByRole('combobox', { name: 'Stand im Gremium' })
    ;(standing.element() as HTMLElement).focus()
    await userEvent.keyboard('{Enter}')
    await expect.element(page.getByRole('option', { name: 'Gewähltes Mitglied' })).toBeVisible()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    await expect.element(standing).toHaveTextContent('Stimmberechtigtes Mitglied')
    const submit = page.getByRole('button', { name: 'Einladung senden' }).element() as HTMLElement
    submit.focus()
    await userEvent.keyboard('{Enter}')
    await expect.element(page.getByRole('alert')).toBeVisible()
    expect(sent).toEqual([expect.objectContaining({ firstName: 'Ada', standing: 'voting', unitId: 'u' })])
    sized(r.container)
    noSidewaysScroll()
  })

  test('the open invitations and the question', async () => {
    await page.viewport(375, 700)
    document.documentElement.lang = 'de'
    const data = { invites: [row], directoryUnavailable: true, truncated: true, error: null, maxResends: 5 }
    const r = render(PendingPage, { props: { data: data as never } })
    sized(r.container)
    noSidewaysScroll()
    await page.getByRole('button', { name: `Einladung an ${LONG} zurücknehmen` }).click()
    const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
    sized(dialog)
    noSidewaysScroll()
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth)
  })
})
