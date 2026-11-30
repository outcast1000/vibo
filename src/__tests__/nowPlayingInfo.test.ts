import { describe, it, expect } from "vitest";
import type { QueueTrack } from "../types";
import type { EngineMediaInfo } from "../playback/nativeEngine";
import {
  isNowPlayingItemSelected,
  resolvePlayingTrackQuality,
  migrateNowPlayingSelection,
  migrateNowPlayingPersistence,
  migrateNowPlayingOrder,
  listeningHistoryLine,
  formatPlaysRank,
  withQualitySource,
  formatUpNext,
  formatPlayingFrom,
  formatListeningHistory,
  formatAgo,
  formatPlays,
  formatSource,
  formatQuality,
  formatEngineQuality,
  formatEngineVideoQuality,
  resolutionShorthand,
  formatTags,
  nextCycleIndex,
  nowPlayingItemTop,
  nowPlayingSteadyOrder,
  nowPlayingItemStyle,
  nowPlayingStyleClass,
  nowPlayingOrderedItems,
  isValidNowPlayingTop,
  NOW_PLAYING_TOP_PRESETS,
  NOW_PLAYING_TOP_REQUEST,
  BUILTIN_DESCRIPTORS,
  parseNowPlayingKind,
  type NowPlayingInfoKind,
  type NowPlayingInfoDescriptor,
  type NowPlayingInfoResolved,
} from "../hooks/useNowPlayingInfo";
import { NOW_PLAYING_DWELL_OPTIONS, parseDwellValue } from "../components/NowPlayingInfoSettings";
import {
  initialCycleState,
  nowPlayingRequestSig,
  trackOnRequestItems,
  type NowPlayingCycleState,
} from "../components/NowPlayingInfoCycler";

const ITEMS: NowPlayingInfoDescriptor[] = [
  { id: "builtin:artist-album", label: "Artist · Album", defaultEnabled: true },
  { id: "builtin:artist", label: "Artist", defaultEnabled: false },
  { id: "builtin:plays-rank", label: "Plays · Rank", defaultEnabled: true },
  { id: "lastfm:scrobbles", label: "Scrobbles", defaultEnabled: true },
];

describe("isNowPlayingItemSelected", () => {
  it("uses each item's registered default when there's no explicit choice", () => {
    expect(isNowPlayingItemSelected("builtin:artist-album", {}, ITEMS)).toBe(true);
    expect(isNowPlayingItemSelected("builtin:plays-rank", {}, ITEMS)).toBe(true);
    expect(isNowPlayingItemSelected("lastfm:scrobbles", {}, ITEMS)).toBe(true);
    expect(isNowPlayingItemSelected("builtin:artist", {}, ITEMS)).toBe(false);
  });

  it("falls back to off for an unknown item", () => {
    expect(isNowPlayingItemSelected("mystery:thing", {}, ITEMS)).toBe(false);
  });

  it("respects an explicit selection over the default", () => {
    expect(isNowPlayingItemSelected("builtin:artist-album", { "builtin:artist-album": false }, ITEMS)).toBe(false);
    expect(isNowPlayingItemSelected("builtin:artist", { "builtin:artist": true }, ITEMS)).toBe(true);
  });
});

describe("formatPlays", () => {
  it("returns null when there's nothing to show", () => {
    expect(formatPlays(0)).toBeNull();
    expect(formatPlays(null)).toBeNull();
    expect(formatPlays(undefined)).toBeNull();
    expect(formatPlays(-5)).toBeNull();
  });

  it("singularizes a single play", () => {
    expect(formatPlays(1)).toBe("1 play");
  });

  it("pluralizes multiple plays", () => {
    expect(formatPlays(2)).toBe("2 plays");
    expect(formatPlays(42)).toBe("42 plays");
  });
});

describe("formatSource", () => {
  it("maps schemes to readable names", () => {
    expect(formatSource("file:///music/a.flac")).toBe("Local");
    expect(formatSource("/music/a.flac")).toBe("Local");
    expect(formatSource("subsonic://1/42")).toBe("Subsonic");
    expect(formatSource("https://example.com/a.mp3")).toBe("Web");
    expect(formatSource("tidal://12345")).toBe("Tidal");
  });

  it("returns null for an unknown/empty path", () => {
    expect(formatSource(null)).toBeNull();
    expect(formatSource(undefined)).toBeNull();
    expect(formatSource("")).toBeNull();
  });
});

