import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { createLibraryStreamResolver } from "../streamResolvers";

describe("createLibraryStreamResolver", () => {
  const LOCAL = { path: "file:///music/Fire Spirit.mp3", format: "mp3" };
  const SUBSONIC = { path: "subsonic://navidrome.example/42", format: "mp3" };

  function mockLibrary(matches: Array<{ path: string; format: string | null }>, fileOnDisk = true) {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "find_tracks_by_metadata") return Promise.resolve(matches);
      if (cmd === "file_exists") return Promise.resolve(fileOnDisk);
      return Promise.reject(new Error(`unexpected command: ${cmd}`));
    });
  }

  beforeEach(() => {
    invoke.mockReset();
  });

  it("prefers the local copy and attributes it with a file:// sourceUrl", async () => {
    // The prefix is load-bearing: effectiveLocalPath and the queue-thumb
    // localPath derivation both key on it — a bare path reads as remote.
    mockLibrary([LOCAL, SUBSONIC]);
    const result = await createLibraryStreamResolver().resolve("Fire Spirit", "The Gun Club", null, null);
    expect(result).toMatchObject({ url: LOCAL.path, sourceUrl: LOCAL.path, format: "mp3", video: false });
  });

  it("falls through a local row whose file is gone to the network copy", async () => {
    mockLibrary([LOCAL, SUBSONIC], false);
    const result = await createLibraryStreamResolver().resolve("Fire Spirit", "The Gun Club", null, null);
    expect(result).toMatchObject({ url: SUBSONIC.path, sourceUrl: SUBSONIC.path });
  });

  it("returns null when the only copy's file is gone", async () => {
    mockLibrary([LOCAL], false);
    expect(await createLibraryStreamResolver().resolve("Fire Spirit", "The Gun Club", null, null)).toBeNull();
  });

  it("returns null when nothing matches", async () => {
    mockLibrary([]);
    expect(await createLibraryStreamResolver().resolve("Skeletons", "The Sound", null, null)).toBeNull();
  });

  it("strips remaster suffixes from the lookup, not the answer", async () => {
    mockLibrary([LOCAL]);
    await createLibraryStreamResolver().resolve("Fire Spirit - 2011 Remaster", "The Gun Club", "Fire Of Love - Remastered", null);
    expect(invoke).toHaveBeenCalledWith("find_tracks_by_metadata", {
      title: "Fire Spirit",
      artistName: "The Gun Club",
      albumName: "Fire Of Love",
      loose: true,
    });
  });

  it("reports the matched copy's media kind so the chain can reclassify", async () => {
    mockLibrary([{ path: "file:///music/Concert.mkv", format: "mkv" }]);
    const result = await createLibraryStreamResolver().resolve("Concert", "Band", null, null);
    expect(result).toMatchObject({ video: true, format: "mkv" });
  });

  describe("preferVideo (the prefer-video pass)", () => {
    const LOCAL_VIDEO = { path: "file:///music/Fire Spirit.mkv", format: "mkv" };

    it("picks the video copy even when an audio copy is preferred by source order", async () => {
      // Without the hint the walk answers with the first copy — the audio one —
      // which the video-only pass would reject, and the user's own music-video
      // file would never be reached.
      mockLibrary([LOCAL, SUBSONIC, LOCAL_VIDEO]);
      const result = await createLibraryStreamResolver().resolve("Fire Spirit", "The Gun Club", null, null, { preferVideo: true });
      expect(result).toMatchObject({ url: LOCAL_VIDEO.path, video: true, format: "mkv" });
    });

    it("answers null when no video copy exists, so the pass falls through", async () => {
      mockLibrary([LOCAL, SUBSONIC]);
      expect(
        await createLibraryStreamResolver().resolve("Fire Spirit", "The Gun Club", null, null, { preferVideo: true }),
      ).toBeNull();
    });

    it("still verifies a local video copy exists on disk", async () => {
      mockLibrary([LOCAL_VIDEO], false);
      expect(
        await createLibraryStreamResolver().resolve("Fire Spirit", "The Gun Club", null, null, { preferVideo: true }),
      ).toBeNull();
    });
  });
});

describe("library resolver lookup names", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue([]);
  });

  const lookupArgs = () => invoke.mock.calls.find(([cmd]) => cmd === "find_tracks_by_metadata")?.[1];

  it("asks without edition tags, through the shared rule", async () => {
    await createLibraryStreamResolver().resolve("Song Title - 2011 Remaster", "Artist", "Abbey Road (Remastered)", null);
    expect(lookupArgs()).toMatchObject({ title: "Song Title", albumName: "Abbey Road", loose: true });
  });

  it("keeps a tag that names a different recording", async () => {
    await createLibraryStreamResolver().resolve("Song - Live / 2007 Remaster", "Artist", null, null);
    expect(lookupArgs()).toMatchObject({ title: "Song - Live / 2007 Remaster", albumName: null });
  });
});
