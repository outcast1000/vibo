import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { mergeOpenedBatches, droppedToQueueTrack } from "../utils/droppedMedia";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

let emitOpened: (() => void) | null = null;
vi.mock("../utils/tauriEvents", () => ({
  subscribe: (event: string, handler: () => void) => {
    if (event === "media-files-opened") emitOpened = handler;
    return () => { emitOpened = null; };
  },
}));

import { useOpenedMediaFiles, OPEN_COALESCE_MS, OPEN_APPEND_WINDOW_MS } from "../hooks/useOpenedMediaFiles";

describe("mergeOpenedBatches", () => {
  it("keeps one delivery's order (Finder's)", () => {
    expect(mergeOpenedBatches([["/m/b.mp3", "/m/a.mp3"]])).toEqual(["/m/b.mp3", "/m/a.mp3"]);
  });

  it("sorts several deliveries by path, numbers as numbers (Explorer: one per file)", () => {
    expect(mergeOpenedBatches([["D:\\A\\10 x.mp3"], ["D:\\A\\2 x.mp3"], ["D:\\A\\01 x.mp3"]]))
      .toEqual(["D:\\A\\01 x.mp3", "D:\\A\\2 x.mp3", "D:\\A\\10 x.mp3"]);
  });

  it("drops duplicates and empty deliveries", () => {
    expect(mergeOpenedBatches([["/a.mp3"], [], ["/a.mp3"]])).toEqual(["/a.mp3"]);
    expect(mergeOpenedBatches([])).toEqual([]);
  });
});

describe("droppedToQueueTrack", () => {
  it("carries every field and mints a fresh key", () => {
    const d = { path: "file:///a.flac", title: "A", artist_name: "X", album_artist_name: "Y", album_title: "Z", duration_secs: 61, format: "flac" };
    const a = droppedToQueueTrack(d);
    const b = droppedToQueueTrack(d);
    expect(a).toMatchObject({ path: "file:///a.flac", title: "A", artist_name: "X", album_artist_name: "Y", album_title: "Z", duration_secs: 61, format: "flac" });
    expect(a.key).not.toEqual(b.key);
  });
});

