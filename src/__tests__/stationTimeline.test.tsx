import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import {
  KEEP_ENTRIES, KEEP_SECS, PAST_ENTRY_MAX_SECS, PAST_SECS, TIMELINE_PX_PER_SEC, heardSecs, shownEntries, stationHistoryReceiver, takeHistory, TITLE_GRACE_SECS, entrySpan, followStation, layoutTimeline, hearSeconds as hearSecondsAt, hearTitle, heardBetween,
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

  it("sizes a block by the time heard, the same in every bar", () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 180);
    t = hearSeconds(title(t, "Moby - Two"), 60);
    expect(entrySpan(t.entries[0], t.heard)).toEqual({ right: 60 * TIMELINE_PX_PER_SEC, width: 180 * TIMELINE_PX_PER_SEC });
    // 80 px a minute: a 600 px bar shows 7.5 minutes, a 1200 px one 15.
    expect(7.5 * 60 * TIMELINE_PX_PER_SEC).toBeCloseTo(600);
    const narrow = layoutTimeline(t, 600, 76);
    const wide = layoutTimeline(t, 1200, 76);
    expect(narrow.blocks.map((b) => b.width)).toEqual(wide.blocks.map((b) => b.width));
  });

  it("slides a block off whole, its hidden part where the label starts", () => {
    // Air ends 7 heard minutes ago (560 px) and is 1 minute (80 px) long:
    // 40 px of it are past a 600 px bar's left edge.
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 60);
    t = hearSeconds(title(t, "Moby - Two"), 7 * 60);
    const { blocks, earlier, room } = layoutTimeline(t, 600, 76);
    expect(earlier).toEqual([]);
    expect(room).toBe(600);
    expect(blocks[0]).toMatchObject({ width: 80, hidden: 40 });
    expect(blocks[0].right).toBeCloseTo(560);
    expect(blocks[1]).toMatchObject({ right: 0, hidden: 0 });
  });

  it("moves what left the bar to the earlier list, newest first, and makes room for the chip", () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 30);
    t = hearSeconds(title(t, "The Morning Show"), 30);
    t = hearSeconds(title(t, "Portishead - Roads"), 45);
    t = hearSeconds(title(t, "Moby - Two"), 380);
    // Air is wholly past the 600 px edge, so the 76 px chip shows; the show
    // ends under the chip; Roads (60 px) ends right of it, 42⅔ px hidden.
    const { blocks, earlier, room } = layoutTimeline(t, 600, 76);
    expect(earlier.map((e) => e.text)).toEqual(["The Morning Show", "Air - One"]);
    expect(room).toBe(524);
    expect(blocks.map((b) => b.entry.text)).toEqual(["Portishead - Roads", "Moby - Two"]);
    expect(blocks[0].hidden).toBeCloseTo(128 / 3);
    // The same timeline on a wider bar keeps them all.
    expect(layoutTimeline(t, 1200, 76).earlier).toEqual([]);
  });

  it("never moves the title on the air off the bar", () => {
    const t = hearSeconds(title(openTimeline(T0), "Air - One"), 1800);
    const { blocks, earlier } = layoutTimeline(t, 600, 76);
    expect(earlier).toEqual([]);
    expect(blocks[0]).toMatchObject({ right: 0, width: 2400, hidden: 1800 });
  });

  it("keeps what ended within three heard hours, at most a hundred entries", () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 100);
    t = hearSeconds(title(t, "Moby - Two"), KEEP_SECS - 10);
    expect(texts(t)).toEqual(["Air - One", "Moby - Two"]);
    t = hearSeconds(t, 20);
    expect(texts(t)).toEqual(["Moby - Two"]);
    let many = openTimeline(T0);
    for (let i = 0; i < KEEP_ENTRIES + 20; i++) many = hearSeconds(title(many, `Artist - Song ${i}`), 5);
    expect(many.entries).toHaveLength(KEEP_ENTRIES);
    expect(many.entries[KEEP_ENTRIES - 1].text).toBe(`Artist - Song ${KEEP_ENTRIES + 19}`);
  });

  it("counts only listening: a new connection or a clock jump adds nothing", () => {
    expect(heardBetween(10, 10.25)).toBe(0.25);
    expect(heardBetween(300, 0)).toBe(0);
    expect(heardBetween(0, 90_000)).toBe(0);
  });
});

