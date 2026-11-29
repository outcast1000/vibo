import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useLatestRef } from "../hooks/useLatestRef";
import {
  DEFAULT_DOUBLE_CLICK_MS,
  isSecondClick,
  movedPastSlop,
  type CaptionDoubleClickSettings,
  type CaptionPress,
} from "../utils/captionClicks";
import { WindowControls } from "./WindowControls";
import { AppLogoMark } from "./AppLogoMark";
import { CentralSearchDropdown } from "./CentralSearchDropdown";
import type { ResyncProgress, ResyncComplete } from "../hooks/useEventListeners";
import type { PluginSearchSection } from "../utils/centralSearchPlugins";
import type { SearchLikeHandlers } from "../utils/searchLikes";
import type { SearchAllResults, SearchResultItem } from "../types";
import { fractionWidth, resyncFraction, resyncModeLabel, resyncShortText, resyncStatusText } from "../utils/resyncProgress";

/**
 * The caption bar's scan/sync progress. It sits inside the window's drag
 * region, which WebView2 on Windows backs with native child windows rebuilt —
 * on the main thread — whenever the region's shape changes. So nothing here
 * may move or resize an element: the bar is one fixed box whose fill is
 * *painted* (a gradient stop) and whose unknown-total state only pulses
 * opacity. A rotating spinner here reshaped the region every frame and froze
 * the app for as long as a slow scan ran.
 */
function SyncProgressBar({ fraction }: { fraction: number | null }) {
  return (
    <span
      className={`caption-sync-bar${fraction == null ? " caption-sync-bar--indeterminate ds-motion-essential" : ""}`}
      style={fraction == null ? undefined : ({ "--sync-progress": fractionWidth(fraction) } as React.CSSProperties)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={fraction == null ? undefined : Math.round(fraction * 100)}
    />
  );
}

const isMac = navigator.platform.includes("Mac");

/** A press on a caption drag-region element itself — the rule Tauri applies to a bare attribute. */
function isCaptionRegionTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const attr = target.getAttribute("data-tauri-drag-region");
  return attr !== null && attr !== "false" && target.closest(".search-bar") !== null;
}

function startWindowDrag(): Promise<void> {
  return invoke<void>("start_window_drag").catch((err) => console.error("Failed to start the window drag:", err));
}

/**
 * macOS: the caption bar's drag and double click both bypass Tauri's built-in
 * `data-tauri-drag-region` handler (stopping propagation keeps the press from
 * its document listener).
 *
 * Drag: our own `start_window_drag`. Tauri's ends in tao's `drag_window`,
 * which hands AppKit whatever event is current when the IPC call lands; after
 * a click on an unfocused window that is often not the mouse-down, and the
 * window jumped (backend window_drag.rs).
 *
 * Double click: counted here (`utils/captionClicks.ts`), with the user's own
 * double-click speed. The first click's drag runs AppKit's drag loop, which
 * keeps that click's mouse-up from the webview, so the second click's `detail`
 * isn't reliably 2 — Tauri's handler relied on it, and double-click zoom
 * stopped working. Like AppKit, the second press acts on its mouse-up and only
 * if the pointer stayed put; moving it drags the window instead. The action is
 * the system's title-bar setting (`caption_double_click_settings`), carried
 * out here so Minimize honours "minimize to mini player" like the traffic
 * light. Ignored in fullscreen, as AppKit does.
 */
function useMacCaptionClicks(minimizeToMiniPlayer: boolean, onMinimizeToMini: () => void) {
  const minimizeRef = useLatestRef({ minimizeToMiniPlayer, onMinimizeToMini });
  const intervalRef = useRef(DEFAULT_DOUBLE_CLICK_MS);
  /** The last single click, if it may still be the first half of a double. */
  const lastRef = useRef<CaptionPress | null>(null);
  /** Tears down a second press still waiting for its mouse-up. */
  const pendingRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isMac) return;
    invoke<CaptionDoubleClickSettings>("caption_double_click_settings")
      .then((s) => { intervalRef.current = s.intervalMs; })
      .catch((err) => console.error("Failed to read the double-click settings:", err));
    // Any other press, or leaving the window, ends a half-made double click.
    const onAnyDown = (e: MouseEvent) => {
      if (!isCaptionRegionTarget(e.target)) lastRef.current = null;
    };
    const onBlur = () => {
      lastRef.current = null;
      pendingRef.current?.();
    };
    document.addEventListener("mousedown", onAnyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", onAnyDown, true);
      window.removeEventListener("blur", onBlur);
      pendingRef.current?.();
    };
  }, []);

  const runDoubleClick = useCallback(async () => {
    try {
      const settings = await invoke<CaptionDoubleClickSettings>("caption_double_click_settings");
      intervalRef.current = settings.intervalMs;
      const win = getCurrentWindow();
      if (settings.action === "none" || (await win.isFullscreen())) return;
      if (settings.action === "minimize") {
        const { minimizeToMiniPlayer: toMini, onMinimizeToMini: goMini } = minimizeRef.current;
        if (toMini) goMini();
        else await win.minimize();
      } else {
        await win.toggleMaximize();
      }
    } catch (err) {
      console.error("Failed to handle the caption double click:", err);
    }
  }, [minimizeRef]);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0 || !isCaptionRegionTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    pendingRef.current?.();
    const press: CaptionPress = { time: performance.now(), x: e.screenX, y: e.screenY };

    if (!isSecondClick(lastRef.current, press, intervalRef.current)) {
      lastRef.current = press;
      // The drag returns when it ends; from then on, measure from there.
      void startWindowDrag().then(() => {
        if (lastRef.current === press) lastRef.current = { ...press, time: performance.now() };
      });
      return;
    }

    lastRef.current = null;
    const onMove = (ev: MouseEvent) => {
      if (!movedPastSlop(press, { x: ev.screenX, y: ev.screenY })) return;
      cleanup();
      void startWindowDrag();
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      cleanup();
      void runDoubleClick();
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", onUp, true);
      pendingRef.current = null;
    };
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mouseup", onUp, true);
    pendingRef.current = cleanup;
  }, [runDoubleClick]);

  return isMac ? onMouseDown : undefined;
}

