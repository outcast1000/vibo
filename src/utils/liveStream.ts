import type { QueueTrack } from "../types";
import { isVideoTrack } from "../utils";
import { getStreamVerdicts, streamVerdictFor, type StreamVerdicts } from "./streamVerdicts";

// Live streams (internet radio). A queue entry with `is_live` is a *station*,
// not a song: it has no length, it can't be seeked or paused in place, and an
// end of data means the connection dropped rather than that it finished. The
// song on the air is known only from the stream's own title (ICY StreamTitle).

/** The song a station says it is playing, read out of its stream title. */
export interface StreamSong {
  artistName: string;
  title: string;
}

export function isLiveTrack(track: { is_live?: boolean | null } | null | undefined): boolean {
  return track?.is_live === true;
}

/** A connection that held this long was a good one: the next drop starts the
 *  reconnect schedule over. */
export const LIVE_STABLE_SECS = 30;

const RECONNECT_DELAYS_MS = [0, 2000, 5000, 10000, 20000, 30000];
/** A station that never produced a sound is more likely dead than dropped. */
const FIRST_CONNECT_DELAYS_MS = [500, 2000];

/** How long to wait before reconnect number `attempt` (0-based), or null when
 *  it is time to give up and say so. */
export function liveReconnectDelay(attempt: number, hasPlayed: boolean): number | null {
  return (hasPlayed ? RECONNECT_DELAYS_MS : FIRST_CONNECT_DELAYS_MS)[attempt] ?? null;
}

const fold = (s: string) => s.trim().toLowerCase();

/** The last path segment of a URL with and without its query — what mpv
 *  reports as the media title until real stream metadata arrives. */
