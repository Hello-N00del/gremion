/**
 * Handover module, end to end against a RUNNING system (the test customer, after the redeploy).
 *
 * Written here, EXECUTED by the operator once the module is enabled for the test customer (docs/runbooks/handover-enable.md,
 * step "run the end-to-end spec"). It is never a substitute for the checks of the repository: it proves what only a
 * real browser against the running install can show (the login and the step-up through the identity provider, the
 * phone layout, the file the PDF route sends).
 *
 *   an admin creates a track bound to a unit and starts a handover event;
 *   the outgoing person, on a 375 px wide phone, fills the playbook (no horizontal scroll, touch targets of 44 px);
 *   the event goes READY and HANDOFF; the outgoing and the incoming person sign (each with a fresh step-up);
 *   the sealed handover opens, and its PDF downloads as a real PDF.
 *
 * Environment (names only; the values are the operator's and never stored in the repository):
 *   HANDOVER_E2E_BASE_URL                                the test customer's address. UNSET: the whole file is skipped with a printed reason.
 *   HANDOVER_E2E_ADMIN_USER / _PASS                      an install admin (role it-admin)
 *   HANDOVER_E2E_OUTGOING_USER / _PASS / _NAME           the outgoing person: a member of the unit; _NAME is how the pickers show them
 *   HANDOVER_E2E_INCOMING_USER / _PASS / _NAME           the incoming person: a member of the same unit
 *   HANDOVER_E2E_UNIT                                    the name of the unit both belong to ("Ganzes Gremium: <name>" in the binding picker)
 * The step-up before a signature is answered with the account's password: use test accounts whose step-up asks for nothing more.
 * With the base URL set, a missing variable FAILS every test: an unconfigured run cannot pass vacuously.
 * The track this spec creates is left in place (a sealed handover cannot be deleted); it is named with a time stamp.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test'

const BASE = process.env.HANDOVER_E2E_BASE_URL
const SKIP_REASON = 'HANDOVER_E2E_BASE_URL is not set: the handover end-to-end spec runs against the running test customer and is skipped without it'
if (!BASE) console.log(`[handover.spec] ${SKIP_REASON}`)

const ENV_KEYS = [
  'HANDOVER_E2E_ADMIN_USER',
  'HANDOVER_E2E_ADMIN_PASS',
  'HANDOVER_E2E_OUTGOING_USER',
  'HANDOVER_E2E_OUTGOING_PASS',
  'HANDOVER_E2E_OUTGOING_NAME',
  'HANDOVER_E2E_INCOMING_USER',
  'HANDOVER_E2E_INCOMING_PASS',
  'HANDOVER_E2E_INCOMING_NAME',
  'HANDOVER_E2E_UNIT',
] as const
const missingEnv = ENV_KEYS.filter((k) => !process.env[k])

type Who = 'admin' | 'outgoing' | 'incoming'
const CREDS: Record<Who, { user: string; pass: string }> = {
  admin: { user: process.env.HANDOVER_E2E_ADMIN_USER ?? '', pass: process.env.HANDOVER_E2E_ADMIN_PASS ?? '' },
  outgoing: { user: process.env.HANDOVER_E2E_OUTGOING_USER ?? '', pass: process.env.HANDOVER_E2E_OUTGOING_PASS ?? '' },
  incoming: { user: process.env.HANDOVER_E2E_INCOMING_USER ?? '', pass: process.env.HANDOVER_E2E_INCOMING_PASS ?? '' },
}
const UNIT = process.env.HANDOVER_E2E_UNIT ?? ''
const OUTGOING_NAME = process.env.HANDOVER_E2E_OUTGOING_NAME ?? ''
const INCOMING_NAME = process.env.HANDOVER_E2E_INCOMING_NAME ?? ''
const TRACK_NAME = `E2E Leitfaden ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`
const PHONE = { width: 375, height: 812 }
const TOUCH_TARGET_MIN = 44

test.describe.configure({ mode: 'serial' })
test.skip(!BASE, SKIP_REASON)
test.use({ baseURL: BASE })

function requireEnv() {
  expect(missingEnv, `missing environment: ${missingEnv.join(', ')}`).toEqual([])
}

const state = { trackUrl: '', eventUrl: '' }

async function signIn(page: Page, who: Who) {
  requireEnv()
  await page.goto('/')
  // The app bounces to the identity provider's login page.
  await page.locator('#username').waitFor()
  await page.locator('#username').fill(CREDS[who].user)
  await page.locator('#password').fill(CREDS[who].pass)
  await page.locator('button[name="login"]').click()
  await page.waitForURL((url) => url.origin === new URL(BASE!).origin && !url.pathname.startsWith('/auth'))
}

async function person(browser: Browser, who: Who, viewport?: { width: number; height: number }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: BASE, ...(viewport ? { viewport } : {}), acceptDownloads: true })
  const page = await context.newPage()
  await signIn(page, who)
  return { context, page }
}

/** The two checks of the phone rules: no horizontal scroll, and every button and link of the page at least 44 px high. */
async function expectPhoneLayout(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'the page scrolls horizontally on a 375 px phone').toBeLessThanOrEqual(0)
  const { checked, small } = await page.evaluate((min) => {
    const found: string[] = []
    let count = 0
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main button, main .btn, main input[type="submit"]'))) {
      const box = el.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      count += 1
      if (box.height < min - 0.5) found.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" is ${Math.round(box.height)} px high`)
    }
    return { checked: count, small: found }
  }, TOUCH_TARGET_MIN)
  // a selector that matches nothing would pass for the wrong reason
  expect(checked, 'no button or link of the page was measured').toBeGreaterThan(0)
  expect(small, 'touch targets under 44 px').toEqual([])
}

