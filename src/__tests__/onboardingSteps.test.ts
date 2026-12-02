import { describe, it, expect } from "vitest";
import type { DependencyInfo } from "../hooks/useDependencies";
import {
  ONBOARDING_STEP_ORDER,
  visibleSteps,
  newToolNeeds,
  autoInstallableDeps,
  spotifyConnection,
  stepsForDisplay,
  nextStepId,
  prevStepId,
  onboardingDecision,
  normalizeProfile,
  joinNames,
  ONBOARDING_PROFILES,
  PROFILE_PRESETS,
  MUSIC_SOURCES,
  MUSIC_SOURCE_CARDS,
  STREAMING_LINK,
  initialMusicSource,
} from "../components/onboardingSteps";

function dep(overrides: Partial<DependencyInfo> = {}): DependencyInfo {
  return {
    name: "yt-dlp",
    description: "Downloads audio/video",
    status: "notFound",
    internalConsumers: [],
    pluginConsumers: [],
    install: { macos: "brew install yt-dlp", windows: "winget install yt-dlp", linux: "apt install yt-dlp", url: "https://example.com" },
    managedAvailable: true,
    declaredBy: [],
    signedDefinition: true,
    verified: true,
    sourceMismatch: false,
    ...overrides,
  };
}

const consumer = { name: "YouTube", reason: "stream", required: true };

describe("visibleSteps", () => {
  it("shows all steps when Spotify + Last.fm are there", () => {
    expect(
      visibleSteps({ lastfmInstalled: true, spotifyActive: true, profile: "normal" }),
    ).toEqual([...ONBOARDING_STEP_ORDER]);
  });

  it("shows the Spotify step only while the plugin is running", () => {
    // Its sign-in is the plugin's own sync; an inactive plugin can't open it.
    expect(visibleSteps({ lastfmInstalled: false, profile: "streaming" })).not.toContain("spotify");
    expect(
      visibleSteps({ lastfmInstalled: false, spotifyActive: true, profile: "streaming" }),
    ).toContain("spotify");
  });

  it("hides the lastfm step when the plugin is not installed", () => {
    const steps = visibleSteps({ lastfmInstalled: false, profile: "normal" });
    expect(steps).toEqual(["profile", "music", "plugins"]);
  });
});

describe("newToolNeeds", () => {
  const optional = { name: "yt-dlp plugin", reason: "merge", required: false };

  it("installs the required tools the new plugins brought, and names the rest", () => {
    const before = [dep({ name: "yt-dlp", status: "installed", pluginConsumers: [] })];
    const after = [
      dep({ name: "yt-dlp", pluginConsumers: [consumer] }),
      dep({ name: "rqbit", managedAvailable: false, pluginConsumers: [consumer] }),
      dep({ name: "slskd", verified: false, pluginConsumers: [consumer] }),
      dep({ name: "ffmpeg", pluginConsumers: [optional] }),
    ];
    // Optional tools are the user's call; no managed build / unverified → named only.
    expect(newToolNeeds(before, after)).toEqual({ install: ["yt-dlp"], manual: ["rqbit", "slskd"] });
  });

  it("leaves a tool an earlier plugin already needed alone", () => {
    // It was already flagged (sidebar dot, Tools badge) and isn't what this
    // Install click asked for.
    const missing = dep({ name: "yt-dlp", pluginConsumers: [consumer] });
    expect(newToolNeeds([missing], [missing])).toEqual({ install: [], manual: [] });
  });

  it("asks for nothing when the tool is already installed", () => {
    expect(newToolNeeds([], [dep({ status: "installed", pluginConsumers: [consumer] })])).toEqual({
      install: [],
      manual: [],
    });
  });

  it("counts an errored probe as missing", () => {
    expect(newToolNeeds([], [dep({ status: "error", pluginConsumers: [consumer] })]).install).toEqual(["yt-dlp"]);
  });
});