describe("formatQuality", () => {
  it("shows sample rate + bit depth for lossless", () => {
    expect(formatQuality("flac", { sample_rate: 44100, bit_depth: 16 })).toBe("FLAC · 44.1 kHz · 16-bit");
  });

  it("shows bitrate for lossy", () => {
    expect(formatQuality("mp3", { bitrate: 320 })).toBe("MP3 · 320 kbps");
  });

  it("falls back to format alone when no props", () => {
    expect(formatQuality("opus", null)).toBe("OPUS");
  });

  it("returns null when nothing is known", () => {
    expect(formatQuality(null, null)).toBeNull();
  });
});

describe("formatEngineQuality", () => {
  it("shows codec + sample rate + bit depth for the unambiguous sample formats", () => {
    expect(formatEngineQuality({ codec: "flac", sampleRate: 44100, format: "s16", bitrate: null }))
      .toBe("FLAC · 44.1 kHz · 16-bit");
  });

  // `audio-params/format` is the decoder's output, not the file's depth: a
  // 24-bit FLAC decodes to s32 (measured against real libmpv), and every lossy
  // codec decodes to float. Claiming a depth from either is a wrong number in
  // the one field a hi-res listener is reading — the sample rate must survive
  // it, which is what the old rate-hangs-off-depth branch got wrong.
  it("states no bit depth for the wide formats, and keeps the sample rate", () => {
    expect(formatEngineQuality({ codec: "flac", sampleRate: 96000, format: "s32", bitrate: 4231000 }))
      .toBe("FLAC · 96.0 kHz · 4231 kbps");
    expect(formatEngineQuality({ codec: "flac", sampleRate: 96000, format: "s32", bitrate: null }))
      .toBe("FLAC · 96.0 kHz");
    expect(formatEngineQuality({ codec: "aac", sampleRate: 48000, format: "floatp", bitrate: 128000 }))
      .toBe("AAC · 48.0 kHz · 128 kbps");
  });

  it("falls back to bitrate when the sample format is unknown", () => {
    expect(formatEngineQuality({ codec: "mp3", sampleRate: null, format: null, bitrate: 320000 }))
      .toBe("MP3 · 320 kbps");
  });

  it("falls back to sample rate alone", () => {
    expect(formatEngineQuality({ codec: "vorbis", sampleRate: 44100, format: "weird", bitrate: null }))
      .toBe("VORBIS · 44.1 kHz");
  });

  it("returns null for no info / empty info", () => {
    expect(formatEngineQuality(null)).toBeNull();
    expect(formatEngineQuality({ codec: null, sampleRate: null, format: null, bitrate: null })).toBeNull();
  });
});

describe("resolutionShorthand", () => {
  it("maps standard heights to tier labels", () => {
    expect(resolutionShorthand(3840, 2160)).toBe("4K");
    expect(resolutionShorthand(2560, 1440)).toBe("1440p");
    expect(resolutionShorthand(1920, 1080)).toBe("1080p");
    expect(resolutionShorthand(1280, 720)).toBe("720p");
    expect(resolutionShorthand(854, 480)).toBe("480p");
    expect(resolutionShorthand(7680, 4320)).toBe("8K");
  });

  it("snaps slightly-cropped heights to the nearest tier", () => {
    expect(resolutionShorthand(1920, 1072)).toBe("1080p");
    expect(resolutionShorthand(3840, 2140)).toBe("4K");
  });

  it("uses width as a fallback tier signal and falls back to `${h}p`", () => {
    expect(resolutionShorthand(3840, 0)).toBe("4K");
    expect(resolutionShorthand(0, 300)).toBe("300p");
  });

  it("returns null when nothing is known", () => {
    expect(resolutionShorthand(null, null)).toBeNull();
    expect(resolutionShorthand(0, 0)).toBeNull();
  });
});

describe("formatEngineVideoQuality", () => {
  it("shows codec + resolution shorthand + fps", () => {
    expect(formatEngineVideoQuality({ videoCodec: "h264", width: 1920, height: 1080, fps: 30 }))
      .toBe("H264 · 1080p · 30fps");
    expect(formatEngineVideoQuality({ videoCodec: "vp9", width: 3840, height: 2160, fps: 59.94 }))
      .toBe("VP9 · 4K · 60fps");
  });

  it("omits missing parts", () => {
    expect(formatEngineVideoQuality({ videoCodec: "av1", width: null, height: null, fps: null }))
      .toBe("AV1");
    expect(formatEngineVideoQuality({ videoCodec: null, width: 1280, height: 720, fps: null }))
      .toBe("720p");
  });

  it("returns null for audio-only / no info", () => {
    expect(formatEngineVideoQuality(null)).toBeNull();
    expect(formatEngineVideoQuality({ videoCodec: null, width: null, height: null, fps: null })).toBeNull();
    // Audio-only engine info (no video fields) → null.
    expect(formatEngineVideoQuality({ videoCodec: null, width: 0, height: 0, fps: 0 })).toBeNull();
  });
});

