// playTracks' `start` option: a play that starts its entry some other way than
// from the top (Continue from another device: seek there, or cue it paused).
// Still an ordinary play — onPlay (Latest play) fires, context is set.
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import { useRef } from "react";
import { useQueue } from "../hooks/useQueue";
import type { QueueTrack } from "../types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
vi.mock("../utils/tauriEvents", () => ({
  subscribe: () => () => {},
  combineUnlisten: (...fns: Array<() => void>) => () => fns.forEach((f) => f()),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("../telemetry", () => ({ track: vi.fn(), sourceClass: () => "local", bucketCount: () => "0" }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const track = (n: number): QueueTrack => ({
  key: `q:t${n}`, path: null, title: `Song ${n}`, artist_name: "Artist", album_title: null, duration_secs: 100, format: null,
});

describe("playTracks start option", () => {
  it("starts the entry through `start` instead of handlePlay, and still records the play", () => {
    const handlePlay = vi.fn();
    const onPlay = vi.fn();
    const start = vi.fn();
    const { result } = renderHook(() => {
      const restoredRef = useRef(true);
      return useQueue(restoredRef, handlePlay, onPlay);
    });
    act(() => {
      result.current.playTracks([track(1), track(2), track(3)], 1, { name: "Continued from Pixel 8", source: "continuity" }, { start });
    });
    expect(handlePlay).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0][0].title).toBe("Song 2");
    expect(result.current.queueIndex).toBe(1);
    expect(result.current.playlistContext?.name).toBe("Continued from Pixel 8");
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("without it, plays as before", () => {
    const handlePlay = vi.fn();
    const { result } = renderHook(() => {
      const restoredRef = useRef(true);
      return useQueue(restoredRef, handlePlay);
    });
    act(() => { result.current.playTracks([track(1)], 0); });
    expect(handlePlay).toHaveBeenCalledTimes(1);
  });
});
