import { describe, it, expect } from "vitest";
import { describeQueuePick, withRadioPicks } from "../utils/queuePick";
import { buildManifest } from "../mainPlaylist";
import type { QueueTrack } from "../types";

const t = (title: string): QueueTrack => ({
  key: `q:${title}`, path: null, title, artist_name: "A", album_title: null, duration_secs: 1, format: null,
});

describe("queuePick", () => {
  it("describes radio and auto-continue picks in one short line", () => {
    expect(describeQueuePick({ via: "radio", kind: "same_artist" })).toBe("Radio · same artist");
    expect(describeQueuePick({ via: "radio", kind: "shared_tag" })).toBe("Radio · shares a tag");
    expect(describeQueuePick({ via: "auto-continue", kind: "random" })).toBe("Auto-continue · random");
    expect(describeQueuePick({ via: "auto-continue", kind: "plugin", plugin: "Last.fm" })).toBe("Auto-continue · suggested by Last.fm");
    expect(describeQueuePick(undefined)).toBeNull();
  });

  it("labels a station index by index, and leaves tracks without a pick alone", () => {
    const out = withRadioPicks([t("a"), t("b"), t("c")], ["seed", "same_artist"]);
    expect(out.map((x) => x.pick)).toEqual([
      { via: "radio", kind: "seed" },
      { via: "radio", kind: "same_artist" },
      undefined,
    ]);
    expect(withRadioPicks([t("a")], undefined)[0].pick).toBeUndefined();
  });

  it("is never saved with the queue", () => {
    const manifest = buildManifest([{ ...t("a"), pick: { via: "radio", kind: "seed" } }], null);
    expect(JSON.stringify(manifest)).not.toContain("pick");
  });
});
