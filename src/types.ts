import type { QueuePick } from "./utils/queuePick";
export interface Artist {
  id: number;
  name: string;
  /** Tracks that perform under this name. 0 for an album-artist-only artist. */
  track_count: number;
  liked: number;
  /**
   * Non-empty albums this artist owns as ALBUMARTIST. Only meaningful when
   * `track_count` is 0 — see `utils/artistCount.ts` for the display rule.
   */
  album_count: number;
}

export interface Album {
  id: number;
  title: string;
  artist_id: number | null;
  artist_name: string | null;
  year: number | null;
  track_count: number;
  liked: number;
}

export interface Tag {
  id: number;
  name: string;
  track_count: number;
  liked: number;
}

export interface Track {
  // There is deliberately no `key` field. It used to carry a `lib:{id}` row
  // token, vestigial in-app (everything keys on `id`) and kept only for the
  // plugin wire — removed after auditing every bundled plugin and every plugin
  // repo: nothing read it. Queue entries mint their own `q:N` keys via
  // `nextQueueKey` at conversion (`trackToQueueTrack`); a library row has none.
  id: number | null;
  path: string | null;
  title: string;
  artist_id: number | null;
  artist_name: string | null;
  album_id: number | null;
  album_title: string | null;
  /** The album's own artist (ALBUMARTIST). Differs from artist_name on
   * compilations; album art/navigation from a track should use
   * `album_artist_name ?? artist_name`. */
  album_artist_name?: string | null;
  year: number | null;
  track_number: number | null;
  duration_secs: number | null;
  format: string | null;
  /** What the track is: `"video"` or `"audio"` (`tracks.media_type`). The
   *  first answer `isVideoTrack` reads — `format` is only the container, and a
   *  server video may have none. Optional: entries saved by older builds, and
   *  tracks a plugin or a path names, fall back to the format and the path. */
  media_type?: MediaType | null;
  file_size: number | null;
  collection_id: number | null;
  collection_name: string | null;
  liked: number;
  added_at: number | null;
  modified_at: number | null;
  /** Image URL for display in the queue (file path or HTTP URL, set by caller) */
  image_url?: string;
}

/**
 * What the Track-detail page is showing.
 *
 * A discriminated union, because the two cases are resolved by different means
 * and share nothing: a **library row** is fetched by id (`get_track_by_id`),
 * while an **id-less entry** — a plugin result, an external track, a restored
 * queue row — exists only in the queue and is found by matching its
 * `QueueTrack.key`. An entry is never in `library.tracks`, so there was never a
 * case where both an id and a key were meaningful at once.
 *
 * This replaced a `{ key, libraryId }` pair, which replaced smuggling the id
 * inside the key as `lib:N` and parsing it back out. Each step removed a way
 * for the two facts to disagree; the union removes the last one by making the
 * irrelevant field unrepresentable rather than merely null.
 *
 * Session-only, never persisted: SQLite reuses the rowids of deleted tracks, so
 * a stored id could reopen on a different track — the same reason
 * `QueueTrack.libraryId` isn't persisted.
 */
export type TrackSelection =
  | { kind: "library"; libraryId: number }
  | { kind: "entry"; key: string };

export interface QueueTrack {
  /** In-memory render/session identity, unique across the queue. Two copies of
   * the same song are two entries with two keys — see `withUniqueKeys`. Never
   * parse a library id out of this; read `libraryId`. Not persisted. */
  key: string;
  /** The library row this entry came from, when known. A **cache** of "what row
   * does this path belong to", not an identity: it survives duplication (a
   * second copy of a queued library track keeps it) and is re-resolved from
   * `path` on restore, because `key` cannot carry either. Absent/null means
   * "no cached id" — NOT "not a library track"; callers fall back to
   * `find_track_id_by_path` / `find_track_by_metadata`. Never persisted: SQLite
   * reuses the rowids of deleted tracks, so a stale id would silently address
   * the wrong row. */
  libraryId?: number | null;
  path: string | null;
  title: string;
  artist_name: string | null;
  album_title: string | null;
  /** The album's own artist (ALBUMARTIST) when known. Optional so persisted
   * queues from older builds restore unchanged; consumers fall back to
   * `artist_name` (and the backend album lookup matches either artist). */
  album_artist_name?: string | null;
  duration_secs: number | null;
  format: string | null;
  /** What the track is: `"video"` or `"audio"` (`tracks.media_type`). The
   *  first answer `isVideoTrack` reads — `format` is only the container, and a
   *  server video may have none. Optional: entries saved by older builds, and
   *  tracks a plugin or a path names, fall back to the format and the path. */
  media_type?: MediaType | null;
  image_url?: string;
  /** Why radio or auto-continue picked this entry, shown in the queue row's
   *  details. Session-only — `buildManifest` lists the saved fields, and this
   *  isn't one. */
  pick?: QueuePick;
  /** A live stream (an internet radio station), not a song: no length, no seek,
   *  a pause reconnects, and a drop reconnects instead of advancing the queue.
   *  Set by whoever adds the entry (`PluginTrack.is_live`). Persisted. See
   *  `utils/liveStream.ts`. */
  is_live?: boolean;
  /** The web page behind this entry — a live station's website — when whoever
   *  added it named one (`PluginTrack.page_url`). http(s) only (`cleanPageUrl`,
   *  `utils/pageUrl.ts`), opened in the system browser, never in the webview.
   *  Persisted. Surfaced for live stations only: the bar and queue-row menus,
   *  the source panel and the failure dialogs. */
  page_url?: string;
  // No `liked`, deliberately: a like belongs to the song, not to a queue entry.
  // Read it from the track-like store (`useTrackLike`, `TrackLikeStore.lookup`)
  // by title + artist — the one answer every surface shares.
  // No `file_size` either: a copy goes stale (an upgraded file) and most entry
  // paths never had one. The queue row looks it up (`useFileSize` →
  // `queue_entry_file_size`: the library row, else the file on disk).
}

