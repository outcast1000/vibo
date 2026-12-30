import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Track, Album, Artist, Tag, QueueTrack } from "../types";
import type { PlaylistContext, LoadingPlay, LoadingPlayOutcome, AppendedTail } from "./useQueue";
import { trackToQueueTrack } from "../queueEntry";
import { buildExternalQueueTrack } from "../utils/externalTrack";
import { track as trackTelemetry } from "../telemetry";
import type { RadioOptions } from "../utils/radioOptions";
import type { Notify } from "./useToasts";
import type { BackfillOpts } from "../utils/queueOps";
import { errorText } from "../utils/errorKind";
import type { InvokeInfoFetch } from "../utils/infoFetchChain";
import { withRadioPicks, type RadioPickKind } from "../utils/queuePick";
import { gatherRadioHints, hasRadioHints, missingHintSources, partialStationNote, type RadioHints } from "../utils/radioHints";

/** What `build_radio_station` / `build_radio_from_hints` answer: the tracks
 *  and, index by index, the pool each came from. */
interface RadioStationResult {
  seedInLibrary: boolean;
  tracks: Track[];
  picks?: RadioPickKind[];
}

/** A seed the caller plays itself (not in the library) is labelled here. */
function radioSeed(seed: QueueTrack): QueueTrack {
  return { ...seed, pick: { via: "radio", kind: "seed" } };
}

interface PlayActionsArgs {
  // Raw `Track`s are fine — useQueue converts at the door (`toQueueTracks`).
  playTracks: (tracks: Array<Track | QueueTrack>, index: number, context?: PlaylistContext | null, opts?: { fillsLater?: boolean }) => number;
  enqueueTracks: (tracks: Track[]) => void;
  // Guarded append for the tail of a play session — no-ops once the queue has
  // been replaced. Must be the raw queue append, NOT the duplicate-banner
  // enqueue path (see useQueue.appendToPlaySession).
  appendToPlaySession: (gen: number, tracks: QueueTrack[]) => AppendedTail | null;
  // The loading-play record (useQueue): what the queue panel and the bars show
  // while a play is being built, and what the end of the queue waits for.
  beginLoadingPlay: (info: Omit<LoadingPlay, "gen" | "startedAt">) => LoadingPlay;
  isLoadingPlayLive: (play: LoadingPlay) => boolean;
  endLoadingPlay: (play: LoadingPlay, outcome: LoadingPlayOutcome, failure?: string) => void;
  setPlaylistContext: (fn: (prev: PlaylistContext | null) => PlaylistContext | null) => void;
  albums: Album[];
  artists: Artist[];
  tags: Tag[];
  getAlbumImage: (title: string, artistName?: string | null) => string | null;
  getArtistImage: (name: string) => string | null;
  getTagImage: (name: string) => string | null;
  notify: Notify;
  /** Settings → Playback → Radio; forwarded verbatim to `build_radio_station`. */
  radioOptions: RadioOptions;
  /** The info providers (`usePlugins`), asked what a seed the library lacks is
   *  like (`utils/radioHints.ts`). Absent: such a seed starts no station. */
  invokeInfoFetch?: InvokeInfoFetch;
  pluginNames?: Map<string, string>;
}

export type InfoRow = [number, string, string, string, number];

export function extractDescription(rows: InfoRow[], infoTypeId: string): string | null {
  const row = rows.find(([, typeId]) => typeId === infoTypeId);
  if (!row) return null;
  const [, , valueJson, status] = row;
  if (status !== "ok") return null;
  try {
    const parsed = JSON.parse(valueJson);
    return parsed.summary || parsed.full || null;
  } catch (e) {
    console.error(`Malformed cached "${infoTypeId}" value:`, e);
    return null;
  }
}

export function buildAlbumContext(
  album: Album | undefined,
  imagePath: string | null,
): PlaylistContext {
  return {
    name: album?.title ?? "Unknown",
    imagePath,
    source: "album",
    metadata: {
      ...(album?.artist_name ? { artist: album.artist_name } : {}),
      ...(album?.year ? { year: String(album.year) } : {}),
    },
  };
}

