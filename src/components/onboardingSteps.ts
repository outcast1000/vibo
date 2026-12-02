import type { DependencyInfo } from "../hooks/useDependencies";

/**
 * Canonical step order. Visibility filters this list; it is never reordered.
 *
 * There is no skin picker and no playback step (owner decision, 2026-12-02):
 * both asked for choices before the first song that are one click away later
 * (Extensions → Skins; Settings → Playback and the queue header's
 * auto-continue button), and their defaults are fine. Nor is there a
 * companion-tools step: the plugins step installs the tools the plugins it
 * just installed require (`newToolNeeds`), and what it can't install is
 * named there and left to Extensions → Tools. Don't add any of them back.
 */
export const ONBOARDING_STEP_ORDER = [
  "profile",
  "music",
  "plugins",
  "spotify",
  "lastfm",
] as const;

export type OnboardingStepId = (typeof ONBOARDING_STEP_ORDER)[number];

/**
 * Two ways to use Vibo: with music of your own, or with streaming plugins only.
 *
 * The ids are the gallery's — `index.json` pre-checks plugins per profile by
 * these strings (`profiles: ["streaming"]`), so they are a wire format, not
 * labels. The wizard never shows them: "normal" is reached through the
 * Local folder / Server cards (`MUSIC_SOURCE_CARDS`), "streaming" through the
 * quiet link under them (`STREAMING_LINK`). There used to be four profiles
 * (Local / Video / Streaming / Server); `normalizeProfile` maps a stored
 * legacy id to "normal".
 */
export const ONBOARDING_PROFILES = ["normal", "streaming"] as const;
export type OnboardingProfile = (typeof ONBOARDING_PROFILES)[number];

/** Coerce a persisted value to a known profile; unknown/absent (incl. the
 *  retired "video" / "server") → "normal". */
export function normalizeProfile(value: unknown): OnboardingProfile {
  return ONBOARDING_PROFILES.includes(value as OnboardingProfile)
    ? (value as OnboardingProfile)
    : "normal";
}

/**
 * Where the user's own music lives, picked on the first step. Both cards are
 * the "normal" profile — same steps, same plugin suggestions — and differ only
 * in what the music step opens on (owner decision, 2026-12-02: the app is
 * mostly about playing the user's music, so step 1 asks where it is rather
 * than offering a streaming-only card that over-promised). Not persisted: a
 * re-run reads it off the collections already added (`initialMusicSource`).
 */
export type MusicSource = "folder" | "server";
export const MUSIC_SOURCES: readonly MusicSource[] = ["folder", "server"];

export const MUSIC_SOURCE_CARDS: Record<MusicSource, { title: string; description: string }> = {
  folder: {
    title: "Local folder",
    description: "Music and video files on this computer or a network drive",
  },
  server: {
    title: "Server",
    description: "Your own Navidrome, Subsonic or Jellyfin server",
  },
};

/** Collection kinds that are a music server (the "Server" card). */
const SERVER_COLLECTION_KINDS = new Set(["subsonic", "jellyfin"]);

/** The card a (re-)run preselects: "server" when every collection already
 *  added is a server, otherwise "folder" (incl. a first run, with none). */
export function initialMusicSource(collectionKinds: readonly string[]): MusicSource {
  return collectionKinds.length > 0 && collectionKinds.every((k) => SERVER_COLLECTION_KINDS.has(k))
    ? "server"
    : "folder";
}

/**
 * The streaming-only path, offered as a link under the cards rather than as a
 * card of its own. Name only what the wizard can actually set up, and promise
 * nothing about what will be found: what plays depends on the sources.
 * (`filterOnboardingEntries` drops experimental gallery entries — TIDAL,
 * Soulseek… — from the plugins step outright, so never name those here.)
 */
export const STREAMING_LINK = {
  label: "No music files? Set up streaming plugins instead",
  selectedNote:
    "Vibo will suggest plugins that find music online — what you can play depends on what those sources have. You can add a folder or server any time under Collections.",
};

/**
 * Declarative per-profile wizard knobs. All profile-specific behavior lives
 * here so the whole matrix is visible in one place; step components read
 * PROFILE_PRESETS[profile] instead of switching on the id inline.
 */
export interface ProfilePreset {
  /** The user keeps music of their own. Without it the wizard drops the music
   *  step: a folder picker is the one thing this user came here not to do. */
  hasLocalMusic: boolean;
  /** Intro copy for the plugins step. */
  pluginsDesc: string;
  /** Continue on the plugins step installs what is checked. For a user with
   *  no music of their own the plugins *are* the music, so walking past them
   *  with Continue — the obvious button — left a player with nothing to play. */
  installPluginsOnContinue: boolean;
  /**
   * Home shelves this profile switches on, by id. Applied by `HomeView` via
   * `seedProfileShelfVisibility` — only to shelves the user has never set, so
   * it seeds a default rather than overriding a choice.
   *
   * Ids are literals rather than imports from `useHome`: that module pulls in
   * the store and tauri `invoke`, and this file is the wizard's pure-helper
   * module. `profileShelves.test.ts` pins them against the real descriptor
   * list so a renamed shelf can't rot into a silent no-op here.
   *
   * "normal" must stay empty: it is also the profile of every user who never
   * ran the wizard (`normalizeProfile(undefined)`), so a shelf seeded here
   * would be switched on for all of them.
   */
  profileShelves: string[];
}

