import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { collectionKindLabel } from "../utils";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { audioDir } from "@tauri-apps/api/path";
import type { Collection } from "../types";
import { track as trackTelemetry } from "../telemetry";
import type { GalleryPluginEntry, PluginViewData } from "../types/plugin";
import type { DependencyInfo } from "../hooks/useDependencies";
import { PluginViewRenderer } from "./PluginViewRenderer";
import { MediaServerForm } from "./AddServerModal";
import { computeInitialSelection, computeInstallEntries, filterOnboardingEntries, onboardingPluginRows } from "./firstRunSelection";
import {
  type OnboardingStepId,
  type OnboardingProfile,
  type MusicSource,
  MUSIC_SOURCES,
  MUSIC_SOURCE_CARDS,
  STREAMING_LINK,
  initialMusicSource,
  PROFILE_PRESETS,
  visibleSteps,
  newToolNeeds,
  spotifyConnection,
  type SpotifyConnection,
  stepsForDisplay,
  nextStepId,
  prevStepId,
  joinNames,
} from "./onboardingSteps";
import { resyncStatusText, type ResyncProgressInfo } from "../utils/resyncProgress";
import { userUrlHost } from "../utils/userUrl";
import "./OnboardingWizard.css";

interface ScanActivity extends ResyncProgressInfo {
  collectionId: number;
  collectionName: string;
}

interface OnboardingWizardProps {
  collections: Collection[];
  onCollectionAdded: () => void;
  galleryPlugins: GalleryPluginEntry[];
  /** The running app's version: the plugins step leaves out gallery plugins
   *  that need a newer one. Empty while unknown (nothing is left out). */
  appVersion: string;
  installedPluginIds: Set<string>;
  onFetchGallery: () => Promise<GalleryPluginEntry[]>;
  onInstallPlugin: (entry: GalleryPluginEntry) => Promise<{ ok: boolean; error?: string }>;
  onEnablePlugin: (pluginId: string) => Promise<void>;
  lastfmInstalled: boolean;
  lastfmActive: boolean;
  lastfmPanelData: PluginViewData | undefined;
  onLastfmAction: (actionId: string, data?: unknown) => void;
  deps: DependencyInfo[];
  /** Installs one tool; rejects on failure (the error is also kept on its
   *  Extensions → Tools row). */
  onInstallDep: (name: string) => Promise<string | null>;
  /** Re-probes dependencies against the current plugin set and resolves with
   *  the result — the plugins step reads it to see which tools its install
   *  made necessary. Never rejects (resolves `[]` on failure). */
  onRecheckDeps: () => Promise<DependencyInfo[]>;
  resyncProgress: ScanActivity | null;
  /** Profile preselected on open (stored choice on re-runs, else "normal"). */
  initialProfile: OnboardingProfile;
  /** Marks onboarding complete, persists the chosen profile, and closes the
   *  wizard onto Home — where the shelves the new plugins registered (one per
   *  section of the user's Spotify home) are the first thing to play. */
  onClose: (profile: OnboardingProfile) => void;
  /** Whether the Spotify plugin is installed and running. */
  spotifyActive: boolean;
  /** Start the Spotify plugin's sync, which opens Spotify's sign-in window
   *  when the user isn't signed in. */
  onSpotifySignIn: () => void;
  /** The Spotify plugin's `status` tool answer (shape read by
   *  `spotifyConnection`); rejects when the plugin can't answer. */
  getSpotifyStatus: () => Promise<unknown>;
}

const STEP_TITLES: Record<OnboardingStepId, string> = {
  profile: "Welcome to Vibo",
  music: "Add your music",
  plugins: "Recommended plugins",
  spotify: "Connect Spotify",
  lastfm: "Connect Last.fm",
};