/** Signs on the event page. The step-up goes through the identity provider and comes back to the same page. */
async function sign(page: Page, who: Who, capacity: string) {
  await page.goto(state.eventUrl)
  const form = page.locator('form.sign-form')
  await form.getByLabel('In welcher Funktion?').fill(capacity)
  await form.getByRole('button', { name: 'Jetzt unterschreiben' }).click()
  // a stale login is sent to the step-up: confirm it and come back
  const stepUp = page.locator('#password')
  if (await stepUp.isVisible({ timeout: 8000 }).catch(() => false)) {
    // this spec confirms the login with the password only; a realm that asks the test account for a second factor
    // cannot be driven from here, and the spec says so instead of waiting for a timeout
    expect(await page.locator('#otp, input[name="otp"]').count(), 'the step-up asks for a second factor: use test accounts whose step-up is the password').toBe(0)
    await stepUp.fill(CREDS[who].pass)
    await page.locator('button[name="login"]').click()
    await page.waitForURL((url) => url.origin === new URL(BASE!).origin && url.pathname.startsWith('/handover'))
  }
  if (await page.locator('form.sign-form').isVisible().catch(() => false)) {
    await page.locator('form.sign-form').getByLabel('In welcher Funktion?').fill(capacity)
    await page.locator('form.sign-form').getByRole('button', { name: 'Jetzt unterschreiben' }).click()
  }
  await expect(page.getByText(/Unterschrieben am/).first()).toBeVisible()
}