describe("formatTags", () => {
  it("prefixes each tag with # and joins with a separator", () => {
    expect(formatTags(["rock", "jazz"])).toBe("#rock · #jazz");
    expect(formatTags(["80s"])).toBe("#80s");
  });

  it("returns null when there are no tags", () => {
    expect(formatTags([])).toBeNull();
    expect(formatTags(null)).toBeNull();
    expect(formatTags(undefined)).toBeNull();
  });
});

describe("nextCycleIndex", () => {
  it("wraps at the end", () => {
    expect(nextCycleIndex(0, 3)).toBe(1);
    expect(nextCycleIndex(2, 3)).toBe(0);
  });

  it("stays at 0 for empty or single-item sets", () => {
    expect(nextCycleIndex(0, 0)).toBe(0);
    expect(nextCycleIndex(5, 0)).toBe(0);
    expect(nextCycleIndex(0, 1)).toBe(0);
  });
});

/** A built-in descriptor by id, as the hook registers it. */
function builtin(id: string): NowPlayingInfoDescriptor {
  const d = BUILTIN_DESCRIPTORS.find((b) => b.id === id);
  if (!d) throw new Error(`no built-in ${id}`);
  return d;
}

/** A plugin item as usePlugins hands it over (no kind unless declared). */
function pluginItem(id: string, kind?: NowPlayingInfoKind): NowPlayingInfoDescriptor {
  return { id, label: id, defaultEnabled: false, kind };
}

describe("nowPlayingItemTop", () => {
  it("defaults to 1 for an item with no kind and no stored value", () => {
    expect(nowPlayingItemTop(builtin("builtin:artist-album"), {})).toBe(1);
    expect(nowPlayingItemTop(pluginItem("x:y"), {})).toBe(1);
  });

  it("uses a built-in's own default over its kind's", () => {
    expect(nowPlayingItemTop(builtin("builtin:lyrics-synced"), {})).toBe(NOW_PLAYING_TOP_REQUEST);
    // A stat that stays in the rotation, unlike the stat kind's preview-only default.
    expect(nowPlayingItemTop(builtin("builtin:plays-rank"), {})).toBe(1);
  });

  it("gives a plugin stat the stat kind's preview-only default", () => {
    expect(nowPlayingItemTop(pluginItem("spotify-browse:spotify-plays", "stat"), {})).toBe(0);
    expect(nowPlayingItemTop(pluginItem("x:detail", "detail"), {})).toBe(1);
  });

  it("treats a plugin item by its kind, never by its id", () => {
    expect(nowPlayingItemTop(pluginItem("lastfm:scrobbles"), {})).toBe(1);
    expect(nowPlayingItemTop(pluginItem("lastfm:scrobbles", "stat"), {})).toBe(0);
  });

  it("lets a valid stored override beat the default", () => {
    expect(nowPlayingItemTop(builtin("builtin:lyrics-synced"), { "builtin:lyrics-synced": 2 })).toBe(2);
    expect(nowPlayingItemTop(pluginItem("lastfm:scrobbles", "stat"), { "lastfm:scrobbles": 10 })).toBe(10);
  });

  it("returns any of the allowed presets verbatim (including 0 = preview only)", () => {
    for (const p of NOW_PLAYING_TOP_PRESETS) {
      expect(nowPlayingItemTop(pluginItem("x"), { x: p })).toBe(p);
    }
  });

  it("accepts the on-request sentinel as a stored override", () => {
    expect(nowPlayingItemTop(pluginItem("x"), { x: NOW_PLAYING_TOP_REQUEST })).toBe(NOW_PLAYING_TOP_REQUEST);
    expect(isValidNowPlayingTop(NOW_PLAYING_TOP_REQUEST)).toBe(true);
  });

  it("falls back to the default (or 1) for values that aren't allowed presets", () => {
    expect(nowPlayingItemTop(pluginItem("x"), { x: 3 })).toBe(1);
    expect(nowPlayingItemTop(pluginItem("x"), { x: 7 })).toBe(1);
    expect(nowPlayingItemTop(pluginItem("x"), { x: -2 })).toBe(1);
    expect(nowPlayingItemTop(builtin("builtin:lyrics-synced"), { "builtin:lyrics-synced": 3 })).toBe(NOW_PLAYING_TOP_REQUEST);
  });

  it("includes 0 as a valid preset (preview-only)", () => {
    expect(NOW_PLAYING_TOP_PRESETS).toContain(0);
  });
});

