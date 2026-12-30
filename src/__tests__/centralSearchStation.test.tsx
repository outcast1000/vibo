// A web address in Cmd/Ctrl+K offers "Play this station" as the first row, and
// nothing is asked of any plugin until it is picked.
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import type { Track } from "../types";

const libraryTrack = { id: 1, title: "Song" } as unknown as Track;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({ artists: [], albums: [], tracks: [libraryTrack] })),
}));

import { useCentralSearch } from "../hooks/useCentralSearch";

function mount(onPlayStation?: (url: string) => void) {
  const runProviderSearch = vi.fn();
  const hook = renderHook(() => useCentralSearch({
    onPlayTrack: vi.fn(), onEnqueueTrack: vi.fn(), onCommitSearch: vi.fn(),
    onNavigateToArtist: vi.fn(), onNavigateToAlbum: vi.fn(),
    searchProviders: [{ pluginId: "p", providerId: "s", name: "P" }], runProviderSearch,
    onPlayPluginTrack: vi.fn(), onEnqueuePluginTrack: vi.fn(),
    onOpenPluginAlbum: vi.fn(), onOpenPluginArtist: vi.fn(), onPlayStation,
  }));
  return { ...hook, runProviderSearch };
}

async function type(h: ReturnType<typeof mount>, q: string) {
  act(() => h.result.current.setQuery(q));
  await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
}

afterEach(cleanup);

describe("Play this station", () => {
  it("leads the rows, shifts the plugin rows' indices, and plays only when picked", async () => {
    const onPlayStation = vi.fn();
    const h = mount(onPlayStation);
    await type(h, " https://ice.example/listen.pls ");
    const { items, pluginSections } = h.result.current;
    expect(items.map((i) => i.kind)).toEqual(["play-station", "track", "plugin-run"]);
    expect(pluginSections[0].rows[0].itemIndex).toBe(2);
    expect(onPlayStation).not.toHaveBeenCalled();
    expect(h.runProviderSearch).not.toHaveBeenCalled();
    act(() => h.result.current.handleResultClick(items[0]));
    expect(onPlayStation).toHaveBeenCalledExactlyOnceWith("https://ice.example/listen.pls");
    expect(h.result.current.isOpen).toBe(false);
  });

  it("isn't offered for ordinary text, or when no plugin opens stations", async () => {
    const withPlugin = mount(vi.fn());
    await type(withPlugin, "ice.example radio");
    expect(withPlugin.result.current.items[0].kind).toBe("track");
    const without = mount();
    await type(without, "https://ice.example/live");
    expect(without.result.current.items[0].kind).toBe("track");
  });
});
