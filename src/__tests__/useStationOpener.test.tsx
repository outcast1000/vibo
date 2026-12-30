// Radio stations opened from outside the app: links, .pls / .m3u files, pasted
// addresses. The queue is only ever touched through `playStations` (insert) or,
// for an .m3u of songs, `loadPlaylistFile`.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import type { PluginTrack, StationAddress } from "../types/plugin";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
let nudge: (() => void) | null = null;
vi.mock("../utils/tauriEvents", () => ({
  subscribe: (event: string, handler: () => void) => {
    if (event === "station-files-opened") nudge = handler;
    return () => {};
  },
}));

import { FILES_COALESCE_MS, OPENING_NOTICE_MS, useStationOpener } from "../hooks/useStationOpener";
import { MAX_OPENED_STATIONS, openedStations } from "../utils/stationOpen";

const at = (url: string): StationAddress => ({ url, name: null });
const track = (url: string): PluginTrack => ({ path: url, title: url, is_live: true });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

function setup({ restored = true, pluginsReady = true } = {}) {
  const restoreAppliedRef = { current: restored };
  const fns = {
    askPlugin: vi.fn(async (a: StationAddress[]): Promise<PluginTrack[] | null> => a.map((x) => track(x.url))),
    playStations: vi.fn(),
    loadPlaylistFile: vi.fn(async (_path: string, _wanted: () => boolean): Promise<number | null> => 2),
    onOpenExtensions: vi.fn(),
    notify: vi.fn(),
    userActMark: vi.fn(() => 0),
  };
  const hook = renderHook(
    (p: { pluginsReady: boolean }) => useStationOpener({ ...fns, ...p, restoreAppliedRef }),
    { initialProps: { pluginsReady } },
  );
  return { ...fns, ...hook, restoreAppliedRef };
}

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  invoke.mockResolvedValue([]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useStationOpener", () => {
  it("a link that launches the app waits for the queue and the plugins", async () => {
    const h = setup({ restored: false, pluginsReady: false });
    act(() => h.result.current.openAddress(at("http://a/1")));
    h.restoreAppliedRef.current = true;
    act(() => h.result.current.onRestoreApplied());
    await settle();
    expect(h.askPlugin).not.toHaveBeenCalled();
    h.rerender({ pluginsReady: true });
    await settle();
    expect(h.playStations).toHaveBeenCalledExactlyOnceWith([track("http://a/1")]);
  });

  it("plugins ready first: waits for the restore", async () => {
    const h = setup({ restored: false });
    act(() => h.result.current.openAddress(at("http://a/1")));
    await settle();
    expect(h.askPlugin).not.toHaveBeenCalled();
    h.restoreAppliedRef.current = true;
    act(() => h.result.current.onRestoreApplied());
    await settle();
    expect(h.playStations).toHaveBeenCalledTimes(1);
  });

  it("says Live Radio is needed when no plugin opens stations", async () => {
    const h = setup();
    h.askPlugin.mockResolvedValue(null);
    act(() => h.result.current.openAddress(at("http://a/1")));
    await settle();
    const [message, options] = h.notify.mock.calls[0];
    expect(message).toContain("Live Radio");
    options.action.run();
    expect(h.onOpenExtensions).toHaveBeenCalled();
    expect(h.playStations).not.toHaveBeenCalled();
  });

  it("reports a bad address, an empty answer and a failure, and plays nothing", async () => {
    const h = setup();
    act(() => h.result.current.openAddress(null));
    await settle();
    expect(h.askPlugin).not.toHaveBeenCalled();
    h.askPlugin.mockResolvedValueOnce([]);
    act(() => h.result.current.openAddress(at("http://a/1")));
    await settle();
    h.askPlugin.mockRejectedValueOnce(new Error("no stream address in the playlist file"));
    act(() => h.result.current.openAddress(at("http://a/2")));
    await settle();
    expect(h.notify.mock.calls.map((c) => c[1].kind)).toEqual(["error", "error", "error"]);
    expect(h.notify.mock.calls[2][0]).toContain("no stream address");
    expect(h.playStations).not.toHaveBeenCalled();
  });

  it("opens a station file with its usable entries", async () => {
    const h = setup();
    invoke.mockResolvedValue({ kind: "stations", entries: [{ url: "http://a/1", name: "One" }, { url: "ftp://x", name: null }] });
    act(() => h.result.current.openFiles(["/a.pls"]));
    await settle();
    expect(h.askPlugin).toHaveBeenCalledWith([{ url: "http://a/1", name: "One" }]);
    expect(h.loadPlaylistFile).not.toHaveBeenCalled();
  });

  it("opens an .m3u of songs as a playlist, without asking any plugin", async () => {
    const h = setup();
    invoke.mockResolvedValue({ kind: "playlist" });
    act(() => h.result.current.openFiles(["/a.m3u"]));
    await settle();
    expect(h.loadPlaylistFile).toHaveBeenCalledWith("/a.m3u", expect.any(Function));
    expect(h.askPlugin).not.toHaveBeenCalled();
  });

  it("a playlist opened at launch doesn't wait for the plugins", async () => {
    const h = setup({ pluginsReady: false });
    invoke.mockResolvedValue({ kind: "playlist" });
    act(() => h.result.current.openFiles(["/a.m3u"]));
    await settle();
    expect(h.loadPlaylistFile).toHaveBeenCalledWith("/a.m3u", expect.any(Function));
  });

  it("several files: every station in one lookup, unnamed ones named by their file", async () => {
    const h = setup();
    const files: Record<string, unknown> = {
      "/jazz.pls": { kind: "stations", entries: [{ url: "http://j/1", name: null }, { url: "http://j/2", name: null }] },
      "C:\\r\\news.pls": { kind: "stations", entries: [{ url: "http://n/1", name: "News" }] },
      "/songs.m3u": { kind: "playlist" },
    };
    invoke.mockImplementation(async (_cmd: string, args: { path: string }) => files[args.path]);
    act(() => h.result.current.openFiles(Object.keys(files)));
    await settle();
    expect(h.askPlugin).toHaveBeenCalledExactlyOnceWith([
      { url: "http://j/1", name: "jazz" }, { url: "http://j/2", name: "jazz" }, { url: "http://n/1", name: "News" },
    ]);
    expect(h.loadPlaylistFile).not.toHaveBeenCalled();
    expect(h.notify.mock.calls[0][0]).toContain("1 playlist file was skipped");
  });

  it("a play the user starts meanwhile beats a slow station", async () => {
    const h = setup();
    let finish: (t: PluginTrack[]) => void = () => {};
    h.askPlugin.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    act(() => h.result.current.openAddress(at("http://slow/1")));
    await settle();
    h.userActMark.mockReturnValue(1);
    finish([track("http://slow/1")]);
    await settle();
    expect(h.playStations).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("an unnamed entry beside a named one stays its mirror, with several files too", async () => {
    const h = setup();
    invoke.mockImplementation(async (_cmd: string, { path }: { path: string }) => ({
      kind: "stations", entries: [{ url: `http://x${path}/1`, name: "Jazz" }, { url: `http://x${path}/2`, name: null }],
    }));
    act(() => h.result.current.openFiles(["/a.pls", "/b.pls"]));
    await settle();
    expect(h.askPlugin.mock.calls[0][0].map((a) => a.name)).toEqual(["Jazz", null, "Jazz", null]);
  });

  it("a playlist still being read is dropped when the user plays something", async () => {
    const h = setup();
    invoke.mockResolvedValue({ kind: "playlist" });
    act(() => h.result.current.openFiles(["/a.m3u"]));
    await settle();
    const stillWanted = h.loadPlaylistFile.mock.calls[0][1];
    expect(stillWanted()).toBe(true);
    h.userActMark.mockReturnValue(1);
    expect(stillWanted()).toBe(false);
  });

  /** The OS stash: each nudge delivers the next batch. */
  function osFiles(...batches: string[][]) {
    invoke.mockImplementation(async (cmd: string, args?: { path: string }) =>
      cmd === "take_pending_station_files"
        ? batches.shift() ?? []
        : { kind: "stations", entries: [{ url: `http://x${args!.path}`, name: args!.path }] });
  }
  const coalesce = () => act(async () => { await vi.advanceTimersByTimeAsync(FILES_COALESCE_MS); });

  it("a late Explorer delivery joins the files still being looked up", async () => {
    const h = setup();
    osFiles(["/a.pls"], ["/b.pls"]);
    let finish: (t: PluginTrack[]) => void = () => {};
    h.askPlugin.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    act(() => nudge?.());
    await coalesce();
    act(() => nudge?.());
    finish([track("http://x/a.pls")]);
    await coalesce();
    expect(h.playStations).toHaveBeenCalledExactlyOnceWith([track("http://x/a.pls"), track("http://x/b.pls")]);
  });

  it("Stop, or a newer link, while waiting for the rest of a delivery drops it", async () => {
    const h = setup();
    osFiles(["/a.pls"], ["/b.pls"]);
    act(() => nudge?.());
    h.userActMark.mockReturnValue(1);
    await coalesce();
    expect(h.askPlugin).not.toHaveBeenCalled();
    act(() => nudge?.());
    act(() => h.result.current.openAddress(at("http://link/1")));
    await coalesce();
    expect(h.playStations).toHaveBeenCalledExactlyOnceWith([track("http://link/1")]);
  });

  it("a file naming no stream is an error", async () => {
    const h = setup();
    invoke.mockResolvedValue({ kind: "stations", entries: [] });
    act(() => h.result.current.openFiles(["/a.pls"]));
    await settle();
    expect(h.notify.mock.calls[0][1].kind).toBe("error");
    expect(h.askPlugin).not.toHaveBeenCalled();
  });

  it("takes files the OS opened from the backend stash", async () => {
    const h = setup();
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "take_pending_station_files" ? ["/a.pls"] : { kind: "stations", entries: [{ url: "http://a/1", name: null }] });
    act(() => nudge?.());
    await act(async () => { await vi.advanceTimersByTimeAsync(FILES_COALESCE_MS); });
    expect(invoke).toHaveBeenCalledWith("read_station_file", { path: "/a.pls" });
    expect(h.playStations).toHaveBeenCalledTimes(1);
  });

  it("the newest open wins, and a slow one says it is running", async () => {
    const h = setup();
    let finish: (t: PluginTrack[]) => void = () => {};
    h.askPlugin.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    act(() => h.result.current.openAddress(at("http://slow/1")));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPENING_NOTICE_MS); });
    expect(h.notify).toHaveBeenCalledExactlyOnceWith("Opening the station…");
    act(() => h.result.current.openAddress(at("http://fast/1")));
    await settle();
    finish([track("http://slow/1")]);
    await settle();
    expect(h.playStations).toHaveBeenCalledExactlyOnceWith([track("http://fast/1")]);
  });
});

describe("openedStations", () => {
  it("keeps http(s) entries only, always live, capped", () => {
    expect(openedStations([{ path: "http://a/1", title: "A", is_live: false }, { path: "file:///x", title: "X" }, null]))
      .toEqual([{ path: "http://a/1", title: "A", is_live: true }]);
    expect(openedStations("nope")).toEqual([]);
    expect(openedStations(Array.from({ length: 60 }, (_, i) => track(`http://a/${i}`)))).toHaveLength(MAX_OPENED_STATIONS);
  });
});
