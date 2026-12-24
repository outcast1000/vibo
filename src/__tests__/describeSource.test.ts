// describeSource is what both the source panel and the player bars' right-click
// menu read for Open Containing Folder / Open on X — one answer for both.
import { describe, expect, it } from "vitest";
import { describeSource } from "../components/SourceIndicator";
import type { QueueTrack, ResolvedSource } from "../types";

const track = (path: string | null): QueueTrack => ({
  key: "q:1", path, title: "Song", artist_name: "Artist", album_title: null, duration_secs: 200, format: null,
});

describe("describeSource", () => {
  it("a local file has a folder and no page", () => {
    const s = describeSource(track("file:///music/a.flac"), null);
    expect(s.displayPath).toBe("/music/a.flac");
    expect(s.externalUrl).toBeNull();
  });

  it("a plugin source that reported a web page is opened on that plugin", () => {
    const resolved: ResolvedSource = {
      name: "yt-dlp", url: "https://cdn.example/stream", sourceUrl: "https://www.youtube.com/watch?v=x", id: null,
      effectiveSource: { kind: "plugin", pluginId: "ytdlp" },
    };
    const s = describeSource(track(null), resolved);
    expect(s.displayPath).toBeNull();
    expect(s.externalUrl).toBe("https://www.youtube.com/watch?v=x");
    expect(s.externalLabel).toBe("Open on yt-dlp");
  });

  it("a plugin source that played a local file offers its folder", () => {
    const resolved: ResolvedSource = {
      name: "Soulseek", url: "asset://x", sourceUrl: "file:///dl/b.mp3", id: null,
      effectiveSource: { kind: "plugin", pluginId: "soulseek" },
    };
    const s = describeSource(track(null), resolved);
    expect(s.displayPath).toBe("/dl/b.mp3");
    expect(s.externalUrl).toBeNull();
  });
});
