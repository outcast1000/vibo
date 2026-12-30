// Home's "Continue from …" card: the listening session another of the user's
// devices left, as a plugin hands it over (`api.continuity.onFetch` — the
// Community plugin reads Vibo Community's private `/v1/me/session`). Pure:
// what a valid session is, which answer wins, how it becomes a queue on this
// machine, what the card says and whether it was dismissed. The card is
// components/ContinueCard.tsx, the ask is usePlugins' `fetchContinuitySession`.

import type { Collection, QueueTrack } from "../types";
import type { ContinuitySession } from "../types/plugin";
import { nextQueueKey } from "../queueEntry";

export type { ContinuitySession };

/** How long one plugin may take to hand over its session. */
export const CONTINUITY_TIMEOUT_MS = 10_000;

/** Store key: the last session the user dismissed (`continuitySessionKey`). */
export const CONTINUITY_DISMISSED_KEY = "continuityDismissed";

/** The play context's `source`. */
export const CONTINUITY_SOURCE = "continuity";

type Entry = ContinuitySession["entries"][number];

/** A session as a plugin handed it, if it has the shape the card needs. */
export function isContinuitySession(v: unknown): v is ContinuitySession {
  const s = v as ContinuitySession | null;
  return (
    !!s &&
    typeof s === "object" &&
    typeof s.deviceId === "string" &&
    typeof s.deviceName === "string" &&
    Array.isArray(s.entries) &&
    s.entries.length > 0 &&
    s.entries.every((e) => !!e && typeof e === "object" && typeof e.title === "string" && e.title.trim() !== "") &&
    Number.isInteger(s.index) &&
    s.index >= 0 &&
    s.index < s.entries.length
  );
}

/** The first well-formed answer, the answers being in plugin load order. */
export function pickContinuitySession(answers: unknown[]): ContinuitySession | null {
  for (const a of answers) if (isContinuitySession(a)) return a;
  return null;
}

/** A server collection's address as its `subsonic://` / `jellyfin://` paths
 *  spell it: the url without trailing slashes and without its scheme. The
 *  same expression as the backend's `PATH_EXPR` (db/mod.rs). */
export function serverAddress(url: string): string {
  return url.replace(/\/+$/, "").split("https://").join("").split("http://").join("");
}

/** Which of this machine's server collections each of the session's server
 *  refs names: same kind, same scheme-less address (case ignored — the
 *  Community plugin compares hosts that way). Enabled collections only, since
 *  a disabled one's tracks don't play. Ref → this machine's address. */
export function matchServerRefs(
  servers: ContinuitySession["servers"] | null | undefined,
  collections: Pick<Collection, "kind" | "url" | "enabled">[],
): Map<string, { kind: "subsonic" | "jellyfin"; address: string }> {
  const out = new Map<string, { kind: "subsonic" | "jellyfin"; address: string }>();
  for (const s of servers ?? []) {
    if (!s || typeof s.ref !== "string" || typeof s.address !== "string") continue;
    if (s.kind !== "subsonic" && s.kind !== "jellyfin") continue;
    const want = serverAddress(s.address).toLowerCase();
    const hit = collections.find((c) => c.enabled && c.kind === s.kind && c.url && serverAddress(c.url).toLowerCase() === want);
    if (hit?.url) out.set(s.ref, { kind: s.kind, address: serverAddress(hit.url) });
  }
  return out;
}

/** One of the session's entries as a queue entry: the same server file when
 *  this machine has that server, else metadata-only for the stream resolvers
 *  (the Library resolver finds a library copy by name). */