describe("stepsForDisplay", () => {
  it("returns the visible steps when the current step is among them", () => {
    const steps = visibleSteps({ lastfmInstalled: false, profile: "normal" });
    expect(stepsForDisplay(steps, "music")).toEqual(steps);
  });

  it("keeps a now-invisible current step at its canonical position", () => {
    // e.g. the Spotify plugin stopped while the user was on its step
    const steps = visibleSteps({ lastfmInstalled: true, profile: "normal" });
    expect(stepsForDisplay(steps, "spotify")).toEqual(["profile", "music", "plugins", "spotify", "lastfm"]);
  });
});

describe("nextStepId / prevStepId", () => {
  const all = visibleSteps({ lastfmInstalled: true, profile: "normal" });

  it("advances through consecutive steps", () => {
    expect(nextStepId("music", all)).toBe("plugins");
    expect(prevStepId("plugins", all)).toBe("music");
  });

  it("skips invisible steps", () => {
    const steps = visibleSteps({ lastfmInstalled: false, profile: "normal" });
    expect(nextStepId("music", steps)).toBe("plugins");
    expect(nextStepId("plugins", steps)).toBeNull();
    expect(prevStepId("lastfm", steps)).toBe("plugins");
  });

  it("traverses the profile step at the start", () => {
    expect(nextStepId("profile", all)).toBe("music");
    expect(prevStepId("music", all)).toBe("profile");
  });

  it("returns null at the ends", () => {
    expect(nextStepId("lastfm", all)).toBeNull();
    expect(prevStepId("profile", all)).toBeNull();
  });

  it("is robust when the current step is no longer visible", () => {
    // e.g. the Spotify plugin stopped while the user was on its step
    const steps = visibleSteps({ lastfmInstalled: true, profile: "normal" });
    expect(nextStepId("spotify", steps)).toBe("lastfm");
    expect(prevStepId("spotify", steps)).toBe("plugins");
  });
});

describe("onboardingDecision", () => {
  it("does nothing when onboarding is already complete", () => {
    expect(
      onboardingDecision({ onboardingComplete: true, pluginRecommendationsShown: false, collectionCount: 0 }),
    ).toBe("none");
  });

  it("marks existing profiles complete silently (legacy flag)", () => {
    expect(
      onboardingDecision({ onboardingComplete: false, pluginRecommendationsShown: true, collectionCount: 0 }),
    ).toBe("mark-complete");
  });

  it("marks existing profiles complete silently (collections present)", () => {
    expect(
      onboardingDecision({ onboardingComplete: false, pluginRecommendationsShown: false, collectionCount: 2 }),
    ).toBe("mark-complete");
  });

  it("shows the wizard for fresh profiles", () => {
    expect(
      onboardingDecision({ onboardingComplete: false, pluginRecommendationsShown: false, collectionCount: 0 }),
    ).toBe("show");
  });
});

describe("profile step visibility", () => {
  it("goes straight from the question to the plugins for the no-collection profile", () => {
    // No folder picker before the first song.
    const steps = visibleSteps({ lastfmInstalled: true, spotifyActive: true, profile: "streaming" });
    expect(steps).toEqual(["profile", "plugins", "spotify", "lastfm"]);
  });

  it("keeps the music step for the own-music profile", () => {
    const steps = visibleSteps({ lastfmInstalled: false, profile: "normal" });
    expect(steps).toContain("music");
  });

  it("has no skin picker, playback or companion-tools step for any profile", () => {
    // Owner decision, 2026-12-02: the first two are one click away later; the
    // plugins step installs the tools its plugins require.
    for (const id of ["welcome", "playback", "dependencies"]) {
      expect(ONBOARDING_STEP_ORDER as readonly string[]).not.toContain(id);
    }
  });

  it("keeps the lastfm step for both profiles", () => {
    for (const profile of ONBOARDING_PROFILES) {
      expect(visibleSteps({ lastfmInstalled: true, profile })).toContain("lastfm");
    }
  });

  it("still hides lastfm when not installed, regardless of profile", () => {
    const steps = visibleSteps({ lastfmInstalled: false, profile: "streaming" });
    expect(steps).not.toContain("lastfm");
  });
});

