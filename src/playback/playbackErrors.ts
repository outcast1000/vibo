// Playback failure message resolution.
//
// The mpv engine reports a failure as an `engine-error` carrying libmpv's own
// text ("loading failed", "unrecognized file format", …). Those name what the
// demuxer saw, not why: "loading failed" is as likely a dead connection or a
// file that was moved as a broken one. `engineErrorMessage` turns the engine's
// text into a sentence, and the describe* helpers then probe the real cause —
// the network for a remote track, the disk for a local one — so the error the
// user sees names the actual problem.

import { invoke } from "@tauri-apps/api/core";
import { mediaServerOf } from "../queueEntry";

/** The backend's `probe_stream_source` answer (`stream_probe.rs`): what the
 *  source's network said when asked again. `ok` / `other` say nothing about
 *  the cause, so the engine's own diagnosis stands. */
export type StreamProbe =
  | { kind: "ok" }
  | { kind: "proxyBlocked"; vendor: string | null }
  | { kind: "http"; status: number }
  | { kind: "dns" }
  | { kind: "timeout" }
  | { kind: "refused" }
  | { kind: "tls" }
  | { kind: "unreachable" }
  | { kind: "other" };

/** A remote failure's cause: the machine is offline, or what the probe found. */
export type NetworkStatus = { kind: "offline" } | StreamProbe;

export const OFFLINE_PLAYBACK_ERROR =
  "No internet connection — this track streams from the network";
export const UNREACHABLE_PLAYBACK_ERROR =
  "The streaming source could not be reached — check your connection";
// A firewall or proxy between this machine and the source refused it (its own
// block page, or a 407). Generic on purpose (owner decision, issue #176): the
// proxy's name and the port go to the log, not the sentence.
export const PROXY_BLOCKED_PLAYBACK_ERROR =
  "Your network’s firewall or proxy blocked this stream — it may play on another network";
export const FILE_NOT_FOUND_PLAYBACK_ERROR =
  "File not found — it may have been moved or deleted";
export const FORMAT_PLAYBACK_ERROR = "This file’s format can’t be played";
// A media server (Subsonic, Jellyfin) answers a failed stream with an error body, which mpv
// also reports as an unrecognized format — most often the song's id is gone
// because the server rescanned and gave its songs new ids.
export const SUBSONIC_FORMAT_PLAYBACK_ERROR =
  "The server sent no playable audio — the track may no longer be on the server (resync the collection), or its format can’t be played";
export const LOAD_PLAYBACK_ERROR = "The track couldn’t be opened";
// The output device wouldn't open (mpv's AO init failed). Seen on macOS after
// the outputs changed under a running app (a dock, a USB/Bluetooth headset
// reconnecting): other apps played and a fresh process opened the same device,
// so the sentence names the two things that do help.
export const AUDIO_OUTPUT_PLAYBACK_ERROR =
  "Couldn’t open the audio output device — choose another output in your sound settings, or quit and reopen Vibo";
/** How long an audio-output failure waits before its one replay of the same
 *  source — long enough for an output that is switching over to settle. */
export const AUDIO_OUTPUT_RETRY_DELAY_MS = 1500;

/** The engine's error text says the audio output couldn't be opened. */
export function isAudioOutputFailure(message: string | null | undefined): boolean {
  return (message ?? "").toLowerCase().includes("audio output");
}
// libmpv could not be loaded on this machine, so nothing can play. Settings →
// Playback explains it and offers a replacement copy.
export const ENGINE_UNAVAILABLE_ERROR =
  "The playback engine couldn’t start on this machine — see Settings → Playback";
export const VIDEO_UNAVAILABLE_ERROR = "Video playback isn’t available on this system";
// A resolver answered with something that is neither a file nor an http(s) URL
// — the engine has no way to open it.
export const UNPLAYABLE_SOURCE_ERROR = "This track’s source can’t be played";

/** A user-facing sentence for the engine's own error text. `path` is the
 *  track's own URI (a media-server format failure gets its own sentence). */