export function buildArtistContext(
  artist: Artist | undefined,
  imagePath: string | null,
): PlaylistContext {
  return {
    name: artist?.name ?? "Unknown",
    imagePath,
    source: "artist",
  };
}

export function buildTagContext(
  tag: Tag | undefined,
  imagePath: string | null,
): PlaylistContext {
  return {
    name: tag?.name ?? "Unknown",
    imagePath,
    source: "tag",
  };
}

// Two tracks are the same entry for backfill purposes. Paths are the queue's
// own duplicate dimension, so they win when both sides have one; otherwise fall
// back to song identity (title + artist), which is all a metadata-only
// PluginTrack carries before its stream is resolved. Keys are ignored — the
// resolved tail always arrives with fresh ones.
function sameEntry(a: QueueTrack, b: QueueTrack): boolean {
  if (a.path && b.path) return a.path === b.path;
  return a.title === b.title && (a.artist_name ?? null) === (b.artist_name ?? null);
}

// The longest source reason appended to a failure message. A plugin's
// rejection is normally one sentence; anything longer is a stack or a dump
// that belongs in the console, not a toast.
const FAILURE_REASON_MAX = 160;

/** "Couldn't load “X”." plus the source's reason → "Couldn't load “X”: <reason>".
 *  No reason (an empty list, nothing thrown) leaves the message as it is. */
export function withFailureReason(message: string, reason: string | null | undefined): string {
  const text = (reason ?? "").trim().replace(/\s+/g, " ");
  if (!text || text.length > FAILURE_REASON_MAX) return message;
  const sentence = /[.!?…]$/.test(text) ? text : `${text}.`;
  return `${message.replace(/[.!?…]+$/, "")}: ${sentence}`;
}

// Strip the already-playing head off a resolved tail so the seed doesn't play
// twice. Only a *leading* run is dropped: "the resolved list starts with what
// we already played" is the only case we can be sure about. A later repeat of
// the same song is left alone (it's genuinely part of the source's order), and
// a tail that arrives in a different order is appended verbatim rather than
// silently reordered — the source's list is the truth once it lands.
export function dropPlayedHead(head: QueueTrack[], tail: QueueTrack[]): QueueTrack[] {
  let skip = 0;
  while (skip < head.length && skip < tail.length && sameEntry(head[skip], tail[skip])) skip++;
  return tail.slice(skip);
}

function tryEnrichFromCache(
  entityKey: string,
  infoTypeId: string,
  setPlaylistContext: PlayActionsArgs["setPlaylistContext"],
): Promise<boolean> {
  return invoke<InfoRow[]>("info_get_values_for_entity", { entityKey })
    .then(rows => {
      const desc = extractDescription(rows, infoTypeId);
      if (desc) {
        setPlaylistContext(prev => prev ? { ...prev, description: desc } : prev);
        return true;
      }
      return false;
    })
    .catch((e) => {
      console.error("Failed to read the cached description for the queue banner:", e);
      return false;
    });
}

function enrichDescription(
  entityKey: string,
  infoTypeId: string,
  setPlaylistContext: PlayActionsArgs["setPlaylistContext"],
) {
  tryEnrichFromCache(entityKey, infoTypeId, setPlaylistContext).then(found => {
    if (found) return;
    // Bio may not be cached yet (lazy-loaded by info sections). Retry after a delay.
    setTimeout(() => tryEnrichFromCache(entityKey, infoTypeId, setPlaylistContext), 3000);
  });
}

/** A play whose first track(s) are known up front and whose remainder resolves
 *  asynchronously. See `playWithBackfill`. */
/** See utils/queueOps.ts → BackfillOpts; the two are one shape. */
export type BackfillPlay = BackfillOpts;

