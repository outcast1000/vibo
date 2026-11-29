import { invoke } from "@tauri-apps/api/core";

/**
 * Anonymous usage telemetry.
 *
 * Events go to the self-hosted Umami at stats.viboplr.com through the Rust
 * command `telemetry_track` (src-tauri/src/telemetry.rs), which adds the app
 * version, macOS version, a browser-shaped User-Agent (Umami derives the OS
 * from it) and the per-launch session token. This side adds only what the
 * webview knows: screen size and language. Builds without a baked-in website id
 * (dev, forks) answer Ok and send nothing. Never pass PII (titles, paths, ids
 * that map to a person, free text) — enum-like values and counts only.
 *
 * Consent: telemetry defaults on (opt-out) and is gated by the user's
 * `telemetryEnabled` setting. App.tsx mirrors that setting into this module via
 * `setTelemetryEnabled` on startup and whenever the Settings toggle changes, so
 * individual call sites stay ignorant of the store.
 */

type TelemetryProps = Record<string, string | number>;

// Mirror of the user's `telemetryEnabled` setting (default on / opt-out).
let enabled = true;

export function setTelemetryEnabled(value: boolean): void {
  enabled = value;
  // Rust holds the queue: off must also drop events waiting there for a retry,
  // and refuse any later send, whoever invokes it.
  invoke("telemetry_set_enabled", { enabled: value }).catch((e) => {
    console.error("Failed to mirror the telemetry setting:", e);
  });
}

let warnedOnce = false;

export function track(event: string, props?: TelemetryProps): void {
  if (!enabled) return;
  // Fire-and-forget: telemetry failures — offline, the instance being down, an
  // event Umami dropped as a bot — must never surface to the user or break a
  // flow. But log the FIRST failure once (never per-event): a fully silent catch
  // here once masked a denied capability for a long time.
  const screen = typeof window !== "undefined" ? `${window.screen.width}x${window.screen.height}` : null;
  const language = typeof navigator !== "undefined" ? navigator.language : null;
  invoke("telemetry_track", { name: event, props: props ?? null, screen, language }).catch((e) => {
    if (!warnedOnce) {
      warnedOnce = true;
      console.error("Telemetry send failed (further errors suppressed):", e);
    }
  });
}

/**
 * Bucket a count into a coarse, low-cardinality label. Keeps telemetry
 * anonymous (exact library sizes could be near-identifying) and keeps Umami's
 * event-data breakdowns readable. Used for library size, scan deltas, etc.
 */
export function bucketCount(n: number): string {
  if (n <= 0) return "0";
  if (n < 100) return "1-99";
  if (n < 1000) return "100-999";
  if (n < 10000) return "1k-10k";
  if (n < 50000) return "10k-50k";
  return "50k+";
}

/**
 * Classify a track path into a coarse source type (low-cardinality, no PII).
 * `file://` → "local", `http(s)://` → "web", other schemes pass through by
 * name (subsonic, custom plugin schemes). Used for track_played / error events.
 */
export function sourceClass(path: string | null): string {
  if (!path) return "none";
  const scheme = path.split("://")[0] || "none";
  if (scheme === "file") return "local";
  if (scheme === "http" || scheme === "https") return "web";
  return scheme;
}
