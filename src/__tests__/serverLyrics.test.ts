import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { fetchServerLyrics, serverLyricsValue } from "../utils/serverLyrics";
import { describePermission, PERMISSION_TABLE } from "../pluginWorker/permissions";

describe("server lyrics", () => {
  beforeEach(() => invoke.mockReset());

  it("names the server and never marks the value as the song's own file", () => {
    const v = serverLyricsValue({ text: "[00:01.00]Hi", kind: "synced", server: "Jellyfin" });
    expect(v).toEqual({ text: "[00:01.00]Hi", kind: "synced", _meta: { providerName: "Your Jellyfin server" } });
    expect(v).not.toHaveProperty("local");
  });

  it("asks the backend with the entity's path and names", async () => {
    invoke.mockResolvedValue({ text: "words", kind: "plain", server: "Subsonic" });
    const v = await fetchServerLyrics({ kind: "track", name: "So What", artistName: "Miles Davis", path: "subsonic://h/1" });
    expect(invoke).toHaveBeenCalledWith("get_server_lyrics", { title: "So What", artistName: "Miles Davis", path: "subsonic://h/1" });
    expect(v?.text).toBe("words");
  });

  it("reads a miss, a failure and a non-track entity as no lyrics", async () => {
    invoke.mockResolvedValueOnce(null);
    expect(await fetchServerLyrics({ kind: "track", name: "X" })).toBeNull();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    invoke.mockRejectedValueOnce(new Error("offline"));
    expect(await fetchServerLyrics({ kind: "track", name: "X" })).toBeNull();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
    expect(await fetchServerLyrics({ kind: "artist", name: "X" })).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});

describe("servers:playstate", () => {
  it("gates reportPlayback and is described as sensitive", () => {
    expect(PERMISSION_TABLE["collections.reportPlayback"]).toBeDefined();
    const d = describePermission("servers:playstate");
    expect(d.sensitive).toBe(true);
    expect(d.label).toMatch(/media servers/);
  });
});