export function continuityEntryToQueueTrack(
  entry: Entry,
  servers: Map<string, { kind: "subsonic" | "jellyfin"; address: string }>,
): QueueTrack {
  const server = entry.server && typeof entry.server.itemId === "string" && entry.server.itemId !== ""
    ? servers.get(entry.server.ref)
    : undefined;
  const mediaType = entry.mediaType === "video" || entry.mediaType === "audio" ? entry.mediaType : null;
  const duration = typeof entry.durationSecs === "number" && entry.durationSecs > 0 ? entry.durationSecs : null;
  return {
    key: nextQueueKey(),
    path: server && entry.server ? `${server.kind}://${server.address}/${entry.server.itemId}` : null,
    title: entry.title,
    artist_name: entry.artistName || null,
    album_title: entry.albumName || null,
    album_artist_name: entry.albumArtistName || null,
    duration_secs: duration,
    format: null,
    media_type: mediaType,
  };
}

export interface ContinuityPlan {
  tracks: QueueTrack[];
  /** The entry the other device was on. */
  startIndex: number;
  /** Where to start playing it: the paused position, else 0 (a playing
   *  session's position is only as fresh as its last update —
   *  `ContinuitySession` says it is meaningful when paused). Also 0 when the
   *  entry's length is unknown or the position is at its end. */
  seekSecs: number;
  /** How many entries play the very same server file. */
  serverMatched: number;
}

/** The queue to play: every entry, in the session's order, on the entry the
 *  other device was on. */
export function continuityPlan(
  session: ContinuitySession,
  collections: Pick<Collection, "kind" | "url" | "enabled">[],
): ContinuityPlan {
  const servers = matchServerRefs(session.servers, collections);
  const tracks = session.entries.map((e) => continuityEntryToQueueTrack(e, servers));
  const paused = session.state === "paused";
  const pos = Number(session.positionSecs);
  const dur = tracks[session.index].duration_secs;
  let seekSecs = paused && Number.isFinite(pos) && pos > 0 ? pos : 0;
  // A position at (or past) the end would only end the song at once — and
  // with no known length that can't be ruled out, so it plays from the top.
  if (dur == null || seekSecs >= dur - 1) seekSecs = 0;
  return {
    tracks,
    startIndex: session.index,
    seekSecs,
    serverMatched: tracks.filter((t) => t.path != null).length,
  };
}

/** The queue banner's name. */
export function continuityContextName(session: ContinuitySession): string {
  return `Continued from ${session.deviceName}`;
}

/** "Title · Artist" of the entry the other device was on. */
export function continuitySongLine(session: ContinuitySession): string {
  const e = session.entries[session.index];
  return e.artistName ? `${e.title} · ${e.artistName}` : e.title;
}

/** `2:13`, `1:02:03`. */
export function formatClock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** `just now`, `5 min ago`, `3 h ago`, `2 days ago`. */
export function continuityAgo(updatedAt: number, nowSecs: number): string {
  const secs = Math.max(0, nowSecs - updatedAt);
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)} h ago`;
  const days = Math.floor(secs / 86400);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** The card's last line: playing / paused at, and when. */
export function continuitySubtitle(session: ContinuitySession, plan: ContinuityPlan, nowSecs: number): string {
  const parts: string[] = [];
  parts.push(session.state === "paused" ? (plan.seekSecs > 0 ? `Paused at ${formatClock(plan.seekSecs)}` : "Paused") : "Was playing");
  const n = session.entries.length;
  parts.push(`${n} ${n === 1 ? "song" : "songs"}`);
  if (Number.isFinite(session.updatedAt) && session.updatedAt > 0) parts.push(continuityAgo(session.updatedAt, nowSecs));
  return parts.join(" · ");
}

/** What a dismissal remembers: this device's session at this update, so a
 *  newer one shows again. */
export function continuitySessionKey(s: ContinuitySession): string {
  return `${s.deviceId}:${Number.isFinite(s.updatedAt) ? s.updatedAt : 0}`;
}

/** What the card shows: the session, unless the user dismissed this very one. */
export function visibleContinuitySession(
  session: ContinuitySession | null,
  dismissedKey: string | null | undefined,
): ContinuitySession | null {
  if (!session) return null;
  return dismissedKey && dismissedKey === continuitySessionKey(session) ? null : session;
}
