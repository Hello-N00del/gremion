// gremion-public/tests/e2e/public-portal.spec.ts
// Playwright E2E tests for the public portal.
// These run against a live server — set PLAYWRIGHT_BASE_URL to the target.

import { test, expect } from '@playwright/test';

// ── Home page ─────────────────────────────────────────────────────────────────

test.describe('Home page', () => {
  test('renders the portal heading', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Öffentliches Portal/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Selbstverwaltung zum Mitlesen');
  });

  test('has a skip-to-content link as first focusable element', async ({ page }) => {
    await page.goto('/');
    // Tab once from the top of the page — the skip link should be reachable
    await page.keyboard.press('Tab');
    const focused = page.locator(':focus');
    await expect(focused).toHaveAttribute('href', '#main-content');
  });

  test('main navigation links are present', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    for (const name of ['Übersicht', 'Organisation', 'Protokolle', 'Kontakt']) {
      await expect(nav.getByRole('link', { name })).toBeVisible();
    }
  });

  // The server writes the links relative to the page, the client from the root.
  test('nav links point to the parts of the start page', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    for (const name of ['Übersicht', 'Organisation', 'Protokolle', 'Kontakt']) {
      await expect(nav.getByRole('link', { name })).toHaveAttribute('href', new RegExp(`#${name.toLowerCase()}$`));
    }
  });

  test('page has accessible main landmark', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#main-content')).toBeVisible();
  });
});

// ── Navigation ────────────────────────────────────────────────────────────────

test.describe('Navigation', () => {
  for (const name of ['Protokolle', 'Kontakt']) {
    test(`from another page, "${name}" leads to its part of the start page`, async ({ page }) => {
      await page.goto('/kontakt');
      await page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name }).click();
      await expect(page).toHaveURL(new RegExp(`/#${name.toLowerCase()}$`));
      await expect(page.locator(`#${name.toLowerCase()}`)).toBeInViewport();
    });
  }
});

// ── Protokolle ────────────────────────────────────────────────────────────────

test.describe('Protokolle (/protokolle)', () => {
  test('renders the page heading', async ({ page }) => {
    await page.goto('/protokolle');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Protokolle');
  });

  test('shows empty state or protocol list — no unhandled error', async ({ page }) => {
    const response = await page.goto('/protokolle');
    expect(response?.status()).toBeLessThan(500);
  });

  test('a long committee name does not widen the page on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/protokolle');
    const choice = page.locator('#ausschuss-filter');
    test.skip((await choice.count()) === 0, 'no committees: no filter rendered');
    await choice.evaluate((select: HTMLSelectElement) => {
      select.add(new Option('Ausschuss ' + 'für sehr lange Namen '.repeat(4)));
    });
    const box = (await choice.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
});

// ── Kontakt ───────────────────────────────────────────────────────────────────

test.describe('Kontakt (/kontakt)', () => {
  test('renders the page heading', async ({ page }) => {
    await page.goto('/kontakt');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Kontakt');
  });

  test('has Kontaktdaten section', async ({ page }) => {
    await page.goto('/kontakt');
    await expect(page.getByRole('heading', { name: 'Kontaktdaten' })).toBeVisible();
  });

  test('has Impressum section', async ({ page }) => {
    await page.goto('/kontakt');
    await expect(page.getByRole('heading', { name: 'Impressum' })).toBeVisible();
  });
});

// ── 404 handling ──────────────────────────────────────────────────────────────

test.describe('404 handling', () => {
  test('unknown routes return 404', async ({ request }) => {
    const response = await request.get('/gibts-nicht-' + Date.now());
    expect(response.status()).toBe(404);
  });

  test('unknown protocol id returns 404', async ({ request }) => {
    const response = await request.get('/protokolle/999999999');
    expect(response.status()).toBe(404);
  });
});

// ── Accessibility ─────────────────────────────────────────────────────────────

test.describe('Accessibility', () => {
  test('home page has correct lang attribute (de)', async ({ page }) => {
    await page.goto('/');
    const htmlLang = await page.locator('html').getAttribute('lang');
    expect(htmlLang).toBe('de');
  });

  test('home page has a unique h1', async ({ page }) => {
    await page.goto('/');
    const h1s = page.locator('h1');
    await expect(h1s).toHaveCount(1);
  });

  test('protokolle page has a unique h1', async ({ page }) => {
    await page.goto('/protokolle');
    const h1s = page.locator('h1');
    await expect(h1s).toHaveCount(1);
  });

  test('kontakt page has a unique h1', async ({ page }) => {
    await page.goto('/kontakt');
    const h1s = page.locator('h1');
    await expect(h1s).toHaveCount(1);
  });
});
