import { describe, it, expect } from "vitest";
import { cleanStreamTitle, liveReconnectDelay, parseStreamSong, playingSong } from "../utils/liveStream";
import { pluginTrackToQueueTrack, trackRowToQueueTrack } from "../queueEntry";
import { buildManifest, tracksFromManifest } from "../mainPlaylist";
import { decideDownload } from "../utils/downloadPlan";

const station = pluginTrackToQueueTrack({ title: "Groove Salad", path: "https://ice.example/groovesalad-128-mp3?x=1", is_live: true });

describe("stream titles", () => {
  it("drops what names nothing: blanks, the station itself, the URL mpv reports first", () => {
    const clean = (t: string) => cleanStreamTitle(t, station.title, [station.path]);
    for (const junk of ["", " - ", "groove salad", "groovesalad-128-mp3?x=1", "groovesalad-128-mp3", "https://ad.example/"]) {
      expect(clean(junk)).toBeNull();
    }
    expect(clean("Björk  -  Jóga")).toBe("Björk - Jóga");
  });

  it("reads Artist - Title, keeping later dashes in the title and hyphens in names", () => {
    expect(parseStreamSong("Jay-Z - 99 Problems - Live")).toEqual({ artistName: "Jay-Z", title: "99 Problems - Live" });
    expect(parseStreamSong("Air – La femme d'argent")).toEqual({ artistName: "Air", title: "La femme d'argent" });
    for (const not of [null, "The Morning Show", "Advertisement - Spot", "Unknown - x", "Groove Salad - Commercial free", "Artist - "]) {
      expect(parseStreamSong(not, "Groove Salad")).toBeNull();
    }
  });
});

describe("playingSong", () => {
  it("is the song on the air for a station, never the station", () => {
    expect(playingSong(station, null)).toBeNull();
    expect(playingSong(station, "The Morning Show")).toBeNull();
    const song = playingSong(station, "Air - Kelly Watch the Stars");
    expect(song).toMatchObject({ title: "Kelly Watch the Stars", artist_name: "Air", path: null });
    expect(song?.is_live).toBeUndefined();
  });

  it("is the entry itself for an ordinary track", () => {
    const track = pluginTrackToQueueTrack({ title: "Song", path: "file:///a.flac" });
    expect(playingSong(track, "x - y")).toBe(track);
  });
});

describe("is_live travels with the entry", () => {
  it("through a plugin row and the saved queue, and only when set", () => {
    expect(trackRowToQueueTrack({ id: "1", title: "S", path: "https://s", isLive: true }).is_live).toBe(true);
    const saved = buildManifest([station, pluginTrackToQueueTrack({ title: "Song" })], null);
    const back = tracksFromManifest(JSON.parse(JSON.stringify(saved)));
    expect(back.map((t) => t.is_live)).toEqual([true, undefined]);
  });

  it("offers no download: the stream never ends", () => {
    expect(decideDownload({ kind: "direct-url", uri: station.path! }, station, [])).toBeNull();
  });
});

it("gives up sooner on a station that never played", () => {
  expect(liveReconnectDelay(0, true)).toBe(0);
  const tries = (played: boolean) => { let n = 0; while (liveReconnectDelay(n, played) !== null) n++; return n; };
  expect(tries(true)).toBeGreaterThan(tries(false));
});
