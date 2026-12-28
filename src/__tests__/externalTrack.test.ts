import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { buildExternalQueueTrack, playableByName } from "../utils/externalTrack";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("buildExternalQueueTrack", () => {
  it("builds a metadata-only queue track with no path", () => {
    const t = buildExternalQueueTrack("Gardenia", "Kyuss");
    expect(t.path).toBeNull();
    expect(t.title).toBe("Gardenia");
    expect(t.artist_name).toBe("Kyuss");
    expect(t.album_title).toBeNull();
    expect(t.duration_secs).toBeNull();
    expect(t.format).toBeNull();
    expect("liked" in t).toBe(false);
    expect(typeof t.key).toBe("string");
    expect(t.key.length).toBeGreaterThan(0);
  });

  it("treats missing/empty artist as null", () => {
    expect(buildExternalQueueTrack("Solo", undefined).artist_name).toBeNull();
    expect(buildExternalQueueTrack("Solo", null).artist_name).toBeNull();
    expect(buildExternalQueueTrack("Solo", "").artist_name).toBeNull();
  });

  it("mints a unique key per call", () => {
    expect(buildExternalQueueTrack("A", "B").key).not.toBe(buildExternalQueueTrack("A", "B").key);
  });
});

describe("playableByName", () => {
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("plays by name when the library lookup fails", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("db locked");
    const { track, inLibrary } = await playableByName("Hunter", "Björk");
    expect(inLibrary).toBe(false);
    expect(track.path).toBeNull();
  });

  it("fails instead when strict, so a saved row can't misreport an owned song", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("db locked");
    await expect(playableByName("Hunter", "Björk", {}, true)).rejects.toThrow(/Hunter.*db locked/);
  });
});