describe("useOpenedMediaFiles", () => {
  const dropped = (p: string) => ({ path: `file://${p}`, title: p, artist_name: null, album_artist_name: null, album_title: null, duration_secs: null, format: "mp3" });

  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  /** A queue that knows its current play generation, like useQueue's:
   * `appendToPlaySession` appends only to the play still current. */
  function setup(restored: boolean) {
    let gen = 0;
    let queue: string[] = [];
    const playTracks = vi.fn((tracks: { path: string | null }[], _startIndex: number) => {
      queue = tracks.map((t) => t.path ?? "");
      return ++gen;
    });
    const appendToPlaySession = vi.fn((g: number, tracks: { path: string | null }[]) => {
      if (g !== gen) return null;
      queue = [...queue, ...tracks.map((t) => t.path ?? "")];
      return { index: 0, tracks };
    });
    /** The user plays something else (a new generation). */
    const userPlays = () => { queue = ["file:///other.mp3"]; gen++; };
    const notify = vi.fn();
    const restoreAppliedRef = { current: restored };
    const hook = renderHook(() => useOpenedMediaFiles({ restoreAppliedRef, playTracks, appendToPlaySession, notify }));
    return { playTracks, appendToPlaySession, notify, restoreAppliedRef, hook, userPlays, queue: () => queue };
  }

  /** The backend stash: deliveries pushed by the test, drained by take. */
  function stashBackend(resolveDelayMs = 0) {
    const stash: string[][] = [];
    invoke.mockImplementation(async (cmd: string, args?: { paths: string[] }) => {
      if (cmd === "take_pending_media_open") return stash.splice(0);
      if (cmd === "resolve_dropped_paths") {
        if (resolveDelayMs) await new Promise((r) => setTimeout(r, resolveDelayMs));
        return args!.paths.map(dropped);
      }
      throw new Error(cmd);
    });
    return (...paths: string[]) => { stash.push(paths); emitOpened!(); };
  }

  it("replaces the queue with the opened files, a burst coalesced into one play", async () => {
    invoke.mockImplementation(async (cmd: string, args?: { paths: string[] }) => {
      if (cmd === "take_pending_media_open") return [["/m/2.mp3"], ["/m/1.mp3"]];
      if (cmd === "resolve_dropped_paths") return args!.paths.map(dropped);
      throw new Error(cmd);
    });
    const { playTracks } = setup(true);
    act(() => { emitOpened!(); emitOpened!(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    expect(invoke.mock.calls.filter(([c]) => c === "take_pending_media_open")).toHaveLength(1);
    expect(playTracks).toHaveBeenCalledTimes(1);
    const [tracks] = playTracks.mock.calls[0];
    expect(tracks.map((t) => t.path)).toEqual(["file:///m/1.mp3", "file:///m/2.mp3"]);
  });

  it("waits for the restore: a nudge before it is ignored, the stash is taken after", async () => {
    invoke.mockImplementation(async (cmd: string, args?: { paths: string[] }) => {
      if (cmd === "take_pending_media_open") return [["/m/a.mp3"]];
      return args!.paths.map(dropped);
    });
    const { playTracks, hook } = setup(false);
    act(() => emitOpened!());
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS * 2); });
    expect(invoke).not.toHaveBeenCalled();
    act(() => hook.result.current.onRestoreApplied());
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    expect(playTracks).toHaveBeenCalledTimes(1);
  });

  it("leaves the queue alone and says so when nothing could be read", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "take_pending_media_open" ? [["/gone.mp3"]] : []));
    const { playTracks, notify } = setup(true);
    act(() => emitOpened!());
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    expect(playTracks).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Couldn't open"), { kind: "warning" });
  });

  it("does nothing when the stash is empty", async () => {
    invoke.mockResolvedValue([]);
    const { playTracks, notify } = setup(true);
    act(() => emitOpened!());
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    expect(playTracks).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("appends a file that arrives after the wait but soon after the play (a slow Explorer process)", async () => {
    const deliver = stashBackend();
    const { playTracks, queue } = setup(true);
    act(() => deliver("/m/01.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    act(() => deliver("/m/02.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    expect(playTracks).toHaveBeenCalledTimes(1);
    expect(queue()).toEqual(["file:///m/01.mp3", "file:///m/02.mp3"]);
  });

  it("takes a delivery that lands while the last batch is still being read after it, appended", async () => {
    const deliver = stashBackend(1000); // a slow tag read (network share)
    const { playTracks, queue } = setup(true);
    act(() => deliver("/m/01.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS + 200); }); // reading 01
    act(() => deliver("/m/02.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(playTracks).toHaveBeenCalledTimes(1);
    expect(queue()).toEqual(["file:///m/01.mp3", "file:///m/02.mp3"]);
    expect(invoke.mock.calls.filter(([c]) => c === "resolve_dropped_paths")).toHaveLength(2); // never two at once
  });

  it("replaces again once the append window has passed", async () => {
    const deliver = stashBackend();
    const { playTracks, queue } = setup(true);
    act(() => deliver("/m/a.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_APPEND_WINDOW_MS + 1); });
    act(() => deliver("/m/b.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    expect(playTracks).toHaveBeenCalledTimes(2);
    expect(queue()).toEqual(["file:///m/b.mp3"]);
  });

  it("never appends into something the user started meanwhile: it replaces that instead", async () => {
    const deliver = stashBackend();
    const { playTracks, userPlays, queue } = setup(true);
    act(() => deliver("/m/a.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    userPlays();
    act(() => deliver("/m/b.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    expect(playTracks).toHaveBeenCalledTimes(2);
    expect(queue()).toEqual(["file:///m/b.mp3"]);
  });

  it("doesn't append a file the open play already has", async () => {
    const deliver = stashBackend();
    const { appendToPlaySession, queue } = setup(true);
    act(() => deliver("/m/a.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    act(() => deliver("/m/a.mp3"));
    await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_COALESCE_MS); });
    expect(appendToPlaySession).not.toHaveBeenCalled();
    expect(queue()).toEqual(["file:///m/a.mp3"]);
  });
});
