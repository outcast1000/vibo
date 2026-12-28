// Stepping the queue more than once before React commits — what an auto-skip
// does when the track it moved to fails at once. Each step must start from the
// entry the last one reached; reading the committed index replayed the failed
// track until the skip limit opened the error modal.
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

function makeTrack(n: number): QueueTrack {
  return {
    key: `t:${n}`,
    path: `file:///song-${n}.mp3`,
    title: `Song ${n}`,
    artist_name: "Artist",
    album_title: "Album",
    duration_secs: 100,
    format: "mp3",
  };
}

function mountQueue(startIndex: number) {
  const played: string[] = [];
  const view = renderHook(() => {
    const restoredRef = useRef(true);
    return useQueue(restoredRef, (track) => { played.push(track.title); });
  });
  act(() => { view.result.current.playTracks([1, 2, 3, 4].map(makeTrack), startIndex); });
  played.length = 0;
  return { result: view.result, played };
}

describe("stepping before React commits", () => {
  it("playNext twice plays two different tracks", () => {
    const { result, played } = mountQueue(0);
    act(() => {
      result.current.playNext("auto");
      result.current.playNext("auto");
    });
    expect(played).toEqual(["Song 2", "Song 3"]);
    expect(result.current.queueIndex).toBe(2);
  });

  it("playNext reports the end of the queue instead of replaying the last track", () => {
    const { result, played } = mountQueue(2);
    let more = true;
    act(() => {
      result.current.playNext("auto");
      more = result.current.playNext("auto");
    });
    expect(more).toBe(false);
    expect(played).toEqual(["Song 4"]);
    expect(result.current.queueIndex).toBe(3);
  });

  it("playPrevious twice goes back two tracks", () => {
    const { result, played } = mountQueue(3);
    act(() => {
      result.current.playPrevious();
      result.current.playPrevious();
    });
    expect(played).toEqual(["Song 3", "Song 2"]);
    expect(result.current.queueIndex).toBe(1);
  });
});
