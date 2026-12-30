// Tag suggestions come from whichever plugin answers `track_tags`, through the
// info-type chain (mocked here) — never from one plugin asked by id — and say
// when no plugin provides tags at all (#189).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, cleanup } from "@testing-library/react";
import type { InfoEntity } from "../types/informationTypes";

const fetchInfoValue = vi.fn();
vi.mock("../utils/infoFetchChain", async (orig) => ({
  InfoFetchRequestError: (await orig<typeof import("../utils/infoFetchChain")>()).InfoFetchRequestError,
  fetchInfoValue: (opts: unknown) => fetchInfoValue(opts),
}));

import { InfoFetchRequestError } from "../utils/infoFetchChain";
import { useCommunityTags, useCommunityTagsForTracks } from "../hooks/useCommunityTags";

const invokeInfoFetch = vi.fn();
const ok = (value: unknown) => ({ status: "ok", value });

beforeEach(() => {
  fetchInfoValue.mockReset();
  invokeInfoFetch.mockReset();
});
afterEach(cleanup);

describe("useCommunityTags", () => {
  it("asks the track_tags chain, not a plugin by id, track tags first", async () => {
    fetchInfoValue.mockResolvedValue(ok({ tags: [{ name: "trip-hop" }], artistTags: [{ name: "electronic" }] }));
    const { result } = renderHook(() => useCommunityTags({ title: "Teardrop", artistName: "Massive Attack", invokeInfoFetch }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.tags.map((t) => t.name)).toEqual(["trip-hop", "electronic"]);
    expect(result.current.noProvider).toBe(false);
    const [opts] = fetchInfoValue.mock.calls[0] as [{ typeId: string; entity: InfoEntity; pluginId?: string; cacheErrors?: boolean }];
    expect(opts.typeId).toBe("track_tags");
    expect(opts.pluginId).toBeUndefined();
    // A failed side lookup must not blank the track page's tab for an hour.
    expect(opts.cacheErrors).toBe(false);
    expect(opts.entity).toMatchObject({ kind: "track", name: "Teardrop", artistName: "Massive Attack" });
    // The chain calls the providers; the hook never calls one itself.
    expect(invokeInfoFetch).not.toHaveBeenCalled();
  });

  it("says so when no plugin provides tags", async () => {
    fetchInfoValue.mockRejectedValue(new InfoFetchRequestError(`no providers registered for "track_tags"`));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    error.mockClear();
    const { result } = renderHook(() => useCommunityTags({ title: "Teardrop", artistName: "Massive Attack", invokeInfoFetch }));
    await waitFor(() => expect(result.current.noProvider).toBe(true));
    expect(result.current.tags).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("drops entries without a name instead of crashing on any plugin's value", async () => {
    fetchInfoValue.mockResolvedValue(ok({ tags: ["rock", { name: "  indie " }, { name: 3 }, null], artistTags: "nope" }));
    const { result } = renderHook(() => useCommunityTags({ title: "T", artistName: "A", invokeInfoFetch }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.tags).toEqual([{ name: "indie" }]);
  });

  it("treats a provider that failed as having nothing, not as missing", async () => {
    fetchInfoValue.mockResolvedValue({ status: "error", value: null });
    const { result } = renderHook(() => useCommunityTags({ title: "T", artistName: "A", invokeInfoFetch }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.tags).toEqual([]);
    expect(result.current.noProvider).toBe(false);
  });

  it("asks nothing while disabled or before plugins loaded", async () => {
    const { result, rerender } = renderHook(
      ({ enabled, pluginsLoaded }) => useCommunityTags({ title: "T", artistName: "A", invokeInfoFetch, enabled, pluginsLoaded }),
      { initialProps: { enabled: false, pluginsLoaded: true } },
    );
    expect(result.current).toEqual({ tags: [], loading: false, noProvider: false });
    rerender({ enabled: true, pluginsLoaded: false });
    expect(result.current.loading).toBe(true);
    expect(fetchInfoValue).not.toHaveBeenCalled();
  });
});

describe("useCommunityTagsForTracks", () => {
  it("asks once per artist and ranks the artist tags they share", async () => {
    fetchInfoValue.mockImplementation(async ({ entity }: { entity: InfoEntity }) =>
      ok(entity.artistName === "Portishead"
        ? { tags: [{ name: "x" }], artistTags: [{ name: "trip-hop" }, { name: "bristol" }] }
        : { tags: [{ name: "y" }], artistTags: [{ name: "trip-hop" }] }));
    const tracks = [
      { title: "Roads", artist_name: "Portishead" },
      { title: "Glory Box", artist_name: "Portishead" },
      { title: "Teardrop", artist_name: "Massive Attack" },
    ];
    const { result } = renderHook(() => useCommunityTagsForTracks({ tracks, invokeInfoFetch }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchInfoValue).toHaveBeenCalledTimes(2);
    expect(result.current.tags.map((t) => t.name)[0]).toBe("trip-hop");
    expect(result.current.tags.map((t) => t.name)).not.toContain("x");
    expect(result.current.noProvider).toBe(false);
  });

  it("says so when no plugin provides tags", async () => {
    fetchInfoValue.mockRejectedValue(new InfoFetchRequestError("no providers"));
    const { result } = renderHook(() => useCommunityTagsForTracks({ tracks: [{ title: "T", artist_name: "A" }], invokeInfoFetch }));
    await waitFor(() => expect(result.current.noProvider).toBe(true));
    expect(result.current.tags).toEqual([]);
  });
});
