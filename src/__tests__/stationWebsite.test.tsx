// A live station's website (issue #181): the `page_url` a plugin names on a
// queue entry, kept through every conversion and the saved queue, and offered
// only for stations — in the menus (stationMenu.ts), the source panel and both
// playback failure dialogs.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";

const openUrl = vi.fn((_url: string) => Promise.resolve());
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (url: string) => openUrl(url) }));

import { cleanPageUrl, pageUrlField, stationWebsite, openPageUrl, PAGE_URL_MAX } from "../utils/pageUrl";
import { pluginTrackToQueueTrack, trackRowToQueueTrack, trackToQueueEntry, queueEntryToQueueTrack } from "../queueEntry";
import { buildManifest, tracksFromManifest, type Manifest } from "../mainPlaylist";
import { stationWebsiteSpec, STATION_WEBSITE_LABEL } from "../contextMenu/stationMenu";
import PlaybackErrorModal from "../components/PlaybackErrorModal";
import PlaybackFailureModal from "../components/PlaybackFailureModal";
import type { QueueTrack } from "../types";
import type { TrackFailure } from "../playback/trackFailures";

const SITE = "https://www.offradio.gr/";

beforeEach(() => {
  openUrl.mockReset();
  openUrl.mockImplementation(() => Promise.resolve());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("cleanPageUrl", () => {
  it("keeps an absolute http(s) address, trimmed", () => {
    expect(cleanPageUrl(SITE)).toBe(SITE);
    expect(cleanPageUrl("  http://radio.example/live  ")).toBe("http://radio.example/live");
  });

  it("drops anything that isn't an http(s) page", () => {
    for (const raw of ["javascript:alert(1)", "file:///etc/passwd", "viboplr://play?x", "data:text/html,hi",
      "www.offradio.gr", "/relative", "", "   ", "https://", null, undefined, 42, {}]) {
      expect(cleanPageUrl(raw)).toBeUndefined();
    }
  });

  it("drops an address past the length cap", () => {
    expect(cleanPageUrl(`https://a.example/${"x".repeat(PAGE_URL_MAX)}`)).toBeUndefined();
  });

  it("pageUrlField carries no key when there is nothing to keep", () => {
    expect(pageUrlField(SITE)).toEqual({ page_url: SITE });
    expect(pageUrlField("javascript:void 0")).toEqual({});
    expect("page_url" in pageUrlField(undefined)).toBe(false);
  });
});

describe("stationWebsite", () => {
  it("answers for a live station only", () => {
    expect(stationWebsite({ is_live: true, page_url: SITE })).toBe(SITE);
    expect(stationWebsite({ is_live: true })).toBeNull();
    expect(stationWebsite({ page_url: SITE })).toBeNull();
    expect(stationWebsite(null)).toBeNull();
  });

  it("re-checks the address it is handed", () => {
    expect(stationWebsite({ is_live: true, page_url: "javascript:alert(1)" })).toBeNull();
  });
});

describe("page_url through the queue entry conversions", () => {
  const station = { path: "https://s3.yesstreaming.net:7062/stream", title: "Off Radio", is_live: true, page_url: SITE };

  it("a plugin track keeps its page, and loses a bad one", () => {
    expect(pluginTrackToQueueTrack(station).page_url).toBe(SITE);
    const bad = pluginTrackToQueueTrack({ ...station, page_url: "javascript:alert(1)" });
    expect("page_url" in bad).toBe(false);
    expect("page_url" in pluginTrackToQueueTrack({ title: "Song", page_url: null })).toBe(false);
  });

  it("a plugin view row keeps its pageUrl", () => {
    expect(trackRowToQueueTrack({ id: "r1", title: "Off Radio", path: station.path, isLive: true, pageUrl: SITE }).page_url).toBe(SITE);
  });

  it("an m3u-style entry round trip keeps it", () => {
    const entry = trackToQueueEntry(pluginTrackToQueueTrack(station));
    expect(entry.page_url).toBe(SITE);
    expect(queueEntryToQueueTrack(entry).page_url).toBe(SITE);
  });
});

describe("page_url in the saved queue", () => {
  it("survives a save and restore", () => {
    const queue: QueueTrack[] = [pluginTrackToQueueTrack({ path: "https://s3.yesstreaming.net:7062/stream", title: "Off Radio", is_live: true, page_url: SITE })];
    const manifest = buildManifest(queue, null);
    expect(manifest.tracks[0].page_url).toBe(SITE);
    const [back] = tracksFromManifest(JSON.parse(JSON.stringify(manifest)) as Manifest);
    expect(back.page_url).toBe(SITE);
    expect(back.is_live).toBe(true);
  });

  it("writes no field for an entry without one", () => {
    const manifest = buildManifest([pluginTrackToQueueTrack({ title: "Song", path: "file:///a.mp3" })], null);
    expect("page_url" in manifest.tracks[0]).toBe(false);
  });

  it("drops an address a manifest file holds that isn't http(s)", () => {
    const manifest = buildManifest([pluginTrackToQueueTrack({ title: "Off Radio", path: "https://s/x", is_live: true })], null);
    manifest.tracks[0].page_url = "file:///Users/me/secret";
    expect("page_url" in tracksFromManifest(manifest)[0]).toBe(false);
  });
});

describe("Visit station website", () => {
  it("opens the page in the browser", () => {
    const spec = stationWebsiteSpec(SITE);
    expect(spec).toMatchObject({ kind: "item", text: STATION_WEBSITE_LABEL });
    (spec as { action: () => void }).action();
    expect(openUrl).toHaveBeenCalledWith(SITE);
  });

  it("reports a page the browser couldn't open", async () => {
    openUrl.mockImplementation(() => Promise.reject(new Error("no handler")));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    openPageUrl(SITE, onError);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("Couldn't open the station's website: no handler"));
    errors.mockRestore();
  });
});

describe("the failure dialogs", () => {
  const BUTTON = "Open the station's website";

  it("PlaybackErrorModal offers the site only when given, and holds the auto-skip once it is opened", () => {
    vi.useFakeTimers();
    const base = { error: "Your network’s firewall or proxy blocked this stream", trackTitle: "Off Radio", onDismiss: () => {}, onReportProblem: () => {} };
    const { unmount } = render(<PlaybackErrorModal {...base} onSkip={() => {}} />);
    expect(screen.queryByRole("button", { name: BUTTON })).toBeNull();
    unmount();

    const onSkip = vi.fn();
    const onOpenWebsite = vi.fn();
    render(<PlaybackErrorModal {...base} onSkip={onSkip} onOpenWebsite={onOpenWebsite} />);
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    expect(onOpenWebsite).toHaveBeenCalledTimes(1);
    // The user went to the site: the next track must not start over it.
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(onSkip).not.toHaveBeenCalled();
    expect(screen.queryByText(/Skipping to next track/)).toBeNull();
  });

  it("PlaybackFailureModal offers the site next to Try again, only when given", () => {
    const track: QueueTrack = { key: "q:1", path: "https://s/x", title: "Off Radio", artist_name: null, album_title: null, duration_secs: null, format: null, is_live: true, page_url: SITE };
    const failure: TrackFailure = { stage: "playback", summary: "Your network’s firewall or proxy blocked this stream", at: 0, attempts: [] };
    const props = { track, failure, onClose: () => {}, onRetry: () => {}, onReportProblem: () => {} };
    const { unmount } = render(<PlaybackFailureModal {...props} />);
    expect(screen.queryByRole("button", { name: BUTTON })).toBeNull();
    unmount();

    const onOpenWebsite = vi.fn();
    render(<PlaybackFailureModal {...props} onOpenWebsite={onOpenWebsite} />);
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    expect(onOpenWebsite).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
