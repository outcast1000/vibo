import { describe, expect, it } from "vitest";
import {
  continuityAgo,
  continuityContextName,
  continuityPlan,
  continuitySessionKey,
  continuitySongLine,
  continuitySubtitle,
  isContinuitySession,
  matchServerRefs,
  pickContinuitySession,
  serverAddress,
  visibleContinuitySession,
  type ContinuitySession,
} from "../utils/continuity";

function session(over: Partial<ContinuitySession> = {}): ContinuitySession {
  return {
    deviceId: "phone",
    deviceName: "Pixel 8",
    state: "paused",
    positionSecs: 83,
    index: 1,
    queueIndex: 11,
    queueLength: 40,
    updatedAt: 1_000_000,
    servers: [{ ref: "s1", kind: "subsonic", address: "Music.Example.com:4533/navi" }],
    entries: [
      { title: "Teardrop", artistName: "Massive Attack", albumName: "Mezzanine", durationSecs: 330 },
      { title: "Angel", artistName: "Massive Attack", albumName: "Mezzanine", albumArtistName: null, durationSecs: 379, server: { ref: "s1", itemId: "abc" } },
      { title: "Clip", artistName: null, albumName: null, durationSecs: null, mediaType: "video", server: { ref: "s9", itemId: "zz" } },
    ],
    ...over,
  };
}

const subsonic = { kind: "subsonic", url: "https://music.example.com:4533/navi/", enabled: true };

describe("continuity sessions", () => {
  it("accepts a well-formed session and refuses broken ones", () => {
    expect(isContinuitySession(session())).toBe(true);
    expect(isContinuitySession(null)).toBe(false);
    expect(isContinuitySession(session({ entries: [] }))).toBe(false);
    expect(isContinuitySession(session({ index: 3 }))).toBe(false);
    expect(isContinuitySession(session({ index: -1 }))).toBe(false);
    expect(isContinuitySession({ ...session(), deviceName: 5 })).toBe(false);
    expect(isContinuitySession(session({ entries: [{ title: " " } as ContinuitySession["entries"][number]], index: 0 }))).toBe(false);
  });

  it("takes the first well-formed answer, in plugin order", () => {
    const a = session({ deviceId: "a" });
    const b = session({ deviceId: "b", updatedAt: 9_999_999 });
    expect(pickContinuitySession([null, { nope: 1 }, a, b])?.deviceId).toBe("a");
    expect(pickContinuitySession([null, undefined])).toBeNull();
  });

  it("spells a server address the way PATH_EXPR does", () => {
    expect(serverAddress("https://music.example.com/")).toBe("music.example.com");
    expect(serverAddress("http://10.0.0.2:4533//")).toBe("10.0.0.2:4533");
    expect(serverAddress("https://h.example/sub/path")).toBe("h.example/sub/path");
  });

  it("matches a server ref to this machine's collection by kind and address, case ignored", () => {
    const m = matchServerRefs(session().servers, [subsonic]);
    expect(m.get("s1")).toEqual({ kind: "subsonic", address: "music.example.com:4533/navi" });
    // Another kind, a disabled collection or another host: no match.
    expect(matchServerRefs(session().servers, [{ ...subsonic, kind: "jellyfin" }]).size).toBe(0);
    expect(matchServerRefs(session().servers, [{ ...subsonic, enabled: false }]).size).toBe(0);
    expect(matchServerRefs(session().servers, [{ ...subsonic, url: "https://other.example.com:4533/navi" }]).size).toBe(0);
    expect(matchServerRefs(undefined, [subsonic]).size).toBe(0);
  });

  it("builds the queue: server entries play the same file, the rest by name", () => {
    const plan = continuityPlan(session(), [subsonic, { kind: "local", url: null, enabled: true }]);
    expect(plan.tracks.map((t) => t.path)).toEqual([null, "subsonic://music.example.com:4533/navi/abc", null]);
    expect(plan.tracks[1]).toMatchObject({ title: "Angel", artist_name: "Massive Attack", album_title: "Mezzanine", duration_secs: 379, format: null });
    expect(plan.tracks[2]).toMatchObject({ media_type: "video", duration_secs: null, artist_name: null });
    expect(new Set(plan.tracks.map((t) => t.key)).size).toBe(3);
    expect(plan.startIndex).toBe(1);
    expect(plan.serverMatched).toBe(1);
  });

  it("no matching collection → metadata-only", () => {
    const plan = continuityPlan(session(), []);
    expect(plan.tracks.every((t) => t.path === null)).toBe(true);
    expect(plan.serverMatched).toBe(0);
  });

  it("a paused session plays from its position; a playing one from the top", () => {
    expect(continuityPlan(session(), []).seekSecs).toBe(83);
    expect(continuityPlan(session({ state: "playing" }), []).seekSecs).toBe(0);
    // A position at the end would end the song at once.
    expect(continuityPlan(session({ positionSecs: 379 }), []).seekSecs).toBe(0);
    // No known length: a position past the end can't be ruled out.
    expect(continuityPlan(session({ index: 2 }), []).seekSecs).toBe(0);
    expect(continuityPlan(session({ positionSecs: Number.NaN }), []).seekSecs).toBe(0);
  });

  it("names the song, the device and when", () => {
    const s = session();
    expect(continuitySongLine(s)).toBe("Angel · Massive Attack");
    expect(continuitySongLine(session({ index: 2 }))).toBe("Clip");
    expect(continuityContextName(s)).toBe("Continued from Pixel 8");
    expect(continuitySubtitle(s, continuityPlan(s, []), 1_000_000 + 300)).toBe("Paused at 1:23 · 3 songs · 5 min ago");
    const playing = session({ state: "playing" });
    expect(continuitySubtitle(playing, continuityPlan(playing, []), 1_000_000 + 7200)).toBe("Was playing · 3 songs · 2 h ago");
    expect(continuityAgo(100, 110)).toBe("just now");
    expect(continuityAgo(0, 86_400 * 3)).toBe("3 days ago");
    expect(continuityAgo(0, 86_400)).toBe("1 day ago");
  });

  it("a dismissal hides that session until a newer one arrives", () => {
    const s = session();
    const key = continuitySessionKey(s);
    expect(key).toBe("phone:1000000");
    expect(visibleContinuitySession(s, key)).toBeNull();
    expect(visibleContinuitySession(session({ updatedAt: 1_000_060 }), key)).not.toBeNull();
    expect(visibleContinuitySession(session({ deviceId: "tablet" }), key)).not.toBeNull();
    expect(visibleContinuitySession(s, null)).toBe(s);
    expect(visibleContinuitySession(null, key)).toBeNull();
  });
});
