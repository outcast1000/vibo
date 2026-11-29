import { invoke } from "@tauri-apps/api/core";

/**
 * Anonymous usage telemetry.
 *
 * Events go to the self-hosted Umami at stats.viboplr.com through the Rust
 * commands `telemetry_track` (custom events) and `telemetry_pageview` (the
 * screen the user opened — `trackScreen`) in src-tauri/src/telemetry.rs, which add the app
 * version, macOS version, a browser-shaped User-Agent (Umami derives the OS
 * from it) and the per-launch session token. This side adds only what the
 * webview knows: screen size and language. Builds without a baked-in website id
 * (dev, forks) answer Ok and send nothing. Never pass PII (titles, paths, ids
 * that map to a person, free text) — enum-like values and counts only.
 *
 * Consent: telemetry defaults on (opt-out) and is gated by the user's
 * `telemetryEnabled` setting. App.tsx mirrors that setting into this module via
 * `setTelemetryEnabled` on startup and whenever the Settings toggle changes, so
 * individual call sites stay ignorant of the store.
 */

type TelemetryProps = Record<string, string | number>;

// Mirror of the user's `telemetryEnabled` setting (default on / opt-out).
let enabled = true;
// Whether the setting has been read yet. Nothing is sent before: the launch
// screen and early events happen before the store is restored, and an
// opted-out user's must not go out. If the restore fails it is never known,
// and nothing is sent that session.
let settingKnown = false;

/** Events fired before the setting was read, held until it is. */
const MAX_EARLY_EVENTS = 50;
let earlyEvents: Array<{ name: string; url: string; props: TelemetryProps | null }> = [];

/** How long a screen must stay before it counts as viewed. Filters out views
 *  that are bounced at once (an entity view with nothing selected redirects to
 *  the Library on its first commit). */
export const SCREEN_SETTLE_MS = 500;
// The screen on display (a `telemetryPath`; null until App reports one) and
// the key of the page on it — what tells artist A from artist B. The key is
// kept in memory only and never sent.
let currentPath: string | null = null;
let currentPageKey: string | null = null;
let reportedPageKey: string | null = null;
let settleTimer: ReturnType<typeof setTimeout> | null = null;

export function setTelemetryEnabled(value: boolean): void {
  enabled = value;
  settingKnown = true;
  // Rust holds the queue: off must also drop events waiting there for a retry,
  // and refuse any later send, whoever invokes it.
  invoke("telemetry_set_enabled", { enabled: value }).catch((e) => {
    console.error("Failed to mirror the telemetry setting:", e);
  });
  if (value) {
    const held = earlyEvents;
    earlyEvents = [];
    for (const e of held) sendEvent(e.name, e.url, e.props);
    sendPageview();
  } else {
    earlyEvents = [];
    // Turned back on later, the screen on display then is a new view.
    reportedPageKey = null;
  }
}

let warnedOnce = false;

function warnOnce(e: unknown): void {
  // Fire-and-forget: telemetry failures — offline, the instance being down, an
  // event Umami dropped as a bot — must never surface to the user or break a
  // flow. But log the FIRST failure once (never per-event): a fully silent catch
  // here once masked a denied capability for a long time.
  if (!warnedOnce) {
    warnedOnce = true;
    console.error("Telemetry send failed (further errors suppressed):", e);
  }
}

function clientFacts(): { screen: string | null; language: string | null } {
  return {
    screen: typeof window !== "undefined" ? `${window.screen.width}x${window.screen.height}` : null,
    language: typeof navigator !== "undefined" ? navigator.language : null,
  };
}

function sendEvent(name: string, url: string, props: TelemetryProps | null): void {
  invoke("telemetry_track", { name, url, props, ...clientFacts() }).catch(warnOnce);
}

export function track(event: string, props?: TelemetryProps): void {
  if (!enabled) return;
  // `url` files the event under the screen it happened on.
  const url = currentPath ?? "/";
  if (!settingKnown) {
    if (earlyEvents.length < MAX_EARLY_EVENTS) earlyEvents.push({ name: event, url, props: props ?? null });
    return;
  }
  sendEvent(event, url, props ?? null);
}

function sendPageview(): void {
  if (!enabled || !settingKnown || settleTimer !== null) return;
  if (currentPath === null || currentPageKey === reportedPageKey) return;
  reportedPageKey = currentPageKey;
  invoke("telemetry_pageview", { url: currentPath, ...clientFacts() }).catch(warnOnce);
}

/**
 * The user is now on `path` (from `telemetryPath`), showing the page `pageKey`
 * (anything that tells two pages of the same kind apart — artist A from
 * artist B; never sent). Reported to Umami as a pageview — what its Overview
 * counts (visitors, views, visit duration, Pages); custom events alone leave
 * it empty — once it has stayed `SCREEN_SETTLE_MS`. The same page reported
 * again is not a new view.
 */
export function trackScreen(path: string, pageKey: string = path): void {
  currentPath = path;
  currentPageKey = pageKey;
  if (settleTimer !== null) clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    settleTimer = null;
    sendPageview();
  }, SCREEN_SETTLE_MS);
}

/** What App knows about the screen on display, for `telemetryPath`. */
export interface TelemetryScreen {
  view: string;
  albumOpen: boolean;
  trackOpen: boolean;
}

const VIEW_PATHS: Record<string, string> = {
  home: "/home",
  search: "/library",
  history: "/history",
  collections: "/collections",
  playlists: "/playlists",
  nowplaying: "/now-playing",
  quiz: "/quiz",
  settings: "/settings",
  extensions: "/extensions",
  artists: "/artist",
  albums: "/album",
  tags: "/tag",
};

/**
 * The coarse screen path a view is reported under. Detail pages are `/artist`,
 * `/album`, `/tag`, `/track` — never the entity's name or id. A plugin view is
 * `/plugin/<pluginId>/<viewId>`, the same ids `nav_click` already sends.
 */
export function telemetryPath({ view, albumOpen, trackOpen }: TelemetryScreen): string {
  if (trackOpen) return "/track";
  if (view.startsWith("plugin:")) {
    // `plugin:<pluginId>:<viewId>` — the view id may itself contain colons.
    const rest = view.slice("plugin:".length);
    const colon = rest.indexOf(":");
    if (colon < 0) return `/plugin/${rest}`;
    const viewId = rest.slice(colon + 1);
    return viewId ? `/plugin/${rest.slice(0, colon)}/${viewId}` : `/plugin/${rest.slice(0, colon)}`;
  }
  // The album page opened from an artist page keeps the `artists` view.
  if (view === "artists" && albumOpen) return "/album";
  return VIEW_PATHS[view] ?? "/other";
}

/**
 * Bucket a count into a coarse, low-cardinality label. Keeps telemetry
 * anonymous (exact library sizes could be near-identifying) and keeps Umami's
 * event-data breakdowns readable. Used for library size, scan deltas, etc.
 */
export function bucketCount(n: number): string {
  if (n <= 0) return "0";
  if (n < 100) return "1-99";
  if (n < 1000) return "100-999";
  if (n < 10000) return "1k-10k";
  if (n < 50000) return "10k-50k";
  return "50k+";
}

/**
 * Classify a track path into a coarse source type (low-cardinality, no PII).
 * `file://` → "local", `http(s)://` → "web", other schemes pass through by
 * name (subsonic, custom plugin schemes). Used for track_played / error events.
 */
export function sourceClass(path: string | null): string {
  if (!path) return "none";
  const scheme = path.split("://")[0] || "none";
  if (scheme === "file") return "local";
  if (scheme === "http" || scheme === "https") return "web";
  return scheme;
}
