// Layout in windows narrower than the default 1024px: nothing in the caption
// bar covers anything else, the view tab bars keep their controls on screen,
// and a track table's Duration header sits over its values.
import { test, expect } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const tauriMockPath = path.resolve(__dirname, '..', 'tauri-mock.js');

async function open(page, width) {
  await page.setViewportSize({ width, height: 800 });
  await page.addInitScript({ path: tauriMockPath });
  await page.addInitScript(() => { window.__E2E_VA__ = true; });
  await page.goto('/');
  await page.waitForSelector('.sidebar');
}

for (const width of [1024, 1001, 1000, 900, 720, 640, 560]) {
  test(`the search box covers no caption-bar button at ${width}px`, async ({ page }) => {
    await open(page, width);
    const search = await page.locator('.central-search-container input').boundingBox();
    const bell = await page.getByRole('button', { name: /^Notifications/ }).first().boundingBox();
    const brand = await page.locator('.caption-brand').boundingBox();
    expect(search.x).toBeGreaterThanOrEqual(brand.x + brand.width);
    expect(search.x + search.width).toBeLessThanOrEqual(bell.x);
    expect(search.width).toBeGreaterThan(120);
  });
}

for (const [button, view] of [['Library', '.search-view'], ['History', '.history-view']]) {
  test(`${button}'s view buttons stay on screen in a narrow window`, async ({ page }) => {
    await open(page, 640);
    await page.locator('.sidebar').getByRole('button', { name: button }).click();
    const bar = page.locator(`${view} .ds-tabs--view`).first();
    const barBox = await bar.boundingBox();
    const toggle = await bar.locator('.view-mode-toggle').boundingBox();
    expect(toggle.x + toggle.width).toBeLessThanOrEqual(barBox.x + barBox.width);
    expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test('the Duration header lines up with its values', async ({ page }) => {
  await open(page, 1200);
  await page.getByRole('button', { name: 'Library' }).click();
  await page.locator('.search-view .ds-tab', { hasText: 'Artists' }).click();
  await page.locator('.search-view .artist-card', { hasText: 'Artist A' }).click();
  // Right edges of the text itself, not of the cells (those always match).
  const right = (sel) => page.locator(sel).first().evaluate(el => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return r.getBoundingClientRect().right;
  });
  await page.waitForSelector('.artist-detail .track-row .col-duration');
  const header = await right('.artist-detail .track-header .col-duration');
  const value = await right('.artist-detail .track-row .col-duration');
  expect(Math.abs(header - value)).toBeLessThanOrEqual(1);
});