export function engineErrorMessage(message: string | null | undefined, path?: string | null): string {
  const text = (message ?? "").toLowerCase();
  if (text.includes("unrecognized file format") || text.includes("no audio or video data")) {
    return mediaServerOf(path) ? SUBSONIC_FORMAT_PLAYBACK_ERROR : FORMAT_PLAYBACK_ERROR;
  }
  if (isAudioOutputFailure(text)) return AUDIO_OUTPUT_PLAYBACK_ERROR;
  if (text.includes("loading failed")) return LOAD_PLAYBACK_ERROR;
  return message?.trim() ? `Playback failed: ${message.trim()}` : "Playback failed";
}

// Format failures, as opposed to network or missing-file ones — the split the
// `playback_error` telemetry reports as `reason`. Keyed off the resolved
// message: network/missing-file causes resolve to their own messages first.
export function isFormatPlaybackError(error: string | null | undefined): boolean {
  return error === FORMAT_PLAYBACK_ERROR || error === SUBSONIC_FORMAT_PLAYBACK_ERROR;
}

/** The host a source URL names, for a sentence ("the server “x”"). */
function sourceHost(src: string | null | undefined): string | null {
  if (!src) return null;
  try {
    return new URL(src).hostname || null;
  } catch {
    return null; // Not a URL: the sentence goes without a host.
  }
}

/** The sentence for an HTTP error the source (or a server in front of it)
 *  answered with. A 403 is the source's refusal, not a firewall's: Icecast
 *  sends one when a station is full, and a proxy that blocks names itself
 *  (`proxyBlocked`). */
export function httpPlaybackError(status: number): string {
  if (status === 404 || status === 410) return `The stream’s address no longer exists (HTTP ${status})`;
  if (status >= 500) return `The source’s server had an error (HTTP ${status}) — try again later`;
  return `The source refused the stream (HTTP ${status})`;
}

// Pick the user-facing message for a remote track's failure: the network probe
// outranks the engine's diagnosis, since a stream that can't be reached — or
// that a proxy refused — is reported as a load failure too. `src` is the URL
// the engine was given; it names the host in the sentence.
//
// Only a diagnosis the network could explain is replaced. An audio-output
// failure is about this machine's device, never the source. A format failure
// means the source answered with something: only offline / unreachable (as
// before) or a proxy's own page (a "caution" interstitial is a 200 HTML page,
// which mpv reads as a bad format) outrank it — a 403 from a later re-request
// of a one-shot URL does not.
export function describePlaybackFailure(
  base: string,
  isRemote: boolean,
  network: NetworkStatus,
  src?: string | null,
): string {
  if (!isRemote) return base;
  if (base === AUDIO_OUTPUT_PLAYBACK_ERROR) return base;
  if (isFormatPlaybackError(base)) {
    if (network.kind === "offline") return OFFLINE_PLAYBACK_ERROR;
    if (network.kind === "unreachable") return UNREACHABLE_PLAYBACK_ERROR;
    if (network.kind === "proxyBlocked") return PROXY_BLOCKED_PLAYBACK_ERROR;
    return base;
  }
  const host = sourceHost(src);
  const server = host ? `the server “${host}”` : "the server";
  const Server = host ? `The server “${host}”` : "The server";
  switch (network.kind) {
    case "offline":
      return OFFLINE_PLAYBACK_ERROR;
    case "proxyBlocked":
      return PROXY_BLOCKED_PLAYBACK_ERROR;
    case "http":
      return httpPlaybackError(network.status);
    case "dns":
      return `Couldn’t find ${server} — check the address or your connection`;
    case "timeout":
      return `${Server} didn’t answer — check your connection, or your network may block it`;
    case "refused":
      return `${Server} refused the connection`;
    case "tls":
      return `Couldn’t make a secure connection to ${server}`;
    case "unreachable":
      return UNREACHABLE_PLAYBACK_ERROR;
    case "ok":
    case "other":
      return base;
  }
}

