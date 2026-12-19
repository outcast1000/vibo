import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { LiveSubtitle } from "../components/FullscreenControls";
import { cleanStreamTitle, liveBarTitle, liveNowPlayingDisplay, liveReconnectDelay, parseStreamSong, playingSong, rememberStreamTitle } from "../utils/liveStream";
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

describe("liveNowPlayingDisplay", () => {
  const withLogo = { ...station, image_url: "https://ice.example/logo.png" };
  const hasPhoto = () => false;
  const noPhoto = () => true;

  it("shows the song on the air, not the station, with the station under the artist", () => {
    const d = liveNowPlayingDisplay(withLogo, "Air - La femme d'argent", hasPhoto)!;
    expect(d.track).toMatchObject({ title: "La femme d'argent", artist_name: "Air", album_title: null, image_url: undefined });
    expect(d.introSubtitle).toBe("Air · Groove Salad");
    expect(d.track.key).not.toBe(station.key);
  });

  it("gives each song its own key, so the intro and slideshow start over", () => {
    const a = liveNowPlayingDisplay(withLogo, "Air - Playground Love", hasPhoto)!;
    const b = liveNowPlayingDisplay(withLogo, "Air - Kelly Watch the Stars", hasPhoto)!;
    expect(a.track.key).not.toBe(b.track.key);
  });

  it("falls back to the station logo only when the artist has no photo", () => {
    expect(liveNowPlayingDisplay(withLogo, "Air - Playground Love", noPhoto)!.track.image_url).toBe("https://ice.example/logo.png");
  });

  it("shows a title that isn't a song as it is, over the logo", () => {
    const d = liveNowPlayingDisplay(withLogo, "The Morning Show", hasPhoto)!;
    expect(d.track).toMatchObject({ title: "The Morning Show", artist_name: null, image_url: "https://ice.example/logo.png" });
    expect(d.introSubtitle).toBe("Groove Salad");
  });

  it("shows the station while it names nothing, and leaves ordinary entries alone", () => {
    expect(liveNowPlayingDisplay(withLogo, null, hasPhoto)).toEqual({ track: withLogo, introSubtitle: "Live radio" });
    const song = { ...station, is_live: false };
    expect(liveNowPlayingDisplay(song, "Air - Playground Love", hasPhoto)).toEqual({ track: song });
    expect(liveNowPlayingDisplay(null, null, hasPhoto)).toBeNull();
  });

  it("leaves a live video alone: it is its own picture, and the theater titles it", () => {
    const video = { ...withLogo, media_type: "video" as const };
    expect(liveNowPlayingDisplay(video, "Lofi Girl - beats to relax/study to", hasPhoto)).toEqual({ track: video });
  });
});

describe("rememberStreamTitle", () => {
  const other = pluginTrackToQueueTrack({ title: "Drone Zone", path: "https://ice.example/dronezone", is_live: true });

  it("keeps the last title through a pause or reconnect, so the display keeps its song", () => {
    const heard = rememberStreamTitle(null, station, "Air - Playground Love")!;
    expect(heard).toEqual({ key: station.key, title: "Air - Playground Love" });
    // The session ended: the engine's title is gone, the remembered one stays.
    expect(rememberStreamTitle(heard, station, null)).toBe(heard);
    // The same title heard again after the reconnect changes nothing.
    expect(rememberStreamTitle(heard, station, "Air - Playground Love")).toBe(heard);
  });

  it("takes a new title, and forgets on another station or an ordinary track", () => {
    const heard = rememberStreamTitle(null, station, "Air - Playground Love")!;
    expect(rememberStreamTitle(heard, station, "Air - Sexy Boy")).toEqual({ key: station.key, title: "Air - Sexy Boy" });
    expect(rememberStreamTitle(heard, other, null)).toBeNull();
    expect(rememberStreamTitle(heard, { ...station, is_live: false }, null)).toBeNull();
    expect(rememberStreamTitle(heard, null, null)).toBeNull();
  });

  it("returns the same object when nothing changed, so state set from it settles", () => {
    expect(rememberStreamTitle(null, station, null)).toBeNull();
    expect(rememberStreamTitle(null, null, null)).toBeNull();
  });
});

describe("the fullscreen bar for a station", () => {
  afterEach(cleanup);
  const song = playingSong(station, "Air - Playground Love");

  it("is titled by the song, then the stream title, then the station", () => {
    expect(liveBarTitle("Groove Salad", song, "Air - Playground Love")).toBe("Playground Love");
    expect(liveBarTitle("Groove Salad", null, "The Morning Show")).toBe("The Morning Show");
    expect(liveBarTitle("Groove Salad", null, null)).toBe("Groove Salad");
  });

  it("puts the artist (a link) and the station under a song", () => {
    const open = vi.fn();
    render(<LiveSubtitle station="Groove Salad" song={song} streamTitle="Air - Playground Love" onNavigateToArtistByName={open} />);
    fireEvent.click(screen.getByText("Air"));
    expect(open).toHaveBeenCalledWith("Air");
    expect(screen.getByText("Groove Salad")).toBeTruthy();
  });

  it("names the station under a title that isn't a song, and says Live before any title", () => {
    const { rerender } = render(<LiveSubtitle station="Groove Salad" song={null} streamTitle="The Morning Show" onNavigateToArtistByName={() => {}} />);
    expect(screen.getByText("Groove Salad")).toBeTruthy();
    rerender(<LiveSubtitle station="Groove Salad" song={null} streamTitle={null} onNavigateToArtistByName={() => {}} />);
    expect(screen.getByText("Live")).toBeTruthy();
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