describe("what played before tuning in", () => {
  // Tuned in at T0: `mins` before it.
  const play = (artistName: string, name: string, mins: number) => ({ song: { artistName, title: name }, startedAt: T0 - mins * 60_000 });
  const tunedIn = (text = "Moby - Two", secs = 30) =>
    hearSeconds(title(openTimeline(T0), text), secs, T0 + secs * 1000);
  const spans = (t: Timeline) => shownEntries(t).map((e) => [e.text, e.from, e.to]);

  it("lies left of tuning in, each title up to the next one's start", () => {
    const t = takeHistory(tunedIn(), [play("Air", "One", 4), play("Low", "Zero", 7)]);
    expect(spans(t)).toEqual([["Low - Zero", -420, -240], ["Air - One", -240, 0], ["Moby - Two", 0, 30]]);
    expect(shownEntries(t).map(heardSecs)).toEqual([0, 0, 30]);
    // The heard timeline itself is untouched.
    expect(texts(t)).toEqual(["Moby - Two"]);
  });

  it("makes the song that was on one block, back to its start", () => {
    const t = takeHistory(tunedIn(), [play("Air", "One", 5), play("MOBY", "Two", 2)]);
    expect(spans(t)).toEqual([["Air - One", -300, -120], ["Moby - Two", -120, 30]]);
    const now = shownEntries(t)[1];
    expect(now.startedAt).toBe(T0 - 120_000);
    expect(describeHeard(now)).toContain("heard for 0:30");
    expect(describeHeard(shownEntries(t)[0])).toContain("before you tuned in");
  });

  it("doesn't take an old play of the song for the one that was on, but does for a show", () => {
    expect(spans(takeHistory(tunedIn(), [play("Moby", "Two", 40)]))).toEqual([
      ["Moby - Two", -2400, -2400 + PAST_ENTRY_MAX_SECS], ["Moby - Two", 0, 30],
    ]);
    const show = { song: null, text: "The Morning Show", startedAt: T0 - 90 * 60_000 };
    expect(spans(takeHistory(tunedIn("The Morning Show"), [show]))).toEqual([["The Morning Show", -PAST_SECS, 30]]);
  });

  it("keeps a later play of the same song after a hole", () => {
    const t = takeHistory(tunedIn(), [play("Moby", "Two", 50), play("Moby", "Two", 2)]);
    expect(spans(t)).toEqual([["Moby - Two", -3000, -3000 + PAST_ENTRY_MAX_SECS], ["Moby - Two", -120, 30]]);
  });

  it("joins a long piece that is still on", () => {
    expect(spans(takeHistory(tunedIn(), [play("Moby", "Two", 14)]))).toEqual([["Moby - Two", -840, 30]]);
  });

  it("joins the song still heard when the station has just moved on", () => {
    const t = takeHistory(tunedIn(), [play("Moby", "Two", 3), play("Air", "One", 5 / 60)]);
    expect(spans(t)).toEqual([["Moby - Two", -180, 30]]);
    // Moved on longer ago than a buffer holds: the song came back.
    expect(spans(takeHistory(tunedIn(), [play("Moby", "Two", 3), play("Air", "One", 1)]))).toHaveLength(3);
  });

  it("follows a plugin's verdict, given before the history or after", () => {
    setPlaybackPosition(0);
    const { result } = renderHook(() => useStationTimeline());
    let stop = () => {};
    act(() => {
      stop = followStation();
      setStationTitle("Moby - Two", STATION);
      setStreamVerdict(STATION, "Show - with Anna", null);
      stationHistoryReceiver()([play("Show", "with Anna", 4), play("Ad", "Buy Now", 6), play("Air", "One", 8)]);
    });
    const songs = () => result.current?.past.map((p) => !!p.song);
    expect(songs()).toEqual([true, true, false]);
    act(() => { setStreamVerdict(STATION, "Ad - Buy Now", null); });
    expect(songs()).toEqual([true, false, false]);
    act(() => stop());
    resetStreamVerdicts();
  });

  it("leaves a hole blank, and drops what is too old, later than tuning in, or malformed", () => {
    const t = takeHistory(tunedIn(), [
      play("Old", "Song", 61), play("Air", "One", 30), play("Air", "One", 29), play("Late", "Song", -1),
      { song: null, startedAt: T0 - 60_000 }, { song: { title: "x" }, startedAt: T0 - 60_000 }, { song: null, text: "x", startedAt: "soon" }, null,
    ]);
    expect(spans(t)).toEqual([["Air - One", -1800, -1800 + PAST_ENTRY_MAX_SECS], ["Moby - Two", 0, 30]]);
    expect(takeHistory(t, "nonsense")).toBe(t);
  });

  it("waits for the first sound, which is what places it", () => {
    const t = takeHistory(title(openTimeline(T0), "Moby - Two"), [play("Air", "One", 4)]);
    expect(texts(t)).toEqual(["Moby - Two"]);
    expect(shownEntries(t)).toEqual(t.entries);
  });

  it("fills the bar, with the line where tuning in is until it slides off", () => {
    let t = takeHistory(tunedIn(), [play("Air", "One", 4), play("Low", "Zero", 20)]);
    const layout = layoutTimeline(t, 600, 76);
    expect(layout.blocks.map((b) => b.entry.text)).toEqual(["Air - One", "Moby - Two"]);
    expect(layout.earlier.map((e) => e.text)).toEqual(["Low - Zero"]);
    expect(layout.current?.text).toBe("Moby - Two");
    expect(layout.tunedIn).toBeCloseTo(40);
    t = hearSeconds(t, 600);
    expect(layoutTimeline(t, 600, 76).tunedIn).toBeNull();
    expect(layoutTimeline(tunedIn(), 600, 76).tunedIn).toBeNull();
  });

  it("draws it fainter, with the same song menu", () => {
    const onSong = vi.fn();
    const t = takeHistory(tunedIn(), [play("Air", "One", 4)]);
    const { container } = render(<StationTimeline timeline={t} onSongMenu={onSong} />);
    expect(container.querySelectorAll(".station-block--past")).toHaveLength(1);
    expect(container.querySelectorAll(".station-tuned-in")).toHaveLength(1);
    fireEvent.click(screen.getByLabelText("Air - One: song menu"));
    expect(onSong).toHaveBeenCalledWith({ artistName: "Air", title: "One" }, expect.anything());
  });

  it("drops an answer that arrives after leaving the station", () => {
    setPlaybackPosition(0);
    const { result } = renderHook(() => useStationTimeline());
    let stop = () => {};
    act(() => { stop = followStation(); });
    const receive = stationHistoryReceiver();
    act(() => { stop(); stop = followStation(); receive([play("Air", "One", 4)]); });
    expect(result.current?.past).toEqual([]);
    act(() => stationHistoryReceiver()([play("Air", "One", 4)]));
    expect(result.current?.past).toHaveLength(1);
    act(() => stop());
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

describe("the earlier chip", () => {
  // Air and the show left a 600 px bar a while ago; Moby is on the air.
  const timeline = () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One", T0), 120);
    t = hearSeconds(title(t, "The Morning Show", T0 + 120_000), 60);
    return hearSeconds(title(t, "Moby - Two", T0 + 180_000), 16 * 60);
  };
  const chip = () => screen.getByLabelText("2 earlier on this station");
  const panel = () => screen.queryByRole("dialog", { name: "Earlier on this station" });

  it("isn't there while everything fits", () => {
    render(<StationTimeline timeline={hearSeconds(title(openTimeline(T0), "Air - One"), 60)} onSongMenu={() => {}} />);
    expect(screen.queryByText(/earlier/)).toBeNull();
  });

  it("counts what left the bar, and takes their blocks off it", () => {
    render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} />);
    expect(chip().textContent).toBe("\u2039 2 earlier");
    expect(screen.queryByLabelText("Air - One: song menu")).toBeNull();
    expect(screen.queryByText("The Morning Show")).toBeNull();
  });

  it("opens a list of them, newest first, and closes it by \u00d7, Escape or the chip", () => {
    const bar = vi.fn();
    render(<div onClick={bar} onContextMenu={bar}><StationTimeline timeline={timeline()} onSongMenu={() => {}} /></div>);
    expect(panel()).toBeNull();
    fireEvent.click(chip(), { detail: 1 });
    const rows = panel()!.querySelectorAll("li");
    expect([...rows].map((r) => r.querySelector(".station-earlier-text")!.textContent)).toEqual(["The Morning Show", "OneAir"]);
    expect(rows[0].querySelector(".station-earlier-heard")!.textContent).toBe("1:00");
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByLabelText("Close"));
    expect(panel()).toBeNull();
    fireEvent.click(chip(), { detail: 1 });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(panel()).toBeNull();
    fireEvent.click(chip(), { detail: 1 });
    fireEvent.click(chip(), { detail: 1 });
    expect(panel()).toBeNull();
    // None of it reached the bar.
    expect(bar).not.toHaveBeenCalled();
  });

  it("opens a song's own menu from its row, and nothing from a row that isn't a song", () => {
    const onSongMenu = vi.fn();
    const bar = vi.fn();
    render(<div onContextMenu={bar}><StationTimeline timeline={timeline()} onSongMenu={onSongMenu} /></div>);
    fireEvent.click(chip(), { detail: 1 });
    fireEvent.click(screen.getByLabelText("Air - One: song menu"), { detail: 1, clientX: 30, clientY: 40 });
    fireEvent.contextMenu(screen.getByLabelText("Air - One: song menu"), { clientX: 31, clientY: 41 });
    const song = { artistName: "Air", title: "One" };
    expect(onSongMenu.mock.calls).toEqual([[song, { x: 30, y: 40 }], [song, { x: 31, y: 41 }]]);
    fireEvent.contextMenu(screen.getByText("The Morning Show"));
    expect(onSongMenu).toHaveBeenCalledTimes(2);
    expect(bar).not.toHaveBeenCalled();
  });

  it("likes from a row's heart", () => {
    const onSongLike = vi.fn();
    render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} onSongLike={onSongLike} />);
    fireEvent.click(chip(), { detail: 1 });
    fireEvent.click(screen.getByLabelText("Like Air - One"));
    expect(onSongLike).toHaveBeenCalledWith({ artistName: "Air", title: "One" });
  });

  it("opens on Space, marked handled so the app doesn't pause, and focuses the first song", () => {
    render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} />);
    expect(fireEvent.keyDown(chip(), { key: " " })).toBe(false);
    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText("Air - One: song menu"));
  });

  it("holds the fullscreen bar up while open, and marks itself as closing on Escape", () => {
    const onPanelHold = vi.fn();
    render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} onPanelHold={onPanelHold} />);
    fireEvent.click(chip(), { detail: 1 });
    expect(onPanelHold.mock.calls).toEqual([[true]]);
    expect(panel()!.hasAttribute("data-closes-on-escape")).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onPanelHold.mock.calls).toEqual([[true], [false]]);
  });

  it("closes with the chip, and doesn't come back by itself", () => {
    const short = hearSeconds(title(openTimeline(T0), "Air - One"), 60);
    const { rerender } = render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} />);
    fireEvent.click(chip(), { detail: 1 });
    rerender(<StationTimeline timeline={short} onSongMenu={() => {}} />);
    expect(panel()).toBeNull();
    rerender(<StationTimeline timeline={timeline()} onSongMenu={() => {}} />);
    expect(chip()).not.toBeNull();
    expect(panel()).toBeNull();
  });

  it("keeps the list live as more slides off", () => {
    const { rerender } = render(<StationTimeline timeline={timeline()} onSongMenu={() => {}} />);
    fireEvent.click(chip(), { detail: 1 });
    expect(panel()!.querySelectorAll("li")).toHaveLength(2);
    rerender(<StationTimeline timeline={hearSeconds(title(timeline(), "Portishead - Roads"), 30 * 60)} onSongMenu={() => {}} />);
    expect(screen.getByLabelText("3 earlier on this station")).not.toBeNull();
    expect(panel()!.querySelectorAll("li")).toHaveLength(3);
  });
});

describe("what a block says about its song", () => {
  // Wide blocks for both titles: 150 heard seconds (200 px) each.
  const timeline = () => {
    let t = hearSeconds(title(openTimeline(T0), "Air - One"), 150);
    t = hearSeconds(title(t, "The Morning Show"), 150);
    return hearSeconds(title(t, "Moby - Two"), 150);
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