interface CaptionBarProps {
  centralSearch: {
    query: string;
    setQuery: (q: string) => void;
    results: SearchAllResults;
    items: SearchResultItem[];
    isOpen: boolean;
    highlightedIndex: number;
    handleKeyDown: (e: React.KeyboardEvent) => void;
    handleResultClick: (item: SearchResultItem) => void;
    close: () => void;
    pluginSections: PluginSearchSection[];
    likeHandlers?: SearchLikeHandlers;
  };
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  getAlbumImage: (title: string, artistName?: string | null) => string | null;
  getArtistImage: (name: string) => string | null;
  /** Passed through to the search dropdown's no-match state. */
  pluginViews: Array<{ pluginId: string; viewId: string; label: string }>;
  onOpenPluginView: (pluginId: string, viewId: string, query?: string) => void;
  onToggleMiniMode: () => void;
  minimizeToMiniPlayer: boolean;
  resyncProgress: ResyncProgress | null;
  resyncComplete: ResyncComplete | null;
  onNavigateToCollections: () => void;
  /** The notifications bell (`NotificationBell`), right of the spacer. */
  notificationBell?: React.ReactNode;
}

export function CaptionBar({
  centralSearch,
  searchInputRef,
  getAlbumImage,
  getArtistImage,
  pluginViews,
  onOpenPluginView,
  onToggleMiniMode,
  minimizeToMiniPlayer,
  resyncProgress,
  resyncComplete,
  onNavigateToCollections,
  notificationBell,
}: CaptionBarProps) {
  const onCaptionMouseDown = useMacCaptionClicks(minimizeToMiniPlayer, onToggleMiniMode);
  return (
    <div className="search-bar" data-tauri-drag-region onMouseDown={onCaptionMouseDown}>
      <WindowControls position="left" minimizeToMiniPlayer={minimizeToMiniPlayer} onMinimizeToMini={onToggleMiniMode} />
        <div className="caption-brand" data-tauri-drag-region>
          <AppLogoMark className="caption-brand-mark" />
          <span className="caption-brand-text">Vibo</span>
        </div>
        <CentralSearchDropdown
          query={centralSearch.query}
          onQueryChange={centralSearch.setQuery}
          results={centralSearch.results}
          items={centralSearch.items}
          isOpen={centralSearch.isOpen}
          highlightedIndex={centralSearch.highlightedIndex}
          onKeyDown={centralSearch.handleKeyDown}
          onResultClick={centralSearch.handleResultClick}
          onClose={centralSearch.close}
          inputRef={searchInputRef}
          getAlbumImage={getAlbumImage}
          getArtistImage={getArtistImage}
          pluginViews={pluginViews}
          onOpenPluginView={onOpenPluginView}
          pluginSections={centralSearch.pluginSections}
          likes={centralSearch.likeHandlers}
        />
        {(resyncProgress || resyncComplete) && (
          <button
            className={`caption-sync-indicator${resyncComplete?.error ? " caption-sync-error" : resyncComplete ? " caption-sync-done" : ""}`}
            onClick={(e) => { e.stopPropagation(); onNavigateToCollections(); }}
            title={resyncComplete?.error ? `Sync failed: ${resyncComplete.error}` : resyncProgress ? `${resyncProgress.collectionName} — ${resyncModeLabel(resyncProgress)}: ${resyncStatusText(resyncProgress)}` : "Sync complete"}
          >
            {resyncComplete?.error ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
            ) : resyncComplete ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12"/>
              </svg>
            ) : resyncProgress ? (
              <SyncProgressBar fraction={resyncFraction(resyncProgress)} />
            ) : null}
            <span className="caption-sync-text">
              {resyncComplete?.error
                ? "Sync failed"
                : resyncComplete
                ? "Sync complete"
                : resyncProgress
                ? `${resyncProgress.collectionName} · ${resyncModeLabel(resyncProgress)}`
                : null}
            </span>
            {!resyncComplete && resyncProgress && (
              <span className="caption-sync-step">{resyncShortText(resyncProgress)}</span>
            )}
          </button>
        )}
        <div className="caption-spacer" />
        {notificationBell}
        <button
          className="g-btn g-btn-rect"
          onClick={onToggleMiniMode}
          title="Mini Player"
        >
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="14" width="10" height="8" rx="1" />
            <path d="M12 8h8a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h2" />
          </svg>
          <span>Mini Player</span>
        </button>
        <WindowControls position="right" minimizeToMiniPlayer={minimizeToMiniPlayer} onMinimizeToMini={onToggleMiniMode} />
      </div>
  );
}
