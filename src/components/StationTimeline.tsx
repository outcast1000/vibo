import { useCallback, useState, type CSSProperties, type RefObject } from "react";
import type { StreamSong } from "../utils/liveStream";
import { entrySpan, useStationTimeline, type StationTimeline as Timeline, type TimelineEntry } from "../utils/stationTimeline";
import { formatMinSec } from "../utils";
import "./StationTimeline.css";

/** Where a song's native menu opens, in client pixels. */
export interface MenuAnchor {
  x: number;
  y: number;
}

export type StationSongMenu = (song: StreamSong, anchor: MenuAnchor) => void;

/** The block under the pointer: which one, and where in the bar's wrapper. */
export interface StationHover {
  id: number;
  x: number;
  /** `x` as a fraction of the wrapper's width, for keeping the bubble inside. */
  pct: number;
}

/** Below this share of the bar a label is a letter or two: leave it out. */
const MIN_LABEL_SPAN = 0.03;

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

interface StationTimelineProps {
  timeline: Timeline;
  onSongMenu?: StationSongMenu;
  onHover?: (id: number | null, clientX: number) => void;
}

/**
 * A live station's seek bar once it names what it plays: one block per title
 * heard since tuning in, as wide as the time it was heard, "now" at the right
 * edge. A song's block opens that song's menu — never plays by itself, so a
 * stray click doesn't leave the station. Anything else the station says is a
 * muted block, whose right-click falls through to the bar's own menu.
 */
export function StationTimeline({ timeline, onSongMenu, onHover }: StationTimelineProps) {
  const current = timeline.onAir ? timeline.entries[timeline.entries.length - 1] : undefined;
  return (
    <div
      className="station-timeline"
      onMouseLeave={() => onHover?.(null, 0)}
      // The empty part of the bar: off every block, so nothing to describe.
      onMouseMove={(e) => { if (e.target === e.currentTarget) onHover?.(null, 0); }}
    >
      {timeline.entries.map((entry) => {
        const { left, width } = entrySpan(entry, timeline.heard);
        if (width === 0 && entry !== current) return null; // slid off the left
        const shared = {
          style: { left: `${left * 100}%`, width: `${width * 100}%` },
          onMouseMove: (e: React.MouseEvent) => onHover?.(entry.id, e.clientX),
        };
        const label = width >= MIN_LABEL_SPAN ? <span className="station-block-label">{entry.text}</span> : null;
        const { song } = entry;
        if (!song || !onSongMenu) {
          return <div key={entry.id} className="station-block" {...shared}>{label}</div>;
        }
        // A keyboard press has no pointer: open over the block instead.
        const openOverBlock = (block: Element) => {
          const rect = block.getBoundingClientRect();
          onSongMenu(song, { x: rect.left, y: rect.top });
        };
        const openMenu = (e: React.MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.type === "click" && e.detail === 0) openOverBlock(e.currentTarget);
          else onSongMenu(song, { x: e.clientX, y: e.clientY });
        };
        return (
          <button
            key={entry.id}
            type="button"
            className={`station-block station-block--song${entry === current ? " station-block--now" : ""}`}
            aria-label={`${entry.text}: song menu`}
            {...shared}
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
            {label}
          </button>
        );
      })}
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

/** The hovered block's full title, when it started and how long it was heard.
 *  `className` is the host bar's scrub-bubble class. */
export function StationTimelineBubble({ hover, className }: { hover: StationHover | null; className: string }) {
  const timeline = useStationTimeline();
  const entry = hover ? timeline?.entries.find((e) => e.id === hover.id) : undefined;
  if (!hover || !entry) return null;
  // Slides from left- to right-aligned along the bar, so a long title over the
  // newest block doesn't run off the window.
  const style = { left: hover.x, "--bubble-shift": `${Math.round(hover.pct * 100)}%` } as CSSProperties;
  return (
    <div className={`${className} station-bubble`} style={style}>
      <span className="station-bubble-title">{entry.text}</span>
      <span className="station-bubble-heard">{describeHeard(entry)}</span>
    </div>
  );
}
