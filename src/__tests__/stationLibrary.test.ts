import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { askInLibrary, forgetStationLibrary, inLibraryAnswer, resetStationLibrary, songLibraryKey, useSongInLibrary } from "../utils/stationLibrary";

const invokeMock = vi.mocked(invoke);
const AIR = { artistName: "Air", title: "One" };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  resetStationLibrary();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ id: 7 });
});
afterEach(cleanup);

describe("the station library answers", () => {
  it("asks the backend once per song, by its names", async () => {
    askInLibrary(AIR);
    askInLibrary(AIR); // still on its way
    askInLibrary({ artistName: "AIR", title: "one" }); // the same song, folded
    await flush();
    askInLibrary(AIR); // answered
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("find_track_by_metadata", { title: "One", artistName: "Air", albumName: null });
    expect(inLibraryAnswer(songLibraryKey(AIR))).toBe(true);
  });

  it("is false for a song the library doesn't have, and for a failed lookup", async () => {
    invokeMock.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("db closed"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    askInLibrary(AIR);
    askInLibrary({ artistName: "Moby", title: "Two" });
    await flush();
    expect(inLibraryAnswer(songLibraryKey(AIR))).toBe(false);
    expect(inLibraryAnswer(songLibraryKey({ artistName: "Moby", title: "Two" }))).toBe(false);
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  it("asks once however often the hook re-renders, and again after the library changed", async () => {
    const { result, rerender } = renderHook(() => useSongInLibrary(AIR));
    expect(result.current).toBe(false);
    await flush();
    expect(result.current).toBe(true);
    for (let i = 0; i < 5; i++) rerender();
    expect(invokeMock).toHaveBeenCalledTimes(1);

    invokeMock.mockResolvedValue(null);
    act(() => forgetStationLibrary());
    await flush();
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(false);
  });

  it("drops an answer that was asked before the library changed", async () => {
    let answer!: (row: unknown) => void;
    invokeMock.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    askInLibrary(AIR);
    await flush();
    forgetStationLibrary();
    answer({ id: 1 });
    await flush();
    expect(inLibraryAnswer(songLibraryKey(AIR))).toBeUndefined();
  });

  it("asks again for a block on screen whose lookup was dropped", async () => {
    let answer!: (row: unknown) => void;
    invokeMock.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    const { result } = renderHook(() => useSongInLibrary(AIR));
    await flush();
    act(() => forgetStationLibrary());
    answer({ id: 1 }); // the old answer: dropped
    await flush();
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(true); // the new lookup's answer
  });

  it("asks nothing for a block that isn't a song", async () => {
    const { result } = renderHook(() => useSongInLibrary(null));
    await flush();
    expect(result.current).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
