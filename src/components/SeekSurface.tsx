import { FilmstripSeekBar } from "./FilmstripSeekBar";
import { WaveformSeekBar } from "./WaveformSeekBar";
import { SegmentedSeekBar } from "./SegmentedSeekBar";
import { StoryboardTile } from "./StoryboardTile";
import { formatDuration } from "../utils";
import { tileIndexAt, type Storyboard } from "../utils/storyboard";
import { markerLabelsNear, type SeekMarker } from "../utils/seekMarkers";
import "./SeekSurface.css";
import type { WaveformPeaks } from "../waveform/types";
import { useLiveWaveform } from "../waveform/liveWaveform";
import { useStationTimeline } from "../utils/stationTimeline";
import { StationTimeline, type StationEarlierMenu, type StationSongLike, type StationSongMenu } from "./StationTimeline";

/**
 * Bubble thumbnail width.
 *
 * This is the control that answers "what is at 2:41?" — the strip itself answers
 * "where are the cuts". Sized accordingly: 176px was small enough that the two
 * were competing at the same job and neither won. Sheet tiles are larger (up to
 * 400px) to serve the hero art, so this still downscales, and percentage-based
 * positioning keeps it sharp.
 */
const SEEK_THUMB_WIDTH = 240;

/** Pointer position over a seek track: `pct` along the track, `x` in px inside
 *  the *wrapper*. The two differ because the track clips (`overflow: hidden`)
 *  so the bubble has to live in the wrapper, and it is positioned against that. */
export interface SeekHover {
  pct: number;
  x: number;
}

/** Read a `SeekHover` off a mouse event over a seek track. Shared so the two
 *  bars can't drift on the clamp or on which element the bubble is measured
 *  against — the wrapper, never the track. */
export function seekHoverAt(e: React.MouseEvent<HTMLElement>, wrap: HTMLElement | null): SeekHover {
  const rect = e.currentTarget.getBoundingClientRect();
  const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  const wrapLeft = wrap?.getBoundingClientRect().left ?? rect.left;
  return { pct, x: e.clientX - wrapLeft };
}

/**
 * Does this track's seek bar render as a filmstrip?
 *
 * The one condition that makes the bar worth expanding on hover — a waveform or a
 * segmented bar gains nothing from height it doesn't use. Exported (rather than
 * re-tested at each host) because `SeekLadder` branches on exactly this, and a
 * host that disagreed would expand a bar with no frames in it.
 */
export function hasFilmstrip(storyboard: Storyboard | null, durationSecs: number): boolean {
  return !!storyboard && durationSecs > 0;
}

interface SeekLadderProps {
  storyboard: Storyboard | null;
  waveformPeaks: WaveformPeaks | null;
  positionSecs: number;
  durationSecs: number;
  hoverPct: number | null;
  bufferedPct: number | null;
  /** A live stream: the songs heard since tuning in (utils/stationTimeline.ts),
   *  or, until it names one, the rolling waveform of the last two minutes
   *  (waveform/liveWaveform.ts). Newest at the right edge either way. */
  live?: boolean;
  /** Live only: open the menu of a song on the timeline. */
  onStationSongMenu?: StationSongMenu;
  /** Live only: like or unlike a song on the timeline (its heart). */
  onStationSongLike?: StationSongLike;
  /** Live only: the menu of the titles that left the timeline. */
  onStationEarlierMenu?: StationEarlierMenu;
  /** Live only: the timeline block under the pointer, or null. */
  onStationHover?: (id: number | null, clientX: number) => void;
}

/** A live stream's trace: every bar heard (progress 1, so the needle marks
 *  "now" at the right edge), no grow animation — the window moves a second at
 *  a time. Nothing to seek, so the bars' hover and click stay off (both are
 *  gated on a duration, which a station doesn't have). */
function LiveWaveform() {
  const peaks = useLiveWaveform();
  if (!peaks) return null;
  return <WaveformSeekBar peaks={peaks} progress={1} animate={false} />;
}

/** A live stream's bar: its songs once it names one, else its waveform. */
function LiveSurface({ onSongMenu, onSongLike, onEarlierMenu, onHover }: {
  onSongMenu?: StationSongMenu;
  onSongLike?: StationSongLike;
  onEarlierMenu?: StationEarlierMenu;
  onHover?: (id: number | null, clientX: number) => void;
}) {
  const timeline = useStationTimeline();
  if (!timeline?.entries.length) return <LiveWaveform />;
  return <StationTimeline timeline={timeline} onSongMenu={onSongMenu} onSongLike={onSongLike} onEarlierMenu={onEarlierMenu} onHover={onHover} />;
}

