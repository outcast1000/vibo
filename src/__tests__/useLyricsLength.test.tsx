// The Now Playing lyrics lookup carries the song's length so LRCLIB can tell
// this cut from another (studio vs live). A stream entry has no length until
// the player measures one, and the answer is cached by title + artist alone,
// so the lookup waits for it — briefly — instead of asking without.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { InfoEntity } from "../types/informationTypes";
import type { QueueTrack } from "../types";

const seen: (InfoEntity | null)[] = [];
vi.mock("../hooks/useInformationTypes", () => ({
  useInformationTypes: ({ entity }: { entity: InfoEntity | null }) => {
    seen.push(entity);
    return { sections: [], ready: true };
  },
}));

import { useLyrics, lyricsLookupLength, LYRICS_LENGTH_WAIT_MS } from "../hooks/useLyrics";

const track = (over: Partial<QueueTrack> = {}): QueueTrack => ({
  key: "q:1", path: "ytdlp://x", title: "Song", artist_name: "Band", album_title: null,
  duration_secs: null, format: null, ...over,
});
const invokeInfoFetch = vi.fn();
const last = () => seen[seen.length - 1];

beforeEach(() => { seen.length = 0; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("lyricsLookupLength", () => {
  it("prefers the entry's own length, then the player's", () => {
    expect(lyricsLookupLength({ duration_secs: 200 }, 210)).toBe(200);
    expect(lyricsLookupLength({ duration_secs: null }, 210.5)).toBe(210.5);
    expect(lyricsLookupLength({ duration_secs: 0 }, 0)).toBeUndefined();
    expect(lyricsLookupLength(null, null)).toBeUndefined();
  });
});

describe("useLyrics length", () => {
  it("asks at once with the entry's own length", () => {
    renderHook(() => useLyrics({ track: track({ duration_secs: 200 }), invokeInfoFetch }));
    expect(last()?.durationSecs).toBe(200);
  });

  it("waits for the player's length instead of asking without one", () => {
    const { result, rerender } = renderHook(
      ({ secs }) => useLyrics({ track: track(), invokeInfoFetch, playerDurationSecs: secs }),
      { initialProps: { secs: 0 } },
    );
    expect(last()).toBeNull();
    expect(result.current).toMatchObject({ status: "loading", ready: false });
    rerender({ secs: 263.4 });
    expect(last()).toMatchObject({ name: "Song", durationSecs: 263.4 });
  });

  it("asks without a length once the wait runs out", () => {
    renderHook(() => useLyrics({ track: track(), invokeInfoFetch, playerDurationSecs: 0 }));
    expect(last()).toBeNull();
    act(() => { vi.advanceTimersByTime(LYRICS_LENGTH_WAIT_MS); });
    expect(last()).toMatchObject({ name: "Song", durationSecs: undefined });
  });

  it("waits again for the next track", () => {
    const { rerender } = renderHook(
      ({ t }) => useLyrics({ track: t, invokeInfoFetch, playerDurationSecs: 0 }),
      { initialProps: { t: track() } },
    );
    act(() => { vi.advanceTimersByTime(LYRICS_LENGTH_WAIT_MS); });
    expect(last()).not.toBeNull();
    rerender({ t: track({ key: "q:2", title: "Other" }) });
    expect(last()).toBeNull();
  });

  it("doesn't wait while disabled", () => {
    const { result } = renderHook(() => useLyrics({ track: track(), enabled: false, invokeInfoFetch }));
    expect(last()).toBeNull();
    expect(result.current.status).toBe("empty");
  });
});
