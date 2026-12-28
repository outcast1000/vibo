
export const trashLabel = navigator.platform.includes("Mac") ? "Trash" : "Recycle Bin";

const VIDEO_FORMATS = ["mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv"];

// Pull the file extension out of a scheme-prefixed path/URL, ignoring any
// query (`?token=…`) or fragment (`#v=12`) suffix. Returns "" when absent.
function extensionFromPath(path: string): string {
  const clean = path.split(/[?#]/)[0];
  const dot = clean.lastIndexOf(".");
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (dot <= slash) return "";
  return clean.slice(dot + 1).toLowerCase();
}

export function isVideoTrack(track: {
  format: string | null;
  path?: string | null;
  media_type?: string | null;
  /** A plugin track's `kind`, the same answer by another name. */
  kind?: string | null;
}): boolean {
  // The track's own media type answers first (`tracks.media_type`): a server
  // video may have no container a list could recognise.
  const type = track.media_type ?? track.kind;
  if (type === "video") return true;
  if (type === "audio") return false;
  const format = track.format?.toLowerCase() ?? "";
  // Without one, a known format is authoritative — a real audio file with a
  // misleading name must not be treated as video. Only fall back to the path
  // extension when the format is absent too (a path-less plugin entry).
  if (format) return VIDEO_FORMATS.includes(format);
  return track.path ? VIDEO_FORMATS.includes(extensionFromPath(track.path)) : false;
}

/**
 * The video container a resolved URL or path names, or null.
 *
 * Answers one question: "did this track's *resolution* turn out to be a video
 * file?" — for a track whose own URI could not say. A plugin scheme carries no
 * extension (`qbt://<hash>/3`), so such a track reaches the play path classified
 * as audio and a downloaded `.mkv` plays through the `<audio>` element: sound, no
 * picture. The resolver chain patches `format` from this instead (see
 * `useStreamResolution`'s by-URI entry).
 *
 * Deliberately **video containers only**. It exists to add a classification the
 * URI couldn't express, never to restate or overturn one that is already right —
 * returning audio extensions too would start writing `format` on tracks that
 * play correctly today, for no gain.
 */
export function videoContainerFromPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const ext = extensionFromPath(path);
  return VIDEO_FORMATS.includes(ext) ? ext : null;
}

/** A track length: m:ss, or "--:--" when unknown (0 counts as unknown). */
export function formatDuration(secs: number | null | undefined): string {
  if (!secs || !Number.isFinite(secs) || secs < 0) return "--:--";
  return formatMinSec(secs);
}

/** m:ss for any number of seconds, where 0 is a real value ("0:00") — a
 *  counter, a position, a length already known. Rounds down and never goes
 *  below 0:00; a caller that wants another rounding rounds first
 *  (`formatMinSec(Math.round(x))`). The one m:ss formatter — use it rather than
 *  another `Math.floor(s / 60)` copy. */
export function formatMinSec(secs: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(secs) ? secs : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "just now" / "5m ago" / "3h ago" / "12d ago", falling back to the locale
 *  date past 30 days. The one relative-time formatter — three views used to
 *  carry private variants that disagreed about the far tail (one kept "Nd
 *  ago" forever, one switched to a date at 7 days, one at 30 with the time
 *  appended). */
export function formatRelativeTime(unixSecs: number): string {
  const diff = Math.floor(Date.now() / 1000) - unixSecs;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(unixSecs * 1000).toLocaleDateString();
}

/** Locale date + time ("Aug 13, 2026, 5:04 PM"-style) for absolute
 *  timestamps (added-at, play history). */
export function formatDateTime(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) +
    " " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** Human duration at coarse granularity — "2h 5m" / "3m 42s" / "12.3s". For
 *  elapsed and total figures (sync time, collection playtime), where
 *  formatDuration's playback-position mm:ss reads wrong. Replaces three
 *  local variants (two identical, one hours-only). */
export function formatDurationCoarse(secs: number): string {
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const hours = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  const remainSecs = Math.round(secs % 60);
  return `${mins}m ${remainSecs}s`;
}

/** A collection's auto-update interval. "long" is the Edit Collection option
 *  ("15 minutes", "24 hours", "7 days"), "short" follows "Auto-update every"
 *  on the Collections page ("15m", "24h", "7 days"). Whole days past 24 hours
 *  read as days in both. */
export function formatUpdateInterval(mins: number, style: "long" | "short"): string {
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (mins > 1440 && mins % 1440 === 0) return count(mins / 1440, "day");
  if (mins < 60) return style === "short" ? `${mins}m` : count(mins, "minute");
  return style === "short" ? `${mins / 60}h` : count(mins / 60, "hour");
}

export function parseSubsonicUrl(raw: string): { serverUrl: string; username: string; password: string } | null {
  try {
    // Replace subsonic:// with https:// so URL parser can handle it
    const normalized = raw.replace(/^subsonic:\/\//, "https://");
    const url = new URL(normalized);
    const username = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if (!username) return null;
    // Reconstruct server URL without credentials
    url.username = "";
    url.password = "";
    const serverUrl = url.toString().replace(/\/$/, "");
    return { serverUrl, username, password };
  } catch {
    return null;
  }
}

/** The collection's kind as the user knows it. One `jellyfin` kind serves
 *  both Jellyfin and Emby; `serverFlavor` (saved once the server answered)
 *  says which, so an Emby server isn't labelled Jellyfin. A `local` folder on
 *  a network share reads "Network". */
export function collectionKindLabel(kind: string, serverFlavor?: string | null, isNetwork?: boolean): string {
  switch (kind) {
    case "local": return isNetwork ? "Network" : "Local";
    case "subsonic": return "Server";
    case "jellyfin": return serverFlavor === "emby" ? "Emby" : "Jellyfin";
    case "manifest": return "Music source";
    case "seed": return "Test";
    default: return kind;
  }
}

export function shouldScrobble(
  positionSecs: number,
  durationSecs: number | null,
): boolean {
  if (durationSecs == null || durationSecs < 30) return false;
  const threshold = Math.min(durationSecs * 0.5, 240);
  return positionSecs >= threshold;
}

export const stripAccents = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || bytes === 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

