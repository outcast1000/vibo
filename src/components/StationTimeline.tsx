import { useCallback, useEffect, useState, type CSSProperties, type RefObject } from "react";
import type { StreamSong } from "../utils/liveStream";
import { layoutTimeline, useStationTimeline, type StationTimeline as Timeline, type TimelineEntry } from "../utils/stationTimeline";
import { FALLBACK_BAR_PX, fitBlockMarks, type BlockMarks } from "../utils/stationBlockMarks";
import { useSongInLibrary } from "../utils/stationLibrary";
import { useTrackLike } from "../contexts/TrackLikeContext";
import { IconHeartFilled, IconHeartOutline } from "./Icons";
import { formatMinSec } from "../utils";
import "./StationTimeline.css";

/** Where a song's native menu opens, in client pixels. */
export interface MenuAnchor {
  x: number;
  y: number;
}

export type StationSongMenu = (song: StreamSong, anchor: MenuAnchor) => void;

/** Open the menu of the entries that left the bar, newest first. */
export type StationEarlierMenu = (entries: readonly TimelineEntry[], anchor: MenuAnchor) => void;

/** Like or unlike a song on the timeline (never dislikes). */
export type StationSongLike = (song: StreamSong) => void;

/** The block under the pointer: which one, and where in the bar's wrapper. */
export interface StationHover {
  id: number;
  x: number;
  /** `x` as a fraction of the wrapper's width, for keeping the bubble inside. */
  pct: number;
}

/** The hovered block, measured against the bar's wrapper (the bar clips, so
 *  the bubble hangs off the wrapper, like the scrub bubble). */
export function useStationHover(wrapRef: RefObject<HTMLElement | null>) {
  const [hover, setHover] = useState<StationHover | null>(null);
  const onHover = useCallback((id: number | null, clientX: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (id === null || !rect || rect.width <= 0) { setHover(null); return; }
    const x = clientX - rect.left;
    setHover({ id, x, pct: Math.min(1, Math.max(0, x / rect.width)) });
  }, [wrapRef]);
  return { hover, onHover };
}

/** An element's width in pixels (its border box), measured when its size
 *  changes — not on the once-a-second publish. 0 until measured (or where
 *  nothing can measure). Takes the element itself, so one that mounts later
 *  (the "earlier" chip) is measured too. */
function useWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const w = Math.round(el.getBoundingClientRect().width);
      setWidth((prev) => (prev === w ? prev : w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return el ? width : 0;
}

// Glyphs drawn only here: a music note for a song, the same note struck
// through for anything else, and the Library's book for "in your library"
// (the sidebar's icon, so the badge reads as that place).
const NoteMark = () => (
  <svg className="station-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
  </svg>
);
const NotSongMark = () => (
  <svg className="station-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" opacity="0.55" />
    <path d="M3.3 4.7l1.4-1.4 16 16-1.4 1.4z" />
  </svg>
);
const LibraryMark = () => (
  <svg className="station-library" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
  </svg>
);

interface StationTimelineProps {
  timeline: Timeline;
  onSongMenu?: StationSongMenu;
  onSongLike?: StationSongLike;
  onEarlierMenu?: StationEarlierMenu;
  onHover?: (id: number | null, clientX: number) => void;
}

/** The chip's width before it can be measured (a test, the first frame). */
const FALLBACK_CHIP_PX = 76;
/** The gap between the chip and the first block. */
const CHIP_GAP_PX = 3;

/**
 * A live station's seek bar once it names what it plays: one block per title
 * heard since tuning in, as wide as the time it was heard (a fixed scale, so a
 * wider bar shows more of the past), "now" at the right edge. A block slides
 * off the left whole, its label kept in sight while any of it is; one that has
 * gone moves into the "‹ N earlier" chip's menu. A song's block opens that
 * song's menu — never plays by itself, so a stray click doesn't leave the
 * station — and carries a heart and an "in your library" badge. Anything else
 * the station says is a dim, hatched block marked "not a song", whose
 * right-click falls through to the bar's own menu.
 */
export function StationTimeline({ timeline, onSongMenu, onSongLike, onEarlierMenu, onHover }: StationTimelineProps) {
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [chip, setChip] = useState<HTMLButtonElement | null>(null);
  const barPx = useWidth(bar) || FALLBACK_BAR_PX;
  const chipPx = (useWidth(chip) || FALLBACK_CHIP_PX) + CHIP_GAP_PX;
  const { blocks, earlier, room } = layoutTimeline(timeline, barPx, chipPx);
  const current = timeline.onAir ? timeline.entries[timeline.entries.length - 1] : undefined;
  // Off every block, so nothing to describe.
  const offBlocks = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) onHover?.(null, 0);
  };

  // A keyboard press has no pointer: open over the chip instead.
  const openEarlier = (e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "click" && e.detail === 0) {
      const rect = e.currentTarget.getBoundingClientRect();
      onEarlierMenu?.(earlier, { x: rect.left, y: rect.top });
    } else onEarlierMenu?.(earlier, { x: e.clientX, y: e.clientY });
  };

  return (
    <div ref={setBar} className="station-timeline" onMouseLeave={() => onHover?.(null, 0)} onMouseMove={offBlocks}>
      {earlier.length > 0 && (
        <button
          ref={setChip}
          type="button"
          className="station-earlier"
          aria-label={`${earlier.length} earlier on this station: menu`}
          title="Earlier on this station"
          disabled={!onEarlierMenu}
          // Keep the focus where it was, or Space would open this menu again
          // instead of pausing.
          onMouseDown={(e) => e.preventDefault()}
          onMouseMove={() => onHover?.(null, 0)}
          onClick={openEarlier}
          onContextMenu={onEarlierMenu ? openEarlier : undefined}
          // The app's Space shortcut would pause the station instead of
          // pressing the button; a prevented key is left to its widget.
          onKeyDown={(e) => {
            if (e.key !== " ") return;
            e.preventDefault();
            if (!e.repeat) {
              const rect = e.currentTarget.getBoundingClientRect();
              onEarlierMenu?.(earlier, { x: rect.left, y: rect.top });
            }
          }}
        >
          <span aria-hidden="true">{"\u2039"}</span>
          {` ${earlier.length} earlier`}
        </button>
      )}
      <div className="station-blocks" style={{ left: barPx - room }} onMouseMove={offBlocks}>
        {blocks.map(({ entry, right, width, hidden }) => {
          if (width === 0 && entry !== current) return null;
          const block: BlockPlacement = {
            style: { right, width },
            hidden,
            px: width - hidden,
            now: entry === current,
            onMouseMove: (e) => onHover?.(entry.id, e.clientX),
          };
          return entry.song && onSongMenu
            ? <SongBlock key={entry.id} entry={entry} song={entry.song} block={block} onSongMenu={onSongMenu} onSongLike={onSongLike} />
            : <OtherBlock key={entry.id} entry={entry} block={block} />;
        })}
      </div>
    </div>
  );
}