function urlNames(url: string | null | undefined): string[] {
  if (!url) return [];
  const last = url.split("/").pop() ?? "";
  const bare = last.split(/[?#]/)[0];
  const names = [url, last, bare];
  try {
    names.push(decodeURIComponent(last), decodeURIComponent(bare));
  } catch {
    // Not percent-encoded text: the raw spellings above are all there is.
  }
  return names.filter(Boolean).map(fold);
}

/**
 * The stream title worth showing, or null when it says nothing: empty, only
 * punctuation ("-", " - "), the station's own name, or a URL's basename.
 */
export function cleanStreamTitle(
  raw: string,
  stationName: string | null | undefined,
  urls: ReadonlyArray<string | null | undefined>,
): string | null {
  const title = raw.replace(/\s+/g, " ").trim();
  if (!/[\p{L}\p{N}]/u.test(title)) return null;
  if (stationName && fold(title) === fold(stationName)) return null;
  if (/^https?:\/\//i.test(title)) return null;
  const folded = fold(title);
  if (urls.some((u) => urlNames(u).includes(folded))) return null;
  return title;
}

/** Words that mark a break, not a song, when they are a whole side of the title. */
const NOT_A_SONG = /^(advert(isement|s|ising)?|ads?|commercial( break)?|station id|jingle|news|unknown( artist)?|n\/a|on air|live)$/i;

/**
 * "Artist - Title" as a song, or null when the title doesn't have that shape.
 * Advisory: stations type these by hand, so treat the answer as a guess — it
 * is good enough to look up and to offer, never to write to a library row by.
 *
 * The first spaced dash separates ("Artist - Song - Live" keeps its tail in
 * the title). A title that repeats the station's name on one side ("Groove
 * Salad - SomaFM") is the station talking about itself.
 */
export function parseStreamSong(title: string | null, stationName?: string | null): StreamSong | null {
  if (!title) return null;
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title.trim());
  if (!m) return null;
  const artistName = m[1].trim();
  const song = m[2].trim();
  if (!/[\p{L}\p{N}]/u.test(artistName) || !/[\p{L}\p{N}]/u.test(song)) return null;
  if (NOT_A_SONG.test(artistName) || NOT_A_SONG.test(song)) return null;
  if (stationName) {
    const station = fold(stationName);
    if (fold(artistName) === station || fold(song) === station) return null;
  }
  return { artistName, title: song };
}

/**
 * The song a station's title names, as every host surface reads it: a
 * plugin's answer when one gave it (`api.playback.setStreamSong` — "not a
 * song" included), else the host's own guess (`parseStreamSong`).
 * `verdicts` defaults to the current answers; a render passes the ones it
 * subscribed to (`useStreamVerdicts`) so it re-renders when one arrives.
 */
export function streamSong(
  title: string | null,
  stationName?: string | null,
  verdicts: StreamVerdicts = getStreamVerdicts(),
): StreamSong | null {
  if (!title) return null;
  const verdict = streamVerdictFor(stationName, title, verdicts);
  return verdict !== undefined ? verdict : parseStreamSong(title, stationName);
}

/** What the Now Playing view draws for a queue entry: the entry, plus the
 *  line under the title in its song intro (omitted = artist · album). */
export interface NowPlayingDisplay {
  track: QueueTrack;
  introSubtitle?: string;
}

/**
 * The Now Playing view's subject. An ordinary entry is itself. A station shows
 * the song on the air — its title, its artist's photo, "Artist · Station" under
 * it — so the lean-back surface is about the music, not the radio dial. The
 * station logo is the picture only when there is no song, or when the artist
 * has no photo (`artistHasNoImage`, asked once the lookup has settled: while
 * it is out the view holds the art regime instead of flashing the logo).
 *
 * The key changes with each song, so the intro plays and the slideshow starts
 * over for every new song on the air, as it does between queue entries.
 */
export function liveNowPlayingDisplay(
  track: QueueTrack | null,
  streamTitle: string | null,
  artistHasNoImage: (artistName: string) => boolean,
  verdicts?: StreamVerdicts,
): NowPlayingDisplay | null {
  if (!track || !isLiveTrack(track)) return track ? { track } : null;
  // A live video is its own picture, and the theater titles it: handed over
  // as an audio song it would get the audio stage over the video.
  if (isVideoTrack(track)) return { track };
  const station = track.title;
  const logo = track.image_url ?? undefined;
  const base = { path: null, album_title: null, duration_secs: null, format: null, media_type: "audio" as const };
  const song = streamSong(streamTitle, station, verdicts);
  if (song) {
    return {
      track: {
        ...base,
        key: `${track.key}\n${song.artistName}\n${song.title}`,
        title: song.title,
        artist_name: song.artistName,
        image_url: artistHasNoImage(song.artistName) ? logo : undefined,
      },
      introSubtitle: station ? `${song.artistName} · ${station}` : song.artistName,
    };
  }
  if (streamTitle) {
    // Not "Artist - Title": a show name, a message. Say it, under the station.
    return {
      track: { ...base, key: `${track.key}\n${streamTitle}`, title: streamTitle, artist_name: null, image_url: logo },
      introSubtitle: station ?? undefined,
    };
  }
  return { track, introSubtitle: "Live radio" };
}

/** The last stream title a station sent, kept across its reconnects. */
export interface RememberedStreamTitle {
  key: string;
  title: string;
}

/**
 * The stream title to remember for the playing entry. A station's session
 * ends at every pause and every dropped connection, which clears the engine's
 * title until the reconnect hears it again; the remembered one stands in
 * meanwhile, so nothing flips to the station and back. Kept while the same
 * station is the current entry and no new title has arrived; forgotten when
 * another entry plays. Returns `prev` itself when nothing changed, so a
 * caller holding it in state can compare by identity.
 */
export function rememberStreamTitle(
  prev: RememberedStreamTitle | null,
  track: QueueTrack | null,
  streamTitle: string | null,
): RememberedStreamTitle | null {
  if (!track || !isLiveTrack(track)) return prev === null ? prev : null;
  if (streamTitle) {
    return prev?.key === track.key && prev.title === streamTitle ? prev : { key: track.key, title: streamTitle };
  }
  return prev?.key === track.key || prev === null ? prev : null;
}

/** The song a surface was handed for a station (App's `songPlaying`). */
type OnAirSong = Pick<QueueTrack, "title" | "artist_name">;

/**
 * What a playback surface shows for a live station — the docked bar, the mini
 * player and the fullscreen bar alike, so they can't disagree:
 *
 * - a song on the air: title = the song, second line "Artist · Station"
 *   (the artist a link);
 * - a title that isn't a song (an ad, a jingle, a plugin's "not a song"):
 *   title = the station, second line "Live radio · <its text>", muted;
 * - nothing sent: title = the station, second line "Live radio".
 *
 * `song` is App's `songPlaying` (the plugin's verdict, else the host's guess)
 * and `streamTitle` the remembered title, never the raw `icyTitle`, so a pause
 * or a reconnect doesn't flip the surface to the station and back.
 * `reconnecting` adds " · Reconnecting…" to the second line.
 */
export interface LiveStationLines {
  title: string;
  /** The song's artist, a link; null when no song (or no artist) is named. */
  artistName: string | null;
  station: string;
  /** The station's own text when its title isn't a song. */
  note: string | null;
  /** The second line describes no song, and is drawn muted. */
  muted: boolean;
  reconnecting: boolean;
}

export function liveStationLines(
  station: string,
  song: OnAirSong | null,
  streamTitle: string | null,
  reconnecting = false,
): LiveStationLines {
  if (song) {
    return { title: song.title, artistName: song.artist_name || null, station, note: null, muted: false, reconnecting };
  }
  return { title: station, artistName: null, station, note: streamTitle || null, muted: !!streamTitle, reconnecting };
}

/** The second line of `liveStationLines` as plain text (tooltips, tests). */
export function liveSecondLine(lines: LiveStationLines): string {
  const base = lines.artistName
    ? `${lines.artistName} · ${lines.station}`
    : lines.note ? `Live radio · ${lines.note}` : "Live radio";
  return lines.reconnecting ? `${base} · Reconnecting…` : base;
}

/**
 * What the queue row of the playing station says is on the air, under the
 * station's name (the row *is* the station — what you reorder or remove — so
 * its title never changes): the song, the station's own text, or null when it
 * names nothing (the row keeps its usual second line).
 */
export type LiveQueueLine =
  | { kind: "song"; title: string; artistName: string | null }
  | { kind: "text"; text: string };

export function liveQueueLine(song: OnAirSong | null, streamTitle: string | null): LiveQueueLine | null {
  if (song) return { kind: "song", title: song.title, artistName: song.artist_name || null };
  return streamTitle ? { kind: "text", text: streamTitle } : null;
}

/**
 * What the app should treat as "the song playing" — for likes, the rating
 * menu, artist photos, the About panel. An ordinary entry is its own song; a
 * station is the song on the air, or null when it hasn't named one, so nothing
 * ever likes or looks up a station as if it were a song.
 */
export function playingSong(track: QueueTrack | null, streamTitle: string | null, verdicts?: StreamVerdicts): QueueTrack | null {
  if (!track || !isLiveTrack(track)) return track;
  const song = streamSong(streamTitle, track.title, verdicts);
  return song ? streamSongTrack(song, track.key) : null;
}

/** A song heard earlier on the station (its timeline), as a metadata-only
 *  entry: its key names the song, not the station's queue entry. */
export function stationSongTrack(song: StreamSong): QueueTrack {
  return streamSongTrack(song, `station-song:${song.artistName}\n${song.title}`);
}

/** A song a station named, as a metadata-only entry for likes, lookups and
 *  song menus. */
export function streamSongTrack(song: StreamSong, key: string): QueueTrack {
  return {
    key,
    path: null,
    title: song.title,
    artist_name: song.artistName,
    album_title: null,
    duration_secs: null,
    format: null,
    media_type: "audio",
  };
}
