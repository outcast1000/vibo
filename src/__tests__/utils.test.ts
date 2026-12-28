import { describe, it, expect } from "vitest";
import { formatDuration, formatMinSec, isVideoTrack, collectionKindLabel, formatUpdateInterval, parseSubsonicUrl, shouldScrobble } from "../utils";
import type { Track } from "../types";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 1, path: "file:///test.mp3", title: "Test", artist_id: null,
    artist_name: null, album_id: null, album_title: null, year: null,
    track_number: null, duration_secs: null, format: null, file_size: null,
    collection_id: null, collection_name: null,
    liked: 0,
    added_at: null, modified_at: null,
    ...overrides,
  };
}

describe("formatDuration", () => {
  it("formats seconds into m:ss", () => {
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(0)).toBe("--:--");
    expect(formatDuration(3600)).toBe("60:00");
    expect(formatDuration(59)).toBe("0:59");
  });

  it("returns --:-- for null/undefined", () => {
    expect(formatDuration(null)).toBe("--:--");
    expect(formatDuration(undefined)).toBe("--:--");
  });
});

describe("formatMinSec", () => {
  it("shows zero as a real value and rounds down", () => {
    expect(formatMinSec(0)).toBe("0:00");
    expect(formatMinSec(59.9)).toBe("0:59");
    expect(formatMinSec(65)).toBe("1:05");
    expect(formatMinSec(3600)).toBe("60:00");
  });

  it("never goes below 0:00", () => {
    expect(formatMinSec(-3)).toBe("0:00");
    expect(formatMinSec(Number.NaN)).toBe("0:00");
  });
});

describe("isVideoTrack", () => {
  it("returns true for video formats", () => {
    for (const fmt of ["mp4", "m4v", "mov", "webm"]) {
      expect(isVideoTrack(makeTrack({ format: fmt }))).toBe(true);
    }
  });

  it("returns false for audio formats", () => {
    for (const fmt of ["mp3", "flac", "aac", "wav"]) {
      expect(isVideoTrack(makeTrack({ format: fmt }))).toBe(false);
    }
  });

  it("returns false for null format with an audio path", () => {
    expect(isVideoTrack(makeTrack({ format: null }))).toBe(false);
  });

  it("infers video from the path extension when format is missing", () => {
    expect(isVideoTrack(makeTrack({ format: null, path: "file:///clips/holiday.mp4" }))).toBe(true);
    expect(isVideoTrack(makeTrack({ format: null, path: "file:///clips/holiday.MOV" }))).toBe(true);
    expect(isVideoTrack(makeTrack({ format: "", path: "file:///clips/holiday.webm" }))).toBe(true);
  });

  it("ignores query/fragment suffixes when reading the path extension", () => {
    expect(isVideoTrack(makeTrack({ format: null, path: "file:///clips/holiday.mp4#v=12" }))).toBe(true);
    expect(isVideoTrack(makeTrack({ format: null, path: "https://host/v/clip.mp4?token=abc" }))).toBe(true);
  });

  it("returns false when neither format nor path indicate video", () => {
    expect(isVideoTrack(makeTrack({ format: null, path: "file:///songs/track.mp3" }))).toBe(false);
    expect(isVideoTrack(makeTrack({ format: null, path: "subsonic://col/123" }))).toBe(false);
    expect(isVideoTrack(makeTrack({ format: null, path: null }))).toBe(false);
  });

  it("lets a known format win over the path extension", () => {
    // Real audio file with a misleading name shouldn't be treated as video.
    expect(isVideoTrack(makeTrack({ format: "mp3", path: "file:///weird.mp4" }))).toBe(false);
  });
});