interface BlockPlacement {
  style: CSSProperties;
  /** How much of the block, from its left end, is out of sight: its content
   *  starts there, so a block sliding off keeps its label readable. */
  hidden: number;
  /** The block's width in sight, for what it has room for. */
  px: number;
  now: boolean;
  onMouseMove: (e: React.MouseEvent) => void;
}

/** Text that isn't a song (an ad, a show's name, a jingle) — or a song with
 *  nowhere to open its menu. No heart, no badge, no menu of its own. */
function OtherBlock({ entry, block }: { entry: TimelineEntry; block: BlockPlacement }) {
  const marks = fitBlockMarks(block.px, { song: false, heart: null, inLibrary: false });
  const kind = entry.song ? "song-static" : "other";
  return (
    <div
      className={`station-block station-block--${kind}${block.now ? " station-block--now" : ""}`}
      style={block.style}
      onMouseMove={block.onMouseMove}
    >
      <span className="station-block-main" style={{ left: block.hidden }}>
        {marks.mark && (entry.song ? <NoteMark /> : <NotSongMark />)}
        {marks.label && <span className="station-block-label">{entry.text}</span>}
      </span>
    </div>
  );
}

interface SongBlockProps {
  entry: TimelineEntry;
  song: StreamSong;
  block: BlockPlacement;
  onSongMenu: StationSongMenu;
  onSongLike?: StationSongLike;
}

/** Room taken on the right by the badges, so the text ends before them. */
function badgeRoom(marks: BlockMarks): number {
  return (marks.heart ? 24 : 0) + (marks.library ? 19 : 0);
}

