// Home's "Continue from …" card: a worker plugin hands the host the session
// another device left (`api.continuity.onFetch`); the card names it, a click
// replaces the queue on the entry that device was on and plays it from where
// that device paused, and × puts it away.
import { test, expect } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const tauriMockPath = path.resolve(__dirname, '..', 'tauri-mock.js');

const PLUGIN = {
  id: 'continuity-demo',
  manifest: {
    id: 'continuity-demo',
    name: 'Continuity Demo',
    version: '1.0.0',
    author: 'e2e',
    description: 'Hands over a session',
    runtime: 'worker',
    permissions: [],
  },
  code: `
function activate(api) {
  api.continuity.onFetch(function () {
    return {
      deviceId: 'phone', deviceName: 'Pixel 8', state: 'paused', positionSecs: 42,
      index: 1, queueIndex: 4, queueLength: 9, updatedAt: Math.floor(Date.now() / 1000) - 600,
      servers: [{ ref: 's1', kind: 'subsonic', address: 'music.example.com' }],
      entries: [
        { title: 'Teardrop', artistName: 'Massive Attack', albumName: 'Mezzanine', durationSecs: 330 },
        { title: 'Angel', artistName: 'Massive Attack', albumName: 'Mezzanine', durationSecs: 379, server: { ref: 's1', itemId: 'abc' } },
        { title: 'Inertia Creeps', artistName: 'Massive Attack', albumName: 'Mezzanine', durationSecs: 356 },
      ],
    };
  });
}
return { activate: activate };
`,
};

async function setup(page) {
  await page.addInitScript({ path: tauriMockPath });
  await page.addInitScript((plugin) => {
    window.__E2E_VA__ = true; // adds a subsonic collection at music.example.com
    // Long enough for the paused position (0:42) — the mock's 0.25s tracks
    // would clamp the seek and end at once, moving on to the next entry.
    window.__E2E_ENGINE_DURATION__ = 600;
    window.__E2E_PLUGINS__ = [plugin];
    window.__E2E_STORE_SEED__ = {
      enabledPlugins: [plugin.id],
      onboardingComplete: true,
      pluginPermissionGrants: { [plugin.id]: [] },
    };
  }, PLUGIN);
  await page.goto('/');
}

test('Continue from another device replaces the queue and plays from where it paused', async ({ page }) => {
  await setup(page);
  const card = page.locator('.continue-card');
  await expect(card).toContainText('Continue from Pixel 8');
  await expect(card).toContainText('Angel · Massive Attack');
  await expect(card).toContainText('Paused at 0:42 · 3 songs · 10 min ago');

  await card.locator('.continue-card-main').click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('.queue-item')).toHaveCount(3);
  await expect(page.locator('.queue-context-name')).toContainText('Continued from Pixel 8');
  await expect(page.locator('footer.now-playing .now-title')).toContainText('Angel');
  // Paused there on the other device: plays here from that position.
  await expect.poll(() => page.evaluate(() => window.__TEST_ENGINE__.calls.filter((c) => c.cmd === 'engine_play').map((c) => c.args.seekSecs)))
    .toEqual([42]);
});

test('× puts the card away', async ({ page }) => {
  await setup(page);
  const card = page.locator('.continue-card');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Not now' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('.queue-item')).toHaveCount(0);
});
