import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { resolveQueueItems } from "../hooks/useControlApi";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));

const row = (id: number, title: string) => ({ id, title, path: `file:///${id}.mp3` });

describe("resolveQueueItems", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "get_tracks_by_ids") return [row(1, "One"), row(2, "Two")];
      if (cmd === "find_track_by_metadata") return (args as { title: string }).title === "Owned" ? row(3, "Owned") : null;
      return undefined;
    });
  });

  it("keeps the order, prefers the library copy, and says where each entry came from", async () => {
    const r = await resolveQueueItems({ tracks: [{ trackId: 99 }, { title: "Unowned" }, { trackId: 2 }, { title: "Owned" }] });
    expect(r.tracks.map((t) => [t.title, t.path])).toEqual([
      ["Unowned", null], ["Two", "file:///2.mp3"], ["Owned", "file:///3.mp3"],
    ]);
    expect(r).toMatchObject({ external: 1, indices: [1, 2, 3], notFound: 1 });
  });

  it("takes trackIds alone, in request order", async () => {
    const r = await resolveQueueItems({ trackIds: [2, 99, 1] });
    expect(r.tracks.map((t) => t.title)).toEqual(["Two", "One"]);
    expect(r).toMatchObject({ external: 0, indices: [0, 2], notFound: 1 });
  });

  it("refuses both forms, neither, and a list where nothing resolves", async () => {
    await expect(resolveQueueItems({ trackIds: [1], tracks: [{ trackId: 1 }] })).rejects.toThrow(/not both/);
    await expect(resolveQueueItems({})).rejects.toThrow(/is required/);
    await expect(resolveQueueItems({ trackIds: [99] })).rejects.toThrow(/none of the given tracks/);
  });
});
