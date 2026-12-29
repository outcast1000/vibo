import type { LoadingPlay } from "../hooks/useQueue";
import { LoadingElapsed } from "./LoadingPlay";
import { memo, useCallback, useMemo, useRef, useState, useEffect, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { usePlaybackPosition } from "../playback/positionStore";
import type { QueueTrack, SearchAllResults, SearchResultItem, ResolvedSource } from "../types";
import type { SearchLikeHandlers } from "../utils/searchLikes";
import {
  cycleRestingSize, isAlwaysExpanded, MINI_RESTING_SIZE_LABELS, MINI_WIDTH_SIZE_LABELS,
  type MiniRestingSize, type MiniWidthSize,
} from "../hooks/useMiniMode";
import { formatDuration } from "../utils";
import type { EqControls } from "./EqButton";
import type { BitPerfectControl } from "./BitPerfectButton";
import { AudioOptionsGroup } from "./AudioOptions";
import type { PlayerBarPins } from "../utils/playerBarPins";
import { BIT_PERFECT_VOLUME_REASON } from "../utils/bitPerfect";
import type { EqClipProtection, EqMode } from "../eqPresets";
import { SeekLadder, SeekHoverBubble, SeekMarkers, seekHoverAt, hasFilmstrip, type SeekHover } from "./SeekSurface";
import { StationTimelineBubble, useStationHover, type StationEarlierMenu, type StationSongLike, type StationSongMenu } from "./StationTimeline";
import type { SeekMarker } from "../utils/seekMarkers";
import { TransportButtons, VolumeControl } from "./TransportControls";
import { BufferingChip } from "./BufferingChip";
import { bufferedFraction } from "../playback/bufferState";
import { usePlaybackBuffer } from "../playback/bufferStore";
import type { Storyboard } from "../utils/storyboard";
import { LikeDislikeButtons } from "./LikeDislikeButtons";
import { IconHeartFilled } from "./Icons";
import { SpinningDisc } from "./SpinningDisc";
import { TrackArtFallback } from "./TrackArtFallback";
import { MiniSearchPanel } from "./MiniSearchPanel";
import { NowPlayingInfoCycler, MarqueeText, initialCycleState, type MarqueePlan } from "./NowPlayingInfoCycler";
import type { NowPlayingInfoResolved } from "../hooks/useNowPlayingInfo";
import { compactName } from "../utils/compactTitle";
import { liveSecondLine, liveStationLines } from "../utils/liveStream";
import { LiveSubtitle } from "./LiveSubtitle";
import { SourceIndicator } from "./SourceIndicator";
import "./NowPlayingBar.css";
import { useTrackLike } from "../contexts/TrackLikeContext";
import { quantizeFraction } from "../utils/seekRepaint";
import type { WaveformPeaks } from "../waveform/types";

const mod = navigator.platform.includes("Mac") ? "\u2318" : "Ctrl+";
const isMac = navigator.platform.includes("Mac");

/** Album art that preloads the next image and crossfades it in once decoded, so
 *  a track change never flashes a blank frame while the new art is still
 *  loading. Keying the <img> on the *loaded* src (not the requested one) means
 *  the CSS `art-in` fade only runs against an already-decoded, cached image.
 *  A src that fails to load shows `fallback` (the placeholder) instead of a
 *  broken image — a plugin can hand over an `image_url` whose file is gone. */
export function CrossfadeArt({ src, className, fallback }: { src: string | undefined; className: string; fallback: ReactNode }) {
  const [loaded, setLoaded] = useState(src);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!src || src === loaded) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => { if (!cancelled) setLoaded(src); };
    // Swap anyway so a broken url doesn't freeze the old art — onto the fallback.
    img.onerror = () => { if (!cancelled) { setFailed(src); setLoaded(src); } };
    img.src = src;
    return () => { cancelled = true; };
  }, [src, loaded]);
  if (!loaded || failed === loaded) return <>{fallback}</>;
  return <img className={className} key={loaded} src={loaded} alt="" onError={() => setFailed(loaded)} />;
}

// The mini progress line is at most 550 CSS px wide (the large mini width), and
// the mini zoom can scale that past 1:1 on screen — 2560 steps keeps a step
// under a device pixel either way, so its transform (behind the mini bar's
// backdrop-filter) changes only when the line visibly grows.
const MINI_PROGRESS_STEPS = 2560;

// What a mousedown / double-click on the mini player leaves alone instead of
// dragging the window (or leaving mini mode): its buttons, and the artist /
// album links on the info line — on macOS the drag starts on mousedown, so a
// link would otherwise never see its click.
const MINI_NO_DRAG = "button, .now-link";

function SlideText({ text, className }: { text: string; className?: string }) {
  const [key, setKey] = useState(0);
  const prevRef = useRef(text);

  useEffect(() => {
    if (text !== prevRef.current) {
      prevRef.current = text;
      setKey(k => k + 1);
    }
  }, [text]);

  return (
    <span key={key} className={`${className ?? ""} slide-text-enter`}>
      {text}
    </span>
  );
}