describe("collectionKindLabel", () => {
  it("returns labels for known kinds", () => {
    expect(collectionKindLabel("local")).toBe("Local");
    expect(collectionKindLabel("subsonic")).toBe("Server");
    expect(collectionKindLabel("seed")).toBe("Test");
  });

  it("names a local folder on a network share", () => {
    expect(collectionKindLabel("local", null, true)).toBe("Network");
    expect(collectionKindLabel("local", null, false)).toBe("Local");
  });

  it("names an Emby server by its saved flavor", () => {
    expect(collectionKindLabel("jellyfin", "emby")).toBe("Emby");
    expect(collectionKindLabel("jellyfin", "jellyfin")).toBe("Jellyfin");
    expect(collectionKindLabel("jellyfin", null)).toBe("Jellyfin");
  });

  it("returns raw kind for unknown", () => {
    expect(collectionKindLabel("unknown")).toBe("unknown");
  });
});

describe("parseSubsonicUrl", () => {
  it("parses user:pass@host", () => {
    const result = parseSubsonicUrl("subsonic://testuser:testpass@demo.navidrome.org");
    expect(result).toEqual({
      serverUrl: "https://demo.navidrome.org",
      username: "testuser",
      password: "testpass",
    });
  });

  it("parses with port and path", () => {
    const result = parseSubsonicUrl("subsonic://user:pass@myserver.com:4533/music");
    expect(result).toEqual({
      serverUrl: "https://myserver.com:4533/music",
      username: "user",
      password: "pass",
    });
  });

  it("decodes percent-encoded credentials", () => {
    const result = parseSubsonicUrl("subsonic://user%40domain:p%40ss%3Aword@host.com");
    expect(result).toEqual({
      serverUrl: "https://host.com",
      username: "user@domain",
      password: "p@ss:word",
    });
  });

  it("returns null for missing username", () => {
    expect(parseSubsonicUrl("subsonic://host.com")).toBeNull();
  });

  it("returns null for invalid URL", () => {
    expect(parseSubsonicUrl("not a url")).toBeNull();
  });

  it("handles empty password", () => {
    const result = parseSubsonicUrl("subsonic://user:@host.com");
    expect(result).toEqual({
      serverUrl: "https://host.com",
      username: "user",
      password: "",
    });
  });
});

describe("shouldScrobble", () => {
  it("returns false for null duration", () => {
    expect(shouldScrobble(100, null)).toBe(false);
  });

  it("returns false for tracks under 30 seconds", () => {
    expect(shouldScrobble(25, 29)).toBe(false);
    expect(shouldScrobble(15, 15)).toBe(false);
  });

  it("returns true at 50% for short tracks", () => {
    // 60s track: threshold = min(30, 240) = 30
    expect(shouldScrobble(29, 60)).toBe(false);
    expect(shouldScrobble(30, 60)).toBe(true);
  });

  it("returns true at 50% for medium tracks", () => {
    // 180s track: threshold = min(90, 240) = 90
    expect(shouldScrobble(89, 180)).toBe(false);
    expect(shouldScrobble(90, 180)).toBe(true);
  });

  it("caps at 240 seconds for long tracks", () => {
    // 1200s track: threshold = min(600, 240) = 240
    expect(shouldScrobble(239, 1200)).toBe(false);
    expect(shouldScrobble(240, 1200)).toBe(true);
  });

  it("returns true for exactly 30s track at 50%", () => {
    expect(shouldScrobble(15, 30)).toBe(true);
    expect(shouldScrobble(14, 30)).toBe(false);
  });
});

describe("formatUpdateInterval", () => {
  it.each([
    [15, "15 minutes", "15m"],
    [30, "30 minutes", "30m"],
    [60, "1 hour", "1h"],
    [180, "3 hours", "3h"],
    [1440, "24 hours", "24h"],
    [4320, "3 days", "3 days"],
    [10080, "7 days", "7 days"],
    [43200, "30 days", "30 days"],
  ])("%i minutes reads %s / %s", (mins, long, short) => {
    expect(formatUpdateInterval(mins, "long")).toBe(long);
    expect(formatUpdateInterval(mins, "short")).toBe(short);
  });

  it("keeps hours past a day that aren't whole days", () => {
    expect(formatUpdateInterval(2160, "short")).toBe("36h");
  });
});
