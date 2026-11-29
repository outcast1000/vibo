import { invoke } from "@tauri-apps/api/core";
import type { PluginViewData } from "./types/plugin";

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

/**
 * Failure events that can repeat once per track or per error for a whole
 * session (a broken resolver fails every song): at most this many of each
 * per launch. The 20th copy tells us nothing the first didn't, and an
 * uncapped burst skews every error rate toward one unlucky session.
 */
export const CAPPED_EVENTS: ReadonlySet<string> = new Set([
  "app_error", "playback_error", "engine_retry", "stream_resolve_failed",
]);
export const CAPPED_EVENT_LIMIT = 20;
const cappedCounts = new Map<string, number>();

export function track(event: string, props?: TelemetryProps): void {
  if (!enabled) return;
  if (CAPPED_EVENTS.has(event)) {
    const sent = cappedCounts.get(event) ?? 0;
    if (sent >= CAPPED_EVENT_LIMIT) return;
    cappedCounts.set(event, sent + 1);
  }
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
  /** On a plugin view: the active tab, already checked by `pluginTelemetryTab`. */
  pluginTab?: string | null;
}

/** A reportable tab id: a short fixed name, never something that carries data. */
const TELEMETRY_TAB_ID = /^[a-z0-9_-]{1,32}$/;
const MAX_TELEMETRY_TABS = 20;

/**
 * The shallowest `tabs` node — the view's main tab bar — as its active tab id
 * (`null` when it names none), or `undefined` when the view has no tab bar.
 * Walks only what `PluginViewRenderer` draws: a settings-row shows its
 * `control`, else its `child`, never both.
 */
function activeTopTab(data: PluginViewData): string | null | undefined {
  let level: PluginViewData[] = [data];
  for (let depth = 0; level.length > 0 && depth < 8; depth++) {
    const next: PluginViewData[] = [];
    for (const node of level) {
      if (!node || typeof node !== "object") continue;
      if (node.type === "tabs") return typeof node.activeTab === "string" ? node.activeTab : null;
      const n = node as { children?: unknown; control?: unknown; child?: unknown };
      if (Array.isArray(n.children)) next.push(...(n.children as PluginViewData[]));
      const shown = n.control || n.child;
      if (shown) next.push(shown as PluginViewData);
    }
    level = next;
  }
  return undefined;
}

/**
 * The `telemetryTabs` a plugin's manifest declares for one sidebar view, read
 * defensively — a manifest comes off disk, from any author, and a malformed
 * one must not break App's render. Invalid ids (anything but a short fixed
 * name) are dropped before the cap, so they can't use up the allowance.
 */
export function declaredTelemetryTabs(manifest: unknown, viewId: string): string[] {
  const items = (manifest as { contributes?: { sidebarItems?: unknown } } | null | undefined)
    ?.contributes?.sidebarItems;
  if (!Array.isArray(items)) return [];
  const item = items.find(
    (s): s is { id: unknown; telemetryTabs?: unknown } =>
      typeof s === "object" && s !== null && (s as { id?: unknown }).id === viewId,
  );
  const declared = item?.telemetryTabs;
  if (!Array.isArray(declared)) return [];
  return declared
    .filter((t): t is string => typeof t === "string" && TELEMETRY_TAB_ID.test(t))
    .slice(0, MAX_TELEMETRY_TABS);
}

/**
 * What telemetry may say about a plugin view's tab. `tab` is the active tab of
 * its main tab bar when `declared` (from `declaredTelemetryTabs`) lists it, else
 * `null` — a tab id is the plugin's own string and could name a playlist or a
 * search, so an undeclared one is never sent and the view is reported alone.
 * `hold` is true when the view declares tabs but has no tab bar right now (a
 * loading node mid-switch, data not arrived): report nothing then, or the bare
 * view would count as a page between two tabbed ones.
 */
export function pluginTelemetryTab(
  data: PluginViewData | null | undefined,
  declared: readonly string[],
): { tab: string | null; hold: boolean } {
  if (declared.length === 0) return { tab: null, hold: false };
  const tab = data ? activeTopTab(data) : undefined;
  if (tab === undefined) return { tab: null, hold: true };
  return { tab: tab !== null && declared.includes(tab) ? tab : null, hold: false };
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
 * `/plugin/<pluginId>/<viewId>`, the same ids `nav_click` already sends, plus
 * `/<tab>` when `pluginTab` (a manifest-declared tab id) is given.
 */
export function telemetryPath({ view, albumOpen, trackOpen, pluginTab }: TelemetryScreen): string {
  if (trackOpen) return "/track";
  if (view.startsWith("plugin:")) {
    // `plugin:<pluginId>:<viewId>` — the view id may itself contain colons.
    const rest = view.slice("plugin:".length);
    const colon = rest.indexOf(":");
    if (colon < 0) return `/plugin/${rest}`;
    const viewId = rest.slice(colon + 1);
    if (!viewId) return `/plugin/${rest.slice(0, colon)}`;
    const base = `/plugin/${rest.slice(0, colon)}/${viewId}`;
    return pluginTab ? `${base}/${pluginTab}` : base;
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
