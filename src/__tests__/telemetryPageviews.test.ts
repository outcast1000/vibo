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
