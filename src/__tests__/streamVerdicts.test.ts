import { describe, it, expect, afterEach } from "vitest";
import {
  STREAM_VERDICTS_MAX,
  coerceStreamVerdict,
  getStreamVerdicts,
  resetStreamVerdicts,
  setStreamVerdict,
  streamVerdictFor,
  subscribeStreamVerdicts,
} from "../utils/streamVerdicts";
import { liveNowPlayingDisplay, playingSong, streamSong } from "../utils/liveStream";
import type { QueueTrack } from "../types";

const station: QueueTrack = {
  key: "q:1", path: "https://radio.example/stream", title: "Groove FM", artist_name: null,
  album_title: null, duration_secs: null, format: null, is_live: true,
};

afterEach(() => resetStreamVerdicts());

describe("stream verdicts", () => {
  it("a plugin's 'not a song' replaces the host's guess", () => {
    expect(streamSong("Morning Show - with Anna", "Groove FM")).toEqual({ artistName: "Morning Show", title: "with Anna" });
    setStreamVerdict("Groove FM", "Morning Show - with Anna", null);
    expect(streamSong("Morning Show - with Anna", "Groove FM")).toBeNull();
    // Another station keeps the guess.
    expect(streamSong("Morning Show - with Anna", "Other FM")).not.toBeNull();
  });

  it("a plugin's song replaces the guess too", () => {
    setStreamVerdict("Groove FM", "SONG: Daft Punk / One More Time", { artistName: "Daft Punk", title: "One More Time" });
    expect(playingSong(station, "SONG: Daft Punk / One More Time")).toMatchObject({ artist_name: "Daft Punk", title: "One More Time" });
  });

  it("matches the station name and the title loosely on case and spaces", () => {
    setStreamVerdict("groove fm ", "Ad  - Break", null);
    expect(streamVerdictFor("Groove FM", "Ad - Break")).toBeNull();
  });

  it("the Now Playing view shows a non-song as text under the station", () => {
    setStreamVerdict("Groove FM", "Morning Show - with Anna", null);
    const d = liveNowPlayingDisplay(station, "Morning Show - with Anna", () => false, getStreamVerdicts());
    expect(d?.track).toMatchObject({ title: "Morning Show - with Anna", artist_name: null });
    expect(d?.introSubtitle).toBe("Groove FM");
  });

  it("tells subscribers once per change, and keeps a bounded number", () => {
    let calls = 0;
    const off = subscribeStreamVerdicts(() => { calls++; });
    setStreamVerdict("Groove FM", "A - B", null);
    setStreamVerdict("Groove FM", "A - B", null);
    expect(calls).toBe(1);
    off();
    for (let i = 0; i < STREAM_VERDICTS_MAX + 10; i++) setStreamVerdict("Groove FM", `T ${i}`, null);
    expect(getStreamVerdicts().size).toBe(STREAM_VERDICTS_MAX);
    expect(streamVerdictFor("Groove FM", "A - B")).toBeUndefined();
  });

  it("refuses malformed answers", () => {
    expect(coerceStreamVerdict(null)).toBeNull();
    expect(coerceStreamVerdict({ artistName: " A ", title: "B" })).toEqual({ artistName: "A", title: "B" });
    expect(coerceStreamVerdict({ artistName: "", title: "B" })).toBeUndefined();
    expect(coerceStreamVerdict("A - B")).toBeUndefined();
    expect(coerceStreamVerdict(undefined)).toBeUndefined();
    expect(setStreamVerdict("Groove FM", "  ", null)).toBe(false);
  });
});