// What the engine opens for a resolved track: a raw filesystem path, a byte
// range of one (a track inside a `.mixtape`, played in place), or an http(s)
// URL (not a webview asset URL). `null`/absent means the resolver found
// nothing the engine can open, and the play fails with that message.
export type EngineSource =
  | { kind: "file"; path: string }
  | { kind: "slice"; path: string; offset: number; length: number }
  // `audioUrl` (http video only): a separate audio stream the native mpv engine
  // attaches to the video via `audio-file`, so hi-res sources that split
  // video-only + audio-only (e.g. YouTube ≥720p) play merged. Absent for
  // self-contained streams.
  | { kind: "http"; url: string; audioUrl?: string; headers?: Record<string, string> };

// Result of resolving a track to a playable source. `patch` carries metadata
// discovered during resolution (e.g. the real file path + format of a local
// copy matched for a path-less/remote track) so the play path can re-classify
// audio vs video and surfaces can display the right info.
export interface ResolvedTrackSource {
  src: string;
  patch?: Partial<QueueTrack>;
  engineSource?: EngineSource | null;
}

/** The winning playback-resolution entry, surfaced to the now-playing UI. `name`
 * is the display label; `id` is the resolver id (`pluginId:resolverId`, or null
 * for native entries); `effectiveSource` is where the bytes actually come from and
 * is the single thing that drives the bar menu's Download row + source label. */
export interface ResolvedSource {
  name: string;
  url: string;
  sourceUrl: string | null;
  id: string | null;
  effectiveSource: import("./queueEntry").EffectiveSource;
}

export interface SearchAllResults {
  artists: Artist[];
  albums: Album[];
  tracks: Track[];
}

export type SearchResultItem =
  // The query is a web address and a plugin opens stations: always the first
  // row. Nothing is fetched until it is picked.
  | { kind: "play-station"; url: string }
  | { kind: "artist"; data: Artist }
  | { kind: "album"; data: Album }
  | { kind: "track"; data: Track }
  // Global-search rows contributed by plugin catalogs, always after the library
  // ones. `plugin-run` is the "Search <query> on X" offer (the host never queries
  // a plugin catalog on its own — see PluginSearchAPI); `plugin-track`,
  // `plugin-album` and `plugin-artist` are results of having done so. All live
  // in the same flat item list as the library rows so one highlight index
  // drives the whole dropdown.
  | { kind: "plugin-run"; providerKey: string; name: string }
  | { kind: "plugin-track"; providerKey: string; track: import("./types/plugin").PluginTrack }
  | { kind: "plugin-album"; providerKey: string; album: import("./types/plugin").PluginSearchAlbum }
  | { kind: "plugin-artist"; providerKey: string; artist: import("./types/plugin").PluginSearchArtist }
  // "Search <query> in X →": opens a plugin view that declared `searchable`,
  // handing it the query. Nothing is queried here; the view runs its search.
  | { kind: "plugin-open-view"; pluginId: string; viewId: string; label: string };

export interface Collection {
  id: number;
  kind: "local" | "subsonic" | "seed" | (string & {});
  name: string;
  path: string | null;
  url: string | null;
  username: string | null;
  last_synced_at: number | null;
  auto_update: boolean;
  auto_update_interval_mins: number;
  enabled: boolean;
  last_sync_duration_secs: number | null;
  last_sync_error: string | null;
  /** A `jellyfin` collection's server, `"jellyfin"` or `"emby"`, once known. */
  server_flavor?: string | null;
  /** A `local` collection whose folder is on a network share (SMB, mapped drive). */
  is_network?: boolean;
  /** The network share a local collection is on (`smb://…`), recorded while
   * it was mounted — what the Connect button asks macOS to mount. */
  mount_source?: string | null;
}

export interface CollectionStats {
  collection_id: number;
  track_count: number;
  video_count: number;
  total_size: number;
  total_duration: number;
}

export type View = "home" | "search" | "artists" | "albums" | "tags" | "history" | "collections" | "playlists" | "nowplaying" | "quiz" | "settings" | "extensions" | `plugin:${string}`;
export type QueueMode = "normal" | "repeat-all" | "repeat-one";

