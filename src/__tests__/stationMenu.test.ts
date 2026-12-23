import { describe, it, expect, vi } from "vitest";
import { buildStationMenuSpecs, sanitizeStationFilter, stationFilterAllows, stationMenuItems, STATION_FILTER_MAX } from "../contextMenu/stationMenu";
import type { PluginMenuItem } from "../types/plugin";

// Plugin menu items on a live station: only `station` items, filtered by the
// stream URL, so a plugin can offer Add / Remove as two items.

const URL_A = "https://ice.example/a";
const URL_B = "https://ice.example/b";

const item = (over: Partial<PluginMenuItem>): PluginMenuItem => ({
  pluginId: "live-radio", pluginName: "Live Radio", id: "x", label: "X", targets: ["station"], ...over,
});

describe("stationFilterAllows", () => {
  it("allows every station without a filter", () => {
    expect(stationFilterAllows(undefined, URL_A)).toBe(true);
  });
  it("only: just those stations; except: all but those", () => {
    expect(stationFilterAllows({ only: [URL_A] }, URL_A)).toBe(true);
    expect(stationFilterAllows({ only: [URL_A] }, URL_B)).toBe(false);
    expect(stationFilterAllows({ only: [] }, URL_A)).toBe(false);
    expect(stationFilterAllows({ except: [URL_A] }, URL_A)).toBe(false);
    expect(stationFilterAllows({ except: [URL_A] }, URL_B)).toBe(true);
  });
});

describe("stationMenuItems", () => {
  it("keeps station items that pass their filter and never track items", () => {
    const add = item({ id: "add", stationFilter: { except: [URL_A] } });
    const remove = item({ id: "remove", stationFilter: { only: [URL_A] } });
    const song = item({ id: "song", targets: ["track"] });
    expect(stationMenuItems([add, remove, song], URL_A).map((i) => i.id)).toEqual(["remove"]);
    expect(stationMenuItems([add, remove, song], URL_B).map((i) => i.id)).toEqual(["add"]);
  });
});

describe("buildStationMenuSpecs", () => {
  it("is empty for a station with no URL", () => {
    expect(buildStationMenuSpecs([item({})], { title: "S", url: null }, vi.fn())).toEqual([]);
    expect(buildStationMenuSpecs([item({})], { title: "S", url: "  " }, vi.fn())).toEqual([]);
  });
  it("hands the plugin the station, not a song", () => {
    const dispatch = vi.fn();
    const specs = buildStationMenuSpecs([item({ id: "add", label: "Add to favorites" })], { title: "Groove", url: ` ${URL_A} ` }, dispatch);
    expect(specs).toHaveLength(1);
    const spec = specs[0];
    if (spec.kind !== "item") throw new Error("expected an item");
    expect(spec.text).toBe("Live Radio: Add to favorites");
    spec.action();
    expect(dispatch).toHaveBeenCalledWith("live-radio", "add", { kind: "station", title: "Groove", stationUrl: URL_A });
  });
});

describe("sanitizeStationFilter", () => {
  it("drops what isn't a filter", () => {
    expect(sanitizeStationFilter(undefined)).toBeUndefined();
    expect(sanitizeStationFilter("x")).toBeUndefined();
    expect(sanitizeStationFilter({})).toBeUndefined();
    expect(sanitizeStationFilter({ only: "x" })).toBeUndefined();
  });
  it("keeps string URLs, trimmed and de-duplicated, and an empty list as given", () => {
    expect(sanitizeStationFilter({ only: [` ${URL_A} `, URL_A, 3, "", null] })).toEqual({ only: [URL_A] });
    expect(sanitizeStationFilter({ only: [] })).toEqual({ only: [] });
    expect(sanitizeStationFilter({ except: [URL_B] })).toEqual({ except: [URL_B] });
  });
  it("caps a list", () => {
    const many = Array.from({ length: STATION_FILTER_MAX + 50 }, (_, i) => `https://s/${i}`);
    expect(sanitizeStationFilter({ except: many })?.except).toHaveLength(STATION_FILTER_MAX);
  });
});
