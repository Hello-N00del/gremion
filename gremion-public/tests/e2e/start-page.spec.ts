// gremion-public/tests/e2e/start-page.spec.ts
// The start page as it is served. Runs against a live server that can read its
// database: set PLAYWRIGHT_BASE_URL.

import { test, expect, type Page } from '@playwright/test';

async function open(page: Page) {
  const response = await page.goto('./');
  expect(response!.status()).toBe(200);
  await page.waitForLoadState('networkidle'); // dev servers inject CSS after `load`
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Selbstverwaltung zum Mitlesen.');
}

/** What sticks out to the right: the width of the page and of the heading's own content. */
async function widths(page: Page) {
  return page.evaluate(() => {
    const heading = document.querySelector('h1') as HTMLElement;
    return {
      page: document.documentElement.scrollWidth,
      heading: heading.scrollWidth,
      headingBox: heading.clientWidth,
    };
  });
}

// WCAG 1.4.10 Reflow. The heading is set in whatever the machine has for `system-ui`,
// so it is measured in a wide font as well.
for (const width of [320, 360, 389]) {
  test.describe(`Start page at ${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });

    for (const [font, css] of [
      ['its own font', ''],
      ['a wide font', 'h1, h1 * { font-family: monospace !important }'],
    ] as const) {
      test(`nothing is wider than the screen, in ${font}`, async ({ page }) => {
        await open(page);
        if (css) await page.addStyleTag({ content: css });
        const m = await widths(page);
        expect(m.heading).toBeLessThanOrEqual(m.headingBox);
        expect(m.page).toBeLessThanOrEqual(width);
      });
    }
  });
}

// From 390 px on the heading is not changed for narrow phones.
for (const [width, size] of [
  [390, '48px'],
  [1280, '60px'],
] as const) {
  test.describe(`Start page at ${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test(`sets the heading in ${size} and does not break its words`, async ({ page }) => {
      await open(page);
      const heading = page.getByRole('heading', { level: 1 });
      await expect(heading).toHaveCSS('font-size', size);
      await expect(heading).toHaveCSS('overflow-wrap', 'normal');
    });
  });
}

test.describe('Start page with scripts off', () => {
  test.use({ javaScriptEnabled: false });

  test('the served page marks "Übersicht" as open in the menu', async ({ page }) => {
    const response = await page.goto('./');
    expect(response!.status()).toBe(200);
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    await expect(nav.locator('[aria-current="page"]')).toHaveText('Übersicht');
  });
});