describe("normalizeProfile", () => {
  it("passes valid profiles through", () => {
    expect(normalizeProfile("normal")).toBe("normal");
    expect(normalizeProfile("streaming")).toBe("streaming");
  });

  it("folds the retired video and server profiles into own music", () => {
    // Both were "my own music" with a different first suggestion; a re-run of
    // the wizard on such a profile preselects the card that now covers them.
    expect(normalizeProfile("video")).toBe("normal");
    expect(normalizeProfile("server")).toBe("normal");
  });

  it("falls back to normal for unknown or absent values", () => {
    expect(normalizeProfile("dj")).toBe("normal");
    expect(normalizeProfile(undefined)).toBe("normal");
    expect(normalizeProfile(null)).toBe("normal");
    expect(normalizeProfile(42)).toBe("normal");
  });
});

describe("autoInstallableDeps", () => {
  const optional = { name: "yt-dlp plugin", reason: "merge", required: false };

  it("takes missing, managed tools some plugin requires", () => {
    const deps = [
      dep({ name: "yt-dlp", pluginConsumers: [consumer] }),
      dep({ name: "ffmpeg", pluginConsumers: [optional] }),
      dep({ name: "rqbit", managedAvailable: false, pluginConsumers: [consumer] }),
      dep({ name: "helper", status: "installed", pluginConsumers: [consumer] }),
      dep({ name: "other", pluginConsumers: [] }),
    ];
    // Optional tools stay a click away; a tool with no managed build can't be
    // fetched; an installed one needs nothing.
    expect(autoInstallableDeps(deps)).toEqual(["yt-dlp"]);
  });

  it("leaves a tool nothing can verify to its button", () => {
    // Its install is confirmed every time, so the wizard can't take it silently.
    expect(autoInstallableDeps([dep({ name: "rqbit", verified: false, pluginConsumers: [consumer] })])).toEqual([]);
  });

  it("counts an errored probe as missing", () => {
    expect(autoInstallableDeps([dep({ status: "error", pluginConsumers: [consumer] })])).toEqual(["yt-dlp"]);
  });
});

describe("spotifyConnection", () => {
  it("reads the plugin's sync state", () => {
    expect(spotifyConnection({ syncStatus: "checking", playlistCount: 0 })).toEqual({ state: "checking" });
    expect(spotifyConnection({ syncStatus: "waiting-login", playlistCount: 0 })).toEqual({ state: "signing-in" });
    expect(spotifyConnection({ syncStatus: "running", playlistCount: 0 })).toEqual({ state: "loading" });
    expect(spotifyConnection({ syncStatus: "done", playlistCount: 24 })).toEqual({ state: "ready", playlists: 24, account: null });
    expect(spotifyConnection({ syncStatus: "idle", playlistCount: 0 })).toEqual({ state: "not-connected", signedOut: false });
    expect(spotifyConnection({ syncStatus: "error", playlistCount: 0 })).toEqual({ state: "failed" });
  });

  it("uses the sign-in state when the plugin reports it", () => {
    // After the plugin's quiet first-run check: signed out, nothing synced.
    expect(spotifyConnection({ syncStatus: "idle", playlistCount: 0, auth: "signed-out", account: null }))
      .toEqual({ state: "not-connected", signedOut: true });
    // A confirmed session is connected even before any playlist landed.
    expect(spotifyConnection({ syncStatus: "done", playlistCount: 24, auth: "signed-in", account: " Alex " }))
      .toEqual({ state: "ready", playlists: 24, account: "Alex" });
    expect(spotifyConnection({ syncStatus: "idle", playlistCount: 0, auth: "signed-in", account: "Alex" }))
      .toEqual({ state: "ready", playlists: 0, account: "Alex" });
    // An account is only believed alongside signed-in.
    expect(spotifyConnection({ syncStatus: "done", playlistCount: 2, auth: "signed-out", account: "Alex" }))
      .toEqual({ state: "ready", playlists: 2, account: null });
  });

  it("treats playlists already synced as connected, even after a failed refresh", () => {
    expect(spotifyConnection({ syncStatus: "idle", playlistCount: 3 })).toEqual({ state: "ready", playlists: 3, account: null });
    expect(spotifyConnection({ syncStatus: "error", playlistCount: 3 })).toEqual({ state: "ready", playlists: 3, account: null });
  });

  it("says unknown for an answer it can't read", () => {
    expect(spotifyConnection(null)).toEqual({ state: "unknown" });
    expect(spotifyConnection("busy")).toEqual({ state: "unknown" });
    expect(spotifyConnection({ syncStatus: "something-new" })).toEqual({ state: "unknown" });
  });
});