interface NowPlayingBarProps {
  waveformPeaks: WaveformPeaks | null;
  /** Seek-preview tiles for the current video track; null for audio. */
  storyboard: Storyboard | null;
  /** Plugin ticks on the playing track's seek bar (`api.playback.setMarkers`). */
  seekMarkers?: readonly SeekMarker[];
  currentTrack: QueueTrack | null;
  playing: boolean;
  durationSecs: number;
  scrobbled: boolean;
  /** A live station's stream title — App's remembered `streamTitle`, not
   *  the engine's raw one. Read only through `liveStationLines`. */
  icyTitle?: string | null;
  /** A live station is reconnecting after a drop (usePlayback). */
  liveReconnecting?: boolean;
  /** The song the heart rates: the current track, or for a live station the
   *  song on the air — null while it names none, and then there is no heart. */
  likeTrack: QueueTrack | null;
  trackRank: number | null;
  volume: number;
  muted: boolean;
  /** Ready-to-use <img src> for the playing track (App resolves it at render). */
  artSrc: string | null;
  miniMode: boolean;
  miniExpanded: boolean;
  miniRestingSize: MiniRestingSize;
  /** Long title/info lines scroll back and forth when true and truncate when
   *  false (the default), in the full bar and the mini player alike. */
  titleScroll: boolean;
  miniWidthSize: MiniWidthSize;
  onCancelCollapseTimer: () => void;
  onBeginMiniDrag?: () => void;
  onCycleRestingSize: () => void;
  onCycleMiniWidth: () => void;
  onToggleMiniMode: () => void;
  onClose: () => void;
  onPause: () => void;
  onStop: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (secs: number) => void;
  onVolume: (level: number) => void;
  onMute: () => void;
  /** Enter fullscreen for whatever is playing. App dispatches by track kind
      (video → its own path, audio → the overlay), the same callback Cmd/Ctrl+F
      uses — the bar does not decide which surface answers. */
  onToggleFullscreen: () => void;
  /** False when nothing is playing; the button is disabled rather than hidden so
      the right end of the bar doesn't reflow as the queue drains. */
  canFullscreen: boolean;
  eqEnabled: boolean;
  eqMode: EqMode;
  eqPreset: string;
  eqGains: number[];
  eqPreGainDb: number;
  eqBassDb: number;
  eqTrebleDb: number;
  eqClipProtection: EqClipProtection;
  eqCustomPresets: { id: string; name: string; gains: number[] }[];
  onEqEnabledChange: (v: boolean) => void;
  onEqModeChange: (mode: EqMode) => void;
  onEqPresetChange: (id: string) => void;
  onEqGainChange: (bandIndex: number, gainDb: number) => void;
  onEqPreGainChange: (db: number) => void;
  onEqBassChange: (db: number) => void;
  onEqTrebleChange: (db: number) => void;
  onEqClipProtectionChange: (v: EqClipProtection) => void;
  onEqResetAll: () => void;
  onEqSaveAs: () => void;
  eqShowBarControl: boolean;
  onEqShowBarControlChange: (v: boolean) => void;
  onToggleLike: () => void;
  onToggleDislike?: () => void;
  likeDisabled?: boolean;
  onTrackClick: (track: QueueTrack) => void;
  onNavigateToArtistByName?: (name: string) => void;
  onNavigateToAlbumByName?: (name: string, artistName?: string) => void;
  playbackError?: string | null;
  resolvedSource?: ResolvedSource | null;
  /** The source panel's Open folder (App → showTrackInFolder). */
  onShowSourceInFolder?: (path: string) => void;
  loadingTrack?: QueueTrack | null;
  /** A play still being built (useQueue). A switch shows a "Switching to…"
   *  chip with a cancel; with `playbackWaiting` the bar shows it's waiting. */
  loadingPlay?: LoadingPlay | null;
  /** The queue ran out and playback waits for the loading play. */
  playbackWaiting?: boolean;
  onCancelLoadingPlay?: () => void;
  onSkipError?: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  /** A song on a live station's timeline: open its menu. */
  onStationSongMenu?: StationSongMenu;
  /** A song on a live station's timeline: like or unlike it (its heart). */
  onStationSongLike?: StationSongLike;
  /** A live station: the menu of the titles that left its timeline. */
  onStationEarlierMenu?: StationEarlierMenu;
  nowPlayingInfo: NowPlayingInfoResolved[];
  /** Full bar: show the cycling info line in place of the static Artist · Album
   *  line (Settings → Playback → Now playing info → Show in player bar). */
  nowPlayingInfoInBar?: boolean;
  miniSearch?: {
    isOpen: boolean;
    query: string;
    results: SearchAllResults;
    items: SearchResultItem[];
    highlightedIndex: number;
    onQueryChange: (q: string) => void;
    onKeyDown: (e: React.KeyboardEvent) => void;
    onResultClick: (item: SearchResultItem, enqueue: boolean) => void;
    likeHandlers?: SearchLikeHandlers;
  };
  getAlbumImage?: (title: string, artistName?: string | null) => string | null;
  getArtistImage?: (name: string) => string | null;
  /** Bit-perfect toggle (native engine on macOS only — null hides it). While on
   *  it also suspends the EQ cluster and locks the volume slider. Memoized by App. */
  bitPerfect?: BitPerfectControl | null;
  /** Which advanced audio controls stay on the bar while off (utils/playerBarPins). */
  playerBarPins: PlayerBarPins;
  onPlayerBarPinsChange: (next: PlayerBarPins) => void;
}