/**
 * Which seek rendering a track gets, in one place.
 *
 * A track must not change its seek surface just because the window went
 * fullscreen, so both bars call this rather than each writing the ladder out.
 * Video usually has a storyboard; audio never does and falls to the waveform,
 * then to the segmented bar. Every surface that can be streamed takes
 * `bufferedPct` — including the waveform, since a stream can show a shared one.
 */
export function SeekLadder({
  storyboard, waveformPeaks, positionSecs, durationSecs, hoverPct, bufferedPct, live = false, onStationSongMenu, onStationSongLike, onStationEarlierMenu, onStationHover,
}: SeekLadderProps) {
  if (live) return <LiveSurface onSongMenu={onStationSongMenu} onSongLike={onStationSongLike} onEarlierMenu={onStationEarlierMenu} onHover={onStationHover} />;
  if (hasFilmstrip(storyboard, durationSecs)) {
    return (
      <FilmstripSeekBar
        // Non-null by hasFilmstrip; the narrowing doesn't survive the call.
        board={storyboard!}
        durationSecs={durationSecs}
        progress={positionSecs / durationSecs}
        hoverPct={hoverPct}
        bufferedPct={bufferedPct}
      />
    );
  }
  if (waveformPeaks) {
    return (
      <WaveformSeekBar
        peaks={waveformPeaks}
        progress={durationSecs > 0 ? positionSecs / durationSecs : 0}
        hoverPct={hoverPct}
        bufferedPct={bufferedPct}
      />
    );
  }
  if (durationSecs > 0) {
    return (
      <SegmentedSeekBar
        progress={positionSecs / durationSecs}
        durationSecs={durationSecs}
        bufferedPct={bufferedPct}
      />
    );
  }
  // No duration and no waveform: nothing can lay out a track.
  return null;
}

/**
 * Ticks a plugin put on the playing track (`api.playback.setMarkers` — the
 * Community plugin's timed comments). Drawn over whichever seek surface the
 * ladder picked, so every surface gets them; the notes live in the hover
 * bubble. Shared by both bars, like the rest of this file.
 */
export function SeekMarkers({ markers, durationSecs }: { markers: readonly SeekMarker[] | undefined; durationSecs: number }) {
  if (!markers?.length || durationSecs <= 0) return null;
  return (
    <div className="seek-markers" aria-hidden="true">
      {markers
        .filter((m) => m.at <= durationSecs)
        .map((m, i) => (
          <span key={i} className="seek-marker" style={{ left: `${(m.at / durationSecs) * 100}%` }} />
        ))}
    </div>
  );
}

interface SeekHoverBubbleProps {
  hover: SeekHover | null;
  storyboard: Storyboard | null;
  positionSecs: number;
  durationSecs: number;
  /** Plugin markers: the notes near the pointer show under the time. */
  markers?: readonly SeekMarker[];
  /** Host's bubble class — the two bars anchor and colour it differently. */
  className: string;
  /** Host's class for the ± offset span. */
  deltaClassName: string;
}

/**
 * The scrub preview: the time you would land on, the ± offset from where you
 * are, and a storyboard frame when the track has one.
 *
 * The ± offset is the reason this is shared rather than written twice — it went
 * missing from the fullscreen bar for exactly as long as the two were separate
 * copies. Only the class names differ between hosts.
 */
export function SeekHoverBubble({
  hover, storyboard, positionSecs, durationSecs, markers, className, deltaClassName,
}: SeekHoverBubbleProps) {
  if (!hover || durationSecs <= 0) return null;
  const hoverSecs = hover.pct * durationSecs;
  const notes = markers ? markerLabelsNear(markers, hoverSecs, durationSecs) : [];
  // Resolved up front: the bubble only switches to the column layout when a tile
  // actually exists, and a storyboard may not cover every moment.
  const tile = storyboard ? tileIndexAt(storyboard, hoverSecs) : null;
  return (
    <div
      className={`${className}${tile !== null ? " has-thumb" : ""}`}
      style={{ left: hover.x }}
    >
      {tile !== null && storyboard && (
        <StoryboardTile
          board={storyboard}
          index={tile}
          className="seek-preview-thumb"
          width={SEEK_THUMB_WIDTH}
          height={Math.round(SEEK_THUMB_WIDTH * (storyboard.tileH / storyboard.tileW))}
        />
      )}
      <span>
        {formatDuration(hoverSecs)}
        <span className={deltaClassName}>
          {(hoverSecs >= positionSecs ? "+" : "-") +
            formatDuration(Math.abs(hoverSecs - positionSecs))}
        </span>
      </span>
      {notes.map((note, i) => (
        <span key={i} className="seek-marker-note">{note}</span>
      ))}
    </div>
  );
}
