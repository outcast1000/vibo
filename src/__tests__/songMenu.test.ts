import { describe, it, expect, vi } from "vitest";
import { buildSongMenuSpecs, type SongMenuDeps } from "../contextMenu/songMenu";
import type { MenuItemSpec } from "../nativeMenu";
import type { PluginMenuItem } from "../types/plugin";
import type { QueueTrack } from "../types";

const song = (extra: Partial<QueueTrack> = {}): QueueTrack => ({
  key: "k", path: null, title: "One", artist_name: "Air", album_title: null, duration_secs: null, format: null, ...extra,
});
const item = (extra: Partial<PluginMenuItem>): PluginMenuItem =>
  ({ pluginId: "p", pluginName: "P", id: "x", label: "X", targets: ["track"], ...extra }) as PluginMenuItem;
const deps = (extra: Partial<SongMenuDeps> = {}): SongMenuDeps => ({
  rating: 0, like: vi.fn(), dislike: vi.fn(), startRadio: vi.fn(), playAlbum: vi.fn(),
  lyricsProviders: [], getLyrics: vi.fn(), menuItems: [], dispatch: vi.fn(), ...extra,
});
const labels = (specs: MenuItemSpec[]) => specs.map((s) => (s.kind === "separator" ? "-" : s.text));

describe("buildSongMenuSpecs", () => {
  it("offers the host rows, the album only when there is one", () => {
    expect(labels(buildSongMenuSpecs(song(), deps()))).toEqual(["Rating", "Start radio from this track", "Get lyrics"]);
    const d = deps();
    const specs = buildSongMenuSpecs(song({ album_title: "Moon Safari" }), d);
    const album = specs.find((s) => s.kind === "item" && s.text === "Play Full Album");
    if (album?.kind === "item") album.action();
    expect(d.playAlbum).toHaveBeenCalledWith("Moon Safari");
  });

  it("puts the source rows before the plugins' and the plain plugin rows last", () => {
    const specs = buildSongMenuSpecs(song(), deps({
      sourceSpecs: [{ kind: "item", text: "Open Containing Folder", action: () => {} }],
      menuItems: [item({ id: "plain", label: "Plain" }), item({ id: "artist", label: "Artist only", targets: ["artist"] })],
    }));
    expect(labels(specs)).toEqual(["Rating", "Start radio from this track", "Get lyrics", "Open Containing Folder", "-", expect.stringContaining("Plain")]);
  });

  it("offers the playing copy's download as a flat row when no plugin downloads", () => {
    const d = deps({ download: { source: "Subsonic", run: vi.fn() } });
    const specs = buildSongMenuSpecs(song(), d);
    expect(labels(specs)).toEqual(["Rating", "Start radio from this track", "Get lyrics", "Download (Subsonic)"]);
    const row = specs[3];
    if (row.kind === "item") row.action();
    expect(d.download!.run).toHaveBeenCalled();
  });

  it("joins the plugins' downloads under one row, the playing copy first", () => {
    const d = deps({
      download: { source: "yt-dlp", run: vi.fn() },
      sourceSpecs: [{ kind: "item", text: "Open Containing Folder", action: () => {} }],
      menuItems: [
        item({ pluginId: "ytdlp", pluginName: "yt-dlp", id: "dl", label: "Download", action: "download" }),
        item({ pluginId: "slsk", pluginName: "Soulseek", id: "dl", label: "Download", action: "download" }),
      ],
    });
    const specs = buildSongMenuSpecs(song(), d);
    expect(labels(specs)).toEqual(["Rating", "Start radio from this track", "Get lyrics", "Open Containing Folder", "Download"]);
    const row = specs[4];
    expect(row.kind).toBe("submenu");
    if (row.kind !== "submenu") return;
    expect(labels(row.items)).toEqual(["This copy (yt-dlp)", "Soulseek", "yt-dlp"]);
    const first = row.items[0];
    if (first.kind === "item") first.action();
    expect(d.download!.run).toHaveBeenCalled();
    const plugin = row.items[2];
    if (plugin.kind === "item") plugin.action();
    expect(d.dispatch).toHaveBeenCalledWith("ytdlp", "dl", expect.anything());
  });

  it("leaves the plugins' downloads as they were without a playing copy to download", () => {
    const specs = buildSongMenuSpecs(song(), deps({
      menuItems: [item({ pluginId: "ytdlp", pluginName: "yt-dlp", id: "dl", label: "Download", action: "download" })],
    }));
    expect(labels(specs)).toEqual(["Rating", "Start radio from this track", "Get lyrics", "Download (yt-dlp)"]);
  });
});
