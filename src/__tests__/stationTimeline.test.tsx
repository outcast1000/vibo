import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import {
  TITLE_GRACE_SECS, TIMELINE_SECS, entrySpan, followStation, hearSeconds as hearSecondsAt, hearTitle, heardBetween,
  openTimeline, setStationTitle, useStationTimeline, withdrawTitle, type StationTimeline as Timeline,
} from "../utils/stationTimeline";
import { StationTimeline, StationTimelineBubble, describeHeard } from "../components/StationTimeline";
import { SeekLadder } from "../components/SeekSurface";
import { setPlaybackPosition } from "../playback/positionStore";
import { resetStreamVerdicts, setStreamVerdict } from "../utils/streamVerdicts";
import { resetStationLibrary } from "../utils/stationLibrary";
import { TrackLikeStore } from "../utils/trackLikeStore";
import { TrackLikeStoreContext } from "../contexts/TrackLikeContext";
import { trackLikeKey } from "../likeKeys";
import { invoke } from "@tauri-apps/api/core";
import type { ReactNode } from "react";

const invokeMock = vi.mocked(invoke);
beforeEach(() => {
  resetStationLibrary();
  invokeMock.mockReset();
  // Not in the library unless a test says so.
  invokeMock.mockResolvedValue(null);
});
afterEach(cleanup);

const T0 = 1_700_000_000_000;
const STATION = "Groove Station";
const title = (t: Timeline, text: string, now = T0) => hearTitle(t, text, STATION, now);
const hearSeconds = (t: Timeline, secs: number, now = T0) => hearSecondsAt(t, secs, now);
const texts = (t: Timeline) => t.entries.map((e) => e.text);

describe("the timeline", () => {
  it("gives each title a block as long as it was heard", () => {
    let t = title(openTimeline(T0), "Air - One");
    t = hearSeconds(t, 200);
    t = title(t, "Moby - Two", T0 + 200_000);
    t = hearSeconds(t, 40);
    expect(t.entries.map((e) => [e.text, e.from, e.to])).toEqual([["Air - One", 0, 200], ["Moby - Two", 200, 240]]);
    expect(t.entries[1].song).toEqual({ artistName: "Moby", title: "Two" });
    expect(t.entries[1].startedAt).toBe(T0 + 200_000);
  });

  it("continues the block when the same title comes back", () => {
    const t = hearSeconds(title(openTimeline(T0), "Air - One"), 50);
    expect(title(t, "Air - One")).toBe(t);
  });

  it("drops a title that only flickered between two reports of one song", () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 50);
    t = title(t, "Advert");
    t = title(t, "Air - One");
    expect(texts(t)).toEqual(["Air - One"]);
    t = hearSeconds(t, 5);
    expect(t.entries[0].to).toBe(55);
  });

  it("starts the first block at tune-in, unless the title came late", () => {
    const soon = title(hearSeconds(openTimeline(T0), TITLE_GRACE_SECS, T0 + 30_000), "Air - One", T0 + 30_000);
    expect(soon.entries[0]).toMatchObject({ from: 0, startedAt: T0 });
    // Cued long before it was played, then paused before the first title: the
    // block still starts when the first sound was heard.
    const HOUR = 3_600_000;
    let cued = hearSeconds(openTimeline(T0), 2, T0 + HOUR);
    cued = title(hearSeconds(cued, 3, T0 + 2 * HOUR), "Air - One", T0 + 2 * HOUR);
    expect(cued.entries[0].startedAt).toBe(T0 + HOUR - 2000);
    const late = title(hearSeconds(openTimeline(T0), 100), "Air - One", T0 + 100_000);
    expect(late.entries[0]).toMatchObject({ from: 100, startedAt: T0 + 100_000 });
  });

  it("stops a block while the station names nothing, and leaves the break blank", () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 180);
    t = hearSeconds(withdrawTitle(t), 300);
    expect(t.entries[0].to).toBe(180);
    t = hearSeconds(title(t, "Moby - Two"), 10);
    expect(t.entries.map((e) => [e.from, e.to])).toEqual([[0, 180], [480, 490]]);
    // The same song after a long break is a new play of it.
    t = hearSeconds(withdrawTitle(t), 300);
    expect(texts(title(t, "Moby - Two"))).toEqual(["Air - One", "Moby - Two", "Moby - Two"]);
  });

  it("bridges the blank a reconnect leaves", () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 50);
    t = title(hearSeconds(withdrawTitle(t), 4), "Air - One");
    expect(t.entries).toHaveLength(1);
    expect(hearSeconds(t, 6).entries[0].to).toBe(60);
  });

  it("marks text that isn't a song", () => {
    expect(title(openTimeline(T0), "The Morning Show").entries[0].song).toBeNull();
  });

  it("forgets what slid off the left, and cuts what is sliding", () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 100);
    t = hearSeconds(title(t, "Moby - Two"), TIMELINE_SECS - 50);
    expect(entrySpan(t.entries[0], t.heard)).toEqual({ left: 0, width: 50 / TIMELINE_SECS });
    t = hearSeconds(t, 60);
    expect(texts(t)).toEqual(["Moby - Two"]);
    expect(entrySpan(t.entries[0], t.heard)).toEqual({ left: 0, width: 1 });
  });

  it("counts only listening: a new connection or a clock jump adds nothing", () => {
    expect(heardBetween(10, 10.25)).toBe(0.25);
    expect(heardBetween(300, 0)).toBe(0);
    expect(heardBetween(0, 90_000)).toBe(0);
  });
});

