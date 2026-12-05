import type { PluginSearchAlbum, PluginSearchArtist, PluginSearchProvider, PluginSearchTrack } from "../types/plugin";

/**
 * What the global search knows about one plugin provider for the *current*
 * query. Every provider starts `idle` — the host does not query plugin catalogs
 * while the user types (see `PluginSearchAPI`), so `idle` means "offered, not
 * asked yet", and the whole map resets when the query changes.
 */
export type ProviderRunState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; tracks: PluginSearchTrack[]; albums?: PluginSearchAlbum[]; artists?: PluginSearchArtist[] }
  | { status: "empty" }
  | { status: "error"; message?: string };

/** `pluginId:providerId` — the key both the state map and the handler map use. */
export function providerKeyOf(p: { pluginId: string; providerId: string }): string {
  return `${p.pluginId}:${p.providerId}`;
}

/**
 * A row the dropdown renders inside a provider's section. `itemIndex` is the
 * row's position in the dropdown's flat `items` array, or null when the row is
 * display-only — the arrow keys walk `items`, so a null here is what keeps the
 * highlight from landing on a spinner or an error message.
 */
export interface PluginSearchRow {
  key: string;
  providerKey: string;
  kind: "run" | "loading" | "empty" | "error" | "track" | "album" | "artist" | "open-view";
  track?: PluginSearchTrack;
  album?: PluginSearchAlbum;
  artist?: PluginSearchArtist;
  message?: string;
  /** The view an `open-view` row opens. */
  view?: SearchableViewOffer;
  itemIndex: number | null;
}

export interface PluginSearchSection {
  providerKey: string;
  name: string;
  icon?: string;
  rows: PluginSearchRow[];
  /** The one "Search in" section, holding every searchable view's row. Its
   *  rows open a view with the query rather than answering in the dropdown. */
  views?: true;
}

/** A plugin view that declared `searchable` — Cmd+K offers to search in it. */
export interface SearchableViewOffer {
  pluginId: string;
  viewId: string;
  label: string;
  /** The sidebar item's icon (glyph name or SVG path), drawn on the row so it
   *  points at the place the user will land. */
  icon?: string;
}

/** Key of the "Search in" section; no provider key (`pluginId:providerId`)
 *  can equal it, since it has no colon. */
export const VIEW_OFFERS_SECTION_KEY = "views";
export const VIEW_OFFERS_SECTION_TITLE = "Search in";

/** The selectable rows, in display order, ready to append to `items`. */
export type PluginSearchSelectable =
  | { kind: "plugin-run"; providerKey: string; name: string }
  | { kind: "plugin-track"; providerKey: string; track: PluginSearchTrack }
  | { kind: "plugin-album"; providerKey: string; album: PluginSearchAlbum }
  | { kind: "plugin-artist"; providerKey: string; artist: PluginSearchArtist }
  | { kind: "plugin-open-view"; pluginId: string; viewId: string; label: string };

/**
 * Lay out the plugin half of the dropdown: one section per provider, and the
 * flat list of selectable rows that the keyboard navigates.
 *
 * `baseIndex` is how many library items precede these, since plugin sections
 * always render last. Searchable views (`views`) follow the providers, together
 * in one "Search in" section, one always-selectable row each: they answer in
 * their own view, so they have no run state. Returning both halves from one pass is deliberate — the
 * rendered rows and the keyboard's `items` array cannot disagree about an index
 * if the same walk produces both.
 */
export function buildPluginSearchSections(
  providers: PluginSearchProvider[],
  states: Record<string, ProviderRunState>,
  baseIndex: number,
  views: SearchableViewOffer[] = [],
): { sections: PluginSearchSection[]; selectable: PluginSearchSelectable[] } {
  const sections: PluginSearchSection[] = [];
  const selectable: PluginSearchSelectable[] = [];
  let next = baseIndex;

  for (const provider of providers) {
    const key = providerKeyOf(provider);
    const state = states[key] ?? { status: "idle" };
    const rows: PluginSearchRow[] = [];

    switch (state.status) {
      case "idle":
        rows.push({ key: `${key}:run`, providerKey: key, kind: "run", itemIndex: next++ });
        selectable.push({ kind: "plugin-run", providerKey: key, name: provider.name });
        break;
      case "loading":
        rows.push({ key: `${key}:loading`, providerKey: key, kind: "loading", itemIndex: null });
        break;
      case "empty":
        rows.push({ key: `${key}:empty`, providerKey: key, kind: "empty", itemIndex: null });
        break;
      case "error":
        rows.push({
          key: `${key}:error`,
          providerKey: key,
          kind: "error",
          message: state.message,
          itemIndex: null,
        });
        break;
      case "done": {
        // A provider that answered with nothing is `empty`, so `done` always has
        // rows; the guard keeps a misbehaving provider from rendering a section
        // with no content and no explanation.
        const albums = state.albums ?? [];
        const artists = state.artists ?? [];
        if (state.tracks.length + albums.length + artists.length === 0) {
          rows.push({ key: `${key}:empty`, providerKey: key, kind: "empty", itemIndex: null });
          break;
        }
        // Tracks → albums → artists, the order the library half uses.
        state.tracks.forEach((track, i) => {
          rows.push({
            key: `${key}:track:${i}`,
            providerKey: key,
            kind: "track",
            track,
            itemIndex: next++,
          });
          selectable.push({ kind: "plugin-track", providerKey: key, track });
        });
        albums.forEach((album, i) => {
          rows.push({ key: `${key}:album:${i}`, providerKey: key, kind: "album", album, itemIndex: next++ });
          selectable.push({ kind: "plugin-album", providerKey: key, album });
        });
        artists.forEach((artist, i) => {
          rows.push({ key: `${key}:artist:${i}`, providerKey: key, kind: "artist", artist, itemIndex: next++ });
          selectable.push({ kind: "plugin-artist", providerKey: key, artist });
        });
        break;
      }
    }

    sections.push({ providerKey: key, name: provider.name, icon: provider.icon, rows });
  }

  if (views.length > 0) {
    const key = VIEW_OFFERS_SECTION_KEY;
    const rows: PluginSearchRow[] = views.map((view) => ({
      key: `${key}:${view.pluginId}:${view.viewId}`,
      providerKey: key,
      kind: "open-view",
      view,
      itemIndex: next++,
    }));
    sections.push({ providerKey: key, name: VIEW_OFFERS_SECTION_TITLE, rows, views: true });
    for (const view of views) {
      selectable.push({ kind: "plugin-open-view", pluginId: view.pluginId, viewId: view.viewId, label: view.label });
    }
  }

  return { sections, selectable };
}