export interface HistoryEntry {
  id: number;
  history_track_id: number;
  played_at: number;
  display_title: string;
  display_artist: string | null;
  play_count: number;
  // Album resolved from the library by title+artist (history stores none).
  // Null when no matching library track exists.
  display_album: string | null;
  // The resolved album's own album artist — what an album cover is keyed by
  // (see CLAUDE.md "Album identity"). Null whenever display_album is.
  display_album_artist: string | null;
  // Scheme-prefixed path of the matched library copy (same match as
  // display_album) — lets a video play show its own frame. Null when the play
  // has no library track.
  display_path: string | null;
  // The same library copy's row id, length and format — what the History view
  // plays, highlights and shows without a reconnect round-trip. Absent/null
  // for a play no enabled collection holds (a "ghost").
  display_track_id?: number | null;
  display_duration_secs?: number | null;
  display_format?: string | null;
  display_media_type?: MediaType | null;
}

/** One page of a History view tab, plus the whole tab's row count (after the
 *  search) for the tab badge (`history_*_page` commands). */
export interface HistoryPage<T> {
  rows: T[];
  total: number;
}

// A single play row stripped to what bulk listening-pattern aggregation needs.
// Unlike HistoryEntry it carries NO album (the backend skips the per-row album
// subquery here — see get_history_plays_page). Keyset-paginated by (played_at, id).
export interface HistoryPlayLite {
  id: number;
  played_at: number;
  display_title: string;
  display_artist: string | null;
}

export interface HistoryMostPlayed {
  history_track_id: number;
  play_count: number;
  display_title: string;
  display_artist: string | null;
  rank: number;
  // Library-resolved album + its album artist, same contract as HistoryEntry's
  // pair — history stores no album and both are needed to key an album cover.
  display_album: string | null;
  display_album_artist: string | null;
  // Library copy's path, id, length and format — same contract as HistoryEntry's.
  display_path: string | null;
  display_track_id?: number | null;
  display_duration_secs?: number | null;
  display_format?: string | null;
  display_media_type?: MediaType | null;
  // Latest play inside the window the row was counted over.
  last_played_at?: number | null;
}

// A liked entity (track/artist/album) read from the durable entity_likes table
// (Home liked shelves). `name` is the entity's display name.
export interface LikedEntityInfo {
  name: string;
  artist_name: string | null;
  album_title: string | null;
  image_url: string | null;
  // A track like's path: the library copy's own when the library has the song,
  // else the `source` frozen at like-time (a plugin scheme, a moved file, or
  // null — an imported like names none). Null for artist/album likes.
  path: string | null;
  // From the library copy (null when the library doesn't have the song).
  album_artist_name?: string | null;
  track_id?: number | null;
  duration_secs?: number | null;
  format?: string | null;
  media_type?: MediaType | null;
}

export interface HistoryArtistStats {
  history_artist_id: number;
  play_count: number;
  track_count: number;
  display_name: string;
  rank: number;
  // Latest play inside the window the row was counted over.
  last_played_at?: number | null;
}

export interface PlaylistEntry {
  url: string;
  title: string;
  artist_name: string | null;
  duration_secs: number | null;
}

export interface PlaylistLoadResult {
  entries: PlaylistEntry[];
  playlist_name: string;
}

export type SortField = "num" | "title" | "artist" | "album" | "duration" | "path" | "year" | "quality" | "size" | "collection" | "added" | "modified" | "popularity" | "random";
export type SortDir = "asc" | "desc";

export type TrackColumnId = "like" | "num" | "title" | "artist" | "album" | "duration" | "path" | "year" | "quality" | "size" | "collection" | "added" | "modified" | "popularity";
export interface ColumnConfig {
  id: TrackColumnId;
  visible: boolean;
}

export type ViewMode = "basic" | "list" | "tiles";

/** What a track is (`tracks.media_type`). */
export type MediaType = "audio" | "video";

// Mixtape file format types
export type MixtapeType = "custom" | "album" | "best_of_artist";

export interface MixtapeTrack {
  title: string;
  artist: string;
  album: string | null;
  duration_secs: number | null;
  file: string;
  thumb: string | null;
}

export interface MixtapeManifest {
  version: number;
  title: string;
  type: MixtapeType;
  metadata: Record<string, string>;
  created_at: string;
  created_by: string | null;
  cover: string | null;
  tracks: MixtapeTrack[];
}

export interface MixtapePreview {
  manifest: MixtapeManifest;
  cover_temp_path: string | null;
  file_size: number;
  total_duration_secs: number;
}

/** `open_mixtape_for_play`'s answer: a `.mixtape` ready to play in place (its
 *  tracks' paths are `mixtape://` entries, see `parseUrlScheme`). The tracks
 *  are sparse — no ids, only what the manifest carries. */
export interface OpenedMixtape {
  title: string;
  coverPath: string | null;
  metadata: Record<string, string> | null;
  tracks: Track[];
}

export interface MixtapeImportProgress {
  current_track: number;
  total_tracks: number;
  track_title: string;
}