describe("nowPlayingItemStyle", () => {
  it("italicizes the lyrics", () => {
    expect(nowPlayingItemStyle(builtin("builtin:lyrics-synced"))).toEqual({ italic: true });
  });

  it("accents every play stat, built-in or plugin", () => {
    expect(nowPlayingItemStyle(builtin("builtin:plays-rank"))).toEqual({ role: "accent" });
    expect(nowPlayingItemStyle(builtin("builtin:history"))).toEqual({ role: "accent" });
    expect(nowPlayingItemStyle(pluginItem("spotify-browse:spotify-plays", "stat"))).toEqual({ role: "accent" });
    expect(nowPlayingItemStyle(pluginItem("lastfm:scrobbles", "stat"))).toEqual({ role: "accent" });
  });

  it("mutes secondary metadata items", () => {
    expect(nowPlayingItemStyle(builtin("builtin:quality"))).toEqual({ role: "muted" });
    expect(nowPlayingItemStyle(builtin("builtin:tags"))).toEqual({ role: "muted" });
    expect(nowPlayingItemStyle(builtin("builtin:playing-from"))).toEqual({ role: "muted" });
  });

  it("returns undefined (default style) for the identity items and items with no kind", () => {
    expect(nowPlayingItemStyle(builtin("builtin:artist-album"))).toBeUndefined();
    expect(nowPlayingItemStyle(builtin("builtin:up-next"))).toBeUndefined();
    expect(nowPlayingItemStyle(pluginItem("mystery:thing"))).toBeUndefined();
  });
});

describe("the item set", () => {
  it("has no removed items", () => {
    const ids = BUILTIN_DESCRIPTORS.map((d) => d.id);
    for (const gone of ["builtin:artist", "builtin:album", "builtin:duration", "builtin:lyrics-plain", "builtin:source"]) {
      expect(ids).not.toContain(gone);
    }
  });

  it("shows Plays (Last.fm) once per song by default", () => {
    // On by default (its own registration) and preview only (the stat kind).
    expect(nowPlayingItemTop(pluginItem("lastfm:scrobbles", "stat"), {})).toBe(0);
  });
});

describe("migrateNowPlayingSelection", () => {
  it("drops removed items and keeps the rest", () => {
    expect(migrateNowPlayingSelection({ "builtin:duration": true, "builtin:lyrics-plain": false, "builtin:tags": true }))
      .toEqual({ "builtin:tags": true });
  });

  it("carries Source over to Quality, unless Quality was chosen", () => {
    expect(migrateNowPlayingSelection({ "builtin:source": true })).toEqual({ "builtin:quality": true });
    expect(migrateNowPlayingSelection({ "builtin:source": true, "builtin:quality": false })).toEqual({ "builtin:quality": false });
    expect(migrateNowPlayingSelection({ "builtin:source": false })).toEqual({});
  });

  it("returns the same object when there is nothing to drop", () => {
    const sel = { "builtin:quality": true };
    expect(migrateNowPlayingSelection(sel)).toBe(sel);
  });

  it("drops removed items' dwell too", () => {
    expect(migrateNowPlayingPersistence({ "builtin:lyrics-plain": 5, "builtin:quality": 0 })).toEqual({ "builtin:quality": 0 });
  });

  it("gives Quality Source's dwell, unless Quality has its own", () => {
    expect(migrateNowPlayingPersistence({ "builtin:source": 5 })).toEqual({ "builtin:quality": 5 });
    expect(migrateNowPlayingPersistence({ "builtin:source": 5, "builtin:quality": 2 })).toEqual({ "builtin:quality": 2 });
  });
});

describe("migrateNowPlayingOrder", () => {
  it("puts Quality where Source was and drops the removed items", () => {
    expect(migrateNowPlayingOrder(["builtin:source", "builtin:artist-album", "builtin:duration", "builtin:quality"]))
      .toEqual(["builtin:quality", "builtin:artist-album"]);
  });

  it("keeps Quality where it is when it was already ahead of Source", () => {
    expect(migrateNowPlayingOrder(["builtin:quality", "builtin:artist", "builtin:source"])).toEqual(["builtin:quality"]);
  });

  it("adds Quality in Source's place when the order never had it", () => {
    expect(migrateNowPlayingOrder(["builtin:artist-album", "builtin:source"])).toEqual(["builtin:artist-album", "builtin:quality"]);
  });

  it("returns the same array when there is nothing to change", () => {
    const order = ["builtin:quality", "lastfm:scrobbles"];
    expect(migrateNowPlayingOrder(order)).toBe(order);
  });
});

