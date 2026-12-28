// Issue #151: no Now Playing slide is drawn at more than 4x its natural size.
// Measured in a real layout, since the limit itself is CSS.
import { test, expect } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const tauriMockPath = path.resolve(__dirname, '..', 'tauri-mock.js');

async function openFullscreen(page, { album, artist, artistUrl, fill }) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript({ path: tauriMockPath });
  await page.addInitScript(({ album, artist, artistUrl, fill }) => {
    window.__E2E_ENGINE_DURATION__ = 120;
    const picture = (size, color) => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      g.fillStyle = color;
      g.fillRect(0, 0, size, size);
      return c.toDataURL();
    };
    window.__E2E_IMAGES__ = {
      album: picture(album, '#c2477f'),
      ...(artist ? { artist: picture(artist, '#2a8f86') } : {}),
      ...(artistUrl ? { artist: artistUrl } : {}),
    };
    window.__E2E_STORE_SEED__ = {
      ...(window.__E2E_STORE_SEED__ || {}),
      nowPlayingArtwork: { extraImages: false, extraImagesSet: false, info: false, fill },
    };
  }, { album, artist, artistUrl, fill });
  await page.goto('/');
  await page.waitForSelector('.sidebar');
  await page.locator('.nav .nav-btn').filter({ hasText: 'Library' }).click();
  await page.locator('.search-view-input').fill('a');
  await page.waitForTimeout(700);
  await page.locator('.ds-tab', { hasText: 'Tracks' }).first().click();
  const tableBtn = page.locator('button[title="Table view"]');
  if (await tableBtn.isVisible().catch(() => false)) await tableBtn.click();
  await page.locator('.track-row .col-title').first().dblclick();
  await page.locator('.nav .nav-btn').filter({ hasText: 'Now Playing' }).click();
  await page.locator('.np-action-btn[aria-label="Enter fullscreen"]').click();
  const view = page.locator('.audio-fs .now-playing-view');
  await expect(view).toBeVisible({ timeout: 5000 });
  return view;
}

const centre = (b) => [b.x + b.width / 2, b.y + b.height / 2];

test('fill: a 300px cover stops at 1200px, centred and still over its blurred copy', async ({ page }) => {
  const view = await openFullscreen(page, { album: 300, fill: true });
  const img = view.locator('.np-fill-img');
  await expect(img).toHaveClass(/np-slide-img--capped/);
  const box = await img.boundingBox();
  expect(box.width).toBeCloseTo(1200, 0);
  expect(box.height).toBeCloseTo(1080, 0);
  expect(centre(box)[0]).toBeCloseTo(960, 0);
  expect(centre(box)[1]).toBeCloseTo(540, 0);
  await expect(img).toHaveCSS('animation-name', 'none');
  await expect(view.locator('.np-slide .np-backdrop')).toHaveCount(1);

  // Narrow enough for 4x to cover: back to filling, camera move included.
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect(img).toHaveCSS('animation-name', /^np-kb-/);
  await expect(view.locator('.np-slide .np-backdrop')).toHaveCount(0);
  expect((await img.boundingBox()).width).toBeGreaterThanOrEqual(1099);
});

test('fill: a 1000px cover still fills the view and moves', async ({ page }) => {
  const view = await openFullscreen(page, { album: 1000, fill: true });
  const img = view.locator('.np-fill-img');
  await expect(img).toHaveCSS('animation-name', /^np-kb-/);
  expect((await img.boundingBox()).width).toBeGreaterThanOrEqual(1919);
  await expect(view.locator('.np-slide .np-backdrop')).toHaveCount(0);
});

test('framed: the frame keeps its size around a 100px cover drawn at 400px', async ({ page }) => {
  const view = await openFullscreen(page, { album: 100, fill: false });
  const img = view.locator('.np-xfade--art .np-art');
  await expect(img).toHaveClass(/np-slide-img--capped/);
  const box = await img.boundingBox();
  const frame = await view.locator('.np-xfade--art').boundingBox();
  expect(box.width).toBeCloseTo(400, 0);
  expect(box.height).toBeCloseTo(400, 0);
  expect(frame.width).toBeGreaterThan(600);
  expect(centre(box)[0]).toBeCloseTo(centre(frame)[0], 0);
  expect(centre(box)[1]).toBeCloseTo(centre(frame)[1], 0);
});

test('the limit holds on both sides of a crossfade', async ({ page }) => {
  await page.clock.install();
  const view = await openFullscreen(page, { album: 1000, artist: 200, fill: true });
  const imgs = view.locator('.np-fill-img');
  await expect(imgs).toHaveClass(/--kb-/);
  // Fails on any frame where the small picture is visible past 4x.
  await page.evaluate(() => {
    window.__over = 0;
    const check = () => {
      for (const el of document.querySelectorAll('.audio-fs .np-fill-img')) {
        if (el.naturalWidth === 200 && getComputedStyle(el).visibility !== 'hidden'
          && el.offsetWidth > 800) window.__over++;
      }
    };
    new MutationObserver(check).observe(document.querySelector('.audio-fs'), {
      subtree: true, childList: true, attributes: true,
    });
  });
  await page.clock.fastForward(20_500);
  const small = view.locator('.np-slide-img--capped');
  await expect(small).toHaveCount(1);
  expect((await small.boundingBox()).width).toBeCloseTo(800, 0);
  expect(await page.evaluate(() => window.__over)).toBe(0);
});

test('a slow picture leaves the previous one up until it has loaded', async ({ page }) => {
  await page.clock.install();
  // The artist photo is a remote image that answers only when released.
  let release;
  const released = new Promise((r) => { release = r; });
  await page.route('https://slow.test/artist.gif', async (route) => {
    await released;
    await route.fulfill({
      contentType: 'image/gif',
      body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
    });
  });
  const view = await openFullscreen(page, { album: 1000, artistUrl: 'https://slow.test/artist.gif', fill: true });
  const layers = view.locator('.np-xfade--backdrop .np-xfade-layer');
  await expect(view.locator('.np-fill-img')).toHaveClass(/--kb-/);
  await page.clock.fastForward(20_500);
  await expect(layers).toHaveCount(2);
  await page.clock.fastForward(3_000); // well past the 700ms prune
  await expect(layers).toHaveCount(2);
  await expect(layers.first()).toHaveCSS('opacity', '1');
  await expect(layers.last()).toHaveClass(/np-xfade-layer--enter/);

  release();
  await expect(layers.last().locator('.np-fill-img')).toHaveClass(/--capped/);
  await page.clock.fastForward(1_000);
  await expect(layers).toHaveCount(1);
  await expect(layers).not.toHaveClass(/--enter/);
});
