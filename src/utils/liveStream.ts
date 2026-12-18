import type { QueueTrack } from "../types";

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
 * What the app should treat as "the song playing" — for likes, the rating
 * menu, artist photos, the About panel. An ordinary entry is its own song; a
 * station is the song on the air, or null when it hasn't named one, so nothing
 * ever likes or looks up a station as if it were a song.
 */
export function playingSong(track: QueueTrack | null, streamTitle: string | null): QueueTrack | null {
  if (!track || !isLiveTrack(track)) return track;
  const song = parseStreamSong(streamTitle, track.title);
  if (!song) return null;
  return {
    key: track.key,
    path: null,
    title: song.title,
    artist_name: song.artistName,
    album_title: null,
    duration_secs: null,
    format: null,
    media_type: "audio",
  };
}