describe("joinNames", () => {
  it("renders one, two, and three names as prose", () => {
    expect(joinNames(["yt-dlp"])).toBe("yt-dlp");
    expect(joinNames(["yt-dlp", "ffmpeg"])).toBe("yt-dlp and ffmpeg");
    expect(joinNames(["a", "b", "c"])).toBe("a, b and c");
  });

  it("renders nothing for an empty list", () => {
    expect(joinNames([])).toBe("");
  });
});

describe("PROFILE_PRESETS", () => {
  it("offers exactly two choices: own music, or none", () => {
    expect([...ONBOARDING_PROFILES]).toEqual(["normal", "streaming"]);
    expect(PROFILE_PRESETS.normal.hasLocalMusic).toBe(true);
    expect(PROFILE_PRESETS.streaming.hasLocalMusic).toBe(false);
  });

  it("does not advertise sources the plugins step filters out", () => {
    // tidal-browse is `stability: experimental`, and filterOnboardingEntries
    // drops experimental entries — so naming TIDAL promised a source that
    // never appeared in the list below it.
    const copy = `${STREAMING_LINK.label} ${STREAMING_LINK.selectedNote}`;
    expect(copy).not.toMatch(/tidal|soulseek/i);
  });

  it("promises nothing specific about what streaming will find", () => {
    // The old "No collection" card named sites and "1000+" of them; what
    // plays depends on the sources, and the copy must say so instead.
    const copy = `${STREAMING_LINK.label} ${STREAMING_LINK.selectedNote}`;
    expect(copy).not.toMatch(/\d{3,}|youtube|soundcloud/i);
    expect(STREAMING_LINK.selectedNote).toMatch(/depends on/);
  });

  it("does the setup work itself only for the no-collection profile", () => {
    // With no local music the plugins are the only route to sound, so
    // Continue installs them; with a library they stay suggestions.
    expect(PROFILE_PRESETS.streaming.installPluginsOnContinue).toBe(true);
    expect(PROFILE_PRESETS.normal.installPluginsOnContinue).toBe(false);
  });
});

describe("music source cards", () => {
  it("asks where the music lives: a local folder or a server", () => {
    expect([...MUSIC_SOURCES]).toEqual(["folder", "server"]);
    expect(MUSIC_SOURCE_CARDS.folder.title).toBe("Local folder");
    expect(MUSIC_SOURCE_CARDS.server.title).toBe("Server");
  });

  it("preselects Server on a re-run only when every collection is a server", () => {
    expect(initialMusicSource([])).toBe("folder");
    expect(initialMusicSource(["local"])).toBe("folder");
    expect(initialMusicSource(["subsonic"])).toBe("server");
    expect(initialMusicSource(["subsonic", "jellyfin"])).toBe("server");
    expect(initialMusicSource(["jellyfin", "local"])).toBe("folder");
    // A catalog subscription isn't a server the user runs.
    expect(initialMusicSource(["manifest"])).toBe("folder");
  });
});