function entityImage(kind: "album" | "artist", name: string, artistName: string | null): Promise<string | null> {
  return invoke<string | null>("get_entity_image", { kind, name, artistName }).catch(e => {
    console.error(`Failed to resolve ${kind} image for radio cover:`, e);
    return null;
  });
}

// Resolve a radio station's banner cover after playback has started and patch
// it into the live context (album image, then artist image). Guarded on the
// context still being that station: if the user has since played something
// else, a late-arriving cover must not repaint someone else's banner.
async function enrichRadioCover(
  seedTrack: Pick<Track, "album_title" | "album_artist_name" | "artist_name"> | undefined,
  contextName: string,
  setPlaylistContext: PlayActionsArgs["setPlaylistContext"],
) {
  if (!seedTrack) return;
  let cover: string | null = null;
  if (seedTrack.album_title) {
    cover = await entityImage("album", seedTrack.album_title, seedTrack.album_artist_name ?? seedTrack.artist_name ?? null);
  }
  if (!cover && seedTrack.artist_name) {
    cover = await entityImage("artist", seedTrack.artist_name, null);
  }
  if (!cover) return;
  setPlaylistContext(prev =>
    prev && prev.source === "radio" && prev.name === contextName && !prev.imagePath
      ? { ...prev, imagePath: cover }
      : prev,
  );
}