export const PROFILE_PRESETS: Record<OnboardingProfile, ProfilePreset> = {
  normal: {
    hasLocalMusic: true,
    pluginsDesc:
      "Plugins add streaming sources, lyrics, artwork, scrobbling and more. Recommended ones are pre-selected — adjust the list and install, or skip for now.",
    installPluginsOnContinue: false,
    profileShelves: [],
  },
  streaming: {
    hasLocalMusic: false,
    pluginsDesc:
      "These plugins are where your music comes from. The ones you need are already selected — Continue installs them. You can add more later from Extensions, or a folder of your own under Collections.",
    installPluginsOnContinue: true,
    // With no library, the library-backed defaults (Made for you, Discover by
    // decade, Forgotten favorites — and the Radio carousel, whose seeds are
    // library tracks) are always empty and hide themselves. Your lists is on
    // for everyone and its liked / most played cards need no library (likes
    // live in the metadata-keyed entity_likes store, history is name-keyed).
    // This one needs none either: an artist card with no library row opens
    // the name-based artist page.
    profileShelves: ["builtin:most-played-artists-30d"],
  },
};

/**
 * Home shelf visibility with this profile's shelves switched on — but only for
 * shelves the user has never set either way. Returns `null` when there is
 * nothing to change, so callers can skip the state update entirely.
 *
 * "Only where unset" is the whole contract. The wizard is re-runnable from
 * Settings, and a profile that re-asserted its shelves on every run would
 * silently undo a shelf the user had deliberately switched off. An absent key
 * means "no opinion yet", which is the only case a default may fill.
 */
export function seedProfileShelfVisibility(
  profile: OnboardingProfile,
  visibility: Record<string, boolean>,
): Record<string, boolean> | null {
  const unset = PROFILE_PRESETS[profile].profileShelves.filter(
    (id) => visibility[id] === undefined,
  );
  if (unset.length === 0) return null;
  const next = { ...visibility };
  for (const id of unset) next[id] = true;
  return next;
}

/** "a", "a and b", "a, b and c" — for naming a handful of binaries in prose. */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export interface OnboardingStepContext {
  /** Whether the Last.fm plugin is installed (any status). */
  lastfmInstalled: boolean;
  /** Whether the Spotify plugin is installed and running — the only state in
   *  which it can open its sign-in window. Absent = false. */
  spotifyActive?: boolean;
  /** The usage profile chosen on the first step. */
  profile: OnboardingProfile;
}

export function visibleSteps(ctx: OnboardingStepContext): OnboardingStepId[] {
  return ONBOARDING_STEP_ORDER.filter((id) => {
    if (id === "music") return PROFILE_PRESETS[ctx.profile].hasLocalMusic;
    if (id === "spotify") return !!ctx.spotifyActive;
    if (id === "lastfm") return ctx.lastfmInstalled;
    return true;
  });
}

/** The Spotify plugin's gallery / manifest id. */
export const SPOTIFY_PLUGIN_ID = "spotify-browse";

/**
 * Where the Spotify sign-in stands, as the wizard's Spotify step shows it.
 * Read off the plugin's own `status` assistant tool — `{ syncStatus,
 * playlistCount, auth?, account? }` — because that is the one read surface
 * the plugin publishes. `syncStatus` is `idle` / `checking` / `waiting-login`
 * / `running` / `done` / `error`; `checking` (a quiet sync's hidden sign-in
 * check, which its first activation runs) and `auth` / `account` are newer
 * than the rest, so an older plugin build simply never sends them. The
 * plugin signs in by syncing: a visible sync opens open.spotify.com in a
 * window and waits there until the user has signed in.
 */
export type SpotifyConnection =
  | { state: "unknown" }
  | { state: "checking" }
  | { state: "not-connected"; signedOut: boolean }
  | { state: "signing-in" }
  | { state: "loading" }
  | { state: "ready"; playlists: number; account: string | null }
  | { state: "failed" };

