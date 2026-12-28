import { describe, it, expect } from "vitest";
import { countSavedByName, toPlaylistTrackPayload } from "../utils/playlistPayload";
import type { QueueTrack } from "../types";

describe("countSavedByName", () => {
  const row = (source: string | null) => ({
    title: "S", artist_name: null, album_name: null, duration_secs: null, source, image_url: null,
  });

  it("counts rows without a source, leaving out the ones skipped as duplicates", () => {
    const rows = [row(null), row("file:///a.mp3"), row(null)];
    expect(countSavedByName(rows)).toBe(2);
    expect(countSavedByName(rows, [0, 1])).toBe(1);
  });
});

describe("toPlaylistTrackPayload", () => {
  it("maps a full QueueTrack to the backend payload shape", () => {
    const t: QueueTrack = {
      key: "lib:5",
      path: "file:///music/a.flac",
      title: "Song A",
      artist_name: "Artist A",
      album_title: "Album A",
      duration_secs: 210.5,
      format: "flac",
      image_url: "/imgs/a.jpg",
    };
    expect(toPlaylistTrackPayload(t)).toEqual({
      title: "Song A",
      artist_name: "Artist A",
      album_name: "Album A",
      duration_secs: 210.5,
      source: "file:///music/a.flac",
      image_url: "/imgs/a.jpg",
    });
  });

  it("coalesces every optional field to null (never undefined — serde needs the keys)", () => {
    const t: QueueTrack = {
      key: "ext:1",
      path: null,
      title: "Bare",
      artist_name: null,
      album_title: null,
      duration_secs: null,
      format: null,
    };
    expect(toPlaylistTrackPayload(t)).toEqual({
      title: "Bare",
      artist_name: null,
      album_name: null,
      duration_secs: null,
      source: null,
      image_url: null,
    });
  });
});
