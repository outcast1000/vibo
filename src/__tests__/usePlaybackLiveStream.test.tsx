import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { QueueTrack, ResolvedTrackSource } from "../types";

// A live station in the player: a drop reconnects instead of advancing the
// queue, a pause disconnects, and nothing seeks, scrobbles or measures it.

const events = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>());

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock("../store", () => ({
  store: { get: vi.fn().mockResolvedValue(undefined), set: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../telemetry", () => ({ track: vi.fn(), sourceClass: () => "remote" }));
vi.mock("../utils/tauriEvents", () => ({
  subscribe: (name: string, fn: (e: { payload: unknown }) => void) => { events.set(name, fn); return () => {}; },
  combineUnlisten: () => () => {},
}));
vi.mock("../playback/nativeEngine", () => ({
  nativeEngine: new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get(target, prop: string) {
      if (!target[prop]) target[prop] = vi.fn().mockResolvedValue(undefined);
      return target[prop];
    },
  }),
}));

import { usePlayback } from "../hooks/usePlayback";
import { nativeEngine } from "../playback/nativeEngine";

const mocked = nativeEngine as unknown as Record<string, ReturnType<typeof vi.fn>>;
const station: QueueTrack = {
  key: "q:1", path: "https://ice.example/live", title: "Station", artist_name: null,
  album_title: null, duration_secs: null, format: null, is_live: true,
};
const ref = <T,>(current: T) => ({ current });

function mount() {
  const ended = vi.fn();
  const scrobble = vi.fn(() => true);
  const resolve = vi.fn((t: QueueTrack) =>
    Promise.resolve({ src: t.path!, engineSource: { kind: "http", url: t.path! } } as ResolvedTrackSource));
  const hook = renderHook(() =>
    usePlayback(ref(true), ref(() => null), ref(0), ref(() => {}), ref(scrobble), ref(resolve), ref(() => {}),
      ref(true), ref(true), ref(ended), ref(null)));
  return { ...hook, ended, scrobble, resolve };
}
const emit = (name: string, payload: Record<string, unknown>) =>
  act(async () => { events.get(name)!({ payload: { trackKey: "q:1", ...payload } }); await Promise.resolve(); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("usePlayback: live streams", () => {
  it("reconnects after a drop and never reports the track as ended", async () => {
    const { result, ended } = mount();
    await act(async () => { await result.current.handlePlay(station); });
    await emit("engine-position", { positionSecs: 60, durationSecs: null });
    await emit("engine-ended", {});
    await wait(10);
    expect(ended).not.toHaveBeenCalled();
    expect(mocked.play).toHaveBeenCalledTimes(2);
    expect(result.current.playing).toBe(true);
    expect(result.current.loadingTrack).toBeNull();
  });

  it("says it is reconnecting from a drop until the stream makes progress again", async () => {
    const { result } = mount();
    await act(async () => { await result.current.handlePlay(station); });
    await emit("engine-position", { positionSecs: 60, durationSecs: null });
    expect(result.current.liveReconnecting).toBe(false);
    await emit("engine-ended", {});
    await wait(10);
    // The replay is open but hasn't been heard yet.
    expect(mocked.play).toHaveBeenCalledTimes(2);
    expect(result.current.liveReconnecting).toBe(true);
    await emit("engine-position", { positionSecs: 1, durationSecs: null });
    expect(result.current.liveReconnecting).toBe(false);
  });

  it("stops saying so on Stop, Pause, another play, or giving up", async () => {
    const other: QueueTrack = { ...station, key: "q:2", path: "https://x.example/a.mp3", title: "Song", is_live: undefined };
    for (const step of ["stop", "pause", "play", "give up"] as const) {
      const { result, unmount } = mount();
      await act(async () => { await result.current.handlePlay(station); });
      await emit("engine-error", { code: 1, message: "loading failed" });
      expect(result.current.liveReconnecting).toBe(true);
      if (step === "stop") act(() => { result.current.handleStop(); });
      else if (step === "pause") act(() => { result.current.handlePause(); });
      else if (step === "play") await act(async () => { await result.current.handlePlay(other); });
      else {
        for (let i = 0; i < 3; i++) {
          await wait(40000);
          await emit("engine-error", { code: 1, message: "loading failed" });
        }
      }
      expect(result.current.liveReconnecting, step).toBe(false);
      unmount();
    }
  });

  it("gives up on a station that never plays, with an error and no queue advance", async () => {
    const { result, ended } = mount();
    await act(async () => { await result.current.handlePlay(station); });
    for (let i = 0; i < 4; i++) {
      await emit("engine-error", { code: 1, message: "loading failed" });
      await wait(40000);
    }
    expect(mocked.play).toHaveBeenCalledTimes(3);
    expect(result.current.playing).toBe(false);
    expect(result.current.loadingTrack).toBeNull();
    expect(result.current.playbackError).not.toBeNull();
    expect(ended).not.toHaveBeenCalled();
  });

  it("Stop and Pause both cancel a reconnect being waited for", async () => {
    for (const act1 of ["handleStop", "handlePause"] as const) {
      mocked.play?.mockClear();
      const { result, unmount } = mount();
      await act(async () => { await result.current.handlePlay(station); });
      await emit("engine-error", { code: 1, message: "loading failed" });
      act(() => { result.current[act1](); });
      await wait(60000);
      expect(mocked.play).toHaveBeenCalledTimes(1);
      expect(result.current.playing).toBe(false);
      expect(result.current.loadingTrack).toBeNull();
      unmount();
    }
  });

  it("a drop while the user's next pick is still resolving doesn't cancel that pick", async () => {
    const { result, resolve } = mount();
    await act(async () => { await result.current.handlePlay(station); });
    const next: QueueTrack = { ...station, key: "q:2", path: "ytdlp://x", title: "Next", is_live: undefined };
    for (const event of ["engine-ended", "engine-error"]) {
      mocked.play.mockClear();
      let finish: (r: ResolvedTrackSource) => void = () => {};
      resolve.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
      let pending: Promise<void> = Promise.resolve();
      act(() => { pending = result.current.handlePlay(next); });
      await emit(event, { code: 1, message: "loading failed" });
      await wait(60000);
      expect(mocked.play).not.toHaveBeenCalled();
      await act(async () => { finish({ src: "x", engineSource: { kind: "http", url: "x" } } as ResolvedTrackSource); await pending; });
      expect(mocked.play.mock.calls.map((c) => c[0].trackKey)).toEqual(["q:2"]);
      await act(async () => { await result.current.handlePlay(station); });
    }
  });

  it("a clip retires a reconnect being waited for, and one press of Play returns to the station", async () => {
    const { result } = mount();
    await act(async () => { await result.current.handlePlay(station); });
    await emit("engine-error", { code: 1, message: "loading failed" });
    await act(async () => { await result.current.playClip({ kind: "file", path: "/clip.mp3" }).started; });
    mocked.play.mockClear();
    // At once, while the reconnect would still have been pending.
    await act(async () => { result.current.handlePause(); await Promise.resolve(); });
    await wait(0);
    expect(mocked.play.mock.calls.map((c) => c[0].trackKey)).toEqual(["q:1"]);
    await wait(60000);
    expect(mocked.play).toHaveBeenCalledTimes(1);
  });

  it("pause disconnects; play joins the stream again from the present", async () => {
    const { result } = mount();
    await act(async () => { await result.current.handlePlay(station); });
    await emit("engine-position", { positionSecs: 90, durationSecs: null });
    act(() => { result.current.handlePause(); });
    expect(mocked.stop).toHaveBeenCalled();
    expect(mocked.setPaused ?? { mock: { calls: [] } }).toHaveProperty("mock.calls", []);
    expect(result.current.playing).toBe(false);
    await act(async () => { result.current.handlePause(); await Promise.resolve(); });
    await wait(0);
    expect(mocked.play).toHaveBeenCalledTimes(2);
    expect(mocked.play.mock.calls[1][0].seekSecs).toBeNull();
  });

  it("never seeks, scrobbles or shows a length, whatever the stream reports", async () => {
    const { result, scrobble } = mount();
    await act(async () => { await result.current.handlePlay(station); });
    await emit("engine-duration", { durationSecs: 300 });
    await emit("engine-position", { positionSecs: 290, durationSecs: 300 });
    act(() => { result.current.handleSeek(10); });
    expect(result.current.durationSecs).toBe(0);
    expect(scrobble).not.toHaveBeenCalled();
    expect(mocked.seek?.mock.calls ?? []).toEqual([]);
  });

  it("shows the stream title but not the address mpv reports before it", async () => {
    const { result } = mount();
    await act(async () => { await result.current.handlePlay(station); });
    await emit("engine-icy-title", { title: "live" });
    expect(result.current.icyTitle).toBeNull();
    await emit("engine-icy-title", { title: "Air - Alpha Beta Gaga" });
    expect(result.current.icyTitle).toBe("Air - Alpha Beta Gaga");
  });
});