describe("the store", () => {
  let stop = () => {};
  beforeEach(() => setPlaybackPosition(0));
  afterEach(() => act(() => stop()));
  const play = (...positions: number[]) => act(() => positions.forEach(setPlaybackPosition));

  it("keeps one block through a pause and reconnect, and starts empty after leaving", () => {
    const { result } = renderHook(() => useStationTimeline());
    act(() => { stop = followStation(); setStationTitle("Air - One", STATION); });
    play(10, 20);
    act(() => setStationTitle(null, STATION));
    play(0, 2);
    act(() => setStationTitle("Air - One", STATION));
    play(5);
    expect(result.current?.entries).toHaveLength(1);
    expect(result.current?.heard).toBe(25);

    act(() => stop());
    expect(result.current).toBeNull();
    act(() => { stop = followStation(); });
    expect(result.current?.entries).toEqual([]);
  });

  it("keeps the songs heard when the station is renamed", () => {
    const { result } = renderHook(() => useStationTimeline());
    act(() => { stop = followStation(); setStationTitle("Air - One", STATION); });
    play(10);
    act(() => setStationTitle("Air - One", "Groove FM"));
    expect(result.current?.entries).toHaveLength(1);
    expect(result.current?.heard).toBe(10);
  });

  it("re-reads a block when a plugin answers for its title later", () => {
    const { result } = renderHook(() => useStationTimeline());
    act(() => { stop = followStation(); setStationTitle("Morning Show - with Anna", STATION); });
    play(10);
    expect(result.current?.entries[0].song).not.toBeNull();
    act(() => { setStreamVerdict(STATION, "Morning Show - with Anna", null); });
    expect(result.current?.entries[0].song).toBeNull();
    resetStreamVerdicts();
  });

  it("publishes once a second, not on every position report", () => {
    const { result } = renderHook(() => useStationTimeline());
    act(() => { stop = followStation(); setStationTitle("Air - One", STATION); });
    play(1);
    const first = result.current;
    play(1.25, 1.5, 1.75);
    expect(result.current).toBe(first);
    play(2);
    expect(result.current).not.toBe(first);
  });

  it("shows the timeline in the seek bar only once a title arrived", () => {
    const onSong = vi.fn();
    const { container } = render(
      <SeekLadder storyboard={null} waveformPeaks={null} positionSecs={0} durationSecs={0} hoverPct={null} bufferedPct={null} live onStationSongMenu={onSong} />,
    );
    act(() => { stop = followStation(); });
    expect(container.querySelector(".station-timeline")).toBeNull();
    act(() => setStationTitle("Air - One", STATION));
    expect(container.querySelectorAll(".station-block--song")).toHaveLength(1);
  });

  it("describes the hovered block", () => {
    act(() => { stop = followStation(); setStationTitle("Air - One", STATION); });
    play(50, 72);
    const { result } = renderHook(() => useStationTimeline());
    const entry = result.current!.entries[0];
    const { rerender } = render(<StationTimelineBubble hover={{ id: entry.id, x: 10, pct: 0.5 }} className="b" />);
    expect(screen.getByText("Air - One")).toBeTruthy();
    expect(screen.getByText(describeHeard(entry)).textContent).toContain("1:12");
    rerender(<StationTimelineBubble hover={{ id: entry.id + 9, x: 10, pct: 0.5 }} className="b" />);
    expect(screen.queryByText("Air - One")).toBeNull();
  });
});

