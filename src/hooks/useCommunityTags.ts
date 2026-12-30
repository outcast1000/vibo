import { useEffect, useMemo, useState } from "react";
import type { InfoEntity, InfoFetchResult } from "../types/informationTypes";
import { rankCommunityTags, type CommunityTagLike } from "../utils/tagSuggestions";
import { normalizeForMatch } from "../utils/normalize";
import { fetchInfoValue, InfoFetchRequestError } from "../utils/infoFetchChain";

/** Cap on distinct-artist tag lookups for a multi-track community lookup. */
const MAX_COMMUNITY_ARTISTS = 8;

export type InvokeInfoFetch = (
  pluginId: string,
  infoTypeId: string,
  entity: InfoEntity,
) => Promise<InfoFetchResult>;

/** The pills' label in every tag editor. Not a provider's name: the answer
 *  may come from any `track_tags` provider, or from the cache one filled. */
export const COMMUNITY_TAGS_LABEL = "Community";

/** What a tag editor says where the pills go when nothing can suggest tags. */
export const NO_TAG_SOURCE_NOTE = "No tag source installed — only your library's tags are suggested.";

interface TrackTagsValue {
  tags?: CommunityTagLike[];
  artistTags?: CommunityTagLike[];
}

/** A `track_tags` value's tag lists, keeping only entries with a name: the
 *  value may come from any plugin (or a cache one filled), and the editors
 *  call string methods on every name. */
export function readTrackTags(value: unknown): TrackTagsValue | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { tags?: unknown; artistTags?: unknown };
  const list = (raw: unknown): CommunityTagLike[] =>
    Array.isArray(raw)
      ? raw
        .map((t) => (t && typeof t === "object" ? (t as { name?: unknown }).name : null))
        .filter((n): n is string => typeof n === "string" && n.trim() !== "")
        .map((name) => ({ name: name.trim() }))
      : [];
  return { tags: list(v.tags), artistTags: list(v.artistTags) };
}

type TagLookup =
  | { kind: "value"; value: TrackTagsValue | null }
  | { kind: "no-provider" };

/** One song's `track_tags`, through the info-type chain: any plugin that
 *  answers the type, in the user's provider order, a fresh cached answer
 *  served as-is (the same walk and cache the track page's Community Tags tab
 *  and radio from hints use). "no-provider" when no enabled plugin registers
 *  the type — the request is refused before anyone is asked. */
async function lookUpTrackTags(invokeInfoFetch: InvokeInfoFetch, title: string, artistName: string): Promise<TagLookup> {
  const entity: InfoEntity = { kind: "track", name: title, id: 0, artistName };
  try {
    // A provider that fails here must not blank the track page's Community
    // Tags tab for an hour: failures stay out of the shared cache.
    const out = await fetchInfoValue({ typeId: "track_tags", entity, invokeInfoFetch, cacheErrors: false });
    return { kind: "value", value: out.status === "ok" ? readTrackTags(out.value) : null };
  } catch (e) {
    if (e instanceof InfoFetchRequestError) return { kind: "no-provider" };
    console.error("Failed to load community tags:", e);
    return { kind: "value", value: null };
  }
}

/**
 * Suggests community tags for a track through the `track_tags` information
 * type, so every tag-editing surface can suggest them, not just library tags.
 *
 * Returns the merged track-level + artist-level tag names (track tags first,
 * which are more specific). De-duplication against the surface's existing pool
 * is left to `appendCommunityTags` at the call site.
 *
 * - `enabled` gates the lookup (e.g. only while a popover is open).
 * - `includeTrackTags = false` returns artist-level tags only — used by
 *   multi-track bulk edits where a single track's tags don't represent the
 *   whole selection, but a shared artist's tags do.
 *
 * Degrades to `[]` when `invokeInfoFetch` is undefined or there is no artist
 * to query; `noProvider` says when it is because no plugin provides tags, so
 * the editor can say so instead of quietly suggesting less.
 */
export interface CommunityTagsResult {
  tags: CommunityTagLike[];
  /** True while a lookup is in flight, so surfaces can show feedback
   *  ("finding tags…") instead of an indistinguishable empty state. */
  loading: boolean;
  /** No enabled plugin provides `track_tags`: there is nobody to ask. */
  noProvider: boolean;
}