export function OnboardingWizard(props: OnboardingWizardProps) {
  const [stepId, setStepId] = useState<OnboardingStepId>("profile");
  const [profile, setProfile] = useState<OnboardingProfile>(props.initialProfile);
  const [musicSource, setMusicSource] = useState<MusicSource>(() =>
    initialMusicSource(props.collections.map((c) => c.kind)),
  );
  const [busy, setBusy] = useState(false);
  // A step may take over Continue (the plugins step installs what is checked
  // for a profile with no music of its own). The label lives in state so the
  // button re-renders; the work lives in a ref the step refreshes.
  const [continueLabel, setContinueLabel] = useState<string | null>(null);
  const continueRunRef = useRef<(() => Promise<void>) | null>(null);
  // Set once an overriding Continue has finished its work. The next step is
  // picked on a *later* render, once the props reflect what was just
  // installed: the click handler saw the old step list and would walk straight
  // past a Spotify step that only exists once its plugin is running.
  const [advanceAfterWork, setAdvanceAfterWork] = useState(false);
  // The last step's button finishes setup — and on the no-collection path the
  // plugins step can be the last *visible* step until its install lands (the
  // Spotify and Last.fm steps only exist once their plugin does). So finishing
  // can follow the work too, and is decided on the same later render.
  const [finishAfterWork, setFinishAfterWork] = useState(false);
  const { onClose } = props;
  const preset = PROFILE_PRESETS[profile];

  const steps = useMemo(
    () =>
      visibleSteps({
        lastfmInstalled: props.lastfmInstalled,
        spotifyActive: props.spotifyActive,
        profile,
      }),
    [props.lastfmInstalled, props.spotifyActive, profile],
  );
  const displaySteps = stepsForDisplay(steps, stepId);
  const next = nextStepId(stepId, steps);
  const prev = prevStepId(stepId, steps);

  function goTo(id: OnboardingStepId) {
    setContinueLabel(null);
    continueRunRef.current = null;
    setStepId(id);
  }

  // Adjusting state during render (React's documented pattern for state that
  // follows other state), so the move lands in the same commit as the fresh
  // step list. A stale `continueRunRef` is harmless: it only runs while
  // `continueLabel` is set, and that is cleared here.
  if (advanceAfterWork && !busy) {
    setAdvanceAfterWork(false);
    if (next) {
      setContinueLabel(null);
      setStepId(next);
    } else {
      setFinishAfterWork(true);
    }
  }

  // Closing updates App's state, which can't happen during this render.
  useEffect(() => {
    if (finishAfterWork) onClose(profile);
  }, [finishAfterWork, onClose, profile]);

  async function handleContinue() {
    const run = continueLabel ? continueRunRef.current : null;
    if (!run) {
      if (next) goTo(next);
      else onClose(profile);
      return;
    }
    await run();
    setAdvanceAfterWork(true);
  }

  // Escape finishes setup, like "Skip setup" — but never mid-install.
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) onClose(profile);
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [busy, onClose, profile]);

  return (
    <div className="ds-modal-overlay">
      <div className="ds-modal ds-modal--xl onboarding-modal" onClick={(e) => e.stopPropagation()}>
        <div className="onboarding-header">
          <h2 className="ds-modal-title">{STEP_TITLES[stepId]}</h2>
          <div className="onboarding-dots">
            {displaySteps.map((id) => {
              const state =
                id === stepId
                  ? " active"
                  : displaySteps.indexOf(id) < displaySteps.indexOf(stepId)
                    ? " done"
                    : "";
              return <span key={id} className={`onboarding-dot${state}`} title={STEP_TITLES[id]} />;
            })}
          </div>
        </div>

        <div className="onboarding-body">
          {stepId === "profile" && (
            <ProfileStep
              profile={profile}
              musicSource={musicSource}
              onSelectSource={(source) => {
                setProfile("normal");
                setMusicSource(source);
              }}
              onSelectStreaming={() => setProfile("streaming")}
            />
          )}
          {stepId === "music" && (
            <MusicStep
              source={musicSource}
              onSourceChange={setMusicSource}
              collections={props.collections}
              resync={props.resyncProgress}
              onCollectionAdded={props.onCollectionAdded}
            />
          )}
          {stepId === "plugins" && (
            <PluginsStep
              profile={profile}
              entries={props.galleryPlugins}
              appVersion={props.appVersion}
              installedIds={props.installedPluginIds}
              onInstall={props.onInstallPlugin}
              onEnable={props.onEnablePlugin}
              onFetchGallery={props.onFetchGallery}
              deps={props.deps}
              onRecheckDeps={props.onRecheckDeps}
              onInstallDep={props.onInstallDep}
              setBusy={setBusy}
              intro={preset.pluginsDesc}
              onContinueOverride={
                preset.installPluginsOnContinue
                  ? (label, run) => {
                      setContinueLabel(label);
                      continueRunRef.current = run;
                    }
                  : undefined
              }
            />
          )}
          {stepId === "spotify" && (
            <SpotifyStep onSignIn={props.onSpotifySignIn} getStatus={props.getSpotifyStatus} />
          )}
          {stepId === "lastfm" && (
            <LastfmStep
              active={props.lastfmActive}
              panelData={props.lastfmPanelData}
              onAction={props.onLastfmAction}
              onEnable={() => props.onEnablePlugin("lastfm")}
            />
          )}
        </div>

        <div className="onboarding-footer">
          {/* On the last step Skip would just be a second "Start listening" —
              unless that step's button installs first (the no-collection
              plugins step, before the steps its install adds exist). */}
          {next || continueLabel ? (
            <button className="ds-btn ds-btn--ghost" onClick={() => onClose(profile)} disabled={busy}>
              Skip setup
            </button>
          ) : (
            <span />
          )}
          <div className="onboarding-footer-nav">
            {prev && (
              <button className="ds-btn ds-btn--ghost" onClick={() => goTo(prev)} disabled={busy}>
                Back
              </button>
            )}
            <button className="ds-btn ds-btn--primary" onClick={handleContinue} disabled={busy}>
              {continueLabel ?? (next ? "Continue" : "Start listening")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Steps

const MUSIC_SOURCE_ICONS: Record<MusicSource, ReactNode> = {
  folder: (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  ),
  server: (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="8" rx="2" />
      <rect x="2" y="14" width="20" height="8" rx="2" />
      <line x1="6" y1="6" x2="6.01" y2="6" />
      <line x1="6" y1="18" x2="6.01" y2="18" />
    </svg>
  ),
};

export function ProfileStep({
  profile,
  musicSource,
  onSelectSource,
  onSelectStreaming,
}: {
  profile: OnboardingProfile;
  musicSource: MusicSource;
  onSelectSource: (source: MusicSource) => void;
  onSelectStreaming: () => void;
}) {
  const streaming = profile === "streaming";
  return (
    <>
      <p className="onboarding-step-desc">
        Vibo plays the music you own — your folders and your own music server,
        in one library. Let's set things up; it only takes a minute. Where does
        your music live? You can add more sources any time under Collections.
      </p>
      <div className="onboarding-profile-grid">
        {MUSIC_SOURCES.map((id) => {
          const card = MUSIC_SOURCE_CARDS[id];
          const active = !streaming && id === musicSource;
          return (
            <button
              key={id}
              className={`onboarding-profile-card${active ? " active" : ""}`}
              aria-pressed={active}
              onClick={() => onSelectSource(id)}
            >
              <span className="onboarding-profile-icon">{MUSIC_SOURCE_ICONS[id]}</span>
              <span className="onboarding-profile-title">{card.title}</span>
              <span className="onboarding-profile-desc">{card.description}</span>
            </button>
          );
        })}
      </div>
      <div className="onboarding-streaming-choice">
        <button
          className={`onboarding-link${streaming ? " active" : ""}`}
          aria-pressed={streaming}
          onClick={onSelectStreaming}
        >
          {STREAMING_LINK.label}
        </button>
        {streaming && <p className="onboarding-streaming-note">{STREAMING_LINK.selectedNote}</p>}
      </div>
    </>
  );
}

function stripTrailingSlashes(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

export function MusicStep({
  source,
  onSourceChange,
  collections,
  resync,
  onCollectionAdded,
}: {
  /** Which kind of source the step opens on — the card picked on step 1. */
  source: MusicSource;
  /** The "… instead" link switches it (and the step-1 card follows). */
  onSourceChange: (source: MusicSource) => void;
  collections: Collection[];
  resync: ScanActivity | null;
  onCollectionAdded: () => void;
}) {
  const [musicDir, setMusicDir] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<"manifest" | null>(null);
  const [serverFormKey, setServerFormKey] = useState(0);
  const [manifestUrl, setManifestUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    audioDir()
      .then((dir) => setMusicDir(stripTrailingSlashes(dir)))
      .catch((e) => console.error("Failed to resolve OS music directory:", e));
  }, []);

  const musicDirAdded =
    musicDir != null && collections.some((c) => c.path && stripTrailingSlashes(c.path) === musicDir);

  async function addLocal(path: string) {
    const clean = stripTrailingSlashes(path);
    const folderName = clean.split("/").pop() || clean.split("\\").pop() || clean;
    setAdding(true);
    setError(null);
    try {
      await invoke("add_collection", { kind: "local", name: folderName, path: clean });
      trackTelemetry("collection_added", { kind: "local" });
      onCollectionAdded();
    } catch (e) {
      console.error("Failed to add local collection:", e);
      setError(String(e));
    } finally {
      setAdding(false);
    }
  }

  async function handlePickFolder() {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === "string") await addLocal(selected);
    } catch (e) {
      console.error("Failed to open folder picker:", e);
    }
  }

  async function handleAddManifest() {
    const url = manifestUrl.trim();
    if (!url) return;
    setAdding(true);
    setError(null);
    try {
      const name = userUrlHost(url);
      await invoke("add_collection", { kind: "manifest", name, url });
      trackTelemetry("collection_added", { kind: "manifest" });
      setManifestUrl("");
      setExpanded(null);
      onCollectionAdded();
    } catch (e) {
      console.error("Failed to add music source:", e);
      setError(String(e));
    } finally {
      setAdding(false);
    }
  }

  // The server form is open from the start: picking "Server" on step 1 was
  // the "Connect…" click, so asking for it again would be a wasted step. It is
  // remounted empty after each add (the server appears in the list below), so
  // a second Connect can't add the same server twice.
  const serverOption = (
    <div className="onboarding-option">
      <div className="onboarding-option-title">Music server</div>
      <div className="onboarding-option-desc">Navidrome, Subsonic or Jellyfin</div>
      <div className="onboarding-option-body">
        <MediaServerForm
          key={serverFormKey}
          onAdded={() => {
            setServerFormKey((k) => k + 1);
            onCollectionAdded();
          }}
        />
      </div>
    </div>
  );

  const folderOptions = (
    <>
      {musicDir && !musicDirAdded && (
        <div className="onboarding-option">
          <div className="onboarding-option-header">
            <div>
              <div className="onboarding-option-title">Your Music folder</div>
              <div className="onboarding-option-desc">{musicDir}</div>
            </div>
            <button
              className="ds-btn ds-btn--primary ds-btn--sm"
              onClick={() => addLocal(musicDir)}
              disabled={adding}
            >
              Add
            </button>
          </div>
        </div>
      )}
      <div className="onboarding-option">
        <div className="onboarding-option-header">
          <div>
            <div className="onboarding-option-title">A local folder</div>
            <div className="onboarding-option-desc">Scan any folder of audio or video files</div>
          </div>
          <button className="ds-btn ds-btn--secondary ds-btn--sm" onClick={handlePickFolder} disabled={adding}>
            Choose folder…
          </button>
        </div>
      </div>
    </>
  );

  return (
    <>
      <p className="onboarding-step-desc">
        {source === "server"
          ? "Connect your server — its library syncs in the background while you continue."
          : "Add a folder of audio or video files — scanning runs in the background while you continue."}{" "}
        You can add more sources later under Collections.
      </p>
      <div className="onboarding-options">
        {source === "server" ? serverOption : folderOptions}
        <div className="onboarding-option">
          <div className="onboarding-option-header">
            <div>
              <div className="onboarding-option-title">Music source URL</div>
              <div className="onboarding-option-desc">Subscribe to a published music catalog</div>
            </div>
            <button
              className="ds-btn ds-btn--secondary ds-btn--sm"
              onClick={() => setExpanded(expanded === "manifest" ? null : "manifest")}
            >
              {expanded === "manifest" ? "Hide" : "Subscribe…"}
            </button>
          </div>
          {expanded === "manifest" && (
            <div className="onboarding-option-body">
              <div className="modal-field">
                <label>Catalog URL</label>
                <input
                  className="ds-input"
                  type="text"
                  placeholder="https://example.com/manifest.json"
                  value={manifestUrl}
                  onChange={(e) => setManifestUrl(e.target.value)}
                />
              </div>
              <div className="ds-modal-actions">
                <button
                  className="ds-btn ds-btn--primary ds-btn--sm"
                  onClick={handleAddManifest}
                  disabled={adding || !manifestUrl.trim()}
                >
                  {adding ? "Adding…" : "Add source"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      <button
        className="onboarding-link onboarding-source-switch"
        onClick={() => onSourceChange(source === "server" ? "folder" : "server")}
      >
        {source === "server" ? "Add a folder instead" : "Connect a server instead"}
      </button>
      {error && <div className="onboarding-error">{error}</div>}
      {collections.length > 0 && (
        <div className="onboarding-collections">
          {collections.map((c) => (
            <div key={c.id} className="onboarding-collection-row">
              <span className="onboarding-collection-name">{c.name}</span>
              <span className="onboarding-collection-kind">{collectionKindLabel(c.kind, c.server_flavor, c.is_network)}</span>
              <span className="onboarding-collection-status">
                {resync && resync.collectionId === c.id
                  ? resyncStatusText(resync)
                  : "Added ✓"}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function PluginsStep({
  profile,
  entries,
  appVersion,
  installedIds,
  onInstall,
  onEnable,
  onFetchGallery,
  deps,
  onRecheckDeps,
  onInstallDep,
  setBusy,
  intro,
  onContinueOverride,
}: {
  profile: OnboardingProfile;
  entries: GalleryPluginEntry[];
  appVersion: string;
  installedIds: Set<string>;
  onInstall: (entry: GalleryPluginEntry) => Promise<{ ok: boolean; error?: string }>;
  onEnable: (pluginId: string) => Promise<void>;
  onFetchGallery: () => Promise<GalleryPluginEntry[]>;
  deps: DependencyInfo[];
  onRecheckDeps: () => Promise<DependencyInfo[]>;
  onInstallDep: (name: string) => Promise<string | null>;
  setBusy: (busy: boolean) => void;
  intro: string;
  /** When given, Continue installs what is checked (label, work) — or, with
   *  nothing left to install, is plain Continue again (null). */
  onContinueOverride?: (label: string | null, run: () => Promise<void>) => void;
}) {
  // Only stable plugins recommended for this profile are listed. The raw
  // `entries` prop stays in scope so the empty state can still tell "gallery
  // unreachable" (raw empty) from "loaded but nothing to recommend".
  const visibleEntries = onboardingPluginRows(entries, profile, appVersion);
  const moreCount = filterOnboardingEntries(entries, appVersion).length - visibleEntries.length;

  // Recomputed from the current profile on every visit — the step unmounts on
  // navigation, so switching profile and coming back re-seeds the selection.
  const [checked, setChecked] = useState<Set<string>>(() =>
    computeInitialSelection(visibleEntries, installedIds, profile),
  );
  const [installing, setInstalling] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [loadingGallery, setLoadingGallery] = useState(false);
  // The companion tools this install made necessary (`newToolNeeds`), shown
  // under the list: the one being installed, the ones that failed, and the
  // ones Vibo can't install by itself.
  const [tools, setTools] = useState<{ installing: string | null; failed: string[]; manual: string[] }>({
    installing: null,
    failed: [],
    manual: [],
  });
  const touchedRef = useRef(false);

  // The gallery may still be loading when the wizard opens (it's prefetched
  // fire-and-forget). Re-seed the recommended selection once entries arrive,
  // unless the user already interacted with the checkboxes.
  useEffect(() => {
    if (!touchedRef.current) setChecked(computeInitialSelection(visibleEntries, installedIds, profile));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries]);

  async function retryGallery() {
    setLoadingGallery(true);
    try {
      await onFetchGallery();
    } catch (e) {
      console.error("Failed to fetch plugin gallery:", e);
    } finally {
      setLoadingGallery(false);
    }
  }

  function toggle(id: string) {
    touchedRef.current = true;
    setChecked((prev) => {
      const nextSet = new Set(prev);
      if (nextSet.has(id)) nextSet.delete(id);
      else nextSet.add(id);
      return nextSet;
    });
  }

  const toInstall = computeInstallEntries(visibleEntries, checked, installedIds).filter((e) => !done.has(e.id));

  async function handleInstall() {
    if (toInstall.length === 0) return;
    setRunning(true);
    setBusy(true);
    // What was already missing before this click, so only what the new
    // plugins need is installed below.
    const depsBefore = deps;
    try {
      for (const entry of toInstall) {
        setInstalling((prev) => new Set(prev).add(entry.id));
        let ok = false;
        try {
          const res = await onInstall(entry);
          ok = res.ok;
          if (!res.ok) console.error(`Failed to install plugin "${entry.id}":`, res.error);
        } catch (e) {
          console.error(`Failed to install plugin "${entry.id}":`, e);
        }
        if (ok) {
          // Gallery installs land disabled by default — enable so the plugin
          // actually works right after setup.
          try {
            await onEnable(entry.id);
          } catch (e) {
            console.error(`Failed to enable plugin "${entry.id}":`, e);
          }
        }
        setInstalling((prev) => {
          const nextSet = new Set(prev);
          nextSet.delete(entry.id);
          return nextSet;
        });
        if (ok) setDone((prev) => new Set(prev).add(entry.id));
        else setFailed((prev) => new Set(prev).add(entry.id));
      }
      // New plugins may need companion tools (e.g. yt-dlp). They are part of
      // what the user asked for by clicking Install, so the required,
      // verified ones are installed now, one at a time, inside the same busy
      // window — Continue can't slip between them, and a plugin is ready to
      // play when the wizard closes. A plugin never asks on its own (it may
      // only offer its install button in its own view), so skipping this
      // would leave it failing until the user found Extensions → Tools.
      const needs = newToolNeeds(depsBefore, await onRecheckDeps());
      const failedTools: string[] = [];
      for (const name of needs.install) {
        setTools((prev) => ({ ...prev, installing: name }));
        try {
          await onInstallDep(name);
        } catch (e) {
          console.error(`Failed to install companion tool "${name}":`, e);
          failedTools.push(name);
        }
      }
      setTools({ installing: null, failed: failedTools, manual: needs.manual });
    } finally {
      setRunning(false);
      setBusy(false);
    }
  }

  // Every render: the label tracks the checked set, and the ref the wizard
  // calls must hold this render's `handleInstall` (it closes over `toInstall`).
  useEffect(() => {
    onContinueOverride?.(toInstall.length > 0 ? "Install & continue" : null, handleInstall);
  });

  if (entries.length === 0) {
    return (
      <div className="onboarding-empty">
        <span>
          {loadingGallery
            ? "Loading the plugin gallery…"
            : "The plugin gallery isn't available right now. You can install plugins later from Extensions."}
        </span>
        {!loadingGallery && (
          <button className="ds-btn ds-btn--secondary ds-btn--sm" onClick={retryGallery}>
            Retry
          </button>
        )}
      </div>
    );
  }

  // The gallery loaded fine — nothing in it is recommended for this profile.
  if (visibleEntries.length === 0) {
    return (
      <div className="onboarding-empty">
        <span>No recommended plugins right now. You can browse and install plugins later from Extensions.</span>
      </div>
    );
  }

  return (
    <>
      <p className="onboarding-step-desc">{intro}</p>
      <div className="first-run-list">
        {visibleEntries.map((entry) => {
          const isInstalled = installedIds.has(entry.id) || done.has(entry.id);
          const isInstalling = installing.has(entry.id);
          const isFailed = failed.has(entry.id);
          return (
            <label key={entry.id} className={`first-run-row${isInstalled ? " is-installed" : ""}`}>
              <input
                type="checkbox"
                checked={isInstalled ? false : checked.has(entry.id)}
                disabled={isInstalled || running}
                onChange={() => toggle(entry.id)}
              />
              {entry.icon ? (
                <svg
                  className="first-run-icon"
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d={entry.icon} />
                </svg>
              ) : (
                <span className="first-run-icon first-run-icon--placeholder" />
              )}
              <span className="first-run-meta">
                <span className="first-run-name">{entry.name}</span>
                <span className="first-run-desc">{entry.description}</span>
              </span>
              <span className={`first-run-status${isFailed ? " is-failed" : ""}`}>
                {isInstalling ? "Installing…" : isInstalled ? "Installed" : isFailed ? "Failed" : ""}
              </span>
            </label>
          );
        })}
      </div>
      {tools.installing && (
        <p className="onboarding-hint">Installing {tools.installing}, a tool your new plugins need…</p>
      )}
      {(tools.failed.length > 0 || tools.manual.length > 0) && (
        <div className="onboarding-error">
          {tools.failed.length > 0 && (
            <>Couldn't install {joinNames(tools.failed)}. </>
          )}
          {tools.manual.length > 0 && (
            <>
              Your new plugins also need {joinNames(tools.manual)}, which Vibo can't install by itself.{" "}
            </>
          )}
          Until {tools.failed.length + tools.manual.length > 1 ? "they're" : "it's"} installed, the plugins that
          need {tools.failed.length + tools.manual.length > 1 ? "them" : "it"} won't work — you'll find{" "}
          {tools.failed.length + tools.manual.length > 1 ? "them" : "it"} in Extensions → Tools.
        </div>
      )}
      {moreCount > 0 && (
        <p className="onboarding-hint">
          {moreCount} more plugin{moreCount === 1 ? " is" : "s are"} in Extensions whenever you want
          {moreCount === 1 ? " it" : " them"}.
        </p>
      )}
      {/* When Continue installs, a second install button is the same action twice. */}
      {!onContinueOverride && (
        <div className="ds-modal-actions">
          <button
            className="ds-btn ds-btn--primary"
            onClick={handleInstall}
            disabled={running || toInstall.length === 0}
          >
            {running
              ? "Installing…"
              : toInstall.length > 0
                ? `Install ${toInstall.length} plugin${toInstall.length === 1 ? "" : "s"}`
                : "Install"}
          </button>
        </div>
      )}
    </>
  );
}

function LastfmStep({
  active,
  panelData,
  onAction,
  onEnable,
}: {
  active: boolean;
  panelData: PluginViewData | undefined;
  onAction: (actionId: string, data?: unknown) => void;
  onEnable: () => Promise<void>;
}) {
  const [enabling, setEnabling] = useState(false);

  if (!active) {
    return (
      <>
        <p className="onboarding-step-desc">
          Scrobble what you play and import your listening history. The Last.fm
          plugin is installed but not enabled.
        </p>
        <button
          className="ds-btn ds-btn--primary"
          disabled={enabling}
          onClick={async () => {
            setEnabling(true);
            try {
              await onEnable();
            } catch (e) {
              console.error("Failed to enable the Last.fm plugin:", e);
            } finally {
              setEnabling(false);
            }
          }}
        >
          {enabling ? "Enabling…" : "Enable Last.fm"}
        </button>
      </>
    );
  }

  return (
    <>
      <p className="onboarding-step-desc">
        Connect your Last.fm account to scrobble plays, and optionally import
        your scrobble history — the import keeps running in the background.
        Skip this if you don't use Last.fm.
      </p>
      {panelData ? (
        <div className="onboarding-plugin-panel">
          <PluginViewRenderer pluginName="Last.fm" data={panelData} currentTrack={null} onAction={onAction} />
        </div>
      ) : (
        <div className="onboarding-empty">
          <span className="ds-spinner" />
        </div>
      )}
    </>
  );
}

function spotifyReadyText(account: string | null, playlists: number): string {
  const who = account ? `Connected as ${account}` : "Connected";
  if (playlists === 0) return `${who}. Your playlists will appear on Home once they've synced.`;
  return `${who} — ${playlists} playlist${playlists === 1 ? "" : "s"} ready. You'll find them on Home.`;
}

/** How often the Spotify step re-reads the plugin's status while it is open. */
const SPOTIFY_POLL_MS = 1500;

export function SpotifyStep({
  onSignIn,
  getStatus,
}: {
  onSignIn: () => void;
  getStatus: () => Promise<unknown>;
}) {
  const [conn, setConn] = useState<SpotifyConnection>({ state: "unknown" });
  // The last read threw, or answered with a status `spotifyConnection` doesn't
  // know (a plugin build without the `status` tool, or a newer one). `conn`
  // keeps the last state a read did establish; this only says we can't see
  // past it. Kept apart from `unknown`, which means "no read has finished".
  const [unreadable, setUnreadable] = useState(false);

  // Poll, not subscribe: the plugin publishes no event for its sync state, and
  // the step is only ever up for a minute or two. Each read is scheduled after
  // the previous one settles, so a slow status tool can't stack reads up or
  // have an older answer land over a newer one.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Logged once per distinct problem, not once every poll.
    let lastProblem: string | null = null;
    function problem(key: string, ...details: unknown[]) {
      if (key === lastProblem) return;
      lastProblem = key;
      console.error(...details);
    }
    async function read() {
      try {
        const status = await getStatus();
        if (cancelled) return;
        const next = spotifyConnection(status);
        if (next.state === "unknown") {
          problem(`unrecognised:${JSON.stringify(status)}`, "Unrecognised Spotify status:", status);
          setUnreadable(true);
        } else {
          lastProblem = null;
          setUnreadable(false);
          setConn(next);
        }
      } catch (e) {
        if (cancelled) return;
        problem(`error:${e instanceof Error ? e.message : String(e)}`, "Failed to read Spotify status:", e);
        setUnreadable(true);
      }
      if (!cancelled) timer = setTimeout(read, SPOTIFY_POLL_MS);
    }
    read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [getStatus]);

  function signIn() {
    onSignIn();
    // Show the wait at once; the next poll confirms it.
    setConn({ state: "signing-in" });
  }

  // Unreadable matters while the screen promises a further update — no answer
  // yet, or a wait (checking / signing in / loading) only a read can end. An
  // answer that stands on its own (ready, not connected, failed) stays up.
  const lost =
    unreadable &&
    (conn.state === "unknown" || conn.state === "checking" || conn.state === "signing-in" || conn.state === "loading");
  const busy = !lost && (conn.state === "checking" || conn.state === "signing-in" || conn.state === "loading");
  return (
    <>
      <p className="onboarding-step-desc">
        Sign in to Spotify and the playlists and mixes on your Spotify home show
        up in Vibo. Sign-in happens on Spotify's own page in a separate window —
        your password goes to Spotify, never to Vibo.
      </p>
      <div className={`onboarding-connect onboarding-connect--${lost ? "unreadable" : conn.state}`}>
        <div className="onboarding-connect-status">
          {busy && <span className="ds-spinner ds-spinner--sm" />}
          <span>
            {lost
              ? conn.state === "signing-in"
                ? "Sign in in the Spotify window. Vibo can't check whether it worked — continue when you're done."
                : "Couldn't check whether you're signed in — you can still sign in."
              : conn.state === "ready"
              ? spotifyReadyText(conn.account, conn.playlists)
              : conn.state === "checking"
                ? "Checking whether you're already signed in…"
                : conn.state === "signing-in"
                ? "A Spotify window is open. Sign in there, then come back — this updates by itself."
                : conn.state === "loading"
                  ? "Signed in. Loading your playlists…"
                  : conn.state === "failed"
                    ? "Sign-in wasn't finished. Try again, or do it later from the Spotify view."
                    : conn.state === "not-connected"
                      ? conn.signedOut
                        ? "You're not signed in to Spotify yet."
                        : "Not connected yet."
                      : "Checking…"}
          </span>
        </div>
        {conn.state !== "ready" && (
          <button
            className="ds-btn ds-btn--primary"
            onClick={signIn}
            disabled={!lost && (busy || conn.state === "unknown")}
          >
            {conn.state === "failed" ? "Try again" : "Sign in to Spotify"}
          </button>
        )}
      </div>
      <p className="onboarding-hint">
        Don't use Spotify? Skip this step — YouTube and the other sites work
        without an account.
      </p>
    </>
  );
}
