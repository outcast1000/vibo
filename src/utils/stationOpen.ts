/**
 * Opening a radio station that was found outside Vibo: a `viboplr://station`
 * link, a `.pls` / `.m3u` file, an address pasted into Cmd/Ctrl+K. The host
 * only checks the address and owns the queue; which station it is (name, logo,
 * what a remote `.pls` points at, which entries are mirrors) is answered by a
 * plugin through `api.playback.onOpenStation`.
 *
 * Addresses are untrusted — any page can fire the link — so only http(s) ones
 * of a sane length get further, and names are cut to plain single-line text.
 */
import type { PluginTrack, StationAddress } from "../types/plugin";

const MAX_URL = 2048;
const MAX_NAME = 200;
/** Stations one open may queue. */
export const MAX_OPENED_STATIONS = 50;

/** How long the plugin may take. Long, because it can be waiting for the user
 *  to answer a permission prompt; a newer open replaces it meanwhile. */
export const STATION_OPEN_TIMEOUT_MS = 120_000;

/** The normalized address, or null when it isn't an http(s) one. */
export function stationUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!/^https?:\/\//i.test(text) || text.length > MAX_URL || /\s/.test(text)) return null;
  try {
    return new URL(text).hostname ? text : null;
  } catch {
    return null; // Not a URL: the answer, not a failure.
  }
}

export function stationName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex -- control characters are what is being removed
  const text = raw.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, MAX_NAME).trim();
  return text || null;
}

/** The entries with a usable address, cleaned. */
export function stationAddresses(entries: ReadonlyArray<{ url: unknown; name?: unknown }>): StationAddress[] {
  return entries.flatMap((e) => {
    const url = stationUrl(e.url);
    return url ? [{ url, name: stationName(e.name) }] : [];
  });
}

/** A plugin's answer as playable stations: http(s) entries with a title, always
 *  live — the host's live rules must hold whatever the plugin set. */
export function openedStations(answer: unknown): PluginTrack[] {
  if (!Array.isArray(answer)) return [];
  return (answer as Array<PluginTrack | null>).flatMap((t) => {
    const path = stationUrl(t?.path);
    if (!t || !path) return [];
    return [{ ...t, path, title: stationName(t.title) ?? path, is_live: true }];
  }).slice(0, MAX_OPENED_STATIONS);
}
