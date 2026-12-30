import { openUrl } from "@tauri-apps/plugin-opener";
import type { QueueTrack } from "../types";

// The web page behind a queue entry (`QueueTrack.page_url`) — today a live
// station's website, named by the plugin that queued it (issue #181). A station
// whose stream a network blocks often still has a site that loads, with a
// player of its own, so every place that shows a station can lead there.

/** Longest page address kept. A real homepage is far shorter; this only stops
 *  a plugin from parking a blob in every saved queue. */
export const PAGE_URL_MAX = 2048;

/**
 * A page address as the host keeps it: an absolute http(s) URL, trimmed, at
 * most `PAGE_URL_MAX` characters — anything else is `undefined`. Applied where
 * a plugin's value enters (`pluginTrackToQueueTrack`) and where a saved queue
 * comes back (`tracksFromManifest`), so no `javascript:` / `file:` link can
 * reach `openUrl` from a plugin or a hand-edited manifest.
 */
export function cleanPageUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const url = raw.trim();
  if (!url || url.length > PAGE_URL_MAX) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
  } catch {
    // Not a URL at all — a relative path, a bare name. Nothing to open.
    return undefined;
  }
  return url;
}

/** `{ page_url }` when the value is a usable http(s) address, else nothing —
 *  so an entry without one carries no key at all. */
export function pageUrlField(raw: unknown): { page_url?: string } {
  const page = cleanPageUrl(raw);
  return page ? { page_url: page } : {};
}

/** The website of a live station, when the entry is one and names it; else null.
 *  Every station surface asks this, so a song that happens to carry a page_url
 *  shows nothing (stations only, owner decision 2026-12-30). */
export function stationWebsite(track: Pick<QueueTrack, "is_live" | "page_url"> | null | undefined): string | null {
  // `is_live === true`, as `isLiveTrack` reads it — not imported, so this
  // module stays a leaf that `queueEntry.ts` can import without a cycle.
  if (track?.is_live !== true) return null;
  return cleanPageUrl(track.page_url) ?? null;
}

/** Open a page in the system browser. Rejections are logged and reported
 *  through `onError` (a notification), never thrown at a menu or a button. */
export function openPageUrl(url: string, onError?: (message: string) => void): void {
  openUrl(url).catch((e) => {
    console.error("Failed to open the station's website:", e);
    onError?.(`Couldn't open the station's website: ${e instanceof Error ? e.message : String(e)}`);
  });
}
