import { useRef, useEffect, useState } from "react";
import type { Track, SearchAllResults, SearchResultItem } from "../types";
import type { PluginSearchSection } from "../utils/centralSearchPlugins";
import { resolveImageUrl } from "../utils/resolveImageUrl";
import { pluginIconPath } from "../utils/pluginIconPath";
import { useImageCache } from "../hooks/useImageCache";
import { artistCountLabel } from "../utils/artistCount";
import { AlbumCardArt } from "./AlbumCardArt";
import { ArtistCardArt } from "./ArtistCardArt";
import { TrackArtFallback } from "./TrackArtFallback";
import { EntityArtFallback } from "./EntityArtFallback";
import { LikeDislikeButtons } from "./LikeDislikeButtons";
import type { SearchLikeHandlers } from "../utils/searchLikes";
import "./CentralSearchDropdown.css";

const mod = navigator.platform.includes("Mac") ? "\u2318" : "Ctrl+";

const SEARCH_PLACEHOLDERS = [
  "What's next?",
  "What comes next?",
  "Up next...",
  "What do you want to hear?",
  "Find your next track...",
  "Play something...",
  "Search tracks, artists, albums...",
  "Find anything...",
  "Go to...",
  "Drop a vibe...",
  "What's the vibe?",
];

function randomPlaceholder() {
  return SEARCH_PLACEHOLDERS[Math.floor(Math.random() * SEARCH_PLACEHOLDERS.length)];
}

interface CentralSearchDropdownProps {
  query: string;
  onQueryChange: (q: string) => void;
  results: SearchAllResults;
  items: SearchResultItem[];
  isOpen: boolean;
  highlightedIndex: number;
  onKeyDown: (e: React.KeyboardEvent) => void;
  onResultClick: (item: SearchResultItem) => void;
  onClose: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  getAlbumImage: (title: string, artistName?: string | null) => string | null;
  getArtistImage: (name: string) => string | null;
  /** Sidebar views of the active plugins that did NOT declare `searchable`
   *  (those get a row of their own in `pluginSections`), offered when no
   *  catalog can be searched from here
   *  — for a streaming-only setup this search can never hit, and an empty box
   *  reads as a broken search rather than "your music isn't indexed here". */
  pluginViews: Array<{ pluginId: string; viewId: string; label: string }>;
  /** `query` is the text that found nothing here; the host runs it in the
   *  view's own search box, so the user doesn't retype it after the switch. */
  onOpenPluginView: (pluginId: string, viewId: string, query?: string) => void;
  /** Plugin-catalog sections, laid out by `buildPluginSearchSections`. Each row
   *  carries its own `itemIndex`, so this component never re-derives one. */
  pluginSections: PluginSearchSection[];
  /** Row hearts. Absent → no like control is rendered (the rows already come
   *  back liked-first from `search_all`; this only makes that visible). */
  likes?: SearchLikeHandlers;
}

/** Hosts a like control inside a row whose `onMouseDown` activates it. The
 *  wrapper swallows the mousedown so a heart click never also plays the track
 *  or navigates, and prevents default so the input keeps focus — otherwise the
 *  blur handler would close the dropdown 150ms later. */
function RowLike(props: React.ComponentProps<typeof LikeDislikeButtons>) {
  return (
    <span className="result-like" onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      <LikeDislikeButtons variant="inline" size={12} {...props} />
    </span>
  );
}

// Track art mirrors the queue's chain (queue.md "Image Resolution"): album image
// → artist image → the shared audio/video placeholder (SpinningDisc / FilmReel).
// Album and artist rows reuse the library's AlbumCardArt / ArtistCardArt so their
// miss-state placeholders (disc / person, `EntityArtFallback`) match everywhere.
function TrackImage({ track, getAlbumImage, getArtistImage }: {
  track: Track;
  getAlbumImage: (title: string, artistName?: string | null) => string | null;
  getArtistImage: (name: string) => string | null;
}) {
  const albumPath = track.album_title ? getAlbumImage(track.album_title, track.album_artist_name ?? track.artist_name) : null;
  const artistPath = track.artist_name ? getArtistImage(track.artist_name) : null;
  const imagePath = albumPath || artistPath;
  if (imagePath) {
    return <img className="result-img" src={resolveImageUrl(imagePath)} alt="" />;
  }
  return (
    <span className="result-img-fallback">
      <TrackArtFallback track={track} size={18} />
    </span>
  );
}

