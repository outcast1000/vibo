// The last queued track can't be played: the auto-skip finds the queue finished
// and auto-continue takes over. Its pick is asked for the track that failed —
// asked for the song before it, the pick came back "outdated" and was dropped,
// leaving silence.
import { test, expect } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const tauriMockPath = path.resolve(__dirname, '..', 'tauri-mock.js');

// "fast" fails before React commits the failed track, "slow" well after the
// skip that moved to it.
for (const [name, lookupMs] of [['fast', 0], ['slow', 100]]) {
  test(`auto-continue plays on when the last track fails (${name} lookup)`, async ({ page }) => {
    await page.addInitScript({ path: tauriMockPath });
    await page.addInitScript((ms) => {
      window.__E2E_STORE_SEED__ = { onboardingComplete: true, autoContinueEnabled: true };
      const base = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async function (cmd, args) {
        if (cmd === 'find_tracks_by_metadata') {
          if (ms) await new Promise((r) => setTimeout(r, ms));
          return [];
        }
        if (cmd === 'get_auto_continue_track') {
          await new Promise((r) => setTimeout(r, 50));
          return (await base('get_tracks_by_ids', { trackIds: [3] }))[0];
        }
        return base(cmd, args);
      };
    }, lookupMs);
    await page.goto('/');
    await page.waitForSelector('.sidebar');

    // Artist A's list ends with "Plugin Song", whose demo:// link no plugin plays.
    await page.getByRole('button', { name: 'Library' }).click();
    await page.locator('.search-view .ds-tab', { hasText: 'Artists' }).click();
    await page.locator('.search-view .artist-card', { hasText: 'Artist A' }).click();
    await expect(page.locator('.artist-detail .track-list .track-row').last()).toContainText('Plugin Song');
    await page.locator('.detail-hero').getByRole('button', { name: /^Play/ }).first().click();

    await expect.poll(() => page.evaluate(() => window.__TEST_ENGINE__.calls
      .filter((c) => c.cmd === 'engine_play')
      .map((c) => c.args.source.path)
      .some((p) => p.includes('Third Song')))).toBe(true);
    await expect(page.locator('.ds-modal-overlay')).toHaveCount(0);
  });
}