describe("formatPlaysRank", () => {
  it("joins the count and a top-100 rank", () => {
    expect(formatPlaysRank(142, 12)).toBe("142 plays · #12");
    expect(formatPlaysRank(142, 250)).toBe("142 plays");
    expect(formatPlaysRank(1, null)).toBe("1 play");
  });
  it("says nothing for a song never played and unranked", () => {
    expect(formatPlaysRank(0, null)).toBeNull();
    expect(formatPlaysRank(undefined, null)).toBeNull();
  });
});

describe("listeningHistoryLine", () => {
  const now = 1_000 * 86_400;
  it("shows nothing for a read that timed out — never a first listen", () => {
    expect(listeningHistoryLine("timed-out", now - 60, now)).toBeNull();
  });

  it("calls a song with no history a first listen", () => {
    expect(listeningHistoryLine(null, now - 60, now)).toBe("First time you've heard this");
  });

  it("measures a replay of the same entry from its own start", () => {
    // Played once, ending ten minutes ago; now replayed (Repeat One).
    const stats = { play_count: 1, first_played_at: now - 600, last_played_at: now - 600 };
    expect(listeningHistoryLine(stats, now - 60, now)).toBe("Last played earlier today");
  });

  it("counts nothing as this play before any play has started", () => {
    const stats = { play_count: 3, first_played_at: now - 900, last_played_at: now - 300 };
    expect(listeningHistoryLine(stats, 0, now)).toBe("Last played earlier today");
  });
});

describe("withQualitySource", () => {
  it("names a non-local source in front of the quality", () => {
    expect(withQualitySource("subsonic://s/1", "MP3 · 320 kbps")).toBe("Subsonic · MP3 · 320 kbps");
    expect(withQualitySource("subsonic://s/1", null)).toBe("Subsonic");
  });

  it("leaves a local file's line alone", () => {
    expect(withQualitySource("file:///m/a.flac", "FLAC · 96.0 kHz · 24-bit")).toBe("FLAC · 96.0 kHz · 24-bit");
    expect(withQualitySource(null, "MP3")).toBe("MP3");
  });
});

describe("formatUpNext", () => {
  const next = { key: "q:2", path: null, title: "Endorphins", artist_name: "August Burns Red", album_title: null, duration_secs: null, format: null };
  it("names the next title and artist", () => {
    expect(formatUpNext(next, "q:1")).toBe("Endorphins — August Burns Red");
    expect(formatUpNext({ ...next, artist_name: null }, "q:1")).toBe("Endorphins");
  });
  it("says nothing at the end of the queue or when the same entry repeats", () => {
    expect(formatUpNext(null, "q:1")).toBeNull();
    expect(formatUpNext(next, "q:2")).toBeNull();
  });
});

describe("formatPlayingFrom", () => {
  it("names the source and the position", () => {
    expect(formatPlayingFrom({ contextName: "Rescue & Restore", index: 3, length: 11 })).toBe("From: Rescue & Restore · 4 of 11");
    expect(formatPlayingFrom({ contextName: "Radio: Teardrop", index: 0, length: 1 })).toBe("From: Radio: Teardrop");
  });
  it("gives the position alone when nothing named the queue", () => {
    expect(formatPlayingFrom({ contextName: null, index: 3, length: 11 })).toBe("4 of 11 in queue");
    expect(formatPlayingFrom({ contextName: "  ", index: 0, length: 1 })).toBeNull();
  });
});

describe("formatListeningHistory", () => {
  const day = 86_400;
  const now = 1_000 * day;
  const startedAt = now - 120; // this play began two minutes ago

  it("calls out a first listen", () => {
    expect(formatListeningHistory(null, startedAt, now)).toBe("First time you've heard this");
    // The play in progress was already recorded at the scrobble threshold.
    expect(formatListeningHistory({ play_count: 1, first_played_at: now - 30, last_played_at: now - 30 }, startedAt, now))
      .toBe("First time you've heard this");
  });

  it("says when it was last played, before this play", () => {
    expect(formatListeningHistory({ play_count: 4, first_played_at: now - 400 * day, last_played_at: now - 21 * day }, startedAt, now))
      .toBe("Last played 3 weeks ago");
  });

  it("falls back to the first listen once this play is the newest recorded", () => {
    expect(formatListeningHistory({ play_count: 4, first_played_at: now - 800 * day, last_played_at: now - 30 }, startedAt, now))
      .toBe("First heard 2 years ago");
  });
});

