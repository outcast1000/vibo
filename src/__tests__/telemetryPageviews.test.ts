import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve());
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

type Telemetry = typeof import("../telemetry");

// Fresh module per test: the consent and last-reported state is module-level.
async function load(): Promise<Telemetry> {
  vi.resetModules();
  return import("../telemetry");
}

function sent(command: string): Array<Record<string, unknown>> {
  return invoke.mock.calls.filter((c) => c[0] === command).map((c) => c[1] as Record<string, unknown>);
}
const pageviews = () => sent("telemetry_pageview").map((p) => p.url);
const events = () => sent("telemetry_track").map((p) => `${p.name}@${p.url}`);

/** Report a screen and let it settle. */
function show(t: Telemetry, path: string, key?: string): void {
  t.trackScreen(path, key);
  vi.advanceTimersByTime(t.SCREEN_SETTLE_MS);
}

beforeEach(() => {
  invoke.mockClear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("telemetryPath", () => {
  it("maps views to coarse paths, never entity names", async () => {
    const { telemetryPath } = await load();
    const at = (view: string, extra: Partial<{ albumOpen: boolean; trackOpen: boolean }> = {}) =>
      telemetryPath({ view, albumOpen: false, trackOpen: false, ...extra });
    expect(at("home")).toBe("/home");
    expect(at("search")).toBe("/library");
    expect(at("artists")).toBe("/artist");
    expect(at("artists", { albumOpen: true })).toBe("/album");
    expect(at("albums")).toBe("/album");
    expect(at("tags")).toBe("/tag");
    expect(at("albums", { trackOpen: true })).toBe("/track");
    expect(at("something-new")).toBe("/other");
  });

  it("splits a plugin view on its first colon only", async () => {
    const { telemetryPath } = await load();
    const at = (view: string) => telemetryPath({ view, albumOpen: false, trackOpen: false });
    expect(at("plugin:spotify-browse:home")).toBe("/plugin/spotify-browse/home");
    expect(at("plugin:qbt:tab:search")).toBe("/plugin/qbt/tab:search");
    expect(at("plugin:qbt")).toBe("/plugin/qbt");
    expect(at("plugin:qbt:")).toBe("/plugin/qbt");
  });

  it("adds a plugin view's tab when one is given", async () => {
    const { telemetryPath } = await load();
    const at = (view: string, pluginTab: string | null) =>
      telemetryPath({ view, albumOpen: false, trackOpen: false, pluginTab });
    expect(at("plugin:spotify-browse:main", "playlists")).toBe("/plugin/spotify-browse/main/playlists");
    expect(at("plugin:spotify-browse:main", null)).toBe("/plugin/spotify-browse/main");
    // A tab never rides on a non-plugin screen or a view-less plugin path.
    expect(at("home", "playlists")).toBe("/home");
    expect(at("plugin:qbt", "search")).toBe("/plugin/qbt");
  });
});

describe("pluginTelemetryTab", () => {
  const tabs = (activeTab: string) => ({
    type: "tabs" as const,
    tabs: [{ id: activeTab, label: activeTab }],
    activeTab,
    action: "tab",
  });
  const layout = (...children: unknown[]) =>
    ({ type: "layout", direction: "vertical", children }) as never;

  it("names a declared tab of the view's top tab bar", async () => {
    const { pluginTelemetryTab } = await load();
    expect(pluginTelemetryTab(layout({ type: "text", content: "x" }, tabs("playlists")), ["playlists", "search"]))
      .toEqual({ tab: "playlists", hold: false });
  });

  it("never names a tab the manifest didn't declare", async () => {
    const { pluginTelemetryTab } = await load();
    // A tab id can be data — a playlist's name — so undeclared means unsent.
    expect(pluginTelemetryTab(tabs("My Secret Playlist"), ["playlists"])).toEqual({ tab: null, hold: false });
  });

  it("leaves a view that declares nothing alone", async () => {
    const { pluginTelemetryTab } = await load();
    expect(pluginTelemetryTab(tabs("playlists"), [])).toEqual({ tab: null, hold: false });
    expect(pluginTelemetryTab(null, [])).toEqual({ tab: null, hold: false });
    expect(pluginTelemetryTab(layout({ type: "text", content: "x" }), [])).toEqual({ tab: null, hold: false });
  });

  it("holds while a view that declares tabs shows no tab bar", async () => {
    const { pluginTelemetryTab } = await load();
    // Mid-switch loading node, or data not arrived: the bare view must not count.
    expect(pluginTelemetryTab({ type: "loading" }, ["playlists"])).toEqual({ tab: null, hold: true });
    expect(pluginTelemetryTab(null, ["playlists"])).toEqual({ tab: null, hold: true });
  });

  it("takes the shallowest tab bar, not one nested deeper", async () => {
    const { pluginTelemetryTab } = await load();
    const data = layout({ type: "section", title: "s", children: [tabs("inner")] }, tabs("outer"));
    expect(pluginTelemetryTab(data, ["outer", "inner"]).tab).toBe("outer");
  });

  it("follows only what a settings-row draws: its control, else its child", async () => {
    const { pluginTelemetryTab } = await load();
    const row = (control: unknown, child: unknown) =>
      ({ type: "settings-row", label: "r", control, child }) as never;
    // The control is shown, so the child's tab bar is off screen.
    expect(pluginTelemetryTab(row({ type: "text", content: "c" }, tabs("hidden")), ["hidden"]))
      .toEqual({ tab: null, hold: true });
    expect(pluginTelemetryTab(row(undefined, tabs("shown")), ["shown"]).tab).toBe("shown");
  });
});

describe("declaredTelemetryTabs", () => {
  const manifest = (sidebarItems: unknown) => ({ contributes: { sidebarItems } });

  it("reads one view's declared tabs", async () => {
    const { declaredTelemetryTabs } = await load();
    const m = manifest([{ id: "other", telemetryTabs: ["x"] }, { id: "main", telemetryTabs: ["playlists", "search"] }]);
    expect(declaredTelemetryTabs(m, "main")).toEqual(["playlists", "search"]);
    expect(declaredTelemetryTabs(m, "missing")).toEqual([]);
  });

  it("drops ids that aren't short fixed names", async () => {
    const { declaredTelemetryTabs } = await load();
    const m = manifest([{ id: "v", telemetryTabs: ["Road Trip", "a/b", "x".repeat(33), 42, "ok"] }]);
    expect(declaredTelemetryTabs(m, "v")).toEqual(["ok"]);
  });

  it("caps after dropping invalid ids, so they can't use up the allowance", async () => {
    const { declaredTelemetryTabs } = await load();
    const bad = Array.from({ length: 20 }, (_, i) => `Bad ${i}`);
    const good = Array.from({ length: 25 }, (_, i) => `t${i}`);
    const m = manifest([{ id: "v", telemetryTabs: [...bad, ...good] }]);
    expect(declaredTelemetryTabs(m, "v")).toEqual(good.slice(0, 20));
  });

  it("survives a malformed manifest", async () => {
    const { declaredTelemetryTabs } = await load();
    expect(declaredTelemetryTabs(undefined, "v")).toEqual([]);
    expect(declaredTelemetryTabs({}, "v")).toEqual([]);
    expect(declaredTelemetryTabs(manifest("x"), "v")).toEqual([]);
    expect(declaredTelemetryTabs(manifest([null, 3, { id: "v", telemetryTabs: "playlists" }]), "v")).toEqual([]);
  });
});

describe("trackScreen", () => {
  it("waits for the telemetry setting before reporting the launch screen", async () => {
    const t = await load();
    show(t, "/home");
    expect(pageviews()).toEqual([]);
    t.setTelemetryEnabled(true);
    expect(pageviews()).toEqual(["/home"]);
  });

  it("sends nothing for an opted-out user", async () => {
    const t = await load();
    show(t, "/home");
    t.setTelemetryEnabled(false);
    show(t, "/library");
    expect(pageviews()).toEqual([]);
  });

  it("counts a screen only once it has settled", async () => {
    const t = await load();
    t.setTelemetryEnabled(true);
    t.trackScreen("/artist", "artist-none"); // redirected at once
    vi.advanceTimersByTime(t.SCREEN_SETTLE_MS / 5);
    show(t, "/library");
    expect(pageviews()).toEqual(["/library"]);
  });

  it("counts a new page of the same kind, not the same page again", async () => {
    const t = await load();
    t.setTelemetryEnabled(true);
    show(t, "/artist", "artist-1");
    show(t, "/artist", "artist-1");
    show(t, "/artist", "artist-2");
    expect(pageviews()).toEqual(["/artist", "/artist"]);
  });

  it("reports the screen on display again after telemetry was switched off and on", async () => {
    const t = await load();
    t.setTelemetryEnabled(true);
    show(t, "/settings");
    t.setTelemetryEnabled(false);
    show(t, "/home");
    show(t, "/settings");
    t.setTelemetryEnabled(true);
    expect(pageviews()).toEqual(["/settings", "/settings"]);
  });
});

describe("track", () => {
  it("holds events until the setting is known, then sends them", async () => {
    const t = await load();
    show(t, "/home");
    t.track("early");
    expect(events()).toEqual([]);
    t.setTelemetryEnabled(true);
    expect(events()).toEqual(["early@/home"]);
  });

  it("drops held events for an opted-out user", async () => {
    const t = await load();
    t.track("early");
    t.setTelemetryEnabled(false);
    t.setTelemetryEnabled(true);
    expect(events()).toEqual([]);
  });

  it("files events under the current screen", async () => {
    const t = await load();
    t.setTelemetryEnabled(true);
    show(t, "/artist", "a");
    t.track("play");
    expect(events()).toEqual(["play@/artist"]);
  });
});

describe("capped failure events", () => {
  it("sends each failure event at most CAPPED_EVENT_LIMIT times a session", async () => {
    const t = await load();
    t.setTelemetryEnabled(true);
    for (let i = 0; i < t.CAPPED_EVENT_LIMIT + 5; i++) {
      t.track("playback_error");
      t.track("stream_resolve_failed");
    }
    const names = sent("telemetry_track").map((p) => p.name);
    expect(names.filter((n) => n === "playback_error")).toHaveLength(t.CAPPED_EVENT_LIMIT);
    expect(names.filter((n) => n === "stream_resolve_failed")).toHaveLength(t.CAPPED_EVENT_LIMIT);
  });

  it("caps every failure event it lists", async () => {
    const t = await load();
    expect([...t.CAPPED_EVENTS].sort()).toEqual(
      ["app_error", "engine_retry", "playback_error", "stream_resolve_failed"],
    );
  });

  it("never caps an ordinary event", async () => {
    const t = await load();
    t.setTelemetryEnabled(true);
    for (let i = 0; i < t.CAPPED_EVENT_LIMIT + 5; i++) t.track("track_played");
    expect(sent("telemetry_track")).toHaveLength(t.CAPPED_EVENT_LIMIT + 5);
  });

  it("counts nothing while telemetry is off", async () => {
    const t = await load();
    t.setTelemetryEnabled(false);
    for (let i = 0; i < t.CAPPED_EVENT_LIMIT; i++) t.track("app_error");
    t.setTelemetryEnabled(true);
    t.track("app_error");
    expect(sent("telemetry_track").map((p) => p.name)).toEqual(["app_error"]);
  });
});
