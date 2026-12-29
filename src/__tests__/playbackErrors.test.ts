import { describe, it, expect } from "vitest";
import {
  engineErrorMessage,
  describePlaybackFailure,
  describeLocalPlaybackFailure,
  driveNotConnectedError,
  OFFLINE_PLAYBACK_ERROR,
  UNREACHABLE_PLAYBACK_ERROR,
  PROXY_BLOCKED_PLAYBACK_ERROR,
  FILE_NOT_FOUND_PLAYBACK_ERROR,
  FORMAT_PLAYBACK_ERROR,
  SUBSONIC_FORMAT_PLAYBACK_ERROR,
  LOAD_PLAYBACK_ERROR,
  AUDIO_OUTPUT_PLAYBACK_ERROR,
  isFormatPlaybackError,
  nextPlayIntent,
  shouldAutoSkipFailure,
  MAX_CONSECUTIVE_AUTO_SKIPS,
} from "../playback/playbackErrors";

describe("engineErrorMessage", () => {
  it("names a file mpv can't demux as a format failure", () => {
    expect(engineErrorMessage("unrecognized file format (-17)")).toBe(FORMAT_PLAYBACK_ERROR);
    expect(engineErrorMessage("no audio or video data played")).toBe(FORMAT_PLAYBACK_ERROR);
  });

  it("names both likely causes for a Subsonic stream (a server error body reads as a bad format)", () => {
    expect(engineErrorMessage("unrecognized file format (-17)", "subsonic://music.example.com/abc"))
      .toBe(SUBSONIC_FORMAT_PLAYBACK_ERROR);
    expect(engineErrorMessage("unrecognized file format (-17)", "file:///music/a.flac")).toBe(FORMAT_PLAYBACK_ERROR);
    expect(engineErrorMessage("loading failed (-13)", "subsonic://music.example.com/abc")).toBe(LOAD_PLAYBACK_ERROR);
    expect(isFormatPlaybackError(SUBSONIC_FORMAT_PLAYBACK_ERROR)).toBe(true);
  });

  it("names a load failure as one — the describe* probes then find the real cause", () => {
    expect(engineErrorMessage("loading failed (-13)")).toBe(LOAD_PLAYBACK_ERROR);
  });

  it("names an audio device that won't open", () => {
    expect(engineErrorMessage("audio output initialization failed (-18)")).toBe(AUDIO_OUTPUT_PLAYBACK_ERROR);
  });

  it("keeps an unknown message rather than inventing a cause", () => {
    expect(engineErrorMessage("something new")).toBe("Playback failed: something new");
    expect(engineErrorMessage("")).toBe("Playback failed");
    expect(engineErrorMessage(null)).toBe("Playback failed");
  });

  it("is a format error only for the format message", () => {
    expect(isFormatPlaybackError(FORMAT_PLAYBACK_ERROR)).toBe(true);
    expect(isFormatPlaybackError(LOAD_PLAYBACK_ERROR)).toBe(false);
    expect(isFormatPlaybackError(null)).toBe(false);
  });
});