describe("formatAgo", () => {
  const day = 86_400;
  it("reads like a person would say it", () => {
    expect(formatAgo(3600)).toBe("earlier today");
    expect(formatAgo(day + 5)).toBe("yesterday");
    expect(formatAgo(5 * day)).toBe("5 days ago");
    expect(formatAgo(21 * day)).toBe("3 weeks ago");
    expect(formatAgo(90 * day)).toBe("3 months ago");
    expect(formatAgo(365 * day)).toBe("1 year ago");
  });
});

describe("parseNowPlayingKind", () => {
  it("accepts the known kinds and nothing else", () => {
    expect(parseNowPlayingKind("stat")).toBe("stat");
    expect(parseNowPlayingKind("detail")).toBe("detail");
    expect(parseNowPlayingKind("quote")).toBe("quote");
    expect(parseNowPlayingKind("accent")).toBeUndefined();
    expect(parseNowPlayingKind(undefined)).toBeUndefined();
    expect(parseNowPlayingKind(1)).toBeUndefined();
  });
});

describe("nowPlayingStyleClass", () => {
  it("returns an empty string for the default (undefined) style", () => {
    expect(nowPlayingStyleClass(undefined)).toBe("");
  });

  it("maps each style property to its skin-token class", () => {
    expect(nowPlayingStyleClass({ italic: true })).toBe("npi--italic");
    expect(nowPlayingStyleClass({ role: "accent" })).toBe("npi--accent");
    expect(nowPlayingStyleClass({ role: "muted" })).toBe("npi--muted");
    expect(nowPlayingStyleClass({ bold: true })).toBe("npi--bold");
  });

  it("combines emphasis and role", () => {
    expect(nowPlayingStyleClass({ bold: true, italic: true, role: "accent" })).toBe("npi--bold npi--italic npi--accent");
  });
});