test('an admin creates a track bound to a unit and starts a handover from it', async ({ browser }) => {
  const { context, page } = await person(browser, 'admin')
  try {
    await page.goto('/handover/admin')
    await page.getByLabel('Name', { exact: true }).fill(TRACK_NAME)
    await page.getByLabel(`Ganzes Gremium: ${UNIT}`).check()
    await page.getByRole('button', { name: 'Leitfaden anlegen' }).click()
    await expect(page.getByText('Der Leitfaden ist angelegt.')).toBeVisible()

    await page.goto('/handover')
    await page.getByRole('link', { name: 'Leitfaden öffnen' }).first().waitFor()
    const card = page.locator('article, li, .card').filter({ hasText: TRACK_NAME }).first()
    await card.getByRole('link', { name: 'Leitfaden öffnen' }).click()
    await page.waitForURL(/\/handover\/tracks\//)
    state.trackUrl = new URL(page.url()).pathname

    await page.goto('/handover/events/new')
    await page.getByLabel('Leitfaden', { exact: true }).selectOption({ label: TRACK_NAME })
    await page.getByLabel('Abgebende Person').selectOption({ label: OUTGOING_NAME })
    await page.getByLabel('Nachfolge (kann auch später benannt werden)').selectOption({ label: INCOMING_NAME })
    await page.getByRole('button', { name: 'Übergabe anlegen' }).click()
    await page.waitForURL(/\/handover\/events\/[0-9a-f-]{36}/)
    state.eventUrl = new URL(page.url()).pathname
  } finally {
    await context.close()
  }
})

test('the outgoing person fills the playbook on a phone: no horizontal scroll, touch targets of 44 px', async ({ browser }) => {
  const { context, page } = await person(browser, 'outgoing', PHONE)
  try {
    await page.goto(state.trackUrl)
    await expectPhoneLayout(page)
    await page.getByLabel('Art des Abschnitts').selectOption({ label: 'Wo was liegt' })
    await page.getByLabel('Titel des Abschnitts').fill('Ablage')
    await page.getByRole('button', { name: 'Abschnitt hinzufügen' }).click()
    await expect(page.getByText('Ablage', { exact: true }).first()).toBeVisible()
    await page.getByRole('button', { name: 'Bearbeiten' }).first().click()
    await page.getByLabel('Text für Ablage').fill('Der Ordner steht im Büro, zweites Regal.')
    await page.getByRole('button', { name: 'Speichern' }).first().click()
    await expect(page.getByText('Der Ordner steht im Büro, zweites Regal.')).toBeVisible()
    await expectPhoneLayout(page)

    await page.goto(state.eventUrl)
    await expectPhoneLayout(page)
    await page.getByRole('button', { name: 'Als bereit markieren' }).click()
    await expect(page.getByRole('button', { name: 'Übergabe beginnen' })).toBeVisible()
    await page.getByRole('button', { name: 'Übergabe beginnen' }).click()
    await expect(page.locator('form.sign-form, :text("Noch nicht unterschrieben")').first()).toBeVisible()
    await expectPhoneLayout(page)
  } finally {
    await context.close()
  }
})

test('the outgoing and the incoming person sign; the last signature seals the handover', async ({ browser }) => {
  const outgoing = await person(browser, 'outgoing', PHONE)
  try {
    await sign(outgoing.page, 'outgoing', 'Vorsitz')
    await expectPhoneLayout(outgoing.page)
  } finally {
    await outgoing.context.close()
  }
  const incoming = await person(browser, 'incoming', PHONE)
  try {
    await sign(incoming.page, 'incoming', 'Nachfolge')
    await expect(incoming.page.getByText('Diese Übergabe ist unterschrieben und versiegelt.')).toBeVisible()
  } finally {
    await incoming.context.close()
  }
})

test('the sealed handover opens, is verified, and its PDF downloads as a real PDF', async ({ browser }) => {
  const { context, page } = await person(browser, 'outgoing')
  try {
    await page.goto(state.eventUrl)
    await page.getByRole('link', { name: 'Versiegelte Übergabe ansehen' }).click()
    await page.waitForURL(/\/handover\/snapshots\//)
    await expect(page.getByText('Unverändert: Die Inhalte passen zur Prüfsumme.')).toBeVisible()
    await expect(page.getByText('Der Ordner steht im Büro, zweites Regal.')).toBeVisible()
    const download = page.waitForEvent('download')
    await page.getByRole('link', { name: 'Als PDF herunterladen' }).click()
    const file = await download
    expect(file.suggestedFilename()).toMatch(/^handover(-\d{4}-\d{2}-\d{2})?\.pdf$/)
    const stream = await file.createReadStream()
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    const bytes = Buffer.concat(chunks)
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(bytes.byteLength).toBeGreaterThan(500)
  } finally {
    await context.close()
  }
})