// memo'd: the bar renders on every App state change otherwise (App is its
// parent and re-renders often — queue edits, modal opens, cache landings).
// App.tsx keeps every callback prop identity-stable via useStableCallbacks and
// the object props memoized, so this comparator only fails when data the bar
// actually renders has changed. The ~4 Hz position tick stays out of App state
// entirely (usePlaybackPosition below), so playback time keeps updating inside
// the memo boundary.
export const NowPlayingBar = memo(function NowPlayingBar({
  waveformPeaks,
  storyboard,
  seekMarkers,
  currentTrack, playing,
  durationSecs, scrobbled,
  icyTitle, liveReconnecting = false, likeTrack,
  trackRank,
  volume, muted,
  artSrc, miniMode, miniExpanded, miniRestingSize, titleScroll, miniWidthSize, onCancelCollapseTimer, onBeginMiniDrag, onCycleRestingSize, onCycleMiniWidth, onToggleMiniMode, onClose,
  onPause, onStop, onNext, onPrevious,
  onSeek, onVolume, onMute, onToggleFullscreen, canFullscreen,
  eqEnabled, eqMode, eqPreset, eqGains, eqPreGainDb, eqBassDb, eqTrebleDb, eqClipProtection, eqCustomPresets,
  onEqEnabledChange, onEqModeChange, onEqPresetChange, onEqGainChange, onEqPreGainChange, onEqBassChange, onEqTrebleChange, onEqClipProtectionChange, onEqResetAll, onEqSaveAs,
  eqShowBarControl, onEqShowBarControlChange,
  onToggleLike, onToggleDislike, likeDisabled, onTrackClick,
  onNavigateToArtistByName, onNavigateToAlbumByName,
  playbackError, resolvedSource, onShowSourceInFolder, loadingTrack, loadingPlay = null, playbackWaiting = false, onCancelLoadingPlay, onSkipError, bitPerfect = null, playerBarPins, onPlayerBarPinsChange,
  onContextMenu,
  onStationSongMenu,
  onStationSongLike,
  onStationEarlierMenu,
  nowPlayingInfo,
  nowPlayingInfoInBar,
  miniSearch,
  getAlbumImage,
  getArtistImage,
}: NowPlayingBarProps) {
  // Subscribed here (not passed from App) so the ~4 Hz position tick — and the
  // buffer readout, which moves 1-4×/sec while a stream fills — re-render only
  // this bar, not the whole tree.
  const positionSecs = usePlaybackPosition();
  const buffer = usePlaybackBuffer();
  const artPlaceholder = (
    <div className="now-art now-art-placeholder">
      <TrackArtFallback track={currentTrack ?? {}} size={24} />
    </div>
  );
  const miniArtPlaceholder = (
    <div className="now-mini-art now-mini-art-placeholder">
      <TrackArtFallback track={currentTrack ?? {}} size={18} />
    </div>
  );
  const bufferedPct = bufferedFraction(buffer?.bufferedToSecs ?? null, durationSecs);
  // A live station's two lines, the same on every surface (utils/liveStream.ts):
  // the song on the air over "Artist · Station", else the station over
  // "Live radio · <its text>" (muted) or "Live radio".
  const live = currentTrack?.is_live
    ? liveStationLines(currentTrack.title, likeTrack, icyTitle ?? null, liveReconnecting)
    : null;
  const displayTitle = live ? live.title : currentTrack?.title ?? "";
  // The title line restarts its scroll (and slides) when the song on the air changes.
  const titleKey = live ? `${currentTrack?.key}\n${live.title}` : currentTrack?.key;
  const waitingForPlay = playbackWaiting && loadingPlay !== null;
  const miniDragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const miniVolumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The heart beside the mini player's title reads the same store as the
  // like buttons, so the two can't disagree.
  const currentLiked = useTrackLike(likeTrack);
  const [showMiniVolume, setShowMiniVolume] = useState(false);
  // Cycle phase for the info line, shared by every cycler instance — the mini
  // player's compact (ultra) and expanded rows and the full bar. Each renders
  // its own instance, so the phase must live here or hover-expanding (or
  // toggling mini mode) would remount the cycler and replay the preview pass.
  const [infoCycleState, setInfoCycleState] = useState(initialCycleState);

  // Compact (ultra) row: when a preempting on-request item (a sung lyric line)
  // is too wide to share the line with the track title, the title yields.
  // `onPlan` (from the line's MarqueeText) starts the yield when the full line
  // overflows while a request is showing; `onDisplay` (from the cycler) ends it
  // as soon as a non-request item shows through — NOT on every content change:
  // lyric lines chain, and a per-line reset painted a frame of title + truncated
  // line before every long one (a visible flash). The yield is one-way per
  // burst, so it can't oscillate: hiding shrinks the line, and the next measure
  // (no overflow) takes no action. The title stays mounted and collapses via
  // CSS (`.mini-ultra-lead.is-yielded`) so the hand-off animates instead of
  // popping.
  const [ultraTitleYielded, setUltraTitleYielded] = useState(false);
  const ultraRequestRef = useRef(false);
  const handleUltraDisplay = useCallback((d: { sig: string; request: boolean }) => {
    ultraRequestRef.current = d.request;
    if (!d.request) setUltraTitleYielded(false);
  }, []);
  const handleUltraPlan = useCallback((plan: MarqueePlan | null) => {
    if (plan && ultraRequestRef.current) setUltraTitleYielded(true);
  }, []);
  // The compact row has room for one short line, so its title and artist /
  // album names drop "Remastered 2009", "(feat. X)", "[Deluxe Edition]"
  // (`compactName`). Display text only: the segments' `nav` keeps the full
  // names, the tooltip shows them, and the other surfaces are unchanged.
  const compactInfo = useMemo(() => nowPlayingInfo.map((item) => (
    item.segments.some((seg) => seg.nav)
      ? { ...item, segments: item.segments.map((seg) => (seg.nav ? { ...seg, text: compactName(seg.text) } : seg)) }
      : item
  )), [nowPlayingInfo]);
  // Scrub preview over the seek track: pct drives the waveform's ghost tint,
  // x positions the floating time bubble (px within .now-seek-wrap).
  const [seekHover, setSeekHover] = useState<SeekHover | null>(null);
  const seekWrapRef = useRef<HTMLDivElement>(null);
  const { hover: stationHover, onHover: onStationHover } = useStationHover(seekWrapRef);
  // Bundled for EqButton, which the fullscreen bar renders from the same shape.
  const eqControls: EqControls = {
    enabled: eqEnabled, mode: eqMode, preset: eqPreset, gains: eqGains,
    preGainDb: eqPreGainDb, bassDb: eqBassDb, trebleDb: eqTrebleDb,
    clipProtection: eqClipProtection,
    customPresets: eqCustomPresets,
    onEnabledChange: onEqEnabledChange, onModeChange: onEqModeChange,
    onPresetChange: onEqPresetChange, onGainChange: onEqGainChange,
    onPreGainChange: onEqPreGainChange, onBassChange: onEqBassChange,
    onTrebleChange: onEqTrebleChange, onClipProtectionChange: onEqClipProtectionChange,
    onResetAll: onEqResetAll, onSaveAs: onEqSaveAs,
    showBarControl: eqShowBarControl, onShowBarControlChange: onEqShowBarControlChange,
  };
  // Blur any focused element when entering mini mode so no button appears selected
  useEffect(() => {
    if (miniMode) (document.activeElement as HTMLElement)?.blur();
  }, [miniMode]);

  // Auto-skip on error in mini mode (5s)
  useEffect(() => {
    if (!miniMode || !playbackError || !onSkipError) return;
    const timer = setTimeout(onSkipError, 5000);
    return () => clearTimeout(timer);
  }, [miniMode, playbackError, onSkipError]);

  if (miniMode) {
    const handleDrag = isMac
      ? (e: React.MouseEvent) => {
          // macOS: the drag doesn't enter a modal loop, so dblclick fires normally.
          // Our own command, not startDragging: tao can hand AppKit an event whose
          // grab point isn't under the cursor, and the window jumped to put its
          // corner there (backend window_drag.rs).
          if ((e.target as HTMLElement).closest(MINI_NO_DRAG)) return;
          if (e.buttons === 1) {
            onBeginMiniDrag?.();
            invoke("start_window_drag").catch((err) => console.error("Failed to start the mini player drag:", err));
          }
        }
      : (e: React.MouseEvent) => {
          // Windows: delay startDragging so the OS modal drag loop doesn't swallow the second click
          if ((e.target as HTMLElement).closest(MINI_NO_DRAG)) return;
          if (e.buttons !== 1) return;
          e.preventDefault();
          if (e.detail === 2) {
            if (miniDragTimerRef.current) { clearTimeout(miniDragTimerRef.current); miniDragTimerRef.current = null; }
            onToggleMiniMode();
          } else {
            miniDragTimerRef.current = setTimeout(() => {
              miniDragTimerRef.current = null;
              onBeginMiniDrag?.();
              getCurrentWindow().startDragging();
            }, 100);
          }
        };
    const progress = durationSecs > 0 ? (positionSecs / durationSecs) * 100 : 0;
    // The "full" resting size shows every row permanently, so the layout follows
    // the resting size as well as the hover state — `miniExpanded` stays false
    // there because hover has nothing left to expand (see useMiniMode.ts).
    const showAllRows = miniExpanded || isAlwaysExpanded(miniRestingSize);
    return (
      <footer className={`now-playing now-playing-mini${showAllRows ? " mini-expanded" : ""}`} onMouseDown={handleDrag} onContextMenu={onContextMenu} onWheel={(e) => {
          e.preventDefault();
          onVolume(Math.min(1, Math.max(0, volume + (e.deltaY < 0 ? 0.05 : -0.05))));
          setShowMiniVolume(true);
          if (miniVolumeTimerRef.current) clearTimeout(miniVolumeTimerRef.current);
          miniVolumeTimerRef.current = setTimeout(() => setShowMiniVolume(false), 1000);
        }} onDoubleClick={isMac ? (e) => {
          if (!(e.target as HTMLElement).closest(MINI_NO_DRAG)) onToggleMiniMode();
        } : undefined}>
        {miniSearch?.isOpen && getAlbumImage && getArtistImage ? (
          <MiniSearchPanel
            query={miniSearch.query}
            onQueryChange={miniSearch.onQueryChange}
            results={miniSearch.results}
            items={miniSearch.items}
            highlightedIndex={miniSearch.highlightedIndex}
            onKeyDown={miniSearch.onKeyDown}
            onResultClick={miniSearch.onResultClick}
            getAlbumImage={getAlbumImage}
            getArtistImage={getArtistImage}
            likes={miniSearch.likeHandlers}
          />
        ) : (
          <>
        {showAllRows || miniRestingSize === "normal" ? (
          <div className="mini-compact-row">
            <div className="now-info">
              <div className="now-mini-art-wrapper">
                {artSrc ? (
                  <CrossfadeArt className="now-mini-art" src={artSrc} fallback={miniArtPlaceholder} />
                ) : miniArtPlaceholder}
              </div>
              <div className="now-mini-info-text">
                {playbackError ? (
                  <>
                    <span className="now-title now-mini-error">Playback failed</span>
                    <span className="now-artist">{currentTrack?.title || "Unknown"}</span>
                  </>
                ) : currentTrack ? (
                  <>
                    <span className="now-title" title={displayTitle}>
                      {currentLiked === 1 && <IconHeartFilled size={11} className="mini-ultra-heart" />}
                      {displayTitle}
                    </span>
                    {showMiniVolume ? (
                      <div className={`mini-volume-row${muted ? " is-muted" : ""}`}>
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3z"/>{!muted && volume > 0 && <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z"/>}{!muted && volume > 0.5 && <path d="M19 12c0 3.53-2.04 6.58-5 8.05v2.08c4.12-1.57 7-5.47 7-10.13s-2.88-8.56-7-10.13V3.95c2.96 1.47 5 4.52 5 8.05z"/>}</svg>
                        <div className="mini-volume-track">
                          <div className="mini-volume-fill" style={{ width: `${Math.round(volume * 100)}%` }} />
                        </div>
                        <span className="mini-volume-pct">{muted ? "muted" : `${Math.round(volume * 100)}%`}</span>
                      </div>
                    ) : live ? (
                      // A station's line is fixed: the items describe library
                      // tracks, and the song on the air is the only news.
                      <span className="now-artist" title={liveSecondLine(live)}>
                        <LiveSubtitle lines={live} linkClassName="now-link" onNavigateToArtistByName={onNavigateToArtistByName} />
                      </span>
                    ) : (
                      <NowPlayingInfoCycler
                        plain
                        marquee={titleScroll}
                        className="now-artist"
                        items={nowPlayingInfo}
                        sep=" · "
                        fallbackText={currentTrack.artist_name || "Unknown"}
                        cycleResetKey={currentTrack.key}
                        cycleState={infoCycleState}
                        onCycleState={setInfoCycleState}
                        onNavigateToArtistByName={onNavigateToArtistByName}
                        onNavigateToAlbumByName={onNavigateToAlbumByName}
                      />
                    )}
                  </>
                ) : loadingTrack ? (
                  <>
                    <span className="now-title"><SlideText text={loadingTrack.title} /></span>
                    <span className="now-artist">
                      <span className="now-resolving-trying">Loading...</span>
                    </span>
                  </>
                ) : (
                  <span className="now-title">No track playing</span>
                )}
              </div>
            </div>
            <div className="mini-right">
              <div className="now-controls">
                <button className="g-btn g-btn-md mini-play-btn" onClick={onPause} title="Play / Pause">
                  <span className="now-play-icon" key={playing ? "pause" : "play"}>
                    {playing
                      ? <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>
                      : <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>}
                  </span>
                </button>
                <button className="g-btn g-btn-sm" onClick={onNext} title="Next">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M16 6h2v12h-2zm-2 6L6 18V6z"/></svg>
                </button>
              </div>
            </div>
            {!showAllRows && <div className="mini-progress"><div className="mini-progress-fill" style={{ transform: `scaleX(${quantizeFraction(progress / 100, MINI_PROGRESS_STEPS)})` }} /></div>}
          </div>
        ) : (
          <div className="mini-ultra-row">
            {currentTrack && <SpinningDisc size={14} playing={playing} spin />}
            {playbackError ? (
              <span className="mini-ultra-title">Playback failed</span>
            ) : currentTrack ? (
              live ? (
                // A station: "Song — Artist" while a song is on the air, else
                // the station alone (no cycler — see the two-line row above).
                <MarqueeText className="mini-ultra-title" enabled={titleScroll} restartKey={titleKey} title={live.artistName ? `${live.title} — ${live.artistName}` : live.title}>
                  <span className="mini-ultra-lead">
                    <span className="mini-ultra-lead-inner">
                      {currentLiked === 1 && <IconHeartFilled size={11} className="mini-ultra-heart" />}
                      <span className="mini-ultra-track">{compactName(live.title)}</span>
                      {live.artistName && <span className="mini-ultra-sep">—</span>}
                    </span>
                  </span>
                  {live.artistName && <span className="mini-ultra-artist">{compactName(live.artistName)}</span>}
                </MarqueeText>
              ) : (
              <MarqueeText className="mini-ultra-title" enabled={titleScroll} restartKey={currentTrack.key} onPlan={handleUltraPlan} title={currentTrack.artist_name ? `${currentTrack.title} — ${currentTrack.artist_name}` : currentTrack.title}>
                <span className={`mini-ultra-lead${ultraTitleYielded ? " is-yielded" : ""}`}>
                  <span className="mini-ultra-lead-inner">
                    {currentLiked === 1 && <IconHeartFilled size={11} className="mini-ultra-heart" />}
                    <span className="mini-ultra-track">{compactName(currentTrack.title)}</span>
                    <span className="mini-ultra-sep">—</span>
                  </span>
                </span>
                <NowPlayingInfoCycler plain className="mini-ultra-artist" items={compactInfo} sep=" · " fallbackText={currentTrack.artist_name ? compactName(currentTrack.artist_name) : "Unknown"} cycleResetKey={currentTrack.key} cycleState={infoCycleState} onCycleState={setInfoCycleState} onDisplay={handleUltraDisplay} />
              </MarqueeText>
              )
            ) : loadingTrack ? (
              <span className="mini-ultra-title">{`Loading ${loadingTrack.title}…`}</span>
            ) : (
              <span className="mini-ultra-title">No track playing</span>
            )}
            <div className="mini-progress"><div className="mini-progress-fill" style={{ transform: `scaleX(${quantizeFraction(progress / 100, MINI_PROGRESS_STEPS)})` }} /></div>
          </div>
        )}
        {showAllRows && (
          <>
            <div className="mini-seek-row" onMouseDown={(e) => e.stopPropagation()}>
              <span className="mini-seek-time">{formatDuration(positionSecs)}</span>
              <div className="mini-seek-track" onClick={(e) => {
                if (!durationSecs) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                onSeek(pct * durationSecs);
              }}>
                <div className="mini-seek-fill" style={{ width: `${progress}%` }} />
              </div>
              <span className="mini-seek-time mini-seek-total">{currentTrack?.is_live ? "Live" : formatDuration(durationSecs)}</span>
            </div>
            <div className="mini-extra-row">
              <div className="mini-extra-left">
                {likeTrack && (
                  <LikeDislikeButtons
                    track={likeTrack}
                    onToggleLike={onToggleLike}
                    onToggleDislike={onToggleDislike}
                    disabled={likeDisabled}
                    variant="glass"
                    size={12}
                  />
                )}
              </div>
              <div className="mini-extra-right">
                <button className="g-btn g-btn-sm" onClick={onPrevious} title="Previous">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
                </button>
                <button
                  className="g-btn g-btn-sm"
                  onClick={onCycleMiniWidth}
                  title={`Width: ${MINI_WIDTH_SIZE_LABELS[miniWidthSize]}`}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8l4 4-4 4"/><path d="M6 8l-4 4 4 4"/><line x1="2" y1="12" x2="22" y2="12"/></svg>
                </button>
                <button
                  className="g-btn g-btn-rect mini-resting-size-btn"
                  onClick={onCycleRestingSize}
                  title={`Switch to ${MINI_RESTING_SIZE_LABELS[cycleRestingSize(miniRestingSize)].toLowerCase()}`}
                >
                  {/* Three stacked bars, one per size, tallest first: the lit one
                      is the current resting height. */}
                  <svg width="12" height="10" viewBox="0 0 24 16" fill="none">
                    <rect x="2" y="1" width="20" height="6" rx="1.5" fill="currentColor" opacity={miniRestingSize === "full" ? 1 : 0.25} />
                    <rect x="2" y="9" width="20" height="3" rx="1.5" fill="currentColor" opacity={miniRestingSize === "normal" ? 1 : 0.25} />
                    <rect x="5" y="14" width="14" height="1.5" rx="0.75" fill="currentColor" opacity={miniRestingSize === "compact" ? 1 : 0.25} />
                  </svg>
                  <span className="mini-resting-size-label">{MINI_RESTING_SIZE_LABELS[miniRestingSize]}</span>
                </button>
                <button className="g-btn mini-expand-btn" onClick={() => { onCancelCollapseTimer(); onToggleMiniMode(); }} title="Exit mini mode">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="2" width="8" height="8" rx="1"/><rect x="14" y="14" width="8" height="8" rx="1"/></svg>
                </button>
                <button className="g-btn mini-close-btn" onClick={() => { onCancelCollapseTimer(); onClose(); }} title="Close">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
            </div>
          </>
        )}
          </>
        )}
      </footer>
    );
  }

  return (
    // Right-click: the same menu as the mini player's, minus its mini-only rows
    // (App's npBar.onContextMenu, which leaves portalled popovers and text
    // fields to the text menu).
    <footer className="now-playing" onContextMenu={onContextMenu}>
      {/* `has-filmstrip` lets the bar expand on hover (see the CSS) — only worth it
          when the frames ARE the seek surface. */}
      <div
        className={`now-seek-wrap${hasFilmstrip(storyboard, durationSecs) ? " has-filmstrip" : ""}`}
        ref={seekWrapRef}
      >
        <div className="now-seek-bar">
          <span className="now-seek-time now-seek-elapsed">{formatDuration(positionSecs)}</span>
          {/* The waveform lives in its own middle track that flexes between the two
              time labels; the seek math maps against THIS wrapper (not the full bar)
              so the click position still lines up with the visible waveform. */}
          <div
            className="now-seek-track"
            onClick={(e) => {
              if (!durationSecs) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const pct = (e.clientX - rect.left) / rect.width;
              onSeek(pct * durationSecs);
            }}
            onMouseMove={(e) => {
              if (!durationSecs) return;
              setSeekHover(seekHoverAt(e, seekWrapRef.current));
            }}
            onMouseLeave={() => setSeekHover(null)}
          >
            {/* Video never has a waveform (useWaveform bails on it), so where a
                storyboard exists the frames themselves are the seek surface.
                Shared with the fullscreen bar — see SeekLadder. */}
            <SeekLadder
              storyboard={storyboard}
              waveformPeaks={waveformPeaks}
              positionSecs={positionSecs}
              durationSecs={durationSecs}
              hoverPct={seekHover?.pct ?? null}
              bufferedPct={bufferedPct}
              live={!!currentTrack?.is_live}
              onStationSongMenu={onStationSongMenu}
              onStationSongLike={onStationSongLike}
              onStationEarlierMenu={onStationEarlierMenu}
              onStationHover={onStationHover}
            />
            <SeekMarkers markers={seekMarkers} durationSecs={durationSecs} />
            <BufferingChip buffer={buffer} />
            {/* Waiting for a loading play: the bar sweeps instead of sitting
                full on the song that just ended. */}
            {waitingForPlay && (
              <span className="now-seek-waiting" aria-hidden="true">
                <span className="now-seek-waiting-fill ds-motion-essential" />
              </span>
            )}
          </div>
          <span className="now-seek-time now-seek-total">
            {currentTrack?.is_live ? "Live" : formatDuration(durationSecs)}
            {scrobbled && <span className="now-scrobbled" title="Scrobbled">{"\u2713"}</span>}
          </span>
        </div>
        <StationTimelineBubble hover={stationHover} className="now-seek-bubble" />
        <SeekHoverBubble
          hover={seekHover}
          storyboard={storyboard}
          positionSecs={positionSecs}
          durationSecs={durationSecs}
          markers={seekMarkers}
          className="now-seek-bubble"
          deltaClassName="now-seek-bubble-delta"
        />
      </div>
      <div className="now-main">
        <div className={`now-info${waitingForPlay ? " now-info--waiting" : ""}`}>
          <div className={`now-art-wrapper${playing ? " playing" : ""}`}>
            {artSrc ? (
              <CrossfadeArt className="now-art" src={artSrc} fallback={artPlaceholder} />
            ) : artPlaceholder}
          </div>
          <div className="now-like-col">
            {likeTrack && (
              <LikeDislikeButtons
                track={likeTrack}
                onToggleLike={onToggleLike}
                onToggleDislike={onToggleDislike}
                disabled={likeDisabled}
                variant="glass"
                size={13}
                showKeyboardHint={`(${mod}L)`}
              />
            )}
          </div>
          <div className="now-info-text">
            {currentTrack ? (
              <>
                <span className="now-title-row">
                  <MarqueeText
                    className="now-title now-link"
                    enabled={titleScroll}
                    restartKey={titleKey}
                    onClick={() => onTrackClick(currentTrack)}
                    title={displayTitle}
                  >
                    <SlideText text={displayTitle} />
                    {trackRank != null && trackRank <= 100 && <span className="now-rank-badge" title={`Track rank #${trackRank}`}>#{trackRank}</span>}
                  </MarqueeText>
                </span>
                {waitingForPlay && loadingPlay ? (
                <span className="now-subtitle now-subtitle--waiting" role="status">
                  <span className="queue-item-resolving-icon ds-motion-essential" />
                  <span className="now-artist-album">Up next: loading {loadingPlay.name}…</span>
                </span>
                ) : (
                <span className="now-subtitle">
                  <SourceIndicator track={currentTrack} resolvedSource={resolvedSource ?? null} onShowInFolder={onShowSourceInFolder} />
                  {/* The cycling Now Playing info line (the same items as the mini
                      player), or — with "Show in player bar" off, or nothing
                      enabled resolving for this track — a static, clickable
                      Artist · Album line. A live station has its own fixed line
                      (`liveStationLines`): "Artist · Station" under a song,
                      "Live radio · <text>" (muted) or "Live radio" otherwise.
                      A plain web stream not flagged live still shows its
                      stream title here, as it always did. */}
                  {live ? (
                    <span className="now-artist-album" title={liveSecondLine(live)}>
                      <LiveSubtitle
                        key={liveSecondLine(live)}
                        className="slide-text-enter"
                        lines={live}
                        linkClassName="now-link"
                        onNavigateToArtistByName={onNavigateToArtistByName}
                      />
                    </span>
                  ) : icyTitle ? (
                    <span className="now-artist-album" title={icyTitle}>
                      <span className="slide-text-enter" key={icyTitle}>{icyTitle}</span>
                    </span>
                  ) : nowPlayingInfoInBar && nowPlayingInfo.length > 0 ? (
                    <NowPlayingInfoCycler
                      plain
                      marquee={titleScroll}
                      className="now-artist-album"
                      items={nowPlayingInfo}
                      sep=" · "
                      fallbackText={currentTrack.artist_name || "Unknown"}
                      cycleResetKey={currentTrack.key}
                      cycleState={infoCycleState}
                      onCycleState={setInfoCycleState}
                      onNavigateToArtistByName={onNavigateToArtistByName}
                      onNavigateToAlbumByName={onNavigateToAlbumByName}
                    />
                  ) : (
                  <span className="now-artist-album">
                    {currentTrack.artist_name ? (
                      <span
                        className="now-link"
                        onClick={() => onNavigateToArtistByName?.(currentTrack.artist_name!)}
                      >{currentTrack.artist_name}</span>
                    ) : (
                      <span>Unknown</span>
                    )}
                    {currentTrack.album_title && (
                      <>
                        <span className="now-sep"> · </span>
                        <span
                          className="now-link"
                          onClick={() => onNavigateToAlbumByName?.(currentTrack.album_title!, currentTrack.album_artist_name ?? currentTrack.artist_name ?? undefined)}
                        >{currentTrack.album_title}</span>
                      </>
                    )}
                  </span>
                  )}
                </span>
                )}
              </>
            ) : loadingTrack ? (
              <>
                <span className="now-title"><SlideText text={loadingTrack.title} /></span>
                <span className="now-subtitle">
                  <span className="now-resolving-trying">Loading...</span>
                </span>
              </>
            ) : (
              <span className="now-title">No track playing</span>
            )}
          </div>
        </div>
        <TransportButtons
          playing={playing}
          onPrevious={onPrevious}
          onPause={onPause}
          onNext={onNext}
          onStop={onStop}
          className="now-controls"
          waiting={waitingForPlay}
        />
      <div className="now-right">
        {/* A play whose first song isn't known yet: what's playing keeps
            playing until it lands. The queue panel's banner says the same. */}
        {loadingPlay?.mode === "switch" && (
          <span className="now-switch-chip" role="status" title={`Switching to ${loadingPlay.name} when it's ready`}>
            <span className="queue-item-resolving-icon ds-motion-essential" />
            <span className="now-switch-chip-text">Switching to {loadingPlay.name}</span>
            <LoadingElapsed since={loadingPlay.startedAt} className="now-switch-chip-elapsed" />
            <button
              className="now-switch-chip-cancel"
              onClick={onCancelLoadingPlay}
              title="Cancel"
              aria-label={`Cancel switching to ${loadingPlay.name}`}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M2 2l6 6M8 2l-6 6" /></svg>
            </button>
          </span>
        )}
        {/* Audio group: audio options (+ Bit-perfect / EQ while on or pinned) · mute · volume.
            Queue mode and auto-continue live in the queue panel header. */}
        <div className="now-group now-group--audio" role="group" aria-label="Audio controls">
          <AudioOptionsGroup
            eq={eqControls}
            bitPerfect={bitPerfect}
            pins={playerBarPins}
            onPinsChange={onPlayerBarPinsChange}
            remoteHost="bar"
          />
          <VolumeControl
            volume={volume}
            muted={muted}
            onVolume={onVolume}
            onMute={onMute}
            lockedReason={bitPerfect?.volumeLocked ? BIT_PERFECT_VOLUME_REASON : null}
            note={bitPerfect?.volumeNote ?? null}
            className="now-volume"
          />
        </div>

        {/* View group: fullscreen. Last on the right so the control sits in the
            same corner the fullscreen bar's Exit button occupies — one place to
            look, whichever bar is on screen. Enter-only: while fullscreen is up
            this bar is covered (the overlay and the video container both pin
            themselves over the grid), so the restore half of the toggle lives on
            FullscreenControls. */}
        <div className="now-group now-group--view" role="group" aria-label="View controls">
          <button
            className="g-btn g-btn-sm"
            onClick={onToggleFullscreen}
            disabled={!canFullscreen}
            title={canFullscreen ? `Fullscreen (${mod}F)` : "Fullscreen (nothing playing)"}
            aria-label="Enter fullscreen"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 3 21 3 21 9" />
              <polyline points="9 21 3 21 3 15" />
              <line x1="21" y1="3" x2="14" y2="10" />
              <line x1="3" y1="21" x2="10" y2="14" />
            </svg>
          </button>
        </div>
      </div>
      </div>
    </footer>
  );
});