/** Art for a catalog album/artist row: the provider's own image, else a
 *  name-keyed image already on disk (never fetched), else the disc / person
 *  placeholder. An image that fails to load steps down to the next one, as
 *  elsewhere (`utils/imageCandidates.ts`) — provider URLs go stale. */
function CatalogArt({ imageUrl, libraryPath, kind }: {
  imageUrl?: string | null;
  libraryPath: string | null;
  kind: "album" | "artist";
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const candidates = [imageUrl, libraryPath ? resolveImageUrl(libraryPath) : null];
  const src = candidates.find((c): c is string => !!c && !failed.has(c));
  if (src) {
    return (
      <img
        className="result-img"
        src={src}
        alt=""
        onError={() => setFailed((prev) => new Set(prev).add(src))}
      />
    );
  }
  return <span className="result-img-fallback"><EntityArtFallback kind={kind} /></span>;
}

/**
 * One plugin catalog's rows. A provider starts as a single "Search … on X" offer
 * because the host never queries plugin catalogs on its own (see
 * `PluginSearchAPI`) — activating that row is what runs it, and the results
 * replace it in place.
 *
 * `row.itemIndex` comes from the same walk that built the keyboard's item list,
 * so highlight state is read, never computed here. Display-only rows carry null
 * and are inert.
 */
function PluginSection({
  section,
  query,
  highlightedIndex,
  onActivate,
  peekAlbumImage,
  peekArtistImage,
}: {
  section: PluginSearchSection;
  query: string;
  highlightedIndex: number;
  onActivate: (row: PluginSearchSection["rows"][number]) => void;
  /** Cache-only lookups: a catalog row merely appeared in a result, so it must
   *  never fetch and keep a cover (same reason as `artwork: "cached"`). */
  peekAlbumImage: (title: string, artistName?: string | null) => string | null;
  peekArtistImage: (name: string) => string | null;
}) {
  return (
    <>
      <div className="search-section-header">{section.name}</div>
      {section.rows.map((row) => {
        if (row.kind === "run") {
          return (
            <div
              key={row.key}
              className={`central-search-result ${row.itemIndex === highlightedIndex ? "highlighted" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onActivate(row);
              }}
            >
              <div className="result-info">
                <div className="result-title">
                  Search “{query}” on {section.name}
                </div>
                <div className="result-subtitle">Not searched yet — this one costs a moment</div>
              </div>
              <span className="result-action">→</span>
            </div>
          );
        }
        // A searchable view: the search runs in that view, not here. The row
        // says so three ways, so it isn't read as one more catalog: it sits
        // under "Search in" (not a section of its own), it carries the view's
        // sidebar icon, and it ends in a standing "Open" chip instead of the
        // hover arrow the catalog offers use.
        if (row.kind === "open-view" && row.view) {
          const label = row.view.label;
          return (
            <div
              key={row.key}
              className={`central-search-result central-search-result--open-view ${row.itemIndex === highlightedIndex ? "highlighted" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onActivate(row);
              }}
            >
              <div className="result-art result-view-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d={pluginIconPath(row.view.icon)} />
                </svg>
              </div>
              <div className="result-info">
                <div className="result-title">
                  Search “{query}” in {label}
                </div>
                <div className="result-subtitle">Opens the {label} view</div>
              </div>
              <span className="result-open-chip">
                Open
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 3h6v6M10 14L21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                </svg>
              </span>
            </div>
          );
        }
        if (row.kind === "loading") {
          return (
            <div key={row.key} className="central-search-status">
              <span className="ds-spinner ds-spinner--sm" />
              Searching {section.name}…
            </div>
          );
        }
        if (row.kind === "empty") {
          return (
            <div key={row.key} className="central-search-status">
              No results on {section.name}.
            </div>
          );
        }
        if (row.kind === "error") {
          return (
            <div key={row.key} className="central-search-status">
              {section.name} search failed{row.message ? `: ${row.message}` : "."}
            </div>
          );
        }
        if (row.kind === "album") {
          const album = row.album!;
          return (
            <div
              key={row.key}
              className={`central-search-result ${row.itemIndex === highlightedIndex ? "highlighted" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onActivate(row);
              }}
            >
              <div className="result-art">
                <CatalogArt
                  imageUrl={album.image_url}
                  libraryPath={peekAlbumImage(album.title, album.artist_name)}
                  kind="album"
                />
              </div>
              <div className="result-info">
                <div className="result-title">{album.title}</div>
                <div className="result-subtitle">
                  Album{album.artist_name ? ` · ${album.artist_name}` : ""}
                </div>
              </div>
              <span className="result-action">→</span>
            </div>
          );
        }
        if (row.kind === "artist") {
          const artist = row.artist!;
          return (
            <div
              key={row.key}
              className={`central-search-result ${row.itemIndex === highlightedIndex ? "highlighted" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onActivate(row);
              }}
            >
              <div className="result-art result-art-round">
                <CatalogArt imageUrl={artist.image_url} libraryPath={peekArtistImage(artist.name)} kind="artist" />
              </div>
              <div className="result-info">
                <div className="result-title">{artist.name}</div>
                <div className="result-subtitle">Artist{artist.subtitle ? ` · ${artist.subtitle}` : ""}</div>
              </div>
              <span className="result-action">→</span>
            </div>
          );
        }
        const track = row.track!;
        return (
          <div
            key={row.key}
            className={`central-search-result ${row.itemIndex === highlightedIndex ? "highlighted" : ""}`}
            onMouseDown={(e) => {
              e.preventDefault();
              onActivate(row);
            }}
          >
            <div className="result-art">
              {track.image_url ? (
                <img className="result-img" src={track.image_url} alt="" />
              ) : (
                // The track placeholder, as on the library rows. A plugin result
                // has no library row to look an image up from, so there's no
                // image chain to run.
                <span className="result-img-fallback"><TrackArtFallback track={track} size={18} /></span>
              )}
            </div>
            <div className="result-info">
              <div className="result-title">{track.title}</div>
              <div className="result-subtitle">
                {track.artist_name}
                {/* A matched lyric line says why the song is here; it stands in
                    for the album, which a one-line row has no room for too. */}
                {track.snippet ? (
                  <>
                    {track.artist_name && " · "}
                    <span className="result-snippet">“{track.snippet}”</span>
                  </>
                ) : (
                  <>
                    {track.artist_name && track.album_title && " · "}
                    {track.album_title}
                  </>
                )}
              </div>
            </div>
            <span className="result-play">▶</span>
          </div>
        );
      })}
    </>
  );
}

export function CentralSearchDropdown({
  query,
  onQueryChange,
  results,
  items,
  isOpen,
  highlightedIndex,
  onKeyDown,
  onResultClick,
  onClose,
  inputRef: externalInputRef,
  getAlbumImage,
  getArtistImage,
  pluginViews,
  onOpenPluginView,
  pluginSections,
  likes,
}: CentralSearchDropdownProps) {
  // Catalog rows peek their own caches, never App's shared ones: a peek that
  // misses records the miss, and in the shared cache that would stop the
  // artist page the user opens next from ever fetching its image.
  const catalogAlbumImages = useImageCache("album");
  const catalogArtistImages = useImageCache("artist");
  const internalRef = useRef<HTMLInputElement>(null);
  const inputRef = externalInputRef ?? internalRef;
  const containerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [placeholder, setPlaceholder] = useState(randomPlaceholder);
  const [focused, setFocused] = useState(false);
  // `items` now spans library rows AND plugin rows, so the library's own count
  // has to come from `results` — an empty library with providers registered
  // still has items (their offer rows).
  const libraryCount = results.tracks.length + results.albums.length + results.artists.length;
  // The library half of this search matched nothing. That used to render an
  // empty box, which reads as "search is broken" — worst for a streaming-only
  // setup, where the library can never match. Say so, then let the plugin
  // sections below offer the catalogs that can.
  const showNoMatches = isOpen && libraryCount === 0 && query.trim() !== "";
  // Only offer the plugin *views* when no plugin can be searched from here. A
  // search provider is strictly better — its results land in this dropdown
  // instead of sending the user off to another view — so when one exists, the
  // plugin sections are the answer and these buttons would be noise. When
  // offered, they show whether or not the library matched: a hit here doesn't
  // mean the user wasn't after the source's version.
  // Searchable views have rows of their own, so only a catalog section counts
  // as "a plugin can be searched from here".
  const hasCatalogSections = pluginSections.some((s) => !s.views);
  const showSourceButtons = isOpen && query.trim() !== "" && !hasCatalogSections && pluginViews.length > 0;
  const sourceButtons = showSourceButtons ? (
    <div className="central-search-nomatch-actions">
      {pluginViews.map((v) => (
        <button
          key={`${v.pluginId}:${v.viewId}`}
          className="ds-btn ds-btn--secondary ds-btn--sm"
          onMouseDown={(e) => {
            e.preventDefault();
            onOpenPluginView(v.pluginId, v.viewId, query.trim());
            onClose();
          }}
        >
          {v.label}
        </button>
      ))}
    </div>
  ) : null;
  const showDropdown = isOpen && (items.length > 0 || showNoMatches);
  const showOverlay = focused || showDropdown;

  useEffect(() => {
    const id = setInterval(() => setPlaceholder(randomPlaceholder()), 5 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  // Close on click outside. "Outside" is judged by the event's path, fixed at
  // dispatch, not by where the target sits in the DOM now: a press on a
  // catalog offer swaps that row for a spinner, and React commits it (a
  // microtask) before the event bubbles up to `document`. With `contains` the
  // detached row read as outside, so a click closed the search and dropped
  // the run Enter would have kept.
  useEffect(() => {
    if (!showOverlay) return;
    const handler = (e: MouseEvent) => {
      const container = containerRef.current;
      if (container && !e.composedPath().includes(container)) {
        setFocused(false);
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showOverlay, onClose]);

  // Scroll highlighted item into view
  useEffect(() => {
    if (highlightedIndex < 0 || !dropdownRef.current) return;
    const el = dropdownRef.current.querySelector(".central-search-result.highlighted") as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex]);

  // Display order tracks → albums → artists (matches the mini-player search
  // and the `items` array in useCentralSearch).
  // A pasted address's "Play this station" row comes before all of them.
  const station = items[0]?.kind === "play-station" ? items[0] : null;
  const trackOffset = station ? 1 : 0;
  const albumOffset = trackOffset + results.tracks.length;
  const artistOffset = albumOffset + results.albums.length;

  return (
    <div className="central-search-container" ref={containerRef}>
      <div className="search-input-wrapper">
        <svg
          className="search-icon"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          placeholder={placeholder}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setTimeout(() => {
              if (!containerRef.current?.contains(document.activeElement)) {
                setFocused(false);
                onClose();
              }
            }, 150);
          }}
        />
        {query && (
          <button
            className="search-clear-btn"
            onClick={() => {
              onQueryChange("");
              inputRef.current?.focus();
            }}
            title="Clear search"
            tabIndex={-1}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        )}
      </div>

      {showOverlay && (
        <div className="central-search-dropdown" ref={dropdownRef}>
          <div className="central-search-results">
            {station && (
              <div
                className={`central-search-result ${highlightedIndex === 0 ? "highlighted" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onResultClick(station);
                }}
              >
                <div className="result-art result-view-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4.9 19.1a10 10 0 0 1 0-14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M19.1 4.9a10 10 0 0 1 0 14.2M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" />
                  </svg>
                </div>
                <div className="result-info">
                  <div className="result-title">Play this station</div>
                  <div className="result-subtitle">{station.url}</div>
                </div>
                <span className="result-play">▶</span>
              </div>
            )}
            {results.tracks.length > 0 && (
              <>
                <div className="search-section-header">Tracks</div>
                {results.tracks.map((track, i) => (
                  <div
                    key={`track-${track.id}`}
                    className={`central-search-result ${trackOffset + i === highlightedIndex ? "highlighted" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onResultClick({ kind: "track", data: track });
                    }}
                  >
                    <div className="result-art">
                      <TrackImage track={track} getAlbumImage={getAlbumImage} getArtistImage={getArtistImage} />
                    </div>
                    <div className="result-info">
                      <div className="result-title">{track.title}</div>
                      <div className="result-subtitle">
                        {track.artist_name}
                        {track.artist_name && track.album_title && " · "}
                        {track.album_title}
                      </div>
                    </div>
                    {likes && (
                      <RowLike
                        liked={track.liked}
                        track={track}
                        entityLabel="track"
                        onToggleLike={() => likes.toggleTrackLike(track)}
                        onToggleDislike={() => likes.toggleTrackDislike(track)}
                      />
                    )}
                    <span className="result-play">▶</span>
                  </div>
                ))}
              </>
            )}
            {results.albums.length > 0 && (
              <>
                <div className="search-section-header">Albums</div>
                {results.albums.map((album, i) => (
                  <div
                    key={`album-${album.id}`}
                    className={`central-search-result ${albumOffset + i === highlightedIndex ? "highlighted" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onResultClick({ kind: "album", data: album });
                    }}
                  >
                    <div className="result-art">
                      <AlbumCardArt album={album} imagePath={getAlbumImage(album.title, album.artist_name)} />
                    </div>
                    <div className="result-info">
                      <div className="result-title">{album.title}</div>
                      <div className="result-subtitle">
                        {album.artist_name}
                        {album.artist_name && album.year ? " · " : ""}
                        {album.year}
                      </div>
                    </div>
                    {likes && (
                      <RowLike
                        liked={album.liked}
                        entityLabel="album"
                        onToggleLike={() => likes.toggleAlbumLike(album.id)}
                        onToggleDislike={() => likes.toggleAlbumDislike(album.id)}
                      />
                    )}
                    <span className="result-action">→</span>
                  </div>
                ))}
              </>
            )}
            {results.artists.length > 0 && (
              <>
                <div className="search-section-header">Artists</div>
                {results.artists.map((artist, i) => (
                  <div
                    key={`artist-${artist.id}`}
                    className={`central-search-result ${artistOffset + i === highlightedIndex ? "highlighted" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onResultClick({ kind: "artist", data: artist });
                    }}
                  >
                    <div className="result-art result-art-round">
                      <ArtistCardArt artist={artist} imagePath={getArtistImage(artist.name)} />
                    </div>
                    <div className="result-info">
                      <div className="result-title">{artist.name}</div>
                      <div className="result-subtitle">Artist · {artistCountLabel(artist)}</div>
                    </div>
                    {likes && (
                      <RowLike
                        liked={artist.liked}
                        entityLabel="artist"
                        onToggleLike={() => likes.toggleArtistLike(artist.id)}
                        onToggleDislike={() => likes.toggleArtistDislike(artist.id)}
                      />
                    )}
                    <span className="result-action">→</span>
                  </div>
                ))}
              </>
            )}
            {showNoMatches && (
              <div className="central-search-nomatch">
                <div className="central-search-nomatch-text">
                  Nothing in your library matches “{query.trim()}”.
                </div>
                {sourceButtons && (
                  <>
                    <div className="central-search-nomatch-hint">
                      This searches music on this machine — try one of your sources:
                    </div>
                    {sourceButtons}
                  </>
                )}
              </div>
            )}
            {!showNoMatches && sourceButtons && (
              <div className="central-search-sources">
                <div className="central-search-nomatch-hint">Search “{query.trim()}” on:</div>
                {sourceButtons}
              </div>
            )}
            {pluginSections.map((section) => (
              <PluginSection
                key={section.providerKey}
                section={section}
                query={query.trim()}
                highlightedIndex={highlightedIndex}
                peekAlbumImage={catalogAlbumImages.peekImage}
                peekArtistImage={catalogArtistImages.peekImage}
                onActivate={(row) =>
                  onResultClick(
                    row.kind === "open-view" && row.view
                      ? { kind: "plugin-open-view", pluginId: row.view.pluginId, viewId: row.view.viewId, label: row.view.label }
                      : row.kind === "run"
                      ? { kind: "plugin-run", providerKey: section.providerKey, name: section.name }
                      : row.kind === "album"
                        ? { kind: "plugin-album", providerKey: section.providerKey, album: row.album! }
                        : row.kind === "artist"
                          ? { kind: "plugin-artist", providerKey: section.providerKey, artist: row.artist! }
                          : { kind: "plugin-track", providerKey: section.providerKey, track: row.track! },
                  )
                }
              />
            ))}
          </div>
          {items.length > 0 && (
            <div className="central-search-footer">
              <span><kbd>↵</kbd> play track / open</span>
              <span className="footer-separator">·</span>
              <span><kbd>{mod}↵</kbd> add to queue</span>
              <span className="footer-separator">·</span>
              <span><kbd>↵</kbd> without selection to search</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
