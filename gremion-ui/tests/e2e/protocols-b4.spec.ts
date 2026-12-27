import { test, expect } from '@playwright/test'

const COMMITTEE_ID = process.env.TEST_COMMITTEE_ID ?? 'test-committee-id'

test.describe('B4 — Meeting Minutes', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/auth/login')
    await page.fill('[name="email"]', process.env.TEST_ADMIN_EMAIL ?? 'admin@test.local')
    await page.fill('[name="password"]', process.env.TEST_ADMIN_PASSWORD ?? 'admin')
    await page.click('[type="submit"]')
    await page.waitForURL('/')
  })

  test('admin can create a protocol', async ({ page }) => {
    await page.goto(`/members/committees/${COMMITTEE_ID}/protokolle/new`)
    await page.fill('[name="title"]', 'E2E Testprotokoll')
    await page.fill('[name="meetingDate"]', '2026-04-20')
    await page.click('[type="submit"]')
    await expect(page).toHaveURL(/\/members\/committees\/.+\/protokolle\/.+/)
    await expect(page.locator('text=E2E Testprotokoll')).toBeVisible()
    await expect(page.locator('text=Entwurf')).toBeVisible()
  })

  test('protocol list shows new protocol as draft', async ({ page }) => {
    await page.goto(`/members/committees/${COMMITTEE_ID}/protokolle`)
    await expect(page.locator('text=E2E Testprotokoll')).toBeVisible()
    await expect(page.locator('text=Entwurf')).toBeVisible()
  })

  // A decision nobody has voted on yet (0/0/0) is a placeholder, not a decision, so it can be
  // added even before the attendance is recorded. It is stored and listed, then deleted again
  // so that the submit test below is not blocked by a resolution without a vote. (A decision
  // with votes needs members marked present, which this fixture does not seed.)
  test('admin can add a resolution without a vote and delete it', async ({ page }) => {
    await page.goto(`/members/committees/${COMMITTEE_ID}/protokolle`)
    await page.click('text=E2E Testprotokoll')
    await page.click('text=+ Beschluss hinzufügen')
    await page.fill('[placeholder="Beschlusstext"]', 'Testbeschluss: noch ohne Abstimmung')
    await page.getByLabel('Ja', { exact: true }).fill('0')
    await page.getByLabel('Nein', { exact: true }).fill('0')
    await page.getByLabel('Enthaltung', { exact: true }).fill('0')
    await page.getByRole('button', { name: 'Speichern', exact: true }).click()
    await expect(page.getByText('Testbeschluss: noch ohne Abstimmung')).toBeVisible()
    await page.click('text=✕')
    await expect(page.getByText('Testbeschluss: noch ohne Abstimmung')).not.toBeVisible()
  })

  // A decision has to fit the meeting: this protocol has no recorded attendance, so a
  // count far above any roster is refused (not quorate, or more votes than members
  // present), with a German message, and nothing is stored. The post-condition is the
  // stored list, not the form: the open form may still show a computed preview.
  test('admin cannot save a decision that does not fit the attendance', async ({ page }) => {
    const created: number[] = []
    page.on('response', (res) => {
      if (res.request().method() === 'POST' && /\/api\/protocols\/[^/]+\/resolutions$/.test(res.url())) {
        created.push(res.status())
      }
    })
    await page.goto(`/members/committees/${COMMITTEE_ID}/protokolle`)
    await page.click('text=E2E Testprotokoll')
    await page.click('text=+ Beschluss hinzufügen')
    await page.fill('[placeholder="Beschlusstext"]', 'Testbeschluss: Einstimmig angenommen')
    await page.getByLabel('Ja', { exact: true }).fill('999')
    await page.getByLabel('Nein', { exact: true }).fill('0')
    await page.getByLabel('Enthaltung', { exact: true }).fill('0')
    await page.getByRole('button', { name: 'Speichern', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText(/Nicht beschlussfähig|übersteigen/)
    // No verdict next to the refusal, and no request that stored the decision.
    await expect(page.getByText('Angenommen')).not.toBeVisible()
    expect(created.filter((status) => status === 201)).toEqual([])
    // Nothing was stored: the decision is not in the list after a reload either.
    await page.reload()
    await expect(page.getByText('Testbeschluss: Einstimmig angenommen')).not.toBeVisible()
  })

  test('admin can submit protocol for vote', async ({ page }) => {
    await page.goto(`/members/committees/${COMMITTEE_ID}/protokolle`)
    await page.click('text=E2E Testprotokoll')
    await page.click('text=Zur Abstimmung einreichen')
    await expect(page.locator('text=Eingereicht')).toBeVisible()
    await expect(page.locator('iframe[title="Protokoll bearbeiten"]')).not.toBeVisible()
  })

  // Minutes that are not published are read by the committee and the administrators only. Those of the tests
  // above are submitted by now: a guest who is not on the committee does not find them in the list, and their
  // record answers 404.
  test('guest does not read submitted minutes', async ({ page }) => {
    // As the administrator: the address of the record, which answers, so the 404 below is about the reader.
    await page.goto(`/members/committees/${COMMITTEE_ID}/protokolle`)
    await page.click('text=E2E Testprotokoll')
    await page.waitForURL(/\/protokolle\/[0-9a-f-]{36}$/)
    const record = `/api/protocols/${new URL(page.url()).pathname.split('/').pop()}`
    expect((await page.request.get(record)).status()).toBe(200)

    await page.goto('/auth/logout')
    await page.goto('/auth/login')
    await page.fill('[name="email"]', process.env.TEST_GUEST_EMAIL ?? 'guest@test.local')
    await page.fill('[name="password"]', process.env.TEST_GUEST_PASSWORD ?? 'guest')
    await page.click('[type="submit"]')
    await page.waitForURL('/')

    // The list of all committees' minutes, the one a guest can open.
    await page.goto('/protokolle')
    await expect(page.locator('h1', { hasText: 'Protokolle' })).toBeVisible()
    await expect(page.getByText('E2E Testprotokoll')).toHaveCount(0)
    expect((await page.request.get(record)).status()).toBe(404)
  })

  test('Beschlussregister shows published resolutions', async ({ page }) => {
    await page.goto(`/members/committees/${COMMITTEE_ID}/beschluesse`)
    await expect(page.locator('h2', { hasText: 'Beschlussregister' })).toBeVisible()
  })
})
