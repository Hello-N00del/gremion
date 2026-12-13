/**
 * "Modul nicht aktiv" on a direct page load, end to end against a RUNNING system.
 *
 * A document request for a switched-off module's page is answered with the notice under the module's own address.
 * What only a real browser shows: after the page has hydrated, the notice still names the module (and, for a module
 * only the operator switches on, still offers no link to the module list).
 *
 * Environment (names only; the values are the operator's and never stored in the repository):
 *   E2E_BASE_URL / E2E_ADMIN_USER / E2E_ADMIN_PASS   the install and an admin account (role it-admin)
 *   MODULE_OFF_E2E_PATH                              the page of a module that is switched off there, e.g. /handover. UNSET: skipped with a printed reason.
 *   MODULE_OFF_E2E_NAME                              how the notice names that module (its display name)
 *   MODULE_OFF_E2E_OPERATOR_ONLY                     "1" when only the operator switches that module on (no link to the module list)
 * With MODULE_OFF_E2E_PATH set, a missing variable FAILS the test: an unconfigured run cannot pass vacuously.
 */
import { test, expect, type Page } from '@playwright/test'

const PATH = process.env.MODULE_OFF_E2E_PATH
const SKIP_REASON = 'MODULE_OFF_E2E_PATH is not set: the module-off end-to-end spec runs against a running install and is skipped without it'
if (!PATH) console.log(`[module-off.spec] ${SKIP_REASON}`)

const ENV_KEYS = ['E2E_BASE_URL', 'E2E_ADMIN_USER', 'E2E_ADMIN_PASS', 'MODULE_OFF_E2E_NAME'] as const
const missingEnv = ENV_KEYS.filter((k) => !process.env[k])

test.use({ baseURL: process.env.E2E_BASE_URL })

async function signInAsAdmin(page: Page) {
  await page.goto('/')
  await page.locator('#username').waitFor()
  await page.locator('#username').fill(process.env.E2E_ADMIN_USER!)
  await page.locator('#password').fill(process.env.E2E_ADMIN_PASS!)
  await page.locator('button[name="login"]').click()
  await page.waitForURL((url) => url.origin === new URL(process.env.E2E_BASE_URL!).origin && !url.pathname.startsWith('/auth'))
}

test.describe('module-off notice on a direct load', () => {
  test.skip(!PATH, SKIP_REASON)

  test('names the module before and after hydration', async ({ page }) => {
    expect(missingEnv, `missing environment: ${missingEnv.join(', ')}`).toEqual([])
    const name = process.env.MODULE_OFF_E2E_NAME!
    await signInAsAdmin(page)
    const response = await page.goto(PATH!)
    expect(response!.status()).toBe(403)

    const notice = page.getByTestId('module-off')
    await expect(notice.locator('strong')).toHaveText(name)
    // Let the client hydrate (the same wait the other specs use), then read the notice again: it must be the same module.
    await page.waitForLoadState('networkidle')
    await expect(notice.locator('strong')).toHaveText(name)
    // The link to the module list is found by its address, so the check does not depend on the page language.
    const manageLink = notice.locator('a[href="/systemstatus"]')
    if (process.env.MODULE_OFF_E2E_OPERATOR_ONLY === '1') {
      await expect(manageLink).toHaveCount(0)
    } else {
      await expect(manageLink).toHaveCount(1)
    }
  })
})