export function useCommunityTags(opts: {
  title: string | null | undefined;
  artistName: string | null | undefined;
  invokeInfoFetch: InvokeInfoFetch | undefined;
  enabled?: boolean;
  includeTrackTags?: boolean;
  /** Whether the plugin system has finished its initial (background) load.
   *  Plugins activate asynchronously after startup, so a lookup made before
   *  the tag providers registered finds none and would otherwise never
   *  retry (`invokeInfoFetch`'s reference is stable). Passing this re-fires the
   *  fetch once plugins load. Default `true` (callers that don't pass it keep
   *  the old eager behavior). */
  pluginsLoaded?: boolean;
}): CommunityTagsResult {
  const {
    title,
    artistName,
    invokeInfoFetch,
    enabled = true,
    includeTrackTags = true,
    pluginsLoaded = true,
  } = opts;
  const [tags, setTags] = useState<CommunityTagLike[]>([]);
  const [loading, setLoading] = useState(false);
  const [noProvider, setNoProvider] = useState(false);

  useEffect(() => {
    if (!enabled || !invokeInfoFetch || !title || !artistName) {
      setTags([]);
      setLoading(false);
      setNoProvider(false);
      return;
    }
    // Plugins still loading: stay in the loading state (shows "finding tags…")
    // and re-run once `pluginsLoaded` flips true rather than asking before the
    // providers registered. `pluginsLoaded` always settles true after the
    // initial load (even when no tag provider exists), so this never hangs.
    if (!pluginsLoaded) {
      setLoading(true);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void lookUpTrackTags(invokeInfoFetch, title, artistName)
      .then((found) => {
        if (cancelled) return;
        setNoProvider(found.kind === "no-provider");
        const val = found.kind === "value" ? found.value : null;
        if (!val) {
          setTags([]);
          return;
        }
        const trackTags = includeTrackTags ? val.tags ?? [] : [];
        const artistTags = val.artistTags ?? [];
        setTags([...trackTags, ...artistTags]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [title, artistName, invokeInfoFetch, enabled, includeTrackTags, pluginsLoaded]);

  return { tags, loading, noProvider };
}

interface TrackLike {
  title?: string | null;
  artist_name?: string | null;
}

/**
 * Community tags for a *set* of tracks (e.g. a Bulk Edit selection). Looks up
 * `track_tags` once per distinct artist (capped at MAX_COMMUNITY_ARTISTS, using
 * the first track seen for each artist as the representative) and aggregates the
 * artist-level tags, ranked by how many of the selection's artists share each
 * tag — so common genres surface for mixed-artist selections instead of showing
 * nothing. For a single-track selection, that track's track-level tags are
 * included too. Degrades to `[]` when `invokeInfoFetch` is absent or no track
 * carries an artist; `noProvider` as for `useCommunityTags`.
 */
export function useCommunityTagsForTracks(opts: {
  tracks: TrackLike[];
  invokeInfoFetch: InvokeInfoFetch | undefined;
  enabled?: boolean;
  /** See `useCommunityTags` — re-fires the fetch once plugins finish their
   *  async startup load. Default `true`. */
  pluginsLoaded?: boolean;
}): CommunityTagsResult {
  const { tracks, invokeInfoFetch, enabled = true, pluginsLoaded = true } = opts;
  const singleTrack = tracks.length === 1;

  // First track per distinct artist, capped — these are the representatives we
  // ask with (`track_tags` is a track type, so it needs a title; we keep its
  // artistTags).
  const reps = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ title: string; artistName: string }> = [];
    for (const t of tracks) {
      const artistName = (t.artist_name ?? "").trim();
      const title = (t.title ?? "").trim();
      if (!artistName || !title) continue;
      const key = normalizeForMatch(artistName);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ title, artistName });
      if (out.length >= MAX_COMMUNITY_ARTISTS) break;
    }
    return out;
  }, [tracks]);
  // Stable primitive dependency so the effect doesn't re-fire on array identity.
  const repsKey = reps.map((r) => normalizeForMatch(r.artistName)).join("|");

  const [tags, setTags] = useState<CommunityTagLike[]>([]);
  const [loading, setLoading] = useState(false);
  const [noProvider, setNoProvider] = useState(false);

  useEffect(() => {
    if (!enabled || !invokeInfoFetch || reps.length === 0) {
      setTags([]);
      setLoading(false);
      setNoProvider(false);
      return;
    }
    if (!pluginsLoaded) {
      setLoading(true);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void Promise.all(
      reps.map((r) => lookUpTrackTags(invokeInfoFetch, r.title, r.artistName)),
    ).then((results) => {
      if (cancelled) return;
      // Whether a type has providers doesn't depend on the song: one answer
      // speaks for all of them.
      setNoProvider(results.some((r) => r.kind === "no-provider"));
      const lists: CommunityTagLike[][] = [];
      for (const found of results) {
        const val = found.kind === "value" ? found.value : null;
        if (!val) continue;
        const artistTags = val.artistTags ?? [];
        lists.push(singleTrack ? [...(val.tags ?? []), ...artistTags] : artistTags);
      }
      setTags(rankCommunityTags(lists));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // repsKey captures the representative set; singleTrack changes the merge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repsKey, singleTrack, invokeInfoFetch, enabled, pluginsLoaded]);

  return { tags, loading, noProvider };
}