export function spotifyConnection(status: unknown): SpotifyConnection {
  if (!status || typeof status !== "object") return { state: "unknown" };
  const s = status as { syncStatus?: unknown; playlistCount?: unknown; auth?: unknown; account?: unknown };
  const playlists = typeof s.playlistCount === "number" && s.playlistCount > 0 ? s.playlistCount : 0;
  const signedIn = s.auth === "signed-in";
  const account = signedIn && typeof s.account === "string" && s.account.trim() ? s.account.trim() : null;
  // Synced playlists, or a confirmed session, both mean there is nothing left
  // for this step to ask for.
  const ready = (): SpotifyConnection => ({ state: "ready", playlists, account });
  switch (s.syncStatus) {
    case "checking":
      return { state: "checking" };
    case "waiting-login":
      return { state: "signing-in" };
    case "running":
      return { state: "loading" };
    case "error":
      // A sync that failed after an earlier one landed still has playlists to
      // show; only a run with nothing to show reads as "didn't work".
      return playlists > 0 ? ready() : { state: "failed" };
    case "idle":
    case "done":
      return playlists > 0 || signedIn ? ready() : { state: "not-connected", signedOut: s.auth === "signed-out" };
    default:
      return { state: "unknown" };
  }
}

/**
 * Companion tools Vibo may install without asking again: missing, offered as
 * a managed download, *required* by some plugin, and checksum-verified. An
 * unverified download (`verified: false`) is confirmed by the user every time,
 * so it never goes in here; nor an optional tool ("works better with it" is the
 * user's call) or one with no managed build (it can't be fetched).
 */
export function autoInstallableDeps(deps: DependencyInfo[]): string[] {
  return deps
    .filter(
      (d) =>
        d.status !== "installed" &&
        d.managedAvailable &&
        d.verified &&
        d.pluginConsumers.some((c) => c.required),
    )
    .map((d) => d.name);
}

function requiredMissing(deps: DependencyInfo[]): string[] {
  return deps
    .filter((d) => d.status !== "installed" && d.pluginConsumers.some((c) => c.required))
    .map((d) => d.name);
}

/**
 * What the plugins step's install just made necessary, comparing the tool
 * list before it with the one after (owner decision, 2026-12-02 — this replaced
 * the wizard's Companion tools step). `install`: required tools Vibo installs
 * right there, as part of the user's Install click (`autoInstallableDeps`).
 * `manual`: required tools it can't install by itself (no managed build, or an
 * unverified download), named so the user knows to visit Extensions → Tools.
 *
 * Only tools that *became* required by this install count: a tool an
 * earlier plugin already needed was already flagged (sidebar dot, Tools badge)
 * and wasn't part of what this click asked for. Diffing beats matching the
 * consumer's plugin name against the gallery entry's — those are two
 * spellings of one name, and nothing guarantees they agree.
 */
export function newToolNeeds(
  before: DependencyInfo[],
  after: DependencyInfo[],
): { install: string[]; manual: string[] } {
  const had = new Set(requiredMissing(before));
  const fresh = requiredMissing(after).filter((n) => !had.has(n));
  const auto = new Set(autoInstallableDeps(after));
  return {
    install: fresh.filter((n) => auto.has(n)),
    manual: fresh.filter((n) => !auto.has(n)),
  };
}

/**
 * Steps to render in the progress indicator. If the current step just became
 * invisible (e.g. its dependency finished installing while the user is on
 * it), keep it in place at its canonical position instead of yanking the UI.
 */
export function stepsForDisplay(
  steps: readonly OnboardingStepId[],
  current: OnboardingStepId,
): OnboardingStepId[] {
  if (steps.includes(current)) return [...steps];
  return ONBOARDING_STEP_ORDER.filter((id) => id === current || steps.includes(id));
}

export function nextStepId(
  current: OnboardingStepId,
  steps: readonly OnboardingStepId[],
): OnboardingStepId | null {
  const start = ONBOARDING_STEP_ORDER.indexOf(current);
  for (let i = start + 1; i < ONBOARDING_STEP_ORDER.length; i++) {
    const id = ONBOARDING_STEP_ORDER[i];
    if (steps.includes(id)) return id;
  }
  return null;
}

export function prevStepId(
  current: OnboardingStepId,
  steps: readonly OnboardingStepId[],
): OnboardingStepId | null {
  const start = ONBOARDING_STEP_ORDER.indexOf(current);
  for (let i = start - 1; i >= 0; i--) {
    const id = ONBOARDING_STEP_ORDER[i];
    if (steps.includes(id)) return id;
  }
  return null;
}

export type OnboardingDecision = "show" | "mark-complete" | "none";

/**
 * First-launch decision, evaluated once after restore. Existing profiles are
 * detected by having collections or the legacy pluginRecommendationsShown
 * flag — those are marked complete silently so only fresh profiles see the
 * wizard.
 */
export function onboardingDecision(opts: {
  onboardingComplete: boolean;
  pluginRecommendationsShown: boolean;
  collectionCount: number;
}): OnboardingDecision {
  if (opts.onboardingComplete) return "none";
  if (opts.pluginRecommendationsShown || opts.collectionCount > 0) return "mark-complete";
  return "show";
}
