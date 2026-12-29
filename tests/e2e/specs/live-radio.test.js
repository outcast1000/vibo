import { test, expect } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const tauriMockPath = path.resolve(__dirname, '..', 'tauri-mock.js');

// A restored queue holding a live station and a song: the station shows as
// live, rates the song on the air, and a drop reconnects instead of advancing.
test('a live station plays as a station, not as a song', async ({ page }) => {
  await page.addInitScript({ path: tauriMockPath });
  await page.addInitScript(() => {
    window.__E2E_ENGINE_DURATION__ = 600;
    const real = window.__TAURI_INTERNALS__.invoke;
    const track = (title, file, extra) => ({ title, artist: '', album: null, duration_secs: null, file, thumb: null, ...extra });
    window.__TAURI_INTERNALS__.invoke = (cmd, args, opts) => cmd === 'main_playlist_read'
      ? Promise.resolve({
          manifest: {
            version: 1, title: 'Radio', type: 'custom', created_at: '', created_by: null, cover: null,
            tracks: [track('Groove Station', 'https://ice.example/groove', { is_live: true }), track('A Song', 'https://x.example/a.mp3', { artist: 'Someone', duration_secs: 200 })],
          },
          state: { queueIndex: 0, queueMode: 'normal' }, thumbs: [],
        })
      : real(cmd, args, opts);
  });
  await page.goto('/');
  await page.waitForSelector('.queue-item');
  await expect(page.locator('.queue-item').first().locator('.queue-item-duration')).toHaveText('Live');

  await page.locator('.queue-item').first().dblclick();
  const plays = () => page.evaluate(() => window.__TEST_ENGINE__.calls.filter((c) => c.cmd === 'engine_play').map((c) => c.args.trackKey));
  await expect.poll(async () => (await plays()).length).toBe(1);
  const bar = page.locator('footer.now-playing');
  await expect(bar.locator('.now-title')).toContainText('Groove Station');
  await expect(bar.locator('.now-seek-total')).toHaveText('Live');
  // The engine is told it is live, so its waveform capture appends across reconnects.
  expect(await page.evaluate(() => window.__TEST_ENGINE__.calls.find((c) => c.cmd === 'engine_play').args.live)).toBe(true);
  // The seek bar shows the last two minutes heard once the engine has some.
  await expect(bar.locator('.now-seek-track canvas')).toHaveCount(0);
  await page.evaluate(() => { window.__E2E_LIVE_WAVE__ = { rms: [0.2, 0.5, 0.3], headSecs: 3.4 }; });
  await expect(bar.locator('.now-seek-track canvas')).toHaveCount(1);
  // No song named yet, so nothing to rate. (Never a download either:
  // decideDownload returns no plan for a live stream — liveStream.test.tsx.)
  await expect(bar.locator('.now-like-col button')).toHaveCount(0);

  await page.evaluate(() => window.__TEST_ENGINE__.emit('engine-icy-title', { trackKey: window.__TEST_ENGINE__.current.trackKey, title: 'Air - Alpha Beta Gaga' }));
  await expect(bar.locator('.now-artist-album')).toContainText('Air - Alpha Beta Gaga');
  await expect(bar.locator('.now-like-col button')).toHaveCount(1);
  // Once a title arrives, the songs heard replace the waveform; a song's block
  // opens a menu and leaves the station playing.
  await expect(bar.locator('.now-seek-track canvas')).toHaveCount(0);
  await expect(bar.locator('.station-block--song')).toHaveCount(1);
  const block = bar.locator('.station-block--song .station-block-main');
  await expect(block).toHaveAttribute('aria-label', 'Air - Alpha Beta Gaga: song menu');
  await page.evaluate(() => {
    window.__MENU_ITEMS__ = [];
    const real = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (cmd, args, opts) => {
      if (cmd === 'plugin:menu|new' && args?.options?.text) window.__MENU_ITEMS__.push(args.options.text);
      return real(cmd, args, opts);
    };
  });
  await block.dispatchEvent('click', { detail: 1 });
  await expect.poll(() => page.evaluate(() => window.__MENU_ITEMS__)).toContain('Play this song');
  // The quick like, for blocks too narrow for a heart.
  expect(await page.evaluate(() => window.__MENU_ITEMS__)).toContain('Like');
  expect((await plays()).length).toBe(1);
  expect(await page.evaluate(() => window.__TEST_ENGINE__.calls.filter((c) => c.cmd === 'engine_stop').length)).toBe(0);
  // The station's row keeps the heart's slot, so the artwork lines up.
  const artX = await page.locator('.queue-item-art-wrapper').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)));
  expect(Math.abs(artX[0] - artX[1])).toBeLessThanOrEqual(1);

  await page.evaluate(() => window.__TEST_ENGINE__.emit('engine-ended', { trackKey: window.__TEST_ENGINE__.current.trackKey }));
  await expect.poll(async () => (await plays()).length).toBe(2);
  const keys = await plays();
  expect(keys[1]).toBe(keys[0]);
  await expect(bar.locator('.now-title')).toContainText('Groove Station');
});