function SongBlock({ entry, song, block, onSongMenu, onSongLike }: SongBlockProps) {
  // Read by song from the track-like store, so a like anywhere shows here.
  const liked = useTrackLike({ title: song.title, artist_name: song.artistName }, 0);
  const inLibrary = useSongInLibrary(song);
  // A disliked song shows nothing: its rating is changed from the menu.
  const heart = liked === 1 ? "liked" : liked === 0 && onSongLike ? "hover" : null;
  const marks = fitBlockMarks(block.px, { song: true, heart, inLibrary });

  // A keyboard press has no pointer: open over the block instead.
  const openOverBlock = (el: Element) => {
    const rect = el.getBoundingClientRect();
    onSongMenu(song, { x: rect.left, y: rect.top });
  };
  const openMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "click" && e.detail === 0) openOverBlock(e.currentTarget);
    else onSongMenu(song, { x: e.clientX, y: e.clientY });
  };
  const like = () => onSongLike?.(song);
  const isLiked = liked === 1;

  return (
    <div
      className={`station-block station-block--song${block.now ? " station-block--now" : ""}`}
      style={block.style}
      onMouseMove={block.onMouseMove}
    >
      <button
        type="button"
        className="station-block-main"
        aria-label={`${entry.text}: song menu`}
        style={{ left: block.hidden, paddingRight: 5 + badgeRoom(marks) }}
        // Keep the focus where it was, or Space would open this menu again
        // instead of pausing.
        onMouseDown={(e) => e.preventDefault()}
        onClick={openMenu}
        // The app's Space shortcut would pause the station instead of
        // pressing the button; a prevented key is left to its widget.
        onKeyDown={(e) => {
          if (e.key !== " ") return;
          e.preventDefault();
          if (!e.repeat) openOverBlock(e.currentTarget);
        }}
        onContextMenu={openMenu}
      >
        {marks.mark && (block.now ? <span className="station-live-dot" aria-hidden="true" /> : <NoteMark />)}
        {marks.label && (
          <span className="station-block-label">
            <span className="station-block-title">{song.title}</span>
            <span className="station-block-artist">{song.artistName}</span>
          </span>
        )}
      </button>
      {(marks.library || marks.heart) && (
        <span className="station-block-badges">
          {marks.library && <span title="In your library" aria-label="In your library"><LibraryMark /></span>}
          {marks.heart && (onSongLike ? (
            <button
              type="button"
              className={`station-block-heart station-block-heart--${marks.heart}`}
              aria-label={isLiked ? `Unlike ${entry.text}` : `Like ${entry.text}`}
              aria-pressed={isLiked}
              title={isLiked ? "Unlike" : "Like"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => { e.stopPropagation(); like(); }}
              onKeyDown={(e) => {
                if (e.key !== " ") return;
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) like();
              }}
              onContextMenu={openMenu}
            >
              {isLiked ? <IconHeartFilled size={12} /> : <IconHeartOutline size={12} />}
            </button>
          ) : (
            <span className="station-block-heart station-block-heart--liked" aria-label="Liked"><IconHeartFilled size={12} /></span>
          ))}
        </span>
      )}
    </div>
  );
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** "From 21:14 · heard for 3:12" */
export function describeHeard(entry: TimelineEntry): string {
  return `From ${clock(entry.startedAt)} · heard for ${formatMinSec(entry.to - entry.from)}`;
}

/** A row of the "earlier" menu: "21:14 · ♥ Artist – Title" for a song (the
 *  heart only when liked), "21:14 · <what the station said>" for anything
 *  else. */
export function describeEarlier(entry: TimelineEntry, liked: boolean): string {
  const what = entry.song ? `${liked ? "\u2665 " : ""}${entry.song.artistName} \u2013 ${entry.song.title}` : entry.text;
  return `${clock(entry.startedAt)} \u00b7 ${what}`;
}

/** "Not a song", "Liked · In your library", …; null for a song with nothing
 *  to say. */
export function describeStatus(song: StreamSong | null, liked: number, inLibrary: boolean): string | null {
  if (!song) return "Not a song";
  const parts = [liked === 1 ? "Liked" : liked === -1 ? "Disliked" : null, inLibrary ? "In your library" : null];
  const text = parts.filter(Boolean).join(" · ");
  return text || null;
}

/** The hovered block's full title, what it is, when it started and how long
 *  it was heard. `className` is the host bar's scrub-bubble class. */
export function StationTimelineBubble({ hover, className }: { hover: StationHover | null; className: string }) {
  const timeline = useStationTimeline();
  const entry = hover ? timeline?.entries.find((e) => e.id === hover.id) : undefined;
  const song = entry?.song ?? null;
  const liked = useTrackLike(song ? { title: song.title, artist_name: song.artistName } : null, 0);
  const inLibrary = useSongInLibrary(song);
  if (!hover || !entry) return null;
  const status = describeStatus(song, liked, inLibrary);
  // Slides from left- to right-aligned along the bar, so a long title over the
  // newest block doesn't run off the window.
  const style = { left: hover.x, "--bubble-shift": `${Math.round(hover.pct * 100)}%` } as CSSProperties;
  return (
    <div className={`${className} station-bubble`} style={style}>
      <span className="station-bubble-title">{entry.text}</span>
      {status && (
        <span className="station-bubble-status">
          {liked === 1 && song && <IconHeartFilled size={10} className="station-bubble-heart" />}
          {status}
        </span>
      )}
      <span className="station-bubble-heard">{describeHeard(entry)}</span>
    </div>
  );
}