describe("the blocks", () => {
  const timeline = () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 300);
    t = hearSeconds(title(t, "The Morning Show"), 300);
    return hearSeconds(title(t, "Moby - Two"), 10);
  };

  it("opens a song's menu on click and right-click, and keeps both from the bar", () => {
    const onSongMenu = vi.fn();
    const bar = vi.fn();
    render(<div onClick={bar} onContextMenu={bar}><StationTimeline timeline={timeline()} onSongMenu={onSongMenu} /></div>);
    const block = screen.getByLabelText("Air - One: song menu");
    fireEvent.click(block, { detail: 1, clientX: 40, clientY: 7 });
    fireEvent.contextMenu(block, { clientX: 41, clientY: 8 });
    const song = { artistName: "Air", title: "One" };
    expect(onSongMenu.mock.calls).toEqual([[song, { x: 40, y: 7 }], [song, { x: 41, y: 8 }]]);
    expect(bar).not.toHaveBeenCalled();
  });

  it("opens the menu on Space, and marks the key handled so the app doesn't pause", () => {
    const onSongMenu = vi.fn();
    render(<StationTimeline timeline={timeline()} onSongMenu={onSongMenu} />);
    const block = screen.getByLabelText("Air - One: song menu");
    expect(fireEvent.keyDown(block, { key: " " })).toBe(false); // default prevented
    expect(onSongMenu).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(block, { key: "ArrowLeft" })).toBe(true);
  });

  it("leaves text that isn't a song without a menu, falling through to the bar's", () => {
    const onSongMenu = vi.fn();
    const bar = vi.fn();
    render(<div onContextMenu={bar}><StationTimeline timeline={timeline()} onSongMenu={onSongMenu} /></div>);
    fireEvent.contextMenu(screen.getByText("The Morning Show"));
    expect(onSongMenu).not.toHaveBeenCalled();
    expect(bar).toHaveBeenCalledTimes(1);
  });

  it("reports the block under the pointer, and nothing over the empty part", () => {
    const onHover = vi.fn();
    const { container } = render(<StationTimeline timeline={timeline()} onHover={onHover} />);
    fireEvent.mouseMove(screen.getByText("The Morning Show"), { clientX: 30 });
    expect(onHover).toHaveBeenCalledTimes(1);
    expect(onHover.mock.calls[0][0]).not.toBeNull();
    fireEvent.mouseMove(container.querySelector(".station-timeline")!);
    expect(onHover).toHaveBeenLastCalledWith(null, 0);
  });

  it("labels only blocks wide enough to read, the title apart from the artist", () => {
    render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} />);
    expect(screen.getByText("One").className).toBe("station-block-title");
    expect(screen.getByText("Air").className).toBe("station-block-artist");
    expect(screen.queryByText("Two")).toBeNull();
    expect(screen.queryByLabelText("Moby - Two: song menu")).not.toBeNull();
  });
});