describe("describePlaybackFailure", () => {
  const base = LOAD_PLAYBACK_ERROR;
  const src = "http://s3.yesstreaming.net:7062/stream";

  it("keeps the base message for local tracks regardless of network state", () => {
    expect(describePlaybackFailure(base, false, { kind: "offline" })).toBe(base);
    expect(describePlaybackFailure(base, false, { kind: "unreachable" })).toBe(base);
    expect(describePlaybackFailure(base, false, { kind: "proxyBlocked", vendor: "Zscaler" })).toBe(base);
    expect(describePlaybackFailure(base, false, { kind: "ok" })).toBe(base);
  });

  it("keeps the base for a source that answered — then the failure is about the content", () => {
    expect(describePlaybackFailure(base, true, { kind: "ok" }, src)).toBe(base);
    expect(describePlaybackFailure(FORMAT_PLAYBACK_ERROR, true, { kind: "ok" }, src)).toBe(FORMAT_PLAYBACK_ERROR);
  });

  it("keeps the base when the probe couldn't classify the answer (an ICY status line)", () => {
    expect(describePlaybackFailure(base, true, { kind: "other" }, src)).toBe(base);
  });

  it("reports offline instead of a load failure for remote tracks with no connection", () => {
    expect(describePlaybackFailure(base, true, { kind: "offline" }, src)).toBe(OFFLINE_PLAYBACK_ERROR);
  });

  it("reports an unreachable source for remote tracks when the host does not answer", () => {
    expect(describePlaybackFailure(base, true, { kind: "unreachable" }, src)).toBe(UNREACHABLE_PLAYBACK_ERROR);
  });

  it("names a firewall or proxy block, generically — the vendor goes to the log, not the sentence", () => {
    expect(describePlaybackFailure(base, true, { kind: "proxyBlocked", vendor: "Zscaler" }, src))
      .toBe(PROXY_BLOCKED_PLAYBACK_ERROR);
    expect(describePlaybackFailure(base, true, { kind: "proxyBlocked", vendor: null }, src))
      .toBe(PROXY_BLOCKED_PLAYBACK_ERROR);
    expect(PROXY_BLOCKED_PLAYBACK_ERROR).not.toMatch(/zscaler/i);
  });

  it("names the HTTP status the source answered with", () => {
    expect(describePlaybackFailure(base, true, { kind: "http", status: 403 }, src))
      .toBe("The source refused the stream (HTTP 403)");
    expect(describePlaybackFailure(base, true, { kind: "http", status: 401 }, src))
      .toBe("The source refused the stream (HTTP 401)");
    expect(describePlaybackFailure(base, true, { kind: "http", status: 404 }, src))
      .toBe("The stream’s address no longer exists (HTTP 404)");
    expect(describePlaybackFailure(base, true, { kind: "http", status: 410 }, src))
      .toBe("The stream’s address no longer exists (HTTP 410)");
    expect(describePlaybackFailure(base, true, { kind: "http", status: 503 }, src))
      .toBe("The source’s server had an error (HTTP 503) — try again later");
  });

  it("names the host for connection failures — never the path or query", () => {
    const subsonic = "https://music.example:4533/rest/stream.view?u=me&t=secret";
    expect(describePlaybackFailure(base, true, { kind: "dns" }, subsonic))
      .toBe("Couldn’t find the server “music.example” — check the address or your connection");
    expect(describePlaybackFailure(base, true, { kind: "timeout" }, src))
      .toBe("The server “s3.yesstreaming.net” didn’t answer — check your connection, or your network may block it");
    expect(describePlaybackFailure(base, true, { kind: "refused" }, src))
      .toBe("The server “s3.yesstreaming.net” refused the connection");
    expect(describePlaybackFailure(base, true, { kind: "tls" }, subsonic))
      .toBe("Couldn’t make a secure connection to the server “music.example”");
  });

  it("never blames the source for an audio-output failure", () => {
    for (const network of [
      { kind: "http", status: 403 },
      { kind: "proxyBlocked", vendor: "Zscaler" },
      { kind: "dns" },
      { kind: "offline" },
    ] as const) {
      expect(describePlaybackFailure(AUDIO_OUTPUT_PLAYBACK_ERROR, true, network, src)).toBe(AUDIO_OUTPUT_PLAYBACK_ERROR);
    }
  });

  it("keeps a format failure unless the network explains it (offline, unreachable, a proxy's page)", () => {
    expect(describePlaybackFailure(FORMAT_PLAYBACK_ERROR, true, { kind: "http", status: 403 }, src)).toBe(FORMAT_PLAYBACK_ERROR);
    expect(describePlaybackFailure(SUBSONIC_FORMAT_PLAYBACK_ERROR, true, { kind: "timeout" }, src))
      .toBe(SUBSONIC_FORMAT_PLAYBACK_ERROR);
    expect(describePlaybackFailure(FORMAT_PLAYBACK_ERROR, true, { kind: "proxyBlocked", vendor: null }, src))
      .toBe(PROXY_BLOCKED_PLAYBACK_ERROR);
    expect(describePlaybackFailure(FORMAT_PLAYBACK_ERROR, true, { kind: "offline" }, src)).toBe(OFFLINE_PLAYBACK_ERROR);
    expect(describePlaybackFailure(FORMAT_PLAYBACK_ERROR, true, { kind: "unreachable" }, src)).toBe(UNREACHABLE_PLAYBACK_ERROR);
  });

  it("goes without a host when the source isn't a URL", () => {
    expect(describePlaybackFailure(base, true, { kind: "refused" }, null)).toBe("The server refused the connection");
    expect(describePlaybackFailure(base, true, { kind: "dns" }, "not a url"))
      .toBe("Couldn’t find the server — check the address or your connection");
  });
});

describe("describeLocalPlaybackFailure", () => {
  const base = LOAD_PLAYBACK_ERROR;

  it("keeps the base message while the file exists on disk", () => {
    expect(describeLocalPlaybackFailure(base, { exists: true, unmountedVolume: null })).toBe(base);
  });

  it("reports a missing file instead of a load failure when the file is gone", () => {
    expect(describeLocalPlaybackFailure(base, { exists: false, unmountedVolume: null })).toBe(FILE_NOT_FOUND_PLAYBACK_ERROR);
  });

  it("names the drive when the file is on one that isn't connected", () => {
    expect(describeLocalPlaybackFailure(base, { exists: false, unmountedVolume: "other" })).toBe(
      driveNotConnectedError("other"),
    );
    expect(driveNotConnectedError("other")).toContain("“other” isn’t connected");
  });
});

describe("nextPlayIntent", () => {
  it("a user play always claims the intent", () => {
    expect(nextPlayIntent(null, "lib:1", "user")).toEqual({ key: "lib:1", source: "user" });
    expect(nextPlayIntent({ key: "lib:1", source: "auto" }, "lib:1", "user"))
      .toEqual({ key: "lib:1", source: "user" });
  });

  it("an auto play claims the intent for a different track (queue advance)", () => {
    expect(nextPlayIntent({ key: "lib:1", source: "user" }, "ext:2", "auto"))
      .toEqual({ key: "ext:2", source: "auto" });
  });

  it("a same-key auto replay inherits a user click (the engine-error fallback must not demote it)", () => {
    const prev = { key: "lib:1", source: "user" as const };
    expect(nextPlayIntent(prev, "lib:1", "auto")).toBe(prev);
  });

  it("claims the intent for an auto play with no standing intent", () => {
    expect(nextPlayIntent(null, "ext:3", "auto")).toEqual({ key: "ext:3", source: "auto" });
  });
});

describe("shouldAutoSkipFailure", () => {
  it("never auto-skips a user-initiated play — the modal is the answer there", () => {
    expect(shouldAutoSkipFailure("user", 0)).toBe(false);
  });

  it("auto-skips an auto-advanced play while the streak is under the cap", () => {
    for (let streak = 0; streak < MAX_CONSECUTIVE_AUTO_SKIPS; streak++) {
      expect(shouldAutoSkipFailure("auto", streak)).toBe(true);
    }
  });

  it("trips the breaker at the cap so a fully dead queue falls back to the modal", () => {
    expect(shouldAutoSkipFailure("auto", MAX_CONSECUTIVE_AUTO_SKIPS)).toBe(false);
    expect(shouldAutoSkipFailure("auto", MAX_CONSECUTIVE_AUTO_SKIPS + 1)).toBe(false);
  });
});
