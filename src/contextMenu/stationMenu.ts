import type { MenuItemSpec } from "../nativeMenu";
import type { PluginContextMenuTarget, PluginMenuItem, PluginStationFilter } from "../types/plugin";
import { buildPluginMenuSpecs } from "./pluginMenuGroups";
import { openPageUrl } from "../utils/pageUrl";

// Plugin menu items on a live station (a queue entry with `is_live`). A station
// is not a song, so `track` items never reach it; a plugin that has something
// to do with stations (Live Radio's favorites) targets `station` instead, and
// sees the station's stream URL rather than a title and artist to look up.

/** The station a menu is opened on: what the queue entry or plugin row holds. */
export interface MenuStation {
  title: string;
  url: string | null | undefined;
  imageUrl?: string | null;
}

/** Whether a runtime item's `stationFilter` lets it appear on this station. */
export function stationFilterAllows(filter: PluginStationFilter | undefined, url: string): boolean {
  if (!filter) return true;
  if (Array.isArray(filter.only) && !filter.only.includes(url)) return false;
  if (Array.isArray(filter.except) && filter.except.includes(url)) return false;
  return true;
}

/** The plugin items that belong on this station's menu. */
export function stationMenuItems(items: PluginMenuItem[], url: string): PluginMenuItem[] {
  return items.filter((item) => item.targets.includes("station") && stationFilterAllows(item.stationFilter, url));
}

export function stationPluginTarget(station: MenuStation & { url: string }): PluginContextMenuTarget {
  return {
    kind: "station",
    title: station.title,
    stationUrl: station.url,
    ...(station.imageUrl ? { imageUrl: station.imageUrl } : {}),
  };
}

/**
 * The plugin rows for a station's menu, laid out like every other plugin
 * section (`buildPluginMenuSpecs`). Empty when the station has no URL or no
 * plugin offers anything for it, so a caller can skip its separator.
 */
export function buildStationMenuSpecs(
  items: PluginMenuItem[],
  station: MenuStation,
  dispatch: (pluginId: string, actionId: string, target: PluginContextMenuTarget) => void,
): MenuItemSpec[] {
  const url = station.url?.trim();
  if (!url) return [];
  const matching = stationMenuItems(items, url);
  if (matching.length === 0) return [];
  return buildPluginMenuSpecs(matching, stationPluginTarget({ ...station, url }), dispatch);
}

/** The menu label for a station's website — one wording for the bar's menu
 *  and the queue row's. */
export const STATION_WEBSITE_LABEL = "Visit station website";

/**
 * "Visit station website": the station's own site in the system browser
 * (issue #181). Callers pass `stationWebsite(track)` and add the row only when
 * it isn't null — a station with no page gets no row, never a disabled one.
 * `onError` reports a failure to open (a notification).
 */
export function stationWebsiteSpec(url: string, onError?: (message: string) => void): MenuItemSpec {
  return { kind: "item", text: STATION_WEBSITE_LABEL, action: () => openPageUrl(url, onError) };
}

/** Most stream URLs one filter list keeps (a favorites list, not a directory). */
export const STATION_FILTER_MAX = 1000;

/**
 * A plugin's `stationFilter` as the host keeps it: string URLs only, trimmed,
 * capped; `undefined` when there is nothing to filter by. A list that is
 * present but empty is kept — `only: []` means "on no station".
 */
export function sanitizeStationFilter(raw: unknown): PluginStationFilter | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const clean = (list: unknown): string[] | undefined => {
    if (!Array.isArray(list)) return undefined;
    const urls: string[] = [];
    for (const v of list) {
      if (typeof v !== "string") continue;
      const url = v.trim();
      if (url && !urls.includes(url)) urls.push(url);
      if (urls.length >= STATION_FILTER_MAX) break;
    }
    return urls;
  };
  const { only, except } = raw as { only?: unknown; except?: unknown };
  const filter: PluginStationFilter = {};
  const o = clean(only);
  const e = clean(except);
  if (o) filter.only = o;
  if (e) filter.except = e;
  return o || e ? filter : undefined;
}
