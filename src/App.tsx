import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { onLyricsDraftClosed, parseLyricsDraft, putLyricsDraft } from "./utils/lyricsDrafts";
import { requestDetailTab } from "./utils/pendingDetailTab";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { exit } from "@tauri-apps/plugin-process";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyWindowFullscreen } from "./utils/windowFullscreen";
import { startRedaction, type RedactRule } from "./utils/showcaseRedact";
import { getCurrent as getDeepLinkCurrent } from "@tauri-apps/plugin-deep-link";
import { subscribe, combineUnlisten, safeUnlisten } from "./utils/tauriEvents";
import { isAuto, decideAutoRerunAfterSync } from "./utils/autoPlaylist";
import "./base.css";
import "./design-system.css";
import "./App.css";

import type { Track, QueueTrack, View, ViewMode, Collection, ResolvedTrackSource, Album, Artist, Tag, TrackSelection, OpenedMixtape } from "./types";
import { isVideoTrack, parseSubsonicUrl, trashLabel } from "./utils";
import { parseLrc, syncedLyricsFitMedia, lyricOffsetKey, clampLyricOffset, coerceLyricOffsets, shiftLrc } from "./utils/lyrics";
import { saveSongLyrics } from "./utils/localLyrics";
import type { InfoEntity } from "./types/informationTypes";

import { store } from "./store";
import { parseUrlScheme, mediaServerOf, hasVideoArtSource, MEDIA_SERVER_LABELS, type MediaServerKind, localTrackSource, trackToQueueTrack, isLocalTrack, effectiveLocalPath, pluginTrackToQueueTrack, trackRowToQueueTrack, trackSelection, queueTrackSelection, isPlayingSelection, isPlayingLibraryRow, withLibraryNames, indicesOfKeys } from "./queueEntry";
import { partitionTrackIds, buildDeleteConfirmPayload } from "./utils/deleteTracks";
import { resolveLibraryIds } from "./utils/resolveLibraryIds";
import { subscribeTrackEvents } from "./trackEvents";
import { track as trackTelemetry, setTelemetryEnabled as syncTelemetryEnabled, sourceClass, telemetryPath, trackScreen, pluginTelemetryTab, declaredTelemetryTabs } from "./telemetry";
import { contextToExportMetadata, contextFromMixtapeMetadata, playlistContextTitle } from "./mainPlaylist";
import { collectionAlert } from "./utils/collectionAlert";
import { displayedResyncProgress } from "./utils/resyncProgress";
import { type RecentPlaySession } from "./utils/recentPlays";
import { useLatestPlay, type LatestPlayDeps } from "./hooks/useLatestPlay";
import { resolveImageSrc, stripImageVersion } from "./utils/resolveImageUrl";
import { pickEntityImagePath, resolveTrackImage } from "./utils/trackImage";
import { buildTagSuggestionPool } from "./utils/tagSuggestions";
import { resolveShelfPlayAction, homeTrackRowMenu, type HomeTrackRowItem } from "./utils/homeShelfPlay";
import { builtinQualityOptions } from "./utils/builtinDownloadQualities";
import { buildPluginOverflowItems } from "./utils/heroOverflow";
import { applyReduceMotionAttr } from "./utils/reducedMotion";
import { parseProbeCommand, isProbeProfile, buildProbeDump, type ProbeCommand } from "./utils/probeControl";
import { parseAppLink, type AppLink } from "./utils/appLinks";
import { playableByName } from "./utils/externalTrack";
import { CONTINUITY_SOURCE, continuityContextName, continuityPlan, type ContinuitySession } from "./utils/continuity";
import type { NavigateTarget, UiAction, UiStateInput } from "./utils/uiControl";
import type { UiContext, UiContextEntity } from "./utils/uiContext";
import { useUiContext } from "./hooks/useUiContext";
import { isEqPanelOpen, setEqPanelOpen } from "./utils/uiRemote";
import { getHeroEffectModeSnapshot, setHeroEffectMode } from "./heroEffectMode";
import { type StreamResolver, createLibraryStreamResolver } from "./streamResolvers";
import { isLiveTrack, liveNowPlayingDisplay, liveQueueLine, parseStreamSong, playingSong, rememberStreamTitle, stationSongTrack, type RememberedStreamTitle, type StreamSong } from "./utils/liveStream";
import { followLiveWaveform, setLiveWaveformStation } from "./waveform/liveWaveform";
import { followStation, setStationTitle, stationHistoryReceiver } from "./utils/stationTimeline";
import { forgetStationLibrary } from "./utils/stationLibrary";
import { useStreamVerdicts } from "./utils/streamVerdicts";
import type { MenuAnchor } from "./components/StationTimeline";
import { BUILTIN_PRESETS, presetForGains } from "./eqPresets";
import { getTimingEntries, type TimingEntry } from "./startupTiming";
import { useRestoreSession } from "./startup/useRestoreSession";
import { restoreNonEmptyString, restoreOneOf, restoreQueueWidth, restoreSearchViewModes, restoreSidebarWidth, restoreStringList, type SearchViewModes } from "./startup/settingRestorers";
import PaneSplitter from "./components/PaneSplitter";
import { QUEUE_LIMITS, QUEUE_WIDTH_DEFAULT, SIDEBAR_LIMITS, SIDEBAR_WIDTH_DEFAULT } from "./utils/paneResize";

import { usePlayback, type PlaybackOutcomeHandlers } from "./hooks/usePlayback";
import { nativeEngine, type EngineCapabilities } from "./playback/nativeEngine";
import { useEngineComponent } from "./hooks/useEngineComponent";
import { getPlaybackPosition, subscribePlaybackPosition } from "./playback/positionStore";
import { useStreamResolution } from "./hooks/useStreamResolution";
import { useDownloadOrchestration } from "./hooks/useDownloadOrchestration";
import { BUILTIN_DIRECT_PROVIDER_ID, decideDownload } from "./utils/downloadPlan";
import { pluginDownloadModal, downloadModalProviderId, type PluginDownloadTrack } from "./utils/downloadModalState";
import { useQueue } from "./hooks/useQueue";
import type { PlaylistContext } from "./hooks/useQueue";
import { usePlayActions } from "./hooks/usePlayActions";
import type { BackfillPlay } from "./hooks/usePlayActions";
import * as queueOps from "./utils/queueOps";
import type { QueueOpsDeps } from "./utils/queueOps";
import type { TagOpsDeps } from "./utils/tagOps";
import { TagOpsProvider } from "./contexts/TagOpsContext";
import { TrackLikeStoreContext, useTrackLikeCopySync, useTrackLikeStoreSync } from "./contexts/TrackLikeContext";
import { TrackLikeStore, applyLikedCopies } from "./utils/trackLikeStore";
import { createCoalescedRefresh } from "./utils/coalescedRefresh";
import { useToasts } from "./hooks/useToasts";
import { useAssistantActivity } from "./hooks/useAssistantActivity";
import { AssistantActivityPill } from "./components/AssistantActivityPill";
import { NotificationBell } from "./components/NotificationBell";
import { NotificationsPanel } from "./components/NotificationsPanel";
import { useUserPlaylists } from "./hooks/useUserPlaylists";
import { toPlaylistTrackPayload } from "./utils/playlistPayload";
import { useProfileSwitch } from "./hooks/useProfileSwitch";
import ProfileSwitchOverlay from "./components/ProfileSwitchOverlay";
import { Toasts } from "./components/Toasts";
import { useLibrary } from "./hooks/useLibrary";
import { useEventListeners, type ResyncProgress } from "./hooks/useEventListeners";
import { useFileDrop, isMixtapePath } from "./hooks/useFileDrop";
import { useStationOpener } from "./hooks/useStationOpener";
import { useOpenedMediaFiles } from "./hooks/useOpenedMediaFiles";
import { droppedToQueueTrack, type DroppedTrack } from "./utils/droppedMedia";
import { useImageCache } from "./hooks/useImageCache";
import { useAutoContinue } from "./hooks/useAutoContinue";
import { usePasteImage } from "./hooks/usePasteImage";
import { useNavigationHistory, type NavState } from "./hooks/useNavigationHistory";
import { useAppUpdater, updateBadgeFor } from "./hooks/useAppUpdater";
import {
  resolveUpdateNotice,
  dismissNotice,
  updateAllOrder,
  type ToolUpdate,
  type UpdateNoticeDismissals,
} from "./utils/updateNotice";
import {
  announcedToolUpdates,
  coerceToolSightings,
  pickAutoUpdateOffer,
  recordToolSightings,
  type AutoInstallOutcome,
  type ToolUpdateSightings,
} from "./utils/toolAutoUpdate";
import { UpdateNoticeBanner } from "./components/UpdateNoticeBanner";
import {
  useMiniMode, cycleRestingSize, cycleMiniWidth,
  MINI_RESTING_SIZES, MINI_RESTING_SIZE_LABELS, MINI_WIDTH_SIZES, MINI_WIDTH_SIZE_LABELS,
} from "./hooks/useMiniMode";
import { useStableCallbacks } from "./hooks/useStableCallbacks";
import { usePersistedSetting, usePersistMirror, sameShape } from "./hooks/usePersistedSetting";
import { accountRows } from "./utils/pluginAccounts";
import { buildScrobblerList, coerceScrobbleSettings, coerceScrobblerStatuses, DEFAULT_SCROBBLE_SETTINGS, LOCAL_HISTORY_SCROBBLER, scrobbleDefaultsFromPlugins, scrobblerAccepts, settleScrobbleResult, withScrobblerStatus, type ScrobbleReport, type ScrobblerStatuses, type ScrobbleSettings } from "./utils/scrobblers";
import { coerceRadioOptions, DEFAULT_RADIO_OPTIONS, type RadioOptions } from "./utils/radioOptions";
import { DEFAULT_PLAYER_BAR_PINS, normalizePlayerBarPins, type PlayerBarPins } from "./utils/playerBarPins";
import { useUiZoom } from "./hooks/useUiZoom";
import { applyWebviewZoom, stepZoomPreset } from "./utils/zoom";
import { useVideoLayout } from "./hooks/useVideoLayout";
import { useWaveform } from "./hooks/useWaveform";
import type { WaveformPluginBridge } from "./waveform/pluginProvider";
import { LIBRARY_PREFETCH_LEAD_SECS, prefetchLeadSecs, prefetchStillWanted, type AutoContinuePluginBridge } from "./utils/autoContinue";
import { useStoryboard } from "./hooks/useStoryboard";
import { partialStoryboard } from "./utils/storyboard";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useOsMediaControls } from "./hooks/useOsMediaControls";
import { useInAppKeyboardShortcuts } from "./hooks/useInAppKeyboardShortcuts";
import { useSkins } from "./hooks/useSkins";
import { usePlugins, type PluginHostCallbacks } from "./hooks/usePlugins";
import { useNowPlayingInfo, migrateNowPlayingSelection, migrateNowPlayingPersistence, migrateNowPlayingOrder, type NowPlayingQueueInfo } from "./hooks/useNowPlayingInfo";
import { nextIndex } from "./queueNav";
import { useImageResolver } from "./hooks/useImageResolver";
import { useRetrieveModal, retrieveWantsSuggestions, type OpenInfoArgs, type RetrieveModalData } from "./hooks/useRetrieveModal";
import { RetrieveModal } from "./components/RetrieveModal";
import { useExtensions, type PermissionRequest } from "./hooks/useExtensions";
import { PluginPermissionPrompt } from "./components/PluginPermissionPrompt";
import { UnsignedProgramsWarning } from "./components/UnsignedProgramsWarning";
import { DependencyRunConfirm, OptionalPermissionsPrompt, ProgramInstallConfirm } from "./components/ProgramPrompts";
import { PluginInstallModal } from "./components/PluginInstallModal";
import { useAssistantInstall } from "./hooks/useAssistantInstall";

import { useLikeActions } from "./hooks/useLikeActions";
import { useControlApi } from "./hooks/useControlApi";
import { useCollectionActions } from "./hooks/useCollectionActions";
import { useContextMenuActions } from "./hooks/useContextMenuActions";
import type { PluginTrack, PluginBadge, PluginPlayContext, ReplaceTrackFileRequest, ReplaceTrackFileResult, RowMenuAction, StationAddress, TrackRowItem, PluginSidebarItem } from "./types/plugin";
import { ReplaceTrackFileModal } from "./components/ReplaceTrackFileModal";
import { isTrackBeingReplaced, type StagedReplacement } from "./utils/replaceTrackFile";
import { HOST_SEARCH_ACTION } from "./types/plugin";
import { useViewSearchState } from "./hooks/useViewSearchState";
import { useCentralSearch } from "./hooks/useCentralSearch";
import { useMiniSearch } from "./hooks/useMiniSearch";
import { VideoFrameQueueProvider, useVideoFrameQueue } from "./hooks/useVideoFrameQueueContext";
import { DetailViewProvider, type DetailViewActions, type DetailViewState } from "./contexts/DetailViewContext";
import { PluginSectionContext, type PluginSectionHost, type PluginTrackHandlers } from "./contexts/PluginSectionContext";
import { mergeSeekMarkers, type SeekMarker } from "./utils/seekMarkers";
import type { VideoFrameQueue } from "./videoFrameQueue";
import { CaptionBar } from "./components/CaptionBar";

import { Sidebar } from "./components/Sidebar";
import { NowPlayingBar } from "./components/NowPlayingBar";
import type { EqControls } from "./components/EqButton";
import { QueuePanel } from "./components/QueuePanel";
import { SettingsPanel } from "./components/SettingsPanel";
import ExtensionsView, { type ExtTab, type PluginViewMode } from "./components/ExtensionsView";
import { FullscreenControls } from "./components/FullscreenControls";
import { VideoAmbientOverlay } from "./components/VideoAmbientOverlay";
import { VideoSubtitles } from "./components/VideoSubtitles";
import { AddServerModal } from "./components/AddServerModal";
import { showNativeMenu, type MenuItemSpec } from "./nativeMenu";
import { showTextEditMenu } from "./utils/textEditMenu";
import { buildPluginNavMenuSpecs } from "./contextMenu/buildPluginNavMenuSpecs";
import { buildPluginMenuSpecs, splitSharedActions } from "./contextMenu/pluginMenuGroups";
import { imageProviderChoices, infoProviderChoices } from "./contextMenu/providerMenus";
import type { AlbumOfTrack, GetLyricsTrack, GetMenus } from "./contextMenu/buildContextMenuSpecs";
import { useGetMenuProviders } from "./hooks/useGetMenuProviders";
import { toPluginTarget } from "./types/contextMenu";
import { buildSongMenuSpecs } from "./contextMenu/songMenu";
import { buildStationMenuSpecs, stationWebsiteSpec } from "./contextMenu/stationMenu";
import { openPageUrl, stationWebsite } from "./utils/pageUrl";
import { describeSource } from "./components/SourceIndicator";
import { buildContextMenuSpecs } from "./contextMenu/buildContextMenuSpecs";
import { ArtistDetail } from "./components/ArtistDetail";
import { AlbumDetail } from "./components/AlbumDetail";
import { TagDetail } from "./components/TagDetail";
import { HistoryView } from "./components/HistoryView";
import { PlaylistsView } from "./components/PlaylistsView";
import { SavePlaylistModal } from "./components/SavePlaylistModal";
import { PlaylistPickerModal } from "./components/PlaylistPickerModal";
import { ConfirmModal } from "./components/ConfirmModal";
import { UninstallPluginConfirm } from "./components/UninstallPluginConfirm";
import { EditTrackMetadataModal, buildTrackInfoEntries, type TrackInfoEntry } from "./components/EditTrackMetadataModal";
import { CollectionsView } from "./components/CollectionsView";
import { EditCollectionModal } from "./components/EditCollectionModal";
import {
  DeleteTracksModal,
  BitPerfectConfirmModal,
  DeleteTagsModal,
  DeleteErrorModal,
  FolderErrorModal,
  RemoveCollectionModal,
  NavErrorModal,
  PluginLoadingModal,
  DeepLinkInstallModal,
  AddMusicSourceModal,
} from "./components/modals/ConfirmModals";
import { AlertModal } from "./components/AlertModal";
import { PluginViewRenderer } from "./components/PluginViewRenderer";
import { PluginViewHeader } from "./components/PluginViewHeader";
import { DevPluginBanner } from "./components/DevPluginBanner";
import { resolvePluginViewHeader } from "./utils/pluginViewHeader";
import { coerceSplitSizes, splitSizeKey, splitSizesForPlugin, withoutSplitSize, withSplitSize } from "./utils/pluginSplit";
import type { PluginSearchSeed } from "./components/pluginViews/pluginViews";
import { hostItemsNotShadowed } from "./components/pluginViews/pluginViews";
import { VisualizerSlot } from "./components/VisualizerSlot";
import { useNowPlayingPhotos } from "./hooks/useNowPlayingPhotos";
import { AudioFullscreen } from "./components/AudioFullscreen";
import {
  buildVisualizerMenuSpecs,
  DEFAULT_ARTWORK_OPTIONS,
  resolveArtworkOptions,
  resolveFullscreenSlot,
  resolveSlot,
  type ArtworkOptions,
  type StoredArtworkOptions,
  type VisualizerSlotSelection,
} from "./utils/visualizerSlots";
import type { PluginVisualizerPlacement } from "./types/pluginVisualizer";
import { TrackDetailView } from "./components/TrackDetailView";
import { DownloadModal } from "./components/DownloadModal";
import { OnboardingWizard } from "./components/OnboardingWizard";
import { onboardingDecision, normalizeProfile, type OnboardingProfile } from "./components/onboardingSteps";
import BulkEditModal, { type BulkEditResult } from "./components/BulkEditModal";
import PlaybackErrorModal from "./components/PlaybackErrorModal";
import PlaybackFailureModal from "./components/PlaybackFailureModal";
import PlaybackSourceModal from "./components/PlaybackSourceModal";
import { suggestPlaybackFallbacks } from "./utils/fallbackSuggestions";
import { suggestImageProviders, suggestInfoProviders, type ProviderSuggestion } from "./utils/providerSuggestions";
import { trackFailureReportLines, sourceNoteReportLines } from "./playback/trackFailures";
import { PromptModal } from "./components/PromptModal";
import { PublishSourceModal } from "./components/PublishSourceModal";
import { MixtapePreviewModal } from "./components/MixtapePreviewModal";
import { MixtapeExportModal } from "./components/MixtapeExportModal";
import type { ExportTrack } from "./components/MixtapeExportModal";

import { SearchView } from "./components/SearchView";
import { HomeView } from "./components/HomeView";
import { FreezeWhileHidden } from "./components/FreezeWhileHidden";
import { NowPlayingView } from "./components/NowPlayingView";
import { MusicQuizView } from "./components/MusicQuizView";
import { useLyrics } from "./hooks/useLyrics";
import { useNowPlayingAbout } from "./hooks/useNowPlayingAbout";
import { useCueSheet } from "./hooks/useCueSheet";
import type { ResolvedShelf } from "./hooks/useHome";
import { LATEST_PLAY_SHELF_ID } from "./hooks/useHome";
import type { HomeShelfItem } from "./types/plugin";
import { useDependencies } from "./hooks/useDependencies";
import { DependencyModal } from "./components/DependencyModal";
import { DefinitionConsentDialog, UnverifiedInstallConfirm } from "./components/DependencyPrompts";
import ReportProblemModal from "./components/ReportProblemModal";
import type { DiagnosticContext, DiagnosticSources } from "./utils/diagnosticReport";
import { recordAppError } from "./utils/errorLog";
import { classifyErrorKind, errorText } from "./utils/errorKind";
import { userUrlHost } from "./utils/userUrl";
import { homeCardOriginKey } from "./utils/homeCardOrigin";


import { useAssignRef, useLatestRef } from "./hooks/useLatestRef";
import { forgetFileSizes } from "./hooks/useFileSize";
import { useBitPerfect } from "./hooks/useBitPerfect";

/** One identity for "no markers", so the bars' memo doesn't see a new array. */
const NO_SEEK_MARKERS: SeekMarker[] = [];

function VideoFrameQueueRefBridge({ refOut }: { refOut: React.MutableRefObject<VideoFrameQueue | null> }) {
  const queue = useVideoFrameQueue();
  useAssignRef(refOut, queue);
  return null;
}

// Resolve a default cover from a track list when no playlist context / saved
// image supplies one (mixtape share, Save as Playlist): the first track's
// album image, then artist image, then any explicit per-track image_url.
// Mirrors the queue thumbnail chain (album -> artist), all name-based via the
// entity-image cache. Always returns a local filesystem path (or null) — the
// mixtape and playlist backends read the cover from disk, so a remote
// image_url is downloaded into playlist_images first.
async function resolveFirstAlbumCover(
  tracks: Array<{ album_title?: string | null; album_artist_name?: string | null; artist_name?: string | null; image_url?: string | null }>,
): Promise<string | null> {
  const first = tracks.find(t => t.album_title || t.artist_name || t.image_url);
  if (!first) return null;
  try {
    if (first.album_title) {
      const albumImg = await invoke<string | null>("get_entity_image", {
        kind: "album",
        name: first.album_title,
        artistName: first.album_artist_name ?? first.artist_name ?? null,
      });
      if (albumImg) return albumImg;
    }
    if (first.artist_name) {
      const artistImg = await invoke<string | null>("get_entity_image", {
        kind: "artist",
        name: first.artist_name,
        artistName: null,
      });
      if (artistImg) return artistImg;
    }
  } catch (err) {
    console.error("Failed to resolve default cover:", err);
  }
  const raw = stripImageVersion(first.image_url ?? null);
  if (!raw || raw.startsWith("data:")) return null;
  const local = raw.startsWith("file://") ? raw.substring(7) : raw;
  if (local.startsWith("http://") || local.startsWith("https://")) {
    try {
      return await invoke<string>("download_url_to_playlist_images", { url: local });
    } catch (err) {
      console.error("Failed to download first-track cover:", err);
      return null;
    }
  }
  return local;
}

/** Bit-perfect mode's device pinning and verification are CoreAudio-only for
 *  now (Windows WASAPI exclusive exists in the engine but isn't verified). */
const IS_MAC = navigator.platform.includes("Mac");
const IS_WINDOWS = navigator.platform.startsWith("Win");
/** How long the same deep link counts as a duplicate delivery, not a new click. */
const DEEP_LINK_REPEAT_MS = 3000;

/** The open detail page's subject, by name — the same resolution App's render
 *  uses to title each page. */
function resolveUiEntity(s: {
  view: View;
  selectedArtist: number | null;
  selectedAlbum: number | null;
  selectedTag: number | null;
  selectedTrack: TrackSelection | null;
  artists: Artist[];
  albums: Album[];
  tags: Tag[];
  fallbackTrackName: { name: string; artistName?: string; albumTitle?: string } | null;
  fallbackAlbumName: { name: string; artistName?: string } | null;
  fallbackArtistName: string | null;
  detailTrack: Track | null;
}): UiContextEntity | null {
  const { view, selectedArtist, selectedAlbum, selectedTag } = s;
  const track = s.selectedTrack !== null ? s.detailTrack : null;
  if (track) return { kind: "track", name: track.title, artistName: track.artist_name ?? null, albumTitle: track.album_title ?? null };
  if (s.fallbackTrackName) {
    const f = s.fallbackTrackName;
    return { kind: "track", name: f.name, artistName: f.artistName ?? null, albumTitle: f.albumTitle ?? null };
  }
  if (s.selectedTrack !== null) return null;
  if ((view === "albums" || view === "artists") && selectedAlbum !== null) {
    const album = s.albums.find((a) => a.id === selectedAlbum);
    return album ? { kind: "album", name: album.title, artistName: album.artist_name ?? null, albumTitle: null } : null;
  }
  if (view === "albums" && s.fallbackAlbumName) {
    return { kind: "album", name: s.fallbackAlbumName.name, artistName: s.fallbackAlbumName.artistName ?? null, albumTitle: null };
  }
  if (view === "artists") {
    const name = s.fallbackArtistName ?? s.artists.find((a) => a.id === selectedArtist)?.name;
    return name ? { kind: "artist", name, artistName: null, albumTitle: null } : null;
  }
  if (view === "tags" && selectedTag !== null) {
    const name = s.tags.find((t) => t.id === selectedTag)?.name;
    return name ? { kind: "tag", name, artistName: null, albumTitle: null } : null;
  }
  return null;
}


const restorePluginViewMode = restoreOneOf<PluginViewMode>(["cards", "list"]);

/** A panel open over the window that closes on Escape itself (marked
 *  `data-closes-on-escape`): fullscreen's Escape leaves the key to it. */
function escapeClosesPanel(): boolean {
  return document.querySelector("[data-closes-on-escape]") !== null;
}

function App() {
  const restoredRef = useRef(false);
  // Late-bound so the plugin playback bridge (built above playActions) can reach
  // the canonical backfill action. Resolves with the tracks actually appended.
  const playWithBackfillRef = useRef<(opts: BackfillPlay) => Promise<QueueTrack[]>>(() => Promise.resolve([]));
  const videoFrameQueueRef = useRef<VideoFrameQueue | null>(null);
  const [appRestoring, setAppRestoring] = useState(true);
  const [navError, setNavError] = useState<string | null>(null);
  const [showSavePlaylistModal, setShowSavePlaylistModal] = useState(false);
  const [savePlaylistDefaultCover, setSavePlaylistDefaultCover] = useState<string | null>(null);
  // Tracks staged for "Add to Playlist ▸ New playlist…" from a context-menu
  // selection. While set, the SavePlaylistModal saves these instead of the queue.
  const [playlistDraft, setPlaylistDraft] = useState<Array<Track | QueueTrack> | null>(null);
  // Duplicates held back by an "Add to Playlist" append, awaiting the user's
  // "add anyway" confirmation. `added` is how many unique tracks already landed.
  const [playlistDupConfirm, setPlaylistDupConfirm] = useState<{ playlistId: number; playlistName: string; duplicates: Array<Track | QueueTrack>; added: number } | null>(null);
  // Tracks staged for the searchable playlist picker ("All N playlists…" —
  // the long tail the capped native submenu can't list).
  const [playlistPicker, setPlaylistPicker] = useState<{ tracks: Array<Track | QueueTrack>; excludeId?: number } | null>(null);
  const [editQueueTrack, setEditQueueTrack] = useState<{ index: number; title: string; artist: string; album: string; info: TrackInfoEntry[] } | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [onboardingProfile, setOnboardingProfile] = useState<OnboardingProfile>("normal");
  const [pluginLoadingMessage, setPluginLoadingMessage] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const getScrollEl = useCallback(() => {
    const el = contentRef.current;
    if (!el) return null;
    return el.querySelector<HTMLElement>('.track-list, .entity-list, .entity-table, .entity-grid, .artist-detail, .album-detail, .history-view, .collections-view, .plugin-view, .settings-content-body');
  }, []);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // Set by applyNavState (back/forward) so the scroll-reset effect skips one run
  // and lets the nav restore set the saved scroll position instead.
  const suppressScrollResetRef = useRef(false);

  // Core hooks
  const peekNextRef = useRef<() => QueueTrack | null>(() => null);
  const prefetchNextRef = useRef<() => void>(() => {});
  const [crossfadeSecs, setCrossfadeSecs] = useState(3);
  const crossfadeSecsRef = useLatestRef(crossfadeSecs);
  // The mpv playback engine: whether libmpv loaded is probed once via
  // engine_capabilities (re-probed after a replacement-copy install). Nothing
  // plays without it.
  const [mpvCapable, setMpvCapable] = useState(false);
  const [mpvVideoCapable, setMpvVideoCapable] = useState(false);
  // Gates the see-through hole opaque until bounds have settled (this timer,
  // set in the bounds effect) — covers resize / enter-now-playing. The
  // className ANDs this with `playback.nativeVideoPresenting` (first frame
  // actually on screen) so a fresh start also stays opaque until mpv is
  // painting, not just until the settle timer elapses. See `.mpv-video-ready`.
  const [videoReady, setVideoReady] = useState(false);
  // The video container — the rect the engine's native video surface follows.
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const [audioExclusive, setAudioExclusive] = usePersistedSetting("audioExclusive", false, restoredRef);
  // Update channel: default stable-only; beta is an explicit opt-in.
  const [betaUpdates, setBetaUpdates] = usePersistedSetting("betaUpdates", false, restoredRef);
  // Anonymous usage telemetry: default on (opt-out). See telemetry.ts.
  const [telemetryEnabled, setTelemetryEnabled] = usePersistedSetting("telemetryEnabled", true, restoredRef);
  const useNativeEngineRef = useLatestRef(mpvCapable);
  const useNativeVideoRef = useLatestRef(mpvCapable && mpvVideoCapable);
  // Assigned to `() => handleNext("auto")` once handleNext exists below.
  const nativeEndedRef = useRef<() => void>(() => {});
  // Auto-skip surface for a playback failure on an auto-advanced track: toast +
  // advance. Assigned once handleNext exists below; null until then, which makes
  // usePlayback fall back to the error modal rather than skip with no feedback.
  const playbackAutoSkipRef = useRef<((track: QueueTrack, error: string) => void) | null>(null);
  // False only until the first probe answers. libmpv ships bundled in every
  // release, so `mpvCapable === false` means one of two very different things:
  // "we haven't looked yet" or "it's here and it wouldn't load". Settings says
  // something different for each, and the probe is raced against a 5s timeout
  // in the restore effect — long enough to render the wrong one.
  const [mpvProbed, setMpvProbed] = useState(false);
  const applyEngineCapabilities = useCallback((caps: EngineCapabilities) => {
    setMpvCapable(caps.mpv);
    setMpvVideoCapable(caps.video);
    setMpvProbed(true);
  }, []);
  // The probe itself is kicked off inside the restore effect below (in
  // parallel with the rest of restore, awaited right before appRestoring
  // flips false) — see the comment there for why.
  // Downloadable libmpv component (Settings > Playback); re-probes
  // capabilities after install so the engine unlocks live.
  const engineComponent = useEngineComponent(applyEngineCapabilities);
  // Settings → Playback → Scrobbling: which scrobblers (local history + plugins) record
  // audio and/or video plays (utils/scrobblers.ts).
  const [scrobbleSettings, setScrobbleSettings] = usePersistedSetting<ScrobbleSettings>("scrobbleSettings", DEFAULT_SCROBBLE_SETTINGS, restoredRef, { restore: (raw) => coerceScrobbleSettings(raw) });
  const scrobbleSettingsRef = useLatestRef(scrobbleSettings);
  // What happened to each scrobbler's last play — the line under its row.
  const [scrobblerStatuses, setScrobblerStatuses] = usePersistedSetting<ScrobblerStatuses>("scrobblerStatus", {}, restoredRef, { restore: coerceScrobblerStatuses });
  // Filled in below `plugins` (handleScrobble); usePlayback calls it when the
  // scrobble threshold is crossed, until some scrobbler is offered the play.
  const onScrobbleRef = useRef<(track: QueueTrack) => boolean>(() => false);
  // "Prefer video" is an advisory hint passed to every stream resolver in normal
  // order: a resolver that understands it (e.g. yt-dlp) returns a video stream
  // and flags the result `video`, which the host then routes to the theater;
  // resolvers that ignore it (Library, Subsonic, …) play whatever they normally
  // would. Read via a ref inside the resolver wrapper so it stays fresh.
  const preferVideoRef = useRef(false);
  const [preferVideoResolution, setPreferVideoResolution] = usePersistedSetting("preferVideoResolution", false, restoredRef);
  // Show synced lyrics as subtitles over video (persisted; default on). One
  // shared toggle drives all three video surfaces — the docked preview, the Now
  // Playing theater, and fullscreen. The store key stays the legacy
  // `videoLyricsOverlay` so existing saved preferences carry over.
  const [videoSubtitlesOn, setVideoSubtitlesOn] = usePersistedSetting("videoLyricsOverlay", true, restoredRef);
  // Artist / album pages: list the provider's tracks the library lacks ("Not
  // in library" rows). One switch for both pages, default on. Owned here and
  // restored once at startup, so a page never shows the default first.
  const [showMissingTracks, setShowMissingTracks] = usePersistedSetting("detailShowMissingTracks", true, restoredRef);
  // Plugin `split` view node widths the user dragged, `<pluginId>:<persistKey>`
  // → px (utils/pluginSplit.ts). Written once per drag, on release.
  const [pluginSplitSizes, setPluginSplitSizes] = usePersistedSetting<Record<string, number>>(
    "pluginSplitSizes", {}, restoredRef, { restore: coerceSplitSizes },
  );
  // Generate seek-preview storyboards for local videos (persisted; default on). Off
  // stops the ffmpeg pass — including one already running — and leaves already-cached
  // sheets and source-published ones (YouTube et al.) working, since neither costs
  // anything to produce. See dev-docs/specs/seek-preview-spec.md.
  const [videoStoryboards, setVideoStoryboards] = usePersistedSetting("videoStoryboards", true, restoredRef);
  const handleToggleSubtitles = useCallback(() => {
    setVideoSubtitlesOn((on) => !on); // persistence: usePersistedSetting
  }, []);
  const [loggingEnabled, setLoggingEnabled] = usePersistedSetting("loggingEnabled", false, restoredRef);
  // Localhost control API for AI assistants (Settings → "AI
  // control"). The flag is read again at startup in Rust (lib.rs) to start the
  // server before the webview exists; the handler below covers live toggles.
  const [controlApiEnabled, setControlApiEnabled] = usePersistedSetting("controlApiEnabled", false, restoredRef);
  const handleControlApiEnabledChange = useCallback(async (on: boolean) => {
    setControlApiEnabled(on);
    try {
      await invoke(on ? "control_api_start" : "control_api_stop");
    } catch (e) {
      console.error("Failed to toggle the control API:", e);
      setControlApiEnabled(!on); // the server state is the truth — revert
      throw e; // the Settings section shows the failure inline
    }
  }, [setControlApiEnabled]);
  const [minimizeToMiniPlayer, setMinimizeToMiniPlayer] = usePersistedSetting("minimizeToMiniPlayer", false, restoredRef);
  const [confirmTrashDelete, setConfirmTrashDelete] = usePersistedSetting("confirmTrashDelete", true, restoredRef);
  const [bitPerfectSkipConfirm, setBitPerfectSkipConfirm] = usePersistedSetting("bitPerfectSkipConfirm", false, restoredRef);
  // Split by media: a song opening Now Playing is about lyrics + art, a video
  // opening it is about watching large instead of in the dock — people want
  // them independently. The audio key keeps the original name (no migration).
  const [openNowPlayingOnPlay, setOpenNowPlayingOnPlay] = usePersistedSetting("openNowPlayingOnPlay", false, restoredRef);
  const [openNowPlayingOnVideoPlay, setOpenNowPlayingOnVideoPlay] = usePersistedSetting("openNowPlayingOnVideoPlay", false, restoredRef);
  // Settings → Playback → Radio: how a station is filled (utils/radioOptions.ts).
  const [radioOptions, setRadioOptions] = usePersistedSetting<RadioOptions>("radioOptions", DEFAULT_RADIO_OPTIONS, restoredRef, { restore: coerceRadioOptions });
  const [reduceMotion, setReduceMotion] = usePersistedSetting("reduceMotion", false, restoredRef);
  // Long titles in either bar scroll back and forth when on, and truncate when
  // off (the default — a marquee is a continuous animation for as long as the
  // title plays). Replaced the mini-only `miniTitleScroll`, which defaulted on.
  const [scrollLongTitles, setScrollLongTitles] = usePersistedSetting("scrollLongTitles", false, restoredRef);
  const [eqCustomPresets, setEqCustomPresets] = usePersistedSetting<{ id: string; name: string; gains: number[] }[]>("eqCustomPresets", [], restoredRef);
  const [eqShowBarControlSimple, setEqShowBarControlSimple] = usePersistedSetting("eqShowBarControlSimple", true, restoredRef);
  const [eqShowBarControlAdvanced, setEqShowBarControlAdvanced] = usePersistedSetting("eqShowBarControlAdvanced", false, restoredRef);
  const [eqSaveAsOpen, setEqSaveAsOpen] = useState(false);
  // Which of EQ / Bit-perfect stay on the playback bars while off
  // (utils/playerBarPins); edited from the Audio options menu and Settings.
  const [playerBarPins, setPlayerBarPins] = usePersistedSetting<PlayerBarPins>("playerBarPins", DEFAULT_PLAYER_BAR_PINS, restoredRef, { restore: normalizePlayerBarPins });
  const [debugLogging, setDebugLogging] = usePersistedSetting("debugLogging", false, restoredRef);
  const [debugMode, setDebugMode] = usePersistedSetting("debugMode", false, restoredRef);
  const [devPluginPath, setDevPluginPath] = usePersistedSetting<string | null>("devPluginPath", null, restoredRef, { restore: restoreNonEmptyString });
  const [lastDownloadDest, setLastDownloadDest] = useState<string | null>(null);
  const [mainPlaylistDir, setMainPlaylistDir] = useState<string | null>(null);
  useAssignRef(preferVideoRef, preferVideoResolution);
  const advanceIndexRef = useRef<() => void>(() => {});
  const resolveStreamByUriRef = useRef<(scheme: string, id: string, quality?: string | null, opts?: { externalAudio?: boolean }) => Promise<{ url: string; candidates?: import("./types/plugin").StreamCandidate[]; sourceUrl?: string }>>(
    async () => { throw new Error("Stream URI resolver not ready"); }
  );
  // Placeholder resolver: replaced by useStreamResolution's chain (which runs the
  // candidate selector) once plugins load. This bare form is only the pre-mount
  // fallback, so it uses the normalized self-contained URL, not the candidate menu.
  const resolveTrackSrcRef = useRef<(track: QueueTrack, opts?: { preload?: boolean }) => Promise<ResolvedTrackSource>>(async (track) => {
    const url = track.path;
    if (!url) throw new Error("Track has no URL");
    const local = localTrackSource(url, convertFileSrc);
    if (local) return local;
    const parsed = parseUrlScheme(url);
    if (parsed.scheme === "plugin") {
      const { url: resolved } = await resolveStreamByUriRef.current(parsed.protocol, parsed.id, null);
      if (resolved.startsWith("file://")) return { src: convertFileSrc(resolved.substring(7)), engineSource: { kind: "file", path: resolved.substring(7) } };
      if (!resolved.startsWith("http")) throw new Error(`Unplayable stream URL from the ${parsed.protocol} plugin`);
      return { src: resolved, engineSource: { kind: "http", url: resolved } };
    }
    if (parsed.scheme !== "subsonic" && parsed.scheme !== "jellyfin") throw new Error("Cannot play external track directly — requires stream resolver");
    const streamUrl = await invoke<string>("resolve_server_location", { location: parsed.url });
    return { src: streamUrl, engineSource: { kind: "http", url: streamUrl } };
  });
  const streamResolversRef = useRef<StreamResolver[]>([]);
  const [streamResolverOrderVersion, setStreamResolverOrderVersion] = useState(0);
  // How early, in seconds before a track ends, auto-continue is asked for the
  // next one — longer when a plugin may answer (utils/autoContinue.ts →
  // prefetchLeadSecs). Assigned once plugins and the library count exist.
  const prefetchLeadRef = useRef(LIBRARY_PREFETCH_LEAD_SECS);
  // Per-entry failure record for the queue rows — filled in by
  // useStreamResolution's recorder once that hook exists below.
  const playbackOutcomeRef = useRef<PlaybackOutcomeHandlers | null>(null);
  const playback = usePlayback(restoredRef, peekNextRef, crossfadeSecsRef, advanceIndexRef, onScrobbleRef, resolveTrackSrcRef, prefetchNextRef, useNativeEngineRef, useNativeVideoRef, nativeEndedRef, playbackAutoSkipRef, prefetchLeadRef, playbackOutcomeRef);

  const [trackRank, setTrackRank] = useState<number | null>(null);
  const [artistRank, setArtistRank] = useState<number | null>(null);
  // Which Now Playing info items the user has enabled in the cycling section
  // (mini player + main bar). Empty default → only the combined "Artist · Album"
  // item shows, so the line looks exactly like before until customized.
  // Restore drops removed items (and carries Source over to Quality).
  const [nowPlayingInfoSelection, setNowPlayingInfoSelection] = usePersistedSetting<Record<string, boolean>>("nowPlayingInfoSelection", {}, restoredRef, {
    restore: (raw) => {
      const sel = sameShape<Record<string, boolean>>(raw, {});
      return sel && migrateNowPlayingSelection(sel);
    },
  });
  // Per-item time-of-persistence multipliers (id → 0/1/2/5/10). Missing = 1, so
  // an un-customized item dwells for the base interval, exactly as before.
  const [nowPlayingInfoPersistence, setNowPlayingInfoPersistence] = usePersistedSetting<Record<string, number>>("nowPlayingInfoPersistence", {}, restoredRef, {
    restore: (raw) => {
      const p = sameShape<Record<string, number>>(raw, {});
      return p && migrateNowPlayingPersistence(p);
    },
  });
  // User priority order (ordered item ids) for the same section. Empty default →
  // registration order (built-ins as declared, then plugin items).
  const [nowPlayingInfoOrder, setNowPlayingInfoOrder] = usePersistedSetting<string[]>("nowPlayingInfoOrder", [], restoredRef, {
    restore: (raw) => {
      const order = restoreStringList(raw);
      return order && migrateNowPlayingOrder(order);
    },
  });
  // Whether the full player bar shows the same cycling line under the title
  // (replacing its static Artist · Album line). The mini player always does.
  const [nowPlayingInfoInBar, setNowPlayingInfoInBar] = usePersistedSetting<boolean>("nowPlayingInfoInBar", true, restoredRef);
  // One-shot deep link into a Settings section (element id), consumed by
  // SettingsPanel on mount and cleared once it has scrolled.
  const [settingsScrollTarget, setSettingsScrollTarget] = useState<string | null>(null);

  // The stream title every surface reads. For a live station it outlives the
  // engine's: a pause or a dropped connection ends the session and clears
  // `icyTitle`, and the song coming back after the reconnect would otherwise
  // flip the Now Playing view and both bars to the station and back, replaying
  // the song's intro. The last title is kept for that station until another
  // arrives or another entry plays (`rememberStreamTitle`, utils/liveStream.ts).
  // Previous-value-in-state, so the remembered title is never a render behind.
  const [lastStreamTitle, setLastStreamTitle] = useState<RememberedStreamTitle | null>(null);
  const rememberedStreamTitle = rememberStreamTitle(lastStreamTitle, playback.currentTrack, playback.icyTitle);
  if (rememberedStreamTitle !== lastStreamTitle) setLastStreamTitle(rememberedStreamTitle);
  const streamTitle = playback.icyTitle ?? (rememberedStreamTitle?.title ?? null);

  // The song playing, as opposed to the queue entry: the same thing for a
  // track; for a live station, the song on the air, or null while it names
  // none (utils/liveStream.ts). Likes, ranks and lookups read this one.
  // A plugin may say what a title is ("not a song": an ad, a show's name) a
  // moment after it arrives (utils/streamVerdicts.ts); its answer wins.
  const streamVerdicts = useStreamVerdicts();
  const songPlaying = useMemo(
    () => playingSong(playback.currentTrack, streamTitle, streamVerdicts),
    [playback.currentTrack, streamTitle, streamVerdicts],
  );
  const livePlaying = isLiveTrack(playback.currentTrack);

  // Bumped when plays are deleted from history: the playing song's ranks and
  // play count are read again.
  const [historyRevision, setHistoryRevision] = useState(0);
  useEffect(() => {
    setTrackRank(null);
    setArtistRank(null);
  }, [songPlaying]);
  useEffect(() => {
    const track = songPlaying;
    if (!track) return;
    let cancelled = false;
    Promise.all([
      invoke<number | null>("get_track_rank", { title: track.title, artistName: track.artist_name }),
      track.artist_name
        ? invoke<number | null>("get_artist_rank", { artistName: track.artist_name })
        : Promise.resolve(null),
    ]).then(([tRank, aRank]) => {
      if (!cancelled) { setTrackRank(tRank); setArtistRank(aRank); }
    }).catch(console.error);
    return () => { cancelled = true; };
  }, [songPlaying, historyRevision]);


  // Which plugin visualizer fills each host-owned slot, keyed by placement.
  // A stale entry (plugin disabled/uninstalled) is deliberately kept rather
  // than pruned — resolveSlot renders the slot empty, and the choice comes back
  // if the plugin returns. See utils/visualizerSlots.ts.
  const [visualizerSlots, setVisualizerSlots] = usePersistedSetting<VisualizerSlotSelection>("visualizerSlots", {}, restoredRef);


  // The user collapsed the Now Playing lyrics column. Persisted because it is a
  // standing preference about how that view is laid out ("I want the visual, not
  // the words"), not a per-track state — re-deciding it every launch would be
  // the annoying half of a toggle.
  const [nowPlayingLyricsHidden, setNowPlayingLyricsHidden] = usePersistedSetting("nowPlayingLyricsHidden", false, restoredRef);
  // The Artwork pick's other options (additional images, info, fill the view),
  // set from the visualizer picker — see utils/visualizerSlots.ts →
  // ArtworkOptions. Persisted like the lyrics flag: they are how the user wants
  // the view drawn, and both variants share them.
  const [storedArtworkOptions, setStoredArtworkOptions] = usePersistedSetting<StoredArtworkOptions>(
    "nowPlayingArtwork",
    DEFAULT_ARTWORK_OPTIONS,
    restoredRef,
  );
  const artworkOptions = useMemo(
    () => resolveArtworkOptions(storedArtworkOptions, nowPlayingLyricsHidden, visualizerSlots),
    [storedArtworkOptions, nowPlayingLyricsHidden, visualizerSlots],
  );
  const nowPlayingAboutOpen = artworkOptions.info;
  const setNowPlayingAboutOpen = useCallback(
    (open: boolean) => setStoredArtworkOptions((prev) => ({ ...prev, info: open })),
    [setStoredArtworkOptions],
  );
  const toggleArtworkOption = useCallback(
    (option: keyof ArtworkOptions) => {
      if (option === "lyrics") {
        // Info takes the column when both are on, so while it is on the lyrics
        // aren't on screen whatever their flag says. Picking "Show lyrics" then
        // means "show me the lyrics": info steps aside and lyrics come on —
        // flipping the flag alone would change nothing visible.
        if (artworkOptions.info) {
          setStoredArtworkOptions((prev) => ({ ...prev, info: false }));
          setNowPlayingLyricsHidden(false);
        } else {
          setNowPlayingLyricsHidden((v) => !v);
        }
        return;
      }
      setStoredArtworkOptions((prev) => {
        // Read through resolveArtworkOptions (legacy Photos pick, malformed
        // values), so a toggle flips what is on screen, not what the store says.
        const current = resolveArtworkOptions(prev, false, visualizerSlots);
        if (option === "extraImages") {
          return { ...prev, extraImages: !current.extraImages, extraImagesSet: true };
        }
        return { ...prev, [option]: !current[option] };
      });
    },
    [artworkOptions.info, setNowPlayingLyricsHidden, setStoredArtworkOptions, visualizerSlots],
  );
  // Control API "showcase" mode (`ui.action { action: "showcase" }`): hides the
  // toasts, the update banner and the caption bar's sync indicator so a scripted capture shows the app itself,
  // not whatever happened to be announced at that moment. Session-only —
  // never persisted, so a capture run can't leave a user without update notices.
  const [showcase, setShowcase] = useState(false);
  // Strings showcase hides wherever they render (`showcase { redact }`), e.g.
  // an account name in a plugin header. See utils/showcaseRedact.ts.
  const [showcaseRedact, setShowcaseRedact] = useState<RedactRule[]>([]);
  useEffect(() => {
    if (!showcase || showcaseRedact.length === 0) return;
    return startRedaction(document.body, showcaseRedact);
  }, [showcase, showcaseRedact]);
  // The user turned the Now Playing cue cards off. Persisted for the same
  // reason as the lyrics flag: "I don't want notes over my artwork" is a
  // standing preference, not a per-song one.
  const [nowPlayingCuesHidden, setNowPlayingCuesHidden] = usePersistedSetting("nowPlayingCuesHidden", false, restoredRef);
  const handleToggleNowPlayingCues = useCallback(() => setNowPlayingCuesHidden((v) => !v), [setNowPlayingCuesHidden]);
  // Lyrics timing offsets, per track, keyed by metadata (`lyricOffsetKey`).
  // Persisted rather than session-scoped: fetched LRC is timed against the audio
  // release, so a music video is out by its intro EVERY time it plays — making
  // the user re-dial it on each play would be the actual bug. Keyed by metadata
  // for the same reason likes are: a QueueTrack has no DB id, and the same
  // recording should keep its offset whichever source served it.
  const [lyricsOffsets, setLyricsOffsets] = usePersistedSetting<Record<string, number>>("lyricsOffsets", {}, restoredRef, { restore: coerceLyricOffsets });

  // The current track's offset, and the setter that stores it. Declared here
  // (rather than beside the other now-playing derivations further down) because
  // `useNowPlayingInfo` needs it — the mini player's synced line must resolve to
  // the same lyric the Now Playing view is showing.
  const lyricsOffsetSecs = useMemo(() => {
    const t = playback.currentTrack;
    if (!t) return 0;
    return clampLyricOffset(lyricsOffsets[lyricOffsetKey(t)] ?? 0);
  }, [playback.currentTrack, lyricsOffsets]);

  // Zero is pruned rather than stored: a reset should leave no trace, or the
  // record accumulates a no-op entry for every track anyone ever nudged and
  // undid, forever.
  const handleLyricsOffsetChange = useCallback((secs: number) => {
    const t = playback.currentTrack;
    if (!t) return;
    const key = lyricOffsetKey(t);
    const value = clampLyricOffset(secs);
    setLyricsOffsets((prev) => {
      if (value === 0) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === value) return prev;
      return { ...prev, [key]: value };
    });
  }, [playback.currentTrack, setLyricsOffsets]);


  // Fullscreen visualizer. Transient by design — landing back in fullscreen on
  // launch with no way to have anticipated it would be hostile.
  const [audioFullscreen, setAudioFullscreen] = useState(false);


  const beforeNavRef = useRef<() => void>(() => {});
  const viewSearch = useViewSearchState();

  const debugLoggingRef = useRef(false);
  const setDebugLoggingRef = useCallback((enabled: boolean) => {
    debugLoggingRef.current = enabled;
  }, []);
  const albumImageCache = useImageCache("album");
  const artistImageCache = useImageCache("artist");
  // What the Now Playing view draws: the entry, or for a live station the song
  // on the air with its artist's photo — the station logo only when the artist
  // has none: the disk check missed AND the online fetch it started has
  // answered, so a photo still on its way never shows the logo first
  // (utils/liveStream.ts).
  const nowPlayingDisplay = liveNowPlayingDisplay(
    playback.currentTrack,
    streamTitle,
    (artist) => artistImageCache.isResolved(artist)
      && !artistImageCache.isFetching(artist)
      && !artistImageCache.getImage(artist),
    streamVerdicts,
  );

  // A local video's first frame, extracted on demand by the effect further down.
  // Keyed by path so a late answer can't land on the next track; `src: null`
  // means "settled, no frame" (unavailable, not in the library, lookup failed).
  // A frame is already a webview URL (VideoFrameQueue converts it) — never
  // re-convert it.
  const [currentVideoFrame, setCurrentVideoFrame] = useState<{ path: string; src: string | null } | null>(null);
  const playingTrack = playback.currentTrack;
  const videoFramePath = playingTrack && !playingTrack.image_url && isVideoTrack(playingTrack) && hasVideoArtSource(playingTrack)
    ? playingTrack.path
    : null;
  const videoFrameSettled = videoFramePath !== null && currentVideoFrame?.path === videoFramePath;

  // The playing track's art, through the queue rows' own chain
  // (`resolveTrackImage`: explicit `image_url` → video first frame → album →
  // artist), so the bar and the queue can't disagree about the order.
  //
  // Resolved here, in render, never stamped onto `currentTrack`: a stamp was
  // final, so an artist picture taken while the album lookup (or its provider
  // download) was still running stuck on the bar for the whole track while the
  // queue showed the cover. Reading the caches at render follows them as they
  // settle.
  //
  // `nowPlayingArtSrc` is the one ready `<img src>` for every surface that shows
  // the art — both bars, the OS media session, the visualizer, the stopped-video
  // still. While a local video's frame is still coming it is null (the bar's
  // placeholder), so album/artist art doesn't flash in ahead of the frame — the
  // one thing the queue's chain has no notion of. `nowPlayingArtPath` is the raw
  // album → artist path/URL that plugins get (below); a frame is a webview URL
  // they couldn't load, so it is left out there.
  const entityImageLookups = {
    albumImageFor: albumImageCache.getImage,
    artistImageFor: artistImageCache.getImage,
  };
  //
  // A live station's art is the song on the air's — its artist's photo, the
  // station logo only when there is none — the same picture the Now Playing
  // view shows (`nowPlayingDisplay`), so the bars and the stage agree.
  const artTrack = playingTrack && isLiveTrack(playingTrack) ? (nowPlayingDisplay?.track ?? playingTrack) : playingTrack;
  const nowPlayingArtPath = artTrack && !artTrack.image_url
    ? pickEntityImagePath(artTrack, entityImageLookups)
    : null;
  const nowPlayingArtSrc = !artTrack || (videoFramePath !== null && !videoFrameSettled)
    ? null
    : resolveTrackImage(artTrack, {
        ...entityImageLookups,
        videoFrame: videoFrameSettled ? currentVideoFrame?.src : null,
      });

  const library = useLibrary(restoredRef, () => beforeNavRef.current(), viewSearch.getDebouncedQuery, undefined, setNavError);

  // What's audibly playing right now, for playTracks' continuation check (keep
  // the current track running when a replacing list — a radio station seeded
  // from it — opens on the same song). A ref read at call time, not this
  // render's state: playTracks is reached from stale closures.
  const audiblePlayingTrackRef = useLatestRef<QueueTrack | null>(playback.playing ? playback.currentTrack : null);

  // Plugin id → name, for "loading from <plugin>" on a play a plugin builds.
  // Filled once usePlugins exists (below); the playback bridge is built first.
  const pluginNamesRef = useRef<Record<string, string>>({});

  // Latest play and the queue's Back / Forward history — one list (queue.md
  // "Queue History"). Its replay paths need hooks built further down, read
  // through this ref at call time.
  const latestPlayDepsRef = useRef<LatestPlayDeps | null>(null);
  const latestPlay = useLatestPlay(restoredRef, latestPlayDepsRef);
  const recentPlays = latestPlay.recentPlays;

  const queueHook = useQueue(restoredRef, playback.handlePlay, (tracks, startIndex, context, playSession) => {
    // Guarded so the startup queue-restore doesn't masquerade as a fresh play.
    if (restoredRef.current) {
      // Opt-in (issue #136): jump to the Now Playing view on an explicit new play.
      // This callback already fires only for queue-REPLACING plays — never enqueue,
      // play-next, auto-continue, Back / Forward, or the startup restore — so it is
      // exactly the "user pressed play on something" moment the setting names.
      // Decided on the track that starts (the queue may mix media): a later
      // auto-advance into the other kind never switches the view.
      const starting = tracks[startIndex];
      const startsVideo = !!starting && isVideoTrack(starting);
      if (startsVideo ? openNowPlayingOnVideoPlay : openNowPlayingOnPlay) {
        library.setView("nowplaying");
        library.clearDetailSelection();
      }
    }
    // Record the Latest play card (takes its directive even before restore).
    latestPlay.onPlay(tracks, startIndex, context, playSession);
  }, () => audiblePlayingTrackRef.current, latestPlay.onPlaySessionFilled, latestPlay.beforeReplace);
  // Filled once usePlugins exists (below): auto-continue's plugin half.
  const autoContinueBridgeRef = useRef<AutoContinuePluginBridge | null>(null);
  const autoContinue = useAutoContinue(restoredRef, autoContinueBridgeRef);
  const zoom = useUiZoom();
  const mini = useMiniMode(restoredRef, zoom.uiZoomRef, zoom.miniZoomRef);
  const videoLayout = useVideoLayout(restoredRef);

  // Plugin system
  const currentTrackRef = useLatestRef<QueueTrack | null>(playback.currentTrack);
  // What `api.playback.getCurrentTrack()` returns: the playing track with its
  // resolved art filled into `image_url` (raw path/URL, as a plugin always got
  // it). A separate ref, because `currentTrackRef` feeds paths that write their
  // copy back as the current track (swapCurrentFile) and must not carry it.
  const pluginCurrentTrack = useMemo(
    () => playingTrack && !playingTrack.image_url && nowPlayingArtPath
      ? { ...playingTrack, image_url: nowPlayingArtPath }
      : playingTrack,
    [playingTrack, nowPlayingArtPath],
  );
  const pluginCurrentTrackRef = useLatestRef<QueueTrack | null>(pluginCurrentTrack);
  const pluginPlayingRef = useLatestRef(playback.playing);
  const pluginPositionRef = useRef(0);
  // Position lives in the external positionStore (not React state), so the
  // plugin-facing ref is kept fresh by subscription instead of per-render.
  useEffect(() => subscribePlaybackPosition(() => {
    pluginPositionRef.current = getPlaybackPosition();
  }), []);
  // Live queue for plugins that render the queue itself (the vinyl deck presses
  // it to a record). Mirrored into a ref per render like the three above, and
  // announced via one `queue:changed` event so a plugin can re-push its view
  // without polling.
  const pluginQueueRef = useLatestRef<{ tracks: QueueTrack[]; index: number }>({ tracks: queueHook.queue, index: queueHook.queueIndex });

  // Map a plugin-supplied play context onto the queue's PlaylistContext. Shared
  // by every plugin play entry point so the banner is identical whichever one a
  // plugin uses.
  const pluginPlaylistContext = useCallback((context?: PluginPlayContext): PlaylistContext | undefined => {
    const displayName = context?.playlistName || context?.name || "";
    if (!context || !displayName) return undefined;
    const cleanName = context.name || context.playlistName || "";
    const meta = { ...(context.metadata ?? {}) };
    if (cleanName && cleanName !== displayName) meta.playlistName = cleanName;
    return {
      name: displayName,
      source: context.source ?? null,
      description: context.description ?? null,
      metadata: Object.keys(meta).length > 0 ? meta : null,
      remote: true,
      imagePath: context.coverUrl ?? null,
    };
  }, []);

  // The one set of deps every outside-the-queue-UI entry point shares (plugin
  // bridge, Cmd+K plugin results, control API) — see utils/queueOps.ts for the
  // like-reconcile and duplicate rules it applies uniformly. The banner and
  // backfill are reached through refs: both hooks are constructed further down.
  const queueOpsDeps = useMemo<QueueOpsDeps>(() => ({
    playTracks: queueHook.playTracks,
    enqueueTracks: queueHook.enqueueTracks,
    queueIndex: () => queueHook.queueIndex,
    playWithBackfill: (opts) => playWithBackfillRef.current(opts),
    insertNextAndPlay: queueHook.insertNextAndPlay,
  }), [queueHook]);

  const pluginPlaybackCallbacks = useMemo(() => ({
    playTrack: (track: PluginTrack) => {
      queueOps.playNow(queueOpsDeps, [pluginTrackToQueueTrack(track)]);
    },
    playTracks: (tracks: PluginTrack[], startIndex?: number, context?: PluginPlayContext) => {
      queueOps.playNow(queueOpsDeps, tracks.map(pluginTrackToQueueTrack), {
        startIndex, context: pluginPlaylistContext(context),
      });
    },
    // Play the plugin's known head now, append its resolved tail behind the
    // music. The host owns the staleness guard + head de-dupe (see
    // conventions.md "Play With Backfill"), so a plugin can't splice a late
    // tail into a queue the user has since replaced.
    // An empty head is a play whose first track isn't known yet: the queue
    // keeps playing and the list replaces it when it lands.
    playWithBackfill: (opts: { head: PluginTrack[]; context?: PluginPlayContext; resolveTail: () => Promise<PluginTrack[]> | PluginTrack[]; tailErrorMessage?: string }, pluginId?: string) =>
      queueOps.playWithBackfill(queueOpsDeps, {
        head: (opts.head ?? []).map(pluginTrackToQueueTrack),
        context: pluginPlaylistContext(opts.context),
        // Promise.resolve tolerates a plugin handing back a plain array.
        resolveTail: () => Promise.resolve(opts.resolveTail()).then(ts => (ts ?? []).map(pluginTrackToQueueTrack)),
        tailErrorMessage: opts.tailErrorMessage,
        source: pluginId ? pluginNamesRef.current[pluginId] ?? pluginId : null,
      })
        // Hand back the appended count so the plugin reports what actually
        // landed rather than what it resolved — a stale tail appended nothing.
        .then(tracks => tracks.length)
        .catch(e => {
          console.error("Plugin backfill play failed:", e);
          return 0;
        }),
    // A plugin insert is a user gesture made in the plugin's own view, so a
    // duplicate raises the same banner the context menu does. -1 = append.
    insertTrack: (track: PluginTrack, position: number) => {
      queueOps.addToQueue(queueOpsDeps, [pluginTrackToQueueTrack(track)], {
        position: position === -1 ? "end" : position,
      });
    },
    insertTracks: (tracks: PluginTrack[], position: number) => {
      queueOps.addToQueue(queueOpsDeps, tracks.map(pluginTrackToQueueTrack), {
        position: position === -1 ? "end" : position,
      });
    },
    // Start this track now, keeping the queue: inserted after the playing
    // entry (yt-dlp's "Watch YouTube video" on a song that isn't the one
    // playing — or is).
    playNext: (track: PluginTrack) => {
      queueOps.playNext(queueOpsDeps, pluginTrackToQueueTrack(track));
    },
  }), [queueOpsDeps, pluginPlaylistContext]);
  const pluginHostCallbacksRef = useRef<PluginHostCallbacks | undefined>(undefined);
  // What the user is looking at (utils/uiContext.ts), filled by useUiContext below.
  const uiContextRef = useRef<UiContext | null>(null);
  // Defer plugin loading until the cold-start critical path has settled
  // (window shown + state restored). `!appRestoring` flips true at that point;
  // plugins then load in the background without contending with startup on the
  // single IPC channel. debugMode/devPluginPath are restored before this flips,
  // so the deferred first load already sees their final values.
  const plugins = usePlugins(pluginCurrentTrackRef, pluginPlayingRef, pluginPositionRef, pluginQueueRef, pluginPlaybackCallbacks, pluginHostCallbacksRef, debugMode, devPluginPath, !appRestoring);
  const waveformPluginsRef = useLatestRef<WaveformPluginBridge | null>(plugins.waveformBridge);
  useAssignRef(autoContinueBridgeRef, plugins.autoContinueBridge);
  useAssignRef(prefetchLeadRef, prefetchLeadSecs({
    hasProviders: plugins.autoContinueProviders.length > 0,
    similarWeight: autoContinue.weights.similar,
    libraryEmpty: library.trackCount === 0,
  }));
  // A live station's seek bar shows the songs heard since tuning in
  // (utils/stationTimeline.ts). Keyed on the queue entry, so a pause keeps the
  // timeline and leaving the station clears it.
  const liveKey = livePlaying ? playback.currentTrack?.key ?? null : null;
  const liveName = livePlaying ? playback.currentTrack?.title ?? null : null;
  const historyAskedRef = useRef(false);
  useEffect(() => {
    if (!liveKey) return;
    historyAskedRef.current = false;
    return followStation();
  }, [liveKey]);
  // The engine's own title, not the remembered `streamTitle`: a station that
  // stops naming a song (an ad break) must stop its block, and the timeline
  // itself bridges the blank a pause or a reconnect leaves.
  useEffect(() => {
    if (liveKey) setStationTitle(playback.icyTitle, liveName);
  }, [liveKey, liveName, playback.icyTitle]);
  // What it played before tuning in, from a plugin that knows. Asked once per
  // tune-in, with the first title: until then the timeline isn't on screen.
  const liveUrl = livePlaying ? playback.currentTrack?.path ?? null : null;
  const liveNamed = !!playback.icyTitle;
  const askStationHistory = plugins.stationHistory;
  useEffect(() => {
    if (!liveKey || !liveUrl || !liveNamed || historyAskedRef.current) return;
    historyAskedRef.current = true;
    const receive = stationHistoryReceiver();
    askStationHistory({ url: liveUrl, name: liveName ?? "" })
      .then(receive)
      .catch((e) => console.error("Failed to get what the station played before:", e));
  }, [liveKey, liveUrl, liveName, liveNamed, askStationHistory]);
  // Until the station names one, it shows the last two minutes heard, read from the
  // engine's capture once a second while it plays (waveform/liveWaveform.ts).
  // Held in its own store, so a new second re-renders the bars, not the app;
  // a pause stops the reads and keeps the trace on screen.
  const liveWaveKey = streamTitle ? null : liveKey;
  useEffect(() => {
    setLiveWaveformStation(liveWaveKey);
    if (!liveWaveKey || !playback.playing) return;
    return followLiveWaveform(liveWaveKey);
  }, [liveWaveKey, playback.playing]);
  const waveformPeaks = useWaveform(livePlaying ? null : playback.currentTrack, {
    // A stream often has no duration until the player reports one, and a
    // shared waveform is matched on it. Only a stream borrows the player's: a
    // local file is analyzed under its own (possibly unknown) length, so a late
    // metadata event can't restart the analysis under a new cache key.
    durationSecs: playback.currentTrack?.duration_secs
      ?? (playback.currentTrack && !isLocalTrack(playback.currentTrack) && playback.durationSecs > 0
        ? Math.round(playback.durationSecs) : null),
    isVideo: playback.currentTrack ? isVideoTrack(playback.currentTrack) : false,
    assetUrl: playback.currentAssetUrl,
    plugins: waveformPluginsRef,
    // State, not a ref read: the waveform hook re-runs when plugins come up.
    pluginsReady: plugins.pluginsLoaded,
    isEngineDecoding: playback.isEngineDecoding,
  });

  // The `nowplaying` visualizer slot. resolveSlot returns null when the chosen
  // visualizer isn't available, so a disabled plugin silently frees the slot
  // instead of breaking the view.
  const nowPlayingVisualizer = resolveSlot(plugins.visualizers, visualizerSlots, "nowplaying");

  // The `fullscreen` slot inherits the Now Playing pick unless one was chosen
  // for it explicitly — see resolveFullscreenSlot.
  const fullscreenVisualizer = resolveFullscreenSlot(plugins.visualizers, visualizerSlots);

  // Is the Artwork pick (not a plugin visualizer) on the Now Playing surface
  // that is up? Its options — additional images, lyrics, info — only apply then.
  const artworkOnSurface = audioFullscreen
    ? !fullscreenVisualizer
    : library.view === "nowplaying" && !nowPlayingVisualizer;

  // "Show additional images" widens the art slideshow with the plugins'
  // pictures; NowPlayingView draws them itself. Fetched only while a surface
  // that shows them is up — and the one gate for both the fetch and the
  // `photos` prop, since each NowPlayingView copy mounts only on its surface.
  const showingPhotos = artworkOnSurface && artworkOptions.extraImages;
  const nowPlayingPhotos = useNowPlayingPhotos({
    track: songPlaying && !isVideoTrack(songPlaying) ? songPlaying : null,
    enabled: showingPhotos,
    providers: plugins.contextImageProviders,
    invokeProvider: plugins.invokeContextImages,
    invokeInfoFetch: plugins.invokeInfoFetch,
    pluginNames: plugins.pluginNames,
    pluginStates: plugins.pluginStates,
    pluginsReady: plugins.pluginsLoaded,
  });

  // Anything playing can go fullscreen. A visualizer is only what *fills* the
  // screen when one is selected — without it the album art does, the same way
  // the Now Playing view already falls back. Gating fullscreen on having a
  // visualizer made the feature come and go with a plugin setting.
  //
  // Video is excluded here only because it has its own path (the video container
  // / native mpv layer, which owns the element and must not have it moved); both
  // answering the same key would be a bug. From the user's side there is one
  // fullscreen, and the control bar inside it is literally the same component.
  const canAudioFullscreen =
    !!playback.currentTrack && !isVideoTrack(playback.currentTrack);

  // Kept out of a functional setState updater on purpose: updaters must be pure
  // (React may run one twice), and this one moves the OS window.
  const toggleAudioFullscreen = useCallback(() => {
    const next = !audioFullscreen;
    if (next && !canAudioFullscreen) return;
    setAudioFullscreen(next);
    applyWindowFullscreen(next).catch((e) =>
      console.error("Failed to set window fullscreen:", e),
    );
  }, [audioFullscreen, canAudioFullscreen]);

  // One fullscreen *intent*, dispatched by track kind — video to its own path
  // (the container / mpv layer owns the element and it must not be re-parented),
  // audio to the overlay. Cmd/Ctrl+F and the now-playing bar's button both call
  // this rather than re-deriving the rule, so the key and the button can never
  // disagree about which surface answers.
  // A video goes fullscreen only once the engine has it open — its fullscreen
  // is the native surface's, and there is none before the first play.
  const canFullscreen = !!playback.currentTrack
    && (!isVideoTrack(playback.currentTrack) || playback.nativeVideoActive);
  const toggleFullscreenForTrack = useCallback(() => {
    const t = playback.currentTrack;
    if (!t) return;
    if (isVideoTrack(t)) playback.toggleFullscreen();
    else toggleAudioFullscreen();
  }, [playback.currentTrack, playback.toggleFullscreen, toggleAudioFullscreen]);

  // The queue ⋯ menu's "Auto-continue settings…": the tuning lives in Settings →
  // Playback now that the popover is gone. Leaves audio fullscreen first, or the
  // settings page would open behind the overlay.
  const openAutoContinueSettings = useCallback(() => {
    if (audioFullscreen) toggleAudioFullscreen();
    setSettingsScrollTarget("auto-continue");
    library.setView("settings");
  }, [audioFullscreen, toggleAudioFullscreen, library]);

  // Leave fullscreen the moment it stops being valid — the track changed to a
  // video, the plugin was disabled, playback stopped. Otherwise the window stays
  // fullscreen showing an empty overlay with no obvious way back.
  useEffect(() => {
    if (audioFullscreen && !canAudioFullscreen) toggleAudioFullscreen();
  }, [audioFullscreen, canAudioFullscreen, toggleAudioFullscreen]);

  // Reconcile against the window, because we are not the only thing that can
  // end fullscreen. In macOS native fullscreen AppKit consumes Escape itself,
  // so the capture-phase handler below never runs; the green button, Mission
  // Control and Ctrl+Cmd+F don't involve the webview at all either. Without
  // this the flag stays true over a now-windowed app — the overlay is stuck up,
  // and the next toggle reads inverted and just turns it off. Observed, not
  // theorised: entering worked, Escape left fullscreen with our state still
  // true, and the following Cmd+F did nothing.
  useEffect(() => {
    if (!audioFullscreen) return;
    let cancelled = false;
    const w = getCurrentWindow();
    // No fullscreen-changed event in the Tauri API; the transition always
    // resizes, so onResized + a state read is the available signal.
    const unlisten = w.onResized(() => {
      w.isFullscreen()
        .then((fs) => {
          // Set the flag directly rather than toggling — the window has already
          // left, so asking it to leave again would be wrong.
          if (!cancelled && !fs) setAudioFullscreen(false);
        })
        .catch((e) => console.error("Failed to read window fullscreen state:", e));
    });
    return () => {
      cancelled = true;
      unlisten.then(safeUnlisten).catch((e) =>
        console.error("Failed to stop watching window resize:", e),
      );
    };
  }, [audioFullscreen]);

  // The Now Playing view's visualizer picker, opened from the button that names
  // it — a native menu, since a list of choices is a menu. It also carries the
  // Artwork options (additional images, lyrics, info, fill the view), which are
  // not buttons of their own: they only mean something while Artwork fills the
  // stage (see utils/visualizerSlots.ts → ArtworkOptions).
  //
  // The options are enabled by what the surface the picker opened from shows:
  // fullscreen resolves its own slot, which can differ from the windowed pick.
  const openVisualizerPicker = useCallback(
    (x: number, y: number) => {
      showNativeMenu(
        x,
        y,
        buildVisualizerMenuSpecs(
          plugins.visualizers,
          visualizerSlots,
          "nowplaying",
          (key) => setVisualizerSlots((prev) => ({ ...prev, nowplaying: key })),
          {
            options: artworkOptions,
            onToggle: toggleArtworkOption,
            live: audioFullscreen ? !fullscreenVisualizer : !nowPlayingVisualizer,
          },
        ),
      );
    },
    [plugins.visualizers, visualizerSlots, artworkOptions, toggleArtworkOption, audioFullscreen, fullscreenVisualizer, nowPlayingVisualizer],
  );

  // Tell plugins the queue moved. One coalesced signal — handlers read the new
  // state back via `api.playback.getQueue()` — so a plugin rendering the queue
  // (the vinyl deck) re-presses its record on enqueue / reorder / remove /
  // advance without polling for it.
  useEffect(() => {
    plugins.dispatchEvent("queue:changed");
  }, [queueHook.queue, queueHook.queueIndex, plugins.dispatchEvent]);

  // Filled once `notify` exists (below): an automatic tool update reports here.
  const reportAutoUpdateRef = useRef<(name: string, outcome: AutoInstallOutcome) => void>(() => {});
  const dependencies = useDependencies(plugins.pluginStates, {
    onAutoUpdate: (name, outcome) => reportAutoUpdateRef.current(name, outcome),
  });
  const scrobblerList = useMemo(
    () => buildScrobblerList(plugins.scrobblerPluginIds, plugins.pluginStates),
    [plugins.scrobblerPluginIds, plugins.pluginStates],
  );
  // Scrobblers whose manifest says they start off (they send plays off the
  // machine), until the user turns them on in Settings → Playback → Scrobbling.
  const scrobbleDefaults = useMemo(
    () => scrobbleDefaultsFromPlugins(plugins.pluginStates),
    [plugins.pluginStates],
  );
  const scrobbleDefaultsRef = useLatestRef(scrobbleDefaults);
  // Settings → General → Accounts (contributes.account + api.account.set).
  const accountRowsForSettings = useMemo(
    () => accountRows(plugins.pluginStates, plugins.accounts),
    [plugins.pluginStates, plugins.accounts],
  );

  // "Report a problem" — null when closed. The entry point supplies the issue
  // title plus an optional context block describing what the user was doing,
  // so a report raised from a playback failure carries that failure with it.
  const [reportProblem, setReportProblem] = useState<{ title: string; context: DiagnosticContext | null } | null>(null);
  // Queue entry whose "Couldn't play" details dialog is open (by key).
  const [failureDetailsKey, setFailureDetailsKey] = useState<string | null>(null);
  // Queue entry whose "via X" source dialog is open (by key).
  const [sourceDetailsKey, setSourceDetailsKey] = useState<string | null>(null);

  // Host-only facts for the diagnostic bundle — the things the report can't
  // reach on its own (release channel, effective engine, plugin + dependency
  // state). Called while the modal is open; the modal snapshots the result
  // once on mount, so the report describes the moment the user asked.
  const buildDiagnosticSources = useCallback((context: DiagnosticContext | null): DiagnosticSources => ({
    channel: betaUpdates ? "beta" : "stable",
    mpvCapable,
    mpvVideo: mpvVideoCapable,
    plugins: plugins.pluginStates.map((p) => ({
      id: p.id,
      version: p.manifest?.version,
      enabled: p.enabled,
      status: p.status,
      error: p.error,
    })),
    dependencies: dependencies.deps.map((d) => ({
      name: d.name,
      status: d.status,
      version: d.version,
      origin: d.origin,
    })),
    context,
  }), [betaUpdates, mpvCapable, mpvVideoCapable, plugins.pluginStates, dependencies.deps]);

  // Set of currently loaded & active plugin ids — passed to Home so it keeps the
  // cached shelves of a plugin that registers them late (see useHome prune).
  const activePluginIds = useMemo(
    () => new Set(plugins.pluginStates.filter((p) => p.status === "active").map((p) => p.id)),
    [plugins.pluginStates],
  );
  // Plugin id → name, so Customize Home can say which plugin a shelf comes from.
  const pluginNames = useMemo(
    () => Object.fromEntries(plugins.pluginStates.map((p) => [p.id, p.manifest.name])),
    [plugins.pluginStates],
  );
  useAssignRef(pluginNamesRef, pluginNames);

  // The queue around the playing entry, for the Up next / Playing from items.
  // Up next follows the mode the way playback does (queueNav.nextIndex).
  const nowPlayingQueueInfo = useMemo<NowPlayingQueueInfo>(() => {
    const { queue, queueIndex, queueMode, playlistContext } = queueHook;
    const next = queueIndex >= 0 ? nextIndex(queueMode, queueIndex, queue.length) : null;
    return {
      upNext: next != null ? queue[next] ?? null : null,
      index: queueIndex,
      length: queue.length,
      contextName: playlistContext?.name ?? null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueHook.queue, queueHook.queueIndex, queueHook.queueMode, queueHook.playlistContext]);

  // Dynamic, cycling Now Playing info section (mini player + main bar).
  const { availableItems: nowPlayingInfoAvailable, resolvedItems: nowPlayingInfoResolved } = useNowPlayingInfo({
    currentTrack: livePlaying ? null : playback.currentTrack,
    trackRank,
    artistRank,
    queue: nowPlayingQueueInfo,
    playStartedAt: playback.playStartedAt,
    historyRevision,
    pluginItems: plugins.nowPlayingInfoItems,
    isEngineDecoding: playback.isEngineDecoding,
    invokeNowPlayingInfo: plugins.invokeNowPlayingInfo,
    selection: nowPlayingInfoSelection,
    persistence: nowPlayingInfoPersistence,
    order: nowPlayingInfoOrder,
    pluginsLoaded: plugins.pluginsLoaded,
    invokeInfoFetch: plugins.invokeInfoFetch,
    pluginNames: plugins.pluginNames,
    // The cycler renders in the mini player, and in the full bar when the
    // user has it there — but not while a fullscreen covers the bar, nor while
    // a live station plays (its line is fixed — liveStationLines), nor in the
    // full bar while a plain web stream's title takes its slot. See the
    // hook's doc.
    cyclerVisible: !livePlaying && (mini.miniMode
      || (nowPlayingInfoInBar && !audioFullscreen && !playback.nativeFullscreen && !streamTitle)),
    lyricsOffsetSecs,
    playerDurationSecs: playback.durationSecs,
  });
  // The single per-item control in Settings: a time-of-persistence multiplier
  // (which also enables the item), or null to turn it off.
  const setNowPlayingInfoDwell = useCallback((id: string, top: number | null) => {
    if (top === null) {
      setNowPlayingInfoSelection((prev) => ({ ...prev, [id]: false }));
      return;
    }
    setNowPlayingInfoSelection((prev) => ({ ...prev, [id]: true }));
    setNowPlayingInfoPersistence((prev) => ({ ...prev, [id]: top }));
  }, []);
  // Reset every customization of the section back to the registered defaults.
  const resetNowPlayingInfo = useCallback(() => {
    setNowPlayingInfoSelection({});
    setNowPlayingInfoPersistence({});
    setNowPlayingInfoOrder([]);
  }, []);
  // Props bundle for the Settings > Playback control (drag to reorder + one
  // dwell/off select per item) — the single place this section is configured.
  const nowPlayingInfoSettings = useMemo(() => ({
    items: nowPlayingInfoAvailable,
    selection: nowPlayingInfoSelection,
    persistence: nowPlayingInfoPersistence,
    onSetDwell: setNowPlayingInfoDwell,
    onReorder: setNowPlayingInfoOrder,
    onReset: resetNowPlayingInfo,
    inBar: nowPlayingInfoInBar,
    onInBarChange: setNowPlayingInfoInBar,
  }), [nowPlayingInfoAvailable, nowPlayingInfoSelection, nowPlayingInfoPersistence, setNowPlayingInfoDwell, resetNowPlayingInfo, nowPlayingInfoInBar, setNowPlayingInfoInBar]);
  if (import.meta.env.DEV) (window as unknown as { __dependencies?: typeof dependencies }).__dependencies = dependencies;

  // Host-owned "missing required dependency" indicator: cross-reference each
  // enabled plugin's manifest binaryDependencies (required) against the host's
  // dependency status, and put an error dot on that plugin's sidebar item(s).
  // The plugins themselves no longer check — they only declare in the manifest.
  const depBadgeMap = useMemo(() => {
    const m = new Map<string, PluginBadge>();
    if (dependencies.deps.length === 0) return m;
    const installed = new Set(
      dependencies.deps.filter((d) => d.status === "installed").map((d) => d.name),
    );
    for (const ps of plugins.pluginStates) {
      if (!ps.enabled) continue;
      const missing = (ps.manifest.binaryDependencies ?? []).some(
        (bd) => bd.required && !installed.has(bd.name),
      );
      if (!missing) continue;
      for (const item of plugins.sidebarItems) {
        if (item.pluginId === ps.id) {
          m.set(`${item.pluginId}:${item.id}`, { type: "dot", variant: "error", tooltip: "Missing required dependency — open Extensions → Tools" });
        }
      }
    }
    return m;
  }, [dependencies.deps, plugins.pluginStates, plugins.sidebarItems]);

  // Merge host dependency dots over plugin-set badges (host dot wins on conflict).
  const mergedBadgeMap = useMemo(() => {
    if (depBadgeMap.size === 0) return plugins.badgeMap;
    const m = new Map(plugins.badgeMap);
    for (const [k, v] of depBadgeMap) m.set(k, v);
    return m;
  }, [plugins.badgeMap, depBadgeMap]);

  // Populate host dependency status once, after startup settles and plugins have
  // loaded (so every enabled plugin's declarations are included). Cache-only and
  // off the critical path — drives the sidebar dot + Settings "needed by" list.
  const depsCheckedRef = useRef(false);
  useEffect(() => {
    if (appRestoring || !plugins.pluginsLoaded || depsCheckedRef.current) return;
    depsCheckedRef.current = true;
    dependencies.checkAll().catch(console.error);
  }, [appRestoring, plugins.pluginsLoaded, dependencies]);

  // Playback source-resolution engine. The refs it drives are created above (so
  // usePlayback can consume them); this wires the resolver chain and exposes
  // the render-facing resolution state.
  // Toasts — created before stream resolution and the updater so their
  // failure/fallback paths can surface feedback.
  const notifications = useToasts();
  const { notify } = notifications;
  // An update the user asked to happen unattended is recorded, not announced:
  // a landed one goes into the list quietly; a failed one is a warning toast
  // (the Tools row and the log say the same), and the one that switched
  // automatic updates off says so.
  useAssignRef(reportAutoUpdateRef, (name: string, outcome: AutoInstallOutcome) => {
    if (outcome.status === "installed") {
      notify(`${name} updated itself${outcome.from ? ` from ${outcome.from}` : ""} to ${outcome.to}`, { kind: "success", quiet: true });
      if (outcome.restartErrors.length > 0) {
        notify(`${name} was updated, but ${outcome.restartErrors.join("; ")}`, { kind: "warning" });
      }
    } else if (outcome.status === "failed") {
      notify(
        outcome.switchedOff
          ? `${name} couldn't update itself again, so its automatic updates are now off: ${outcome.error}`
          : `${name} couldn't update itself: ${outcome.error}. It will try again tomorrow.`,
        { kind: "warning" },
      );
    }
  });
  // Settings → AI control at the activity log: where the assistant segment's
  // label and an assistant failure's "Open AI control" both lead.
  const openAssistantLog = () => {
    setSettingsScrollTarget("assistant-activity");
    library.setView("settings");
  };
  const assistantActivity = useAssistantActivity(notify, openAssistantLog);

  // Bit-perfect mode (native engine, macOS + Windows): session-only overlay
  // the engine applies — see useBitPerfect / mpv_engine/output.rs.
  const bitPerfect = useBitPerfect({
    available: (IS_MAC || IS_WINDOWS) && mpvCapable,
    platform: IS_WINDOWS ? "windows" : "mac",
    playing: playback.playing,
    currentKey: playback.currentTrack?.key ?? null,
    appVolume: playback.volume,
    skipConfirm: bitPerfectSkipConfirm,
    setSkipConfirm: setBitPerfectSkipConfirm,
    notify,
    onOutputChanged: playback.invalidatePreload,
  });
  useAssignRef(playback.volumeOverrideRef, bitPerfect.on ? bitPerfect.setVolumeWhileOn : null);
  // What every volume control shows and steps from: the device's own level
  // while Bit-perfect mode drives it, the player's volume otherwise.
  const controlsVolume = bitPerfect.controlsVolume ?? playback.volume;

  const { resolvingByKey, trackFailures, sourceNotes, resolvedSource, recordPlaybackFailure, clearTrackFailure } = useStreamResolution({
    resolveTrackSrcRef,
    resolveStreamByUriRef,
    streamResolversRef,
    resolveStreamByUri: plugins.resolveStreamByUri,
    streamUriResolverOwner: plugins.streamUriResolverOwner,
    pluginNames: plugins.pluginNames,
    useNativeVideoRef,
    preferVideoRef,
    queue: queueHook.queue,
    currentTrack: playback.currentTrack,
    notify,
    onTrackFormatResolved: (key, media, localPath) => {
      queueHook.patchTrackFormat(key, media);
      // A plugin-scheme video (qbt://…) carries no art of its own — no
      // image_url, no library row — so its queue row falls to the film-reel
      // icon. With the resolved file on this disk in hand, grab one frame off
      // it through the ordinary main-playlist thumb pipeline; the thumb-ready
      // event updates the row (and the manifest restore keeps it across
      // restarts). set_thumb_from_video no-ops when the thumb already exists
      // and when ffmpeg is missing.
      if (localPath && isVideoTrack({ format: media.format ?? null, media_type: media.media_type, path: null })) {
        const entry = queueHook.queue.find(t => t.key === key);
        if (entry?.path && !entry.image_url) {
          invoke("main_playlist_set_thumb_from_video", { key: entry.path, videoPath: localPath })
            .catch(e => console.error("Failed to grab a video frame for the queue thumb:", e));
        }
      }
    },
  });
  // A track has started only once the engine makes progress on it — not when
  // it becomes the current track. That also happens for the queue restored
  // paused at launch, a track cued by Stop or by Back/Forward while paused, and
  // a play that then fails; none of those is a play for plugins or telemetry.
  const handleTrackStarted = useCallback((key: string, track: QueueTrack) => {
    clearTrackFailure(key);
    // A station starting is not a song starting: Last.fm would announce
    // "Groove Salad" as the track. Its songs go out as stream:title-changed.
    if (!isLiveTrack(track)) plugins.dispatchEvent("track:started", track);
    trackTelemetry("track_played", {
      media: isVideoTrack(track) ? "video" : "audio",
      source: sourceClass(track.path),
    });
  }, [clearTrackFailure, plugins.dispatchEvent]);
  useAssignRef(playbackOutcomeRef, { failed: recordPlaybackFailure, started: handleTrackStarted });

  // What the live stream says it is playing → plugins, once per change. The
  // title goes blank across a pause or reconnect and comes back the same, so
  // the last one sent is remembered per station rather than reset by a blank.
  const dispatchPluginEvent = plugins.dispatchEvent;
  const lastStreamTitleRef = useRef<string | null>(null);
  useEffect(() => {
    const station = playback.currentTrack;
    const text = playback.icyTitle;
    if (!station || !isLiveTrack(station) || !text) return;
    const sent = `${station.path ?? station.title}\n${text}`;
    if (lastStreamTitleRef.current === sent) return;
    lastStreamTitleRef.current = sent;
    dispatchPluginEvent("stream:title-changed", { station, text, song: parseStreamSong(text, station.title) });
  }, [playback.currentTrack, playback.icyTitle, dispatchPluginEvent]);

  // Seek-bar hover previews for video. Complements the waveform, which is audio-only:
  // at most one of the two is non-null for a given track. Declared after `plugins`
  // (plugin-scheme tracks ask their owning plugin first) and after
  // `useStreamResolution`: when the plugin has no storyboard but its scheme
  // resolved to a file on this disk (qbt://…), the resolved local path lets the
  // ordinary local ffmpeg pass run — same attribution the source panel uses.
  const storyboardState = useStoryboard(
    playback.playbackError ? null : playback.currentTrack,
    plugins.resolveStoryboardByUri,
    playback.currentTrack ? effectiveLocalPath(playback.currentTrack, resolvedSource) : null,
    videoStoryboards,
  );
  // What the seek surfaces get: the finished board, or — while it still generates —
  // a board synthesized from the frames extracted so far, so the filmstrip replaces
  // the segmented bar progressively instead of popping in whole at the end. The
  // synthetic board carries the final tile count, so the layout never reflows as
  // frames land; unextracted moments just have no tile yet.
  const storyboard = useMemo(() => {
    if (storyboardState.board) return storyboardState.board;
    const p = storyboardState.partial;
    return p ? partialStoryboard(p.frames, p.intervalSecs, p.count, p.startIndex, p.tileW, p.tileH) : null;
  }, [storyboardState.board, storyboardState.partial]);

  // Native (mpv) video session: punch the CSS hole (see App.css
  // `.mpv-video-hole`) and keep the native layer aligned with the video
  // container. A ResizeObserver tracks size changes within a frame so the
  // native child follows a window/pane resize immediately — without it the
  // grown container's newly-exposed area flashes the transparent window until
  // the next poll. The 250ms poll still covers position-only changes (sidebar
  // collapse, dock moves) that ResizeObserver can't see.
  useEffect(() => {
    if (!playback.nativeVideoActive) return;
    let last = "";
    const push = () => {
      const container = videoContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const z = zoom.uiZoomRef.current || 1;
      const key = [rect.left, rect.top, rect.width, rect.height, z]
        .map((v) => Math.round(v * 100))
        .join(",");
      if (key === last) return;
      last = key;
      nativeEngine
        .setVideoBounds(rect.left * z, rect.top * z, rect.width * z, rect.height * z)
        .catch(console.error);
    };
    // Keep the hole opaque until bounds have settled + the first frame is up,
    // then reveal. A (re)establish re-arms it — video (re)start, or the
    // container moving when this effect re-runs on a view/fullscreen change — so
    // those transitions never expose the transparent window before the
    // async-positioned native child has caught up. Resize deliberately does NOT
    // re-arm it (see the ResizeObserver below), so the video stays visible and
    // tracks the drag instead of blanking. `videoReady` defaults false so the
    // very first render with the hole is already opaque (no gap before this
    // effect runs).
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    const armReveal = () => {
      setVideoReady(false);
      clearTimeout(readyTimer);
      readyTimer = setTimeout(() => setVideoReady(true), 250);
    };
    push();
    armReveal();
    const interval = setInterval(push, 250);
    const container = videoContainerRef.current;
    const ro = container
      ? new ResizeObserver(() => {
          // Track bounds every frame, but do NOT re-arm the reveal here.
          // Re-arming on every resize tick held the hole opaque (app bg) for
          // the whole drag + 250ms, which read as "the video turns black
          // while resizing". Keeping it revealed lets the native surface
          // track the resize live: on macOS the render layer repaints
          // synchronously at the new size (set_bounds handshake), on Windows
          // the child window follows via SetWindowPos and mpv repaints — so
          // there's content under the hole, not a blank.
          push();
        })
      : null;
    ro?.observe(container!);
    return () => {
      clearInterval(interval);
      ro?.disconnect();
      clearTimeout(readyTimer);
      setVideoReady(false);
    };
    // Re-run on view / fullscreen changes too: the video container is
    // repositioned when entering now-playing (theater) or fullscreen, so we
    // must re-read its bounds, push them immediately,
    // and re-point the ResizeObserver — otherwise the new container's bounds
    // lag until the next 250ms poll and the grown hole flashes the transparent
    // window. (These are the layout vars declared before this effect.)
  }, [playback.nativeVideoActive, library.view, playback.nativeFullscreen]);

  // Let the (opaque-by-default) body go transparent only when see-through is
  // actually wanted: the mini player, or a native video that is *presenting*.
  // Deliberately NOT gated on `videoReady` — that toggles during resize, which
  // would flip the whole window opaque↔transparent (a DWM recomposition flash)
  // and regress the resize case. So the body backstops only the not-yet-
  // presenting phase (startup, start/switch playing) so the desktop never
  // shows there; once presenting it stays transparent and the hole-cover
  // (`.mpv-video-ready`) handles resize on its own. See base.css.
  useEffect(() => {
    const seeThrough =
      mini.miniMode || (playback.nativeVideoActive && playback.nativeVideoPresenting);
    document.body.classList.toggle("window-transparent", seeThrough);
  }, [mini.miniMode, playback.nativeVideoActive, playback.nativeVideoPresenting]);

  // Video fullscreen is window fullscreen with no DOM :fullscreen state, so Escape must be
  // handled explicitly (capture phase so a focused list's Escape handling
  // doesn't swallow it). A panel open over fullscreen that closes on Escape
  // (`data-closes-on-escape`: the equalizer, the station timeline's "earlier"
  // panel) gets the key first — capture runs before it could, so this steps aside.
  useEffect(() => {
    if (!playback.nativeFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !escapeClosesPanel()) {
        e.preventDefault();
        e.stopPropagation();
        playback.toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [playback.nativeFullscreen]);

  // Same for the fullscreen visualizer — window fullscreen, so there is no DOM
  // :fullscreen state for the browser to unwind on Escape. Capture phase for the
  // same reason: a focused list would otherwise swallow the key.
  useEffect(() => {
    if (!audioFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !escapeClosesPanel()) {
        e.preventDefault();
        e.stopPropagation();
        toggleAudioFullscreen();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [audioFullscreen, toggleAudioFullscreen]);

  // Centered, cancelable "Retrieve" modal for user-triggered image/info fetches
  // (preview → Apply). Automatic background image fetching is unaffected.
  // Plugins that could find what the Retrieve modal didn't (images / info).
  // Filled further down (needs the app version); read only once a chain is
  // exhausted, and to keep the modal open while there are some to read.
  const retrieveSuggestionsRef = useRef<((m: RetrieveModalData) => ProviderSuggestion[]) | null>(null);
  const retrieve = useRetrieveModal(plugins.invokeImageFetch, plugins.invokeInfoFetch, {
    // Re-asked every countdown tick, so suggestions that land late still hold it.
    holdOpenWhenExhausted: (m) => (retrieveSuggestionsRef.current?.(m).length ?? 0) > 0,
  });
  // The two openers, not `retrieve`: the hook returns a fresh object every
  // render, and these callbacks feed the DetailViewActions memo.
  const { openInfo: retrieveOpenInfo, openImage: retrieveOpenImage } = retrieve;
  const fetchPluginGallery = plugins.fetchPluginGallery;
  const refreshGalleryForSuggestions = useCallback(() => {
    // TTL-cached: usually no network. A stale cached index would just suggest less.
    fetchPluginGallery().catch((e) => console.error("Failed to load the plugin gallery for provider suggestions:", e));
  }, [fetchPluginGallery]);
  const openRetrieveInfo = useCallback((args: OpenInfoArgs) => {
    refreshGalleryForSuggestions();
    retrieveOpenInfo(args);
  }, [retrieveOpenInfo, refreshGalleryForSuggestions]);

  // Wire up image resolver to handle image-resolve-request events (automatic
  // background fetching). User-triggered retrieval goes through `retrieve`.
  useImageResolver(plugins.invokeImageFetch);

  // Open the Retrieve modal for an entity image: gather the active providers
  // (priority order) and hand them to the modal for preview-then-apply.
  const beginRetrieveImage = useCallback(async (kind: "artist" | "album" | "tag", name: string, artistName?: string | null) => {
    refreshGalleryForSuggestions();
    try {
      const providers = await invoke<Array<[string, number, number]>>("get_image_providers", { entity: kind });
      retrieveOpenImage({ kind, name, artistName: artistName ?? null, providers, pluginNames: plugins.pluginNames });
    } catch (e) {
      console.error("Failed to load image providers:", e);
      retrieveOpenImage({ kind, name, artistName: artistName ?? null, providers: [], pluginNames: plugins.pluginNames });
    }
  }, [retrieveOpenImage, plugins.pluginNames, refreshGalleryForSuggestions]);

  // Build ordered stream resolver list from built-in + plugins + user ordering
  // Settings → Providers → Web search: usePlugins owns the order, Settings edits it.
  const webSearchSettings = useMemo(
    () => ({ providers: plugins.webSearchProviders, onChange: plugins.setWebSearchOrder, onReset: plugins.resetWebSearchOrder }),
    [plugins.webSearchProviders, plugins.setWebSearchOrder, plugins.resetWebSearchOrder],
  );
  // Settings → Providers → Context images, same arrangement.
  const contextImageSettings = useMemo(
    () => ({ providers: plugins.contextImageProviders, onChange: plugins.setContextImageOrder, onReset: plugins.resetContextImageOrder }),
    [plugins.contextImageProviders, plugins.setContextImageOrder, plugins.resetContextImageOrder],
  );

  useEffect(() => {
    const buildResolvers = async () => {
      const builtinLibrary = createLibraryStreamResolver();

      // Collect plugin stream resolvers from manifests
      const pluginResolvers: StreamResolver[] = [];
      for (const ps of plugins.pluginStates) {
        if (ps.status !== "active") continue;
        const srs = ps.manifest.contributes?.streamResolvers;
        if (!srs) continue;
        for (const sr of srs) {
          pluginResolvers.push({
            id: `${ps.id}:${sr.id}`,
            name: sr.name,
            source: ps.id,
            resolve: (title, artistName, albumName, durationSecs, opts) =>
              plugins.invokeStreamResolve(ps.id, sr.id, title, artistName, albumName, durationSecs, preferVideoRef.current, opts?.externalAudio ?? false, opts?.fresh ?? false),
          });
        }
      }

      // Apply user ordering from store
      const storedOrder = await store.get<Array<{ id: string; enabled: boolean }>>("streamResolverOrder");
      const allResolvers = [builtinLibrary, ...pluginResolvers];

      if (storedOrder) {
        const ordered: StreamResolver[] = [];
        for (const entry of storedOrder) {
          if (!entry.enabled) continue;
          const resolver = allResolvers.find((r) => r.id === entry.id);
          if (resolver) ordered.push(resolver);
        }
        for (const resolver of allResolvers) {
          if (!ordered.some((r) => r.id === resolver.id)) {
            ordered.push(resolver);
          }
        }
        streamResolversRef.current = ordered;
      } else {
        streamResolversRef.current = allResolvers;
      }
    };
    buildResolvers();
  }, [plugins.pluginStates, plugins.invokeStreamResolve, streamResolverOrderVersion]);


  // Seek-bar markers plugins drew for the playing track (api.playback.setMarkers),
  // per plugin. Stamped with the track key they were set for, and read only
  // while that key is still the current track, so a late answer can't land on
  // the next song. The track-started effect below also drops them, so going
  // back to a track doesn't resurrect its old ticks, and a plugin's unload
  // drops its own (clearSeekMarkers).
  const [seekMarkerState, setSeekMarkerState] = useState<{ trackKey: string; byPlugin: Record<string, SeekMarker[]> } | null>(null);
  const currentTrackKey = playback.currentTrack?.key ?? null;
  const seekMarkers = useMemo(
    () => (seekMarkerState && seekMarkerState.trackKey === currentTrackKey ? mergeSeekMarkers(seekMarkerState.byPlugin) : NO_SEEK_MARKERS),
    [seekMarkerState, currentTrackKey],
  );

  // A new current track: drop the last track's seek-bar ticks. (`track:started`
  // and `track_played` wait for real playback — `handleTrackStarted`.)
  const prevTrackKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const track = playback.currentTrack;
    if (track && track.key !== prevTrackKeyRef.current) {
      prevTrackKeyRef.current = track.key;
      // The last track's ticks are dropped here rather than only hidden, so
      // going back to it (A → B → A) can't bring them back unasked.
      setSeekMarkerState(null);
    }
  }, [playback.currentTrack]);

  useEffect(() => {
    const track = playback.currentTrack;
    if (track) {
      const parts = [track.artist_name, track.title].filter(Boolean);
      document.title = parts.length ? parts.join(" — ") : "Vibo";
    } else {
      document.title = "Vibo";
    }
  }, [playback.currentTrack]);

  const osMediaNextRef = useRef<() => void>(() => {});

  // A play crossed the scrobble threshold. Settings → Playback → Scrobbling decides who
  // hears about it, per media type: the local history (`record_play`) and each
  // plugin subscribed to `track:scrobbled`. Returns whether anyone was offered
  // the play: that settles it for usePlayback (the bar's checkmark — "this play
  // was scrobbled"); offered to nobody, it asks again next tick. Whether each
  // scrobbler actually took it is its status line in Settings → Playback →
  // Scrobbling, not the checkmark.
  function handleScrobble(track: QueueTrack): boolean {
    const settings = scrobbleSettingsRef.current;
    const defaults = scrobbleDefaultsRef.current;
    const isVideo = isVideoTrack(track);
    const song = { title: track.title, artist: track.artist_name ?? undefined };
    const local = scrobblerAccepts(settings, LOCAL_HISTORY_SCROBBLER, isVideo, defaults);
    if (local) {
      // Ranks change only when the history does, so refresh them once the
      // play is written — not before, or the read can beat the insert.
      invoke("record_play", { title: track.title, artistName: track.artist_name })
        .then(() => {
          refreshRanksFor(track);
          recordScrobblerStatus(LOCAL_HISTORY_SCROBBLER, { status: "sent" }, song);
        })
        .catch((e) => {
          console.error("Failed to record play:", e);
          recordScrobblerStatus(LOCAL_HISTORY_SCROBBLER, { status: "failed", message: errorText(e) }, song);
        });
    }
    const plugin = plugins.dispatchEventTo(
      "track:scrobbled",
      (pluginId) => scrobblerAccepts(settings, pluginId, isVideo, defaults),
      track,
    );
    for (const result of plugin.results) {
      void settleScrobbleResult(result, {
        record: (report) => recordScrobblerStatus(result.pluginId, report, song),
        describeError: errorText,
      });
    }
    return local || plugin.offered > 0;
  }
  function recordScrobblerStatus(
    id: string,
    report: ScrobbleReport,
    song: { title?: string; artist?: string } | null,
  ) {
    const now = Date.now();
    setScrobblerStatuses((prev) => withScrobblerStatus(prev, id, report, song, now));
  }
  function refreshRanksFor(track: QueueTrack) {
    Promise.all([
      invoke<number | null>("get_track_rank", { title: track.title, artistName: track.artist_name }),
      track.artist_name
        ? invoke<number | null>("get_artist_rank", { artistName: track.artist_name })
        : Promise.resolve(null),
    ]).then(([tRank, aRank]) => {
      // The user may have moved on while the play was being written.
      if (currentTrackRef.current?.key !== track.key) return;
      setTrackRank(tRank);
      setArtistRank(aRank);
    }).catch((e) => console.error("Failed to refresh ranks:", e));
  }
  useAssignRef(onScrobbleRef, handleScrobble);

  // Reset scroll position when view or selections change
  const currentSearchQuery = viewSearch.getQuery(library.view);
  useEffect(() => {
    // Skip when this change came from a back/forward nav restore — applyNavState
    // restores the saved scroll position itself, and resetting would clobber it.
    if (suppressScrollResetRef.current) {
      suppressScrollResetRef.current = false;
      return;
    }
    // Use rAF to ensure the new view's DOM has rendered
    requestAnimationFrame(() => {
      const sc = getScrollEl();
      if (sc) sc.scrollTop = 0;
    });
  }, [library.view, library.selectedArtist, library.selectedAlbum, library.selectedTag, library.selectedTrack, currentSearchQuery, getScrollEl]);

  const queuePlayTracks = queueHook.playTracks;
  /** A view's "Play" over a whole list (Library / History results). */
  const playList = useCallback(
    (tracks: Array<Track | QueueTrack>, context: PlaylistContext | null) =>
      queuePlayTracks(tracks, 0, context),
    [queuePlayTracks],
  );

  // Plugin views that search for themselves get a "Search “x” in X →" row in
  // Cmd+K (manifest `searchable`). Unfiltered, like `pluginViewList`: hiding a
  // view's nav entry never disabled the view. `handleOpenPluginView` is
  // declared further down, so the row reaches it through a ref.
  const searchableViews = useMemo(
    () => plugins.sidebarItemsUnfiltered
      .filter((i) => i.searchable)
      .map((i) => ({ pluginId: i.pluginId, viewId: i.id, label: i.label, icon: i.icon })),
    [plugins.sidebarItemsUnfiltered],
  );
  const openPluginViewRef = useRef<((pluginId: string, viewId: string, query?: string) => void) | null>(null);

  // Filled by useStationOpener, declared further down.
  const openStationAddressRef = useRef<((address: StationAddress) => void) | null>(null);
  const centralSearch = useCentralSearch({
    onPlayStation: plugins.canOpenStations
      ? (url) => openStationAddressRef.current?.({ url, name: null })
      : undefined,
    onDone: () => searchInputRef.current?.blur(),
    searchableViews,
    onOpenPluginView: (pluginId, viewId, query) => openPluginViewRef.current?.(pluginId, viewId, query),
    onPlayTrack: (track) => {
      queueHook.playTracks([track], 0);
    },
    onEnqueueTrack: (track) => {
      queueHook.enqueueTracks([track]);
    },
    onCommitSearch: (query) => {
      setSearchInitialQuery(query);
      setSearchQueryKey(k => k + 1);
      library.setView("search");
      library.clearDetailSelection();
    },
    onNavigateToArtist: (artistId) => {
      library.handleArtistClick(artistId);
    },
    onNavigateToAlbum: (albumId, artistId) => {
      library.handleAlbumClick(albumId, artistId);
    },
    searchProviders: plugins.searchProviders,
    runProviderSearch: plugins.invokePluginSearch,
    // A plugin search result is an external track like any other: convert, play
    // through the canonical queue action, then reconcile its like state against
    // the durable metadata-keyed store (same as every other plugin-track entry
    // point — see the playback bridge).
    onPlayPluginTrack: (track) => {
      queueOps.playNow(queueOpsDeps, [pluginTrackToQueueTrack(track)]);
    },
    onEnqueuePluginTrack: (track) => {
      queueOps.addToQueue(queueOpsDeps, [pluginTrackToQueueTrack(track)]);
    },
    // A catalog album/artist has no library id: open its page by name, which
    // resolves to the library row when there is one and builds the page from
    // the name when there isn't.
    onOpenPluginAlbum: (album) => {
      library.navigateToAlbumByName(album.title, album.artist_name ?? undefined).catch(console.error);
    },
    onOpenPluginArtist: (artist) => {
      library.navigateToArtistByName(artist.name).catch(console.error);
    },
    // Row hearts in the dropdown. `likeActions` is declared further down; these
    // closures only run on a click, long after it exists.
    likeActions: {
      onToggleTrackLike: (t) => { likeActions.handleToggleLike(t); },
      onToggleTrackDislike: (t) => { likeActions.handleToggleDislike(t); },
      onToggleArtistLike: (id) => { likeActions.handleToggleArtistLike(id); },
      onToggleArtistDislike: (id) => { likeActions.handleToggleArtistDislike(id); },
      onToggleAlbumLike: (id) => { likeActions.handleToggleAlbumLike(id); },
      onToggleAlbumDislike: (id) => { likeActions.handleToggleAlbumDislike(id); },
    },
  });

  useAssignRef(peekNextRef, queueHook.peekNext);
  useAssignRef(advanceIndexRef, queueHook.advanceIndex);

  // UI state
  const [clearing, setClearing] = useState(false);
  const [resyncProgress, setResyncProgress] = useState<ResyncProgress | null>(null);
  const [resyncComplete, setResyncComplete] = useState<{
    collectionId: number;
    collectionName: string;
    newTracks: number;
    removedTracks: number;
    error?: string;
  } | null>(null);
  const [detailTrack, setDetailTrack] = useState<Track | null>(null);
  const [showAddServer, setShowAddServer] = useState(false);
  const [deepLinkServer, setDeepLinkServer] = useState<{ kind?: MediaServerKind; name?: string; url: string; username: string; password: string } | null>(null);
  const [deepLinkInstall, setDeepLinkInstall] = useState<{ kind: "plugin" | "skin"; url: string } | null>(null);
  const [deepLinkMusicSource, setDeepLinkMusicSource] = useState<{ name: string; url: string } | null>(null);
  const [showAddMusicSource, setShowAddMusicSource] = useState(false);
  const [addSourceError, setAddSourceError] = useState<string | null>(null);
  const [publishTarget, setPublishTarget] = useState<{ trackIds?: number[]; collectionId?: number; defaultName?: string; trackCount?: number } | null>(null);
  const [mixtapePreviewPath, setMixtapePreviewPath] = useState<string | null>(null);
  const [mixtapeExportTracks, setMixtapeExportTracks] = useState<ExportTrack[] | null>(null);
  const [mixtapeExportDefaultTitle, setMixtapeExportDefaultTitle] = useState<string>("");
  const [mixtapeExportDefaultCover, setMixtapeExportDefaultCover] = useState<string | null>(null);
  const [mixtapeExportDefaultMetadata, setMixtapeExportDefaultMetadata] = useState<Record<string, string> | null>(null);
  const [mixtapeExportDefaultType, setMixtapeExportDefaultType] = useState<"custom" | "album" | "best_of_artist">("custom");

  const [deleteTagConfirm, setDeleteTagConfirm] = useState<{ id: number; name: string }[] | null>(null);

  const [backendTimings, setBackendTimings] = useState<TimingEntry[]>([]);

  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedSetting("sidebarCollapsed", false, restoredRef);
  const [queueCollapsed, setQueueCollapsed] = usePersistedSetting("queueCollapsed", false, restoredRef);
  const [sidebarWidth, setSidebarWidth] = usePersistedSetting("sidebarWidth", SIDEBAR_WIDTH_DEFAULT, restoredRef, { restore: restoreSidebarWidth });
  const [queueWidth, setQueueWidth] = usePersistedSetting("queueWidth", QUEUE_WIDTH_DEFAULT, restoredRef, { restore: restoreQueueWidth });

  // Queue drawer, fullscreen only — summoned by the bar's Queue button or Cmd+P,
  // and open until toggled again.
  //
  // Fullscreen has no room for a permanently-parked panel, hence a drawer. It
  // used to ALSO reveal itself whenever the pointer entered a 24px strip at the
  // right edge (hiding once the pointer cleared the whole drawer, so a single
  // boundary couldn't flicker it). That is **gone** (issue #125) and must not
  // come back: the right edge is on the way to everything up there — the corner
  // action row, the window controls — so a trip to any of them opened and shut
  // the drawer several times, and nothing about an invisible gesture explained
  // why the queue kept appearing. An explicit toggle is the whole feature.
  const [fsQueueOpen, setFsQueueOpen] = useState(false);
  const toggleFsQueuePin = useCallback(() => setFsQueueOpen((v) => !v), []);
  useEffect(() => {
    // Fullscreen-only state: left set, the drawer would be open before the next
    // entry asked for it.
    if (!audioFullscreen) setFsQueueOpen(false);
  }, [audioFullscreen]);
  const [searchViewModes, setSearchViewModes] = usePersistedSetting<SearchViewModes>("searchViewModes", { tracks: "list", albums: "tiles", artists: "tiles", tags: "tiles" }, restoredRef, { restore: restoreSearchViewModes });
  const [pluginViewMode, setPluginViewMode] = usePersistedSetting<PluginViewMode>("pluginViewMode", "list", restoredRef, { restore: restorePluginViewMode });
  // One-shot "open Extensions on this tab" (Settings → Dependencies → Open Tools).
  const [extTabRequest, setExtTabRequest] = useState<{ tab: ExtTab; seq: number; detailId?: string; configMode?: boolean } | null>(null);
  const [searchInitialQuery, setSearchInitialQuery] = useState<string | null>(null);
  const [searchQueryKey, setSearchQueryKey] = useState(0);
  // Bumped when a scan/sync changes the library's track population, so the
  // always-mounted SearchView re-runs its current (often empty) query instead of
  // showing stale results cached from an earlier (possibly empty) startup.
  const [searchLibraryKey, setSearchLibraryKey] = useState(0);
  // Monotonic counter bumped whenever a collection resync changes the library.
  // Drives Home's generic post-resync refresh (see useHome / HomeView).
  const [libraryRevision, setLibraryRevision] = useState(0);
  // Every Home revision bump also persists when it happened: the revision only
  // lives in memory, and Home is frozen while hidden, so a change made on
  // another view and followed by a quit would otherwise never reach Home's
  // cached shelves (see useHome's hydrate).
  const bumpLibraryRevision = () => {
    setLibraryRevision(k => k + 1);
    store.set("homeLibraryChangedAt", Date.now()).catch((e) => console.error("Failed to record library change for Home:", e));
  };
  // A station timeline's "in your library" badges were asked of the library as
  // it was: a scan or a download may have changed the answer.
  useEffect(() => {
    if (libraryRevision > 0) forgetStationLibrary();
  }, [libraryRevision]);
  // Bumped when plays were deleted from outside the History view (the control
  // API); the view patches its own deletions in place.
  const [historyReloadKey, setHistoryReloadKey] = useState(0);
  // Home's shelves read history too, and refresh by the library revision.
  // Plays were removed from or imported into the history: the playing song's
  // ranks and play count, and Home, read it again.
  const handleHistoryChanged = () => {
    setHistoryRevision(k => k + 1);
    bumpLibraryRevision();
  };
  const [searchDeletedBatch, setSearchDeletedBatch] = useState<{ ids: number[]; key: number }>({ ids: [], key: 0 });
  const [searchDeletedTagBatch, setSearchDeletedTagBatch] = useState<{ ids: number[]; key: number }>({ ids: [], key: 0 });
  const [searchBulkEditKey, setSearchBulkEditKey] = useState(0);

  // What the shared tag ops (utils/tagOps.ts) tell the app after a write, for
  // the plugin API, the control API and in-app quick tags (TagOpsContext).
  // Both kinds go through one coalescing scheduler (utils/coalescedRefresh.ts):
  // a DB-only add doesn't recount, so "tags" runs the tags-only recount first;
  // "files" reloads the track list too. A burst — the auto-tagger's
  // full-library pass fires one bulkUpdateTracks per artist/album/year at once
  // — costs one run, and a long scan still refreshes every few seconds.
  const { loadLibrary, loadTracks } = library;
  const libraryRefreshRef = useLatestRef<{ loadLibrary: () => Promise<void> | void; loadTracks: () => Promise<void> | void }>({ loadLibrary, loadTracks });
  const [libraryRefresh] = useState(() => createCoalescedRefresh(async ({ tags, files }) => {
    if (tags) {
      try {
        await invoke("refresh_tag_counts");
      } catch (e) {
        console.error("Failed to recount tags:", e);
      }
    }
    libraryRefreshRef.current.loadLibrary();
    if (files) {
      // A file write (tags, a replaced file) changes its size; queue rows look
      // theirs up again rather than showing the old one.
      forgetFileSizes();
      libraryRefreshRef.current.loadTracks();
      setSearchBulkEditKey((k) => k + 1);
    }
  }, { delayMs: 750, maxWaitMs: 5000 }));
  useEffect(() => () => libraryRefresh.cancel(), [libraryRefresh]);
  // After a file-metadata write renamed tracks (Edit Properties, a plugin's or
  // the control API's bulk update), the queue copies of those rows and the
  // playing track take the rows' new names — the queue holds its own copy of
  // each track's names, which the library reload never touches. Only renames
  // reach here (`filesWritten`'s ids), so a tag-only write can't overwrite an
  // entry's Edit info names. Ids are gathered and read once per burst, on a
  // much shorter wait than the library reload, since this is what the user
  // is looking at right after Save.
  const renamedTrackIdsRef = useRef(new Set<number>());
  const refreshQueueFromLibraryRef = useLatestRef(async () => {
    const ids = [...renamedTrackIdsRef.current];
    renamedTrackIdsRef.current.clear();
    if (ids.length === 0) return;
    try {
      const rows = await invoke<Track[]>("get_tracks_by_ids", { ids });
      queueHook.refreshFromLibrary(rows);
      playback.setCurrentTrack(prev => (prev ? withLibraryNames(prev, rows) : prev));
    } catch (e) {
      console.error("Failed to refresh queue entries after a file write:", e);
    }
  });
  const [queueRenameRefresh] = useState(() => createCoalescedRefresh(
    () => { void refreshQueueFromLibraryRef.current(); },
    { delayMs: 100, maxWaitMs: 1000 },
  ));
  useEffect(() => () => queueRenameRefresh.cancel(), [queueRenameRefresh]);
  const tagOpsDeps = useMemo<TagOpsDeps>(() => ({
    tagsChanged: () => libraryRefresh.request("tags"),
    filesWritten: (renamedTrackIds) => {
      libraryRefresh.request("files");
      if (renamedTrackIds && renamedTrackIds.length > 0) {
        for (const id of renamedTrackIds) renamedTrackIdsRef.current.add(id);
        queueRenameRefresh.request("files");
      }
    },
  }), [libraryRefresh, queueRenameRefresh]);

  // Updater
  const updater = useAppUpdater(betaUpdates ? "beta" : "stable", playback.handleStop, notify);

  // What the Retrieve modal offers once its chain came back empty: plugins that
  // supply this kind of image / this information type (utils/providerSuggestions).
  const retrieveSuggestions = useCallback((m: RetrieveModalData): ProviderSuggestion[] => {
    const base = { pluginStates: plugins.pluginStates, gallery: plugins.galleryPlugins ?? [], appVersion: updater.appVersion };
    if (m.kind === "image") {
      if (m.entityKind === "track") return [];
      return suggestImageProviders({ ...base, entity: m.entityKind });
    }
    return m.infoTypeId ? suggestInfoProviders({ ...base, typeId: m.infoTypeId }) : [];
  }, [plugins.pluginStates, plugins.galleryPlugins, updater.appVersion]);
  useAssignRef(retrieveSuggestionsRef, retrieveSuggestions);

  // Extensions → one plugin's page (installed or gallery-only), for the
  // "these plugins could find it" suggestions. Installing / switching it on
  // stays the user's step there.
  // A lyrics review ended — Save or Discard in the editor: tell the plugin
  // that sent the draft (`api.ui.onAction("review-lyrics:closed")`), so it
  // never has to guess the outcome from lyric saves.
  const dispatchUIActionForDrafts = plugins.dispatchUIAction;
  useEffect(() => onLyricsDraftClosed((o) => {
    dispatchUIActionForDrafts(o.pluginId, "review-lyrics:closed", { title: o.title, artistName: o.artistName, outcome: o.outcome });
  }), [dispatchUIActionForDrafts]);

  const showPluginInExtensions = useCallback((pluginId: string, configMode = false) => {
    setExtTabRequest((prev) => ({ tab: "plugins", seq: (prev?.seq ?? 0) + 1, detailId: pluginId, configMode }));
    library.setView("extensions");
    library.setSelectedArtist(null);
    library.setSelectedAlbum(null);
    library.setSelectedTag(null);
  }, [library]);

  // Skins
  const skins = useSkins(notify);

  // Extensions
  // Plugins waiting for the user's word on their permissions, asked one at a
  // time (PluginPermissionPrompt). Fed by updates that brought a new
  // permission and by installs without a dialog of their own; gallery installs
  // ask in their install dialog. De-duplicated by plugin id.
  const [permissionQueue, setPermissionQueue] = useState<PermissionRequest[]>([]);
  const enqueuePermissionRequests = useCallback((requests: PermissionRequest[]) => {
    setPermissionQueue((prev) => {
      const seen = new Set(prev.map((r) => r.pluginId));
      return [...prev, ...requests.filter((r) => !seen.has(r.pluginId))];
    });
  }, []);
  const extensionsHook = useExtensions({
    pluginStates: plugins.pluginStates,
    installedSkins: skins.installedSkins,
    activeSkinId: skins.activeSkinId,
    gallerySkins: skins.gallerySkins,
    galleryPlugins: plugins.galleryPlugins || [],
    onTogglePlugin: (id: string) => {
      const plugin = plugins.pluginStates.find(p => p.id === id);
      if (plugin) {
        // A plugin waiting on permission approval is switched on, just not
        // running yet — pressing the toggle must turn it off, not "enable" it again.
        const switchedOn = plugin.status === "active" || plugin.status === "needs-approval";
        return plugins.togglePlugin(id, !switchedOn);
      }
    },
    onReloadPlugin: plugins.reloadPlugin,
    onDeletePlugin: plugins.deletePlugin,
    onInstallPluginFromGallery: plugins.installFromGallery,
    onInstallSkinFromGallery: skins.installFromGallery,
    onDeleteSkin: skins.deleteSkin,
    onApplySkin: skins.applySkin,
    onFetchPluginGallery: plugins.fetchPluginGallery,
    onFetchSkinGallery: skins.fetchGallery,
    onReloadAllPlugins: plugins.reloadAllPlugins,
    onNotify: notify,
    getPermissionsToApprove: plugins.permissionsToApprove,
    onPermissionsNeeded: enqueuePermissionRequests,
  });

  // Right-click on a plugin's sidebar entry: details / disable / uninstall —
  // the Extensions view's own actions (same busy modal, same confirmation),
  // reachable without going there first. Read off the Extensions view's own
  // item so both surfaces agree on what can be uninstalled.
  const [navUninstallPrompt, setNavUninstallPrompt] = useState<{ id: string; name: string; revertsToBuiltin: boolean } | null>(null);
  const pluginStatesRef = useLatestRef(plugins.pluginStates);
  const viewRef = useLatestRef(library.view);
  // Taking a plugin away while its own view is open would leave the main pane
  // on a view nothing renders any more — go Home first.
  const leavePluginView = useCallback((pluginId: string) => {
    if (viewRef.current.startsWith(`plugin:${pluginId}:`)) {
      library.setView("home");
      library.clearDetailSelection();
    }
  }, [viewRef, library]);
  const { allExtensions, busyMessage: extBusyMessage, toggleEnabled: extToggleEnabled, uninstall: extUninstall } = extensionsHook;
  const handlePluginNavContextMenu = useCallback((item: PluginSidebarItem, x: number, y: number) => {
    const ext = allExtensions.find((e) => e.kind === "plugin" && e.id === item.pluginId);
    if (!ext) return;
    const revertsToBuiltin = !!ext.revertsToBuiltin;
    const specs = buildPluginNavMenuSpecs({
      canUninstall: ext.source !== "builtin",
      revertsToBuiltin,
      busy: extBusyMessage !== null,
      onDetails: () => showPluginInExtensions(ext.id),
      onDisable: () => {
        // The menu was built from a snapshot; toggleEnabled flips whatever the
        // state is now, so a plugin switched off meanwhile must not come back on.
        const status = pluginStatesRef.current.find((p) => p.id === ext.id)?.status;
        if (status !== "active" && status !== "needs-approval") return;
        leavePluginView(ext.id);
        void extToggleEnabled(ext.id, "plugin");
      },
      onUninstall: () => setNavUninstallPrompt({ id: ext.id, name: ext.name, revertsToBuiltin }),
    });
    showNativeMenu(x, y, specs).catch((e) => console.error("Failed to show plugin sidebar menu:", e));
  }, [allExtensions, extBusyMessage, extToggleEnabled, showPluginInExtensions, pluginStatesRef, leavePluginView]);

  // Gallery installs an AI assistant asks for (control API extensions.install):
  // the app's own dialog asks the user, then runs the Extensions view's flow.
  const assistantInstall = useAssistantInstall({
    installPlugin: plugins.installFromGallery,
    installSkin: skins.installFromGallery,
    togglePlugin: plugins.togglePlugin,
    approvePermissions: plugins.approvePermissions,
    permissionsToApprove: plugins.permissionsToApprove,
    permissionReasonsFor: plugins.permissionReasonsFor,
  });

  // Update notice banner (top of the content column). The sidebar's Settings
  // dot stays as the quiet fallback; this is the loud half, because Settings is
  // a page nobody opens unprompted — so a release announced only there was, for
  // most users, announced nowhere. Dismissals are keyed by *what* was announced
  // (see utils/updateNotice.ts), so waving one away doesn't silence the next.
  const [updateNoticeDismissed, setUpdateNoticeDismissed] = usePersistedSetting<UpdateNoticeDismissals>(
    "updateNoticeDismissed", {}, restoredRef,
  );
  // Vibo's own copies with a newer release — the same gate as the Tools row's
  // Update button (a copy from another source shows Reinstall there instead).
  // A tool the user let update itself is left out: it isn't theirs to click.
  const toolUpdates = useMemo((): ToolUpdate[] => announcedToolUpdates(
    dependencies.updates,
    dependencies.autoUpdate,
    (name) => dependencies.services[name]?.some((s) => s.running) ?? false,
  ), [dependencies.updates, dependencies.services, dependencies.autoUpdate]);
  // Which tool versions the notice has announced lately, so a tool that
  // updates all the time (yt-dlp nightly) can be offered automatic updates.
  // Not authorization — only when to ask; the switch itself is Rust's.
  const [toolUpdateSightings, setToolUpdateSightings] = usePersistedSetting<ToolUpdateSightings>(
    "toolUpdateSightings", {}, restoredRef, { restore: coerceToolSightings },
  );
  useEffect(() => {
    if (toolUpdates.length === 0) return;
    setToolUpdateSightings((prev) => recordToolSightings(prev, toolUpdates, Date.now()));
  }, [toolUpdates, setToolUpdateSightings]);
  const autoUpdateOffer = useMemo(
    () => pickAutoUpdateOffer(toolUpdates, toolUpdateSightings, dependencies.autoUpdate, Date.now()),
    [toolUpdates, toolUpdateSightings, dependencies.autoUpdate],
  );
  const [autoUpdateOfferError, setAutoUpdateOfferError] = useState<string | null>(null);
  // Both are stable callbacks; `dependencies` itself is a new object every
  // render, so depending on it would rebuild the offer (and the banner) each time.
  const { setAutoUpdate: setToolAutoUpdate, declineAutoUpdateOffer } = dependencies;
  const autoUpdateOfferProps = useMemo(() => {
    if (!autoUpdateOffer) return null;
    return {
      name: autoUpdateOffer,
      error: autoUpdateOfferError,
      onAccept: () => {
        setAutoUpdateOfferError(null);
        setToolAutoUpdate(autoUpdateOffer, true).catch((e) => {
          console.error("Failed to turn on automatic updates:", e);
          setAutoUpdateOfferError(e instanceof Error ? e.message : String(e));
        });
      },
      onDecline: () => {
        setAutoUpdateOfferError(null);
        declineAutoUpdateOffer(autoUpdateOffer).catch(console.error);
      },
    };
  }, [autoUpdateOffer, autoUpdateOfferError, setToolAutoUpdate, declineAutoUpdateOffer]);
  const updateNotice = useMemo(() => resolveUpdateNotice({
    appUpdate: updater.updateState.available,
    extensionUpdates: extensionsHook.updates,
    toolUpdates,
    dismissed: updateNoticeDismissed,
  }), [updater.updateState.available, extensionsHook.updates, toolUpdates, updateNoticeDismissed]);
  // The extension batch itself throwing (its per-extension failures show in its
  // own result modal): kept until the next attempt, and shown only while the
  // notice still announces extensions. Tool failures live in
  // `dependencies.installErrors`, which the Tools tab reads too.
  const [extensionsUpdateFailure, setExtensionsUpdateFailure] = useState<string | null>(null);
  const [noticeBusy, setNoticeBusy] = useState(false);
  const handleUpdateNoticeUpdate = useCallback(async () => {
    if (!updateNotice) return;
    setNoticeBusy(true);
    setExtensionsUpdateFailure(null);
    const failed: string[] = [];
    let extensionsFailed = false;
    // The user said no to an unverified download: not a failure, but the rest
    // of "Update all" (the app's relaunch above all) must not go ahead on it.
    let declined = false;
    try {
      for (const part of updateAllOrder(updateNotice)) {
        if (declined) break;
        if (part === "tools") {
          for (const item of updateNotice.items.filter((i) => i.kind === "tools")) {
            try {
              if ((await dependencies.installDep(item.name)) === null) {
                declined = true;
                break;
              }
            } catch (e) {
              // Recorded per tool in `dependencies.installErrors`.
              console.error(`Failed to update ${item.name}:`, e);
              failed.push(item.name);
            }
          }
        } else if (part === "extensions") {
          try {
            // Its own failures show in its result modal.
            if ((await extensionsHook.updateAll()).length > 0) extensionsFailed = true;
          } catch (e) {
            console.error("Failed to update extensions:", e);
            failed.push("extensions");
            setExtensionsUpdateFailure(`Couldn't update extensions: ${e instanceof Error ? e.message : String(e)}`);
          }
        } else if (failed.length === 0 && !extensionsFailed) {
          // Last: the app relaunches when it's done — so not after a failure,
          // which the relaunch would wipe before anyone read it.
          await updater.handleInstallUpdate();
        }
      }
    } catch (e) {
      console.error("Failed to install updates:", e);
    } finally {
      setNoticeBusy(false);
    }
  }, [updateNotice, dependencies, extensionsHook, updater]);
  // What the banner says went wrong: only about parts it is announcing now, so
  // a failure can't outlive its update and ride along on the next notice.
  const updateNoticeFailure = useMemo((): string | null => {
    if (!updateNotice) return null;
    const tools = updateNotice.items
      .filter((i) => i.kind === "tools")
      .flatMap((i) => {
        const error = dependencies.installErrors[i.name];
        return error?.stage === "install" ? [`${i.name}: ${error.message}`] : [];
      });
    if (tools.length > 0) return `Couldn't update ${tools.join("; ")}`;
    if (extensionsUpdateFailure && updateNotice.parts.includes("extensions")) return extensionsUpdateFailure;
    return null;
  }, [updateNotice, dependencies.installErrors, extensionsUpdateFailure]);
  // Height of the update strip, so the Now Playing video theater (absolute over
  // the whole `.main`) starts below it instead of covering its buttons.
  const [updateNoticeHeight, setUpdateNoticeHeight] = useState(0);
  const handleDismissUpdateNotice = useCallback(() => {
    if (!updateNotice) return;
    setUpdateNoticeDismissed(prev => dismissNotice(prev, updateNotice));
  }, [updateNotice, setUpdateNoticeDismissed]);

  // Stable wrapper so switchToProfile's identity doesn't churn per render.
  const saveStoreNow = useCallback(() => store.save(), []);
  const profileSwitch = useProfileSwitch({
    restoredRef,
    flushQueue: queueHook.flushNow,
    saveStore: saveStoreNow,
    notify,
  });

  // Profile-switch handoff: a second launch with --profile <other> (e.g. a
  // profile shortcut double-clicked while the app runs) forwards through the
  // single-instance callback. The backend stash is the single consumption
  // point (pull-once take()); the event is only a nudge — so a request is
  // never delivered twice, even when an event-path attempt fails and the
  // stash would otherwise replay it. Requests arriving before the deferred
  // queue restore has been applied stay stashed and are consumed at the end
  // of the apply-pending-restore effect below: switching earlier would flush
  // the still-empty queueRef over the profile's saved manifest. allowCreate
  // gives warm shortcuts cold-start parity — a manually deleted profile is
  // recreated empty, matching a cold launch.
  const restoreAppliedRef = useRef(false);
  const consumePendingProfileSwitch = useCallback(() => {
    invoke<string | null>("get_pending_profile_switch")
      .then((name) => {
        if (name) profileSwitch.switchToProfile(name, { allowCreate: true });
      })
      .catch((e) => console.error("Failed to check pending profile switch:", e));
  }, [profileSwitch.switchToProfile]);

  useEffect(() => {
    return subscribe<string>("profile-switch-requested", () => {
      if (!restoreAppliedRef.current) return; // stash consumed after restore applies
      consumePendingProfileSwitch();
    });
  }, [consumePendingProfileSwitch]);

  // Vibo is quitting while a plugin program that asked not to outlive it runs
  // (quit_handshake.rs): let each plugin stop its own, then let the quit go on.
  // Rust stops whatever is left after 5s either way.
  const runAppQuittingRef = useLatestRef(plugins.runAppQuitting);
  useEffect(() => {
    return subscribe("app-quitting", () => {
      runAppQuittingRef.current()
        .catch((e) => console.error("Plugins' quit handlers failed:", e))
        .finally(() => {
          invoke("app_quit_ready").catch((e) => console.error("Failed to let the quit go on:", e));
        });
    });
  }, [runAppQuittingRef]);

  // True while a now-playing-bar like/dislike write is in flight, used to
  // disable the bar's like control as a visual cue (the hook already guards the
  // double-click race functionally).
  const [likeBusy, setLikeBusy] = useState(false);

  // Like actions
  // The one answer to "is this song liked?" for every heart (see
  // utils/trackLikeStore.ts). Loaded once, kept current from entity-likes-changed.
  const [trackLikeStore] = useState(() => new TrackLikeStore());
  useTrackLikeStoreSync(trackLikeStore);
  useTrackLikeCopySync(trackLikeStore, { setLibraryTracks: library.setTracks });

  const likeActions = useLikeActions({
    library: {
      artists: library.artists,
      albums: library.albums,
      tags: library.tags,
      setArtists: library.setArtists,
      setAlbums: library.setAlbums,
      setTags: library.setTags,
    },
    plugins: {
      dispatchEvent: plugins.dispatchEvent,
    },
    notify,
    likeStore: trackLikeStore,
  });

  // The library's track population changed (scan, sync, collection
  // enable/disable/remove): re-run SearchView's active query (it holds its own
  // results — see searchLibraryKey), bump Home's revision, and re-resolve the
  // queue's cached `libraryId`s. The last one is not an optimization:
  // `tracks.id` is a reusable SQLite rowid, so any of these mutations can leave
  // a cached id silently addressing a deleted — or worse, a *different* — row,
  // and a non-null id means no consumer ever falls back to the path lookup.
  // `currentTrack` is playback's own copy of its queue entry, so it's patched
  // here from the same bulk lookup.
  const notifyLibraryChanged = () => {
    // Queue rows look their size up from the library; a rescan can change it.
    forgetFileSizes();
    setSearchLibraryKey(k => k + 1);
    bumpLibraryRevision();
    void queueHook.reconcileLibraryIds().then(idByPath => {
      if (!idByPath) return;
      playback.setCurrentTrack(prev => {
        if (!prev?.path) return prev;
        const id = idByPath.get(prev.path) ?? null;
        return (prev.libraryId ?? null) === id ? prev : { ...prev, libraryId: id };
      });
    });
  };

  // Collection actions
  const collectionActions = useCollectionActions({
    library: {
      loadLibrary: library.loadLibrary,
      loadTracks: library.loadTracks,
    },
    playback: {
      currentTrack: playback.currentTrack,
      handleStop: playback.handleStop,
    },
    queueHook: {
      queue: queueHook.queue,
      removeMultiple: queueHook.removeMultiple,
      rewritePathPrefix: queueHook.rewritePathPrefix,
    },
    collections: library.collections,
    onLibraryChanged: notifyLibraryChanged,
    // The one result slot goes, whichever collection it was for — like the
    // backend's first progress event does — or another collection's error
    // would show on this run's row and in the caption bar until then.
    onResyncStarting: () => setResyncComplete(null),
    onResyncFailed: (collectionId, collectionName, error) =>
      setResyncComplete({ collectionId, collectionName, newTracks: 0, removedTracks: 0, error }),
  });
  // What every progress surface shows: the backend's progress, or — from the
  // click until its first event — the resync just asked for, as "Connecting…".
  const displayedResync = displayedResyncProgress(resyncProgress, collectionActions.resyncingCollection);

  const tagImageCache = useImageCache("tag");

  // The menus' Get lyrics / Get image: a pick from the providers the user has
  // switched on, confirmed in the Retrieve modal's "get" mode (never applied
  // without a click; Add, or Replace beside the current value).
  const getMenuProviders = useGetMenuProviders(plugins.pluginStates);
  const refreshGetMenuProviders = getMenuProviders.refresh;
  const openGetLyrics = useCallback((track: GetLyricsTrack, providerKey: string | null) => {
    openRetrieveInfo({
      infoTypeId: "lyrics",
      label: "lyrics",
      displayKind: getMenuProviders.lyrics?.displayKind ?? "lyrics",
      entity: { kind: "track", id: 0, name: track.title, artistName: track.artistName ?? undefined, albumTitle: track.albumTitle ?? undefined, path: track.path ?? undefined, durationSecs: track.durationSecs ?? undefined },
      providers: getMenuProviders.lyrics?.providers ?? [],
      pluginNames: plugins.pluginNames,
      mode: "get",
      onlyProvider: providerKey,
    });
  }, [openRetrieveInfo, getMenuProviders.lyrics, plugins.pluginNames]);
  const openGetImage = useCallback((kind: "artist" | "album" | "tag", name: string, artistName: string | null, providerKey: string | null) => {
    refreshGalleryForSuggestions();
    const cache = kind === "artist" ? artistImageCache : kind === "album" ? albumImageCache : tagImageCache;
    retrieveOpenImage({
      kind, name, artistName,
      providers: getMenuProviders.images[kind],
      pluginNames: plugins.pluginNames,
      mode: "get",
      onlyProvider: providerKey,
      // No fetch: what's on disk now is what a Replace would replace.
      currentImageSrc: resolveImageSrc(cache.peekImage(name, artistName)),
    });
  }, [retrieveOpenImage, refreshGalleryForSuggestions, artistImageCache, albumImageCache, tagImageCache, getMenuProviders.images, plugins.pluginNames]);
  const getMenus = useMemo((): GetMenus => ({
    lyrics: infoProviderChoices(getMenuProviders.lyrics?.providers ?? [], plugins.pluginNames),
    images: {
      artist: imageProviderChoices(getMenuProviders.images.artist, "artist", plugins.pluginNames),
      album: imageProviderChoices(getMenuProviders.images.album, "album", plugins.pluginNames),
      tag: imageProviderChoices(getMenuProviders.images.tag, "tag", plugins.pluginNames),
    },
    openLyrics: openGetLyrics,
    openImage: openGetImage,
  }), [getMenuProviders.lyrics, getMenuProviders.images, plugins.pluginNames, openGetLyrics, openGetImage]);


  // After the Retrieve modal applies a new image, drop the cached entry so the
  // displayed art (cards, hero, now-playing) re-resolves from disk.
  useEffect(() => {
    const onApplied = (e: Event) => {
      const detail = (e as CustomEvent).detail as { kind: "artist" | "album" | "tag"; name: string; artistName?: string | null };
      if (detail.kind === "artist") artistImageCache.invalidate(detail.name);
      else if (detail.kind === "album") albumImageCache.invalidate(detail.name, detail.artistName ?? null);
      else tagImageCache.invalidate(detail.name);
    };
    window.addEventListener("retrieve:image-applied", onApplied);
    return () => window.removeEventListener("retrieve:image-applied", onApplied);
  }, [artistImageCache, albumImageCache, tagImageCache]);

  const playActions = usePlayActions({
    playTracks: queueHook.playTracks,
    enqueueTracks: queueHook.enqueueTracks,
    // Guarded append — a backfill continues a play the user already made.
    // See useQueue.appendToPlaySession.
    appendToPlaySession: queueHook.appendToPlaySession,
    beginLoadingPlay: (info) => {
      playback.noteUserAct();
      return queueHook.beginLoadingPlay(info);
    },
    isLoadingPlayLive: queueHook.isLoadingPlayLive,
    endLoadingPlay: queueHook.endLoadingPlay,
    setPlaylistContext: queueHook.setPlaylistContext,
    albums: library.albums,
    artists: library.artists,
    tags: library.tags,
    getAlbumImage: albumImageCache.getImage,
    getArtistImage: artistImageCache.getImage,
    getTagImage: tagImageCache.getImage,
    notify,
    radioOptions,
    invokeInfoFetch: plugins.invokeInfoFetch,
    pluginNames: plugins.pluginNames,
  });
  useAssignRef(playWithBackfillRef, playActions.playWithBackfill);

  // Mini search drives both useMiniMode's window resize (via onOpen/ClosePanel)
  // and the keyboard trigger's "already open?" guard (via miniSearch.isOpen).
  const miniSearch = useMiniSearch({
    onPlayTrack: (track) => { queueHook.playTracks([track], 0); },
    onEnqueueTrack: (track) => { queueHook.enqueueTracks([track]); },
    // Album/artist picks open the detail page, which only exists in the main
    // window — so leave mini mode first, then navigate.
    openAlbum: (albumId, artistId) => {
      if (mini.miniModeRef.current) mini.toggleMiniMode();
      library.handleAlbumClick(albumId, artistId);
    },
    enqueueAlbum: (albumId) => { playActions.enqueueAlbum(albumId); },
    openArtist: (artistId) => {
      if (mini.miniModeRef.current) mini.toggleMiniMode();
      library.handleArtistClick(artistId);
    },
    enqueueArtist: (artistId) => { playActions.enqueueArtist(artistId); },
    onOpenPanel: () => { mini.openSearchPanel(); },
    onClosePanel: () => { mini.closeSearchPanel(); },
    likeActions: {
      onToggleTrackLike: (t) => { likeActions.handleToggleLike(t); },
      onToggleTrackDislike: (t) => { likeActions.handleToggleDislike(t); },
      onToggleArtistLike: (id) => { likeActions.handleToggleArtistLike(id); },
      onToggleArtistDislike: (id) => { likeActions.handleToggleArtistDislike(id); },
      onToggleAlbumLike: (id) => { likeActions.handleToggleAlbumLike(id); },
      onToggleAlbumDislike: (id) => { likeActions.handleToggleAlbumDislike(id); },
    },
  });

  // Leaving mini mode must clear any open search panel, otherwise a stale
  // miniSearch.isOpen renders the panel clipped inside the resting-height
  // window on the next mini-mode entry.
  useEffect(() => {
    if (!mini.miniMode && miniSearch.isOpen) miniSearch.close();
  }, [mini.miniMode, miniSearch.isOpen, miniSearch.close]);

  // Windows answers taskbar-button clicks inside the window proc, before it can
  // ask the webview anything — so it needs these two flags up front. See
  // `taskbar_win.rs`; a no-op on macOS/Linux.
  useEffect(() => {
    invoke("set_window_behavior", {
      miniMode: mini.miniMode,
      minimizeToMini: minimizeToMiniPlayer,
    }).catch(console.error);
  }, [mini.miniMode, minimizeToMiniPlayer]);

  // The OS Now Playing entry + media keys (Control Center / F7–F9 on macOS,
  // the media flyout + keyboard keys on Windows). The webview's mediaSession
  // can't do this: it only reaches the OS while an HTML media element plays,
  // and playback is libmpv-only.
  useOsMediaControls({
    // A station shows the song on the air, with the station as its album.
    track: livePlaying && playingTrack && streamTitle
      ? { ...playingTrack, title: songPlaying?.title ?? streamTitle, artist_name: songPlaying?.artist_name ?? null, album_title: playingTrack.title }
      : playingTrack,
    playing: playback.playing,
    stopped: playback.stopped,
    rate: livePlaying ? 1 : playback.playbackRate,
    durationSecs: playback.durationSecs,
    video: playingTrack ? isVideoTrack(playingTrack) : false,
    artwork: artTrack?.image_url ?? nowPlayingArtPath,
    actions: {
      togglePlayPause: () => playback.handlePause(),
      next: () => osMediaNextRef.current(),
      previous: () => queueHook.playPrevious(),
      stop: () => playback.handleStop(),
      seek: (secs) => playback.handleSeek(secs),
    },
  });

  // Context menu actions
  const showNativeMenuRef = useRef<((state: import("./types/contextMenu").ContextMenuState) => void) | null>(null);
  const handleExportAsMixtapeRef = useRef<((trackIds: number[], defaultTitle?: string) => void) | null>(null);
  const openPublishMusicSourceRef = useRef<((trackIds: number[]) => void) | null>(null);
  const openEditTrackInfoRef = useRef<((queueIndex: number) => void) | null>(null);
  // Assigned after handleNext/refs are defined; the wrapper below keeps the deps
  // object stable while reaching the live implementation.
  const currentTrackDeletedRef = useRef<(indices: number[]) => void>(() => {});

  const contextMenuActions = useContextMenuActions({
    library: {
      tracks: library.tracks,
      artists: library.artists,
      albums: library.albums,
      setTracks: library.setTracks,
      loadLibrary: library.loadLibrary,
      loadTracks: library.loadTracks,
    },
    queueHook: {
      playTracks: queueHook.playTracks,
      enqueueTracks: queueHook.enqueueTracks,
      removeMultiple: queueHook.removeMultiple,
      moveToTop: queueHook.moveToTop,
      moveToBottom: queueHook.moveToBottom,
      queue: queueHook.queue,
      addToQueue: queueHook.addToQueue,
      flushNow: queueHook.flushNow,
    },
    playback: {
      currentTrack: playback.currentTrack,
      handleStop: playback.handleStop,
    },
    playActions,
    queueCollapsed,
    setQueueCollapsed,
    confirmTrashDelete,
    onTracksDeleted: (deletedIds: number[]) => {
      // Accumulate rather than replace: SearchView is frozen while hidden
      // (FreezeWhileHidden) and processes only the tail it hasn't seen yet, so
      // a replaced batch delivered while frozen would be lost when the next
      // one overwrote it — leaving deleted tracks visible in its results.
      setSearchDeletedBatch(prev => ({ ids: [...prev.ids, ...deletedIds], key: prev.key + 1 }));
      for (const id of deletedIds) {
        videoFrameQueueRef.current?.evict(id);
      }
      // A deletion changes the library's track population, so refresh Home too —
      // otherwise a deleted track lingers on content shelves (Recently added,
      // Never played, …) until the next resync / manual refresh / 24h staleness.
      // Bumping the revision re-runs the generic shelf refresh (all shelves, no
      // per-shelf wiring). We only bump the Home revision here (not the full
      // notifyLibraryChanged) because SearchView already handles deletes via the
      // searchDeletedBatch above.
      bumpLibraryRevision();
    },
    onCurrentTrackDeleted: (indices) => currentTrackDeletedRef.current(indices),
    onShowMenu: (state) => showNativeMenuRef.current?.(state),
  });

  // Radio stations from outside the app: a viboplr://station link, a .pls /
  // .m3u opened or dropped, an address pasted into Cmd+K (utils/stationOpen.ts).
  const stationOpener = useStationOpener({
    restoreAppliedRef,
    pluginsReady: plugins.pluginsLoaded,
    askPlugin: plugins.openStation,
    userActMark: playback.userActMark,
    playStations: (stations) => {
      const [first, ...rest] = stations.map(pluginTrackToQueueTrack);
      queueOps.playNext(queueOpsDeps, first, rest);
    },
    loadPlaylistFile: queueHook.loadPlaylistFile,
    onOpenExtensions: () => {
      // The page exists only in the main window.
      if (mini.miniModeRef.current) mini.toggleMiniMode();
      library.setView("extensions");
      library.clearDetailSelection();
    },
    notify,
  });
  useAssignRef(openStationAddressRef, stationOpener.openAddress);

  // Drag files/folders from the OS file manager into the app to enqueue them.
  const { isDragging: fileDragOver } = useFileDrop({
    openStationFiles: stationOpener.openFiles,
    enqueue: queueHook.enqueueTracks,
    expandQueue: () => {
      if (queueCollapsed) setQueueCollapsed(false); // persistence: usePersistedSetting
    },
    notify,
  });

  // Audio/video files the OS asked us to open ("Open with", a double-click):
  // they replace the queue (media_open.rs, useOpenedMediaFiles).
  const openedMedia = useOpenedMediaFiles({
    restoreAppliedRef,
    playTracks: queueHook.playTracks,
    appendToPlaySession: queueHook.appendToPlaySession,
    notify,
  });

  // Download-orchestration engine: the provider list and the download modal.
  // The host's only download trigger is the player bar's right-click menu
  // (its Download row), which downloads the playing track from the source it is
  // playing from. No other menu has a host download — a provider that wants a
  // menu presence contributes its own item, and plugin views open the modal
  // themselves via requestAction("download-tracks").
  const {
    downloadModal,
    setDownloadModal,
    downloadProviders,
    openDownloadForCurrentTrack,
  } = useDownloadOrchestration({ plugins });

  // The single decision for the player bar menu's Download row: whether it
  // shows (plan != null) and which downloader it opens — derived from the winning
  // playback source's EffectiveSource. See `decideDownload` / the matrix.
  const downloadPlan = useMemo(
    () => (playback.currentTrack && resolvedSource
      ? decideDownload(resolvedSource.effectiveSource, playback.currentTrack, downloadProviders)
      : null),
    [playback.currentTrack, resolvedSource, downloadProviders],
  );
  // Read when the bar menu's Download row is clicked: a native menu stays open
  // while playback moves on, and the row must never download a song that has
  // stopped playing.
  const downloadPlanRef = useLatestRef(downloadPlan);

  const handleDeleteTracks = useCallback(async (trackIds: number[]) => {
    // library.tracks is paginated to the current view's first page, so a
    // plugin-initiated delete (e.g. Duplicate Finder) can reference ids that
    // were never loaded. Resolve those from the backend before building the
    // confirm payload — otherwise off-page ids drop out and the delete no-ops.
    const { loaded, missingIds } = partitionTrackIds(trackIds, library.tracks);
    let resolved = loaded;
    if (missingIds.length > 0) {
      try {
        const fetched = await invoke<Track[]>("get_tracks_by_ids", { ids: missingIds });
        resolved = [...loaded, ...fetched];
      } catch (e) {
        console.error("Failed to resolve tracks for delete:", e);
      }
    }
    const payload = buildDeleteConfirmPayload(resolved);
    if (payload) contextMenuActions.setDeleteConfirm(payload);
  }, [library.tracks, contextMenuActions.setDeleteConfirm]);

  const userPlaylists = useUserPlaylists();

  // Append tracks to an existing user playlist. The backend skips entries the
  // playlist already contains and reports which; those raise a confirm modal
  // ("add anyway?") that re-sends exactly them with allowDuplicates — so a
  // deliberate second copy is one click, never silent, and a mis-click adds
  // nothing twice. Also handed to PlaylistsView's detail-row submenu.
  const appendTracksToPlaylist = useCallback(async (playlistId: number, playlistName: string, tracks: Array<Track | QueueTrack>) => {
    if (tracks.length === 0) return;
    try {
      const result = await invoke<{ added: number; skipped: number; skipped_indices: number[] }>("append_playlist_tracks", {
        playlistId,
        tracks: tracks.map(toPlaylistTrackPayload),
        allowDuplicates: false,
      });
      if (result.skipped > 0) {
        setPlaylistDupConfirm({
          playlistId,
          playlistName,
          duplicates: result.skipped_indices.map(i => tracks[i]).filter(Boolean),
          added: result.added,
        });
      } else {
        notify(`Added ${result.added} track${result.added > 1 ? "s" : ""} to ${playlistName}`, { kind: "success" });
      }
    } catch (e) {
      console.error("Failed to add tracks to playlist:", e);
      notify(`Couldn't add to ${playlistName}`, { kind: "error" });
    }
  }, [notify]);

  // "Add anyway" from the duplicate confirm: re-send just the duplicates with
  // the allow flag set.
  const handlePlaylistDupConfirm = useCallback(async () => {
    const pending = playlistDupConfirm;
    if (!pending) return;
    setPlaylistDupConfirm(null);
    try {
      const result = await invoke<{ added: number }>("append_playlist_tracks", {
        playlistId: pending.playlistId,
        tracks: pending.duplicates.map(toPlaylistTrackPayload),
        allowDuplicates: true,
      });
      notify(`Added ${result.added} track${result.added > 1 ? "s" : ""} to ${pending.playlistName}`, { kind: "success" });
    } catch (e) {
      console.error("Failed to add duplicate tracks to playlist:", e);
      notify(`Couldn't add to ${pending.playlistName}`, { kind: "error" });
    }
  }, [playlistDupConfirm, notify]);

  // "New playlist…" from a selection: stage the tracks as a draft and open the
  // same SavePlaylistModal the queue save uses.
  const openNewPlaylistDraft = useCallback(async (tracks: Array<Track | QueueTrack>) => {
    if (tracks.length === 0) return;
    try {
      setPlaylistDraft(tracks);
      setSavePlaylistDefaultCover(await resolveFirstAlbumCover(tracks));
      setShowSavePlaylistModal(true);
    } catch (e) {
      console.error("Failed to prepare new playlist:", e);
      notify("Couldn't create the playlist", { kind: "error" });
    }
  }, [notify]);

  // Open the searchable playlist picker for a resolved set of tracks. Also
  // handed to PlaylistsView (which passes its own excludeId).
  const openPlaylistPicker = useCallback((tracks: Array<Track | QueueTrack>, excludeId?: number) => {
    if (tracks.length === 0) return;
    setPlaylistPicker({ tracks, excludeId });
  }, []);

  // Context-menu wrappers: resolve the target's tracks first.
  const { fetchTargetTracks } = contextMenuActions;
  const handleAddToPlaylist = useCallback(async (playlistId: number, playlistName: string, target: import("./types/contextMenu").ContextMenuTarget) => {
    try {
      const tracks = await fetchTargetTracks(target);
      await appendTracksToPlaylist(playlistId, playlistName, tracks);
    } catch (e) {
      console.error("Failed to resolve tracks for playlist add:", e);
      notify(`Couldn't add to ${playlistName}`, { kind: "error" });
    }
  }, [fetchTargetTracks, appendTracksToPlaylist, notify]);

  const handleAddToNewPlaylist = useCallback(async (target: import("./types/contextMenu").ContextMenuTarget) => {
    try {
      const tracks = await fetchTargetTracks(target);
      await openNewPlaylistDraft(tracks);
    } catch (e) {
      console.error("Failed to prepare new playlist:", e);
      notify("Couldn't create the playlist", { kind: "error" });
    }
  }, [fetchTargetTracks, openNewPlaylistDraft, notify]);

  const handleBrowsePlaylists = useCallback(async (target: import("./types/contextMenu").ContextMenuTarget) => {
    try {
      openPlaylistPicker(await fetchTargetTracks(target));
    } catch (e) {
      console.error("Failed to resolve tracks for playlist picker:", e);
      notify("Couldn't open the playlist picker", { kind: "error" });
    }
  }, [fetchTargetTracks, openPlaylistPicker, notify]);

  // Play Full Album → Library, for every track menu (queue, library, playing
  // video, the now-playing bar). A queue entry carries no album_id, so the
  // album is resolved by name — album artist first, matching how albums are
  // keyed (find_album_by_name also accepts the track artist).
  const playAlbumByName = useCallback(async ({ albumTitle, artistName }: AlbumOfTrack) => {
    try {
      const a = await invoke<Album | null>("find_album_by_name", { title: albumTitle, artistName });
      if (a) await playActions.playAlbum(a.id);
      else notify(`"${albumTitle}" isn't in your library`, { kind: "warning" });
    } catch (e) {
      console.error("Failed to play full album:", e);
      notify("Couldn't play the album", { kind: "error" });
    }
  }, [playActions, notify]);

  // `leading`: items a surface puts above the shared menu — a playlist entry's
  // Play / Enqueue / Remove from playlist, which the shared track menu can't
  // offer for a row with no library id.
  const buildAndShowNativeMenu = useCallback(({ leading, ...cm }: { x: number; y: number; target: import("./types/contextMenu").ContextMenuTarget; leading?: MenuItemSpec[] }) => {
    contextMenuActions.setContextMenu(cm);
    const shared = buildContextMenuSpecs(cm.target, {
      contextMenuActions, videoLayout, queueHook, library,
      plugins, artistImageCache,
      albumImageCache, tagImageCache, getMenus,
      setSearchInitialQuery, setSearchQueryKey,
      setDeleteTagConfirm, trashLabel, handleExportAsMixtapeRef, openPublishMusicSourceRef, openEditTrackInfoRef,
      userPlaylists, onAddToPlaylist: handleAddToPlaylist, onAddToNewPlaylist: handleAddToNewPlaylist,
      onBrowsePlaylists: handleBrowsePlaylists, onPlayAlbumByName: playAlbumByName,
      onPageOpenFailed: (message: string) => notify(message, { kind: "error" }),
    });
    // The provider lists are a snapshot; re-read them for the next menu.
    refreshGetMenuProviders();
    const specs = leading?.length
      ? [...leading, ...(shared ? [{ kind: "separator" } as const, ...shared] : [])]
      : shared;
    if (!specs) {
      contextMenuActions.setContextMenu(null);
      return;
    }
    // Returned (errors already logged, so the promise never rejects) so a caller
    // can hold UI open for the menu's lifetime — popup resolves on dismissal.
    return showNativeMenu(cm.x, cm.y, specs).catch((e) => console.error("Failed to show native menu:", e));
  }, [contextMenuActions, videoLayout, queueHook, library, plugins, artistImageCache, albumImageCache, tagImageCache, getMenus, refreshGetMenuProviders, setSearchInitialQuery, setSearchQueryKey, setDeleteTagConfirm, trashLabel, handleExportAsMixtapeRef, openPublishMusicSourceRef, openEditTrackInfoRef, userPlaylists, handleAddToPlaylist, handleAddToNewPlaylist, handleBrowsePlaylists, playAlbumByName, notify]);
  useAssignRef(showNativeMenuRef, buildAndShowNativeMenu);

  // api.library.replaceTrackFile: a plugin offers a better copy of a local
  // library track. Stage a copy beside the file, ask in the host's own Replace
  // dialog, and only on a yes swap it in under the same row — through the
  // player's swapCurrentFile when it is the track playing, so the file is let
  // go of first and playback resumes where it was. Requests run one at a time
  // (the chain), so two plugins can never stack two dialogs.
  const [replacePrompt, setReplacePrompt] = useState<{
    staged: StagedReplacement;
    pluginName: string;
    source: string | null;
    note: string | null;
    playing: boolean;
    answer: (replace: boolean) => void;
  } | null>(null);
  const replaceChainRef = useRef<Promise<unknown>>(Promise.resolve());
  // Read at the moment of the swap, which is after the user answered — the
  // render that opened the dialog may be long gone by then.
  const replaceLiveRef = useLatestRef({ playback, queueHook, tagOpsDeps, pluginStates: plugins.pluginStates });

  // The second half of every replace (the plugin dialog's yes, the control
  // API's confirm): run `confirm` — the command that swaps the staged file in
  // under the row — through the player's swapCurrentFile when it is the track
  // playing, repoint queue entries at the new path (the extension may have
  // changed), and refresh the library. `row` is the track as it was before.
  const swapInReplacement = useCallback(async <R,>(trackId: number, row: Track, confirm: () => Promise<R>): Promise<R> => {
    const apply = async () => {
      const result = await confirm();
      const [updated] = await invoke<Track[]>("get_tracks_by_ids", { ids: [trackId] });
      return { result, updated: updated ?? null };
    };
    const { playback: player, queueHook: queue, tagOpsDeps: refresh } = replaceLiveRef.current;
    const playing = currentTrackRef.current;
    const { result, updated } = playing && isTrackBeingReplaced(playing, trackId, row.path)
      ? await player.swapCurrentFile(apply, ({ updated: u }) => u
        ? { ...playing, path: u.path, format: u.format, media_type: u.media_type ?? playing.media_type ?? null, duration_secs: u.duration_secs ?? playing.duration_secs }
        : playing)
      : await apply();
    if (row.path && updated?.path && updated.path !== row.path) queue.replaceTrackPath(row.path, updated.path, updated.format, updated.media_type);
    refresh.filesWritten();
    return result;
  }, [currentTrackRef, replaceLiveRef]);

  const replaceTrackFileForPlugin = useCallback((pluginId: string, request: ReplaceTrackFileRequest): Promise<ReplaceTrackFileResult> => {
    const run = async (): Promise<ReplaceTrackFileResult> => {
      const { trackId } = request;
      const [row] = await invoke<Track[]>("get_tracks_by_ids", { ids: [trackId] });
      if (!row) throw new Error(`No library track with id ${trackId}`);
      const staged = await invoke<StagedReplacement>("stage_track_replacement", { trackId, sourcePath: request.path });
      const live = replaceLiveRef.current;
      const pluginName = live.pluginStates.find((p) => p.id === pluginId)?.manifest.name ?? pluginId;
      const replace = await new Promise<boolean>((answer) => setReplacePrompt({
        staged,
        pluginName,
        source: request.source ?? null,
        note: request.note ?? null,
        playing: isTrackBeingReplaced(currentTrackRef.current, trackId, row.path),
        answer,
      }));
      setReplacePrompt(null);
      if (!replace) {
        await invoke("assistant_discard_replacement", { trackId, stageId: staged.stageId })
          .catch((e) => console.error("Failed to discard a declined replacement:", e));
        return { status: "declined" };
      }
      try {
        const result = await swapInReplacement(trackId, row, () =>
          invoke<{ path: string; previousPath: string }>("confirm_track_replacement", { trackId, stageId: staged.stageId }));
        return { status: "replaced", trackId, path: result.path, previousPath: result.previousPath };
      } catch (e) {
        console.error("Failed to replace a library file:", e);
        notify(`Couldn't replace “${row.title}”: ${e instanceof Error ? e.message : String(e)}`, { kind: "error" });
        throw e;
      }
    };
    const next = replaceChainRef.current.then(run, run);
    // Not swallowed: `run` already logged and notified, and the caller gets
    // `next`. The chain only needs to keep going past a failed replacement.
    replaceChainRef.current = next.catch(() => undefined);
    return next;
  }, [notify, currentTrackRef, replaceLiveRef, swapInReplacement]);

  // Wire plugin host callbacks (uses library, contextMenuActions defined above)
  useAssignRef(pluginHostCallbacksRef, {
    getUiContext: () => uiContextRef.current,
    replaceTrackFile: replaceTrackFileForPlugin,
    resyncCollection: (collectionId) => collectionActions.resyncCollection(collectionId),
    applyDeletion: contextMenuActions.applyDeletion,
    playbackDurationSecs: () => playback.durationSecs,
    // A later outcome (a queued batch landing): about the play last recorded.
    reportScrobble: (pluginId, report) => recordScrobblerStatus(pluginId, report, null),
    setSeekMarkers: (pluginId, trackKey, markers) => {
      setSeekMarkerState((prev) => {
        const byPlugin = prev && prev.trackKey === trackKey ? { ...prev.byPlugin } : {};
        if (markers.length) byPlugin[pluginId] = markers;
        else delete byPlugin[pluginId];
        return { trackKey, byPlugin };
      });
    },
    clearSeekMarkers: (pluginId) => {
      setSeekMarkerState((prev) => {
        if (!prev || !(pluginId in prev.byPlugin)) return prev;
        const byPlugin = { ...prev.byPlugin };
        delete byPlugin[pluginId];
        return { ...prev, byPlugin };
      });
    },
    navigateToEntity: (kind, ref) => {
      pushStateRef.current();
      const opened = kind === "artist"
        ? library.navigateToArtistByName(ref.name)
        : kind === "album"
          ? library.navigateToAlbumByName(ref.name, ref.artistName)
          : library.navigateToTrackByName(ref.name, ref.artistName, ref.albumTitle);
      opened.catch((e) => console.error(`Failed to open the ${kind} page for a plugin:`, e));
    },
    // api.collections.requestAdd: the same prefilled dialogs a
    // viboplr://add-collection link opens — the user's click is the consent.
    requestAddCollection: (_pluginId, source) => {
      if (source.kind === "subsonic" || source.kind === "jellyfin") {
        setDeepLinkServer({
          kind: source.kind,
          name: source.name ?? "",
          url: source.url,
          username: source.username ?? "",
          password: source.password ?? "",
        });
        setShowAddServer(true);
      } else {
        setDeepLinkMusicSource({ name: source.name ?? "", url: source.url });
      }
    },
    tagOps: tagOpsDeps,
    navigateToPluginView: (pluginId, viewId) => {
      library.setView(`plugin:${pluginId}:${viewId}`);
      library.setSelectedArtist(null);
      library.setSelectedAlbum(null);
      library.setSelectedTag(null);
    },
    requestAction: (_pluginId, action, payload) => {
      if (action === "show-loading") {
        setPluginLoadingMessage((payload as { message?: string })?.message ?? "Loading...");
        return;
      } else if (action === "hide-loading") {
        setPluginLoadingMessage(null);
        return;
      } else if (action === "download-tracks" || action === "download-album") {
        // A plugin opens the host download modal: one track → the single-track
        // flow, several → the batch. Every track is fetched by its own `uri`
        // through the named provider (`pluginDownloadModal`); a track without
        // one is left out, and a request with none (or naming a provider that
        // isn't active) is refused with a notice rather than a modal that
        // would have to search for it.
        //
        // A single track may name the library row it REPLACES (`libraryTrackId`,
        // e.g. Soulseek's "Replace in library…"). When that row is a local file
        // it stands in as the modal's track, which is what the in-place upgrade
        // compares against; the plan still resolves the plugin's uri. A row that
        // isn't local (or can't be read) means an ordinary fresh download.
        const p = payload as {
          tracks?: Array<PluginDownloadTrack & { libraryTrackId?: number | null }>;
          providerId?: string; providerName?: string; purpose?: string;
          /** download-album: the album title every track is filed under. */
          title?: string;
        };
        if (!p.providerId || !p.tracks?.length) return;
        const sourceless = p.tracks.filter((t) => !t.uri).length;
        if (sourceless > 0) {
          console.error(`Plugin ${_pluginId} asked to download ${sourceless} track(s) without a uri; they are left out.`);
        }
        const request = {
          providerId: p.providerId,
          providerName: p.providerName,
          tracks: p.tracks,
          albumTitle: action === "download-album" ? p.title ?? null : null,
          // The plugin's files are already here (Soulseek's "Add to library…"):
          // same flow, but the modal says Add, not Download.
          purpose: p.purpose === "import" ? "import" as const : undefined,
        };
        const open = (upgradeOf: Track | null) => {
          const state = pluginDownloadModal(
            downloadProviders.find(dp => dp.id === p.providerId),
            { ...request, upgradeOf: upgradeOf?.id != null && upgradeOf.path ? { id: upgradeOf.id, path: upgradeOf.path } : null },
          );
          if ("error" in state) {
            console.error("Plugin download request refused:", state.error);
            notify(state.error, { kind: "error", source: pluginNames[_pluginId] ?? _pluginId });
            return;
          }
          setDownloadModal(state);
        };
        const replaceId = p.tracks.length === 1 ? p.tracks[0].libraryTrackId : null;
        if (typeof replaceId === "number" && p.tracks[0].uri) {
          invoke<Track | null>("get_track_by_id", { trackId: replaceId })
            .then((row) => open(row?.path?.startsWith("file://") ? row : null))
            .catch((e) => {
              console.error("Failed to read the library track a plugin asked to replace:", e);
              open(null);
            });
        } else {
          open(null);
        }
      } else if (action === "navigate-to-artist") {
        pushStateRef.current();
        library.navigateToArtistByName(payload.name as string).catch((e) => console.error("Failed to open the artist page for a plugin:", e));
      } else if (action === "navigate-to-album") {
        pushStateRef.current();
        library.navigateToAlbumByName(payload.name as string, payload.artistName as string | undefined)
          .catch((e) => console.error("Failed to open the album page for a plugin:", e));
      } else if (action === "navigate-to-track") {
        pushStateRef.current();
        library.navigateToTrackByName(payload.name as string, payload.artistName as string | undefined, payload.albumTitle as string | undefined)
          .catch((e) => console.error("Failed to open the track page for a plugin:", e));
      } else if (action === "delete-tracks") {
        // Route a plugin-initiated delete through the canonical delete flow
        // (confirm modal → delete_tracks → library/queue cleanup → track:removed).
        // handleDeleteTracks already filters to local, deletable copies and
        // computes the network-share permanent-delete warning.
        const ids = ((payload as { trackIds?: unknown }).trackIds);
        if (Array.isArray(ids)) {
          handleDeleteTracks(ids.filter((x): x is number => typeof x === "number"));
        }
      } else if (action === "refresh-library") {
        library.loadLibrary();
        library.loadTracks();
      } else if (action === "open-extension-settings") {
        // A plugin's own "Extension settings" link: Extensions → its detail pane
        // (permissions, contributions). Always the calling plugin — never an id
        // from the payload, so a plugin can't open another's page.
        // `section: "configuration"` scrolls to its settings panel (a job's
        // progress drawn there, Whisper's "Show progress").
        const section = (payload as { section?: unknown } | null)?.section;
        showPluginInExtensions(_pluginId, section === "configuration");
      } else if (action === "review-lyrics") {
        // Lyrics a plugin isn't sure of (Whisper's transcripts and timings):
        // open the song's track page with the draft in the lyrics editor. The
        // user's Save is the approval (the editor's own save, files first);
        // Discard leaves the song's lyrics as they were. Nothing is saved here.
        const draft = parseLyricsDraft(_pluginId, pluginNames[_pluginId] ?? _pluginId, payload);
        if ("error" in draft) {
          console.error(`Plugin ${_pluginId}: ${draft.error}`);
          return;
        }
        putLyricsDraft(draft);
        requestDetailTab({ kind: "track", name: draft.title, artistName: draft.artistName }, "lyrics");
        pushStateRef.current();
        library.navigateToTrackByName(draft.title, draft.artistName ?? undefined, draft.albumTitle ?? undefined)
          .catch((e) => console.error("Failed to open the track page for a lyrics review:", e));
      } else if (action === "require-dependency") {
        // A plugin asks the host to surface its platform-aware install modal for a
        // binary dependency (e.g. yt-dlp → ffmpeg). The modal pulls the correct
        // command per OS (brew / winget / apt) from the Rust dependency registry.
        const p = payload as { name?: unknown; feature?: unknown };
        if (typeof p.name === "string" && p.name) {
          const feature = typeof p.feature === "string" && p.feature ? p.feature : undefined;
          dependencies.promptDep(p.name, feature, _pluginId).catch((e) => {
            // No dialog could open: say why, or the plugin's "press Install"
            // waits on nothing.
            console.error("Failed to open the install dialog:", e);
            notify(e instanceof Error ? e.message : `Couldn't install ${p.name}: ${String(e)}`, {
              kind: "error",
              source: pluginNames[_pluginId] ?? _pluginId,
            });
          });
        }
      }
    },
    showNotification: (message, options) => {
      console.debug("[plugin]", message);
      notify(message, options);
    },
  });

  // Event listeners
  useEventListeners({
    loadLibrary: library.loadLibrary,
    loadTracks: library.loadTracks,
    onResyncDone: collectionActions.clearResyncingState,
    resyncingCollectionName: collectionActions.resyncingCollection?.collectionName ?? null,
    setResyncProgress,
    setResyncComplete,
    onBulkEditComplete: () => setSearchBulkEditKey(k => k + 1),
    onLibraryChanged: notifyLibraryChanged,
    dispatchPluginEvent: plugins.dispatchEvent as (event: string, ...args: unknown[]) => void,
  });

  useEffect(() => {
    if (playback.playbackError && playback.failedTrack) {
      const t = playback.failedTrack;
      const server = mediaServerOf(t.path);
      const src = server ? MEDIA_SERVER_LABELS[server] : isLocalTrack(t) ? "Local" : "Remote";
      console.debug(`Playback failed (${src}): ${t.artist_name ? t.artist_name + " — " : ""}${t.title}: ${playback.playbackError}`);
    }
  }, [playback.playbackError, playback.failedTrack]);


  // Paste image onto artist/album
  usePasteImage({
    view: library.view,
    selectedArtist: library.selectedArtist,
    selectedAlbum: library.selectedAlbum,
    selectedTag: library.selectedTag,
    searchQuery: viewSearch.getQuery(library.view),
    artists: library.artists,
    albums: library.albums,
    tags: library.tags,
    invalidateArtistImage: (name: string) => artistImageCache.invalidate(name),
    invalidateAlbumImage: (name: string, artistName?: string) => albumImageCache.invalidate(name, artistName),
    invalidateTagImage: (name: string) => tagImageCache.invalidate(name),
  });

  const applyNavState = useCallback((s: NavState) => {
    // This nav restore sets its own scroll position below — suppress the
    // "reset to 0 on view/selection change" effect so it doesn't clobber it.
    suppressScrollResetRef.current = true;
    library.setView(s.view);
    library.setSelectedArtist(s.selectedArtist);
    library.setSelectedAlbum(s.selectedAlbum);
    library.setSelectedTag(s.selectedTag);
    library.setSelectedTrack(s.selectedTrack ?? null);
    library.setFallbackArtistName(s.fallbackArtistName ?? null);
    library.setFallbackAlbumName(s.fallbackAlbumName ?? null);
    library.setFallbackTrackName(s.fallbackTrackName ?? null);
    viewSearch.restore(s.viewSearchQueries);
    // Restore scroll position after React renders the new view
    requestAnimationFrame(() => {
      const sc = getScrollEl();
      if (sc) sc.scrollTop = s.scrollTop;
    });
  }, [library.setView, library.setSelectedArtist, library.setSelectedAlbum, library.setSelectedTag, library.setSelectedTrack, library.setFallbackArtistName, library.setFallbackAlbumName, library.setFallbackTrackName, viewSearch.restore, getScrollEl]);

  const getScrollTop = useCallback(() => getScrollEl()?.scrollTop ?? 0, [getScrollEl]);

  const { pushState, goBack, canGoBack } = useNavigationHistory(
    {
      view: library.view,
      selectedArtist: library.selectedArtist,
      selectedAlbum: library.selectedAlbum,
      selectedTag: library.selectedTag,
      selectedTrack: library.selectedTrack,
      fallbackArtistName: library.fallbackArtistName,
      fallbackAlbumName: library.fallbackAlbumName,
      fallbackTrackName: library.fallbackTrackName,
      viewSearchQueries: viewSearch.snapshot(),
    },
    applyNavState,
    getScrollTop,
  );

  // Push history and reset scroll for the new view.
  // Used by all navigation triggers (sidebar, keyboard, click handlers).
  const pushAndScroll = useCallback(() => {
    pushState();
    const sc = getScrollEl();
    if (sc) sc.scrollTop = 0;
  }, [pushState, getScrollEl]);
  useAssignRef(beforeNavRef, pushAndScroll);

  const goBackRef = useLatestRef(goBack);
  const pushStateRef = useLatestRef(pushAndScroll);

  // Assigned once playMixtapeFile exists (it's declared further down).
  const playMixtapeFileRef = useRef<(path: string) => void>(() => {});

  // What the queue history needs to put a card back (see useLatestPlay).
  // A Back / Forward resumes at the position the queue was left at, or cues
  // it there while paused; a card click on Home always plays.
  const latestPlayDeps: LatestPlayDeps = {
    queueHook, playActions, notify,
    playMixtapeFile: (path) => playMixtapeFileRef.current(path),
    isPlaying: () => audiblePlayingTrackRef.current !== null,
    playAt: (track, secs) => { playback.setPendingSeek(secs); playback.handlePlay(track); },
    cueAt: (track, secs) => playback.loadPaused(track, secs),
    resume: () => playback.handlePause(),
  };
  useAssignRef(latestPlayDepsRef, latestPlayDeps);
  const { goToCard } = latestPlay;
  const handleReplayLatestPlay = useCallback(
    (session: RecentPlaySession) => goToCard(session, { play: true }),
    [goToCard],
  );

  // The sidebar's list reshaped for the surfaces that offer plugin views as a
  // way out of an empty library (Home's empty state, the caption-bar search's
  // no-match state). Deliberately unfiltered: a utility plugin that happens to
  // have a view (library stats, say) is listed alongside the real sources,
  // because separating them would need a source/utility distinction the manifest
  // doesn't carry — a browse-only plugin like Spotify contributes no stream
  // resolver of its own, so capability can't stand in for intent.
  //
  // Reads `sidebarItemsUnfiltered`, NOT `sidebarItems`, for the same reason: a
  // user who hid a plugin's nav entry still has a plugins-only setup, and
  // sourcing this from the filtered list would drop them into the "add a music
  // folder" empty state that has nothing to offer them. Hiding a nav entry never
  // disabled the view itself (`navigateToView` still reaches it), so these
  // entry points stay valid.
  const pluginViewList = useMemo(
    () => plugins.sidebarItemsUnfiltered.map((i) => ({ pluginId: i.pluginId, viewId: i.id, label: i.label })),
    [plugins.sidebarItemsUnfiltered],
  );

  // Open a plugin's sidebar view. Shared by the sidebar itself and the empty
  // states above, which offer these views as the way in for a setup whose only
  // sources are plugins. With `query` (the Cmd+K no-match state), the view's
  // own search box is filled in and submitted — the user came here holding a
  // query, so a bare view switch just made them retype it. The seed is keyed
  // to the view it targets and cleared once the box reports it ran, so a
  // later visit to the same view never re-runs the search.
  const [pluginSearchSeed, setPluginSearchSeed] = useState<(PluginSearchSeed & { view: string }) | null>(null);
  const pluginSearchSeedNonceRef = useRef(0);
  const handleOpenPluginView = useCallback((pluginId: string, viewId: string, query?: string) => {
    const viewKey: View = `plugin:${pluginId}:${viewId}`;
    const text = query?.trim() ?? "";
    // A plugin whose view is TABBED can't be seeded by node position: the
    // search box only exists while its search tab is the one showing, so the
    // seed would sit unconsumed until the user clicked that tab themselves —
    // which is the retyping this feature exists to remove. Such a plugin
    // handles the reserved HOST_SEARCH_ACTION and routes the query itself.
    // Nobody else has to: an unhandled action reports so, and the node-position
    // seed below stays the default.
    const routed = text ? plugins.dispatchUIAction(pluginId, HOST_SEARCH_ACTION, { viewId, query: text }) : false;
    if (text && !routed) {
      pluginSearchSeedNonceRef.current += 1;
      setPluginSearchSeed({ view: viewKey, text, nonce: pluginSearchSeedNonceRef.current });
    } else {
      setPluginSearchSeed(null);
    }
    library.setView(viewKey);
    library.clearDetailSelection();
  }, [library, plugins]);
  useAssignRef(openPluginViewRef, handleOpenPluginView);
  // Cmd+K's source buttons leave out searchable views: those have their own row.
  const sourceButtonViews = useMemo(
    () => pluginViewList.filter((v) => !searchableViews.some((s) => s.pluginId === v.pluginId && s.viewId === v.viewId)),
    [pluginViewList, searchableViews],
  );
  const handlePluginSearchSeedConsumed = useCallback((nonce: number) => {
    setPluginSearchSeed((s) => (s?.nonce === nonce ? null : s));
  }, []);

  // Home's "Continue from …" card: the queue another device left replaces this
  // one through the canonical play (so Latest play records it), started on the
  // entry that device was on — cued at its position when it was paused there,
  // playing otherwise. Server entries play the same file through this
  // machine's matching collection; the rest go to the stream resolvers.
  const handleContinueSession = useCallback((session: ContinuitySession) => {
    const plan = continuityPlan(session, library.collections);
    const metadata: Record<string, string> = { Device: session.deviceName };
    if (session.queueLength > 0) metadata["Queue place"] = `${session.queueIndex + 1} of ${session.queueLength}`;
    queueHook.playTracks(
      plan.tracks,
      plan.startIndex,
      { name: continuityContextName(session), source: CONTINUITY_SOURCE, metadata },
      {
        // Always plays: a paused session from where it paused, a playing one
        // from the top of its entry (plan.seekSecs is 0 then).
        start: (track) => {
          playback.setPendingSeek(plan.seekSecs);
          playback.handlePlay(track);
        },
      },
    );
  }, [library.collections, queueHook, playback]);
  const continuityProps = useMemo(() => ({
    fetchSession: plugins.fetchContinuitySession,
    providerVersion: plugins.continuityVersion,
    collections: library.collections,
    onContinue: handleContinueSession,
  }), [plugins.fetchContinuitySession, plugins.continuityVersion, library.collections, handleContinueSession]);

  const handleHomeShelfItemPlay = useCallback((shelf: ResolvedShelf, item: HomeShelfItem) => {
    // "Latest play" tiles replay their session (the shipped `tracks` are empty).
    if (shelf.id === LATEST_PLAY_SHELF_ID) {
      const sess = (item as { __session?: RecentPlaySession }).__session;
      if (sess) void handleReplayLatestPlay(sess);
      return;
    }
    const action = resolveShelfPlayAction(shelf.displayKind, item);
    switch (action.kind) {
      case "album-id":
        playActions.playAlbum(action.id);
        return;
      case "artist-id":
        playActions.playArtist(action.id);
        return;
      case "radio":
        contextMenuActions.startRadio({
          title: action.seed.title,
          artistName: action.seed.artist_name,
          coverPath: action.coverPath,
        });
        return;
      case "tracks": {
        const ctx = action.context ? { name: action.context.name, imagePath: action.context.imagePath ?? null, source: action.context.source ?? null } : undefined;
        const label = (item as { name?: string }).name ?? "tracks";
        // A card that shipped without its full list (empty, or a `partial`
        // head) resolves through the shelf's plugin handler. Kick that off
        // first so the resolve overlaps the head's playback.
        const shelfId = shelf.pluginId ? shelf.id.slice(shelf.pluginId.length + 1) : null;
        const pending = shelf.pluginId && shelfId !== null && (action.partial || action.tracks.length === 0)
          ? plugins.invokeHomeShelfResolvePlay(shelf.pluginId, shelfId, item)
          : null;
        if (action.tracks.length > 0) {
          const head = action.tracks.map(pluginTrackToQueueTrack);
          // Partial: start the known head now and append the rest behind the
          // music — no modal, since audio covers the wait. Through queueOps so
          // the tail gets its like reconcile too (the replacing-play reconcile
          // only ever sees the head).
          if (action.partial && pending) {
            void queueOps.playWithBackfill(queueOpsDeps, {
              head,
              context: ctx ?? null,
              resolveTail: () => pending.then(ts => ts.map(pluginTrackToQueueTrack)),
              tailErrorMessage: `Couldn't load the rest of “${label}”.`,
              source: shelf.pluginId ? pluginNames[shelf.pluginId] ?? null : null,
              originKey: homeCardOriginKey(shelf.id, item),
            });
            return;
          }
          queueHook.playTracks(head, 0, ctx);
          return;
        }
        // Nothing playable shipped: the card's list loads while the current
        // queue keeps playing, and replaces it when it lands. No modal — the
        // card, the queue panel and the bar say what's loading.
        if (pending) {
          void queueOps.playWithBackfill(queueOpsDeps, {
            head: [],
            context: ctx ?? { name: label },
            resolveTail: () => pending.then(ts => (ts ?? []).map(pluginTrackToQueueTrack)),
            tailErrorMessage: `Couldn't load “${label}”.`,
            source: shelf.pluginId ? pluginNames[shelf.pluginId] ?? null : null,
            originKey: homeCardOriginKey(shelf.id, item),
          });
        }
        return;
      }
      case "none":
        return;
    }
  }, [playActions, contextMenuActions, queueHook, queueOpsDeps, plugins, handleReplayLatestPlay, pluginNames]);

  const handleHomeShelfItemClick = useCallback((shelf: ResolvedShelf, item: HomeShelfItem) => {
    // The "Latest play" shelf re-resolves each tile to a fresh play (see
    // handleReplayLatestPlay); it does not navigate or use the empty `tracks`.
    if (shelf.id === LATEST_PLAY_SHELF_ID) {
      const sess = (item as { __session?: RecentPlaySession }).__session;
      if (sess) void handleReplayLatestPlay(sess);
      return;
    }
    // A plugin shelf can take over its own card-clicks (e.g. Spotify navigates
    // into its playlist view). If a handler is registered, let it win.
    if (shelf.pluginId && plugins.invokeHomeShelfItemClick(shelf.pluginId, shelf.id.slice(shelf.pluginId.length + 1), item)) {
      return;
    }
    // Clicking a card body navigates to the entity's detail page (the play
    // button on the card handles playing). Name-based navigation falls back to
    // a synthetic detail page when the entity isn't in the library.
    if (shelf.displayKind === "album-cards") {
      const it = item as { libraryId?: number; name: string; artistName?: string; entityKind?: "album" | "artist" };
      // Mixed shelves (a plugin's) tag artist items so a single album-cards
      // shelf can route each card to the correct detail page.
      if (it.entityKind === "artist") {
        if (it.libraryId) {
          library.handleArtistClick(it.libraryId, it.name);
        } else {
          library.navigateToArtistByName(it.name).catch(console.error);
        }
        return;
      }
      if (it.libraryId) {
        // Route through the canonical handler so the view switches to the
        // detail page (it also pushes nav history + clears other selections).
        library.handleAlbumClick(it.libraryId, undefined, it.name, it.artistName);
      } else {
        library.navigateToAlbumByName(it.name, it.artistName).catch(console.error);
      }
      return;
    }
    if (shelf.displayKind === "artist-cards") {
      const it = item as { libraryId?: number; name: string };
      if (it.libraryId) {
        // Canonical handler switches view + pushes nav history; setting the
        // selected id alone leaves the view on Home (the detail render is gated on view).
        library.handleArtistClick(it.libraryId, it.name);
      } else {
        library.navigateToArtistByName(it.name).catch(console.error);
      }
      return;
    }
    if (shelf.displayKind === "playlist-cards") {
      // Plugin playlist shelves have no detail page — clicking plays them, via
      // the same path as the card's play button so radio seeds, lazy resolves
      // and partial backfills all behave identically on body-click.
      handleHomeShelfItemPlay(shelf, item);
      return;
    }
    // track-rows — open the track detail page (synthetic if not in library)
    const it = item as { track: PluginTrack };
    library.navigateToTrackByName(it.track.title, it.track.artist_name ?? undefined, it.track.album_title ?? undefined).catch(console.error);
  }, [library, handleHomeShelfItemPlay, plugins, handleReplayLatestPlay]);

  const handleHomeShelfItemContextMenu = useCallback((shelf: ResolvedShelf, item: HomeShelfItem, e: React.MouseEvent) => {
    e.preventDefault();
    // A Latest play card resumes where its queue was left; its menu also
    // offers the play itself again (queue.md "Queue History").
    if (shelf.id === LATEST_PLAY_SHELF_ID) {
      const sess = (item as { __session?: RecentPlaySession }).__session;
      if (!sess) return;
      const specs: MenuItemSpec[] = [
        { kind: "item", text: "Resume", action: () => { void goToCard(sess, { play: true }); } },
        { kind: "item", text: "Play from start", action: () => { void goToCard(sess, { play: true, fromStart: true }); } },
      ];
      showNativeMenu(e.clientX, e.clientY, specs).catch((err) => console.error("Failed to show the Latest play card menu:", err));
      return;
    }
    // A track row gets the shared track menu — as a library track when the
    // library has it (found by path; the liked shelves carry the library
    // copy's), else by name with Play / Enqueue / Play Next above it
    // (`homeTrackRowMenu`). Other cards play or open on a click and have no
    // menu yet.
    if (shelf.displayKind === "track-rows") {
      const track = (item as { track?: PluginTrack }).track;
      if (!track?.title) return;
      const { clientX: x, clientY: y } = e;
      void (async () => {
        const [libraryId] = track.path ? await resolveLibraryIds([{ path: track.path }]) : [null];
        const menu = homeTrackRowMenu(track, libraryId);
        // A fresh queue entry per action, so each gets its own key.
        const entry = () => pluginTrackToQueueTrack(track);
        const items: Record<HomeTrackRowItem, MenuItemSpec> = {
          "play": { kind: "item", text: "Play", action: () => queueHook.playTracks([entry()], 0) },
          "enqueue": { kind: "item", text: "Enqueue", action: () => queueHook.enqueueTracks([entry()]) },
          "play-next": { kind: "item", text: "Play Next", action: () => queueHook.playNextInQueue(entry()) },
        };
        // A live station isn't a song: no radio from it, no lyrics, no page.
        if (track.is_live) {
          await showNativeMenu(x, y, [items["play"], items["enqueue"], items["play-next"]]);
          return;
        }
        await buildAndShowNativeMenu({ x, y, target: menu.target, leading: menu.leading.map((k) => items[k]) });
      })();
    }
  }, [goToCard, buildAndShowNativeMenu, queueHook]);

  // The webview's own context menu is off everywhere (it offers Reload and
  // Inspect). A right-click no component handled gets the native text menu
  // instead — Cut / Copy / Paste / Select All in a text field, Copy on
  // selected text (utils/textEditMenu.ts).
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const claimed = e.defaultPrevented;
      e.preventDefault();
      if (!claimed) showTextEditMenu(e);
    };
    document.addEventListener("contextmenu", handler);
    return () => document.removeEventListener("contextmenu", handler);
  }, []);

  // Opens the hidden Song Quiz (supporter easter egg) — reached only via the
  // viboplr://quiz deep link or Settings > Debug, never from the sidebar.
  // Ref-held so the deep-link effect below never sees a stale closure.
  const openQuizRef = useLatestRef(() => {
    library.setView("quiz");
    library.clearDetailSelection();
  });

  // viboplr://play and viboplr://open — the "Play in Vibo" / "Open in Vibo"
  // buttons on web pages (utils/appLinks.ts). Names only, so a song resolves
  // to the library copy when there is one, else a metadata-only entry the
  // stream resolvers find at play time. Play inserts after the playing entry
  // instead of replacing the queue: any page can fire the link. A link that
  // arrives before the restored queue is applied waits in pendingAppLinksRef
  // — run earlier, the restore would replace what it queued.
  const pendingAppLinksRef = useRef<AppLink[]>([]);
  const runAppLinkRef = useLatestRef(async (link: AppLink) => {
    if (link.verb === "station") {
      stationOpener.openAddress(link.address);
      return;
    }
    if (link.verb === "open") {
      // The page exists only in the main window (same as mini search's picks).
      if (mini.miniModeRef.current) mini.toggleMiniMode();
      pushStateRef.current();
      const opened = link.kind === "artist"
        ? library.navigateToArtistByName(link.name)
        : library.navigateToAlbumByName(link.name, link.artistName ?? undefined);
      await opened;
      return;
    }
    const { track } = await playableByName(link.title, link.artistName, { albumTitle: link.albumTitle });
    queueHook.insertNextAndPlay(track);
  });

  // Applies a viboplr://probe command — the remote control that lets
  // scripts/perf-probe.mjs walk every measured scenario unattended. Inert
  // unless the app is running under a `perf` profile (see probeControl.ts for
  // why this is a deep link and not scripted keystrokes). Ref-held for the same
  // reason as openQuizRef: the deep-link effect must not capture a stale one.
  const runProbeCommandRef = useLatestRef(async (cmd: ProbeCommand) => {
    // Order is load-bearing: restore before switching view (a miniaturized
    // window's webview is throttled, so a view switch issued first lands late),
    // and set transport after the mini-mode resize rather than before it.
    // Setup verbs first: a wizard covering the window makes every later step
    // meaningless, and a collection has to exist before anything can navigate
    // to an artist in it.
    if (cmd.dismissOnboarding) dismissProbeOnboardingRef.current();
    if (cmd.addCollection) await addProbeCollectionRef.current(cmd.addCollection);
    if (cmd.window === "restore") {
      await getCurrentWindow().unminimize();
      await getCurrentWindow().setFocus();
    }
    // *Leaving* fullscreen happens early and *entering* it happens last (below).
    // A fullscreen window makes everything after it behave oddly — toggling mini
    // mode out of one especially — so a scenario that wants a plain window must
    // get one before anything else is set.
    if (cmd.fullscreen === false) setProbeFullscreenRef.current(false);
    if (cmd.mini !== undefined && cmd.mini !== mini.miniMode) {
      await mini.toggleMiniMode();
    }
    if (cmd.view) {
      library.setView(cmd.view);
      library.clearDetailSelection();
    }
    // After `view`, so `view=X&artist=Y` lands on the detail page rather than
    // being clobbered by the plain view switch above.
    if (cmd.entity) {
      const { kind, name, artistName } = cmd.entity;
      if (kind === "artist") await library.navigateToArtistByName(name);
      else if (kind === "album") await library.navigateToAlbumByName(name, artistName);
      else await library.navigateToTagByName(name);
    }
    // Before `play`, so `open=<path>&play=off` means "load it, paused" rather
    // than racing its own playback.
    if (cmd.open) await openProbePathRef.current(cmd.open, cmd.openKind);
    if (cmd.play !== undefined && cmd.play !== playback.playing) {
      playback.handlePause(); // toggle
    }
    // After `play` — entering fullscreen needs a current track (canFullscreen),
    // so a link that starts playback and goes fullscreen must do them in order.
    if (cmd.fullscreen === true) setProbeFullscreenRef.current(true);
    // Dump after the state changes above, so a link that both navigates and
    // dumps reports where it landed rather than where it started.
    if (cmd.dump) await writeProbeDumpRef.current();
    // Minimizing last: the webview throttles once miniaturized, so anything
    // queued after this would not run until the window comes back.
    if (cmd.window === "minimize") {
      await getCurrentWindow().minimize();
    }
    // Absolutely last — nothing runs after the process is gone.
    if (cmd.quit) {
      // Flush before exiting: store writes are debounced 500ms, and the perf
      // profile's persisted queue is what the next run replays.
      await store.save().catch((e) => console.error("Probe quit: store flush failed:", e));
      await exit(0);
    }
  });

  // Dismiss the first-run wizard, persisting exactly what its own close handler
  // does — reusing that path rather than setting the flags here, so the two
  // can't drift.
  const dismissProbeOnboardingRef = useLatestRef(() => {
    if (showOnboarding) handleOnboardingClose(onboardingProfile ?? "normal");
  });

  // Add a local folder as a collection (see probeControl.ts for why the one
  // mutating verb is allowed). `add_collection` auto-starts the scan.
  const addProbeCollectionRef = useLatestRef(async (path: string) => {
    const name = path.split("/").filter(Boolean).pop() || "Perf";
    try {
      // `add_collection` does not reject a duplicate path — it registers a
      // second collection over the same folder, so every track ends up in the
      // library twice. Setting up twice took a library from 60 to 120 tracks
      // that way, which silently moves the baseline between measured runs.
      const existing = await invoke<Collection[]>("get_collections");
      if (existing.some((c) => c.path === path)) {
        console.debug(`[probe] collection already registered at ${path} — not adding again`);
        return;
      }
      await invoke("add_collection", { kind: "local", name, path });
      console.debug(`[probe] added collection "${name}" at ${path}`);
    } catch (e) {
      // Must not abort the rest of the link — the collection existing is the
      // desired end state, however it got there.
      console.error("Probe: add_collection failed:", e);
    }
  });

  // Declarative fullscreen for the probe. "Am I fullscreen?" is both reads
  // OR'd: the audio overlay and video. Both are *window* fullscreen and never
  // set a DOM :fullscreen element, so `document.fullscreenElement` can't tell.
  const setProbeFullscreenRef = useLatestRef((on: boolean) => {
    const now = audioFullscreen || playback.nativeFullscreen;
    if (on === now) return;
    // Entering needs a track; leaving must work regardless of what's playing.
    if (on && !canFullscreen) return;
    toggleFullscreenForTrack();
  });

  // Resolves an arbitrary path (file or folder) and plays it. Routed through
  // `resolve_dropped_paths` — the same command the Finder drag-and-drop path
  // uses — so folder walking, tag reading and the media filter behave exactly
  // as they do for a real drop, and video is picked up like any other media.
  const openProbePathRef = useLatestRef(async (path: string, kind?: "audio" | "video") => {
    const resolved = await invoke<DroppedTrack[]>("resolve_dropped_paths", { paths: [path] });
    // A folder is the only practical way to seed a queue, and the resolver
    // accepts every media type — so one stray video sorts to the front and a
    // "playing audio" measurement quietly becomes a video-decode measurement.
    const wanted = kind
      ? resolved.filter((d) => (kind === "video") === isVideoTrack(d))
      : resolved;
    if (wanted.length === 0) {
      console.error(`[probe] no playable ${kind ?? "media"} at ${path}`);
      return;
    }
    queueHook.playTracks(
      wanted.map(droppedToQueueTrack),
      0,
    );
  });

  // Gathers the probe state dump and hands it to the backend to write (see
  // write_probe_dump: the caller never names a path). Every source is an
  // existing command — this assembles, it does not instrument.
  const writeProbeDumpRef = useLatestRef(async () => {
    const [facts, trackCount, backendTimings, artists] = await Promise.all([
      invoke<{ appVersion?: string; profile?: string; os?: string; arch?: string }>("collect_diagnostics"),
      invoke<number>("get_track_count").catch((e) => {
        console.error("Probe dump: failed to read track count:", e);
        return null;
      }),
      invoke<TimingEntry[]>("get_startup_timings").catch((e) => {
        console.error("Probe dump: failed to read backend timings:", e);
        return [] as TimingEntry[];
      }),
      // What this profile has, so the harness can configure itself rather than
      // being handed names a human had to look up.
      invoke<Array<{ name: string }>>("get_artists").catch((e) => {
        console.error("Probe dump: failed to read artists:", e);
        return [] as Array<{ name: string }>;
      }),
    ]);
    const track = playback.currentTrack;
    const dump = buildProbeDump({
      appVersion: facts?.appVersion ?? "unknown",
      profile: facts?.profile ?? "unknown",
      os: facts?.os ?? "unknown",
      arch: facts?.arch ?? "unknown",
      trackCount,
      artistNames: artists.map((a) => a.name),
      queueLength: queueHook.queue.length,
      view: library.view,
      playing: playback.playing,
      miniMode: mini.miniMode,
      fullscreen: audioFullscreen || playback.nativeFullscreen,
      currentTrack: track ? `${track.artist_name ?? "?"} — ${track.title}` : null,
      backendTimings,
      frontendTimings: getTimingEntries(),
      capturedAt: new Date().toISOString(),
    });
    const path = await invoke<string>("write_probe_dump", {
      contents: JSON.stringify(dump, null, 2),
    });
    console.debug("[probe] wrote state dump:", path);
  });

  // Whether this profile honours viboplr://probe. Resolved once; null until then
  // so a link arriving during startup is ignored rather than run ungated.
  const probeEnabledRef = useRef<boolean | null>(null);
  useEffect(() => {
    invoke<{ profileName?: string }>("get_profile_info")
      .then(({ profileName }) => { probeEnabledRef.current = isProbeProfile(profileName); })
      .catch((e) => console.error("Failed to read profile info for probe gate:", e));
  }, []);

  // Listen for deep link events. The seen-map outlives the effect so a
  // StrictMode remount's getDeepLinkCurrent can't replay a launch link.
  const deepLinkSeenRef = useRef(new Map<string, number>());
  useEffect(() => {
    // A cold launch can deliver the same URL twice (the launch event and
    // getDeepLinkCurrent), so a repeat is dropped — but only briefly: a user
    // clicking the same "Play in Vibo" again later means it.
    const handled = deepLinkSeenRef.current;
    function handleDeepLink(urls: string[]) {
      for (const raw of urls) {
        const now = Date.now();
        // An entry only matters inside the repeat window, so the map holds
        // just the last few seconds of links.
        for (const [url, at] of handled) if (now - at >= DEEP_LINK_REPEAT_MS) handled.delete(url);
        const seen = handled.get(raw);
        if (seen !== undefined && now - seen < DEEP_LINK_REPEAT_MS) continue;
        handled.set(raw, now);
        console.debug("[deep-link] received:", raw);
        // Handle Subsonic deep links
        const parsed = parseSubsonicUrl(raw);
        if (parsed) {
          setDeepLinkServer({ url: parsed.serverUrl, username: parsed.username, password: parsed.password });
          setShowAddServer(true);
          break;
        }
        // Handle viboplr:// install deep links
        if (raw.startsWith("viboplr://install-plugin?") || raw.startsWith("viboplr://install-plugin/?")) {
          const params = new URLSearchParams(raw.split("?")[1]);
          const url = params.get("url");
          if (url) setDeepLinkInstall({ kind: "plugin", url });
          break;
        }
        if (raw.startsWith("viboplr://install-skin?") || raw.startsWith("viboplr://install-skin/?")) {
          const params = new URLSearchParams(raw.split("?")[1]);
          const url = params.get("url");
          if (url) setDeepLinkInstall({ kind: "skin", url });
          break;
        }
        // Handle viboplr://add-collection (e.g. from the server-directory site)
        if (raw.startsWith("viboplr://add-collection?") || raw.startsWith("viboplr://add-collection/?")) {
          const params = new URLSearchParams(raw.split("?")[1]);
          const kind = params.get("kind") || "subsonic";
          const url = params.get("url");
          if ((kind === "subsonic" || kind === "jellyfin") && url) {
            setDeepLinkServer({
              kind,
              name: params.get("name") || "",
              url,
              username: params.get("username") || "",
              password: params.get("password") || "",
            });
            setShowAddServer(true);
            break;
          }
          if (kind === "manifest" && url) {
            // Music source published as an HTTP manifest (artist catalog).
            // Confirm before subscribing — a clicked link is untrusted input.
            setDeepLinkMusicSource({ name: params.get("name") || "", url });
            break;
          }
          // Non-subsonic kinds fall through to plugin-registered collection handlers
        }
        // Supporter easter egg: the hidden Song Quiz game. There is no sidebar
        // entry — this link is the "present" shared with donors on the
        // website's support page (plus a row at the end of Settings > Debug).
        if (raw === "viboplr://quiz" || raw.startsWith("viboplr://quiz?") || raw.startsWith("viboplr://quiz/")) {
          openQuizRef.current();
          break;
        }
        // Public play/open links (web pages' "Play in Vibo" / "Open in Vibo").
        const appLink = parseAppLink(raw);
        if (appLink) {
          if (restoreAppliedRef.current) {
            runAppLinkRef.current(appLink)
              .catch((e) => console.error("Failed to follow a viboplr link:", e));
          } else {
            pendingAppLinksRef.current.push(appLink);
          }
          break;
        }
        // Perf-probe remote control. Checked before the plugin forward so a
        // probe link is never handed to plugins, and no-ops (rather than
        // forwarding) when the profile gate is closed.
        const probeCmd = parseProbeCommand(raw);
        if (probeCmd) {
          if (probeEnabledRef.current) {
            runProbeCommandRef.current(probeCmd)
              .catch((e) => console.error("Probe command failed:", e));
          } else {
            console.debug("[deep-link] probe link ignored — not a perf profile");
          }
          break;
        }
        // Forward other viboplr:// deep links to plugins
        if (raw.startsWith("viboplr://")) {
          plugins.forwardDeepLink(raw);
        }
      }
    }
    const stopDeepLink = subscribe<string>("deep-link-received", (event) => {
      handleDeepLink([event.payload]);
    });
    // Check for URLs that arrived before listeners were registered
    getDeepLinkCurrent().then((urls) => {
      if (urls && urls.length > 0) handleDeepLink(urls);
    }).catch(() => {}); // eslint-disable-line no-restricted-syntax -- Fire-and-forget: deep link check on startup — no URLs is the common case
    return stopDeepLink;
  }, [plugins.forwardDeepLink, openQuizRef, runAppLinkRef, runProbeCommandRef]);

  const handleMixtapeQueueTracks = useCallback((mixtapePath: string, tracks: Track[], context: { name: string; imagePath?: string | null; metadata?: Record<string, string> | null }) => {
    // Via the canonical conversion, not a hand-rolled literal: this one had
    // drifted, dropping `album_artist_name` (so a compilation's art/navigation
    // resolved off the performer) and, once it existed, `libraryId`. The key
    // guard it used to carry is gone too — `trackToQueueTrack` now mints its
    // own key, so a mixtape row arriving without one is no longer a case.
    const queueTracks: QueueTrack[] = tracks.map(trackToQueueTrack);
    // Its Latest play card points at the file — whatever source the file's
    // metadata names (an album's export would otherwise replay by name).
    latestPlay.directiveRef.current = { kind: "mixtape", path: mixtapePath, title: context.name };
    try {
      queueHook.playTracks(queueTracks, 0, contextFromMixtapeMetadata(context.name, context.imagePath ?? null, context.metadata ?? null));
    } finally {
      latestPlay.directiveRef.current = null;
    }
  }, [queueHook.playTracks]);
  const handleMixtapeQueueTracksRef = useLatestRef(handleMixtapeQueueTracks);

  // Play a .mixtape now. The backend answers with the tracks themselves — the
  // audio is played in place, nothing is unpacked — so the play doesn't hang on
  // an event someone has to be listening for at the right moment (it used to:
  // a launch-time mixtape's "just play" event could land while this
  // component's listener was being re-registered, and nothing played).
  const mixtapePreviewPathRef = useLatestRef(mixtapePreviewPath);
  // A mixtape dropped before the saved queue is applied waits here, or the
  // restore would replace the queue it started.
  const pendingDroppedMixtapeRef = useRef<string | null>(null);
  const playMixtapeFile = useCallback((path: string) => {
    // The preview modal owns the choice while it's open; replacing the queue
    // behind it would play something the user hasn't picked yet.
    if (mixtapePreviewPathRef.current) return;
    trackTelemetry("playlist_loaded", { format: "mixtape" });
    invoke<OpenedMixtape>("open_mixtape_for_play", { path })
      .then((mixtape) => {
        handleMixtapeQueueTracksRef.current(path, mixtape.tracks, {
          name: mixtape.title || "Mixtape",
          imagePath: mixtape.coverPath,
          metadata: mixtape.metadata,
        });
      })
      .catch((err) => {
        console.error("Failed to play mixtape:", err);
        notify(`Couldn't play the mixtape: ${err}`, { kind: "error" });
      });
  }, [handleMixtapeQueueTracksRef, mixtapePreviewPathRef, notify]);
  useAssignRef(playMixtapeFileRef, playMixtapeFile);

  // A .mixtape the OS asked us to open (Explorer double-click / Finder / a
  // second launch). The backend stash is the single consumption point
  // (pull-once), the `mixtape-file-opened` event only a nudge — a cold launch
  // delivers the path before any listener exists. Consumed only once the
  // restored queue is applied, or the restore would replace the mixtape.
  const consumePendingMixtapeOpen = useCallback(() => {
    invoke<string | null>("take_pending_mixtape_open")
      .then((path) => {
        if (path) playMixtapeFile(path);
      })
      .catch(err => console.error("Failed to take the pending mixtape:", err));
  }, [playMixtapeFile]);

  // Listen for mixtape file opened events (from file association / CLI) — play immediately
  useEffect(() => {
    return subscribe<string>("mixtape-file-opened", () => {
      if (!restoreAppliedRef.current) return; // stash consumed after restore applies
      consumePendingMixtapeOpen();
    });
  }, [consumePendingMixtapeOpen]);

  // Handle drag-and-drop of .mixtape files onto the window — play immediately
  useEffect(() => {
    const unlisten = getCurrentWindow().onDragDropEvent((event) => {
      if (event.payload.type === "drop") {
        const paths: string[] = event.payload.paths;
        const mixtapePath = paths.find(isMixtapePath);
        if (!mixtapePath) return;
        if (restoreAppliedRef.current) playMixtapeFile(mixtapePath);
        else pendingDroppedMixtapeRef.current = mixtapePath;
      }
    });
    return () => {
      unlisten.then(f => f());
    };
  }, [playMixtapeFile]);

  // Restore the last session: settings, saved queue, window. See
  // startup/useRestoreSession.ts — most settings restore themselves
  // (usePersistedSetting); what is left here is the hand-off afterwards.
  useRestoreSession({
    restoredRef, appRestoring, setAppRestoring,
    playback, library, queueHook, mini, zoom, videoLayout, notify,
    applyEngineCapabilities,
    setCrossfadeSecs, setLastDownloadDest, setScrobbleSettings, setScrollLongTitles, setDebugLoggingRef,
    onRestoreApplied: () => {
      // Only now is a profile-switch flush safe: the saved queue is applied (or
      // there was none), so flushing can no longer overwrite it with the empty
      // default. Consume any switch request stashed during startup.
      restoreAppliedRef.current = true;
      consumePendingProfileSwitch();
      // Same reasoning for a mixtape the app was launched to open, or one
      // dropped on the window before now.
      consumePendingMixtapeOpen();
      const dropped = pendingDroppedMixtapeRef.current;
      pendingDroppedMixtapeRef.current = null;
      if (dropped) playMixtapeFile(dropped);
      // ...and for audio/video files the app was launched to open.
      openedMedia.onRestoreApplied();
      // ...and for station files, or a station waiting on the plugins.
      stationOpener.onRestoreApplied();
      // ...and for a play/open link that launched the app.
      for (const link of pendingAppLinksRef.current.splice(0)) {
        runAppLinkRef.current(link).catch((e) => console.error("Failed to follow a viboplr link:", e));
      }
    },
  });

  // Fetch main playlist directory on mount
  useEffect(() => {
    invoke<string>("main_playlist_dir").then(setMainPlaylistDir).catch(console.error);
  }, []);

  // One-shot Collections-view hint: after the ALBUMARTIST update, local
  // libraries scanned before it keep per-track-artist album forks until a Full
  // Rescan re-keys them — the banner points at that button. Default true
  // (hidden) so nothing flashes before the store answers. A profile with no
  // local collections has nothing scanned under the old keying, so it is
  // marked dismissed up front rather than nagging a future first folder.
  const [albumArtistHintDismissed, setAlbumArtistHintDismissed] = useState(true);
  useEffect(() => {
    if (appRestoring) return;
    let cancelled = false;
    (async () => {
      try {
        const dismissed = await store.get<boolean>("albumArtistRescanHintDismissed");
        if (dismissed || cancelled) return;
        const cols = await invoke<Collection[]>("get_collections");
        if (cancelled) return;
        if (cols.some((c) => c.kind === "local")) {
          setAlbumArtistHintDismissed(false);
        } else {
          await store.set("albumArtistRescanHintDismissed", true);
        }
      } catch (e) {
        console.error("Failed to evaluate album-artist rescan hint:", e);
      }
    })();
    return () => { cancelled = true; };
  }, [appRestoring]);
  const dismissAlbumArtistHint = useCallback(() => {
    setAlbumArtistHintDismissed(true);
    store.set("albumArtistRescanHintDismissed", true).catch((e) =>
      console.error("Failed to persist albumArtistRescanHintDismissed:", e));
  }, []);

  // First-run onboarding: decide once after restore completes. Existing
  // profiles (collections present, or the legacy plugin-recommendations flag
  // set) are marked complete silently so only fresh profiles see the wizard.
  useEffect(() => {
    if (appRestoring) return;
    let cancelled = false;
    (async () => {
      try {
        const savedProfile = await store.get<string>("onboardingProfile");
        if (!cancelled) setOnboardingProfile(normalizeProfile(savedProfile));
        const complete = await store.get<boolean>("onboardingComplete");
        if (complete || cancelled) return;
        const recsShown = await store.get<boolean>("pluginRecommendationsShown");
        const cols = await invoke<Collection[]>("get_collections");
        if (cancelled) return;
        const decision = onboardingDecision({
          onboardingComplete: !!complete,
          pluginRecommendationsShown: !!recsShown,
          collectionCount: cols.length,
        });
        if (decision === "mark-complete") {
          await store.set("onboardingComplete", true);
        } else if (decision === "show") {
          // Prefetch the gallery for the plugins step; a failure just leaves
          // that step in its retry state instead of blocking the wizard.
          plugins.fetchPluginGallery(true).catch(console.error);
          setShowOnboarding(true);
        }
      } catch (e) {
        console.error("Failed to evaluate onboarding state:", e);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appRestoring]);

  // Refresh the algorithmic ("Made for you") auto-playlists ~daily, after restore.
  // The store key throttles how often we bother invoking; the backend itself
  // regenerates only the mixes whose 24h snapshot is stale (force:false), so this
  // is cheap on warm launches and never blocks the UI. The manual Refresh button
  // in PlaylistsView passes force:true. Mirrors the Home 24h snapshot model.
  useEffect(() => {
    if (appRestoring) return;
    (async () => {
      try {
        const last = (await store.get<number>("autoPlaylistsRefreshedAt")) ?? 0;
        if (Date.now() - last < 24 * 60 * 60 * 1000) return;
        await invoke("ensure_auto_playlists", { force: false });
        await store.set("autoPlaylistsRefreshedAt", Date.now());
      } catch (e) {
        console.error("Failed to ensure auto playlists:", e);
      }
    })();
     
  }, [appRestoring]);

  // The 24h throttle above is wrong at two moments, so a completed scan/sync
  // re-checks: when the library has no mixes at all (the backend persists no
  // empty mix, so a refresh that ran before the first scan finished leaves the
  // section empty for a day) and when a collection the app hasn't seen before
  // just finished (its artists/tags/decades are in no existing snapshot).
  // `decideAutoRerunAfterSync` owns that decision; everything else is a no-op.
  useEffect(() => {
    if (appRestoring) return;
    let inFlight = false;
    const check = async (collectionId: number | null) => {
      // Collections sync in parallel, so several completions can land at once;
      // one regeneration at a time is enough (the next event re-checks).
      if (inFlight) return;
      inFlight = true;
      try {
        const rows = await invoke<Array<{ system_kind: string | null }>>("get_playlists");
        const seen = (await store.get<number[]>("autoPlaylistCollections")) ?? [];
        const decision = decideAutoRerunAfterSync({
          hasAutoPlaylists: rows.some(isAuto),
          seenCollectionIds: seen,
          collectionId,
        });
        if (decision.nextSeenCollectionIds !== seen) {
          await store.set("autoPlaylistCollections", decision.nextSeenCollectionIds);
        }
        if (!decision.run) return;
        console.debug(`Regenerating auto playlists after sync (${decision.reason})`);
        await invoke("ensure_auto_playlists", { force: decision.force });
        // Only stamp the throttle when mixes actually exist now: stamping a run
        // that produced nothing is what strands the section empty for 24h.
        const after = await invoke<Array<{ system_kind: string | null }>>("get_playlists");
        if (after.some(isAuto)) {
          await store.set("autoPlaylistsRefreshedAt", Date.now());
        }
      } catch (e) {
        console.error("Failed to re-check auto playlists after sync:", e);
      } finally {
        inFlight = false;
      }
    };
    const stopScan = subscribe<{ collectionId?: number }>("scan-complete", (event) => {
      check(event.payload.collectionId ?? null).catch(console.error);
    });
    const stopSync = subscribe<{ collectionId?: number }>("sync-complete", (event) => {
      check(event.payload.collectionId ?? null).catch(console.error);
    });
    // A failed sync can still have brought tracks in (some albums couldn't be
    // read), so an empty section is filled. No collection id: it counts as seen
    // only once it has synced completely.
    const stopError = subscribe("sync-error", () => {
      check(null).catch(console.error);
    });
    return combineUnlisten(stopScan, stopSync, stopError);
  }, [appRestoring]);

  usePersistMirror("eqEnabled", playback.eqEnabled, restoredRef);

  usePersistMirror("eqMode", playback.eqMode, restoredRef);


  usePersistMirror("eqPreset", playback.eqPreset, restoredRef);

  usePersistMirror("eqGains", playback.eqGains, restoredRef);


  usePersistMirror("eqPreGainDb", playback.eqPreGainDb, restoredRef);

  usePersistMirror("eqBassDb", playback.eqBassDb, restoredRef);

  usePersistMirror("eqTrebleDb", playback.eqTrebleDb, restoredRef);

  usePersistMirror("eqClipProtection", playback.eqClipProtection, restoredRef);

  usePersistMirror("rgMode", playback.rgMode, restoredRef);

  usePersistMirror("rgPreampDb", playback.rgPreampDb, restoredRef);

  usePersistMirror("rgPreventClip", playback.rgPreventClip, restoredRef);


  // Forward frontend errors to the backend log file, the in-memory report
  // buffer, and telemetry. Three destinations because each covers a different
  // gap: the log file is the richest but is OFF by default, the ring buffer is
  // always on but local-only (feeds "Report a problem"), and telemetry is the
  // only one that reaches us unprompted — as a bucketed kind, never the text.
  useEffect(() => {
    // A render loop that throws fires window.onerror hundreds of times a
    // second. The local buffer self-bounds (ring); telemetry caps `app_error`
    // per session itself (telemetry.ts → CAPPED_EVENTS).
    const reportError = (scope: string, cause: unknown) => {
      trackTelemetry("app_error", { scope, error_kind: classifyErrorKind(cause) });
    };
    const onError = (e: ErrorEvent) => {
      const message = `${e.message} at ${e.filename}:${e.lineno}`;
      recordAppError("window", message, e.error instanceof Error ? e.error.stack : undefined);
      reportError("window", e.error ?? e.message);
      invoke("write_frontend_log", { level: "error", message, section: "fr-error" }).catch(() => {}); // eslint-disable-line no-restricted-syntax -- Fire-and-forget: avoid infinite loop if the error logger itself fails
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      recordAppError("unhandledrejection", errorText(e.reason), e.reason instanceof Error ? e.reason.stack : undefined);
      reportError("rejection", e.reason);
      invoke("write_frontend_log", { level: "error", message: `Unhandled rejection: ${e.reason}`, section: "fr-error" }).catch(() => {}); // eslint-disable-line no-restricted-syntax -- Fire-and-forget: avoid infinite loop if the error logger itself fails
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  // Trigger image fetch for selected entities (getImage auto-fetches on first access)
  useEffect(() => {
    if (library.selectedArtist === null) return;
    const artist = library.artists.find(a => a.id === library.selectedArtist);
    if (artist) artistImageCache.getImage(artist.name);
  }, [library.selectedArtist, library.artists]);

  useEffect(() => {
    if (library.selectedAlbum === null) return;
    const album = library.albums.find(a => a.id === library.selectedAlbum);
    if (album) albumImageCache.getImage(album.title, album.artist_name);
  }, [library.selectedAlbum, library.albums]);

  useEffect(() => {
    if (library.selectedTag === null) return;
    const tag = library.tags.find(t => t.id === library.selectedTag);
    if (tag) tagImageCache.getImage(tag.name);
  }, [library.selectedTag, library.tags]);

  // Ranked tag-suggestion pool for TagEditor surfaces (library tags by frequency).
  const tagSuggestionPool = useMemo(
    () => buildTagSuggestionPool(
      library.tags.map((t) => ({ name: t.name, track_count: t.track_count })),
      [],
    ),
    [library.tags],
  );

  // Resolve track for the detail view — try local lookups (sync), fall back to backend (async)
  const detailTrackLocal = useMemo(() => {
    const sel = library.selectedTrack;
    // Only a library selection can be in the loaded page — an id-less entry
    // lives in the queue and is resolved by the effect below.
    if (sel?.kind !== "library") return null;
    return library.tracks.find(t => t.id === sel.libraryId) ?? null;
  }, [library.selectedTrack, library.tracks]);

  useEffect(() => {
    const sel = library.selectedTrack;
    if (sel === null) { setDetailTrack(null); return; }
    if (detailTrackLocal) { setDetailTrack(detailTrackLocal); return; }
    // Fetch from backend as last resort
    let cancelled = false;
    if (sel.kind === "entry") {
      // Id-less entry — build a synthetic Track from the queue or currentTrack
      const queueTrack = queueHook.queue.find(t => t.key === sel.key)
        ?? (playback.currentTrack?.key === sel.key ? playback.currentTrack : null);
      if (queueTrack) {
        // Render a synthetic (id-less) track immediately so the hero shows without delay…
        setDetailTrack({
          id: null, path: queueTrack.path,
          title: queueTrack.title, artist_id: null, artist_name: queueTrack.artist_name,
          album_id: null, album_title: queueTrack.album_title,
          album_artist_name: queueTrack.album_artist_name ?? null, year: null,
          track_number: null, duration_secs: queueTrack.duration_secs,
          format: queueTrack.format, file_size: null, collection_id: null,
          collection_name: null, liked: trackLikeStore.lookup(queueTrack.title, queueTrack.artist_name),
          added_at: null, modified_at: null,
          image_url: queueTrack.image_url,
        });
        if (queueTrack.album_title) {
          albumImageCache.getImage(queueTrack.album_title, queueTrack.album_artist_name ?? queueTrack.artist_name);
        }
        if (queueTrack.artist_name) {
          artistImageCache.getImage(queueTrack.artist_name);
        }
        // …but resolve the real library row so tags, audio properties, and
        // library-only actions work for now-playing / restored / external tracks
        // that exist in the library. Try the exact path first (same source, exact
        // match — local file:// / subsonic:// round-trip via the backend's
        // PATH_EXPR), then fall back to metadata (catches a same-song different
        // copy in the library, e.g. a stream you also own locally). Genuinely
        // external tracks resolve to nothing → the synthetic track stays.
        (async () => {
          let found: Track | null = null;
          if (queueTrack.path) {
            const id = await invoke<number | null>("find_track_id_by_path", { path: queueTrack.path });
            if (id != null) found = await invoke<Track>("get_track_by_id", { trackId: id });
          }
          if (!found) {
            found = await invoke<Track | null>("find_track_by_metadata", {
              title: queueTrack.title,
              artistName: queueTrack.artist_name ?? null,
              albumName: queueTrack.album_title ?? null,
            });
          }
          if (!cancelled && found) setDetailTrack(found);
        })().catch(e => console.error("Failed to resolve library track for detail view:", e));
      } else {
        setDetailTrack(null);
      }
      // Same cleanup as the library branch below: without it this run's
      // `cancelled` flag can never be set, so a slow path/metadata resolve
      // could setDetailTrack() over a newer selection's page.
      return () => { cancelled = true; };
    }
    invoke<Track>("get_track_by_id", { trackId: sel.libraryId })
      .then(t => { if (!cancelled) setDetailTrack(t); })
      .catch(e => {
        console.error("Failed to load track detail:", e);
        if (!cancelled) setDetailTrack(null);
      });
    return () => { cancelled = true; };
  }, [library.selectedTrack, detailTrackLocal]);

  // Keep the Track-detail header fresh on in-place track patches (e.g. a
  // like/dislike). The detail view renders `detailTrackLocal ?? detailTrack`,
  // and for tracks opened from the Library (SearchView keeps its own results)
  // `detailTrackLocal` is null, so the backend-fetched `detailTrack` is what's
  // shown — and nothing else patches it. Mirror the pattern used by SearchView
  // and useEntityDetail: subscribe to trackEvents and patch by id.
  useEffect(() => {
    return subscribeTrackEvents(event => {
      if (event.kind === "patch") {
        setDetailTrack(prev => prev && prev.id === event.trackId ? { ...prev, ...event.patch } : prev);
      } else if (event.kind === "liked") {
        setDetailTrack(prev => prev ? applyLikedCopies([prev], event.likedOf)[0] : prev);
      } else {
        const removed = new Set(event.trackIds);
        setDetailTrack(prev => prev && prev.id != null && removed.has(prev.id) ? null : prev);
      }
    });
  }, []);


  useEffect(() => {
    if (!restoredRef.current) return;
    if (detailTrack) {
      store.set("fallbackTrackName", { name: detailTrack.title, artistName: detailTrack.artist_name ?? undefined, albumTitle: detailTrack.album_title ?? undefined });
    } else {
      store.set("fallbackTrackName", null);
    }
  }, [detailTrack]);

  // Fetches the playing local video's first frame for `nowPlayingArtSrc`
  // (`videoFramePath`, computed beside the art above). Frames go through the
  // shared VideoFrameQueue — extracted on demand, with no backend event when one
  // lands, so this subscribes until the entry settles. Every way of not getting
  // a frame settles as `src: null`, so the art falls back to album → artist
  // instead of staying blank. Only a local file or a Jellyfin video has a frame
  // source (`hasVideoArtSource`), mirroring useVideoFrames / useQueueVideoFrames.
  useEffect(() => {
    if (!videoFramePath) return;
    let cancelled = false;
    let unsubFrames: (() => void) | null = null;
    const settle = (src: string | null) => {
      if (!cancelled) setCurrentVideoFrame({ path: videoFramePath, src });
    };
    (async () => {
      const trackId = await invoke<number | null>("find_track_id_by_path", { path: videoFramePath });
      const fq = videoFrameQueueRef.current;
      if (cancelled) return;
      if (trackId == null || !fq) { settle(null); return; }
      // True once the entry has settled (ready or unavailable); false while loading.
      const takeFrame = (): boolean => {
        const entry = fq.getEntry(trackId);
        if (entry.status === "ready") { settle(entry.frames[0] ?? null); return true; }
        if (entry.status === "unavailable") { settle(null); return true; }
        return false;
      };
      if (takeFrame()) return;
      unsubFrames = fq.subscribe(() => {
        if (cancelled) return;
        if (takeFrame()) { unsubFrames?.(); unsubFrames = null; }
      });
      fq.enqueue(trackId);
    })().catch(e => {
      console.error("Failed to resolve the playing video's first frame:", e);
      settle(null);
    });
    return () => { cancelled = true; if (unsubFrames) { unsubFrames(); unsubFrames = null; } };
  }, [videoFramePath]);


  const handleToggleLikeRef = useRef((_track: QueueTrack) => {});
  const handleToggleDislikeRef = useRef((_track: QueueTrack) => {});

  // In-app keyboard shortcuts (window keydown). OS-level media keys are handled
  // separately: useOsMediaControls (macOS / Windows), useGlobalShortcuts (Linux).
  useInAppKeyboardShortcuts({
    library, playback, queueHook, mini,
    volume: controlsVolume,
    handleSeek: playback.handleSeek,
    handlePause: playback.handlePause,
    currentTrack: playback.currentTrack,
    goBack: () => goBackRef.current(),
    queueHistoryBack: latestPlay.goBack,
    queueHistoryForward: latestPlay.goForward,
    toggleLike: (t) => { const song = playingSong(t, streamTitle); if (song) handleToggleLikeRef.current(song); },
    toggleDislike: (t) => { const song = playingSong(t, streamTitle); if (song) handleToggleDislikeRef.current(song); },
    focusSearch: () => searchInputRef.current?.focus(),
    handleNext: () => handleNext(),
    handleToggleQueueCollapsed,
    handleToggleSidebar,
    toggleNotifications: () => notifications.setListOpen(!notifications.listOpen),
    canFullscreen,
    toggleFullscreenForTrack,
    adjustZoom,
    miniSearchOpen: miniSearch.isOpen,
    openMiniSearch: (initialChar) => miniSearch.open(initialChar),
    profileSwitchActive: profileSwitch.switching !== null,
  });


  // onEnded handler — uses refs to avoid stale closures from useCallback([])
  const autoContinueRef = useLatestRef(autoContinue);
  const queueModeRef = useLatestRef(queueHook.queueMode);
  const handleStopRef = useLatestRef(playback.handleStop);
  const playNextRef = useLatestRef(queueHook.playNext);
  const addToQueueAndPlayRef = useLatestRef(queueHook.addToQueueAndPlay);
  const addToQueueRef = useLatestRef(queueHook.addToQueue);
  const waitForLoadingPlayRef = useLatestRef(queueHook.waitForLoadingPlay);
  const playLoadingRef = useLatestRef(queueHook.loadingPlay !== null);
  const queueRef = useLatestRef(queueHook.queue);


  // A bulk like change (Import likes file, or a plugin's loved-tracks import)
  // can move any number of artists, albums and tags too, so reload the library
  // lists. Track hearts need nothing here: the track-like store reloads itself
  // on the same event (useTrackLikeStoreSync), and queue entries carry no like.
  useEffect(() => {
    return subscribe<{ kind?: string }>("entity-likes-changed", (event) => {
      if (event.payload?.kind !== "bulk") return;
      library.loadLibrary().catch(e => console.error("Failed to reload library after likes import:", e));
      library.loadTracks().catch(e => console.error("Failed to reload tracks after likes import:", e));
    });
  }, [library.loadLibrary, library.loadTracks]);

  // The session so far, for auto-continue's plugins: the queue (to skip what
  // was just heard) and its first entry (what the user started from).
  const libraryEmptyRef = useLatestRef(library.trackCount === 0);
  const autoContinueContext = () => ({
    // Stations are not songs: neither heard recently nor a seed to steer by.
    recent: queueRef.current.filter((t) => !t.is_live),
    sessionSeed: queueRef.current.find((t) => !t.is_live) ?? null,
    libraryEmpty: libraryEmptyRef.current,
  });

  // One auto-continue fetch per playing track, shared by the lead-time
  // prefetch and the end-of-queue path. A plugin suggestion can take seconds,
  // so without this a track ending while the prefetch still waits started a
  // second full lookup (and could queue two picks). Kept after it settles —
  // a prefetch that found nothing answers the end-of-queue path too — and
  // dropped once its pick has been queued or the track changes.
  const autoContinueFetchRef = useRef<{ key: string; promise: Promise<QueueTrack | null> } | null>(null);
  const fetchAutoContinue = (track: QueueTrack): Promise<QueueTrack | null> => {
    const inFlight = autoContinueFetchRef.current;
    if (inFlight && inFlight.key === track.key) return inFlight.promise;
    const promise = autoContinueRef.current.fetchTrack(playingSong(track, streamTitle) ?? track, autoContinueContext());
    autoContinueFetchRef.current = { key: track.key, promise };
    return promise;
  };
  const fetchAutoContinueRef = useLatestRef(fetchAutoContinue);

  useAssignRef(prefetchNextRef, () => {
    const ac = autoContinueRef.current;
    const track = currentTrackRef.current;
    if (!ac.enabled || !track) return;
    // The queue only *looks* empty ahead: a play is still loading, and what
    // plays next is its first track. Prefetching here is what used to hijack a
    // plugin radio — the seed is one track long, so the lead-time prefetch
    // fires mid-scrape and an unrelated song plays while the station lands
    // behind it.
    if (playLoadingRef.current) {
      console.debug("[prefetch] Skipped — a play is still loading");
      return;
    }
    console.debug(`[prefetch] Fetching auto-continue track (current: "${track.title}")`);
    fetchAutoContinueRef.current(track).then(next => {
      if (!next) {
        console.debug("[prefetch] Auto-continue returned no track");
        return;
      }
      const wanted = prefetchStillWanted({
        fetchedForKey: track.key,
        currentKey: currentTrackRef.current?.key ?? null,
        hasNext: peekNextRef.current() !== null,
        playLoading: playLoadingRef.current,
      });
      if (!wanted) {
        console.debug(`[prefetch] Dropped "${next.title}" — playback moved on while it was fetched`);
        return;
      }
      if (autoContinueFetchRef.current?.key === track.key) autoContinueFetchRef.current = null;
      console.debug(`[prefetch] Queued "${next.title}" by ${next.artist_name}`);
      addToQueueRef.current(next);
    });
  });

  // The queue ran out: extend it with auto-continue, else stop.
  const endOfQueue = useCallback(async (source: "user" | "auto" = "user") => {
    const ac = autoContinueRef.current;
    const track = currentTrackRef.current;
    // Auto-continue extends the queue only in Normal mode. In repeat-all /
    // repeat-one, playNext never returns false, so this branch is unreachable
    // there anyway — the explicit mode check is belt-and-suspenders + intent.
    if (queueModeRef.current === "normal" && ac.enabled && track) {
      // Reuses a prefetch still in flight for this track rather than asking again.
      const next = await fetchAutoContinueRef.current(track);
      if (autoContinueFetchRef.current?.key === track.key) autoContinueFetchRef.current = null;
      // Something else started while we waited: leave it playing.
      if (currentTrackRef.current?.key !== track.key) return;
      if (next) {
        addToQueueAndPlayRef.current(next, source);
        return;
      }
    }
    handleStopRef.current();
  }, [fetchAutoContinueRef, addToQueueAndPlayRef, autoContinueRef, currentTrackRef, handleStopRef, queueModeRef]);
  const handleNext = useCallback(async (source: "user" | "auto" = "user") => {
    if (playNextRef.current(source)) return;
    // Nothing left to play, but a play is still loading (a plugin radio seeded
    // from one track, a Home card scraping its list): what plays next is its
    // first track, so wait for it. Auto-continuing here would wander off to an
    // unrelated song and leave the station queued behind it.
    if (await waitForLoadingPlayRef.current(source)) return;
    await endOfQueue(source);
  }, [endOfQueue, waitForLoadingPlayRef, playNextRef]);

  useAssignRef(osMediaNextRef, () => handleNext());
  // Engine-side "ended with nothing gapless-armed" (gapless and crossfade
  // hand over inside the engine, so reaching here means the queue advances).
  useAssignRef(nativeEndedRef, () => handleNext("auto"));

  // UI verbs for the control API (ui.navigate / ui.action / ui.get). Each one
  // goes through the handler a click reaches — library navigation, the queue
  // toggle, the bar menu's download — so a navigated page is the page a
  // person would have opened. Validation lives in utils/uiControl.ts.
  const uiNavigate = async (target: NavigateTarget) => {
    switch (target.kind) {
      case "view":
        library.setView(target.view);
        library.clearDetailSelection();
        return;
      case "artist":
        await library.navigateToArtistByName(target.name);
        return;
      case "album":
        await library.navigateToAlbumByName(target.name, target.artistName);
        return;
      case "tag": {
        const tag = await invoke<{ id: number } | null>("find_tag_by_name", { name: target.name });
        if (!tag) throw new Error(`no tag named "${target.name}"`);
        await library.navigateToTagByName(target.name);
        return;
      }
      case "track":
        await library.navigateToTrackByName(target.title, target.artistName, target.albumTitle);
        return;
      case "settings":
        library.setView("settings");
        library.clearDetailSelection();
        if (target.section) setSettingsScrollTarget(target.section);
        return;
      case "plugin": {
        const exists = plugins.sidebarItemsUnfiltered.some((i) => i.pluginId === target.pluginId && i.id === target.viewId);
        if (!exists) throw new Error(`plugin view ${target.pluginId}:${target.viewId} not found (is the plugin enabled?)`);
        handleOpenPluginView(target.pluginId, target.viewId, target.query);
        return;
      }
    }
  };
  const fullscreenNow = () => audioFullscreen || playback.nativeFullscreen;
  const uiAction = async (a: UiAction) => {
    switch (a.action) {
      case "queuePanel":
        if (a.open === queueCollapsed) handleToggleQueueCollapsed();
        return;
      case "nowPlayingAbout":
        setNowPlayingAboutOpen(a.open);
        return;
      case "nowPlayingLyrics":
        if (a.open) setNowPlayingAboutOpen(false);
        setNowPlayingLyricsHidden(!a.open);
        return;
      case "eqPanel":
        if (!setEqPanelOpen(fullscreenNow() ? "fullscreen" : "bar", a.open)) {
          throw new Error("the equalizer isn't available right now (mini player, or no playback bar)");
        }
        return;
      case "bitPerfect":
        if (!bitPerfect.control) throw new Error("Bit-perfect mode isn't available (needs the native engine on macOS or Windows)");
        if (a.on !== bitPerfect.on) bitPerfect.control.onToggle();
        return;
      case "bitPerfectConfirm":
        if (!bitPerfect.confirmPin) throw new Error("no Bit-perfect confirmation is open");
        await bitPerfect.confirmEnable(false);
        return;
      case "search":
        if (a.query.trim()) centralSearch.setQuery(a.query);
        else centralSearch.close();
        return;
      case "heroLook":
        setHeroEffectMode(a.look);
        return;
      case "showcase":
        setShowcase(a.on);
        setShowcaseRedact(a.on ? a.redact : []);
        return;
      case "bulkEdit": {
        const tracks = await invoke<Track[]>("get_tracks_by_ids", { ids: a.trackIds });
        if (tracks.length === 0) throw new Error("no library tracks found for the given trackIds");
        contextMenuActions.setBulkEditTracks(tracks);
        return;
      }
      case "download": {
        const t = playback.currentTrack;
        if (!t) throw new Error("nothing is playing");
        if (!downloadPlan) throw new Error("no downloader handles the playing track's source");
        openDownloadForCurrentTrack(t, downloadPlan);
        return;
      }
      case "closeModals":
        centralSearch.close();
        contextMenuActions.setBulkEditTracks(null);
        setDownloadModal(null);
        if (bitPerfect.confirmPin) bitPerfect.cancelEnable();
        return;
      case "scroll": {
        // The view's own scroller: the tallest scrollable element inside the
        // content column (each view scrolls itself; `.content` doesn't).
        const root = document.querySelector(".content");
        const candidates = root ? [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))] : [];
        let scroller: Element | null = null;
        for (const el of candidates) {
          if (el.scrollHeight - el.clientHeight < 8) continue;
          const overflow = getComputedStyle(el).overflowY;
          if (overflow !== "auto" && overflow !== "scroll") continue;
          if (!scroller || el.clientHeight > scroller.clientHeight) scroller = el;
        }
        if (!scroller) throw new Error("nothing to scroll in this view");
        const top = a.to === "top" ? 0 : a.to === "bottom" ? scroller.scrollHeight : a.to;
        scroller.scrollTo({ top, behavior: a.smooth ? "smooth" : "auto" });
        return;
      }
    }
  };
  // Memoized: the lookups scan whole library lists, and App renders on every
  // playback tick.
  const uiEntity = useMemo(
    () => resolveUiEntity({
      view: library.view,
      selectedArtist: library.selectedArtist,
      selectedAlbum: library.selectedAlbum,
      selectedTag: library.selectedTag,
      selectedTrack: library.selectedTrack,
      artists: library.artists,
      albums: library.albums,
      tags: library.tags,
      fallbackTrackName: library.fallbackTrackName,
      fallbackAlbumName: library.fallbackAlbumName,
      fallbackArtistName: library.fallbackArtistName,
      detailTrack: detailTrackLocal ?? detailTrack,
    }),
    [library.view, library.selectedArtist, library.selectedAlbum, library.selectedTag, library.selectedTrack,
      library.artists, library.albums, library.tags, library.fallbackTrackName, library.fallbackAlbumName,
      library.fallbackArtistName, detailTrackLocal, detailTrack],
  );
  const uiContext = useUiContext(
    { view: library.view, entity: uiEntity, audioFullscreen, mini: mini.miniMode },
    uiContextRef,
    (ctx) => plugins.dispatchEvent("ui:context-changed", ctx),
  );

  // Anonymous usage telemetry: the screen on display, as a coarse path (no
  // entity names or ids) — Umami's Overview counts these pageviews. The page
  // key only tells two pages of the same kind apart (artist A → artist B is a
  // new view); it stays in memory and is never sent. Sent only once the
  // telemetry setting is known and the screen has settled (see telemetry.ts).
  // On a plugin view, the tab its manifest lets telemetry name (else none), and
  // whether to hold the report while a view that declares tabs shows none.
  const [telemetryPluginId, ...telemetryViewParts] = library.view.startsWith("plugin:")
    ? library.view.slice("plugin:".length).split(":")
    : [null];
  const telemetryViewId = telemetryViewParts.join(":");
  const telemetryPluginData = telemetryPluginId ? plugins.getViewData(telemetryPluginId, telemetryViewId) : null;
  const telemetryPluginTabs = useMemo(() => {
    if (!telemetryPluginId) return { tab: null, hold: false };
    const manifest = plugins.pluginStates.find((p) => p.id === telemetryPluginId)?.manifest;
    return pluginTelemetryTab(telemetryPluginData, declaredTelemetryTabs(manifest, telemetryViewId));
  }, [telemetryPluginId, telemetryViewId, plugins.pluginStates, telemetryPluginData]);
  const telemetryScreen = telemetryPath({
    view: library.view,
    albumOpen: library.selectedAlbum !== null,
    trackOpen: library.selectedTrack !== null || library.fallbackTrackName !== null,
    pluginTab: telemetryPluginTabs.tab,
  });
  const telemetryHold = telemetryPluginTabs.hold;
  const selTrack = library.selectedTrack;
  const telemetryPageKey = JSON.stringify([
    telemetryScreen,
    library.selectedArtist,
    library.selectedAlbum,
    library.selectedTag,
    selTrack ? (selTrack.kind === "library" ? selTrack.libraryId : selTrack.key) : null,
    library.fallbackTrackName,
    library.fallbackAlbumName,
    library.fallbackArtistName,
  ]);
  useEffect(() => {
    // A plugin view between tab bars (loading mid-switch) reports nothing; the
    // tabbed path that follows is the next page.
    if (telemetryHold) return;
    trackScreen(telemetryScreen, telemetryPageKey);
  }, [telemetryScreen, telemetryPageKey, telemetryHold]);

  const uiState = (): UiStateInput => {
    const modals: string[] = [];
    if (showOnboarding) modals.push("onboarding");
    if (contextMenuActions.bulkEditTracks) modals.push("bulk-edit");
    if (downloadModal) modals.push("download");
    if (bitPerfect.confirmPin) modals.push("bit-perfect-confirm");
    if (centralSearch.isOpen) modals.push("search");
    // Dialogs waiting on the user's answer — an assistant that asked for an
    // install sees what it is waiting on.
    if (assistantInstall.flow) modals.push("extension-install");
    if (plugins.optionalPermissionsRequest || permissionQueue.length > 0) modals.push("plugin-permissions");
    if (plugins.unsignedProgramsRequest) modals.push("unsigned-programs");
    if (plugins.programInstallRequest) modals.push("program-install");
    if (plugins.dependencyRunRequest) modals.push("program-run");
    if (dependencies.modalState) modals.push("tool-install");
    if (dependencies.consentRequest) modals.push("tool-definition-consent");
    if (dependencies.unverifiedRequest) modals.push("tool-unverified");
    const sel = library.selectedTrack;
    return {
      view: library.view,
      selectedArtistId: library.selectedArtist,
      selectedAlbumId: library.selectedAlbum,
      selectedTagId: library.selectedTag,
      selectedTrack: sel ? (sel.kind === "library" ? `lib:${sel.libraryId}` : `entry:${sel.key}`) : null,
      settingsSection: settingsScrollTarget,
      queueCollapsed,
      nowPlayingAbout: nowPlayingAboutOpen,
      lyricsHidden: nowPlayingLyricsHidden,
      eqPanel: isEqPanelOpen(fullscreenNow() ? "fullscreen" : "bar"),
      modals,
      showcase,
      heroLook: getHeroEffectModeSnapshot(),
      bitPerfect: bitPerfect.control ? { on: bitPerfect.on, tone: bitPerfect.control.tone } : null,
      context: uiContext,
    };
  };

  // Localhost control API dispatcher: answers `control-api-request` events from
  // the Rust server (control_api.rs) through the canonical action hooks. `next`
  // goes through handleNext — the media-key path — so an assistant's "next" at
  // the end of the queue gets auto-continue like the hardware button does.
  useControlApi({
    appRestoring,
    view: library.view,
    queueHook,
    playback,
    next: () => handleNext(),
    previous: () => queueHook.playPrevious(),
    startRadio: playActions.startRadio,
    playAlbum: playActions.playAlbum,
    playArtist: playActions.playArtist,
    queueOps: queueOpsDeps,
    trackLikeOf: (t) => trackLikeStore.lookup(t.title, t.artist_name),
    bitPerfect: bitPerfect.control ? { pin: bitPerfect.pin, state: bitPerfect.state, output: bitPerfect.output } : null,
    mini: {
      miniMode: mini.miniMode, toggleMiniMode: mini.toggleMiniMode,
      restingSize: mini.miniRestingSize, setRestingSize: mini.setMiniRestingSize,
      widthSize: mini.miniWidthSize, setWidthSize: mini.setMiniWidthSize,
    },
    window: {
      setFullscreen: (on: boolean) => setProbeFullscreenRef.current(on),
      isFullscreen: fullscreenNow,
    },
    ui: { navigate: uiNavigate, action: uiAction, state: uiState },
    logging: {
      enabled: loggingEnabled,
      setEnabled: handleLoggingEnabledChange,
      debug: debugLogging,
      setDebug: handleDebugLoggingChange,
    },
    plugins: {
      pluginStates: plugins.pluginStates,
      togglePlugin: plugins.togglePlugin,
      searchProviders: plugins.searchProviders,
      invokePluginSearch: plugins.invokePluginSearch,
      webSearchProviders: plugins.webSearchProviders,
      invokeWebSearch: plugins.invokeWebSearch,
      contextImageProviders: plugins.contextImageProviders,
      invokeContextImages: plugins.invokeContextImages,
      invokeInfoFetch: plugins.invokeInfoFetch,
      pluginNames: plugins.pluginNames,
      homeShelves: plugins.homeShelves,
      invokeHomeShelf: plugins.invokeHomeShelf,
      invokeHomeShelfResolvePlay: plugins.invokeHomeShelfResolvePlay,
      menuItems: plugins.menuItems,
      dispatchContextMenuAction: plugins.dispatchContextMenuAction,
      forwardDeepLink: plugins.forwardDeepLink,
      fetchPluginGallery: plugins.fetchPluginGallery,
      assistantTools: plugins.assistantTools,
      assistantInstructions: plugins.assistantInstructions,
      invokeAssistantTool: plugins.invokeAssistantTool,
      invokeImageFetch: plugins.invokeImageFetch,
    },
    skins: {
      installedSkins: skins.installedSkins,
      activeSkinId: skins.activeSkinId,
      applySkin: skins.applySkin,
      fetchGallery: skins.fetchGallery,
      saveSkin: skins.saveSkin,
      deleteSkin: skins.deleteSkin,
    },
    extensions: {
      updates: extensionsHook.updates,
      checking: extensionsHook.checking,
      lastChecked: extensionsHook.lastChecked,
      checkForUpdates: extensionsHook.checkForUpdates,
      requestInstall: assistantInstall.requestInstall,
    },
    collections: { resync: collectionActions.resyncCollection },
    library: {
      refreshAfterBulkEdit: tagOpsDeps.filesWritten,
      swapInReplacement,
    },
    tagOps: tagOpsDeps,
    deleteTracks: async (trackIds) => {
      const result = await contextMenuActions.performDelete(trackIds, `${trackIds.length} tracks`, { headless: true });
      if (!result) throw new Error("delete_tracks returned nothing");
      return result;
    },
    deleteHistoryPlays: async (playIds) => {
      const deleted = await invoke<number>("history_delete_plays", { playIds });
      setHistoryReloadKey(k => k + 1);
      handleHistoryChanged();
      return deleted;
    },
    importHistoryPlays: async (plays, nearSecs) => {
      // The plugins' batch insert (api.library.recordHistoryPlaysBatch) with
      // the import's window, off the main thread; (artist, title, playedAt).
      const [imported, skipped] = await invoke<[number, number]>("plugin_record_history_plays_batch", {
        plays: plays.map((p) => [p.artistName, p.title, p.playedAt]),
        nearSecs,
      });
      if (imported > 0) {
        setHistoryReloadKey(k => k + 1);
        handleHistoryChanged();
      }
      return { imported, skipped };
    },
    downloads: {
      providers: downloadProviders,
      streamUriResolverOwner: plugins.streamUriResolverOwner,
      getQualities: plugins.invokeGetQualities,
      cancelResolve: plugins.cancelDownloadResolve,
    },
    likeActions,
  });
  // Playback failure on an auto-advanced track: keep the music going — skip to
  // the next track with a toast instead of parking the queue behind the error
  // modal's countdown (a resolve failure also keeps its persistent
  // "Couldn't play · …" note on the queue row). User-initiated plays still get
  // the modal, and usePlayback's streak cap falls back to it when several
  // tracks in a row fail — see surfacePlaybackFailure.
  useAssignRef(playbackAutoSkipRef, (track: QueueTrack, error: string) => {
    console.error(`Skipped "${track.title}" after playback failure:`, error);
    notify(`Couldn't play "${track.title}" — skipping to the next track`, { kind: "warning" });
    // The failed track is current from here, though React hasn't committed it
    // yet: at the end of the queue, auto-continue picks for this track and
    // drops the pick when the current one has changed meanwhile.
    currentTrackRef.current = track;
    handleNext("auto");
  });

  // Deleting the currently-playing track: advance to the nearest surviving track
  // after it, else (Normal mode) auto-continue, else the nearest surviving track
  // before it, else stop — and remove the deleted entries from the queue. The
  // stray media error from the file vanishing under the player is cleared too
  // (a surviving track's handlePlay also resets it; the stop path needs this).
  const handleCurrentTrackDeleted = useCallback(async (removeIndices: number[]) => {
    playback.clearPlaybackError();
    if (removeIndices.length === 0) {
      // Playing track isn't represented in the queue — just stop dead playback.
      handleStopRef.current();
    } else {
      await queueHook.removeAndAdvance(
        removeIndices,
        async () => {
          const ac = autoContinueRef.current;
          const track = currentTrackRef.current;
          // A QueueTrack already (a library pick carries its `libraryId`); the
          // shared fetch reuses a prefetch still in flight for this track.
          return ac.enabled && track ? await fetchAutoContinueRef.current(track) : null;
        },
        () => handleStopRef.current(),
      );
    }
    playback.clearPlaybackError();
  }, [queueHook, playback, fetchAutoContinueRef, autoContinueRef, currentTrackRef, handleStopRef]);
  useAssignRef(currentTrackDeletedRef, (indices) => { void handleCurrentTrackDeleted(indices); });

  useGlobalShortcuts({
    togglePlayPause: playback.handlePause,
    playNext: () => handleNext(),
    playPrevious: () => queueHook.playPrevious(),
    stop: playback.handleStop,
  });

  async function handleAddFolder() {
    const selected = await open({ directory: true, multiple: false });
    if (selected) {
      const folderName = selected.split("/").pop() || selected.split("\\").pop() || selected;
      await invoke("add_collection", { kind: "local", name: folderName, path: selected });
      trackTelemetry("collection_added", { kind: "local" });
      library.loadLibrary();
    }
  }


  async function handleSeedDatabase() {
    try {
      await invoke("add_collection", { kind: "seed", name: "Test Data" });
      await library.loadLibrary();
      await library.loadTracks();
    } catch (e) {
      console.error("Seed error:", e);
    }
  }

  async function handleClearDatabase() {
    setClearing(true);
    try {
      await invoke("clear_database", {});
      await library.loadLibrary();
      await library.loadTracks();
    } catch (e) {
      console.error("Clear database error:", e);
    } finally {
      setClearing(false);
    }
  }

  async function handleClearImageFailures() {
    try {
      await invoke("clear_image_failures");
      artistImageCache.clearAllFailures();
      albumImageCache.clearAllFailures();
    } catch (e) {
      console.error("Failed to clear image failures:", e);
    }
  }

  function handleCrossfadeChange(secs: number) {
    setCrossfadeSecs(secs);
    store.set("crossfadeSecs", secs).catch((e) => {
      console.error("Failed to persist crossfadeSecs:", e);
    });
  }

  function handleAudioExclusiveChange(enabled: boolean) {
    setAudioExclusive(enabled); // persistence: usePersistedSetting
    nativeEngine.setAudioExclusive(enabled).catch(console.error);
  }

  function handleBetaUpdatesChange(enabled: boolean) {
    setBetaUpdates(enabled); // persistence: usePersistedSetting
  }

  function handleTelemetryEnabledChange(enabled: boolean) {
    setTelemetryEnabled(enabled); // persistence: usePersistedSetting
    syncTelemetryEnabled(enabled);
  }

  function handleOnboardingClose(profile: OnboardingProfile) {
    setShowOnboarding(false);
    // Setup ends on Home: it is where a fresh setup's music shows up first (a
    // plugin's shelves, the library's once a scan lands). Startup already lands
    // there, but the wizard is also re-run from Settings.
    library.setView("home");
    setOnboardingProfile(profile);
    store.set("onboardingProfile", profile).catch((e) => {
      console.error("Failed to persist onboardingProfile:", e);
    });
    store.set("onboardingComplete", true).catch((e) => {
      console.error("Failed to persist onboardingComplete:", e);
    });
    // Keep the legacy first-run flag consistent — the wizard's plugins step
    // replaces the old recommendations prompt.
    store.set("pluginRecommendationsShown", true).catch((e) => {
      console.error("Failed to persist pluginRecommendationsShown:", e);
    });
  }

  function handlePreferVideoResolutionChange(enabled: boolean) {
    setPreferVideoResolution(enabled); // persistence: usePersistedSetting
  }

  function handleVideoStoryboardsChange(enabled: boolean) {
    // No teardown needed here: useStoryboard re-runs on the flag and its cleanup
    // cancels whatever pass was in flight.
    setVideoStoryboards(enabled); // persistence: usePersistedSetting
  }

  function handleRadioOptionsChange(next: RadioOptions) {
    setRadioOptions(next); // persistence: usePersistedSetting; usePlayActions reads it on the next station
  }

  function handleMinimizeToMiniPlayerChange(enabled: boolean) {
    setMinimizeToMiniPlayer(enabled); // persistence: usePersistedSetting
  }

  function handleConfirmTrashDeleteChange(enabled: boolean) {
    setConfirmTrashDelete(enabled); // persistence: usePersistedSetting
  }

  function handleOpenNowPlayingOnPlayChange(enabled: boolean) {
    setOpenNowPlayingOnPlay(enabled); // persistence: usePersistedSetting
  }

  function handleOpenNowPlayingOnVideoPlayChange(enabled: boolean) {
    setOpenNowPlayingOnVideoPlay(enabled); // persistence: usePersistedSetting
  }

  function handleReduceMotionChange(enabled: boolean) {
    setReduceMotion(enabled); // persistence: usePersistedSetting
    applyReduceMotionAttr(enabled); // toggles the root attr + notifies live JS animations
  }

  // Interface zoom. The full-window factor applies immediately only when not in
  // the mini player (otherwise it takes effect on returning to full mode, via
  // useMiniMode's transition). The mini factor is re-fit by useMiniMode.
  function handleUiZoomChange(factor: number) {
    zoom.setUiZoom(factor);
    if (!mini.miniModeRef.current) applyWebviewZoom(factor);
  }

  function handleMiniZoomChange(factor: number) {
    zoom.setMiniZoom(factor);
    mini.applyMiniZoom();
  }

  // Cmd/Ctrl +/- steps the active context's zoom (mini player or full window).
  function adjustZoom(dir: 1 | -1) {
    if (mini.miniModeRef.current) {
      handleMiniZoomChange(stepZoomPreset(zoom.miniZoomRef.current, dir));
    } else {
      handleUiZoomChange(stepZoomPreset(zoom.uiZoomRef.current, dir));
    }
  }

  function handleLoggingEnabledChange(enabled: boolean) {
    setLoggingEnabled(enabled); // persistence: usePersistedSetting
  }

  function handleDebugLoggingChange(enabled: boolean) {
    setDebugLogging(enabled); // persistence: usePersistedSetting
    setDebugLoggingRef(enabled);
  }

  function handleDebugModeChange(enabled: boolean) {
    setDebugMode(enabled); // persistence: usePersistedSetting
  }

  function handleDevPluginPathChange(path: string | null) {
    setDevPluginPath(path); // persistence: usePersistedSetting
  }

  function handleToggleSidebar() {
    setSidebarCollapsed(prev => !prev); // persistence: usePersistedSetting
  }

  function handleToggleQueueCollapsed() {
    // In audio fullscreen the queue is the pinned drawer, not the grid column —
    // toggling the persisted collapsed flag there would flip invisible state
    // (the drawer renders expanded regardless) and leave Cmd+P doing nothing a
    // keyboard user can see. Route the same intent — "show/hide the queue" — to
    // the surface that is actually up.
    if (audioFullscreen) {
      toggleFsQueuePin();
      return;
    }
    setQueueCollapsed(prev => !prev); // persistence: usePersistedSetting
  }

  function handleSearchViewModesChange(modes: { tracks: ViewMode; albums: ViewMode; artists: ViewMode; tags: ViewMode }) {
    setSearchViewModes(modes); // persistence: usePersistedSetting
  }
  function handlePluginViewModeChange(mode: PluginViewMode) {
    setPluginViewMode(mode); // persistence: usePersistedSetting
  }
  const handlePlayEntityAll = useCallback((kind: "artist" | "album" | "tag", name: string, entityArtistName?: string, opts?: { tracks?: Array<Track | QueueTrack>; entityId?: number }) => {
    if (kind === "artist") {
      const id = opts?.entityId ?? library.artists.find(a => a.name === name)?.id;
      if (id) {
        playActions.playArtist(id, { tracks: opts?.tracks, startIndex: 0 });
      } else if (opts?.tracks) {
        queueHook.playTracks(opts.tracks, 0, { name, source: "artist", imagePath: artistImageCache.getImage(name) });
      }
    } else if (kind === "album") {
      const id = opts?.entityId ?? library.albums.find(a => a.title === name && (!entityArtistName || a.artist_name === entityArtistName))?.id;
      if (id) {
        playActions.playAlbum(id, { tracks: opts?.tracks, startIndex: 0 });
      } else if (opts?.tracks) {
        queueHook.playTracks(opts.tracks, 0, { name, source: "album", imagePath: albumImageCache.getImage(name, entityArtistName), metadata: entityArtistName ? { artist: entityArtistName } : null });
      }
    } else {
      const id = opts?.entityId ?? library.tags.find(t => t.name === name)?.id;
      if (id) {
        playActions.playTag(id, { tracks: opts?.tracks, startIndex: 0 });
      } else if (opts?.tracks) {
        queueHook.playTracks(opts.tracks, 0, { name, source: "tag", imagePath: tagImageCache.getImage(name) });
      }
    }
  }, [library.artists, library.albums, library.tags, playActions.playArtist, playActions.playAlbum, playActions.playTag, queueHook.playTracks, artistImageCache.getImage, albumImageCache.getImage, tagImageCache.getImage]);

  const detailViewActions: DetailViewActions = useMemo(() => ({
    navigateToArtist: library.handleArtistClick,
    navigateToAlbum: library.handleAlbumClick,
    navigateToTag: library.handleTagClick,
    navigateToTagByName: library.navigateToTagByName,
    goBack,
    canGoBack,
    playTracks: queueHook.playTracks,
    playEntityAll: handlePlayEntityAll,
    playAlbum: playActions.playAlbum,
    enqueueTracks: queueHook.enqueueTracks,
    playExternal: (tracks, startIndex = 0, context) => queueHook.playTracks(tracks, startIndex, context),
    enqueueExternal: queueHook.enqueueTracks,
    startRadio: (t) => contextMenuActions.startRadio({ title: t.title, artistName: t.artist_name, coverPath: t.image_url ?? null }),
    // An id-less object that still carries a render key (a queue-derived track
    // handed over by a plugin) opens the detail page as a synthetic entry —
    // the pre-TrackSelection behavior. A library Track carries no key, so an
    // id-less one has nothing to open and the action no-ops.
    locateTrack: (t) => { const sel = trackSelection(t); if (sel) library.handleTrackClick(sel); },
    startRadioByName: (title, artistName, albumTitle) => { void contextMenuActions.startRadio({ title, artistName, coverPath: null, albumTitle }); },
    navigateToTrackByName: (name, artistName, albumTitle) => {
      library.navigateToTrackByName(name, artistName, albumTitle).catch(e => console.error("Failed to open track page:", e));
    },
    toggleLike: likeActions.handleToggleLike,
    toggleDislike: likeActions.handleToggleDislike,
    toggleEntityLike: (kind: "artist" | "album" | "tag", id: number) => {
      if (kind === "artist") likeActions.handleToggleArtistLike(id);
      else if (kind === "album") likeActions.handleToggleAlbumLike(id);
      else likeActions.handleToggleTagLike(id);
    },
    toggleEntityDislike: (kind: "artist" | "album" | "tag", id: number) => {
      if (kind === "artist") likeActions.handleToggleArtistDislike(id);
      else if (kind === "album") likeActions.handleToggleAlbumDislike(id);
      else likeActions.handleToggleTagDislike(id);
    },
    setEntityLikeByName: async (kind: "artist" | "album" | "tag", name: string, artistName: string | undefined, likeState: number) => {
      const r = kind === "artist" ? await likeActions.setArtistLike(name, likeState)
        : kind === "album" ? await likeActions.setAlbumLike(name, artistName, likeState)
        : await likeActions.setTagLike(name, likeState);
      return r.ok;
    },
    deleteTracks: handleDeleteTracks,
    handleTrackContextMenu: contextMenuActions.handleTrackContextMenu,
    handleAlbumContextMenu: contextMenuActions.handleAlbumContextMenu,
    handleInfoTrackContextMenu: contextMenuActions.handleInfoTrackContextMenu,
    handleEntityContextMenu: contextMenuActions.handleEntityContextMenu,
    handleTrackDragStart: contextMenuActions.handleTrackDragStart,
    getArtistImage: artistImageCache.getImage,
    getAlbumImage: albumImageCache.getImage,
    getTagImage: tagImageCache.getImage,
    invalidateImage: (kind: "artist" | "album" | "tag", name: string, artistName?: string) => {
      if (kind === "artist") artistImageCache.invalidate(name);
      else if (kind === "album") albumImageCache.invalidate(name, artistName);
      else tagImageCache.invalidate(name);
    },
    requestFetchImage: (kind: "artist" | "album" | "tag", name: string, artistName?: string) => {
      // Explicit user action (hero refresh button) → open the centered Retrieve
      // modal (preview → Apply). NOT for automatic/lazy hero-image fetching —
      // that uses autoFetchImage below so the modal never auto-pops.
      void beginRetrieveImage(kind, name, artistName ?? null);
    },
    autoFetchImage: (kind: "artist" | "album" | "tag", name: string, artistName?: string) => {
      // Silent background fetch for lazy hero-image resolution (no modal).
      if (kind === "artist") artistImageCache.requestFetch(name);
      else if (kind === "album") albumImageCache.requestFetch(name, artistName);
      else tagImageCache.requestFetch(name);
    },
    invokeInfoFetch: plugins.invokeInfoFetch,
    pluginsLoaded: plugins.pluginsLoaded,
    pluginNames: plugins.pluginNames,
    buildPluginOverflowItems: (target) => buildPluginOverflowItems(
      plugins.menuItems.filter(item => item.targets.includes(target.kind)),
      target,
      plugins.dispatchContextMenuAction,
    ),
    tagSuggestionPool,
    retrieve: {
      openInfo: openRetrieveInfo,
    },
    setShowMissingTracks,
  }), [
    setShowMissingTracks,
    library.handleArtistClick, library.handleAlbumClick, library.handleTagClick, library.navigateToTagByName,
    library.handleTrackClick, library.navigateToTrackByName, contextMenuActions.startRadio,
    goBack, canGoBack,
    queueHook.playTracks, queueHook.enqueueTracks, handlePlayEntityAll, playActions.playAlbum,
    likeActions.handleToggleLike, likeActions.handleToggleDislike,
    likeActions.handleToggleArtistLike, likeActions.handleToggleArtistDislike,
    likeActions.handleToggleAlbumLike, likeActions.handleToggleAlbumDislike,
    likeActions.handleToggleTagLike, likeActions.handleToggleTagDislike,
    likeActions.setArtistLike, likeActions.setAlbumLike, likeActions.setTagLike,
    handleDeleteTracks,
    contextMenuActions.handleTrackContextMenu, contextMenuActions.handleAlbumContextMenu,
    contextMenuActions.handleInfoTrackContextMenu, contextMenuActions.handleEntityContextMenu,
    contextMenuActions.handleTrackDragStart,
    artistImageCache.getImage, albumImageCache.getImage, tagImageCache.getImage,
    artistImageCache.invalidate, albumImageCache.invalidate, tagImageCache.invalidate,
    artistImageCache.requestFetch, albumImageCache.requestFetch, tagImageCache.requestFetch,
    plugins.invokeInfoFetch, plugins.pluginsLoaded, plugins.pluginNames,
    plugins.menuItems, plugins.dispatchContextMenuAction,
    tagSuggestionPool,
    beginRetrieveImage, openRetrieveInfo,
  ]);

  // Now Playing view: lyrics via the shared info-type chain, and resolved art.
  const nowPlayingLyrics = useLyrics({
    // None for a live stream: there is no telling how far into the song it is,
    // so synced lines would run at the wrong time.
    track: livePlaying ? null : playback.currentTrack,
    // Fetch for the Now Playing view (centered lyrics), for the fullscreen
    // overlay — which is that same view, and is reachable from *any* view, so
    // gating on `nowplaying` alone left fullscreen entered from the Library with
    // no lyrics at all — and for any playing video (subtitle overlay). Fetching
    // for video regardless of `videoSubtitlesOn` is deliberate: the subtitle
    // toggle is gated on lyrics *existing*, so if we only fetched while subtitles
    // were on, turning them off would hide the toggle and make the choice
    // irreversible. Lyrics are cached, so this is one background fetch per video.
    enabled:
      library.view === "nowplaying" ||
      audioFullscreen ||
      (!!playback.currentTrack && isVideoTrack(playback.currentTrack)),
    invokeInfoFetch: plugins.invokeInfoFetch,
    pluginNames: plugins.pluginNames,
    // A stream's length arrives from the engine; the lookup waits for it so
    // LRCLIB can match this cut (see useLyrics).
    playerDurationSecs: playback.durationSecs,
  });
  // About panel prose — fetched only while "Show info" is on and the Artwork
  // pick is on a surface that shows it (the audio Now Playing view, in-grid or
  // fullscreen; a plugin visualizer has no side column).
  const nowPlayingAbout = useNowPlayingAbout({
    track: songPlaying,
    enabled:
      nowPlayingAboutOpen &&
      artworkOnSurface &&
      !!playback.currentTrack && !isVideoTrack(playback.currentTrack),
    invokeInfoFetch: plugins.invokeInfoFetch,
    pluginNames: plugins.pluginNames,
  });
  // The assistant-written cue sheet for the playing song (utils/cueSheet.ts),
  // read while an audio Now Playing surface is up — the cards render nowhere else.
  const nowPlayingCueSheet = useCueSheet(
    livePlaying ? null : playback.currentTrack,
    (library.view === "nowplaying" || audioFullscreen) &&
      !!playback.currentTrack && !isVideoTrack(playback.currentTrack),
  );
  // Synced lyrics for the video subtitle overlay: only when the current track is
  // video, synced lyrics exist, and they fit the media length in BOTH directions
  // — not running past it (a short edit/preview) and not covering only a sliver
  // of it (a concert upload or extended remix). Rendered as subtitles across the
  // docked preview, theater, and fullscreen; visibility is the shared
  // `videoSubtitlesOn`. A rejected fit also hides the subtitle toggle, since
  // both toggle sites are gated on this being non-null — no dead switch.
  const videoSyncedLyricLines = useMemo(() => {
    const t = playback.currentTrack;
    if (!t || !isVideoTrack(t)) return null;
    if (nowPlayingLyrics.status !== "loaded" || nowPlayingLyrics.data?.kind !== "synced" || !nowPlayingLyrics.data.text) {
      return null;
    }
    const lines = parseLrc(nowPlayingLyrics.data.text);
    // Prefer the live media duration over the queue entry's metadata: what a
    // plugin resolved and is actually decoding can differ from what the entry
    // claims, and the gate is about the video on screen. Falls back to metadata
    // while the media is still loading; 0/null means "unknown" and allows.
    const durationSecs = playback.durationSecs || t.duration_secs;
    return syncedLyricsFitMedia(lines, durationSecs) ? lines : null;
  }, [playback.currentTrack, playback.durationSecs, nowPlayingLyrics]);

  // "Save timing": bake the current offset into the synced lyrics and save them
  // through the lyrics editor's own save (`saveSongLyrics`, origin "edit");
  // `lyrics:changed` then lets Community publish them when the member shares
  // their lyrics (stored with the duration, so a video-timed sheet is its own).
  //
  // - Only lyrics read for THIS track (`nowPlayingLyrics.ready`): after a track
  //   change the previous song's answer lingers until the new one is read.
  // - Into the song's files only when it is playing FROM that local file
  //   (`effectiveLocalPath`). A stream or video's timing (a 20s intro) must not
  //   land in the album track's tags, which the metadata lookup would find —
  //   those plays save to Vibo's lyrics cache only.
  // - The saved amount is taken off the track's offset (captured key — the song
  //   may change mid-save), not the whole offset: a nudge made during the save
  //   stays.
  // - "Saved to X, but Y takes priority" / "couldn't read it back": the file
  //   holds the shift but the lyrics on screen don't, so the offset is kept and
  //   the message shown as a warning, not an error.
  const [lyricsOffsetSavingKey, setLyricsOffsetSavingKey] = useState<string | null>(null);
  const handleSaveLyricsOffset = useCallback(async () => {
    const t = playback.currentTrack;
    const data = nowPlayingLyrics.data;
    if (!t?.title || !nowPlayingLyrics.ready || nowPlayingLyrics.status !== "loaded" || data?.kind !== "synced" || !data.text) return;
    const offset = lyricsOffsetSecs;
    if (offset === 0) return;
    const key = lyricOffsetKey(t);
    const localPath = effectiveLocalPath(t, resolvedSource);
    const entity: InfoEntity = {
      kind: "track",
      name: t.title,
      id: 0,
      artistName: t.artist_name ?? "",
      albumTitle: t.album_title ?? "",
      path: localPath ? `file://${localPath}` : undefined,
      // The length the lyrics are now timed to: what is decoding, else the
      // entry's own — a video's intro is part of what Community matches on.
      durationSecs: playback.durationSecs || t.duration_secs || undefined,
    };
    setLyricsOffsetSavingKey(key);
    try {
      const result = await saveSongLyrics(entity, shiftLrc(data.text, offset), "synced", "edit", undefined, { files: !!localPath });
      setLyricsOffsets((prev) => {
        const remaining = clampLyricOffset((prev[key] ?? 0) - offset);
        if (remaining === 0) {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        }
        return prev[key] === remaining ? prev : { ...prev, [key]: remaining };
      });
      notify(
        result.savedTo === "file" ? "Lyrics timing saved to the song's file" : "Lyrics timing saved",
        { kind: "success" },
      );
    } catch (e) {
      const message = errorText(e);
      if (message.startsWith("Saved to ")) {
        console.error("Saved the lyrics timing, but it doesn't show:", e);
        notify(message, { kind: "warning" });
      } else {
        console.error("Failed to save lyrics timing:", e);
        notify(`Couldn't save the lyrics timing: ${message}`, { kind: "error" });
      }
    } finally {
      setLyricsOffsetSavingKey((k) => (k === key ? null : k));
    }
  }, [playback.currentTrack, playback.durationSecs, nowPlayingLyrics, lyricsOffsetSecs, resolvedSource, setLyricsOffsets, notify]);
  const lyricsOffsetSaving = !!playback.currentTrack && lyricsOffsetSavingKey === lyricOffsetKey(playback.currentTrack);
  // No Save until the lyrics on screen are this track's.
  const saveLyricsOffset = nowPlayingLyrics.ready ? handleSaveLyricsOffset : undefined;

  // `PluginVisualizerActions.setPlaying`. Idempotent: the visualizer states what
  // it wants, and this compares against live state, so a request that already
  // matches is a no-op rather than a toggle that inverts. `handlePause` is the
  // app's play/pause toggle, hence the comparison instead of calling it blind.
  const handleVisualizerSetPlaying = useCallback(
    (playing: boolean) => {
      if (playing === playback.playing) return;
      playback.handlePause();
    },
    [playback.playing, playback.handlePause],
  );

  // One host for every visualizer slot. The Now Playing view and the fullscreen
  // overlay differ only in `placement` and which selection they resolved, so the
  // ~15 props the plugin host contract needs are built once — two call sites
  // would drift the first time that contract gains a field, and only one of them
  // would be the one anybody tested.
  const renderVisualizerSlot = (
    placement: PluginVisualizerPlacement,
    selection: string,
  ) => (
    <VisualizerSlot
      placement={placement}
      selection={selection}
      createVisualizer={plugins.createVisualizer}
      queue={queueHook.queue}
      currentIndex={queueHook.queueIndex}
      playing={playback.playing}
      stopped={playback.stopped}
      durationSecs={playback.currentTrack?.duration_secs ?? null}
      currentArtUrl={nowPlayingArtSrc}
      onSeek={playback.handleSeek}
      onPlayQueueIndex={(index) => {
        const t = queueHook.queue[index];
        if (!t) return;
        queueHook.setQueueIndex(index);
        playback.handlePlay(t);
      }}
      onLoadQueueIndex={(index, positionSecs) => {
        const t = queueHook.queue[index];
        if (!t) return;
        queueHook.setQueueIndex(index);
        playback.loadPaused(t, positionSecs ?? 0);
      }}
      onSetPlaying={handleVisualizerSetPlaying}
      rate={playback.playbackRate}
      // Spans the whole resolve, which for a remote track is a network
      // round-trip during which the host reports the position it was ASKED for.
      // A visualizer waiting for its own write to be echoed needs to know not to
      // trust that echo yet — see `PluginVisualizerState.loading`.
      loading={playback.loadingTrack !== null}
      onSetRate={playback.setPlaybackRate}
      volume={playback.volume}
      muted={playback.muted}
    />
  );

  const detailViewState: DetailViewState = useMemo(() => ({
    currentTrack: playback.currentTrack,
    playing: playback.playing,
    bulkEditKey: searchBulkEditKey,
    showMissingTracks,
  }), [playback.currentTrack, playback.playing, searchBulkEditKey, showMissingTracks]);

  // Interactive (plugin_view) information sections: their actions go to the
  // plugin that drew them, exactly like a click in its sidebar view.
  const dispatchPluginUIAction = plugins.dispatchUIAction;
  // What a plugin's track rows do, in its sidebar views and its tabs alike.
  // Stable wrappers, so the section context doesn't change every render.
  const pluginTrackFns = useStableCallbacks({
    onPlayTrack: (track: Track) => {
      queueHook.playTracks([track], 0);
    },
    onTrackContextMenu: (e: React.MouseEvent, track: Track) => {
      buildAndShowNativeMenu({ x: e.clientX, y: e.clientY, target: { kind: "track", trackId: track.id ?? undefined, isLocal: isLocalTrack(track), title: track.title, artistName: track.artist_name, albumTitle: track.album_title ?? null } });
    },
    onTrackRowContextMenu: (e: React.MouseEvent, items: TrackRowItem[], rowActions?: RowMenuAction[]) => {
      // Metadata-only rows (no DB id) → act directly on synthesized
      // QueueTracks (the id-based context-menu Play/Enqueue would no-op).
      const qts = items.map(trackRowToQueueTrack);
      if (qts.length === 0) return;
      const n = qts.length;
      const host: MenuItemSpec[] = [
        { kind: "item", text: n > 1 ? `Play ${n} tracks` : "Play", action: () => queueHook.playTracks(qts, 0) },
        { kind: "item", text: n > 1 ? `Enqueue ${n} tracks` : "Enqueue", action: () => queueHook.enqueueTracks(qts) },
        { kind: "item", text: "Play Next", action: () => { for (let i = qts.length - 1; i >= 0; i--) queueHook.playNextInQueue(qts[i]); } },
      ];
      // The rows' own actions first — the hover buttons, otherwise reachable
      // only with a pointer that can hover. A row action named like one of
      // the host items (Soulseek's "Play") replaces that item, so the menu has
      // one Play and it does what the row's ▶ does. See `rowMenuActions` /
      // `hostItemsNotShadowed`.
      const own: MenuItemSpec[] = (rowActions ?? []).map((a) => ({ kind: "item", text: a.label, action: a.run }));
      const specs: MenuItemSpec[] = [
        ...own,
        ...(own.length > 0 ? [{ kind: "separator" } as MenuItemSpec] : []),
        ...hostItemsNotShadowed(host, rowActions ?? []),
      ];
      // Append plugin-registered actions (Universal Track Actions). A
      // single row carries metadata for plugins to act on; a multi-row
      // selection has no DB ids so only the queue actions above apply.
      // Not for a live station: its name is no song for a plugin to look up.
      if (n === 1 && !items[0].isLive) {
        const first = items[0];
        const target = { kind: "track" as const, title: first.title, artistName: first.artistName ?? null, albumTitle: first.albumTitle ?? null, isLocal: isLocalTrack(qts[0]) };
        const matching = plugins.menuItems.filter((mi) => mi.targets.includes("track"));
        const pluginSpecs = buildPluginMenuSpecs(matching, toPluginTarget(target), plugins.dispatchContextMenuAction);
        if (pluginSpecs.length > 0) { specs.push({ kind: "separator" }, ...pluginSpecs); }
      }
      showNativeMenu(e.clientX, e.clientY, specs);
    },
    onTrackRowsDragStart: (items: TrackRowItem[]) => {
      const qts = items.map(trackRowToQueueTrack);
      if (qts.length > 0) contextMenuActions.handleTrackDragStart(qts);
    },
  });
  const pluginTrackHandlers: PluginTrackHandlers = useMemo(() => ({
    ...pluginTrackFns,
    pluginMenuItems: plugins.menuItems,
    onPluginAction: plugins.dispatchContextMenuAction,
  }), [pluginTrackFns, plugins.menuItems, plugins.dispatchContextMenuAction]);
  const pluginSectionHost: PluginSectionHost = useMemo(() => ({
    dispatch: (pluginId, actionId, data) => { dispatchPluginUIAction(pluginId, actionId, data); },
    currentTrack: playback.currentTrack,
    playing: playback.playing,
    tracks: pluginTrackHandlers,
  }), [dispatchPluginUIAction, playback.currentTrack, playback.playing, pluginTrackHandlers]);

  // After a bulk edit, keep the current detail page pointing at the right entity.
  // Detail pages refetch on `bulkEditKey`, so an entity that still has tracks just
  // refreshes in place (dropping tracks that moved elsewhere). When an edit empties
  // the *viewed* entity — every track renamed/moved out, so the backend's
  // recompute_counts prunes it — follow the tracks to their new home: albums and
  // artists have a single destination (the new name); a tag's edit is a set
  // operation with no single destination, so it falls back to the Library.
  // The library reload after an edit comes from the write itself
  // (writeFileMetadata → tagOpsDeps.filesWritten, and the backend's
  // bulk-edit-complete event); this only re-points an open detail page.
  const handleBulkEditSaved = async (result: BulkEditResult) => {
    contextMenuActions.setBulkEditTracks(null);

    const { view, selectedAlbum, selectedArtist, selectedTag } = library;
    try {
      // Album detail (standalone albums view, or an album opened inside artist view).
      if ((view === "albums" || view === "artists") && selectedAlbum != null) {
        if (!(result.albumChanged || result.artistChanged || result.albumArtistChanged)) return;
        const oldAlbum = library.albums.find(a => a.id === selectedAlbum);
        if (!oldAlbum) return;
        const oldTitle = oldAlbum.title;
        const oldArtist = oldAlbum.artist_name ?? undefined;
        const stillExists = await invoke<Album | null>("find_album_by_name", { title: oldTitle, artistName: oldArtist ?? null });
        if (stillExists) return; // still has tracks — stay (refetched via bulkEditKey)
        const targetTitle = result.albumChanged ? result.newAlbum : oldTitle;
        // The album files under its album artist, so an explicit album-artist
        // edit outranks a track-artist edit for where the tracks moved.
        const targetArtist = result.albumArtistChanged
          ? result.newAlbumArtist
          : result.artistChanged ? result.newArtist : oldArtist;
        if (targetTitle) library.navigateToAlbumByName(targetTitle, targetArtist ?? undefined);
        return;
      }

      // Artist detail.
      if (view === "artists" && selectedArtist != null) {
        if (!result.artistChanged) return;
        const oldArtist = library.artists.find(a => a.id === selectedArtist);
        if (!oldArtist) return;
        const stillExists = await invoke<Artist | null>("find_artist_by_name", { name: oldArtist.name });
        if (stillExists) return; // still has tracks — stay
        if (result.newArtist) library.navigateToArtistByName(result.newArtist);
        return;
      }

      // Tag detail. A bulk edit can strip the tag from its tracks; if that empties
      // the tag (pruned) there's no single destination — drop the selection and let
      // the Library redirect take over.
      if (view === "tags" && selectedTag != null) {
        const oldTag = library.tags.find(t => t.id === selectedTag);
        if (!oldTag) return;
        const stillExists = await invoke<Tag | null>("find_tag_by_name", { name: oldTag.name });
        if (!stillExists) library.setSelectedTag(null);
      }
    } catch (e) {
      console.error("Failed to re-point detail view after bulk edit:", e);
    }
  };

  async function handleSaveAsPlaylist() {
    if (queueHook.queue.length === 0) return;
    // Default the cover to the playlist-context image; when the queue has none
    // (e.g. a hand-built queue), fall back to the first track's image so the
    // saved playlist isn't cover-less — same rule as the mixtape share.
    const contextCover = stripImageVersion(queueHook.playlistContext?.imagePath ?? null);
    setSavePlaylistDefaultCover(contextCover ?? (await resolveFirstAlbumCover(queueHook.queue)));
    setShowSavePlaylistModal(true);
  }

  function handleEditQueueTrackSave(fields: { title: string; artist: string; album: string }) {
    const target = editQueueTrack;
    if (!target) return;
    const patch = {
      title: fields.title,
      artist_name: fields.artist || null,
      album_title: fields.album || null,
    };
    // Match the entry by key before mutating so we can tell if it's the one
    // playing — the queue array is the source of truth for the index.
    const editedKey = queueHook.queue[target.index]?.key;
    queueHook.updateTrackMetadata(target.index, patch);
    // When the edited entry is the current track, patch currentTrack too so the
    // now-playing bar and lyrics (keyed by title/artist) refresh right away.
    if (editedKey && playback.currentTrack?.key === editedKey) {
      playback.setCurrentTrack(prev => (prev ? { ...prev, ...patch } : prev));
    }
    setEditQueueTrack(null);
  }

  async function handlePublishQueue() {
    const localTracks = queueHook.queue.filter(isLocalTrack);
    if (localTracks.length === 0) {
      notify("The queue has no local tracks to share.", { kind: "warning" });
      return;
    }
    // Resolve a library id per local track: cached `libraryId`, else one bulk
    // path lookup (resolveLibraryIds) — mirrors the queue delete path so
    // restored / m3u-loaded / plugin-sourced local tracks resolve too. Dedupe so
    // a track queued twice isn't bundled twice.
    const resolved = await resolveLibraryIds(localTracks);
    const ids: number[] = [];
    const seen = new Set<number>();
    for (const id of resolved) {
      if (id != null && !seen.has(id)) { seen.add(id); ids.push(id); }
    }
    if (ids.length === 0) {
      notify("Those tracks aren't in your library, so they can't be shared.", { kind: "warning" });
      return;
    }
    setPublishTarget({ trackIds: ids, trackCount: ids.length, defaultName: queueHook.playlistContext?.name || "" });
  }

  async function handleQueueExportAsMixtape() {
    const tracks = queueHook.queue;
    if (tracks.length === 0) return;
    const exportTracks: ExportTrack[] = tracks.map(t => ({
      id: t.libraryId ?? undefined,
      title: t.title,
      artistName: t.artist_name || undefined,
      albumTitle: t.album_title || undefined,
      durationSecs: t.duration_secs || undefined,
      path: t.path || undefined,
      imageUrl: t.image_url || undefined,
      isLive: t.is_live,
    }));
    setMixtapeExportTracks(exportTracks);
    setMixtapeExportDefaultTitle(queueHook.playlistContext?.name || "");
    // Strip the entity cache's #v=N cache-buster: this becomes a persisted
    // mixtape cover path, and the backend treats it as a literal filesystem path.
    // When the queue has no playlist-context cover (e.g. a hand-built queue),
    // default to the first album's image so the mixtape isn't cover-less.
    const contextCover = stripImageVersion(queueHook.playlistContext?.imagePath ?? null);
    setMixtapeExportDefaultCover(contextCover ?? (await resolveFirstAlbumCover(tracks)));
    setMixtapeExportDefaultMetadata(contextToExportMetadata(queueHook.playlistContext));
    const ctxSource = queueHook.playlistContext?.source;
    setMixtapeExportDefaultType(ctxSource === "album" ? "album" : ctxSource === "artist" ? "best_of_artist" : "custom");
  }

  async function handleSavePlaylistConfirm(name: string, imagePath: string | null) {
    setShowSavePlaylistModal(false);
    // A staged context-menu selection ("Add to Playlist ▸ New playlist…") saves
    // instead of the queue; the queue's playlist context doesn't describe it.
    const draft = playlistDraft;
    setPlaylistDraft(null);
    const tracks = (draft ?? queueHook.queue).map(toPlaylistTrackPayload);
    const ctx = draft ? null : queueHook.playlistContext;
    try {
      // The backend copies imageUrl into playlist_images/{id}.jpg. Never store
      // the raw path via update_playlist_image here — the default cover can
      // point at the shared entity-image cache, and delete_playlist_record
      // deletes the file at image_path.
      await invoke<number>("save_playlist_record", {
        name,
        source: ctx?.source ?? null,
        imageUrl: imagePath,
        description: ctx?.description ?? null,
        metadata: ctx?.metadata ? JSON.stringify(ctx.metadata) : null,
        tracks,
      });
      if (draft) notify(`Created "${name}" with ${tracks.length} track${tracks.length > 1 ? "s" : ""}`, { kind: "success" });
    } catch (err) {
      console.error("Failed to save playlist:", err);
      notify(`Couldn't save "${name}"`, { kind: "error" });
    }
  }

  // Mixtape export trigger — fetches full track data and opens the export modal
  const handleExportAsMixtape = useCallback(async (trackIds: number[], defaultTitle?: string, defaultType?: "custom" | "album" | "best_of_artist") => {
    try {
      const tracks = await invoke<Track[]>("get_tracks_by_ids", { ids: trackIds });
      setMixtapeExportTracks(tracks.map((t) => ({
        id: t.id!,
        title: t.title,
        artistName: t.artist_name || undefined,
        albumTitle: t.album_title || undefined,
        durationSecs: t.duration_secs || undefined,
        fileSize: t.file_size || undefined,
        path: t.path || undefined,
      })));
      let inferredType = defaultType;
      if (!inferredType) {
        if (library.selectedAlbum != null && tracks.length > 0 && tracks.every(t => t.album_id === library.selectedAlbum)) {
          inferredType = "album";
        } else if (library.selectedArtist != null && tracks.length > 0 && tracks.every(t => t.artist_id === library.selectedArtist)) {
          inferredType = "best_of_artist";
        }
      }
      setMixtapeExportDefaultTitle(defaultTitle || "");
      // Library exports carry no explicit cover — default to the first
      // track's image so the mixtape isn't cover-less.
      setMixtapeExportDefaultCover(await resolveFirstAlbumCover(tracks));
      setMixtapeExportDefaultMetadata(null);
      setMixtapeExportDefaultType(inferredType || "custom");
    } catch (e) {
      console.error("Failed to prepare mixtape export:", e);
    }
  }, [library.selectedAlbum, library.selectedArtist]);

  const handleExportAsMixtapeDirect = useCallback(async (tracks: ExportTrack[], defaultTitle?: string, coverPath?: string | null, metadata?: Record<string, string> | null) => {
    if (tracks.length === 0) return;
    setMixtapeExportTracks(tracks);
    setMixtapeExportDefaultTitle(defaultTitle || "");
    // No cover from the caller (e.g. sharing a saved playlist that has no
    // image) — fall back to the first track's image, like the queue share.
    setMixtapeExportDefaultCover(
      coverPath ?? (await resolveFirstAlbumCover(tracks.map(t => ({
        album_title: t.albumTitle ?? null,
        artist_name: t.artistName ?? null,
        image_url: t.imageUrl ?? null,
      })))),
    );
    setMixtapeExportDefaultMetadata(metadata ?? null);
    setMixtapeExportDefaultType("custom");
  }, []);

  // Bridge for keyboard shortcuts
  useAssignRef(handleToggleLikeRef, likeActions.handleToggleLike);
  useAssignRef(handleToggleDislikeRef, likeActions.handleToggleDislike);
  useAssignRef(handleExportAsMixtapeRef, handleExportAsMixtape);
  useAssignRef(openPublishMusicSourceRef, (ids) => setPublishTarget({ trackIds: ids, trackCount: ids.length }));
  useAssignRef(openEditTrackInfoRef, (index) => {
    const t = queueHook.queue[index];
    if (!t) return;
    setEditQueueTrack({
      index,
      title: t.title,
      artist: t.artist_name ?? "",
      album: t.album_title ?? "",
      // Snapshot the read-only facts at open time — everything on the
      // QueueTrack except its internal key.
      info: buildTrackInfoEntries({
        position: index + 1,
        durationSecs: t.duration_secs,
        format: t.format,
        source: t.path,
        imageUrl: t.image_url,
        liked: trackLikeStore.lookup(t.title, t.artist_name),
      }),
    });
  });

  const { view, selectedArtist, selectedAlbum, selectedTag, artists, albums, tags } = library;

  const localCollections = library.collections.filter(c => c.kind === "local" && c.enabled).map(c => ({ id: c.id, name: c.name, path: c.path ?? "" }));

  // The video "theater" overlay fills the main content area while the Now Playing
  // view is active. But navigating to a track detail (e.g. via the queue "locate"
  // button or the Now Playing bar title) sets selectedTrack and renders the detail
  // page inside .content — which the opaque, absolutely-positioned theater overlay
  // would otherwise hide entirely ("nothing happens"). So theater mode only applies
  // when no detail page is open; otherwise the video reverts to its docked layout.
  const detailPageOpen = library.selectedTrack !== null || !!library.fallbackTrackName;
  const videoTheater = view === "nowplaying" && !detailPageOpen;

  // The "queue" placement pins the shared video to the bottom of the queue
  // panel (column 3). It stays a child of .main in the DOM (repositioned via
  // CSS, like theater/fullscreen — no remount); theater and native fullscreen
  // still win, and a collapsed queue has no room so the video hides with it.
  const videoPlaying = !!(playback.currentTrack && isVideoTrack(playback.currentTrack));
  // The still shown in the video surface while no video is being opened — a
  // restored, stopped or failed video would otherwise be an empty box. It is
  // the track's thumbnail, which is NOT its first frame (a local video's is cut
  // 10% in, `video_frames.rs`; a plugin's is the source's own thumbnail), so
  // it must not bridge a start: shown then, it reads as the video opening
  // mid-way. While a play is starting (`playing`, or the engine's video
  // session already open) the surface keeps the plain `--video-bg` fill until
  // mpv presents.
  const videoStarting = playback.playing || playback.nativeVideoActive;
  const videoStill = videoPlaying && !videoStarting ? nowPlayingArtSrc : null;
  const videoInQueue = videoPlaying && videoLayout.dockSide === "queue" && !videoTheater && !playback.nativeFullscreen && !queueCollapsed;

  // Disliking the playing song from the player bar (normal or mini — heart or
  // Rating menu) also moves on to the next one. Only once the dislike is saved,
  // only when it landed on "disliked" (a second dislike clears the rating), and
  // only if that song is still the one playing.
  const skipIfDisliked = (track: QueueTrack, state: number | null) => {
    if (state !== -1) return;
    if (currentTrackRef.current?.key !== track.key) return;
    // Disliking a song on the radio doesn't leave the station.
    if (isLiveTrack(currentTrackRef.current)) return;
    void handleNext();
  };

  // The song rows of the player bar's menu and of a station's timeline.
  const songMenuSpecs = (t: QueueTrack, opts: {
    durationSecs: number | null;
    onDisliked?: (state: number | null) => void;
    sourceSpecs?: MenuItemSpec[];
    download?: { source: string; run: () => void };
  }): MenuItemSpec[] => {
    const specs = buildSongMenuSpecs(t, {
      rating: trackLikeStore.lookup(t.title, t.artist_name),
      like: () => { likeActions.handleToggleLike(t); },
      dislike: () => { void likeActions.handleToggleDislike(t).then((state) => opts.onDisliked?.(state)); },
      startRadio: () => { contextMenuActions.startRadio({ title: t.title, artistName: t.artist_name, coverPath: t.image_url ?? null }); },
      playAlbum: (albumTitle) => { playAlbumByName({ albumTitle, artistName: t.album_artist_name ?? t.artist_name ?? null }); },
      lyricsProviders: getMenus.lyrics,
      getLyrics: (key) => getMenus.openLyrics({ title: t.title, artistName: t.artist_name, albumTitle: t.album_title, path: t.path, durationSecs: opts.durationSecs }, key),
      menuItems: plugins.menuItems,
      dispatch: plugins.dispatchContextMenuAction,
      sourceSpecs: opts.sourceSpecs,
      download: opts.download,
    });
    refreshGetMenuProviders();
    return specs;
  };

  // Every NowPlayingBar callback goes through useStableCallbacks so the memo'd
  // bar (see NowPlayingBar.tsx) isn't re-rendered just because App's frequent
  // renders gave inline closures new identities. The bodies are re-captured
  // every render (they read live state); only the identities are pinned.
  const npBar = useStableCallbacks({
    onCancelLoadingPlay: queueHook.cancelLoadingPlay,
    onCancelCollapseTimer: mini.cancelCollapseTimer,
    onBeginMiniDrag: mini.beginMiniDrag,
    onCycleRestingSize: () => mini.setMiniRestingSize(cycleRestingSize(mini.miniRestingSize)),
    onCycleMiniWidth: () => mini.setMiniWidthSize(cycleMiniWidth(mini.miniWidthSize)),
    onToggleMiniMode: mini.toggleMiniMode,
    onClose: () => exit(0),
    onPause: playback.handlePause,
    onStop: playback.handleStop,
    onNext: handleNext,
    onPrevious: queueHook.playPrevious,
    onSeek: playback.handleSeek,
    onVolume: playback.handleVolume,
    onMute: playback.toggleMute,
    onEqEnabledChange: playback.setEqEnabled,
    onEqModeChange: playback.setEqMode,
    onEqPresetChange: (id: string) => {
      if (id === "custom") {
        playback.setEqPreset("custom");
        return;
      }
      const builtIn = BUILTIN_PRESETS.find(p => p.id === id);
      const cust = eqCustomPresets.find(p => p.id === id);
      const target = builtIn ?? cust;
      if (target) {
        playback.setEqGains([...target.gains]);
        playback.setEqPreset(id);
      }
    },
    onEqGainChange: (i: number, db: number) => {
      const next = [...playback.eqGains];
      next[i] = db;
      playback.setEqGains(next);
      playback.setEqPreset(presetForGains(next, eqCustomPresets));
    },
    onEqPreGainChange: playback.setEqPreGainDb,
    onEqBassChange: playback.setEqBassDb,
    onEqTrebleChange: playback.setEqTrebleDb,
    onEqClipProtectionChange: playback.setEqClipProtection,
    onEqResetAll: () => {
      if (playback.eqMode === "simple") {
        playback.setEqBassDb(0);
        playback.setEqTrebleDb(0);
        return;
      }
      playback.setEqGains([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      playback.setEqPreset("flat");
      playback.setEqPreGainDb(0);
    },
    onEqSaveAs: () => setEqSaveAsOpen(true),
    // The mode ternary lives inside the body (not at the prop site) so the
    // identity stays pinned while still targeting the live mode's setter.
    onEqShowBarControlChange: (v: boolean) => {
      if (playback.eqMode === "simple") setEqShowBarControlSimple(v);
      else setEqShowBarControlAdvanced(v);
    },
    onToggleFullscreen: () => toggleFullscreenForTrack(),
    onPlayerBarPinsChange: setPlayerBarPins,
    onToggleLike: () => {
      const t = songPlaying;
      if (!t) return;
      setLikeBusy(true);
      likeActions.handleToggleLike(t).finally(() => setLikeBusy(false));
    },
    onToggleDislike: () => {
      const t = songPlaying;
      if (!t) return;
      setLikeBusy(true);
      likeActions.handleToggleDislike(t)
        .then((state) => skipIfDisliked(t, state))
        .finally(() => setLikeBusy(false));
    },
    onTrackClick: (track) => {
      if (!isLiveTrack(track)) { library.handleTrackClick(queueTrackSelection(track)); return; }
      // A station has no page of its own; the song on the air does.
      if (songPlaying) {
        library.navigateToTrackByName(songPlaying.title, songPlaying.artist_name ?? undefined)
          .catch((e) => console.error("Failed to open the song on the air:", e));
      }
    },
    // The mini player's info line links here too; a detail page only exists in
    // the main window, so leave mini mode first (as mini search does).
    onNavigateToArtistByName: (name: string) => {
      if (mini.miniModeRef.current) mini.toggleMiniMode();
      library.navigateToArtistByName(name).catch((e) => console.error("Failed to open artist from the player bar:", e));
    },
    onNavigateToAlbumByName: (name: string, artistName?: string) => {
      if (mini.miniModeRef.current) mini.toggleMiniMode();
      library.navigateToAlbumByName(name, artistName).catch((e) => console.error("Failed to open album from the player bar:", e));
    },
    onSkipError: () => { playback.clearPlaybackError(); handleNext(); },
    // The source panel's Open folder: the file the track is actually playing
    // from, through the one track reveal (its failure dialog included).
    onShowSourceInFolder: (path: string) => { void contextMenuActions.showTrackInFolder({ path }); },
    // The source panel's Station website: a failure to open is a notification,
    // as from the bar menu and the failure dialogs.
    onSourcePageOpenFailed: (message: string) => notify(message, { kind: "error" }),
    onContextMenu: (e: React.MouseEvent) => {
      // React bubbles events out of portals: a right-click in the bar's own
      // popovers (the EQ panel, the source panel) or on a text field keeps the
      // text menu (App's document handler answers it, since nothing here
      // prevents the default).
      const target = e.target as Element;
      if (!(e.currentTarget as Element).contains(target) || target.closest?.("input, textarea, [contenteditable]")) return;
      // The mini player always has a menu; the full bar only while playing.
      if (mini.miniMode) e.preventDefault();
      const specs: MenuItemSpec[] = [];
      if (playback.currentTrack) {
        specs.push({ kind: "item", text: playback.playing ? "Pause" : "Play", action: playback.handlePause });
        specs.push({ kind: "item", text: "Next", action: handleNext });
        specs.push({ kind: "item", text: "Previous", action: queueHook.playPrevious });
        specs.push({ kind: "separator" });
      }
      // The station itself: its website (issue #181), then the plugin items
      // meant for stations (favorites).
      const station = playback.currentTrack;
      if (station && isLiveTrack(station)) {
        const stationSpecs: MenuItemSpec[] = [];
        const website = stationWebsite(station);
        if (website) stationSpecs.push(stationWebsiteSpec(website, (message) => notify(message, { kind: "error" })));
        stationSpecs.push(...buildStationMenuSpecs(
          plugins.menuItems,
          { title: station.title, url: station.path, imageUrl: station.image_url },
          plugins.dispatchContextMenuAction,
        ));
        if (stationSpecs.length > 0) specs.push(...stationSpecs, { kind: "separator" });
      }
      // The song items act on the song on the air while a station plays.
      const t = songPlaying;
      if (t) {
        // The source panel's two actions (SourceIndicator → describeSource),
        // for a track only: a station's "source" is the stream, not a page.
        const sourceSpecs: MenuItemSpec[] = [];
        const playing = playback.currentTrack;
        if (playing && !isLiveTrack(playing)) {
          const src = describeSource(playing, resolvedSource ?? null);
          const folderPath = src.displayPath;
          if (folderPath) sourceSpecs.push({ kind: "item", text: "Open Containing Folder", action: () => { void contextMenuActions.showTrackInFolder({ path: folderPath }); } });
          const externalUrl = src.externalUrl;
          if (externalUrl && src.externalLabel) sourceSpecs.push({ kind: "item", text: src.externalLabel, action: () => { openUrl(externalUrl).catch((err) => console.error("Failed to open the source page:", err)); } });
        }
        // The playing copy's download, from where it plays (decideDownload).
        // Only for the track itself: the song on a station's air is not the
        // copy playing, and the plan is null for a live stream anyway.
        const plan = downloadPlan;
        const download = plan && playing && t === playing
          ? {
              source: plan.providerId === BUILTIN_DIRECT_PROVIDER_ID ? "web address" : plan.providerName,
              // The menu may have stayed open while the song changed: download
              // what plays now, from where it plays now, or nothing.
              run: () => {
                const now = currentTrackRef.current;
                const nowPlan = downloadPlanRef.current;
                if (now && nowPlan && now.key === playing.key) openDownloadForCurrentTrack(now, nowPlan);
              },
            }
          : undefined;
        specs.push(...songMenuSpecs(t, {
          durationSecs: playback.durationSecs || t.duration_secs,
          onDisliked: (state) => skipIfDisliked(t, state),
          sourceSpecs,
          download,
        }));
        specs.push({ kind: "separator" });
      }
      // The full bar shares the playback, station and song sections; the rest
      // (size, scrolling, info line, window) belongs to the mini player.
      if (!mini.miniMode) {
        while (specs.length > 0 && specs[specs.length - 1].kind === "separator") specs.pop();
        if (specs.length > 0) {
          e.preventDefault();
          showNativeMenu(e.clientX, e.clientY, specs);
        }
        return;
      }
      const widthItems: MenuItemSpec[] = MINI_WIDTH_SIZES.map(size => ({
        kind: "check" as const,
        text: MINI_WIDTH_SIZE_LABELS[size],
        checked: mini.miniWidthSize === size,
        action: () => mini.setMiniWidthSize(size),
      }));
      specs.push({ kind: "submenu", text: "Width", items: widthItems });
      const heightItems: MenuItemSpec[] = MINI_RESTING_SIZES.map(size => ({
        kind: "check" as const,
        text: MINI_RESTING_SIZE_LABELS[size],
        checked: mini.miniRestingSize === size,
        action: () => mini.setMiniRestingSize(size),
      }));
      specs.push({ kind: "submenu", text: "Height", items: heightItems });
      specs.push({ kind: "check", text: "Scroll Long Titles", checked: scrollLongTitles, action: () => setScrollLongTitles(!scrollLongTitles) });
      // The info line is configured in Settings > Playback (drag to reorder,
      // dwell, on/off) — the menu just takes you there, leaving the main
      // window open on that section.
      specs.push({ kind: "item", text: "Now playing info…", action: () => {
        library.setView("settings");
        // Ask for the scroll only once the full window is back and shown.
        // Leaving mini mode renders the full layout while the window is still
        // mini-sized and hidden, and a hidden window paints no frames, so a
        // scroll requested then never moved and Settings opened at the top of
        // the Playback tab. toggleMiniMode never rejects (it logs).
        const leaving = mini.miniMode ? mini.toggleMiniMode() : Promise.resolve();
        void leaving.then(() => setSettingsScrollTarget("now-playing-info"));
      } });
      specs.push({ kind: "separator" });
      specs.push({ kind: "item", text: "Show Main Window", action: mini.toggleMiniMode });
      specs.push({ kind: "item", text: "Exit App", action: () => exit(0) });
      showNativeMenu(e.clientX, e.clientY, specs);
    },
    // A song on a live station's timeline. It is no longer the one playing (or
    // may not be), so disliking it skips nothing, and only "Play this song"
    // leaves the station — which stays in the queue, one Previous away.
    onStationSongMenu: (song: StreamSong, at: MenuAnchor) => {
      const t = stationSongTrack(song);
      // The quick like, for blocks too narrow for a heart: never dislikes
      // (that is Rating ▸ below).
      const liked = trackLikeStore.lookup(song.title, song.artistName) === 1;
      showNativeMenu(at.x, at.y, [
        { kind: "item", text: liked ? "Unlike" : "Like", action: () => { void likeActions.handleToggleLike(t); } },
        { kind: "item", text: "Play this song", action: () => {
          playableByName(song.title, song.artistName)
            .then(({ track }) => { queueHook.insertNextAndPlay(track); })
            .catch((e) => console.error("Failed to play a song heard on the station:", e));
        } },
        { kind: "item", text: "Track Details", action: () => {
          // The page would open behind the fullscreen surface.
          if (audioFullscreen || playback.nativeFullscreen) toggleFullscreenForTrack();
          library.navigateToTrackByName(song.title, song.artistName)
            .catch((e) => console.error("Failed to open a song heard on the station:", e));
        } },
        { kind: "separator" },
        ...songMenuSpecs(t, { durationSecs: null }),
      ]);
    },
    // A song block's heart on a live station's timeline.
    onStationSongLike: (song: StreamSong) => {
      void likeActions.handleToggleLike(stationSongTrack(song));
    },
    onMiniSearchQueryChange: miniSearch.setQuery,
    onMiniSearchKeyDown: miniSearch.handleKeyDown,
    onMiniSearchResultClick: miniSearch.handleResultClick,
  });

  // The EQ button's whole contract, in one bundle, so the fullscreen bar can
  // carry the same equalizer the windowed bar does. The now-playing bar still
  // takes the flat props (they feed its inline EqBarControl too) and rebuilds
  // this shape itself; both end up in the shared EqButton.
  const eqControls: EqControls = {
    enabled: playback.eqEnabled,
    mode: playback.eqMode,
    preset: playback.eqPreset,
    gains: playback.eqGains,
    preGainDb: playback.eqPreGainDb,
    bassDb: playback.eqBassDb,
    trebleDb: playback.eqTrebleDb,
    clipProtection: playback.eqClipProtection,
    customPresets: eqCustomPresets,
    onEnabledChange: npBar.onEqEnabledChange,
    onModeChange: npBar.onEqModeChange,
    onPresetChange: npBar.onEqPresetChange,
    onGainChange: npBar.onEqGainChange,
    onPreGainChange: npBar.onEqPreGainChange,
    onBassChange: npBar.onEqBassChange,
    onTrebleChange: npBar.onEqTrebleChange,
    onClipProtectionChange: npBar.onEqClipProtectionChange,
    onResetAll: npBar.onEqResetAll,
    onSaveAs: npBar.onEqSaveAs,
    showBarControl: playback.eqMode === "simple" ? eqShowBarControlSimple : eqShowBarControlAdvanced,
    onShowBarControlChange: npBar.onEqShowBarControlChange,
  };

  // One prop set for the fullscreen control bar, rendered twice: once inside the
  // video container and once inside the audio/visualizer overlay. Shared rather
  // than duplicated because "the controls are consistent across fullscreens" is
  // the requirement — two 40-prop call sites would drift the first time either
  // was touched. Only `onToggleFullscreen` differs (each surface exits itself),
  // so each call site overrides that one.
  //
  // Declared after `npBar` because the EQ bundle reuses its pinned handlers
  // rather than re-deriving the preset/gain logic.
  const fullscreenControlsProps = {
    waveformPeaks,
    storyboard,
    seekMarkers,
    currentTrack: playback.currentTrack,
    playing: playback.playing,
    durationSecs: playback.durationSecs,
    scrobbled: playback.scrobbled,
    volume: controlsVolume,
    muted: playback.muted,
    artSrc: nowPlayingArtSrc,
    onPause: playback.handlePause,
    onStop: playback.handleStop,
    onNext: handleNext,
    onPrevious: queueHook.playPrevious,
    onSeek: playback.handleSeek,
    onVolume: playback.handleVolume,
    onMute: playback.toggleMute,
    onToggleLike: () => { if (songPlaying) likeActions.handleToggleLike(songPlaying); },
    onToggleDislike: () => { if (songPlaying) likeActions.handleToggleDislike(songPlaying); },
    likeTrack: songPlaying,
    icyTitle: streamTitle,
    liveReconnecting: playback.liveReconnecting,
    showQueue: !queueCollapsed,
    onToggleQueue: handleToggleQueueCollapsed,
    hasSubtitles: !!videoSyncedLyricLines,
    subtitlesOn: videoSubtitlesOn,
    onToggleSubtitles: handleToggleSubtitles,
    onNavigateToArtistByName: library.navigateToArtistByName,
    onNavigateToAlbumByName: (name: string, artistName?: string | null) =>
      library.navigateToAlbumByName(name, artistName ?? undefined),
    eq: eqControls,
    bitPerfect: bitPerfect.control,
    playerBarPins,
    onPlayerBarPinsChange: setPlayerBarPins,
    resolvedSource,
    onShowSourceInFolder: npBar.onShowSourceInFolder,
    onSourcePageOpenFailed: npBar.onSourcePageOpenFailed,
    // The docked bar's right-click menu (not mini mode here, so no mini rows).
    onContextMenu: npBar.onContextMenu,
    onStationSongMenu: npBar.onStationSongMenu,
    onStationSongLike: npBar.onStationSongLike,
  };

  // The playing station's queue row says what is on the air under its name
  // (utils/liveStream.ts). The bars and the mini player draw their own live
  // lines from `songPlaying` + `streamTitle` (liveStationLines).
  // Keyed to the playing entry: while another station is picked and still
  // connecting, the queue index has moved but this still describes the old one.
  const liveOnAirKey = livePlaying ? playback.currentTrack?.key ?? null : null;
  const liveOnAir = useMemo(() => {
    const line = liveOnAirKey ? liveQueueLine(songPlaying, streamTitle) : null;
    return liveOnAirKey && line ? { key: liveOnAirKey, line } : null;
  }, [liveOnAirKey, songPlaying, streamTitle]);

  // Object prop for the bar's mini-search panel — memoized on its value
  // members (state, stable between changes) with pinned callback identities,
  // so its identity only changes when the panel's data actually changes.
  const npBarMiniSearch = useMemo(() => ({
    isOpen: miniSearch.isOpen,
    query: miniSearch.query,
    results: miniSearch.results,
    items: miniSearch.items,
    highlightedIndex: miniSearch.highlightedIndex,
    onQueryChange: npBar.onMiniSearchQueryChange,
    onKeyDown: npBar.onMiniSearchKeyDown,
    onResultClick: npBar.onMiniSearchResultClick,
    likeHandlers: miniSearch.likeHandlers,
  }), [miniSearch.isOpen, miniSearch.query, miniSearch.results, miniSearch.items, miniSearch.highlightedIndex, miniSearch.likeHandlers, npBar]);

  return (
    <TrackLikeStoreContext.Provider value={trackLikeStore}>
    <TagOpsProvider value={tagOpsDeps}>
    <VideoFrameQueueProvider>
    <VideoFrameQueueRefBridge refOut={videoFrameQueueRef} />
    <div className={`app ${appRestoring ? "app-restoring" : ""} ${playback.currentTrack && isVideoTrack(playback.currentTrack) ? "video-mode" : ""} ${playback.nativeVideoActive ? "mpv-video-hole" : ""} ${playback.nativeVideoActive && videoTheater ? "mpv-hole-theater" : ""} ${playback.nativeVideoActive && videoReady && playback.nativeVideoPresenting ? "mpv-video-ready" : ""} ${playback.nativeFullscreen ? "mpv-native-fs" : ""} queue-open ${queueCollapsed ? "queue-collapsed" : ""} ${mini.miniMode ? "mini-mode" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${videoInQueue ? "video-in-queue" : ""} ${audioFullscreen ? "audio-fs-open" : ""} ${audioFullscreen && fsQueueOpen ? "fs-queue-revealed" : ""}`} style={{ "--sidebar-width": `${sidebarWidth}px`, "--queue-width": `${queueWidth}px`, "--video-queue-size": `${videoLayout.sizes.queue}px` } as React.CSSProperties}>
      <Sidebar
        view={view}
        selectedTrack={library.selectedTrack}
        nowPlayingMedia={
          playback.currentTrack
            ? (isVideoTrack(playback.currentTrack) ? "video" : "audio")
            : null
        }
        nowPlayingActive={playback.playing}
        collapsed={sidebarCollapsed}
        onShowHome={() => {
          library.setView("home");
          library.clearDetailSelection();
        }}
        onShowSearch={() => {
          library.setView("search");
          library.clearDetailSelection();
        }}
        onShowHistory={() => {
          library.setView("history");
          library.clearDetailSelection();
        }}
        onShowNowPlaying={() => {
          library.setView("nowplaying");
          library.clearDetailSelection();
        }}
        onShowPlaylists={() => {
          library.setView("playlists");
          library.clearDetailSelection();
        }}
        onShowCollections={() => {
          library.setView("collections");
          library.clearDetailSelection();
        }}
        onShowSettings={() => {
          library.setView("settings");
          library.clearDetailSelection();
        }}
        onShowExtensions={() => {
          library.setView("extensions");
          library.clearDetailSelection();
        }}
        updateBadge={updateBadgeFor(updater.updateState)}
        collectionAlertLabel={collectionAlert(library.collections, displayedResync?.collectionId ?? null)}
        extensionUpdateCount={extensionsHook.updateCount}
        pluginNavItems={plugins.sidebarItems}
        badgeMap={mergedBadgeMap}
        onPluginView={handleOpenPluginView}
        onPluginContextMenu={handlePluginNavContextMenu}
      />
      <PaneSplitter
        side="start"
        label="Sidebar width"
        limits={SIDEBAR_LIMITS}
        width={sidebarWidth}
        collapsed={sidebarCollapsed}
        otherWidth={queueCollapsed ? QUEUE_LIMITS.rail : queueWidth}
        onResize={setSidebarWidth /* persistence: usePersistedSetting */}
        onCollapsedChange={setSidebarCollapsed /* persistence: usePersistedSetting */}
      />

      {showAddServer && (
        <AddServerModal
          onAdded={() => {
            setShowAddServer(false);
            setDeepLinkServer(null);
            library.loadLibrary();
          }}
          onClose={() => { setShowAddServer(false); setDeepLinkServer(null); }}
          initialKind={deepLinkServer?.kind}
          initialName={deepLinkServer?.name}
          initialUrl={deepLinkServer?.url}
          initialUsername={deepLinkServer?.username}
          initialPassword={deepLinkServer?.password}
        />
      )}


      {deepLinkInstall && (
        <DeepLinkInstallModal
          kind={deepLinkInstall.kind}
          url={deepLinkInstall.url}
          onCancel={() => setDeepLinkInstall(null)}
          onInstall={async () => {
            const { kind, url } = deepLinkInstall;
            setDeepLinkInstall(null);
            if (kind === "plugin") {
              await extensionsHook.installFromUrl(url);
            } else {
              try {
                await invoke<string>("install_gallery_skin", { url });
              } catch (e) {
                console.error("Failed to install skin from URL:", e);
              }
            }
          }}
        />
      )}

      {deepLinkMusicSource && (
        <AddMusicSourceModal
          name={deepLinkMusicSource.name}
          url={deepLinkMusicSource.url}
          onCancel={() => setDeepLinkMusicSource(null)}
          onConfirm={async () => {
            const { name, url } = deepLinkMusicSource;
            setDeepLinkMusicSource(null);
            const fallbackName = userUrlHost(url);
            try {
              await invoke<Collection>("add_collection", {
                kind: "manifest",
                name: name.trim() || fallbackName,
                url,
              });
              // Initial sync runs in the background; sync-complete reloads the
              // library. Reload now too so the new (empty) source shows at once.
              library.loadLibrary();
              library.loadTracks();
            } catch (e) {
              // The manifest was validated server-side; on failure nothing was
              // added, so inform the user instead of silently leaving a dead card.
              console.error("Failed to add music source:", e);
              setAddSourceError(String(e));
            }
          }}
        />
      )}

      {showAddMusicSource && (
        <PromptModal
          title="Add music source"
          label="Paste the URL of a music manifest (JSON). Its tracks will appear in your library and search, and refresh automatically."
          placeholder="https://example.com/manifest.json"
          okLabel="Add source"
          onCancel={() => setShowAddMusicSource(false)}
          onSubmit={async (url) => {
            setShowAddMusicSource(false);
            const name = userUrlHost(url);
            try {
              await invoke<Collection>("add_collection", { kind: "manifest", name, url });
              library.loadLibrary();
              library.loadTracks();
            } catch (e) {
              // Manifest is validated before the collection is created, so on
              // failure nothing was added — tell the user what went wrong.
              console.error("Failed to add music source:", e);
              setAddSourceError(String(e));
            }
          }}
        />
      )}

      {addSourceError && (
        <AlertModal
          title="Couldn't add music source"
          message={addSourceError}
          dismissVariant="primary"
          onDismiss={() => setAddSourceError(null)}
        />
      )}

      {publishTarget && (
        <PublishSourceModal
          trackIds={publishTarget.trackIds}
          collectionId={publishTarget.collectionId}
          defaultName={publishTarget.defaultName}
          trackCount={publishTarget.trackCount}
          onClose={() => setPublishTarget(null)}
        />
      )}

      {/* Caption bar - full width */}
      <CaptionBar
        centralSearch={centralSearch}
        searchInputRef={searchInputRef}
        getAlbumImage={albumImageCache.getImage}
        getArtistImage={artistImageCache.getImage}
        pluginViews={sourceButtonViews}
        onOpenPluginView={handleOpenPluginView}
        onToggleMiniMode={mini.toggleMiniMode}
        // Showcase hides the sync indicator too: it names the collection being
        // synced (a server's URL, typically) and is exactly the transient
        // chrome a scripted capture must not pick up.
        resyncProgress={showcase ? null : displayedResync}
        resyncComplete={showcase ? null : resyncComplete}
        onNavigateToCollections={() => {
          library.setView("collections");
          library.setSelectedArtist(null);
          library.setSelectedAlbum(null);
        }}
        minimizeToMiniPlayer={minimizeToMiniPlayer}
        notificationBell={
          <NotificationBell
            // Showcase keeps the bell (it's chrome) but not its dot, which is
            // transient state a scripted capture must not pick up.
            unseenCount={showcase ? 0 : notifications.unseenCount}
            unseenError={notifications.unseenError}
            open={notifications.listOpen}
            onToggle={() => notifications.setListOpen(!notifications.listOpen)}
          />
        }
      />

      {/* Main content */}
      <main className="main" data-dock={videoPlaying && videoLayout.dockSide !== "queue" ? videoLayout.dockSide : undefined} style={updateNoticeHeight ? { "--update-notice-h": `${updateNoticeHeight}px` } as React.CSSProperties : undefined}>
        {/* Content area */}
        <div className="content" data-view={view} ref={contentRef} style={videoPlaying && videoLayout.dockSide !== "queue" ? (videoLayout.isHorizontal ? { minHeight: 150 } : { minWidth: 150 }) : undefined}>
          {/* Update notice — above the view, inside `.content` so it can't be
              scrolled away and isn't reordered by `.main`'s video-dock
              direction. Hidden while the wizard owns the screen: a first run
              has an errand of its own. */}
          {updateNotice && !showOnboarding && !showcase && (
            <UpdateNoticeBanner
              notice={updateNotice}
              installing={noticeBusy || (updateNotice.parts.includes("app") && updater.updateState.downloading)}
              progress={updater.updateState.downloading ? updater.updateState.progress : null}
              // Only an install failure belongs here. A failed *check* is about
              // a release this banner can't be announcing (it has one, so the
              // check succeeded at some point) — that stays in Settings.
              failure={
                updateNoticeFailure ??
                (updateNotice.parts.includes("app") && updater.updateState.error?.stage === "install"
                  ? updater.updateState.error.message
                  : null)
              }
              onUpdate={() => { handleUpdateNoticeUpdate().catch(console.error); }}
              onOpenDetails={() => {
                if (updateNotice.parts.includes("app")) {
                  setSettingsScrollTarget("app-update");
                  library.setView("settings");
                } else if (updateNotice.kind === "tools") {
                  setExtTabRequest((prev) => ({ tab: "tools", seq: (prev?.seq ?? 0) + 1 }));
                  library.setView("extensions");
                } else {
                  library.setView("extensions");
                }
              }}
              onDismiss={handleDismissUpdateNotice}
              onHeightChange={setUpdateNoticeHeight}
              autoUpdateOffer={autoUpdateOfferProps}
            />
          )}
          <PluginSectionContext.Provider value={pluginSectionHost}>
          <DetailViewProvider actions={detailViewActions} state={detailViewState}>
          {/* Track detail view */}
          {library.selectedTrack !== null && (() => {
            const track = detailTrackLocal ?? detailTrack;
            if (!track) return null;
            const isCurrentTrack = isPlayingSelection(library.selectedTrack, playback.currentTrack);
            return (
              <TrackDetailView
                trackId={track.id}
                track={track}
                albumImagePath={
                  (track.album_title ? albumImageCache.getImage(track.album_title, track.album_artist_name ?? track.artist_name) : null)
                    || track.image_url || null}
                artistImagePath={track.artist_name ? artistImageCache.getImage(track.artist_name) : null}
                isCurrentTrack={isCurrentTrack}
                storyboardsEnabled={videoStoryboards}
                onPlay={() => queueHook.playTracks([track], 0)}
                onPlayAt={(secs: number) => {
                  if (isCurrentTrack) {
                    playback.handleSeek(secs);
                  } else {
                    playback.setPendingSeek(secs);
                    queueHook.playTracks([track], 0);
                  }
                }}
                onStartRadio={() => contextMenuActions.startRadio({ title: track.title, artistName: track.artist_name, coverPath: track.image_url ?? null })}
                onToggleLike={() => likeActions.handleToggleLike(track)}
                onToggleDislike={() => likeActions.handleToggleDislike(track)}
                onShowInFolder={() => { void contextMenuActions.showTrackInFolder({ libraryId: track.id, path: track.path }); }}
              />
            );
          })()}

          {/* Fallback track detail (non-library) */}
          {library.fallbackTrackName && !library.selectedTrack && (() => {
            const syntheticTrack: Track = {
              id: null,
              path: null,
              title: library.fallbackTrackName.name,
              artist_id: null,
              artist_name: library.fallbackTrackName.artistName ?? null,
              album_id: null,
              album_title: library.fallbackTrackName.albumTitle ?? null,
              year: null,
              track_number: null,
              duration_secs: null,
              format: null,
              file_size: null,
              collection_id: null,
              collection_name: null,
              // Not read: the page's heart asks the track-like store by name,
              // which answers for songs outside the library too.
              liked: 0,
              added_at: null,
              modified_at: null,
            };
            const albumImg = syntheticTrack.album_title
              ? albumImageCache.getImage(syntheticTrack.album_title, syntheticTrack.artist_name)
              : null;
            const artistImg = syntheticTrack.artist_name
              ? artistImageCache.getImage(syntheticTrack.artist_name)
              : null;
            return (
              <TrackDetailView
                trackId={null}
                track={syntheticTrack}
                albumImagePath={albumImg}
                artistImagePath={artistImg}
                isCurrentTrack={false}
                storyboardsEnabled={videoStoryboards}
                onPlay={() => queueHook.playTracks([syntheticTrack], 0)}
                onStartRadio={syntheticTrack.artist_name ? () => contextMenuActions.startRadio({ title: syntheticTrack.title, artistName: syntheticTrack.artist_name, coverPath: albumImg ?? artistImg ?? null }) : undefined}
                onToggleLike={() => likeActions.handleToggleLike(syntheticTrack)}
                onToggleDislike={() => likeActions.handleToggleDislike(syntheticTrack)}
                onShowInFolder={() => {}}
              />
            );
          })()}

          {library.selectedTrack === null && !library.fallbackTrackName && <>
          {/* Artist detail (unified: library + fallback) */}
          {view === "artists" && (selectedArtist !== null || library.fallbackArtistName) && selectedAlbum === null && (
            <ArtistDetail
              name={library.fallbackArtistName ?? artists.find(a => a.id === selectedArtist)?.name ?? "Unknown"}
            />
          )}

          {/* Tag detail — header + track list + information sections */}
          {view === "tags" && selectedTag !== null && (
            <TagDetail name={tags.find(t => t.id === selectedTag)?.name ?? "Unknown"} />
          )}

          {/* Album detail (unified: albums view + artists sub-album + fallback) */}
          {((view === "albums" && selectedAlbum !== null) || (view === "albums" && library.fallbackAlbumName) || (view === "artists" && selectedAlbum !== null)) && (() => {
            let detailAlbumName: string;
            let detailAlbumArtistName: string | undefined;
            if (library.fallbackAlbumName && !selectedAlbum) {
              detailAlbumName = library.fallbackAlbumName.name;
              detailAlbumArtistName = library.fallbackAlbumName.artistName;
            } else {
              const album = albums.find(a => a.id === selectedAlbum);
              detailAlbumName = album?.title ?? "Unknown";
              detailAlbumArtistName = album?.artist_name ?? undefined;
            }
            return <AlbumDetail name={detailAlbumName} artistName={detailAlbumArtistName} />;
          })()}

          {/* Home view — always mounted to preserve state and avoid re-fetching
              on revisit; frozen while hidden so it doesn't reconcile on every
              App render (see FreezeWhileHidden). */}
          <FreezeWhileHidden hidden={view !== "home"}>
          <HomeView
            style={{ display: view === "home" ? undefined : "none" }}
            isVisible={view === "home"}
            loadingOriginKey={queueHook.loadingPlay?.originKey ?? null}
            pluginShelves={plugins.homeShelves}
            pluginNames={pluginNames}
            pluginsLoaded={plugins.pluginsLoaded}
            activePluginIds={activePluginIds}
            invokePluginShelf={plugins.invokeHomeShelf}
            restoredRef={restoredRef}
            libraryRevision={libraryRevision}
            recentPlays={recentPlays}
            onShelfItemClick={handleHomeShelfItemClick}
            onShelfItemPlay={handleHomeShelfItemPlay}
            onShelfItemContextMenu={handleHomeShelfItemContextMenu}
            collectionCount={library.collections.length}
            onboardingProfile={onboardingProfile}
            pluginViews={pluginViewList}
            onOpenPluginView={handleOpenPluginView}
            indexing={displayedResync}
            onAddFolder={handleAddFolder}
            onConnectServer={() => setShowAddServer(true)}
            onBrowseExtensions={() => library.setView("extensions")}
            onRunSetup={() => setShowOnboarding(true)}
            resolveStoryboardByUri={plugins.resolveStoryboardByUri}
            videoStoryboards={videoStoryboards}
            continuity={continuityProps}
          />
          </FreezeWhileHidden>

          {/* Search view — always mounted to preserve state and scroll position;
              frozen while hidden. Its deleted-track/tag batches accumulate (and
              SearchView slices off the unprocessed tail) so deletes made from
              other views while this is frozen are not lost — see the producers. */}
          <FreezeWhileHidden hidden={view !== "search"}>
          <SearchView
            style={{ display: view === "search" ? undefined : "none" }}
            isVisible={view === "search"}
            hasPluginViews={pluginViewList.length > 0}
            initialQuery={searchInitialQuery}
            initialQueryKey={searchQueryKey}
            libraryRefreshKey={searchLibraryKey}
            deletedTrackIds={searchDeletedBatch.ids}
            deletedTrackKey={searchDeletedBatch.key}
            deletedTagIds={searchDeletedTagBatch.ids}
            deletedTagKey={searchDeletedTagBatch.key}
            bulkEditKey={searchBulkEditKey}
            currentTrack={playback.currentTrack}
            playing={playback.playing}
            viewModes={searchViewModes}
            onViewModesChange={handleSearchViewModesChange}
            getArtistImage={artistImageCache.getImage}
            getAlbumImage={albumImageCache.getImage}
            getTagImage={tagImageCache.getImage}
            onPlayTracks={queueHook.playTracks}
            onPlayAll={playList}
            onEnqueueTrack={(t) => queueHook.enqueueTracks([t])}
            onStartRadio={(t) => contextMenuActions.startRadio({ title: t.title, artistName: t.artist_name, coverPath: t.image_url ?? null })}
            onLocateTrack={(t) => { const sel = trackSelection(t); if (sel) library.handleTrackClick(sel); }}
            onPlayAlbum={playActions.playAlbum}
            onPlayArtist={playActions.playArtist}
            onPlayTag={playActions.playTag}
            onEnqueueAlbum={playActions.enqueueAlbum}
            onEnqueueArtist={playActions.enqueueArtist}
            onEnqueueTag={playActions.enqueueTag}
            onArtistClick={library.handleArtistClick}
            onAlbumClick={library.handleAlbumClick}
            onTrackContextMenu={contextMenuActions.handleTrackContextMenu}
            onArtistContextMenu={contextMenuActions.handleArtistContextMenu}
            onAlbumContextMenu={contextMenuActions.handleAlbumContextMenu}
            onMultiAlbumContextMenu={contextMenuActions.handleMultiAlbumContextMenu}
            onMultiArtistContextMenu={contextMenuActions.handleMultiArtistContextMenu}
            onMultiTagContextMenu={contextMenuActions.handleMultiTagContextMenu}
            onToggleLike={likeActions.handleToggleLike}
            onToggleDislike={likeActions.handleToggleDislike}
            onToggleArtistLike={likeActions.handleToggleArtistLike}
            onToggleAlbumLike={likeActions.handleToggleAlbumLike}
            onToggleArtistDislike={likeActions.handleToggleArtistDislike}
            onToggleAlbumDislike={likeActions.handleToggleAlbumDislike}
            onTrackDragStart={contextMenuActions.handleTrackDragStart}
            onEntityDragStart={async (kind, ids) => {
              const target = kind === "album" ? { kind: "multi-album" as const, albumIds: ids }
                           : kind === "artist" ? { kind: "multi-artist" as const, artistIds: ids }
                           : { kind: "multi-tag" as const, tagIds: ids };
              const tracks = await contextMenuActions.fetchMultiEntityTracks(target);
              if (tracks.length > 0) contextMenuActions.handleTrackDragStart(tracks);
            }}
            onTagClick={library.handleTagClick}
            onTagContextMenu={contextMenuActions.handleTagContextMenu}
            onToggleTagLike={likeActions.handleToggleTagLike}
            onToggleTagDislike={likeActions.handleToggleTagDislike}
            columns={library.trackColumns}
            onColumnsChange={library.setTrackColumns}
          />
          </FreezeWhileHidden>

          {/* Now Playing view. Dropped entirely while the fullscreen overlay is
              up: that overlay renders this same component, and two live copies
              would each hold a visualizer instance — the second painting behind
              an opaque surface, since the slot's IntersectionObserver still
              counts it as on screen. */}
          {view === "nowplaying" && !audioFullscreen && (
            <NowPlayingView
              track={nowPlayingDisplay?.track ?? null}
              introSubtitle={nowPlayingDisplay?.introSubtitle}
              playing={playback.playing}
              lyrics={nowPlayingLyrics}
              getAlbumImage={albumImageCache.getImage}
              getArtistImage={artistImageCache.getImage}
              isAlbumImageResolved={albumImageCache.isResolved}
              isArtistImageResolved={artistImageCache.isResolved}
              onSeek={playback.handleSeek}
              onOpenVisualizerPicker={openVisualizerPicker}
              onToggleFullscreen={canAudioFullscreen ? toggleAudioFullscreen : undefined}
              lyricsOffsetSecs={lyricsOffsetSecs}
              onLyricsOffsetChange={handleLyricsOffsetChange}
              onSaveLyricsOffset={saveLyricsOffset}
              lyricsOffsetSaving={lyricsOffsetSaving}
              lyricsHidden={nowPlayingLyricsHidden}
              about={nowPlayingAbout}
              aboutOpen={nowPlayingAboutOpen}
              fillView={artworkOptions.fill}
              cueSheet={nowPlayingCueSheet}
              cuesHidden={nowPlayingCuesHidden}
              onToggleCues={handleToggleNowPlayingCues}
              visualizerSlot={
                nowPlayingVisualizer ? renderVisualizerSlot("nowplaying", nowPlayingVisualizer) : undefined
              }
              photos={showingPhotos ? nowPlayingPhotos : undefined}
            />
          )}

          {/* History view */}
          {view === "history" && (
            <>
              <HistoryView
                query={viewSearch.getQuery("history")}
                onQueryChange={(q) => viewSearch.setQuery("history", q)}
                currentTrack={playback.currentTrack}
                playing={playback.playing}
                onPlayTracks={queueHook.playTracks}
                onPlayAll={playList}
                onEnqueueTracks={queueHook.enqueueTracks}
                onLocateTrackId={(id) => { const sel = trackSelection({ id }); if (sel) library.handleTrackClick(sel); }}
                onLocateTrackByName={(title, artistName, albumTitle) => { library.navigateToTrackByName(title, artistName, albumTitle).catch(console.error); }}
                onArtistClick={library.handleArtistClick}
                onAlbumClick={library.handleAlbumClick}
                onPlayArtist={playActions.playArtist}
                onEnqueueArtist={playActions.enqueueArtist}
                onStartRadio={contextMenuActions.startRadio}
                onShowContextMenu={(x, y, target, leading) => buildAndShowNativeMenu({ x, y, target, leading })}
                onToggleLike={(t) => { likeActions.handleToggleLike(t); }}
                onToggleDislike={(t) => { likeActions.handleToggleDislike(t); }}
                onTrackDragStart={contextMenuActions.handleTrackDragStart}
                reloadKey={historyReloadKey}
                onPlaysDeleted={handleHistoryChanged}
                onNotify={notify}
              />
            </>
          )}

          {/* Playlists view */}
          {view === "playlists" && (
            <PlaylistsView
              searchQuery={viewSearch.getQuery("playlists")}
              onSearchChange={(q) => viewSearch.setQuery("playlists", q)}
              onPlayTracks={queueHook.playTracks}
              onEnqueueTracks={queueHook.enqueueTracks}
              onStartRadio={contextMenuActions.startRadio}
              onLocateTrack={(title, artistName, albumName) => library.navigateToTrackByName(title, artistName ?? undefined, albumName ?? undefined).catch(console.error)}
              onExportAsMixtape={handleExportAsMixtapeDirect}
              pluginMenuItems={plugins.menuItems}
              onPluginAction={plugins.dispatchContextMenuAction}
              onTrackDragStart={contextMenuActions.handleTrackDragStart}
              onToggleLike={likeActions.handleToggleLike}
              onToggleDislike={likeActions.handleToggleDislike}
              userPlaylists={userPlaylists}
              onAddTracksToPlaylist={appendTracksToPlaylist}
              onCreatePlaylistFromTracks={openNewPlaylistDraft}
              onBrowsePlaylists={openPlaylistPicker}
              onNotify={notify}
              onShowTrackMenu={(x, y, target, leading) => buildAndShowNativeMenu({ x, y, target, leading })}
            />
          )}

          {/* Song Quiz view — mounted only while visible so its snippet audio
              stops the moment the user navigates away */}
          {view === "quiz" && (
            <MusicQuizView
              playClip={playback.playClip}
              seekClip={playback.seekClip}
              stopClip={playback.stopClip}
            />
          )}

          {/* Collections view */}
          {view === "collections" && (
            <CollectionsView
              collections={library.collections.filter(c => ["local", "subsonic", "jellyfin", "seed", "manifest"].includes(c.kind))}
              onToggleEnabled={collectionActions.handleToggleCollectionEnabled}
              onCheckConnection={collectionActions.handleCheckConnection}
              onConnectDrive={collectionActions.handleConnectDrive}
              connectingDriveId={collectionActions.connectingDriveId}
              onResync={collectionActions.handleResyncCollection}
              onFullRescan={collectionActions.handleFullRescanCollection}
              showAlbumArtistHint={!albumArtistHintDismissed}
              onDismissAlbumArtistHint={dismissAlbumArtistHint}
              checkingConnectionId={collectionActions.checkingConnectionId}
              connectionResult={collectionActions.connectionResult}
              resyncProgress={displayedResync}
              resyncComplete={resyncComplete}
              onEdit={(c) => collectionActions.setEditingCollection(c)}
              onRemove={(c) => collectionActions.setRemoveCollectionConfirm(c)}
              onAddFolder={handleAddFolder}
              onShowAddServer={() => setShowAddServer(true)}
              onAddMusicSource={() => setShowAddMusicSource(true)}
              onPublish={(c) => setPublishTarget({ collectionId: c.id, defaultName: c.name })}
              onOpenFolder={(path) => invoke("open_folder", { folderPath: path }).catch(console.error)}
              onOpenUrl={(url) => openUrl(url)}
              statsMap={new Map(library.collectionStats.map(s => [s.collection_id, s]))}
            />
          )}
          {typeof view === "string" && view.startsWith("plugin:") && (() => {
            const parts = view.slice("plugin:".length).split(":");
            const pluginId = parts[0];
            const viewId = parts.slice(1).join(":");
            const pluginState = plugins.pluginStates.find(p => p.id === pluginId);
            const data = plugins.getViewData(pluginId, viewId);
            const scrollKey = plugins.getViewScrollKey(pluginId, viewId);
            const viewHeader = pluginState
              ? resolvePluginViewHeader({ manifest: pluginState.manifest, viewId, runtime: plugins.getViewHeader(pluginId, viewId) })
              : null;
            return (
              <>
              {pluginState?.dev && (
                <DevPluginBanner
                  devPath={pluginState.devPath}
                  onReload={async () => {
                    try {
                      await plugins.reloadPlugin(pluginId);
                    } catch (e) {
                      console.error(`Failed to reload dev plugin ${pluginId}:`, e);
                      notify(`Couldn't reload ${pluginState.manifest.name}`, { kind: "error" });
                    }
                  }}
                />
              )}
              {viewHeader && (
                <PluginViewHeader
                  pluginId={pluginId}
                  devPath={pluginState?.devPath}
                  header={viewHeader}
                  onAction={(actionId) => plugins.dispatchUIAction(pluginId, actionId, undefined)}
                />
              )}
              <PluginViewRenderer
                // One instance per plugin view: node state (a split's dragged
                // width, a tree's expansion and cursor) is keyed by position in
                // the tree, so without this it leaked from one plugin's view
                // into the next one opened.
                key={view}
                pluginName={pluginState?.manifest.name ?? pluginId}
                data={data}
                scrollKey={scrollKey}
                viewKey={view}
                currentTrack={playback.currentTrack}
                playing={playback.playing}
                onPlayTrack={pluginTrackHandlers.onPlayTrack}
                onAction={(actionId, actionData) => {
                  plugins.dispatchUIAction(pluginId, actionId, actionData);
                }}
                searchSeed={pluginSearchSeed?.view === view ? pluginSearchSeed : undefined}
                onSearchSeedConsumed={handlePluginSearchSeedConsumed}
                onTrackContextMenu={pluginTrackHandlers.onTrackContextMenu}
                onTrackRowContextMenu={pluginTrackHandlers.onTrackRowContextMenu}
                onTrackRowsDragStart={pluginTrackHandlers.onTrackRowsDragStart}
                pluginMenuItems={plugins.menuItems}
                onPluginAction={plugins.dispatchContextMenuAction}
                extras={{
                  onEntityContextMenu: (e, entity) => contextMenuActions.handleEntityContextMenu(e, {
                    kind: entity.kind, id: entity.id, name: entity.name, artistName: entity.artistName ?? null,
                  }),
                  splitSizes: splitSizesForPlugin(pluginSplitSizes, pluginId),
                  onSplitSizeChange: (persistKey, size) => {
                    setPluginSplitSizes((prev) => withSplitSize(prev, splitSizeKey(pluginId, persistKey), size));
                  },
                  onSplitSizeReset: (persistKey) => {
                    setPluginSplitSizes((prev) => withoutSplitSize(prev, splitSizeKey(pluginId, persistKey)));
                  },
                }}
              />
              </>
            );
          })()}
          {/* Extensions view */}
          {/* Extensions — always mounted (display toggle) so it doesn't remount
              and re-fetch the gallery on every open; fetch is gated on isVisible.
              Frozen while hidden (see FreezeWhileHidden). */}
          <FreezeWhileHidden hidden={view !== "extensions"}>
          <ExtensionsView
              style={{ display: view === "extensions" ? undefined : "none" }}
              isVisible={view === "extensions"}
              allExtensions={extensionsHook.allExtensions}
              updateCount={extensionsHook.updateCount}
              searchQuery={extensionsHook.searchQuery}
              onSetSearchQuery={extensionsHook.setSearchQuery}
              installing={extensionsHook.installing}
              checking={extensionsHook.checking}
              lastChecked={extensionsHook.lastChecked}
              onCheckForUpdates={extensionsHook.checkForUpdates}
              onUpdateExtension={extensionsHook.updateExtension}
              onUpdateAll={extensionsHook.updateAll}
              onInstallFromGallery={extensionsHook.installFromGallery}
              onUninstall={extensionsHook.uninstall}
              onToggleEnabled={extensionsHook.toggleEnabled}
              onFetchPluginGallery={extensionsHook.onFetchPluginGallery}
              onFetchSkinGallery={extensionsHook.onFetchSkinGallery}
              onInstallFromUrl={extensionsHook.installFromUrl}
              onNotify={notify}
              busy={extensionsHook.busyMessage !== null}
              galleryPlugins={plugins.galleryPlugins || []}
              gallerySkins={skins.gallerySkins || []}
              getPluginViewData={plugins.getViewData}
              onPluginAction={plugins.dispatchUIAction}
              contributions={plugins.contributions}
              contributionVisibility={plugins.contributionVisibility}
              onSetContributionEnabled={plugins.setContributionEnabled}
              onApprovePermissions={plugins.approvePermissions}
              getPermissionsToApprove={plugins.permissionsToApprove}
              getPermissionReasons={plugins.permissionReasonsFor}
              onRevokePermissions={plugins.revokePermissions}
              pluginGalleryLoading={plugins.galleryLoading}
              pluginGalleryError={plugins.galleryError}
              skinGalleryLoading={skins.galleryLoading}
              skinGalleryError={skins.galleryError}
              onPreviewSkin={(id) => {
                if (!id) { skins.clearPreview(); return; }
                const s = skins.installedSkins.find((x) => x.id === id);
                if (s) skins.previewSkin(s);
                else skins.clearPreview();
              }}
              onCreateSkin={() => {
                skins.createSkin().then((res) => {
                  if (res.ok) notify("New skin created — opening it in your editor");
                  else notify(`Couldn't create skin: ${res.error}`, { kind: "error" });
                }).catch((e) => console.error("Failed to create skin:", e));
              }}
              onOpenSkinInEditor={(id) => { skins.openSkinInEditor(id).catch((e) => console.error("Failed to open skin in editor:", e)); }}
              onRefreshSkin={(id) => skins.refreshSkin(id)}
              onSubmitSkin={(id) => skins.submitSkin(id)}
              pluginViewMode={pluginViewMode}
              onSetPluginViewMode={handlePluginViewModeChange}
              dependencies={dependencies}
              tabRequest={extTabRequest}
            />
          </FreezeWhileHidden>
          {/* Settings view */}
          {view === "settings" && (
            <SettingsPanel
              onSeedDatabase={handleSeedDatabase}
              onClearDatabase={handleClearDatabase}
              clearing={clearing}
              onClearImageFailures={handleClearImageFailures}
              crossfadeSecs={crossfadeSecs}
              onCrossfadeChange={handleCrossfadeChange}
              mpvCapable={mpvCapable}
              mpvProbed={mpvProbed}
              engineComponent={engineComponent.status}
              engineComponentInstalling={engineComponent.installing}
              onEngineComponentInstall={engineComponent.install}
              onEngineComponentUninstall={engineComponent.uninstall}
              audioExclusive={audioExclusive}
              onAudioExclusiveChange={handleAudioExclusiveChange}
              eqEnabled={playback.eqEnabled}
              volume={playback.volume}
              playbackRate={playback.playbackRate}
              bitPerfectOn={bitPerfect.on}
              betaUpdates={betaUpdates}
              onBetaUpdatesChange={handleBetaUpdatesChange}
              telemetryEnabled={telemetryEnabled}
              onTelemetryEnabledChange={handleTelemetryEnabledChange}
              rgMode={playback.rgMode}
              onRgModeChange={playback.setRgMode}
              rgPreampDb={playback.rgPreampDb}
              onRgPreampDbChange={playback.setRgPreampDb}
              rgPreventClip={playback.rgPreventClip}
              onRgPreventClipChange={playback.setRgPreventClip}
              scrobbleSettings={scrobbleSettings}
              onScrobbleSettingsChange={setScrobbleSettings}
              scrobblers={scrobblerList}
              scrobblerStatuses={scrobblerStatuses}
              scrobbleDefaults={scrobbleDefaults}
              accountRows={accountRowsForSettings}
              onAccountAction={(pluginId, which) => {
                if (!plugins.runAccountAction(pluginId, which)) {
                  const label = accountRowsForSettings.find((r) => r.pluginId === pluginId)?.label ?? pluginId;
                  notify(`Couldn't reach ${label} to sign ${which === "signIn" ? "in" : "out"} — is it switched on in Extensions?`, { kind: "error" });
                }
              }}
              videoStoryboards={videoStoryboards}
              onVideoStoryboardsChange={handleVideoStoryboardsChange}
              radioOptions={radioOptions}
              onRadioOptionsChange={handleRadioOptionsChange}
              autoContinueSameFormat={autoContinue.sameFormat}
              onAutoContinueSameFormatChange={autoContinue.setSameFormat}
              autoContinueWeights={autoContinue.weights}
              onAdjustAutoContinueWeight={autoContinue.adjustWeight}
              onResetAutoContinueWeights={autoContinue.resetWeights}
              autoContinueProviders={plugins.autoContinueProviders}
              playerBarPins={playerBarPins}
              onPlayerBarPinsChange={setPlayerBarPins}
              bitPerfectAvailable={bitPerfect.control != null}
              minimizeToMiniPlayer={minimizeToMiniPlayer}
              onMinimizeToMiniPlayerChange={handleMinimizeToMiniPlayerChange}
              confirmTrashDelete={confirmTrashDelete}
              onConfirmTrashDeleteChange={handleConfirmTrashDeleteChange}
              openNowPlayingOnPlay={openNowPlayingOnPlay}
              onOpenNowPlayingOnPlayChange={handleOpenNowPlayingOnPlayChange}
              openNowPlayingOnVideoPlay={openNowPlayingOnVideoPlay}
              onOpenNowPlayingOnVideoPlayChange={handleOpenNowPlayingOnVideoPlayChange}
              reduceMotion={reduceMotion}
              onReduceMotionChange={handleReduceMotionChange}
              scrollLongTitles={scrollLongTitles}
              onScrollLongTitlesChange={setScrollLongTitles}
              uiZoom={zoom.uiZoom}
              onUiZoomChange={handleUiZoomChange}
              miniZoom={zoom.miniZoom}
              onMiniZoomChange={handleMiniZoomChange}
              miniWidthSize={mini.miniWidthSize}
              onMiniWidthSizeChange={mini.setMiniWidthSize}
              miniRestingSize={mini.miniRestingSize}
              onMiniRestingSizeChange={mini.setMiniRestingSize}
              nowPlayingInfo={nowPlayingInfoSettings}
              scrollToId={settingsScrollTarget}
              onScrolledToId={() => setSettingsScrollTarget(null)}
              appVersion={updater.appVersion}
              updateState={updater.updateState}
              onCheckForUpdates={updater.handleCheckForUpdates}
              onInstallUpdate={updater.handleInstallUpdate}
              onDismissUpdateError={updater.dismissUpdateError}
              onRunSetupWizard={() => setShowOnboarding(true)}
              backendTimings={backendTimings}
              frontendTimings={getTimingEntries()}
              onFetchBackendTimings={() =>
                invoke<TimingEntry[]>("get_startup_timings")
                  .then((entries) => setBackendTimings(entries ?? []))
                  .catch((e) => console.error("Failed to fetch startup timings:", e))
              }
              pluginStates={plugins.pluginStates}
              controlApiEnabled={controlApiEnabled}
              onControlApiEnabledChange={handleControlApiEnabledChange}
              assistantActivity={assistantActivity}
              loggingEnabled={loggingEnabled}
              onLoggingEnabledChange={handleLoggingEnabledChange}
              debugLogging={debugLogging}
              onDebugLoggingChange={handleDebugLoggingChange}
              debugMode={debugMode}
              onDebugModeChange={handleDebugModeChange}
              onReportProblem={(report) => setReportProblem(report ?? { title: "Bug report", context: null })}
              devPluginPath={devPluginPath}
              onDevPluginPathChange={handleDevPluginPathChange}
              onReloadPlugins={plugins.reloadAllPlugins}
              onOpenQuiz={() => openQuizRef.current()}
              onSwitchProfile={(name) => profileSwitch.switchToProfile(name)}
              onNotify={notify}
              onStreamResolverOrderChanged={() => setStreamResolverOrderVersion(v => v + 1)}
              webSearch={webSearchSettings}
              contextImages={contextImageSettings}
              onOpenDependencies={() => {
                setExtTabRequest((prev) => ({ tab: "tools", seq: (prev?.seq ?? 0) + 1 }));
                library.setView("extensions");
              }}
            />
          )}
          </>}
          </DetailViewProvider>
          </PluginSectionContext.Provider>
        </div>

        {/* Video splitter + player area (below content, above now-playing).
            The queue placement pins the video to the queue column instead, so
            the in-main splitter is suppressed there (it has its own handle). */}
        {videoPlaying && view !== "nowplaying" && videoLayout.dockSide !== "queue" && (
          <div
            className={`video-splitter${videoLayout.isHorizontal ? "" : " vertical"}`}
            onMouseDown={videoLayout.onSplitterMouseDown}
          >
            <div className="splitter-handle" />
            <button
              className="splitter-collapse-btn"
              onClick={videoLayout.toggleCollapse}
              title={videoLayout.isCollapsed ? "Expand video" : "Collapse video"}
            >
              {/* Double chevron points the way the video moves on click: expanded \u2192 toward the
                  dock edge (collapse away), collapsed \u2192 toward the content (expand back in). The
                  base glyph points down (0\u00B0); rotate per dock side, +180\u00B0 when collapsed \u2014 so a
                  single SVG serves both the horizontal (top/bottom) and vertical (left/right) bars. */}
              <svg
                className="splitter-collapse-chevron"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                style={{ transform: `rotate(${{ bottom: 0, top: 180, left: 90, right: -90, queue: 0 }[videoLayout.dockSide] + (videoLayout.isCollapsed ? 180 : 0)}deg)` }}
              >
                <path
                  d="M3.5 8.5L8 12L12.5 8.5M3.5 4L8 7.5L12.5 4"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        )}
        <div
          ref={videoContainerRef}
          className={`video-container${videoLayout.isCollapsed && !videoInQueue ? " collapsed" : ""}${videoTheater ? " video-container--theater" : ""}${playback.nativeFullscreen ? " video-container--native-fs" : ""}${videoInQueue ? " video-container--in-queue" : ""}`}
          data-fit={videoLayout.fitMode}
          onContextMenu={async (e) => {
            e.preventDefault();
            const { clientX: x, clientY: y } = e;
            const ct = playback.currentTrack;
            // Library id as the queue menu finds it — the cache, else by path —
            // so the same video gets the same Track Details in both menus.
            const [libraryId] = ct ? await resolveLibraryIds([ct]) : [null];
            // A different track by the time the lookup answered: its menu
            // would describe the wrong video.
            if (ct && currentTrackRef.current?.key !== ct.key) return;
            showNativeMenuRef.current?.({ x, y, target: {
              kind: "video",
              dockSide: videoLayout.dockSide,
              fitMode: videoLayout.fitMode,
              track: ct && !isLiveTrack(ct) ? {
                libraryId: libraryId ?? null,
                path: ct.path,
                title: ct.title,
                artistName: ct.artist_name,
                albumTitle: ct.album_title ?? null,
                durationSecs: ct.duration_secs,
                isLocal: isLocalTrack(ct),
              } : undefined,
            } });
          }}
          style={{
            // Hide entirely when the "queue" placement is chosen but the queue
            // is collapsed (no room) — falling back into the main flow would be
            // confusing. The queue overlay itself is CSS-driven (--in-queue).
            display: !videoPlaying
              ? 'none'
              : (videoLayout.dockSide === "queue" && !videoInQueue && !videoTheater && !playback.nativeFullscreen)
              ? 'none'
              : undefined,
            ...(videoTheater || videoInQueue
              ? {}
              : videoLayout.isHorizontal
              ? { height: videoLayout.isCollapsed ? 0 : videoLayout.videoSize }
              : { width: videoLayout.isCollapsed ? 0 : videoLayout.videoSize }),
          }}
        >
          {videoInQueue && (
            <div
              className="video-queue-resize"
              onMouseDown={videoLayout.onQueueResizeMouseDown}
              title="Drag to resize"
            />
          )}
          {/* The engine draws the picture into a native layer under the webview;
              this surface only takes the clicks, and shows the video's
              thumbnail while nothing is opening it (a restored or stopped
              video would otherwise be an empty box) — never during a start,
              see `videoStill`. */}
          <div
            className="video-surface"
            onClick={playback.handlePause}
            onDoubleClick={playback.toggleFullscreen}
          >
            {videoStill && !playback.nativeVideoPresenting && (
              <img className="video-still" src={videoStill} alt="" draggable={false} />
            )}
          </div>
          {/* One subtitle layer for every video mode — the container is only
              repositioned (never remounted), so this serves the docked preview,
              the theater, and fullscreen alike. */}
          {videoSubtitlesOn && videoSyncedLyricLines && (
            <VideoSubtitles lines={videoSyncedLyricLines} offsetSecs={lyricsOffsetSecs} />
          )}
          {!videoTheater && (
            <div className="video-dock-actions">
              {videoSyncedLyricLines && (
                <button
                  className={`video-dock-btn${videoSubtitlesOn ? "" : " is-off"}`}
                  onClick={handleToggleSubtitles}
                  title={videoSubtitlesOn ? "Hide subtitles" : "Show subtitles"}
                  aria-label={videoSubtitlesOn ? "Hide subtitles" : "Show subtitles"}
                  aria-pressed={videoSubtitlesOn}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="5" width="18" height="14" rx="2" />
                    <path d="M7 14.5a2 2 0 0 1 0-4" />
                    <path d="M15 14.5a3 3 0 0 1 0-4" />
                  </svg>
                </button>
              )}
              <button
                className="video-dock-btn"
                onClick={() => {
                  library.setView("nowplaying");
                  library.clearDetailSelection();
                }}
                title="Now Playing"
                aria-label="Switch to Now Playing"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="6" width="18" height="12" rx="2" />
                </svg>
              </button>
              <button
                className="video-dock-btn"
                onClick={playback.toggleFullscreen}
                title="Fullscreen (F)"
                aria-label="Enter fullscreen"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              </button>
            </div>
          )}
          {/* The video fullscreen's control bar. The audio fullscreen renders the
              same component from the same `fullscreenControlsProps`, which is what
              makes the two surfaces identical rather than merely similar — see the
              AudioFullscreen render near the app root. */}
          {/* `active` is needed because video fullscreen is window fullscreen and
              so has no DOM `:fullscreen` element — the bar is revealed by
              `.video-container--native-fs`, but the idle auto-hide and
              cursor-hiding are gated on the flag, so without this they never
              armed and the controls sat permanently over the video. */}
          <FullscreenControls
            {...fullscreenControlsProps}
            onToggleFullscreen={playback.toggleFullscreen}
            active={playback.nativeFullscreen}
          />
          {videoTheater && playback.currentTrack && isVideoTrack(playback.currentTrack) && (
            <VideoAmbientOverlay
              currentTrack={playback.currentTrack}
              playing={playback.playing}
              queue={queueHook.queue}
              queueIndex={queueHook.queueIndex}
              getAlbumImage={albumImageCache.getImage}
              getArtistImage={artistImageCache.getImage}
              onPlayQueueIndex={(index) => { queueHook.setQueueIndex(index); playback.handlePlay(queueHook.queue[index]); }}
              lyricsOffsetSecs={lyricsOffsetSecs}
              onLyricsOffsetChange={handleLyricsOffsetChange}
              onSaveLyricsOffset={saveLyricsOffset}
              lyricsOffsetSaving={lyricsOffsetSaving}
              onToggleFullscreen={playback.toggleFullscreen}
              isFullscreen={playback.nativeFullscreen}
              syncedLyricLines={videoSyncedLyricLines}
              subtitlesOn={videoSubtitlesOn}
              onToggleSubtitles={handleToggleSubtitles}
            />
          )}
        </div>
      </main>

      <QueuePanel
          queue={queueHook.queue}
          queueIndex={queueHook.queueIndex}
          queuePanelRef={queueHook.queuePanelRef}
          playlistContext={queueHook.playlistContext}
          onPlay={(track, index) => { queueHook.setQueueIndex(index); playback.handlePlay(track); }}
          onTogglePlayPause={playback.handlePause}
          onRemove={queueHook.removeFromQueue}
          onLocateTrack={(track) => {
            // Prefers the entry's cached row so Track Details gets the real
            // record. Passing only the queue key worked while that key encoded
            // the id — a restored or duplicated entry carries `q:N`, and the
            // page then showed a synthetic id-less Track (no scrobble history,
            // no DB-backed sections) for a track plainly in the library.
            library.handleTrackClick(queueTrackSelection(track));
          }}
          onStartRadio={(track) => contextMenuActions.startRadio({ title: track.title, artistName: track.artist_name, coverPath: track.image_url ?? null })}
          onNavigateToArtist={(name) => { library.navigateToArtistByName(name).catch((e) => console.error("Failed to open artist from the queue:", e)); }}
          onNavigateToAlbum={(title, artistName) => { library.navigateToAlbumByName(title, artistName).catch((e) => console.error("Failed to open album from the queue:", e)); }}
          onMoveMultiple={queueHook.moveMultiple}
          historyBack={latestPlay.backTo}
          historyForward={latestPlay.forwardTo}
          onHistoryBack={latestPlay.goBack}
          onHistoryForward={latestPlay.goForward}
          onSaveAsM3U={queueHook.savePlaylist}
          onSaveToPlaylists={handleSaveAsPlaylist}
          onExportAsMixtape={handleQueueExportAsMixtape}
          onLoadPlaylist={() => queueHook.loadPlaylist(setMixtapePreviewPath)}
          onPublishQueue={handlePublishQueue}
          preferVideoResolution={preferVideoResolution}
          onPreferVideoResolutionChange={handlePreferVideoResolutionChange}
          onRandomize={queueHook.randomizeQueue}
          queueMode={queueHook.queueMode}
          onToggleQueueMode={queueHook.toggleQueueMode}
          autoContinueEnabled={autoContinue.enabled}
          onToggleAutoContinue={() => autoContinue.setEnabled(!autoContinue.enabled)}
          onOpenAutoContinueSettings={openAutoContinueSettings}
          onContextMenu={async (e, clickedIndices) => {
            const { clientX: x, clientY: y } = e;
            const tracks = clickedIndices.map(i => queueHook.queue[i]).filter(Boolean);
            const keys = tracks.map(t => t.key);
            // The menu offers Edit Properties for library tracks and Edit info
            // for the rest, so it must know which entries are library tracks:
            // the cached libraryId, else one bulk lookup by path (no IPC when
            // every entry already carries its id). Restored and m3u-loaded
            // entries often lack the cache.
            const ids = await resolveLibraryIds(tracks);
            // The queue may have changed during the lookup (a switch landing,
            // a control-API edit): act on the entries that were clicked, by
            // key, wherever they are now — never on whatever moved into their
            // positions. Gone → no menu. The live menu builder too, not the one
            // this render captured (it reads the queue it was built with).
            const indices = indicesOfKeys(queueRef.current, keys);
            if (!indices) return;
            const first = queueRef.current[indices[0]];
            showNativeMenuRef.current?.({ x, y, target: {
              kind: "queue-multi", indices,
              // One library row queued twice is one track to edit.
              trackIds: [...new Set(ids.filter((id): id is number => id != null))],
              firstTrack: { title: first.title, artistName: first.artist_name, albumTitle: first.album_title ?? null, isLocal: isLocalTrack(first) },
            } });
          }}
          onToggleLike={likeActions.handleToggleLike}
          onToggleDislike={likeActions.handleToggleDislike}
          externalDropTarget={contextMenuActions.externalDropTarget}
          collapsed={
            // In audio fullscreen the panel is a slide-in drawer at full
            // --queue-width (QueuePanel.css), so a collapsed queue must still
            // render the expanded header + list — the 40px strip content
            // stretched to drawer width reads as an empty panel. The persisted
            // queueCollapsed state is untouched; exiting fullscreen restores
            // the collapsed strip.
            queueCollapsed && !audioFullscreen
          }
          fsRevealed={audioFullscreen ? fsQueueOpen : undefined}
          onToggleCollapsed={handleToggleQueueCollapsed}
          isPlaying={playback.playing}
          debugMode={debugMode}
          mainPlaylistDir={mainPlaylistDir}
          thumbInfo={queueHook.thumbInfo}
          liveOnAir={liveOnAir}
          resolvingByKey={resolvingByKey}
          loadingPlay={queueHook.loadingPlay}
          playbackWaiting={queueHook.playbackWaiting}
          loadFailure={queueHook.loadFailure}
          onCancelLoadingPlay={queueHook.cancelLoadingPlay}
          trackFailures={trackFailures}
          onShowFailure={(track) => {
            setFailureDetailsKey(track.key);
            // The dialog suggests gallery plugins that can play it.
            refreshGalleryForSuggestions();
          }}
          sourceNotes={sourceNotes}
          onShowSource={(track) => setSourceDetailsKey(track.key)}
        />
      <PaneSplitter
        side="end"
        label="Queue width"
        limits={QUEUE_LIMITS}
        width={queueWidth}
        collapsed={queueCollapsed}
        otherWidth={sidebarCollapsed ? SIDEBAR_LIMITS.rail : sidebarWidth}
        onResize={setQueueWidth /* persistence: usePersistedSetting */}
        // Through the one queue toggle, so its audio-fullscreen routing holds here too.
        onCollapsedChange={(next) => { if (next !== queueCollapsed) handleToggleQueueCollapsed(); }}
      />



      {showOnboarding && (() => {
        const lastfmState = plugins.pluginStates.find((p) => p.id === "lastfm");
        const lastfmPanelId = lastfmState?.manifest.contributes?.settingsPanel?.id;
        return (
          <OnboardingWizard
            collections={library.collections}
            onCollectionAdded={() => library.loadLibrary()}
            galleryPlugins={plugins.galleryPlugins}
            appVersion={updater.appVersion}
            installedPluginIds={new Set(plugins.pluginStates.map((p) => p.id))}
            onFetchGallery={() => plugins.fetchPluginGallery(true)}
            onInstallPlugin={(entry) => plugins.installFromGallery(entry)}
            onEnablePlugin={async (id) => {
              await plugins.togglePlugin(id, true);
              // The wizard has no permission step of its own: a recommended
              // plugin that asks for permissions is asked about here.
              if (plugins.permissionsToApprove(id).length > 0) {
                enqueuePermissionRequests([{ pluginId: id, mode: "install" }]);
              }
            }}
            lastfmInstalled={!!lastfmState}
            lastfmActive={lastfmState?.status === "active"}
            lastfmPanelData={lastfmPanelId ? plugins.getViewData("lastfm", lastfmPanelId) : undefined}
            onLastfmAction={(actionId, data) => plugins.dispatchUIAction("lastfm", actionId, data)}
            deps={dependencies.deps}
            onInstallDep={dependencies.installDep}
            onRecheckDeps={() =>
              dependencies.checkAll(true).catch((e) => {
                console.error("Failed to recheck dependencies:", e);
                return [];
              })
            }
            resyncProgress={displayedResync}
            initialProfile={onboardingProfile}
            onClose={handleOnboardingClose}
          />
        );
      })()}
      {assistantInstall.flow && (
        <PluginInstallModal
          flow={assistantInstall.flow}
          onConfirm={assistantInstall.confirm}
          onDecline={assistantInstall.decline}
          onCancel={assistantInstall.cancel}
          onEnable={assistantInstall.enable}
          onClose={assistantInstall.close}
          onRetry={assistantInstall.retry}
        />
      )}
      {/* After the wizard in the tree so it stacks above it: the wizard's
          plugin step can enable a plugin that asks for permissions. */}
      {plugins.optionalPermissionsRequest && (
        <OptionalPermissionsPrompt
          key={`optional:${plugins.optionalPermissionsRequest.pluginId}`}
          pluginName={plugins.optionalPermissionsRequest.pluginName}
          permissions={plugins.optionalPermissionsRequest.permissions}
          reasons={plugins.optionalPermissionsRequest.reasons}
          onAllow={() => plugins.optionalPermissionsRequest?.answer(true)}
          onCancel={() => plugins.optionalPermissionsRequest?.answer(false)}
        />
      )}
      {plugins.programInstallRequest && (
        <ProgramInstallConfirm
          key={`install:${plugins.programInstallRequest.pluginId}:${plugins.programInstallRequest.url}`}
          pluginName={plugins.programInstallRequest.pluginName}
          fileName={plugins.programInstallRequest.fileName}
          host={plugins.programInstallRequest.host}
          url={plugins.programInstallRequest.url}
          pinned={plugins.programInstallRequest.pinned}
          label={plugins.programInstallRequest.label}
          onInstall={() => plugins.programInstallRequest?.answer(true)}
          onCancel={() => plugins.programInstallRequest?.answer(false)}
        />
      )}
      {plugins.dependencyRunRequest && (
        <DependencyRunConfirm
          key={`run:${plugins.dependencyRunRequest.pluginId}:${plugins.dependencyRunRequest.dependency}`}
          pluginName={plugins.dependencyRunRequest.pluginName}
          dependency={plugins.dependencyRunRequest.dependency}
          version={plugins.dependencyRunRequest.version}
          repo={plugins.dependencyRunRequest.repo}
          onAllow={() => plugins.dependencyRunRequest?.answer(true)}
          onCancel={() => plugins.dependencyRunRequest?.answer(false)}
        />
      )}
      {plugins.unsignedProgramsRequest && (
        <UnsignedProgramsWarning
          key={plugins.unsignedProgramsRequest.pluginId}
          pluginName={plugins.unsignedProgramsRequest.pluginName}
          onAllow={() => plugins.unsignedProgramsRequest?.answer(true)}
          onCancel={() => plugins.unsignedProgramsRequest?.answer(false)}
        />
      )}
      {permissionQueue.length > 0 && (() => {
        const req = permissionQueue[0];
        const state = plugins.pluginStates.find((p) => p.id === req.pluginId);
        const pending = plugins.permissionsToApprove(req.pluginId);
        const next = () => setPermissionQueue((q) => q.slice(1));
        // Approved meanwhile (the detail pane), uninstalled, or turned into a
        // plugin with nothing to ask: skip it rather than ask about nothing.
        if (!state || pending.length === 0) {
          queueMicrotask(next);
          return null;
        }
        return (
          <PluginPermissionPrompt
            key={req.pluginId}
            pluginName={state.manifest.name}
            mode={req.mode}
            requested={state.manifest.permissions ?? []}
            reasons={plugins.permissionReasonsFor(req.pluginId)}
            pending={pending}
            onNotNow={next}
            onAllow={async () => {
              try {
                const allowed = await plugins.approvePermissions(req.pluginId);
                // A fresh install lands disabled; allowing it is the enable.
                // Not allowed (the unsigned-plugin warning was turned down):
                // it stays off and waiting.
                if (allowed && req.mode === "install" && state.status === "disabled") {
                  await plugins.togglePlugin(req.pluginId, true);
                }
              } catch (e) {
                console.error(`Failed to allow permissions for ${req.pluginId}:`, e);
                notify(`Couldn't allow ${state.manifest.name}'s permissions — ${e instanceof Error ? e.message : String(e)}`, { kind: "error" });
              }
              next();
            }}
          />
        );
      })()}
      {downloadModal && (() => {
        // The provider id is `${pluginId}:${providerId}`; built-in providers
        // (`__builtin:…`) have no plugin behind them.
        const providerId = downloadModalProviderId(downloadModal);
        const [pluginId, ...rest] = providerId.split(":");
        const fromPlugin = rest.length > 0 && pluginId !== "__builtin";
        // Built-ins (e.g. Subsonic) supply quality options in app code; plugins
        // supply theirs via onGetQualities.
        const qualityOptions = builtinQualityOptions(providerId, downloadModal.kind === "single" && downloadModal.track.isVideo === true)
          ?? (fromPlugin ? plugins.invokeGetQualities(pluginId, rest.join(":")) : null);
        return (
        <DownloadModal
          modal={downloadModal}
          qualityOptions={qualityOptions}
          collections={localCollections}
          store={store}
          lastDest={lastDownloadDest}
          onCancelResolve={() => {
            // The plugin owns the running subprocesses. Built-in providers
            // resolve in milliseconds, so there is nothing to stop for them.
            if (fromPlugin) plugins.cancelDownloadResolve(pluginId);
          }}
          onClose={() => setDownloadModal(null)}
          onComplete={(_msg) => {
            setDownloadModal(null);
            // An upgrade can replace a file under the same path, so a size the
            // queue looked up may be the old file's.
            forgetFileSizes();
            library.loadLibrary();
            library.loadTracks();
          }}
          onPlay={async (path) => {
            const uri = `file://${path}`;
            try {
              await library.loadTracks();
              // Look the row up by URI rather than scanning the whole library —
              // get_tracks_by_paths matches on the same reconstructed path
              // expression the DB uses everywhere else.
              const [match] = await invoke<Track[]>("get_tracks_by_paths", { paths: [uri] });
              if (match) {
                queueHook.playTracks([match], 0);
                return;
              }
            } catch (e) {
              console.error("Failed to look up downloaded track:", e);
            }
            const fallback: Track = {
              id: null,
              path: uri,
              title: path.split("/").pop() ?? "Track",
              artist_id: null,
              artist_name: null,
              album_id: null,
              album_title: null,
              year: null,
              track_number: null,
              duration_secs: null,
              format: null,
              file_size: null,
              collection_id: null,
              collection_name: null,
              liked: 0,
              added_at: null,
              modified_at: null,
            };
            queueHook.playTracks([fallback], 0);
          }}
        />
        );
      })()}

      {contextMenuActions.bulkEditTracks && (() => {
        const editTracks = contextMenuActions.bulkEditTracks;
        // Sync in the Lyrics tab needs the song playing; only one track has a tab.
        const editLive = editTracks.length === 1 && isPlayingLibraryRow(editTracks[0], playback.currentTrack);
        return (
        <BulkEditModal
          // A new selection (the control API's bulkEdit while open) starts fresh.
          key={editTracks.map((t) => t.id).join(",")}
          pluginsLoaded={plugins.pluginsLoaded}
          tracks={editTracks}
          artistOptions={[...new Set(library.artists.map((a) => a.name))]}
          albumOptions={[...new Set(library.albums.map((a) => a.title))]}
          tagOptions={[...new Set(library.tags.map((t) => t.name))]}
          invokeInfoFetch={plugins.invokeInfoFetch}
          live={editLive}
          seek={editLive
            ? playback.handleSeek
            : editTracks.length === 1
              // Start it without losing the queue: its queued copy, else after
              // the playing entry. Sync goes live once it plays; until then a
              // repeat click is ignored rather than restarting the load.
              ? (secs: number) => {
                  if (playback.loadingTrack?.libraryId === editTracks[0].id) return;
                  playback.setPendingSeek(secs);
                  queueHook.playLibraryTrackInQueue(editTracks[0]);
                }
              : undefined}
          transport={editLive ? { playing: playback.playing, onTogglePlay: playback.handlePause, durationSecs: playback.durationSecs } : undefined}
          lyricsProviders={getMenus.lyrics}
          // The track's own plugin items (not the shared actions — download,
          // radio — which have nothing to do with lyrics): Web Search's
          // Google / Genius links among them.
          searchMenuFor={(t) => buildPluginMenuSpecs(
            splitSharedActions(plugins.menuItems.filter((item) => item.targets.includes("track"))).plain,
            { kind: "track", trackId: t.id ?? undefined, title: t.title, artistName: t.artist_name ?? undefined, albumTitle: t.album_title ?? undefined, isLocal: isLocalTrack(t) },
            plugins.dispatchContextMenuAction,
          )}
          onClose={() => contextMenuActions.setBulkEditTracks(null)}
          onShowInFolder={(track) => { void contextMenuActions.showTrackInFolder(track); }}
          onSave={handleBulkEditSaved}
        />
        );
      })()}

      {replacePrompt && (
        <ReplaceTrackFileModal
          staged={replacePrompt.staged}
          pluginName={replacePrompt.pluginName}
          source={replacePrompt.source}
          note={replacePrompt.note}
          playing={replacePrompt.playing}
          trashLabel={trashLabel}
          onReplace={() => replacePrompt.answer(true)}
          onKeep={() => replacePrompt.answer(false)}
        />
      )}

      {contextMenuActions.deleteConfirm && (
        <DeleteTracksModal
          title={contextMenuActions.deleteConfirm.title}
          trackCount={contextMenuActions.deleteConfirm.trackIds.length + (contextMenuActions.deleteConfirm.paths?.length ?? 0)}
          trashLabel={trashLabel}
          network={contextMenuActions.deleteConfirm.network}
          onSuppressConfirm={() => handleConfirmTrashDeleteChange(false)}
          onCancel={() => contextMenuActions.setDeleteConfirm(null)}
          onConfirm={contextMenuActions.handleDeleteConfirm}
        />
      )}

      {deleteTagConfirm && (
        <DeleteTagsModal
          tagCount={deleteTagConfirm.length}
          firstTagName={deleteTagConfirm[0].name}
          onCancel={() => setDeleteTagConfirm(null)}
          onConfirm={async () => {
            const tags = deleteTagConfirm;
            setDeleteTagConfirm(null);
            const deletedIds: number[] = [];
            for (const { id } of tags) {
              try {
                await invoke("delete_tag", { tagId: id });
                deletedIds.push(id);
              } catch (e) {
                console.error("Failed to delete tag:", e);
              }
            }
            if (deletedIds.length > 0) {
              library.setTags(prev => prev.filter(t => !deletedIds.includes(t.id)));
              // Accumulated, not replaced — same freeze-safety reasoning as
              // onTracksDeleted's searchDeletedBatch.
              setSearchDeletedTagBatch(prev => ({ ids: [...prev.ids, ...deletedIds], key: prev.key + 1 }));
              if (library.selectedTag !== null && deletedIds.includes(library.selectedTag)) {
                library.setSelectedTag(null);
              }
            }
          }}
        />
      )}

      {contextMenuActions.deleteError && (
        <DeleteErrorModal
          message={contextMenuActions.deleteError.message}
          failures={contextMenuActions.deleteError.failures}
          onDismiss={() => contextMenuActions.setDeleteError(null)}
        />
      )}

      {contextMenuActions.folderError && (
        <FolderErrorModal
          message={contextMenuActions.folderError}
          onDismiss={() => contextMenuActions.setFolderError(null)}
        />
      )}

      {collectionActions.editingCollection && (
        <EditCollectionModal
          collection={collectionActions.editingCollection}
          onSave={collectionActions.handleSaveCollection}
          onClose={() => collectionActions.setEditingCollection(null)}
        />
      )}

      {collectionActions.removeCollectionConfirm && (
        <RemoveCollectionModal
          name={collectionActions.removeCollectionConfirm.name}
          onCancel={() => collectionActions.setRemoveCollectionConfirm(null)}
          onConfirm={collectionActions.handleRemoveCollectionConfirm}
        />
      )}

      {profileSwitch.switching && (
        <ProfileSwitchOverlay profile={profileSwitch.switching} mini={mini.miniMode} />
      )}

      {playback.playbackError && !mini.miniMode && (
        <PlaybackErrorModal
          error={playback.playbackError}
          trackTitle={playback.failedTrack?.title ?? null}
          onDismiss={playback.clearPlaybackError}
          onSkip={() => { playback.clearPlaybackError(); handleNext(); }}
          onConnect={playback.failedDrivePath && playback.failedTrack ? async () => {
            const track = playback.failedTrack!;
            await invoke("connect_drive", { path: playback.failedDrivePath });
            playback.clearPlaybackError();
            await playback.handlePlay(track, "user");
          } : undefined}
          onOpenWebsite={(() => {
            const website = stationWebsite(playback.failedTrack);
            return website ? () => openPageUrl(website, (message) => notify(message, { kind: "error" })) : undefined;
          })()}
          onReportProblem={() => setReportProblem({
            title: "Playback failed",
            context: {
              title: "Playback failure",
              lines: [
                // Without the track, a report names a failure nobody can find
                // again — two copies of one song can sit in one collection.
                ...(playback.failedTrack ? [
                  `Track: ${playback.failedTrack.title}${playback.failedTrack.artist_name ? ` — ${playback.failedTrack.artist_name}` : ""}`,
                  ...(playback.failedTrack.album_title ? [`Album: ${playback.failedTrack.album_title}`] : []),
                ] : []),
                `Error: ${playback.playbackError}`,
                `Source: ${sourceClass(playback.failedTrack?.path ?? null)}`,
                `Format: ${playback.failedTrack?.format ?? "unknown"}`,
                `Engine: ${mpvCapable ? "mpv" : "not loaded"}`,
              ],
            },
          })}
        />
      )}

      {(() => {
        // Closes itself when the entry leaves the queue or its failure clears
        // (it played) — the record is the dialog's whole content.
        if (!failureDetailsKey) return null;
        const failure = trackFailures[failureDetailsKey];
        const index = queueHook.queue.findIndex((t) => t.key === failureDetailsKey);
        const track = index >= 0 ? queueHook.queue[index] : null;
        if (!failure || !track) return null;
        return (
          <PlaybackFailureModal
            track={track}
            failure={failure}
            onClose={() => setFailureDetailsKey(null)}
            suggestions={suggestPlaybackFallbacks({
              failure,
              pluginStates: plugins.pluginStates,
              gallery: plugins.galleryPlugins ?? [],
              appVersion: updater.appVersion,
            })}
            onShowPlugin={(pluginId) => {
              setFailureDetailsKey(null);
              showPluginInExtensions(pluginId);
            }}
            onOpenWebsite={(() => {
              const website = stationWebsite(track);
              return website ? () => openPageUrl(website, (message) => notify(message, { kind: "error" })) : undefined;
            })()}
            onRetry={() => {
              setFailureDetailsKey(null);
              queueHook.setQueueIndex(index);
              playback.handlePlay(track);
            }}
            onReportProblem={() => {
              setFailureDetailsKey(null);
              setReportProblem({
                title: "Playback failed",
                context: {
                  title: "Playback failure",
                  lines: [
                    ...trackFailureReportLines(failure, track),
                    `Source class: ${sourceClass(track.path)}`,
                    `Format: ${track.format ?? "unknown"}`,
                    `Engine: ${mpvCapable ? "mpv" : "not loaded"}`,
                  ],
                },
              });
            }}
          />
        );
      })()}

      {(() => {
        // Closes itself when the entry leaves the queue or its note goes (it
        // played from its own source again).
        if (!sourceDetailsKey) return null;
        const note = sourceNotes[sourceDetailsKey];
        const track = queueHook.queue.find((t) => t.key === sourceDetailsKey) ?? null;
        if (!note || !track) return null;
        return (
          <PlaybackSourceModal
            track={track}
            note={note}
            onClose={() => setSourceDetailsKey(null)}
            onReportProblem={() => {
              setSourceDetailsKey(null);
              setReportProblem({
                title: "Played from an unexpected source",
                context: {
                  title: "Playback source",
                  lines: [
                    ...sourceNoteReportLines(note, track),
                    `Source class: ${sourceClass(track.path)}`,
                    `Format: ${track.format ?? "unknown"}`,
                  ],
                },
              });
            }}
          />
        );
      })()}

      {reportProblem && (
        <ReportProblemModal
          sources={buildDiagnosticSources(reportProblem.context)}
          issueTitle={reportProblem.title}
          onClose={() => setReportProblem(null)}
        />
      )}

      {eqSaveAsOpen && (
        <PromptModal
          title="Save preset"
          placeholder="My preset"
          okLabel="Save"
          onCancel={() => setEqSaveAsOpen(false)}
          onSubmit={name => {
            const id = `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            setEqCustomPresets(prev => [...prev, { id, name, gains: [...playback.eqGains] }]);
            playback.setEqPreset(id);
            setEqSaveAsOpen(false);
          }}
        />
      )}

      {dependencies.modalState && (
        <DependencyModal
          dep={dependencies.modalState.dep}
          feature={dependencies.modalState.feature}
          required={dependencies.modalState.required}
          installProgress={dependencies.installing[dependencies.modalState.dep.name]}
          onInstall={dependencies.installDep}
          onDismiss={dependencies.dismissModal}
          onRecheck={dependencies.recheckModal}
        />
      )}

      {dependencies.consentRequest && (
        <DefinitionConsentDialog request={dependencies.consentRequest} onAnswer={dependencies.answerConsent} />
      )}

      {dependencies.unverifiedRequest && (
        <UnverifiedInstallConfirm request={dependencies.unverifiedRequest} onAnswer={dependencies.answerUnverified} />
      )}

      {mixtapePreviewPath && (
        <MixtapePreviewModal
          mixtapePath={mixtapePreviewPath}
          onClose={() => setMixtapePreviewPath(null)}
          onQueueTracks={(tracks, context) => handleMixtapeQueueTracks(mixtapePreviewPath, tracks, context)}
        />
      )}
      {mixtapeExportTracks && (
        <MixtapeExportModal
          tracks={mixtapeExportTracks}
          defaultTitle={mixtapeExportDefaultTitle}
          defaultCoverPath={mixtapeExportDefaultCover}
          defaultMetadata={mixtapeExportDefaultMetadata}
          defaultMixtapeType={mixtapeExportDefaultType}
          onClose={() => setMixtapeExportTracks(null)}
        />
      )}

      {navError && (
        <NavErrorModal message={navError} onDismiss={() => setNavError(null)} />
      )}

      {pluginLoadingMessage && (
        <PluginLoadingModal message={pluginLoadingMessage} />
      )}

      {navUninstallPrompt && (
        <UninstallPluginConfirm
          name={navUninstallPrompt.name}
          revertsToBuiltin={navUninstallPrompt.revertsToBuiltin}
          onCancel={() => setNavUninstallPrompt(null)}
          onConfirm={() => {
            const { id, revertsToBuiltin } = navUninstallPrompt;
            setNavUninstallPrompt(null);
            // A revert keeps the bundled copy running, view included.
            if (!revertsToBuiltin) leavePluginView(id);
            void extUninstall(id, "plugin");
          }}
        />
      )}

      {extensionsHook.busyMessage && (
        <PluginLoadingModal
          message={extensionsHook.busyMessage}
          // Only one extension operation runs at a time, so the single live
          // progress row (if any) is the one this modal is describing.
          progress={Object.values(extensionsHook.progress)[0] ?? null}
        />
      )}

      {extensionsHook.resultModal && (
        <AlertModal
          title={extensionsHook.resultModal.title}
          message={extensionsHook.resultModal.message}
          dismissVariant="primary"
          onDismiss={extensionsHook.dismissResult}
        />
      )}

      {showSavePlaylistModal && (
        <SavePlaylistModal
          defaultName={(() => {
            const date = new Date();
            const dateStr = date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
            if (playlistDraft) {
              // A staged selection usually shares one artist — name it after them.
              const artist = playlistDraft[0]?.artist_name;
              return artist && playlistDraft.every(t => t.artist_name === artist)
                ? `${artist} ${dateStr}`
                : `New Playlist ${dateStr}`;
            }
            return queueHook.playlistContext?.name
              ? `${playlistContextTitle(queueHook.playlistContext)} ${dateStr}`
              : `Queue ${dateStr}`;
          })()}
          defaultImage={savePlaylistDefaultCover}
          onSave={handleSavePlaylistConfirm}
          onClose={() => { setShowSavePlaylistModal(false); setPlaylistDraft(null); }}
        />
      )}

      {playlistPicker && (
        <PlaylistPickerModal
          playlists={userPlaylists}
          excludeId={playlistPicker.excludeId}
          trackCount={playlistPicker.tracks.length}
          onPick={(id, name) => {
            const tracks = playlistPicker.tracks;
            setPlaylistPicker(null);
            appendTracksToPlaylist(id, name, tracks).catch(console.error);
          }}
          onClose={() => setPlaylistPicker(null)}
        />
      )}

      {playlistDupConfirm && (
        <ConfirmModal
          title="Already in playlist"
          message={
            playlistDupConfirm.duplicates.length === 1
              ? `"${playlistDupConfirm.duplicates[0]?.title}" is already in ${playlistDupConfirm.playlistName}.${playlistDupConfirm.added > 0 ? ` The other ${playlistDupConfirm.added} track${playlistDupConfirm.added > 1 ? "s were" : " was"} added.` : ""} Add it again?`
              : `${playlistDupConfirm.duplicates.length} tracks are already in ${playlistDupConfirm.playlistName}.${playlistDupConfirm.added > 0 ? ` The other ${playlistDupConfirm.added} track${playlistDupConfirm.added > 1 ? "s were" : " was"} added.` : ""} Add them again?`
          }
          confirmLabel="Add anyway"
          cancelLabel="Skip"
          onConfirm={handlePlaylistDupConfirm}
          onCancel={() => setPlaylistDupConfirm(null)}
        />
      )}

      {editQueueTrack && (
        <EditTrackMetadataModal
          defaultTitle={editQueueTrack.title}
          defaultArtist={editQueueTrack.artist}
          defaultAlbum={editQueueTrack.album}
          info={editQueueTrack.info}
          onSave={handleEditQueueTrackSave}
          onClose={() => setEditQueueTrack(null)}
        />
      )}

      <NowPlayingBar
        waveformPeaks={waveformPeaks}
        storyboard={storyboard}
        seekMarkers={seekMarkers}
        currentTrack={playback.currentTrack}
        playing={playback.playing}
        durationSecs={playback.durationSecs}
        scrobbled={playback.scrobbled}
        icyTitle={streamTitle}
        liveReconnecting={playback.liveReconnecting}
        likeTrack={songPlaying}
        trackRank={trackRank}
        volume={controlsVolume}
        muted={playback.muted}
        artSrc={nowPlayingArtSrc}
        miniMode={mini.miniMode}
        miniExpanded={mini.miniExpanded}
        miniRestingSize={mini.miniRestingSize}
        titleScroll={scrollLongTitles}
        miniWidthSize={mini.miniWidthSize}
        onCancelCollapseTimer={npBar.onCancelCollapseTimer}
        onBeginMiniDrag={npBar.onBeginMiniDrag}
        onCycleRestingSize={npBar.onCycleRestingSize}
        onCycleMiniWidth={npBar.onCycleMiniWidth}
        onToggleMiniMode={npBar.onToggleMiniMode}
        onClose={npBar.onClose}
        onPause={npBar.onPause}
        onStop={npBar.onStop}
        onNext={npBar.onNext}
        onPrevious={npBar.onPrevious}
        onSeek={npBar.onSeek}
        onVolume={npBar.onVolume}
        onMute={npBar.onMute}
        eqEnabled={playback.eqEnabled}
        eqMode={playback.eqMode}
        eqPreset={playback.eqPreset}
        eqGains={playback.eqGains}
        eqPreGainDb={playback.eqPreGainDb}
        eqBassDb={playback.eqBassDb}
        eqTrebleDb={playback.eqTrebleDb}
        eqClipProtection={playback.eqClipProtection}
        eqCustomPresets={eqCustomPresets}
        onEqEnabledChange={npBar.onEqEnabledChange}
        onEqModeChange={npBar.onEqModeChange}
        onEqPresetChange={npBar.onEqPresetChange}
        onEqGainChange={npBar.onEqGainChange}
        onEqPreGainChange={npBar.onEqPreGainChange}
        onEqBassChange={npBar.onEqBassChange}
        onEqTrebleChange={npBar.onEqTrebleChange}
        onEqClipProtectionChange={npBar.onEqClipProtectionChange}
        onEqResetAll={npBar.onEqResetAll}
        onEqSaveAs={npBar.onEqSaveAs}
        eqShowBarControl={playback.eqMode === "simple" ? eqShowBarControlSimple : eqShowBarControlAdvanced}
        onEqShowBarControlChange={npBar.onEqShowBarControlChange}
        onToggleFullscreen={npBar.onToggleFullscreen}
        canFullscreen={canFullscreen}
        onToggleLike={npBar.onToggleLike}
        onToggleDislike={npBar.onToggleDislike}
        likeDisabled={likeBusy}
        onTrackClick={npBar.onTrackClick}
        onNavigateToArtistByName={npBar.onNavigateToArtistByName}
        onNavigateToAlbumByName={npBar.onNavigateToAlbumByName}
        resolvedSource={resolvedSource}
        onShowSourceInFolder={npBar.onShowSourceInFolder}
        onSourcePageOpenFailed={npBar.onSourcePageOpenFailed}
        loadingTrack={playback.loadingTrack}
        loadingPlay={queueHook.loadingPlay}
        playbackWaiting={queueHook.playbackWaiting}
        onCancelLoadingPlay={npBar.onCancelLoadingPlay}
        playbackError={playback.playbackError}
        onSkipError={npBar.onSkipError}
        onContextMenu={npBar.onContextMenu}
        onStationSongMenu={npBar.onStationSongMenu}
        onStationSongLike={npBar.onStationSongLike}
        nowPlayingInfo={nowPlayingInfoResolved}
        nowPlayingInfoInBar={nowPlayingInfoInBar}
        miniSearch={npBarMiniSearch}
        getAlbumImage={albumImageCache.getImage}
        getArtistImage={artistImageCache.getImage}
        bitPerfect={bitPerfect.control}
        playerBarPins={playerBarPins}
        onPlayerBarPinsChange={npBar.onPlayerBarPinsChange}
      />

      {bitPerfect.confirmPin && (
        <BitPerfectConfirmModal
          deviceName={bitPerfect.confirmPin.name}
          hasVolume={bitPerfect.confirmPin.hasVolume === true}
          platform={IS_WINDOWS ? "windows" : "mac"}
          onCancel={bitPerfect.cancelEnable}
          onConfirm={bitPerfect.confirmEnable}
        />
      )}

      {retrieve.modal && (
        <RetrieveModal
          modal={retrieve.modal}
          onTryNext={retrieve.tryNext}
          onApplyNow={retrieve.applyNow}
          onCancel={retrieve.cancel}
          onSetKeepOpen={retrieve.setKeepOpen}
          suggestions={retrieveWantsSuggestions(retrieve.modal) ? retrieveSuggestions(retrieve.modal) : null}
          onShowPlugin={(pluginId) => {
            retrieve.cancel();
            showPluginInExtensions(pluginId);
          }}
        />
      )}

      {/* Fullscreen for a non-video track. Mounted at the app root, not inside
          the Now Playing view, so it survives a view switch underneath it and
          pins over everything without inheriting the grid.
          The surface IS the Now Playing view — same backdrop, same
          visualizer-or-artwork stage, same lyrics, same corner buttons, just
          bigger and with the shared control bar under it. Which is why fullscreen
          works for anything playing rather than only for users who installed a
          visualizer: the fallback ladder is the one the view already had. */}
      {audioFullscreen && (
        <AudioFullscreen
          surface={
            <NowPlayingView
              variant="fullscreen"
              track={nowPlayingDisplay?.track ?? null}
              introSubtitle={nowPlayingDisplay?.introSubtitle}
              playing={playback.playing}
              lyrics={nowPlayingLyrics}
              getAlbumImage={albumImageCache.getImage}
              getArtistImage={artistImageCache.getImage}
              isAlbumImageResolved={albumImageCache.isResolved}
              isArtistImageResolved={artistImageCache.isResolved}
              onSeek={playback.handleSeek}
              onOpenVisualizerPicker={openVisualizerPicker}
              // Same callback as the windowed view — the row keeps its buttons
              // in both states, and this one just points the other way.
              onToggleFullscreen={toggleAudioFullscreen}
              lyricsOffsetSecs={lyricsOffsetSecs}
              onLyricsOffsetChange={handleLyricsOffsetChange}
              onSaveLyricsOffset={saveLyricsOffset}
              lyricsOffsetSaving={lyricsOffsetSaving}
              lyricsHidden={nowPlayingLyricsHidden}
              about={nowPlayingAbout}
              aboutOpen={nowPlayingAboutOpen}
              fillView={artworkOptions.fill}
              cueSheet={nowPlayingCueSheet}
              cuesHidden={nowPlayingCuesHidden}
              onToggleCues={handleToggleNowPlayingCues}
              visualizerSlot={
                fullscreenVisualizer ? renderVisualizerSlot("fullscreen", fullscreenVisualizer) : undefined
              }
              photos={showingPhotos ? nowPlayingPhotos : undefined}
            />
          }
          controls={
            <FullscreenControls
              {...fullscreenControlsProps}
              // Exit stays: the restore button belongs at the right end of the
              // control bar in every fullscreen, so it is where the user last
              // saw it in the windowed bar. (It duplicates the surface's corner
              // row, which is fine — the corner row fades with the artwork and
              // the bar is the transport.)
              onToggleFullscreen={toggleAudioFullscreen}
              // The Queue button opens the drawer and shows pressed while it's
              // up. With the edge gesture gone (#125) it — and Cmd+P, which
              // shares its intent via handleToggleQueueCollapsed's fullscreen
              // branch — is the only way in, so it must never be dropped as
              // "a second route" the way it once was (#123).
              showQueue={fsQueueOpen}
              onToggleQueue={toggleFsQueuePin}
              active
            />
          }
        />
      )}

      {/* One right-anchored row: the toast, then the assistant segment as the
          rightmost thing, so nothing moves its Pause (see .notice-corner). */}
      <div className="notice-corner">
        {!showcase && (
          <Toasts
            current={notifications.current}
            onDismiss={notifications.dismiss}
            onAction={notifications.runAction}
            onHold={notifications.hold}
            onOpenList={() => notifications.setListOpen(true)}
          />
        )}
        <AssistantActivityPill
          activity={assistantActivity}
          enabled={controlApiEnabled}
          hidden={showcase || mini.miniMode}
          onOpenLog={() => {
            assistantActivity.dismissFailures();
            openAssistantLog();
          }}
        />
      </div>
      {notifications.listOpen && !mini.miniMode && (
        <NotificationsPanel
          items={notifications.items}
          freshIds={notifications.freshIds}
          onClose={() => notifications.setListOpen(false)}
          onAction={notifications.runAction}
          onRemove={notifications.remove}
          onClearAll={notifications.clearAll}
        />
      )}

      {fileDragOver && (
        <div className="file-drop-overlay" aria-hidden="true">
          <div className="file-drop-overlay-card">
            <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 16V4M12 4l-4 4M12 4l4 4" />
              <path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
            </svg>
            <span>Drop to add to your queue</span>
          </div>
        </div>
      )}

    </div>
    </VideoFrameQueueProvider>
    </TagOpsProvider>
    </TrackLikeStoreContext.Provider>
  );
}

export default App;