export function usePlayActions({
  playTracks,
  enqueueTracks,
  appendToPlaySession,
  beginLoadingPlay,
  isLoadingPlayLive,
  endLoadingPlay,
  setPlaylistContext,
  albums,
  artists,
  tags,
  getAlbumImage,
  getArtistImage,
  getTagImage,
  notify,
  radioOptions,
  invokeInfoFetch,
  pluginNames,
}: PlayActionsArgs) {
  const playAlbum = useCallback(async (albumId: number, opts?: { tracks?: Array<Track | QueueTrack>; startIndex?: number }) => {
    const tracks = opts?.tracks ?? await invoke<Track[]>("get_tracks", { opts: { albumId } });
    if (tracks.length === 0) return;
    const album = albums.find(a => a.id === albumId);
    const albumImg = album ? getAlbumImage(album.title, album.artist_name) : null;
    playTracks(tracks, opts?.startIndex ?? 0, buildAlbumContext(album, albumImg));
    if (album?.artist_name) {
      enrichDescription(`album:${album.artist_name}:${album.title}`, "album_wiki", setPlaylistContext);
    }
  }, [playTracks, setPlaylistContext, albums, getAlbumImage]);

  // Both resolve with whether anything was queued — an artist with no tracks of
  // their own (only an album artist) queues nothing, and a caller that must
  // say so (History) needs to know.
  const playArtist = useCallback(async (artistId: number, opts?: { tracks?: Array<Track | QueueTrack>; startIndex?: number }): Promise<boolean> => {
    const tracks = opts?.tracks ?? await invoke<Track[]>("get_tracks_by_artist", { artistId });
    if (tracks.length === 0) return false;
    const artist = artists.find(a => a.id === artistId);
    const artistImg = artist ? getArtistImage(artist.name) : null;
    playTracks(tracks, opts?.startIndex ?? 0, buildArtistContext(artist, artistImg));
    if (artist) {
      enrichDescription(`artist:${artist.name}`, "artist_bio", setPlaylistContext);
    }
    return true;
  }, [playTracks, setPlaylistContext, artists, getArtistImage]);

  const playTag = useCallback(async (tagId: number, opts?: { tracks?: Array<Track | QueueTrack>; startIndex?: number }) => {
    const tracks = opts?.tracks ?? await invoke<Track[]>("get_tracks", { opts: { tagId } });
    if (tracks.length === 0) return;
    const tag = tags.find(t => t.id === tagId);
    const tagImg = tag ? getTagImage(tag.name) : null;
    playTracks(tracks, opts?.startIndex ?? 0, buildTagContext(tag, tagImg));
  }, [playTracks, tags, getTagImage]);

  const enqueueAlbum = useCallback(async (albumId: number) => {
    try {
      const tracks = await invoke<Track[]>("get_tracks", { opts: { albumId } });
      const queueable = tracks.filter(t => t.liked !== -1);
      if (queueable.length > 0) enqueueTracks(queueable);
    } catch (e) {
      console.error("Failed to enqueue album:", e);
    }
  }, [enqueueTracks]);

  const enqueueArtist = useCallback(async (artistId: number): Promise<boolean> => {
    try {
      const tracks = await invoke<Track[]>("get_tracks_by_artist", { artistId });
      const queueable = tracks.filter(t => t.liked !== -1);
      if (queueable.length > 0) enqueueTracks(queueable);
      return queueable.length > 0;
    } catch (e) {
      console.error("Failed to enqueue artist:", e);
      return false;
    }
  }, [enqueueTracks]);

  const enqueueTag = useCallback(async (tagId: number) => {
    try {
      const tracks = await invoke<Track[]>("get_tracks", { opts: { tagId } });
      const queueable = tracks.filter(t => t.liked !== -1);
      if (queueable.length > 0) enqueueTracks(queueable);
    } catch (e) {
      console.error("Failed to enqueue tag:", e);
    }
  }, [enqueueTracks]);

  // Canonical action for a play whose list costs real time to produce (a
  // plugin scrape, a network catalog). Two shapes, one path:
  //  - a known head (a radio station's seed, a card's cached first track):
  //    it plays now and the rest is appended behind the music ("extend");
  //  - an empty head (nothing is known until it resolves): the current queue
  //    keeps playing and the list replaces it when it lands ("switch").
  // Either way the queue panel and the bars show it loading, and the end of
  // the queue waits for it (useQueue.waitForLoadingPlay).
  //
  // A head is only valid when the source *guarantees* it is the start of the
  // list. For a list whose order isn't known until it resolves, pass no head —
  // starting early would misrepresent the source's order.
  // Resolves with the tracks that landed (an extend's appended tail, a
  // switch's whole list; empty when it failed, was redundant, or was dropped),
  // so callers can report exactly what landed.
  const playWithBackfill = useCallback(async ({ head, context, resolveTail, tailErrorMessage, onEmpty, source, originKey }: BackfillPlay): Promise<QueueTrack[]> => {
    const ctx = context ?? null;
    const info = {
      name: ctx?.name ?? head[0]?.title ?? "tracks",
      imagePath: ctx?.imagePath ?? null,
      source: source ?? null,
      originKey: originKey ?? null,
    };
    // A rejection's own message is kept for the failure text: "Couldn't load
    // X" alone left the user nothing to act on when the source said why
    // ("Spotify is busy — try again in a moment").
    let failureReason: string | null = null;
    const resolveList = async (): Promise<QueueTrack[] | null> => {
      try {
        return await resolveTail();
      } catch (e) {
        console.error("Failed to resolve the rest of the queue:", e);
        failureReason = errorText(e);
        return null;
      }
    };

    // Switch: nothing is known yet, so nothing starts. The current queue keeps
    // playing and the list replaces it when it lands — unless the user
    // cancelled or played something else meanwhile.
    if (head.length === 0) {
      const loading = beginLoadingPlay({ mode: "switch", ...info });
      const list = await resolveList();
      if (!isLoadingPlayLive(loading)) {
        endLoadingPlay(loading, { kind: "nothing" });
        return [];
      }
      if (!list || list.length === 0) {
        endLoadingPlay(loading, { kind: "nothing" });
        if (tailErrorMessage) notify(withFailureReason(tailErrorMessage, failureReason), { kind: "error" });
        onEmpty?.();
        return [];
      }
      // Ends the loading play itself (a new session), releasing any waiter.
      playTracks(list, 0, ctx);
      return list;
    }

    // Extend: the head plays now. `fillsLater`: Latest play records this
    // session once the tail has settled, so its card holds the whole station,
    // not the one-track head.
    const gen = playTracks(head, 0, ctx, { fillsLater: true });
    const loading = beginLoadingPlay({ mode: "extend", ...info });
    const tail = await resolveList();
    if (!isLoadingPlayLive(loading)) {
      // Cancelled, or the user replaced the queue: dropped.
      endLoadingPlay(loading, { kind: "nothing" });
      return [];
    }
    if (!tail || tail.length === 0) {
      // The head keeps playing — the user only needs to know the rest is missing.
      const message = withFailureReason(tailErrorMessage ?? `Couldn't load the rest of “${info.name}”.`, failureReason);
      if (tailErrorMessage) notify(message, { kind: "error" });
      endLoadingPlay(loading, { kind: "nothing" }, message);
      onEmpty?.();
      return [];
    }
    const appended = appendToPlaySession(gen, dropPlayedHead(head, tail));
    endLoadingPlay(
      loading,
      appended ? { kind: "extended", index: appended.index, first: appended.tracks[0] } : { kind: "nothing" },
    );
    return appended?.tracks ?? [];
  }, [playTracks, appendToPlaySession, beginLoadingPlay, isLoadingPlayLive, endLoadingPlay, notify]);

  // Build a radio station from a seed track and play it. Play-only (no enqueue):
  // it replaces the queue with a freshly generated station under a "Radio: …"
  // context. Tracks are mapped to QueueTracks (fresh keys, DB ids stripped).
  // A seed the library lacks still works when its artist is in the library
  // (`build_radio_station`): the seed opens the station metadata-only — the
  // stream resolvers find it at play time — and the rest is that artist's
  // tracks and tag neighbourhood. With neither in the library, the station is
  // built from hints the info providers give (`startRadioFromHints`). Resolves
  // with the station's track count, or null when nothing started — UI callers
  // ignore it; the control API reports it.
  const startRadio = useCallback(async (seed: { title: string; artistName: string | null; coverPath: string | null; albumTitle?: string | null }): Promise<number | null> => {
    if (!seed.title) return null;
    const contextName = `Radio: ${seed.title}`;
    const notInLibrary = () => notify(`Couldn't start radio — "${seed.title}" isn't in your library.`, { kind: "warning" });
    // Play whatever we found (even just the seed), but let the user know when
    // the station is small rather than silently playing one or two tracks.
    // A full station needs no toast — the music starting is the feedback.
    // `note` is what a hints station was built without (`partialStationNote`):
    // said on its own, or folded into the small-station toast so one start
    // doesn't raise two.
    const started = (count: number, coverSeed: Pick<Track, "album_title" | "album_artist_name" | "artist_name"> | undefined, note?: string | null): number => {
      // Anonymous: a station was started. Radio is always track-seeded here,
      // so there's no meaningful seed_kind to send.
      trackTelemetry("radio_started");
      // Resolve the queue banner's cover *after* playback starts and patch it
      // in, the way enrichDescription does — it's decoration, and two
      // get_entity_image round-trips ahead of the first note is latency the
      // user hears. Callers may pass one (the queue track's image_url, a Home
      // station's resolved cover); when they don't (library track context
      // menu), derive it from the seed track's album image, falling back to the
      // artist image — same chain Home uses.
      if (!seed.coverPath) void enrichRadioCover(coverSeed, contextName, setPlaylistContext);
      if (count < 10) {
        const small = `Radio: only found ${count} ${count === 1 ? "track" : "tracks"} similar to "${seed.title}".`;
        notify(note ? `${small} ${note}` : small);
      } else if (note) {
        notify(note);
      }
      return count;
    };

    // Neither the song nor its artist is here: ask the info providers what
    // the song is like (its split credit, similar artists, community tags)
    // and build the station from library tracks matching that. The lookup
    // takes seconds, so it is a switch: what is playing keeps playing, the
    // queue shows "Starting Radio: X", and the station replaces it on landing.
    const startRadioFromHints = async (): Promise<number | null> => {
      if (!invokeInfoFetch || !seed.artistName) {
        notInLibrary();
        return null;
      }
      // The seed opens the station metadata-only, as for a seed whose artist
      // is in the library; the stream resolvers find it at play time.
      const externalSeed = buildExternalQueueTrack(seed.title, seed.artistName, { albumTitle: seed.albumTitle });
      // Set inside resolveTail, read by onEmpty — which runs only while the
      // play is still live, so a cancelled or replaced station says nothing
      // (cancelling is not a failure).
      let failed = false;
      // What no installed plugin could be asked for (set inside resolveTail):
      // the toasts name it instead of quietly building a smaller station.
      let missing: RadioHints["missing"] = [];
      const landed = await playWithBackfill({
        head: [],
        context: { name: contextName, imagePath: seed.coverPath ?? null, source: "radio" },
        // An empty list is "nothing like it here" (a warning), not a load
        // error, so the wording is ours rather than tailErrorMessage's.
        onEmpty: () => {
          const gap = missingHintSources(missing);
          if (failed) notify("Failed to start radio.", { kind: "error" });
          else notify(`Couldn't start radio — nothing like "${seed.title}" is in your library${gap ? ` (${gap})` : ""}.`, { kind: "warning" });
        },
        resolveTail: async () => {
          try {
            const hints = await gatherRadioHints({ title: seed.title, artistName: seed.artistName, invokeInfoFetch, pluginNames });
            missing = hints.missing;
            const rest = hasRadioHints(hints)
              ? await invoke<RadioStationResult>("build_radio_from_hints", {
                seedArtists: hints.seedArtists,
                similarArtists: hints.similarArtists,
                tags: hints.tags,
                targetCount: 29,
                options: radioOptions,
              })
              : null;
            const tracks = rest?.tracks ?? [];
            return tracks.length === 0
              ? []
              : [radioSeed(externalSeed), ...withRadioPicks(tracks.map(trackToQueueTrack), rest?.picks)];
          } catch (e) {
            console.error("Failed to build a radio station from hints:", e);
            failed = true;
            return [];
          }
        },
      });
      return landed.length > 0 ? started(landed.length, externalSeed, partialStationNote(missing)) : null;
    };

    try {
      const station = await invoke<RadioStationResult>("build_radio_station", {
        seedTitle: seed.title,
        seedArtist: seed.artistName,
        targetCount: 30,
        options: radioOptions,
      });
      const tracks = station?.tracks ?? [];
      if (tracks.length === 0) return await startRadioFromHints();
      // A seed the library lacks carries its album along (when the caller
      // knows it), so its queue thumbnail and the banner cover are its own.
      const externalSeed: QueueTrack | null = station?.seedInLibrary
        ? null
        : buildExternalQueueTrack(seed.title, seed.artistName, { albumTitle: seed.albumTitle });
      const stationTracks = withRadioPicks(tracks.map(trackToQueueTrack), station.picks);
      const queueTracks: QueueTrack[] = externalSeed
        ? [radioSeed(externalSeed), ...stationTracks]
        : stationTracks;
      playTracks(queueTracks, 0, {
        name: contextName,
        imagePath: seed.coverPath ?? null,
        source: "radio",
      });
      // The seed's own art: tracks[0] is the seed only when the library has
      // it — otherwise it is the station's first *other* track.
      return started(queueTracks.length, externalSeed ?? tracks[0]);
    } catch (e) {
      console.error("Failed to start radio:", e);
      notify("Failed to start radio.", { kind: "error" });
      return null;
    }
  }, [playTracks, playWithBackfill, setPlaylistContext, notify, radioOptions, invokeInfoFetch, pluginNames]);

  return { playAlbum, playArtist, playTag, enqueueAlbum, enqueueArtist, enqueueTag, startRadio, playWithBackfill };
}