describe("nowPlayingSteadyOrder", () => {
  it("keeps the display (priority) order — ToP is dwell time, not rank", () => {
    const out = nowPlayingSteadyOrder([
      { id: "a", top: 1 },
      { id: "b", top: 10 },
      { id: "c", top: 2 },
    ]);
    expect(out.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });

  it("drops preview-only items (top === 0)", () => {
    const out = nowPlayingSteadyOrder([
      { id: "a", top: 0 },
      { id: "b", top: 5 },
      { id: "c", top: 0 },
    ]);
    expect(out.map((i) => i.id)).toEqual(["b"]);
  });

  it("treats a missing top as 1 (kept, not dropped)", () => {
    const out = nowPlayingSteadyOrder([
      { id: "a" },
      { id: "b", top: 5 },
    ]);
    expect(out.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("drops on-request items — they appear only by preempting", () => {
    const out = nowPlayingSteadyOrder([
      { id: "a", top: NOW_PLAYING_TOP_REQUEST },
      { id: "b", top: 1 },
    ]);
    expect(out.map((i) => i.id)).toEqual(["b"]);
  });
});

describe("nowPlayingOrderedItems", () => {
  const REG = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

  it("returns registration order when there is no saved order", () => {
    expect(nowPlayingOrderedItems(REG, []).map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("applies the user's priority order", () => {
    expect(nowPlayingOrderedItems(REG, ["c", "a", "d", "b"]).map((i) => i.id)).toEqual(["c", "a", "d", "b"]);
  });

  it("appends unlisted items (newly registered) after the ordered ones, in registration order", () => {
    expect(nowPlayingOrderedItems(REG, ["d", "b"]).map((i) => i.id)).toEqual(["d", "b", "a", "c"]);
  });

  it("ignores ordered ids that are no longer registered (uninstalled plugin)", () => {
    expect(nowPlayingOrderedItems(REG, ["gone:item", "c"]).map((i) => i.id)).toEqual(["c", "a", "b", "d"]);
  });
});


describe("dwell select (Off folded into the presets)", () => {
  it("offers Off first, then every ToP preset", () => {
    expect(NOW_PLAYING_DWELL_OPTIONS.map((o) => o.value)).toEqual(["off", "0", "-1", "1", "2", "5", "10"]);
    expect(NOW_PLAYING_DWELL_OPTIONS.map((o) => o.label)).toEqual([
      "Off", "Preview only", "On request", "1×", "2×", "5×", "10×",
    ]);
  });

  it("parses Off as null and presets as their multiplier", () => {
    expect(parseDwellValue("off")).toBeNull();
    expect(parseDwellValue("0")).toBe(0);
    expect(parseDwellValue("1")).toBe(1);
    expect(parseDwellValue("10")).toBe(10);
    expect(parseDwellValue("-1")).toBe(NOW_PLAYING_TOP_REQUEST);
  });

  it("treats an unknown value as off rather than an invalid dwell", () => {
    expect(parseDwellValue("3")).toBeNull();
    expect(parseDwellValue("")).toBeNull();
  });

  it("round-trips every option through the parser", () => {
    for (const o of NOW_PLAYING_DWELL_OPTIONS) {
      const parsed = parseDwellValue(o.value);
      expect(o.value === "off" ? parsed === null : String(parsed) === o.value).toBe(true);
    }
  });
});

describe("trackOnRequestItems", () => {
  const item = (id: string, text: string, top: number = NOW_PLAYING_TOP_REQUEST): NowPlayingInfoResolved =>
    ({ id, segments: [{ text }], top });
  const seeded = (seen: Record<string, string>): NowPlayingCycleState =>
    ({ ...initialCycleState(), reqSeen: seen });

  it("seeds the first list after a track change without raising a request", () => {
    const s0 = initialCycleState();
    const out = trackOnRequestItems([item("lyr", "line one")], s0, 1000);
    expect(out.request).toBeNull();
    expect(out.reqSeen).toEqual({ lyr: "line one" });
  });

  it("raises a request when a seeded item's content changes", () => {
    const s = seeded({ lyr: "line one" });
    const out = trackOnRequestItems([item("lyr", "line two")], s, 2000);
    expect(out.request).toEqual({ id: "lyr", sig: "line two", at: 2000 });
    expect(out.reqSeen).toEqual({ lyr: "line two" });
  });

  it("raises a request when an item appears after being absent (intro ends)", () => {
    const s = seeded({});
    const out = trackOnRequestItems([item("lyr", "first line")], s, 3000);
    expect(out.request).toEqual({ id: "lyr", sig: "first line", at: 3000 });
  });

  it("drops a live request when its item vanishes (the sung line ended)", () => {
    const s: NowPlayingCycleState = {
      ...seeded({ lyr: "line one" }),
      request: { id: "lyr", sig: "line one", at: 1000 },
    };
    const out = trackOnRequestItems([], s, 2000);
    expect(out.request).toBeNull();
  });

  it("lets the last changed item win when several change in one pass", () => {
    const s = seeded({ a: "old a", b: "old b" });
    const out = trackOnRequestItems([item("a", "new a"), item("b", "new b")], s, 5000);
    expect(out.request).toEqual({ id: "b", sig: "new b", at: 5000 });
    expect(out.reqSeen).toEqual({ a: "new a", b: "new b" });
  });

  it("ignores rotation items — only top === NOW_PLAYING_TOP_REQUEST participates", () => {
    const s = seeded({});
    const out = trackOnRequestItems([item("rot", "changed", 5)], s, 4000);
    expect(out.request).toBeNull();
    expect(out.reqSeen).toEqual({});
  });

  it("returns the same state object when nothing changed (React bail-out)", () => {
    const s = seeded({ lyr: "line one" });
    expect(trackOnRequestItems([item("lyr", "line one")], s, 9000)).toBe(s);
  });

  it("keeps an unexpired request alive while its item's content holds still", () => {
    const s: NowPlayingCycleState = {
      ...seeded({ lyr: "line one" }),
      request: { id: "lyr", sig: "line one", at: 1000 },
    };
    expect(trackOnRequestItems([item("lyr", "line one")], s, 2000)).toBe(s);
  });

  it("joins multi-segment content into one signature", () => {
    expect(nowPlayingRequestSig({ id: "x", segments: [{ text: "a" }, { text: "b" }] })).toBe("a|b");
  });
});

describe("resolvePlayingTrackQuality", () => {
  const stream: QueueTrack = {
    key: "q:1", path: "subsonic://server/abc", title: "Song", artist_name: "Band",
    album_title: "Album", duration_secs: 249, format: "mp3",
  };
  const local: QueueTrack = { ...stream, path: "file:///music/song.flac", format: "flac" };
  const engine = (over: Partial<EngineMediaInfo> = {}): EngineMediaInfo => ({
    codec: "mp3", sampleRate: 44100, format: "floatp", bitrate: null,
    videoCodec: null, width: null, height: null, videoBitrate: null, fps: null, ...over,
  });

  /** Runs the resolver with fake readers; `sleep` advances a fake clock so the
   *  waits finish at once. Returns every text it reported, in order. */
  async function run(
    track: QueueTrack,
    opts: { props?: unknown; decodingAfterMs?: number; engineAt?: (ms: number) => EngineMediaInfo | null },
  ): Promise<(string | null)[]> {
    let now = 0;
    const texts: (string | null)[] = [];
    await resolvePlayingTrackQuality(
      track,
      () => opts.decodingAfterMs != null && now >= opts.decodingAfterMs,
      (t) => texts.push(t),
      new AbortController().signal,
      {
        readFileProps: async () => (opts.props ?? null) as never,
        readEngineInfo: async () => opts.engineAt?.(now) ?? null,
        sleep: async (ms) => { now += ms; },
      },
    );
    return texts;
  }

  it("answers a local audio file from its own properties, without the engine", async () => {
    const texts = await run(local, {
      props: { sample_rate: 96000, bit_depth: 24 },
      engineAt: () => { throw new Error("asked the engine"); },
    });
    expect(texts).toEqual(["FLAC · 96.0 kHz · 24-bit"]);
  });

  it("waits for the engine to decode a stream, then adds the bitrate when it arrives", async () => {
    const texts = await run(stream, {
      decodingAfterMs: 1000,
      engineAt: (ms) => engine({ bitrate: ms >= 2000 ? 320_000 : null }),
    });
    expect(texts[0]).toBe("MP3 · 44.1 kHz");
    expect(texts.at(-1)).toBe("MP3 · 44.1 kHz · 320 kbps");
  });

  it("never reads the engine before it is decoding this track", async () => {
    const read: number[] = [];
    await run(stream, {
      decodingAfterMs: 500,
      engineAt: (ms) => { read.push(ms); return engine({ bitrate: 128_000 }); },
    });
    expect(read.length).toBeGreaterThan(0);
    expect(read.every((ms) => ms >= 500)).toBe(true);
  });

  it("falls back to the format when the engine never starts", async () => {
    expect(await run(stream, { engineAt: () => engine() })).toEqual(["MP3"]);
  });

  it("stops waiting for a bitrate that never comes, keeping what it has", async () => {
    const texts = await run(stream, { decodingAfterMs: 0, engineAt: () => engine() });
    expect(texts.at(-1)).toBe("MP3 · 44.1 kHz");
  });

  it("describes video by the engine's resolution", async () => {
    const video: QueueTrack = { ...stream, format: "mp4", path: "file:///v/clip.mp4" };
    const texts = await run(video, {
      props: { sample_rate: 48000, bitrate: 128 },
      decodingAfterMs: 0,
      engineAt: () => engine({ videoCodec: "h264", width: 1920, height: 1080, fps: 30 }),
    });
    expect(texts).toEqual(["H264 · 1080p · 30fps"]);
  });
});

describe("now-playing item icons", () => {
  it("every built-in item draws a glyph, Artist · Album through its segments", async () => {
    const { BUILTIN_DESCRIPTORS, NOW_PLAYING_ARTIST_ALBUM_ID } = await import("../hooks/useNowPlayingInfo");
    for (const d of BUILTIN_DESCRIPTORS) {
      if (d.id === NOW_PLAYING_ARTIST_ALBUM_ID) expect(d.icon).toBeUndefined();
      else expect(d.icon, d.id).toMatch(/^M/);
    }
  });
});

describe("pluginItemIconPath", () => {
  it("prefers the item's icon, then the manifest's, then the sidebar item's", async () => {
    const { pluginItemIconPath, PLUGIN_ICON_PATHS } = await import("../utils/pluginIconPath");
    expect(pluginItemIconPath("M1 1h2", "spotify", "music")).toBe("M1 1h2");
    expect(pluginItemIconPath(null, "spotify", "music")).toBe(PLUGIN_ICON_PATHS.spotify);
    expect(pluginItemIconPath("  ", undefined, "music")).toBe(PLUGIN_ICON_PATHS.music);
  });

  it("draws nothing when no icon is named, the puzzle only for an unknown name", async () => {
    const { pluginItemIconPath, PLUGIN_ICON_PATHS } = await import("../utils/pluginIconPath");
    expect(pluginItemIconPath(undefined, undefined, undefined)).toBeNull();
    expect(pluginItemIconPath("", null, "")).toBeNull();
    expect(pluginItemIconPath("no-such-glyph", null, null)).toBe(PLUGIN_ICON_PATHS.puzzle);
  });
});