describe("what a block says about its song", () => {
  // Wide blocks for both titles: 300 heard seconds each of the 900 shown.
  const timeline = () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 300);
    t = hearSeconds(title(t, "The Morning Show"), 300);
    return hearSeconds(title(t, "Moby - Two"), 300);
  };
  const likes = (entries: [string, string, number][]) => {
    const store = new TrackLikeStore();
    store.replaceAll(entries.map(([artist, t, liked]) => ({ key: trackLikeKey(t, artist), liked })));
    return store;
  };
  const withLikes = (store: TrackLikeStore) => ({ children }: { children: ReactNode }) => (
    <TrackLikeStoreContext.Provider value={store}>{children}</TrackLikeStoreContext.Provider>
  );
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const blockOf = (label: string) => screen.getByLabelText(`${label}: song menu`).closest(".station-block")!;

  it("marks songs with a note and anything else as not a song", () => {
    const { container } = render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} onSongLike={() => {}} />);
    expect(container.querySelectorAll(".station-block--song")).toHaveLength(2);
    const other = container.querySelector(".station-block--other")!;
    expect(other.textContent).toBe("The Morning Show");
    expect(other.querySelector(".station-mark")).not.toBeNull();
    expect(other.querySelector(".station-block-heart, .station-library, button")).toBeNull();
  });

  it("shows a liked song's heart, an unrated song's on hover, and none on a disliked song", () => {
    const store = likes([["Air", "One", 1], ["Moby", "Two", -1]]);
    render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} onSongLike={() => {}} />, { wrapper: withLikes(store) });
    expect(screen.getByLabelText("Unlike Air - One").className).toContain("station-block-heart--liked");
    expect(blockOf("Moby - Two").querySelector(".station-block-heart")).toBeNull();
    act(() => store.set(trackLikeKey("Two", "Moby"), 0));
    expect(screen.getByLabelText("Like Moby - Two").className).toContain("station-block-heart--hover");
  });

  it("follows a like made anywhere", () => {
    const store = likes([]);
    render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} onSongLike={() => {}} />, { wrapper: withLikes(store) });
    expect(screen.queryByLabelText("Unlike Air - One")).toBeNull();
    act(() => store.set(trackLikeKey("One", "Air"), 1));
    expect(screen.getByLabelText("Unlike Air - One")).not.toBeNull();
  });

  it("likes from the heart without opening the song's menu", () => {
    const onSongMenu = vi.fn();
    const onSongLike = vi.fn();
    const bar = vi.fn();
    render(
      <div onClick={bar}><StationTimeline timeline={timeline()} onSongMenu={onSongMenu} onSongLike={onSongLike} /></div>,
      { wrapper: withLikes(likes([])) },
    );
    fireEvent.click(screen.getByLabelText("Like Air - One"));
    expect(onSongLike).toHaveBeenCalledWith({ artistName: "Air", title: "One" });
    expect(onSongMenu).not.toHaveBeenCalled();
    expect(bar).not.toHaveBeenCalled();
    // Space likes too, and is marked handled so the app doesn't pause.
    expect(fireEvent.keyDown(screen.getByLabelText("Like Air - One"), { key: " " })).toBe(false);
    expect(onSongLike).toHaveBeenCalledTimes(2);
  });

  it("marks a song that is in the library, asking once per song", async () => {
    invokeMock.mockImplementation(async (_cmd, args) => ((args as { title: string }).title === "One" ? { id: 1 } : null));
    const { rerender } = render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} />);
    await flush();
    expect(blockOf("Air - One").querySelector(".station-library")).not.toBeNull();
    expect(blockOf("Moby - Two").querySelector(".station-library")).toBeNull();
    // A new second re-renders every block: nothing is asked again.
    rerender(<StationTimeline timeline={hearSeconds(timeline(), 1)} onSongMenu={() => {}} />);
    await flush();
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("flips a block in place when a plugin says it isn't a song", () => {
    const { result } = renderHook(() => useStationTimeline());
    setPlaybackPosition(0);
    let stop = () => {};
    act(() => { stop = followStation(); setStationTitle("Morning Show - with Anna", STATION); });
    act(() => { setPlaybackPosition(200); });
    const view = render(<StationTimeline timeline={result.current!} onSongMenu={() => {}} />);
    expect(view.container.querySelector(".station-block--song")).not.toBeNull();
    act(() => { setStreamVerdict(STATION, "Morning Show - with Anna", null); });
    view.rerender(<StationTimeline timeline={result.current!} onSongMenu={() => {}} />);
    expect(view.container.querySelector(".station-block--song")).toBeNull();
    expect(view.container.querySelector(".station-block--other")).not.toBeNull();
    resetStreamVerdicts();
    act(() => stop());
  });

  it("says in the hover bubble what the block is", async () => {
    invokeMock.mockResolvedValue({ id: 1 });
    let stop = () => {};
    setPlaybackPosition(0);
    act(() => { stop = followStation(); setStationTitle("Air - One", STATION); });
    act(() => { setPlaybackPosition(30); });
    act(() => { setStationTitle("Station jingle", STATION); });
    const { result } = renderHook(() => useStationTimeline());
    const [song, jingle] = result.current!.entries;
    const wrapper = withLikes(likes([["Air", "One", 1]]));
    const { rerender } = render(<StationTimelineBubble hover={{ id: song.id, x: 0, pct: 0 }} className="b" />, { wrapper });
    await flush();
    expect(screen.getByText("Liked · In your library")).not.toBeNull();
    rerender(<StationTimelineBubble hover={{ id: jingle.id, x: 0, pct: 0 }} className="b" />);
    expect(screen.getByText("Not a song")).not.toBeNull();
    act(() => stop());
  });
});
