import { useEffect, useMemo, useState } from "react";
import { useInformationTypes } from "./useInformationTypes";
import type { InfoEntity, InfoFetchResult, LyricsData } from "../types/informationTypes";
import type { QueueTrack } from "../types";

export type LyricsStatus = "loading" | "loaded" | "empty";

export interface UseLyricsResult {
  data: LyricsData | null;
  status: LyricsStatus;
  /** `data` is the current track's. After a track change the previous song's
   *  answer stays until the new one is read; anything that WRITES what it
   *  shows (Save timing) must wait for this. */
  ready: boolean;
}

interface UseLyricsOpts {
  track: QueueTrack | null;
  /** When false, no fetch is performed (e.g. the Now Playing view is not open). */
  enabled?: boolean;
  invokeInfoFetch: (
    pluginId: string,
    infoTypeId: string,
    entity: InfoEntity,
    onFetchUrl?: (url: string) => void,
  ) => Promise<InfoFetchResult>;
  pluginNames?: Map<string, string>;
  /** The player's length for `track` (0 / null while it hasn't measured one).
   *  Used when the entry carries no `duration_secs` — a stream usually doesn't
   *  until the engine reports it. Must describe `track`, never the song before
   *  it: usePlayback resets it at every track change. */
  playerDurationSecs?: number | null;
}

const LYRICS_ONLY = ["lyrics"];

/** How long a lookup waits for the player's length when the entry has none.
 *  The length is what lets LRCLIB tell this cut from another (studio vs live),
 *  and the answer is cached by title + artist alone, so a lookup sent before
 *  the length arrived would stick. A stream reports its length within a second
 *  or two; a track that never does (nothing loading, a live radio stream) is
 *  asked without one after this. */
export const LYRICS_LENGTH_WAIT_MS = 5000;

/** The length a lyrics lookup for `track` carries: its own, else the
 *  player's; undefined when neither is known. */
export function lyricsLookupLength(
  track: { duration_secs?: number | null } | null,
  playerDurationSecs: number | null | undefined,
): number | undefined {
  for (const v of [track?.duration_secs, playerDurationSecs]) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  }
  return undefined;
}

/**
 * Fetch synced/plain lyrics for the current track via the same plugin info-type
 * provider chain + cache that powers the track-detail Lyrics tab. This reuses
 * `useInformationTypes` with an `include` filter so there is no duplicate
 * fetch/cache/dedup logic — we just pull out the single "lyrics" section.
 *
 * Keying is name-based (`track:{artist}:{title}`), so it works for QueueTrack
 * (which has no DB id).
 */
export function useLyrics({ track, enabled = true, invokeInfoFetch, pluginNames, playerDurationSecs }: UseLyricsOpts): UseLyricsResult {
  const length = lyricsLookupLength(track, playerDurationSecs);
  // The track whose wait for a length ran out: it is asked without one.
  const [gaveUpWaitingFor, setGaveUpWaitingFor] = useState<string | null>(null);
  const trackKey = track?.key ?? null;
  const waiting = enabled && !!track?.title && length == null && gaveUpWaitingFor !== trackKey;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setGaveUpWaitingFor(trackKey), LYRICS_LENGTH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, trackKey]);

  const entity: InfoEntity | null = useMemo(() => {
    if (!enabled || !track?.title || waiting) return null;
    return {
      kind: "track",
      name: track.title,
      id: 0,
      artistName: track.artist_name ?? "",
      albumTitle: track.album_title ?? "",
      // Hint for the core local-lyrics provider: a local queue entry that
      // isn't a library row can't be found by the metadata lookup, but its
      // own file can still be probed for embedded/sidecar lyrics.
      path: track.path ?? undefined,
      durationSecs: length,
    };
  }, [enabled, waiting, track?.title, track?.artist_name, track?.album_title, track?.path, length]);

  const { sections, ready } = useInformationTypes({
    entity,
    include: LYRICS_ONLY,
    invokeInfoFetch,
    pluginNames,
  });

  return useMemo<UseLyricsResult>(() => {
    if (waiting) return { data: null, status: "loading", ready: false };
    const section = sections.find((s) => s.typeId === "lyrics");
    if (!section) return { data: null, status: "empty", ready };
    if (section.state.kind === "loading") return { data: null, status: "loading", ready };
    if (section.state.kind === "loaded") {
      const d = section.state.data as LyricsData | null;
      return d?.text ? { data: d, status: "loaded", ready } : { data: null, status: "empty", ready };
    }
    return { data: null, status: "empty", ready };
  }, [waiting, sections, ready]);
}