/** A file on a drive or network share that isn't mounted. Same wording as the
 *  backend's `local_file_status::not_connected_message` (collection resync). */
export function driveNotConnectedError(volume: string): string {
  return `The drive “${volume}” isn’t connected — connect it and try again`;
}

/** The backend's `local_file_status` answer. */
export interface LocalFileStatus {
  exists: boolean;
  /** The drive / share the file lives on, when it isn't connected. */
  unmountedVolume: string | null;
  /** Vibo knows the share and can ask macOS to mount it (`connect_drive`). */
  canConnect?: boolean;
}

// Local-track counterpart of describePlaybackFailure: `base` is kept while the
// file is still on disk (then the failure really is about the content); a
// missing file overrides it, since the engine reports it as a load failure —
// and a drive that isn't connected says so, rather than "moved or deleted".
export function describeLocalPlaybackFailure(base: string, status: LocalFileStatus): string {
  if (status.exists) return base;
  if (status.unmountedVolume) return driveNotConnectedError(status.unmountedVolume);
  return FILE_NOT_FOUND_PLAYBACK_ERROR;
}

// ——— Failure surfacing: modal vs auto-skip ———
//
// A playback failure used to stop the music behind the error modal's 15s
// countdown no matter who started the track. The split now: a track the USER
// clicked keeps the modal (they acted and are watching — silence needs a reason
// on screen), while a track the QUEUE advanced to is skipped immediately, with
// a toast plus the queue row's persistent failure note carrying the information.

// Whose track a play attempt is FOR, as opposed to who issued the call.
export type PlayIntent = { key: string; source: "user" | "auto" };

// handlePlay's `source` alone can't answer "did the user ask for this track":
// the engine-error retry replays the SAME track as "auto" (deliberately, so
// it can't reset the quality ladder it just advanced), which would make a
// user-clicked track whose retries all fail look auto-initiated and get
// silently skipped. Rule: a "user" play always claims the intent; an "auto"
// play claims it only for a DIFFERENT track (a queue advance) — a same-key
// "auto" replay inherits the standing intent.
export function nextPlayIntent(
  prev: PlayIntent | null,
  trackKey: string,
  source: "user" | "auto",
): PlayIntent {
  if (source === "user" || prev?.key !== trackKey) return { key: trackKey, source };
  return prev;
}

// Circuit breaker: after this many consecutive auto-skipped failures the modal
// (with its slower 15s countdown) takes over. Without a cap, a fully dead queue
// in repeat-all would churn through the resolver chain forever. The streak
// resets on any explicit user play and whenever a track produces real playback
// progress.
export const MAX_CONSECUTIVE_AUTO_SKIPS = 3;

export function shouldAutoSkipFailure(
  intent: "user" | "auto",
  consecutiveAutoSkips: number,
): boolean {
  return intent === "auto" && consecutiveAutoSkips < MAX_CONSECUTIVE_AUTO_SKIPS;
}

// Find out why a failing http(s) source failed. `navigator.onLine === false`
// is trusted as offline; otherwise the backend asks the source once more
// (`probe_stream_source`), where — unlike a webview `no-cors` fetch, whose
// answer is opaque — the status and headers can be read, so a proxy's block
// page or a 404 is told apart from a healthy source. Non-http sources never
// probe and report "ok".
export async function probeStreamFailure(src: string | null): Promise<NetworkStatus> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { kind: "offline" };
  if (!src || !/^https?:\/\//i.test(src)) return { kind: "ok" };
  try {
    const answer = await invoke<StreamProbe | null>("probe_stream_source", { url: src });
    // A backend without the command (an older build behind a mock) answers
    // nothing: that says nothing about the cause.
    return answer && typeof answer.kind === "string" ? answer : { kind: "other" };
  } catch (e) {
    console.error("Network probe failed for playback source:", e);
    return { kind: "other" };
  }
}
